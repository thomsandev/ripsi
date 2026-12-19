import { useCallback, useEffect, useMemo, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import {
  buildCancelDcaPlanTx,
  buildCreateDcaPlanTx,
  validateDcaDraft,
  type DcaPlanDto,
  type DcaValidationConfig,
  type PoolDto,
} from '@juice-clone/sdk';
import { getDcaPlans } from '../../lib/api';
import { fetchOnChainDcaConfig, sendAndConfirmWalletTx } from '../../lib/chain';
import { formatDurationSecs, formatPrice, formatUnits, parseUnits, shortenAddress } from '../../lib/format';
import { useToast } from '../../context/ToastContext';

interface DcaPanelProps {
  pool: PoolDto;
  onSuccess: () => void;
}

const DEFAULT_DCA_CFG: DcaValidationConfig = {
  paused: false,
  minIntervalSecs: 60,
  maxDurationSecs: 30 * 86_400,
  keeperFeeLamports: 500_000n,
  minFillLamports: 50_000_000n,
  maxFillLamports: 50_000_000_000n,
  maxPlanLamports: 100_000_000_000n,
  maxOwnerLamports: 200_000_000_000n,
  maxTotalLamports: 2_000_000_000_000n,
  totalOpenLamports: 0n,
};

const U64_MAX = (1n << 64n) - 1n;

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function parseLimitPriceRatio(
  input: string,
  baseDecimals: number,
  quoteDecimals: number,
): { limitNum: bigint; limitDen: bigint; valid: boolean } {
  const trimmed = input.trim().replace(/,/g, '');
  if (!trimmed) {
    return { limitNum: 0n, limitDen: 0n, valid: true };
  }
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    return { limitNum: 0n, limitDen: 0n, valid: false };
  }
  const [intPart, rawFrac = ''] = trimmed.split('.');
  const fracPart = rawFrac.replace(/0+$/, '');
  const mantissaStr = `${intPart}${fracPart}`.replace(/^0+/, '') || '0';
  let mantissa: bigint;
  try {
    mantissa = BigInt(mantissaStr);
  } catch {
    return { limitNum: 0n, limitDen: 0n, valid: false };
  }
  if (mantissa <= 0n) {
    return { limitNum: 0n, limitDen: 0n, valid: false };
  }

  const exp = quoteDecimals - baseDecimals - fracPart.length;
  let num = exp >= 0 ? mantissa * 10n ** BigInt(exp) : mantissa;
  let den = exp < 0 ? 10n ** BigInt(-exp) : 1n;

  const g = gcdBigInt(num, den);
  num /= g;
  den /= g;

  while ((num > U64_MAX || den > U64_MAX) && num >= 10n && den >= 10n) {
    num /= 10n;
    den /= 10n;
  }
  if (num > U64_MAX || den > U64_MAX || num <= 0n || den <= 0n) {
    return { limitNum: 0n, limitDen: 0n, valid: false };
  }
  const g2 = gcdBigInt(num, den);
  return { limitNum: num / g2, limitDen: den / g2, valid: true };
}

function formatLimitPriceUi(
  limitNumStr: string,
  limitDenStr: string,
  baseDecimals: number,
  quoteDecimals: number,
): number | null {
  try {
    const num = BigInt(limitNumStr || '0');
    const den = BigInt(limitDenStr || '0');
    if (num <= 0n || den <= 0n) return null;
    const SCALE = 12;
    const exp = baseDecimals - quoteDecimals + SCALE;
    const scaled =
      exp >= 0
        ? (num * 10n ** BigInt(exp)) / den
        : num / (den * 10n ** BigInt(-exp));
    if (scaled > 0n && scaled <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(scaled) / 10 ** SCALE;
    }
    return (Number(num) / Number(den)) * 10 ** (baseDecimals - quoteDecimals);
  } catch {
    return null;
  }
}

