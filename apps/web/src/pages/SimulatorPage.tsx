import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { bandPrices, type PoolDto, type SeriesPoint } from '@juice-clone/sdk';
import { getPools, getPoolSeries } from '../lib/api';
import { formatPct, formatSol, shortenAddress } from '../lib/format';
import { SimChart, type SimPoint } from '../components/SimChart';

type SimMode = 'lp' | 'band' | 'pulse' | 'range';
type SimRange = '1d' | '7d' | '30d';

function generateSyntheticSeries(range: SimRange, seedPrice = 0.00042): SeriesPoint[] {
  const stepSecs = range === '1d' ? 300 : 3600;
  const count = range === '1d' ? 144 : range === '7d' ? 168 : 360;
  const now = Math.floor(Date.now() / stepSecs) * stepSecs;
  const points: SeriesPoint[] = [];
  let price = seedPrice;
  let cumVol = 120;

  for (let i = 0; i < count; i++) {
    const t = now - (count - 1 - i) * stepSecs;
    const wave =
      Math.sin(i * 0.22) * 0.032 +
      Math.cos(i * 0.09) * 0.025 +
      Math.sin(i * 0.53) * 0.014;
    price = Math.max(seedPrice * 0.25, seedPrice * (1 + wave * 3.2));
    const stepVol = 3.5 + Math.abs(Math.sin(i * 0.41)) * 9.5;
    cumVol += stepVol;
    points.push([t, price, price * 140, cumVol * 140]);
  }
  return points;
}

function runSimulation(
  series: SeriesPoint[],
  opts: {
    mode: SimMode;
    depositSol: number;
    lowerBps: number;
    upperBps: number;
    hysteresisBps: number;
    withdrawBps: number;
    waitMode: 0 | 1;
    feeBps: number;
    tvlUsd: number;
  },
) {
  if (series.length < 2 || !Number.isFinite(opts.depositSol) || opts.depositSol <= 0) {
    return null;
  }

  const p0 = series[0][1] > 0 ? series[0][1] : 1;
  const halfSol = opts.depositSol / 2;
  const halfBase = halfSol / p0;
  const lpFeeFrac = opts.feeBps / 10_000;
  const swapFeeFrac = 0.003;

  let lpValueTokens = halfBase;
  let lpValueSol = halfSol;

  // Strategy state
  let stratInPool = opts.mode !== 'range';
  let stratBase = halfBase;
  let stratSol = halfSol;
  let centrePrice = p0;
  let exits = 0;
  let reentries = 0;
  let inSteps = 0;
  let feesEarnedSol = 0;
  let keeperCostSol = 0;

  // For range orders mode, split deposit into passive limit levels above/below p0
  const rangeSoldFraction = 0;
  void rangeSoldFraction;

  const points: SimPoint[] = [];

  for (let i = 0; i < series.length; i++) {
    const [t, price, , volUsd] = series[i];
    const prevPrice = i > 0 ? series[i - 1][1] : price;
    const prevVolUsd = i > 0 ? series[i - 1][3] : volUsd;
    const stepVolUsd = Math.max(0, volUsd - prevVolUsd);
    const estTvl = opts.tvlUsd > 100 ? opts.tvlUsd : 25_000;
    const stepFeeYield = (stepVolUsd * lpFeeFrac) / estTvl;

    // Update plain constant-product LP reserves along price path
    if (i > 0 && price > 0 && prevPrice > 0) {
      const kLp = lpValueTokens * lpValueSol;
      const nextBase = Math.sqrt(kLp / price);
      const nextSol = Math.sqrt(kLp * price);
      const lpFees = (nextSol * 2) * stepFeeYield;
      lpValueTokens = nextBase;
      lpValueSol = nextSol + lpFees / 2;
    }

    const plainLpTotal = lpValueTokens * price + lpValueSol;
    const hold5050 = halfBase * price + halfSol;

    // Strategy logic
    if (opts.mode === 'lp') {
      stratBase = lpValueTokens;
      stratSol = lpValueSol;
      inSteps++;
    } else if (opts.mode === 'band' || opts.mode === 'pulse') {
      const levels = bandPrices(centrePrice, {
        lowerBps: opts.lowerBps,
        upperBps: opts.upperBps,
        hysteresisBps: opts.hysteresisBps,
      });

      if (stratInPool) {
        if (i > 0 && price > 0) {
          const kStrat = stratBase * stratSol;
          const nextB = Math.sqrt(kStrat / price);
          const nextS = Math.sqrt(kStrat * price);
          const earned = nextS * 2 * stepFeeYield;
          feesEarnedSol += earned;
          stratBase = nextB;
          stratSol = nextS + earned / 2;
        }
        if (price < levels.exitBelow || price > levels.exitAbove) {
          // Exit band
          const frac = opts.withdrawBps / 10_000;
          if (opts.waitMode === 1 && frac > 0) {
            if (price < levels.exitBelow) {
              // Convert SOL side to base token
              stratBase += (stratSol * frac * (1 - swapFeeFrac)) / price;
              stratSol *= 1 - frac;
            } else {
              // Convert base token to SOL
              stratSol += stratBase * frac * price * (1 - swapFeeFrac);
              stratBase *= 1 - frac;
            }
          }
          stratInPool = false;
          exits++;
          keeperCostSol += 0.002;
        } else {
          inSteps++;
        }
      } else {
        if (price >= levels.reenterLow && price <= levels.reenterHigh) {
          // Rebalance 50/50 and re-enter
          const totalVal = stratBase * price + stratSol;
          const rebalanceFee = totalVal * 0.25 * swapFeeFrac;
          const netVal = Math.max(0, totalVal - rebalanceFee);
          stratBase = netVal / 2 / price;
          stratSol = netVal / 2;
          stratInPool = true;
          reentries++;
          keeperCostSol += 0.002;
          inSteps++;
        }
      }
    } else {
      // Range ladder approximation: take profit above p0, accumulate dips below p0
      const ratio = price / p0;
      if (ratio > 1 + opts.upperBps / 10_000) {
        stratSol += stratBase * price * (1 - swapFeeFrac);
        stratBase = 0;
        stratInPool = false;
      } else if (ratio < 1 - opts.lowerBps / 10_000) {
        stratBase += (stratSol * (1 - swapFeeFrac)) / price;
        stratSol = 0;
        stratInPool = false;
      } else {
        inSteps++;
      }
    }

    const strategyTotal = Math.max(0, stratBase * price + stratSol - keeperCostSol);

    points.push({
      t,
      price,
      strategySol: strategyTotal,
      lpSol: plainLpTotal,
      hold5050Sol: hold5050,
      holdSol: opts.depositSol,
      inBand: stratInPool,
    });
  }

  const last = points[points.length - 1];
  return {
    points,
    summary: {
      endStrategy: last.strategySol,
      endLp: last.lpSol,
      endHold5050: last.hold5050Sol,
      endHoldSol: last.holdSol,
      vsLp: last.strategySol - last.lpSol,
      vsHold5050: last.strategySol - last.hold5050Sol,
      feesEarnedSol,
      keeperCostSol,
      exits,
      reentries,
      inRangePct: (inSteps / points.length) * 100,
    },
  };
}

