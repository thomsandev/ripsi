import { useCallback, useEffect, useMemo, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import {
  bandPrices,
  buildCloseBandPositionTx,
  buildCreateBandPositionTx,
  buildOwnerWithdrawBandTx,
  validateBandDraft,
  type BandConfigDto,
  type BandPositionDto,
  type BandValidationConfig,
  type PoolDto,
} from '@juice-clone/sdk';
import { getBandConfig, getBandPositions } from '../../lib/api';
import { fetchOnChainBandConfig, sendAndConfirmWalletTx } from '../../lib/chain';
import { formatUnits, parseUnits, shortenAddress } from '../../lib/format';
import { useToast } from '../../context/ToastContext';

interface BandPanelProps {
  pool: PoolDto;
  onSuccess: () => void;
}

const DEFAULT_CFG: BandValidationConfig = {
  paused: false,
  minPositionLamports: 100_000_000n,
  maxPositionLamports: 50_000_000_000n,
  maxOwnerLamports: 100_000_000_000n,
  maxTotalLamports: 1_000_000_000_000n,
  totalOpenLamports: 0n,
  minRealQuote: 100_000_000n,
  minGapSecs: 60,
  maxLifetimeSecs: 90 * 86_400,
  feeEntryLamports: 2_000_000n,
  feeExitLamports: 2_000_000n,
  closeRewardLamports: 1_000_000n,
  protocolFeeBps: 5,
};

function dtoToValidationConfig(c: BandConfigDto): BandValidationConfig {
  return {
    paused: c.paused,
    minPositionLamports: BigInt(c.minPositionLamports),
    maxPositionLamports: BigInt(c.maxPositionLamports),
    maxOwnerLamports: BigInt(c.maxOwnerLamports),
    maxTotalLamports: BigInt(c.maxTotalLamports),
    totalOpenLamports: BigInt(c.totalOpenLamports),
    minRealQuote: BigInt(c.minRealQuote),
    minGapSecs: Number(c.minGapSecs),
    maxLifetimeSecs: Number(c.maxLifetimeSecs),
    feeEntryLamports: BigInt(c.feeEntryLamports),
    feeExitLamports: BigInt(c.feeExitLamports),
    closeRewardLamports: BigInt(c.closeRewardLamports),
    protocolFeeBps: c.protocolFeeBps,
  };
}

export function BandPanel({ pool, onSuccess }: BandPanelProps) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const { pushToast } = useToast();

  const [depositStr, setDepositStr] = useState('0.5');
  const [lowerBps, setLowerBps] = useState(2000);
  const [upperBps, setUpperBps] = useState(2000);
  const [hysteresisBps, setHysteresisBps] = useState(300);
  const [withdrawBps, setWithdrawBps] = useState(10000);
  const [waitMode, setWaitMode] = useState<0 | 1>(0);
  const [trailing, setTrailing] = useState(false);
  const [cycles, setCycles] = useState(10);
  const [minGapSecs, setMinGapSecs] = useState(1800);
  const [maxReentriesPerDay, setMaxReentriesPerDay] = useState(4);
  const [maxCostBps, setMaxCostBps] = useState(150);
  const [lifetimeDays, setLifetimeDays] = useState(30);

  const [bandCfg, setBandCfg] = useState<BandValidationConfig>(DEFAULT_CFG);
  const [keeperPk, setKeeperPk] = useState<PublicKey | null>(null);
  const [allPositions, setAllPositions] = useState<BandPositionDto[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [busyPos, setBusyPos] = useState<string | null>(null);

  const loadBandData = useCallback(async () => {
    try {
      const cfgRes = await getBandConfig();
      const cfg = dtoToValidationConfig(cfgRes.config);
      setBandCfg(cfg);
      setMinGapSecs((prev) => Math.max(prev, cfg.minGapSecs));
    } catch {
      fetchOnChainBandConfig(connection)
        .then((c) => {
          setBandCfg(c);
          setKeeperPk(c.keeper);
          setMinGapSecs((prev) => Math.max(prev, c.minGapSecs));
        })
        .catch(() => {});
    }
    if (wallet.publicKey) {
      try {
        const posRes = await getBandPositions(wallet.publicKey.toBase58(), 'all');
        setAllPositions(posRes.positions);
      } catch {
        setAllPositions([]);
      }
    } else {
      setAllPositions([]);
    }
  }, [connection, wallet.publicKey]);

  useEffect(() => {
    loadBandData();
  }, [loadBandData]);

  const positions = useMemo(
    () => allPositions.filter((p) => p.pool === pool.poolAddress),
    [allPositions, pool.poolAddress],
  );

  const ownerOpenLamports = useMemo(
    () =>
      allPositions
        .filter((p) => p.status !== 'closed')
        .reduce((acc, p) => acc + BigInt(p.depositLamports), 0n),
    [allPositions],
  );

  const maxHyst = Math.max(100, Math.floor(Math.min(lowerBps, upperBps) / 2 / 100) * 100);
  const clampedHyst = Math.min(hysteresisBps, maxHyst);

  const validation = useMemo(() => {
    const dep = parseUnits(depositStr, pool.quoteDecimals) ?? 0n;
    const poolFeeBps = pool.lpFeeBps + pool.protocolFeeBps + pool.creatorFeeBps;
    return validateBandDraft(
      {
        depositLamports: dep,
        cycles,
        lowerBps,
        upperBps,
        hysteresisBps: clampedHyst,
        trailing,
        withdrawBps,
        waitMode,
        minGapSecs: Math.max(minGapSecs, bandCfg.minGapSecs),
        maxReentriesPerDay,
        maxCostBps,
        lifetimeSecs: lifetimeDays * 86_400,
      },
      {
        config: bandCfg,
        poolQuoteReserve: BigInt(pool.quoteReserve || '0'),
        poolFeeBps,
        ownerOpenLamports,
      },
    );
  }, [
    depositStr,
    pool.quoteDecimals,
    pool.lpFeeBps,
    pool.protocolFeeBps,
    pool.creatorFeeBps,
    pool.quoteReserve,
    cycles,
    lowerBps,
    upperBps,
    clampedHyst,
    trailing,
    withdrawBps,
    waitMode,
    minGapSecs,
    maxReentriesPerDay,
    maxCostBps,
    lifetimeDays,
    bandCfg,
    ownerOpenLamports,
  ]);

  const levels = useMemo(
    () => bandPrices(pool.priceQuote || 1, { lowerBps, upperBps, hysteresisBps: clampedHyst }),
    [pool.priceQuote, lowerBps, upperBps, clampedHyst],
  );

  async function handleCreate() {
    if (!wallet.publicKey || !validation.ok) return;
    const dep = parseUnits(depositStr, pool.quoteDecimals);
    if (!dep || dep <= 0n) return;
    setSubmitting(true);
    try {
      const nonce = BigInt(Date.now());
      const tx = buildCreateBandPositionTx({
        owner: wallet.publicKey,
        pool: new PublicKey(pool.poolAddress),
        baseMint: new PublicKey(pool.baseMint),
        quoteMint: new PublicKey(pool.quoteMint),
        lpMint: new PublicKey(pool.lpMint),
        nonce,
        depositLamports: dep,
        cycles,
        lowerBps,
        upperBps,
        hysteresisBps: clampedHyst,
        trailing,
        withdrawBps,
        waitMode,
        minGapSecs: Math.max(minGapSecs, bandCfg.minGapSecs),
        maxReentriesPerDay,
        maxCostBps,
        lifetimeSecs: lifetimeDays * 86_400,
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, tx);
      pushToast({
        tone: 'success',
        title: 'Band position created',
        detail: `Automated -${(lowerBps / 100).toFixed(0)}% / +${(upperBps / 100).toFixed(0)}% band active.`,
        txSignature: sig,
      });
      await loadBandData();
      onSuccess();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Band creation failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleOwnerWithdrawAndClose(pos: BandPositionDto) {
    if (!wallet.publicKey) return;
    setBusyPos(pos.address);
    try {
      const cfg = keeperPk ? { keeper: keeperPk } : await fetchOnChainBandConfig(connection);
      const posPk = new PublicKey(pos.address);
      if (pos.status === 'in') {
        const wTx = buildOwnerWithdrawBandTx({
          owner: wallet.publicKey,
          position: posPk,
          pool: new PublicKey(pos.pool),
          baseMint: new PublicKey(pos.baseMint),
          quoteMint: new PublicKey(pos.quoteMint),
          lpMint: new PublicKey(pos.lpMint),
          deactivate: true,
        });
        await sendAndConfirmWalletTx(connection, wallet, wTx);
      }
      const cTx = buildCloseBandPositionTx({
        owner: wallet.publicKey,
        keeper: cfg.keeper,
        position: posPk,
        baseMint: new PublicKey(pos.baseMint),
        quoteMint: new PublicKey(pos.quoteMint),
        lpMint: new PublicKey(pos.lpMint),
      });
      const sig = await sendAndConfirmWalletTx(connection, wallet, cTx);
      pushToast({
        tone: 'success',
        title: 'Band position closed',
        detail: 'Escrow funds and rent returned to your wallet.',
        txSignature: sig,
      });
      await loadBandData();
      onSuccess();
    } catch (err) {
      pushToast({
        tone: 'error',
        title: 'Close band failed',
        detail: err instanceof Error ? err.message : 'Transaction failed',
      });
    } finally {
      setBusyPos(null);
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <div className="flex justify-between text-xs text-[var(--text-3)] mb-1.5">
          <span>Deposit ({pool.quoteSymbol})</span>
          <span className="num">
            Min {formatUnits(bandCfg.minPositionLamports, pool.quoteDecimals, 2)}
          </span>
        </div>
        <input
          type="text"
          inputMode="decimal"
          value={depositStr}
          onChange={(e) => setDepositStr(e.target.value)}
          className="num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2 text-sm text-[var(--text-1)] focus:border-[var(--brand-line)] focus:outline-none"
        />
      </div>

      <div className="space-y-2.5 rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/60 p-3">
        <div className="flex justify-between text-xs">
          <span className="text-[var(--text-3)]">Lower band</span>
          <strong className="num text-[var(--down)]">-{(lowerBps / 100).toFixed(0)}%</strong>
        </div>
        <input
          type="range"
          min={500}
          max={5000}
          step={100}
          value={lowerBps}
          onChange={(e) => setLowerBps(Number(e.target.value))}
          className="juice-range"
        />

        <div className="flex justify-between text-xs pt-1">
          <span className="text-[var(--text-3)]">Upper band</span>
          <strong className="num text-[var(--brand)]">+{(upperBps / 100).toFixed(0)}%</strong>
        </div>
        <input
          type="range"
          min={500}
          max={5000}
          step={100}
          value={upperBps}
          onChange={(e) => setUpperBps(Number(e.target.value))}
          className="juice-range"
        />

        <div className="flex justify-between text-xs pt-1">
          <span className="text-[var(--text-3)]">Hysteresis buffer</span>
          <strong className="num text-[var(--text-1)]">{(clampedHyst / 100).toFixed(0)}%</strong>
        </div>
        <input
          type="range"
          min={100}
          max={Math.max(100, maxHyst)}
          step={100}
          value={clampedHyst}
          onChange={(e) => setHysteresisBps(Number(e.target.value))}
          className="juice-range"
        />

        <div className="grid grid-cols-2 gap-2 pt-2 text-[11px] num text-[var(--text-3)]">
          <div>Exit below: {levels.exitBelow.toPrecision(4)}</div>
          <div className="text-right">Exit above: {levels.exitAbove.toPrecision(4)}</div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs">
        <div>
          <span className="block text-[var(--text-3)] mb-1">Out-of-range mode</span>
          <select
            value={waitMode}
            onChange={(e) => setWaitMode(Number(e.target.value) as 0 | 1)}
            className="w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-2.5 py-2 text-xs text-[var(--text-1)]"
          >
            <option value={0}>Keep both tokens</option>
            <option value={1}>Hold out-of-range</option>
          </select>
        </div>
        <div>
          <span className="block text-[var(--text-3)] mb-1">Withdraw %</span>
          <select
            value={withdrawBps}
            onChange={(e) => setWithdrawBps(Number(e.target.value))}
            className="w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-2.5 py-2 text-xs text-[var(--text-1)]"
          >
            <option value={5000}>50%</option>
            <option value={7500}>75%</option>
            <option value={10000}>100%</option>
          </select>
        </div>
      </div>

      <details className="rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/40 px-3 py-2 text-xs">
        <summary className="cursor-pointer font-semibold text-[var(--text-2)]">
          Advanced parameters
        </summary>
        <div className="mt-3 grid grid-cols-2 gap-2.5">
          <label className="block">
            <span className="text-[var(--text-3)]">Cycles (1–100)</span>
            <input
              type="number"
              min={1}
              max={100}
              value={cycles}
              onChange={(e) => setCycles(Number(e.target.value))}
              className="mt-1 num w-full rounded border border-[var(--line)] bg-[var(--ink-2)] px-2 py-1.5"
            />
          </label>
          <label className="block">
            <span className="text-[var(--text-3)]">Lifetime (days)</span>
            <input
              type="number"
              min={1}
              max={90}
              value={lifetimeDays}
              onChange={(e) => setLifetimeDays(Number(e.target.value))}
              className="mt-1 num w-full rounded border border-[var(--line)] bg-[var(--ink-2)] px-2 py-1.5"
            />
          </label>
          <label className="block">
            <span className="text-[var(--text-3)]">Min gap (secs)</span>
            <input
              type="number"
              min={bandCfg.minGapSecs}
              max={604800}
              value={minGapSecs}
              onChange={(e) => setMinGapSecs(Number(e.target.value))}
              className="mt-1 num w-full rounded border border-[var(--line)] bg-[var(--ink-2)] px-2 py-1.5"
            />
          </label>
          <label className="block">
            <span className="text-[var(--text-3)]">Max cost (bps)</span>
            <input
              type="number"
              min={50}
              max={300}
              value={maxCostBps}
              onChange={(e) => setMaxCostBps(Number(e.target.value))}
              className="mt-1 num w-full rounded border border-[var(--line)] bg-[var(--ink-2)] px-2 py-1.5"
            />
          </label>
          <label className="block">
            <span className="text-[var(--text-3)]">Max reentries/day</span>
            <input
              type="number"
              min={1}
              max={6}
              value={maxReentriesPerDay}
              onChange={(e) => setMaxReentriesPerDay(Number(e.target.value))}
              className="mt-1 num w-full rounded border border-[var(--line)] bg-[var(--ink-2)] px-2 py-1.5"
            />
          </label>
          <label className="flex items-center gap-2 pt-4">
            <input
              type="checkbox"
              checked={trailing}
              onChange={(e) => setTrailing(e.target.checked)}
              className="accent-[var(--brand)]"
            />
            <span className="text-[var(--text-2)]">Trailing centre</span>
          </label>
        </div>
      </details>

      <dl className="space-y-1.5 rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/60 p-3 text-xs">
        <div className="flex justify-between">
          <dt className="text-[var(--text-3)]">Prepaid keeper budget</dt>
          <dd className="num text-[var(--text-1)]">{formatUnits(validation.feeBudget, 9, 4)} SOL</dd>
        </div>
      </dl>

      {!validation.ok && (
        <ul className="space-y-1 rounded-lg border border-[var(--warn)]/40 bg-[var(--warn-wash)] p-2.5 text-xs text-[var(--warn)]">
          {validation.problems.slice(0, 3).map((p) => (
            <li key={p.code}>{p.message}</li>
          ))}
        </ul>
      )}

      <button
        type="button"
        disabled={!wallet.publicKey || !validation.ok || submitting}
        onClick={handleCreate}
        className="w-full rounded-lg bg-[var(--brand)] py-3 text-sm font-bold text-[var(--on-brand)] transition-colors hover:bg-[var(--brand-hi)] disabled:cursor-not-allowed disabled:bg-[var(--ink-3)] disabled:text-[var(--text-3)]"
      >
        {!wallet.publicKey
          ? 'Connect wallet'
          : submitting
            ? 'Creating Band…'
            : 'Create Band position'}
      </button>

      {positions.length > 0 && (
        <div className="pt-3 border-t border-[var(--line)] space-y-2">
          <h4 className="text-xs font-semibold text-[var(--text-2)]">
            Your Band positions ({positions.length})
          </h4>
          {positions.map((pos) => (
            <div
              key={pos.address}
              className="rounded-lg border border-[var(--line)] bg-[var(--ink-2)] p-2.5 text-xs space-y-1.5"
            >
              <div className="flex items-center justify-between">
                <span className="num font-semibold text-[var(--text-1)]">
                  {shortenAddress(pos.address)}
                </span>
                <span className="rounded bg-[var(--ink-3)] px-2 py-0.5 text-[11px] font-semibold uppercase text-[var(--brand)]">
                  {pos.status}
                </span>
              </div>
              <div className="flex justify-between text-[var(--text-3)] num">
                <span>
                  -{(pos.lowerBps / 100).toFixed(0)}% / +{(pos.upperBps / 100).toFixed(0)}%
                </span>
                <span>
                  {formatUnits(pos.depositLamports, pool.quoteDecimals, 3)} {pool.quoteSymbol}
                </span>
              </div>
              {pos.status !== 'closed' && (
                <button
                  type="button"
                  disabled={busyPos === pos.address}
                  onClick={() => handleOwnerWithdrawAndClose(pos)}
                  className="w-full rounded border border-[var(--line-strong)] bg-[var(--ink-3)] py-1.5 text-xs font-semibold text-[var(--text-1)] hover:border-[var(--down)] hover:text-[var(--down)]"
                >
                  {busyPos === pos.address ? 'Closing…' : 'Withdraw & Close'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