export function DcaPanel({ pool, onSuccess }: DcaPanelProps) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { pushToast } = useToast();

  const [side, setSide] = useState<0 | 1>(0);
  const [totalInStr, setTotalInStr] = useState('0.5');
  const [fillsTotal, setFillsTotal] = useState(5);
  const [intervalSecs, setIntervalSecs] = useState(300);
  const [maxCostBps, setMaxCostBps] = useState(150);
  const [limitPriceStr, setLimitPriceStr] = useState('');

  const [dcaCfg, setDcaCfg] = useState<DcaValidationConfig>(DEFAULT_DCA_CFG);
  const [plans, setPlans] = useState<DcaPlanDto[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);

  const loadDcaData = useCallback(async () => {
    fetchOnChainDcaConfig(connection)
      .then((c) => {
        setDcaCfg(c);
        setIntervalSecs((prev) => Math.max(prev, c.minIntervalSecs));
      })
      .catch(() => {});

    if (wallet.publicKey) {
      try {
        const res = await getDcaPlans(wallet.publicKey.toBase58(), 'all');
        setPlans(res.plans.filter((p) => p.pool === pool.poolAddress));
      } catch {
        setPlans([]);
      }
    } else {
      setPlans([]);
    }
  }, [connection, wallet.publicKey, pool.poolAddress]);

  useEffect(() => {
    loadDcaData();
  }, [loadDcaData]);

  const inDecimals = side === 0 ? pool.quoteDecimals : pool.decimals;
  const totalInRaw = parseUnits(totalInStr, inDecimals) ?? 0n;

  const ownerOpenLamports = useMemo(() => {
    const baseReserve = BigInt(pool.baseReserve || '0');
    const quoteReserve = BigInt(pool.quoteReserve || '0');
    return plans
      .filter((p) => p.status === 'active')
      .reduce((acc, p) => {
        const totalIn = BigInt(p.totalIn || '0');
        if (p.side === 'sell') {
          return acc + (baseReserve > 0n ? (totalIn * quoteReserve) / baseReserve : 0n);
        }
        return acc + totalIn;
      }, 0n);
  }, [plans, pool.baseReserve, pool.quoteReserve]);

  const limitParsed = useMemo(
    () => parseLimitPriceRatio(limitPriceStr, pool.decimals, pool.quoteDecimals),
    [limitPriceStr, pool.decimals, pool.quoteDecimals],
  );

  const validation = useMemo(
    () =>
      validateDcaDraft(
        {
          side,
          totalIn: totalInRaw,
          fillsTotal,
          intervalSecs,
          maxCostBps,
        },
        {
          config: dcaCfg,
          pool: {
            baseReserve: BigInt(pool.baseReserve || '0'),
            quoteReserve: BigInt(pool.quoteReserve || '0'),
          },
          ownerOpenLamports,
        },
      ),
    [side, totalInRaw, fillsTotal, intervalSecs, maxCostBps, dcaCfg, pool.baseReserve, pool.quoteReserve, ownerOpenLamports],
  );

  async function handleCreatePlan() {
    if (!wallet.publicKey || !validation.ok || totalInRaw <= 0n || !limitParsed.valid) return;
    setSubmitting(true);
    try {
      const { limitNum, limitDen } = limitParsed;

      const nonce = BigInt(Date.now());
      const tx = buildCreateDcaPlanTx({
        owner: wallet.publicKey,
        pool: new PublicKey(pool.poolAddress),
        baseMint: new PublicKey(pool.baseMint),
        quoteMint: new PublicKey(pool.quoteMint),
        nonce,
        side,
        totalIn: totalInRaw,
        fillsTotal,
        intervalSecs,
        maxCostBps,
        limitNum,
        limitDen,
      });

      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'DCA plan created',
        detail: `${fillsTotal} slices scheduled every ${formatDurationSecs(intervalSecs)}.`,
        txSignature: sig,
      });
      await loadDcaData();
      onSuccess();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Create DCA failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelPlan(plan: DcaPlanDto) {
    if (!wallet.publicKey) return;
    setCancelling(plan.address);
    try {
      const tx = buildCancelDcaPlanTx({
        owner: wallet.publicKey,
        plan: new PublicKey(plan.address),
        baseMint: new PublicKey(plan.baseMint),
        quoteMint: new PublicKey(plan.quoteMint),
        side: plan.side === 'buy' ? 0 : 1,
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'DCA plan closed',
        detail: 'Remaining escrow tokens and rent returned.',
        txSignature: sig,
      });
      await loadDcaData();
      onSuccess();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Cancel DCA failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setCancelling(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 rounded-full border border-[var(--line)] bg-[var(--ink-2)] p-1">
        <button
          type="button"
          onClick={() => setSide(0)}
          className={`rounded-full py-1.5 text-xs font-bold ${
            side === 0 ? 'bg-[var(--brand)] text-[var(--on-brand)]' : 'text-[var(--text-3)]'
          }`}
        >
          DCA Buy {pool.symbol}
        </button>
        <button
          type="button"
          onClick={() => setSide(1)}
          className={`rounded-full py-1.5 text-xs font-bold ${
            side === 1 ? 'bg-[var(--down)] text-white' : 'text-[var(--text-3)]'
          }`}
        >
          DCA Sell {pool.symbol}
        </button>
      </div>

      <div>
        <label className="block text-xs text-[var(--text-3)] mb-1.5">
          Total {side === 0 ? pool.quoteSymbol : pool.symbol} input
        </label>
        <input
          type="text"
          inputMode="decimal"
          value={totalInStr}
          onChange={(e) => setTotalInStr(e.target.value)}
          className="num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2 text-sm text-[var(--text-1)] focus:border-[var(--brand-line)] focus:outline-none"
        />
      </div>

      <div className="grid grid-cols-2 gap-2.5 text-xs">
        <label className="block">
          <span className="text-[var(--text-3)]">Fills count</span>
          <input
            type="number"
            min={2}
            max={100}
            value={fillsTotal}
            onChange={(e) => setFillsTotal(Math.max(2, Number(e.target.value)))}
            className="mt-1 num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-2.5 py-2 text-[var(--text-1)]"
          />
        </label>
        <label className="block">
          <span className="text-[var(--text-3)]">Interval (secs)</span>
          <input
            type="number"
            min={dcaCfg.minIntervalSecs}
            step={60}
            value={intervalSecs}
            onChange={(e) => setIntervalSecs(Number(e.target.value))}
            className="mt-1 num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-2.5 py-2 text-[var(--text-1)]"
          />
        </label>
        <label className="block">
          <span className="text-[var(--text-3)]">Max slippage (bps)</span>
          <input
            type="number"
            min={50}
            max={500}
            value={maxCostBps}
            onChange={(e) => setMaxCostBps(Number(e.target.value))}
            className="mt-1 num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-2.5 py-2 text-[var(--text-1)]"
          />
        </label>
        <label className="block">
          <span className="text-[var(--text-3)]">Limit price (optional)</span>
          <input
            type="text"
            inputMode="decimal"
            placeholder="None"
            value={limitPriceStr}
            onChange={(e) => setLimitPriceStr(e.target.value)}
            className="mt-1 num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-2.5 py-2 text-[var(--text-1)]"
          />
        </label>
      </div>

      <dl className="space-y-1.5 rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/60 p-3 text-xs">
        <div className="flex justify-between">
          <dt className="text-[var(--text-3)]">Per slice</dt>
          <dd className="num text-[var(--text-1)]">
            {fillsTotal > 0 ? `${formatUnits(totalInRaw / BigInt(fillsTotal), inDecimals, 4)}` : '–'}{' '}
            {side === 0 ? pool.quoteSymbol : pool.symbol}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-[var(--text-3)]">Total duration</dt>
          <dd className="num text-[var(--text-2)]">
            {formatDurationSecs(fillsTotal * intervalSecs)}
          </dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-[var(--text-3)]">Keeper fee budget</dt>
          <dd className="num text-[var(--text-2)]">
            {formatUnits(validation.keeperFeeBudget, 9, 4)} SOL
          </dd>
        </div>
      </dl>

      {!validation.ok && (
        <ul className="space-y-1 rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-wash)] p-2.5 text-xs text-[var(--warn)]">
          {validation.problems.slice(0, 3).map((p) => (
            <li key={p.code}>{p.message}</li>
          ))}
        </ul>
      )}

      {!limitParsed.valid && (
        <p className="rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-wash)] p-2.5 text-xs text-[var(--warn)]">
          Limit price must be a positive decimal number in {pool.quoteSymbol} per {pool.symbol}.
        </p>
      )}

      <button
        type="button"
        disabled={!wallet.publicKey || !validation.ok || !limitParsed.valid || submitting}
        onClick={handleCreatePlan}
        className="w-full rounded-lg bg-[var(--brand)] py-3 text-sm font-bold text-[var(--on-brand)] transition-colors hover:bg-[var(--brand-hi)] disabled:cursor-not-allowed disabled:bg-[var(--ink-3)] disabled:text-[var(--text-3)]"
      >
        {!wallet.publicKey ? 'Connect wallet' : submitting ? 'Creating DCA…' : 'Start DCA plan'}
      </button>

      {plans.length > 0 && (
        <div className="pt-3 border-t border-[var(--line)] space-y-2">
          <h4 className="text-xs font-semibold text-[var(--text-2)]">
            Your DCA plans ({plans.length})
          </h4>
          {plans.map((plan) => (
            <div
              key={plan.address}
              className="rounded-lg border border-[var(--line)] bg-[var(--ink-2)] p-2.5 text-xs space-y-1.5"
            >
              <div className="flex items-center justify-between">
                <span className="num font-semibold text-[var(--text-1)]">
                  {plan.side.toUpperCase()} · {shortenAddress(plan.address)}
                </span>
                <span className="rounded bg-[var(--ink-3)] px-2 py-0.5 text-[11px] font-semibold uppercase text-[var(--brand)]">
                  {plan.status} ({plan.fillsDone}/{plan.fillsTotal})
                </span>
              </div>
              <div className="flex justify-between text-[var(--text-3)] num">
                <span>Spent: {formatUnits(plan.spentIn, plan.side === 'buy' ? pool.quoteDecimals : pool.decimals, 4)}</span>
                <span>Total: {formatUnits(plan.totalIn, plan.side === 'buy' ? pool.quoteDecimals : pool.decimals, 4)}</span>
              </div>
              {(() => {
                const limitUi = formatLimitPriceUi(
                  plan.limitNum,
                  plan.limitDen,
                  pool.decimals,
                  pool.quoteDecimals,
                );
                if (limitUi == null) return null;
                return (
                  <div className="text-[11px] text-[var(--text-3)] num">
                    Limit: {formatPrice(limitUi)} {pool.quoteSymbol}/{pool.symbol}
                  </div>
                );
              })()}
              {plan.status !== 'closed' && (
                <button
                  type="button"
                  disabled={cancelling === plan.address}
                  onClick={() => handleCancelPlan(plan)}
                  className="w-full rounded border border-[var(--line-strong)] bg-[var(--ink-3)] py-1.5 text-xs font-semibold text-[var(--text-1)] hover:border-[var(--down)] hover:text-[var(--down)]"
                >
                  {cancelling === plan.address ? 'Closing…' : 'Cancel / Close plan'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