export function SimulatorPage() {
  const { id: routePoolId } = useParams<{ id?: string }>();

  const [pools, setPools] = useState<PoolDto[]>([]);
  const [selectedPoolId, setSelectedPoolId] = useState<string>(routePoolId || '');
  const [range, setRange] = useState<SimRange>('7d');
  const [mode, setMode] = useState<SimMode>('band');
  const [depositSol, setDepositSol] = useState(2);
  const [lowerBps, setLowerBps] = useState(2000);
  const [upperBps, setUpperBps] = useState(2000);
  const [hysteresisBps, setHysteresisBps] = useState(300);
  const [withdrawBps, setWithdrawBps] = useState(10000);
  const [waitMode, setWaitMode] = useState<0 | 1>(0);

  const [series, setSeries] = useState<SeriesPoint[]>([]);
  const [isSynthetic, setIsSynthetic] = useState(false);

  useEffect(() => {
    getPools({ limit: 30, sort: 'volume', includeSuspect: true, includeUnverified: true })
      .then((res) => {
        setPools(res.pools);
        if (res.pools.length > 0) {
          setSelectedPoolId((prev) => prev || res.pools[0].id);
        }
      })
      .catch(() => {});
  }, []);

  const activePool = useMemo(
    () => pools.find((p) => p.id === selectedPoolId || p.poolAddress === selectedPoolId) ?? null,
    [pools, selectedPoolId],
  );

  useEffect(() => {
    let active = true;
    if (!selectedPoolId) {
      setSeries(generateSyntheticSeries(range));
      setIsSynthetic(true);
      return;
    }

    getPoolSeries(selectedPoolId, range)
      .then((res) => {
        if (!active) return;
        if (res.points.length >= 2) {
          setSeries(res.points);
          setIsSynthetic(false);
        } else {
          setSeries(generateSyntheticSeries(range, activePool?.priceSol || 0.00042));
          setIsSynthetic(true);
        }
      })
      .catch(() => {
        if (!active) return;
        setSeries(generateSyntheticSeries(range, activePool?.priceSol || 0.00042));
        setIsSynthetic(true);
      });

    return () => {
      active = false;
    };
  }, [selectedPoolId, range, activePool?.priceSol]);

  const effectiveBps = useMemo(() => {
    if (mode !== 'pulse') {
      return { lo: lowerBps, hi: upperBps };
    }
    // Pulse computes width from empirical log-return volatility
    if (series.length < 3) return { lo: 1500, hi: 1500 };
    const rets: number[] = [];
    for (let i = 1; i < series.length; i++) {
      if (series[i - 1][1] > 0 && series[i][1] > 0) {
        rets.push(Math.log(series[i][1] / series[i - 1][1]));
      }
    }
    const mean = rets.reduce((a, b) => a + b, 0) / Math.max(1, rets.length);
    const variance =
      rets.reduce((a, r) => a + (r - mean) ** 2, 0) / Math.max(1, rets.length - 1);
    const sigma = Math.sqrt(variance) * Math.sqrt(range === '1d' ? 288 : 24);
    const pulseBps = Math.min(5000, Math.max(500, Math.round(sigma * 10_000 * 1.5)));
    return { lo: pulseBps, hi: pulseBps };
  }, [mode, lowerBps, upperBps, series, range]);

  const sim = useMemo(
    () =>
      runSimulation(series, {
        mode,
        depositSol,
        lowerBps: effectiveBps.lo,
        upperBps: effectiveBps.hi,
        hysteresisBps: Math.min(
          hysteresisBps,
          Math.floor(Math.min(effectiveBps.lo, effectiveBps.hi) / 2),
        ),
        withdrawBps,
        waitMode,
        feeBps: activePool?.lpFeeBps ?? 20,
        tvlUsd: activePool?.liquidityUsd ?? 25_000,
      }),
    [series, mode, depositSol, effectiveBps, hysteresisBps, withdrawBps, waitMode, activePool],
  );

  return (
    <div className="mx-auto max-w-[1360px] px-4 py-8 sm:px-6 space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[var(--text-1)]">
            Strategy Simulator
          </h1>
          <p className="mt-1.5 text-sm text-[var(--text-2)]">
            Backtest Plain LP, Automated Band, Volatility Pulse, and Range strategies against
            50/50 HODL.
          </p>
        </div>
        <span
          className={`rounded-full border px-3 py-1 text-xs font-semibold ${
            isSynthetic
              ? 'border-[var(--warn)]/40 bg-[var(--warn-wash)] text-[var(--warn)]'
              : 'border-[var(--brand-line)] bg-[var(--brand-wash)] text-[var(--brand)]'
          }`}
        >
          {isSynthetic ? 'Synthetic Demo Series (no pool history)' : 'Live Indexed Pool Series'}
        </span>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Controls */}
        <section className="lg:col-span-4 surface-panel p-5 space-y-4">
          <div>
            <label className="block text-xs text-[var(--text-3)] mb-1.5">Pool</label>
            <select
              value={selectedPoolId}
              onChange={(e) => setSelectedPoolId(e.target.value)}
              className="w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3 py-2 text-sm text-[var(--text-1)]"
            >
              {pools.length === 0 ? (
                <option value="">Synthetic SOL Pair (Offline Demo)</option>
              ) : (
                pools.map((p) => (
                  <option key={p.poolAddress} value={p.id}>
                    {p.symbol}/{p.quoteSymbol} ({shortenAddress(p.poolAddress)})
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <span className="block text-xs text-[var(--text-3)] mb-1.5">Strategy Mode</span>
            <div className="grid grid-cols-4 rounded-full border border-[var(--line)] bg-[var(--ink-2)] p-1 text-xs font-semibold">
              {(
                [
                  ['lp', 'LP'],
                  ['band', 'Band'],
                  ['pulse', 'Pulse'],
                  ['range', 'Range'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setMode(k)}
                  className={`rounded-full py-1.5 transition-colors ${
                    mode === k
                      ? 'bg-[var(--brand)] text-[var(--on-brand)] font-bold'
                      : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <label className="block">
              <span className="text-[var(--text-3)]">Lookback Window</span>
              <select
                value={range}
                onChange={(e) => setRange(e.target.value as SimRange)}
                className="mt-1 w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-2.5 py-2 text-[var(--text-1)]"
              >
                <option value="1d">1 Day</option>
                <option value="7d">7 Days</option>
                <option value="30d">30 Days</option>
              </select>
            </label>
            <label className="block">
              <span className="text-[var(--text-3)]">Deposit (SOL)</span>
              <input
                type="number"
                min={0.1}
                max={1000}
                step={0.5}
                value={depositSol}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setDepositSol(Number.isFinite(next) ? Math.max(0.1, next) : 0.1);
                }}
                className="mt-1 num w-full rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-2.5 py-2 text-[var(--text-1)]"
              />
            </label>
          </div>

          {mode !== 'lp' && (
            <div className="space-y-3 rounded-lg border border-[var(--line)] bg-[var(--ink-2)]/60 p-3 text-xs">
              <div className="flex justify-between">
                <span className="text-[var(--text-3)]">Lower Bound</span>
                <strong className="num text-[var(--down)]">
                  -{(effectiveBps.lo / 100).toFixed(0)}%
                </strong>
              </div>
              {mode !== 'pulse' && (
                <input
                  type="range"
                  min={500}
                  max={5000}
                  step={100}
                  value={lowerBps}
                  onChange={(e) => setLowerBps(Number(e.target.value))}
                  className="juice-range"
                />
              )}

              <div className="flex justify-between">
                <span className="text-[var(--text-3)]">Upper Bound</span>
                <strong className="num text-[var(--brand)]">
                  +{(effectiveBps.hi / 100).toFixed(0)}%
                </strong>
              </div>
              {mode !== 'pulse' && (
                <input
                  type="range"
                  min={500}
                  max={5000}
                  step={100}
                  value={upperBps}
                  onChange={(e) => setUpperBps(Number(e.target.value))}
                  className="juice-range"
                />
              )}

              {(mode === 'band' || mode === 'pulse') && (
                <>
                  <div className="flex justify-between">
                    <span className="text-[var(--text-3)]">Hysteresis Buffer</span>
                    <strong className="num text-[var(--text-1)]">
                      {(hysteresisBps / 100).toFixed(0)}%
                    </strong>
                  </div>
                  <input
                    type="range"
                    min={100}
                    max={1000}
                    step={100}
                    value={hysteresisBps}
                    onChange={(e) => setHysteresisBps(Number(e.target.value))}
                    className="juice-range"
                  />

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <select
                      value={waitMode}
                      onChange={(e) => setWaitMode(Number(e.target.value) as 0 | 1)}
                      className="rounded border border-[var(--line)] bg-[var(--ink-2)] px-2 py-1.5"
                    >
                      <option value={0}>Keep both</option>
                      <option value={1}>Hold out-of-range</option>
                    </select>
                    <select
                      value={withdrawBps}
                      onChange={(e) => setWithdrawBps(Number(e.target.value))}
                      className="rounded border border-[var(--line)] bg-[var(--ink-2)] px-2 py-1.5"
                    >
                      <option value={5000}>Exit 50%</option>
                      <option value={7500}>Exit 75%</option>
                      <option value={10000}>Exit 100%</option>
                    </select>
                  </div>
                </>
              )}
            </div>
          )}
        </section>

        {/* Chart & Summary */}
        <section className="lg:col-span-8 space-y-4">
          <div className="surface-panel p-5">
            {sim ? <SimChart points={sim.points} /> : null}
          </div>

          {sim && (
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="surface-panel p-4">
                <dt className="text-xs text-[var(--text-3)]">Ending Value</dt>
                <dd className="mt-1 text-lg font-extrabold num text-[var(--text-1)]">
                  {formatSol(sim.summary.endStrategy, 3)}
                </dd>
                <span
                  className={`num text-xs ${
                    sim.summary.endStrategy >= depositSol ? 'text-[var(--up)]' : 'text-[var(--down)]'
                  }`}
                >
                  {formatPct(((sim.summary.endStrategy - depositSol) / depositSol) * 100)}
                </span>
              </div>

              <div className="surface-panel p-4">
                <dt className="text-xs text-[var(--text-3)]">vs Plain LP</dt>
                <dd
                  className={`mt-1 text-lg font-extrabold num ${
                    sim.summary.vsLp >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'
                  }`}
                >
                  {sim.summary.vsLp >= 0 ? '+' : ''}
                  {sim.summary.vsLp.toFixed(4)} SOL
                </dd>
                <span className="text-xs num text-[var(--text-3)]">
                  LP: {formatSol(sim.summary.endLp, 3)}
                </span>
              </div>

              <div className="surface-panel p-4">
                <dt className="text-xs text-[var(--text-3)]">vs 50/50 HODL</dt>
                <dd
                  className={`mt-1 text-lg font-extrabold num ${
                    sim.summary.vsHold5050 >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'
                  }`}
                >
                  {sim.summary.vsHold5050 >= 0 ? '+' : ''}
                  {sim.summary.vsHold5050.toFixed(4)} SOL
                </dd>
                <span className="text-xs num text-[var(--text-3)]">
                  HODL: {formatSol(sim.summary.endHold5050, 3)}
                </span>
              </div>

              <div className="surface-panel p-4">
                <dt className="text-xs text-[var(--text-3)]">Exits / Re-entries</dt>
                <dd className="mt-1 text-lg font-extrabold num text-[var(--text-1)]">
                  {sim.summary.exits} / {sim.summary.reentries}
                </dd>
                <span className="text-xs num text-[var(--text-3)]">
                  {sim.summary.inRangePct.toFixed(0)}% in pool
                </span>
              </div>
            </dl>
          )}
        </section>
      </div>
    </div>
  );
}
