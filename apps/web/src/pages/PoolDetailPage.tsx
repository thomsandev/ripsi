import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import { getMint } from '@solana/spl-token';
import { NATIVE_MINT } from '@ripsi/sdk';
import { ExternalLink, RefreshCw } from 'lucide-react';
import type {
  BandPoolResponseDto,
  BandVolatilityResponseDto,
  LockPoolResponseDto,
  OhlcCandleDto,
  PoolDto,
  TradeDto,
} from '@ripsi/sdk';
import {
  getBandPool,
  getBandVolatility,
  getPool,
  getPoolLocks,
  getPoolOhlc,
  getPoolTrades,
} from '../lib/api';
import { fetchAmmConfigAndPool, fetchWalletBalances, type WalletBalances } from '../lib/chain';
import { explorerTxUrl } from '../lib/config';
import {
  formatAgeHours,
  formatPct,
  formatPrice,
  formatRelativeTime,
  formatUnits,
  formatUsd,
  shortenAddress,
} from '../lib/format';
import { PairIcons } from '../components/TokenIcon';
import { AddressPill } from '../components/AddressPill';
import { Badge } from '../components/Badge';
import { Stat } from '../components/Stat';
import { PoolDetailSkeleton } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { OhlcChart, type Timeframe } from '../components/OhlcChart';
import { SwapPanel } from '../components/pool/SwapPanel';
import { LiquidityPanel } from '../components/pool/LiquidityPanel';
import { LockPanel } from '../components/pool/LockPanel';
import { BandPanel } from '../components/pool/BandPanel';
import { DcaPanel } from '../components/pool/DcaPanel';
import { OrdersPanel } from '../components/pool/OrdersPanel';

type ActionTab = 'swap' | 'liquidity' | 'orders' | 'lock' | 'band' | 'dca';
type BottomTab = 'trades' | 'details' | 'locks' | 'band';

