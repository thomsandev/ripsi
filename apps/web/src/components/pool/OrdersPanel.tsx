import { useCallback, useEffect, useMemo, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import { PublicKey, Transaction } from '@solana/web3.js';
import {
  buildCloseDcaPlanTx,
  buildCreateDcaPlanIx,
  buildIdempotentAtaIx,
  buildLadderPreset,
  buildWrapSolIxs,
  NATIVE_MINT,
  normalizeLimitFraction,
  type LadderPresetId,
  type LimitOrderDto,
  type PoolDto,
} from '@ripsi/sdk';
import { getOrders } from '../../lib/api';
import { fetchOnChainDcaConfig, sendAndConfirmWalletTx } from '../../lib/chain';
import { formatDurationSecs, formatPrice, formatUnits, parseUnits } from '../../lib/format';
import { Badge } from '../Badge';
import { useToast } from '../../context/ToastContext';

export function OrdersPanel({
  pool,
  onSuccess,
}: {
  pool: PoolDto;
  onSuccess: () => void;
}) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { setVisible } = useWalletModal();
  const { pushToast } = useToast();

  const [mode, setMode] = useState<'limit' | 'ladder'>('limit');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amountStr, setAmountStr] = useState('');
  const [limitOffsetPct, setLimitOffsetPct] = useState<number>(-10);
  const [preset, setPreset] = useState<LadderPresetId>('dip');
  const [submitting, setSubmitting] = useState(false);
  const [dcaCfg, setDcaCfg] = useState<{
    minIntervalSecs: number;
    maxDurationSecs: number;
    keeperFeeLamports: bigint;
  } | null>(null);

  const [myOrders, setMyOrders] = useState<LimitOrderDto[]>([]);

  useEffect(() => {
    let active = true;
    fetchOnChainDcaConfig(connection)
      .then((cfg) => {
        if (!active) return;
        setDcaCfg({
          minIntervalSecs: cfg.minIntervalSecs,
          maxDurationSecs: cfg.maxDurationSecs,
          keeperFeeLamports: cfg.keeperFeeLamports,
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [connection]);

  const loadOrders = useCallback(async () => {
    try {
      const res = await getOrders({
        pool: pool.poolAddress,
        owner: wallet.publicKey?.toBase58(),
      });
      setMyOrders(res.orders);
    } catch {
      // ignore
    }
  }, [pool.poolAddress, wallet.publicKey]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const activeSide: 'buy' | 'sell' =
    mode === 'ladder' ? (preset === 'dip' ? 'buy' : 'sell') : side;
  const inDecimals = activeSide === 'buy' ? pool.quoteDecimals : pool.decimals;
  const inSymbol = activeSide === 'buy' ? pool.quoteSymbol : pool.symbol;

  const parsedBudget = parseUnits(amountStr, inDecimals) ?? 0n;
  const spotNum = BigInt(pool.quoteReserve) > 0n ? BigInt(pool.quoteReserve) : 1n;
  const spotDen = BigInt(pool.baseReserve) > 0n ? BigInt(pool.baseReserve) : 1n;

  const ladderResult = useMemo(() => {
    if (mode !== 'ladder' || parsedBudget <= 0n) return { rungs: [], error: null as string | null };
    try {
      return {
        rungs: buildLadderPreset(preset, parsedBudget, spotNum, spotDen),
        error: null as string | null,
      };
    } catch (err) {
      return {
        rungs: [],
        error: err instanceof Error ? err.message : 'Unable to encode ladder limit prices',
      };
    }
  }, [mode, preset, parsedBudget, spotNum, spotDen]);

  const ladderRungs = ladderResult.rungs;

  const singleLimit = useMemo(() => {
    const mult = Math.max(100, Math.round((100 + limitOffsetPct) * 100));
    try {
      const { limitNum, limitDen } = normalizeLimitFraction(
        spotNum * BigInt(mult),
        spotDen * 10_000n,
      );
      return {
        num: limitNum,
        den: limitDen,
        targetPrice: pool.priceQuote * (1 + limitOffsetPct / 100),
        error: null as string | null,
      };
    } catch (err) {
      return {
        num: 0n,
        den: 1n,
        targetPrice: pool.priceQuote * (1 + limitOffsetPct / 100),
        error: err instanceof Error ? err.message : 'Unable to encode limit price',
      };
    }
  }, [spotNum, spotDen, limitOffsetPct, pool.priceQuote]);

  const limitError = mode === 'limit' ? singleLimit.error : ladderResult.error;
  const intervalSecs = dcaCfg?.minIntervalSecs ?? 60;
  const expiresSecs = dcaCfg?.maxDurationSecs ?? intervalSecs * 2;
  const activeRungsCount =
    mode === 'limit' ? 1 : ladderRungs.filter((r) => r.amount > 0n).length;
  const totalKeeperFeeLamports =
    dcaCfg != null ? dcaCfg.keeperFeeLamports * 2n * BigInt(activeRungsCount) : null;

  async function handleSubmit() {
    if (!wallet.publicKey || parsedBudget <= 0n) return;
    setSubmitting(true);
    try {
      const cfg = await fetchOnChainDcaConfig(connection);
      const nowSec = Math.floor(Date.now() / 1000);
      const baseNonce = BigInt(Date.now());
      const poolPk = new PublicKey(pool.poolAddress);
      const baseMintPk = new PublicKey(pool.baseMint);
      const quoteMintPk = new PublicKey(pool.quoteMint);

      const tx = new Transaction();
      const inputMintPk = activeSide === 'buy' ? quoteMintPk : baseMintPk;
      if (inputMintPk.equals(NATIVE_MINT)) {
        tx.add(...buildWrapSolIxs(wallet.publicKey, parsedBudget).instructions);
      } else {
        tx.add(buildIdempotentAtaIx(wallet.publicKey, wallet.publicKey, inputMintPk).ix);
      }

      if (mode === 'limit') {
        const ix = buildCreateDcaPlanIx({
          owner: wallet.publicKey,
          pool: poolPk,
          baseMint: baseMintPk,
          quoteMint: quoteMintPk,
          nonce: baseNonce,
          side: side === 'buy' ? 0 : 1,
          totalIn: parsedBudget,
          fillsTotal: 2,
          intervalSecs: cfg.minIntervalSecs,
          startAt: BigInt(nowSec),
          maxCostBps: 250,
          limitNum: singleLimit.num,
          limitDen: singleLimit.den,
        });
        tx.add(ix);
      } else {
        const rungs = ladderRungs.filter((r) => r.amount > 0n);
        if (rungs.length === 0) return;
        rungs.forEach((r, idx) => {
          tx.add(
            buildCreateDcaPlanIx({
              owner: wallet.publicKey!,
              pool: poolPk,
              baseMint: baseMintPk,
              quoteMint: quoteMintPk,
              nonce: baseNonce + BigInt(idx + 1),
              side: r.side === 'buy' ? 0 : 1,
              totalIn: r.amount,
              fillsTotal: 2,
              intervalSecs: cfg.minIntervalSecs,
              startAt: BigInt(nowSec),
              maxCostBps: 250,
              limitNum: r.limitNum,
              limitDen: r.limitDen,
            }),
          );
        });
      }

      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: mode === 'limit' ? 'Limit order placed' : 'Ladder orders placed',
        detail: `Submitted on-chain via juice_dca.`,
        txSignature: sig,
      });
      setAmountStr('');
      await loadOrders();
      onSuccess();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Order failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel(order: LimitOrderDto) {
    if (!wallet.publicKey) return;
    try {
      const tx = buildCloseDcaPlanTx({
        caller: wallet.publicKey,
        owner: wallet.publicKey,
        plan: new PublicKey(order.address),
        baseMint: new PublicKey(pool.baseMint),
        quoteMint: new PublicKey(pool.quoteMint),
        side: order.side === 'buy' ? 0 : 1,
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'Order cancelled',
        detail: 'Escrowed funds refunded to wallet.',
        txSignature: sig,
      });
      await loadOrders();
      onSuccess();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Cancel failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    }
  }

  return (
    <div className="space-y-3 text-xs">
      <div className="grid grid-cols-2 gap-1 rounded bg-[var(--ink-0)] p-1 border border-[var(--line)]">
        <button
          type="button"
          onClick={() => setMode('limit')}
          className={`rounded py-1 font-bold cursor-pointer ${
            mode === 'limit'
              ? 'bg-[var(--ink-3)] text-[var(--text-1)]'
              : 'text-[var(--text-3)]'
          }`}
        >
          Limit Order
        </button>
        <button
          type="button"
          onClick={() => setMode('ladder')}
          className={`rounded py-1 font-bold cursor-pointer ${
            mode === 'ladder'
              ? 'bg-[var(--ink-3)] text-[var(--text-1)]'
              : 'text-[var(--text-3)]'
          }`}
        >
          Ladder
        </button>
      </div>

      {mode === 'limit' ? (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 gap-1 rounded bg-[var(--ink-0)] p-1 border border-[var(--line)]">
            <button
              type="button"
              onClick={() => {
                setSide('buy');
                setLimitOffsetPct(-10);
              }}
              className={`rounded py-1 font-bold cursor-pointer ${
                side === 'buy'
                  ? 'bg-[var(--up-wash)] text-[var(--up)]'
                  : 'text-[var(--text-3)]'
              }`}
            >
              Buy Dip
            </button>
            <button
              type="button"
              onClick={() => {
                setSide('sell');
                setLimitOffsetPct(25);
              }}
              className={`rounded py-1 font-bold cursor-pointer ${
                side === 'sell'
                  ? 'bg-[var(--down-wash)] text-[var(--down)]'
                  : 'text-[var(--text-3)]'
              }`}
            >
              Take Profit
            </button>
          </div>

          <div className="space-y-1">
            <label className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
              Target Offset ({limitOffsetPct > 0 ? '+' : ''}
              {limitOffsetPct}%)
            </label>
            <div className="grid grid-cols-4 gap-1">
              {(side === 'buy' ? [-5, -10, -20, -40] : [10, 25, 50, 100]).map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setLimitOffsetPct(pct)}
                  className={`rounded border py-1 font-num text-[11px] cursor-pointer ${
                    limitOffsetPct === pct
                      ? 'border-[var(--brand)] bg-[var(--brand-wash)] text-[var(--brand)]'
                      : 'border-[var(--line)] bg-[var(--ink-0)] text-[var(--text-2)]'
                  }`}
                >
                  {pct > 0 ? `+${pct}%` : `${pct}%`}
                </button>
              ))}
            </div>
            <div className="font-num text-[11px] text-[var(--text-3)]">
              Trigger: {formatPrice(singleLimit.targetPrice)} {pool.quoteSymbol}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <label className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
            Ladder Preset
          </label>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setPreset('dip')}
              className={`rounded border px-2 py-1.5 text-left cursor-pointer ${
                preset === 'dip'
                  ? 'border-[var(--brand)] bg-[var(--brand-wash)] text-[var(--text-1)]'
                  : 'border-[var(--line)] bg-[var(--ink-0)] text-[var(--text-3)]'
              }`}
            >
              <div className="font-bold">Buy the dip</div>
              <div className="text-[10px] font-num">-10/-20/-40% (1:2:3)</div>
            </button>
            <button
              type="button"
              onClick={() => setPreset('band-sell')}
              className={`rounded border px-2 py-1.5 text-left cursor-pointer ${
                preset === 'band-sell'
                  ? 'border-[var(--brand)] bg-[var(--brand-wash)] text-[var(--text-1)]'
                  : 'border-[var(--line)] bg-[var(--ink-0)] text-[var(--text-3)]'
              }`}
            >
              <div className="font-bold">Sell levels</div>
              <div className="text-[10px] font-num">+25/+50/+100%</div>
            </button>
          </div>
        </div>
      )}

      <div className="space-y-1">
        <label className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
          Order Budget ({inSymbol})
        </label>
        <input
          type="text"
          inputMode="decimal"
          value={amountStr}
          onChange={(e) => setAmountStr(e.target.value)}
          placeholder="0.00"
          className="h-9 w-full rounded border border-[var(--line)] bg-[var(--ink-0)] px-2.5 font-num text-sm text-[var(--text-1)] focus:border-[var(--brand)] focus:outline-none"
        />
      </div>

      {mode === 'ladder' && ladderRungs.length > 0 && (
        <div className="rounded border border-[var(--line)] bg-[var(--ink-0)] p-2 space-y-1">
          {ladderRungs.map((r) => {
            const rungDecimals = r.side === 'buy' ? pool.quoteDecimals : pool.decimals;
            const rungSymbol = r.side === 'buy' ? pool.quoteSymbol : pool.symbol;
            return (
              <div key={r.id} className="flex items-center justify-between font-num text-[11px]">
                <span className={r.side === 'buy' ? 'text-[var(--up)]' : 'text-[var(--down)]'}>
                  {r.side.toUpperCase()} {r.pctOffset > 0 ? `+${r.pctOffset}%` : `${r.pctOffset}%`}
                </span>
                <span className="text-[var(--text-1)]">
                  {formatUnits(r.amount, rungDecimals, 4)} {rungSymbol}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="rounded border border-[var(--line)] bg-[var(--ink-0)] p-2 space-y-1 text-[11px]">
        <div className="flex items-center justify-between text-[var(--text-2)]">
          <span>Execution</span>
          <span className="font-num">
            Limit DCA (2 fills, {intervalSecs}s apart, expires in {formatDurationSecs(expiresSecs)})
          </span>
        </div>
        <div className="flex items-center justify-between text-[var(--text-2)]">
          <span>Total keeper fees</span>
          <span className="font-num text-[var(--text-1)]">
            {totalKeeperFeeLamports != null
              ? `${formatUnits(totalKeeperFeeLamports, 9, 5)} SOL (${activeRungsCount} × 2 fills)`
              : '–'}
          </span>
        </div>
      </div>

      {limitError && (
        <p className="rounded border border-[var(--warn)]/40 bg-[var(--warn-wash)] px-2.5 py-1.5 text-[11px] text-[var(--warn)]">
          {limitError}
        </p>
      )}

      {!wallet.connected ? (
        <button
          type="button"
          onClick={() => setVisible(true)}
          className="w-full h-9 rounded bg-[var(--brand)] font-bold text-[var(--on-brand)] cursor-pointer"
        >
          Connect Wallet
        </button>
      ) : (
        <button
          type="button"
          disabled={submitting || parsedBudget <= 0n || limitError != null}
          onClick={handleSubmit}
          className="w-full h-9 rounded bg-[var(--brand)] font-bold text-[var(--on-brand)] disabled:opacity-40 cursor-pointer"
        >
          {submitting
            ? 'Submitting...'
            : mode === 'limit'
              ? `Place ${side.toUpperCase()} Limit`
              : `Deploy ${ladderRungs.length}-Rung Ladder`}
        </button>
      )}

      {myOrders.length > 0 && (
        <div className="border-t border-[var(--line)] pt-2.5 space-y-1.5">
          <div className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
            Active Limit Orders ({myOrders.length})
          </div>
          {myOrders.slice(0, 5).map((o) => (
            <div
              key={o.address}
              className="flex items-center justify-between gap-2 rounded border border-[var(--line)] bg-[var(--ink-0)] px-2 py-1.5 text-[11px]"
            >
              <div>
                <span className={o.side === 'buy' ? 'text-[var(--up)] font-bold' : 'text-[var(--down)] font-bold'}>
                  {o.side.toUpperCase()}
                </span>
                <span className="ml-1.5 font-num text-[var(--text-2)]">
                  {o.fillsDone}/{o.fillsTotal}
                </span>
              </div>
              <Badge variant={o.status === 'active' ? 'live' : 'neutral'}>{o.status}</Badge>
              {o.status === 'active' && (
                <button
                  type="button"
                  onClick={() => handleCancel(o)}
                  className="text-[var(--down)] hover:underline cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