export function PoolDetailPage({ lastStreamTick }: { lastStreamTick: number }) {
  const { id = '' } = useParams<{ id: string }>();
  const { connection } = useConnection();
  const wallet = useWallet();

  const [pool, setPool] = useState<PoolDto | null>(null);
  const [loadingPool, setLoadingPool] = useState(true);
  const [poolError, setPoolError] = useState<string | null>(null);
  const [baseSupply, setBaseSupply] = useState<number | null>(null);

  const [tf, setTf] = useState<Timeframe>('15m');
  const [candles, setCandles] = useState<OhlcCandleDto[]>([]);
  const [loadingOhlc, setLoadingOhlc] = useState(false);
  const [ohlcSyncing, setOhlcSyncing] = useState(false);

  const [trades, setTrades] = useState<TradeDto[]>([]);
  const [poolLocks, setPoolLocks] = useState<LockPoolResponseDto | null>(null);
  const [bandPool, setBandPool] = useState<BandPoolResponseDto | null>(null);
  const [bandVol, setBandVol] = useState<BandVolatilityResponseDto | null>(null);

  const [actionTab, setActionTab] = useState<ActionTab>('swap');
  const [bottomTab, setBottomTab] = useState<BottomTab>('trades');
  const [balances, setBalances] = useState<WalletBalances | null>(null);

  const loadPool = useCallback(async () => {
    if (!id) return;
    try {
      const p = await getPool(id);
      setPool(p);
      setPoolError(null);
      try {
        const mintInfo = await getMint(connection, new PublicKey(p.baseMint), 'confirmed');
        setBaseSupply(Number(mintInfo.supply) / 10 ** mintInfo.decimals);
      } catch {
        // ignore if RPC unavailable
      }
    } catch (apiErr) {
      try {
        const pk = new PublicKey(id);
        const { config, pool: onChain } = await fetchAmmConfigAndPool(connection, pk);
        const [baseMintInfo, quoteMintInfo] = await Promise.all([
          getMint(connection, onChain.baseMint, 'confirmed').catch(() => null),
          getMint(connection, onChain.quoteMint, 'confirmed').catch(() => null),
        ]);
        const isQuoteSol = onChain.quoteMint.equals(NATIVE_MINT);
        const bDec = baseMintInfo?.decimals ?? 6;
        const qDec = quoteMintInfo?.decimals ?? (isQuoteSol ? 9 : 6);
        const bFloat = Number(onChain.baseReserve) / 10 ** bDec;
        const qFloat = Number(onChain.quoteReserve) / 10 ** qDec;
        const priceQuote = bFloat > 0 ? qFloat / bFloat : 0;
        const baseStr = onChain.baseMint.toBase58();
        const quoteStr = onChain.quoteMint.toBase58();
        const quoteSymbol = isQuoteSol ? 'SOL' : shortenAddress(quoteStr, 4, 3);
        if (baseMintInfo) {
          setBaseSupply(Number(baseMintInfo.supply) / 10 ** baseMintInfo.decimals);
        }
        setPool({
          id,
          poolAddress: id,
          baseMint: baseStr,
          quoteMint: quoteStr,
          lpMint: onChain.lpMint.toBase58(),
          symbol: shortenAddress(baseStr, 4, 4),
          name: `Pool ${shortenAddress(baseStr, 4, 4)}`,
          decimals: bDec,
          quoteSymbol,
          quoteDecimals: qDec,
          baseReserve: onChain.baseReserve.toString(),
          quoteReserve: onChain.quoteReserve.toString(),
          lpSupply: onChain.lpSupply.toString(),
          lpFeeBps: config.lpFeeBps,
          protocolFeeBps: config.protocolFeeBps,
          creatorFeeBps: config.creatorFeeBps,
          priceSol: priceQuote,
          priceQuote,
          liquidityUsd: isQuoteSol ? qFloat * 2 * 150 : qFloat * 2,
          volumeUsd: { h24: 0 },
          feesUsd24h: 0,
          squeeze: 0,
          priceChange: { m5: 0, h1: 0, h6: 0, h24: 0 },
          txns24h: { buys: 0, sells: 0 },
          ageHours: 0,
          canonical: true,
          verified: true,
          listed: true,
          suspect: false,
          nsfw: false,
          pairCreatedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        setPoolError(null);
      } catch {
        setPoolError(apiErr instanceof Error ? apiErr.message : 'Pool not found');
      }
    } finally {
      setLoadingPool(false);
    }
  }, [id, connection]);

  const loadChartsAndFeeds = useCallback(async () => {
    if (!id) return;
    setLoadingOhlc(true);
    try {
      const [ohlcRes, tradesRes, locksRes, bandPoolRes, bandVolRes] = await Promise.all([
        getPoolOhlc(id, tf, 200).catch(() => null),
        getPoolTrades(id, 50).catch(() => null),
        getPoolLocks(id).catch(() => null),
        getBandPool(id).catch(() => null),
        getBandVolatility(id).catch(() => null),
      ]);
      if (ohlcRes) {
        setCandles(ohlcRes.candles);
        setOhlcSyncing(ohlcRes.syncing);
      }
      if (tradesRes) setTrades(tradesRes.trades);
      if (locksRes) setPoolLocks(locksRes);
      if (bandPoolRes) setBandPool(bandPoolRes);
      if (bandVolRes) setBandVol(bandVolRes);
    } finally {
      setLoadingOhlc(false);
    }
  }, [id, tf]);

  const loadBalances = useCallback(async () => {
    if (!wallet.publicKey) {
      setBalances(null);
      return;
    }
    try {
      const b = await fetchWalletBalances(connection, wallet.publicKey);
      setBalances(b);
    } catch {
      // ignore transient RPC error
    }
  }, [connection, wallet.publicKey]);

  useEffect(() => {
    loadPool();
  }, [loadPool, lastStreamTick]);

  useEffect(() => {
    loadChartsAndFeeds();
  }, [loadChartsAndFeeds, lastStreamTick]);

  useEffect(() => {
    loadBalances();
  }, [loadBalances]);

  const refreshAll = useCallback(() => {
    loadPool();
    loadChartsAndFeeds();
    loadBalances();
  }, [loadPool, loadChartsAndFeeds, loadBalances]);

  if (loadingPool) {
    return <PoolDetailSkeleton />;
  }

  if (poolError || !pool) {
    return (
      <div className="mx-auto max-w-[1600px] px-4 py-8">
        <EmptyState
          kind="no-pools"
          title="Pool not found"
          description={poolError || 'Invalid pool identifier'}
          action={
            <Link
              to="/"
              className="inline-flex rounded bg-[var(--brand)] px-3.5 py-1.5 text-xs font-bold text-[var(--on-brand)]"
            >
              Back to Pools
            </Link>
          }
        />
      </div>
    );
  }

  const baseBalance = balances?.tokens.get(pool.baseMint)?.amount ?? 0n;
  const quoteBalance = balances?.tokens.get(pool.quoteMint)?.amount ?? 0n;
  const lpBalance = balances?.tokens.get(pool.lpMint)?.amount ?? 0n;
  const solLamports = balances?.solLamports ?? 0n;

  const chg24 = pool.priceChange?.h24 ?? 0;
  const quoteFloat = Number(pool.quoteReserve) / 10 ** pool.quoteDecimals;
  const impliedSolUsd = quoteFloat > 0 ? pool.liquidityUsd / (quoteFloat * 2) : 150;
  const mcapUsd =
    baseSupply != null
      ? baseSupply * pool.priceSol * impliedSolUsd
      : pool.liquidityUsd * 2;

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-4 space-y-3">
      {/* Pool Identity Bar */}
      <div className="surface-card px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <PairIcons
            baseSymbol={pool.symbol}
            baseMint={pool.baseMint}
            quoteSymbol={pool.quoteSymbol}
            quoteMint={pool.quoteMint}
            size={28}
            sideBySide
          />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Link to="/" className="text-xs text-[var(--text-3)] hover:text-[var(--text-1)]">
                Pools
              </Link>
              <span className="text-xs text-[var(--text-3)]">/</span>
              <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-[var(--text-1)]">
                {pool.symbol}
                <span className="text-[var(--text-3)]">/{pool.quoteSymbol}</span>
              </h1>
              {pool.verified && <Badge variant="verified">Verified</Badge>}
              {pool.canonical && <Badge variant="canonical">Canonical</Badge>}
              <Badge variant="neutral">
                <span className="font-num">{(pool.lpFeeBps / 100).toFixed(2)}% FEE</span>
              </Badge>
              {poolLocks && poolLocks.lockedPctOfCirculating > 0 && (
                <Badge variant="live">
                  <span className="font-num">
                    {poolLocks.lockedPctOfCirculating.toFixed(1)}% LOCKED
                  </span>
                </Badge>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-[var(--text-3)]">
              <span>
                Pool <AddressPill address={pool.poolAddress} />
              </span>
              <span>
                Base <AddressPill address={pool.baseMint} />
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={refreshAll}
          className="inline-flex h-8 items-center gap-1.5 rounded border border-[var(--line)] bg-[var(--ink-1)] px-2.5 text-xs font-semibold text-[var(--text-2)] hover:text-[var(--text-1)] cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Stats Row Above Chart */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        <Stat label={`Price (${pool.quoteSymbol})`} value={formatPrice(pool.priceQuote)} />
        <Stat
          label="24h Change"
          value={formatPct(chg24)}
          change={chg24}
        />
        <Stat label="24h Volume" value={formatUsd(pool.volumeUsd?.h24)} />
        <Stat
          label="Liquidity"
          value={formatUsd(pool.liquidityUsd)}
          sub={`${formatUnits(pool.quoteReserve, pool.quoteDecimals, 2)} ${pool.quoteSymbol}`}
        />
        <Stat label="MCap" value={formatUsd(mcapUsd)} />
        <Stat label="Age" value={formatAgeHours(pool.ageHours)} />
      </div>

      {/* Main 2-Column Trading Workspace */}
      <div className="flex flex-col lg:flex-row gap-3 items-start">
        {/* Left Column: Full-Width Chart + Recent Trades */}
        <div className="flex-1 min-w-0 w-full space-y-3">
          <OhlcChart
            candles={candles}
            tf={tf}
            onTfChange={setTf}
            loading={loadingOhlc}
            syncing={ohlcSyncing}
            quoteSymbol={pool.quoteSymbol}
          />

          <section className="surface-card overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--ink-1)] px-3 py-2">
              <div className="inline-flex rounded border border-[var(--line)] bg-[var(--ink-0)] p-0.5" role="tablist">
                {(
                  [
                    ['trades', `Recent Trades (${trades.length})`],
                    ['details', 'Pool Reserves'],
                    ['locks', `Locks (${poolLocks?.locks.length ?? 0})`],
                    ['band', 'Band Telemetry'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={bottomTab === key}
                    onClick={() => setBottomTab(key)}
                    className={`rounded px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                      bottomTab === key
                        ? 'bg-[var(--ink-3)] text-[var(--text-1)]'
                        : 'text-[var(--text-3)] hover:text-[var(--text-2)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              {bottomTab === 'trades' && (
                <>
                  {trades.length === 0 ? (
                    <div className="p-4">
                      <EmptyState
                        kind="no-trades"
                        title="No recent trades"
                        description="Swaps on this pool will appear here in real time."
                      />
                    </div>
                  ) : (
                    <div className="overflow-x-auto max-h-[320px] overflow-y-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead className="sticky top-0 bg-[var(--ink-1)] border-b border-[var(--line)]">
                          <tr className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                            <th className="py-2 pl-3 pr-2">Time</th>
                            <th className="py-2 px-2">Side</th>
                            <th className="py-2 px-2 text-right">Amount ({pool.symbol})</th>
                            <th className="py-2 px-2 text-right">{pool.quoteSymbol}</th>
                            <th className="py-2 px-2 text-right">Price ({pool.quoteSymbol})</th>
                            <th className="py-2 px-2">Trader</th>
                            <th className="py-2 pl-2 pr-3 text-right">Tx</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--line)]">
                          {trades.map((tr) => (
                            <tr
                              key={`${tr.sig}:${tr.ix}`}
                              className="h-9 hover:bg-[var(--ink-2)]/60"
                            >
                              <td className="pl-3 pr-2 font-num text-[var(--text-3)]">
                                {formatRelativeTime(tr.t)}
                              </td>
                              <td className="px-2 font-bold">
                                <span
                                  className={
                                    tr.side === 'buy' ? 'text-[var(--up)]' : 'text-[var(--down)]'
                                  }
                                >
                                  {tr.side.toUpperCase()}
                                </span>
                              </td>
                              <td className="px-2 text-right font-num text-[var(--text-1)]">
                                {formatUnits(tr.base, pool.decimals, 2)}
                              </td>
                              <td className="px-2 text-right font-num text-[var(--text-2)]">
                                {formatUnits(tr.quote, pool.quoteDecimals, 4)}
                              </td>
                              <td className="px-2 text-right font-num text-[var(--text-1)]">
                                {formatPrice(tr.priceQuote)}
                              </td>
                              <td className="px-2 font-num text-[var(--text-3)]">
                                {shortenAddress(tr.wallet)}
                              </td>
                              <td className="pl-2 pr-3 text-right">
                                <a
                                  href={explorerTxUrl(tr.sig)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex text-[var(--text-3)] hover:text-[var(--brand)]"
                                  aria-label="View transaction"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </a>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}

              {bottomTab === 'details' && (
                <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
                  <dl className="space-y-2">
                    <div className="flex justify-between">
                      <dt className="text-[var(--text-3)] uppercase tracking-wider">Base Reserve</dt>
                      <dd className="font-num text-[var(--text-1)]">
                        {formatUnits(pool.baseReserve, pool.decimals, 4)} {pool.symbol}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[var(--text-3)] uppercase tracking-wider">Quote Reserve</dt>
                      <dd className="font-num text-[var(--text-1)]">
                        {formatUnits(pool.quoteReserve, pool.quoteDecimals, 4)} {pool.quoteSymbol}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[var(--text-3)] uppercase tracking-wider">LP Supply</dt>
                      <dd className="font-num text-[var(--text-1)]">
                        {formatUnits(pool.lpSupply, 9, 4)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[var(--text-3)] uppercase tracking-wider">Fee Split</dt>
                      <dd className="font-num text-[var(--text-2)]">
                        {pool.lpFeeBps} / {pool.protocolFeeBps} / {pool.creatorFeeBps} bps
                      </dd>
                    </div>
                  </dl>
                  <dl className="space-y-2">
                    <div className="flex justify-between items-center">
                      <dt className="text-[var(--text-3)] uppercase tracking-wider">Pool</dt>
                      <dd><AddressPill address={pool.poolAddress} /></dd>
                    </div>
                    <div className="flex justify-between items-center">
                      <dt className="text-[var(--text-3)] uppercase tracking-wider">Base Mint</dt>
                      <dd><AddressPill address={pool.baseMint} /></dd>
                    </div>
                    <div className="flex justify-between items-center">
                      <dt className="text-[var(--text-3)] uppercase tracking-wider">Quote Mint</dt>
                      <dd><AddressPill address={pool.quoteMint} /></dd>
                    </div>
                    <div className="flex justify-between items-center">
                      <dt className="text-[var(--text-3)] uppercase tracking-wider">LP Mint</dt>
                      <dd><AddressPill address={pool.lpMint} /></dd>
                    </div>
                  </dl>
                </div>
              )}

              {bottomTab === 'locks' && (
                <div className="p-4 space-y-2 text-xs">
                  {poolLocks && poolLocks.locks.length > 0 ? (
                    poolLocks.locks.map((l) => (
                      <div
                        key={l.address}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--line)] bg-[var(--ink-1)] px-3 py-2"
                      >
                        <AddressPill address={l.address} />
                        <span className="font-num text-[var(--text-1)]">
                          {formatUnits(l.amount, l.lpDecimals, 4)} LP
                        </span>
                        <Badge variant={l.tier === 5 ? 'tier-5' : 'verified'}>{l.status}</Badge>
                      </div>
                    ))
                  ) : (
                    <EmptyState
                      kind="no-locks"
                      title="No LP locks on this pool"
                      description="Use the Lock tab on the right panel to lock LP tokens."
                    />
                  )}
                </div>
              )}

              {bottomTab === 'band' && (
                <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="rounded border border-[var(--line)] bg-[var(--ink-1)] p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                      Volatility Oracle
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--text-3)]">Status</span>
                      <span className="font-num text-[var(--text-1)] uppercase">
                        {bandVol?.status ?? 'none'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--text-3)]">Daily σ</span>
                      <span className="font-num text-[var(--brand)]">
                        {bandVol?.sigmaDay != null ? `${(bandVol.sigmaDay * 100).toFixed(2)}%` : '–'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--text-3)]">Observations</span>
                      <span className="font-num text-[var(--text-2)]">{bandVol?.points ?? 0}</span>
                    </div>
                  </div>
                  <div className="rounded border border-[var(--line)] bg-[var(--ink-1)] p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                      Pool Band Stats
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--text-3)]">History</span>
                      <span className="font-num text-[var(--text-2)]">
                        {bandPool?.history ? `${bandPool.history.days}d` : 'Insufficient'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--text-3)]">Exits (Below / Above)</span>
                      <span className="font-num text-[var(--text-2)]">
                        {bandPool?.history
                          ? `${bandPool.history.exitsBelow} / ${bandPool.history.exitsAbove}`
                          : '–'}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Right Column (w-80 fixed): Pill-Tab Action Panel */}
        <aside className="w-full lg:w-80 shrink-0 lg:sticky lg:top-16 surface-card overflow-hidden">
          <div className="border-b border-[var(--line)] bg-[var(--ink-1)] p-2">
            <div
              className="grid grid-cols-6 gap-0.5 rounded bg-[var(--ink-0)] p-1"
              role="tablist"
              aria-label="Pool actions"
            >
              {(
                [
                  ['swap', 'Swap'],
                  ['liquidity', 'LP'],
                  ['orders', 'Orders'],
                  ['lock', 'Lock'],
                  ['band', 'Band'],
                  ['dca', 'DCA'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={actionTab === key}
                  onClick={() => setActionTab(key)}
                  className={`rounded py-1.5 text-[11px] font-bold transition-colors cursor-pointer ${
                    actionTab === key
                      ? 'bg-[var(--brand)] text-[var(--on-brand)]'
                      : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="p-3.5">
            {actionTab === 'swap' && (
              <SwapPanel
                pool={pool}
                baseBalance={baseBalance}
                quoteBalance={quoteBalance}
                solLamports={solLamports}
                onSuccess={refreshAll}
              />
            )}
            {actionTab === 'liquidity' && (
              <LiquidityPanel
                pool={pool}
                baseBalance={baseBalance}
                quoteBalance={quoteBalance}
                lpBalance={lpBalance}
                solLamports={solLamports}
                onSuccess={refreshAll}
              />
            )}
            {actionTab === 'orders' && <OrdersPanel pool={pool} onSuccess={refreshAll} />}
            {actionTab === 'lock' && (
              <LockPanel pool={pool} lpBalance={lpBalance} onSuccess={refreshAll} />
            )}
            {actionTab === 'band' && <BandPanel pool={pool} onSuccess={refreshAll} />}
            {actionTab === 'dca' && <DcaPanel pool={pool} onSuccess={refreshAll} />}
          </div>
        </aside>
      </div>
    </div>
  );
}
