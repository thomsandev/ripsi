import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { PublicKey } from '@solana/web3.js';
import { getMint } from '@solana/spl-token';
import { NATIVE_MINT } from '@juice-clone/sdk';
import {
  BadgeCheck,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import type {
  BandPoolResponseDto,
  BandVolatilityResponseDto,
  LockPoolResponseDto,
  OhlcCandleDto,
  PoolDto,
  TradeDto,
} from '@juice-clone/sdk';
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
import { OhlcChart, type Timeframe } from '../components/OhlcChart';
import { SwapPanel } from '../components/pool/SwapPanel';
import { LiquidityPanel } from '../components/pool/LiquidityPanel';
import { LockPanel } from '../components/pool/LockPanel';
import { BandPanel } from '../components/pool/BandPanel';
import { DcaPanel } from '../components/pool/DcaPanel';

type ActionTab = 'swap' | 'liquidity' | 'lock' | 'band' | 'dca';
type BottomTab = 'trades' | 'details' | 'locks' | 'band';

export function PoolDetailPage({ lastStreamTick }: { lastStreamTick: number }) {
  const { id = '' } = useParams<{ id: string }>();
  const { connection } = useConnection();
  const wallet = useWallet();

  const [pool, setPool] = useState<PoolDto | null>(null);
  const [loadingPool, setLoadingPool] = useState(true);
  const [poolError, setPoolError] = useState<string | null>(null);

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
    } catch (apiErr) {
      // Fallback: if id is a valid Pubkey on Devnet, read pool account directly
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
        setPool({
          id,
          poolAddress: id,
          baseMint: baseStr,
          quoteMint: quoteStr,
          lpMint: onChain.lpMint.toBase58(),
          symbol: shortenAddress(baseStr, 4, 3),
          name: `Devnet Pool ${shortenAddress(id)}`,
          decimals: bDec,
          quoteSymbol,
          quoteDecimals: qDec,
          baseReserve: onChain.baseReserve.toString(),
          quoteReserve: onChain.quoteReserve.toString(),
          lpSupply: onChain.lpSupply.toString(),
          lpFeeBps: config.lpFeeBps,
          protocolFeeBps: config.protocolFeeBps,
          creatorFeeBps: config.creatorFeeBps,
          priceSol: isQuoteSol ? priceQuote : 0,
          priceQuote,
          liquidityUsd: 0,
          volumeUsd: { h24: 0 },
          feesUsd24h: 0,
          squeeze: null,
          priceChange: { m5: 0, h1: 0, h6: 0, h24: 0 },
          txns24h: { buys: 0, sells: 0 },
          ageHours: 0,
          canonical: false,
          verified: false,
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
      const [ohlcRes, tradesRes, locksRes, bPoolRes, bVolRes] = await Promise.all([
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
      if (bPoolRes) setBandPool(bPoolRes);
      if (bVolRes) setBandVol(bVolRes);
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
      // Ignore transient RPC error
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
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6 text-center text-sm text-[var(--text-3)]">
        Loading pool…
      </div>
    );
  }

  if (poolError || !pool) {
    return (
      <div className="mx-auto max-w-[1440px] px-4 py-12 sm:px-6">
        <div className="surface-panel p-8 text-center space-y-3">
          <p className="text-base font-bold text-[var(--down)]">Pool not found</p>
          <p className="text-sm text-[var(--text-3)]">{poolError || 'Invalid pool identifier'}</p>
          <Link
            to="/"
            className="inline-flex rounded-lg bg-[var(--brand)] px-4 py-2 text-sm font-bold text-[var(--on-brand)]"
          >
            Back to Explorer
          </Link>
        </div>
      </div>
    );
  }

  const baseBalance = balances?.tokens.get(pool.baseMint)?.amount ?? 0n;
  const quoteBalance = balances?.tokens.get(pool.quoteMint)?.amount ?? 0n;
  const lpBalance = balances?.tokens.get(pool.lpMint)?.amount ?? 0n;
  const solLamports = balances?.solLamports ?? 0n;

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 space-y-6">
      {/* Hero Header */}
      <header className="surface-card p-5 flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-start gap-3.5">
          <PairIcons
            baseSymbol={pool.symbol}
            baseMint={pool.baseMint}
            quoteSymbol={pool.quoteSymbol}
            size={44}
          />
          <div>
            <nav className="flex items-center gap-1.5 text-xs text-[var(--text-3)]">
              <Link to="/" className="hover:text-[var(--text-1)]">
                Pools
              </Link>
              <span>/</span>
              <span className="text-[var(--text-2)]">
                {pool.symbol}-{pool.quoteSymbol}
              </span>
            </nav>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-extrabold text-[var(--text-1)]">
                {pool.symbol}
                <span className="text-[var(--text-3)] font-semibold">/{pool.quoteSymbol}</span>
              </h1>
              {pool.verified && (
                <span className="inline-flex items-center gap-1 rounded bg-[var(--brand-wash)] px-2 py-0.5 text-[11px] font-semibold text-[var(--brand)]">
                  <BadgeCheck className="h-3 w-3" /> Verified
                </span>
              )}
              <span className="rounded bg-[var(--ink-3)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-2)] num">
                {(pool.lpFeeBps / 100).toFixed(2)}% LP fee
              </span>
              {poolLocks && poolLocks.lockedPctOfCirculating > 0 && (
                <span className="rounded bg-[var(--brand-wash)] px-2 py-0.5 text-[11px] font-semibold text-[var(--brand)] num">
                  {poolLocks.lockedPctOfCirculating.toFixed(1)}% LP Locked
                </span>
              )}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-4 text-xs text-[var(--text-3)]">
              <span>
                Pool: <AddressPill address={pool.poolAddress} />
              </span>
              <span>
                Base: <AddressPill address={pool.baseMint} />
              </span>
            </div>
          </div>
        </div>

        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 lg:gap-6">
          <div>
            <dt className="text-xs text-[var(--text-3)]">Price</dt>
            <dd className="mt-0.5 text-base font-bold num text-[var(--text-1)]">
              {formatPrice(pool.priceQuote)} {pool.quoteSymbol}
            </dd>
            <span
              className={`num text-xs ${
                (pool.priceChange?.h24 ?? 0) >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'
              }`}
            >
              {formatPct(pool.priceChange?.h24 ?? 0)}
            </span>
          </div>
          <div>
            <dt className="text-xs text-[var(--text-3)]">TVL</dt>
            <dd className="mt-0.5 text-base font-bold num text-[var(--text-1)]">
              {formatUsd(pool.liquidityUsd)}
            </dd>
            <span className="text-xs num text-[var(--text-3)]">
              {formatUnits(pool.quoteReserve, pool.quoteDecimals, 2)} {pool.quoteSymbol}
            </span>
          </div>
          <div>
            <dt className="text-xs text-[var(--text-3)]">24h Volume</dt>
            <dd className="mt-0.5 text-base font-bold num text-[var(--text-1)]">
              {formatUsd(pool.volumeUsd?.h24)}
            </dd>
            <span className="text-xs num text-[var(--text-3)]">
              Fees {formatUsd(pool.feesUsd24h)}
            </span>
          </div>
          <div>
            <dt className="text-xs text-[var(--text-3)]">Squeeze 24h</dt>
            <dd className="mt-0.5 text-base font-bold num text-[var(--brand)]">
              {pool.squeeze != null ? `${pool.squeeze.toFixed(1)}%` : '–'}
            </dd>
            <span className="text-xs num text-[var(--text-3)]">
              Age {formatAgeHours(pool.ageHours)}
            </span>
          </div>
        </dl>
      </header>

      {/* Main 2-column Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left/Center: Chart + Feeds */}
        <div className="lg:col-span-8 space-y-6">
          <OhlcChart
            candles={candles}
            tf={tf}
            onTfChange={setTf}
            loading={loadingOhlc}
            syncing={ohlcSyncing}
            quoteSymbol={pool.quoteSymbol}
          />

          {/* Bottom Tabs */}
          <section className="surface-panel overflow-hidden">
            <div className="flex items-center justify-between border-b border-[var(--line)] px-4 pt-3">
              <div className="flex items-center gap-5" role="tablist">
                {(
                  [
                    ['trades', `Trades (${trades.length})`],
                    ['details', 'Pool Reserves & Info'],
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
                    className={`relative pb-3 text-sm font-semibold transition-colors ${
                      bottomTab === key
                        ? 'text-[var(--text-1)]'
                        : 'text-[var(--text-3)] hover:text-[var(--text-2)]'
                    }`}
                  >
                    {label}
                    {bottomTab === key && (
                      <span className="absolute inset-x-0 bottom-0 h-0.5 bg-[var(--brand)]" />
                    )}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={refreshAll}
                className="mb-2 inline-flex items-center gap-1 rounded border border-[var(--line)] bg-[var(--ink-2)] px-2.5 py-1 text-xs font-semibold text-[var(--text-2)] hover:text-[var(--text-1)]"
              >
                <RefreshCw className="h-3 w-3" /> Refresh
              </button>
            </div>

            <div className="p-4">
              {bottomTab === 'trades' && (
                <>
                  {trades.length === 0 ? (
                    <p className="py-8 text-center text-sm text-[var(--text-3)]">
                      No recent trades indexed for this pool yet.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-[var(--line)] text-[var(--text-3)]">
                            <th className="py-2 pr-3">Time</th>
                            <th className="py-2 pr-3">Side</th>
                            <th className="py-2 pr-3 text-right">Price ({pool.quoteSymbol})</th>
                            <th className="py-2 pr-3 text-right">{pool.quoteSymbol}</th>
                            <th className="py-2 pr-3 text-right">{pool.symbol}</th>
                            <th className="py-2 pr-3">Trader</th>
                            <th className="py-2 text-right">Tx</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--line)]">
                          {trades.map((tr) => (
                            <tr key={`${tr.sig}:${tr.ix}`} className="hover:bg-[var(--ink-2)]/60">
                              <td className="py-2.5 pr-3 num text-[var(--text-3)]">
                                {formatRelativeTime(tr.t)}
                              </td>
                              <td className="py-2.5 pr-3 font-bold">
                                <span
                                  className={
                                    tr.side === 'buy' ? 'text-[var(--up)]' : 'text-[var(--down)]'
                                  }
                                >
                                  {tr.side.toUpperCase()}
                                </span>
                              </td>
                              <td className="py-2.5 pr-3 text-right num text-[var(--text-1)]">
                                {formatPrice(tr.priceQuote)}
                              </td>
                              <td className="py-2.5 pr-3 text-right num text-[var(--text-2)]">
                                {formatUnits(tr.quote, pool.quoteDecimals, 4)}
                              </td>
                              <td className="py-2.5 pr-3 text-right num text-[var(--text-2)]">
                                {formatUnits(tr.base, pool.decimals, 2)}
                              </td>
                              <td className="py-2.5 pr-3 num text-[var(--text-3)]">
                                {shortenAddress(tr.wallet)}
                              </td>
                              <td className="py-2.5 text-right">
                                <a
                                  href={explorerTxUrl(tr.sig)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex text-[var(--text-3)] hover:text-[var(--brand)]"
                                  aria-label="View transaction on Solscan"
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
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
                  <dl className="space-y-2.5">
                    <div className="flex justify-between">
                      <dt className="text-[var(--text-3)]">Base Reserve ({pool.symbol})</dt>
                      <dd className="num text-[var(--text-1)]">
                        {formatUnits(pool.baseReserve, pool.decimals, 4)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[var(--text-3)]">Quote Reserve ({pool.quoteSymbol})</dt>
                      <dd className="num text-[var(--text-1)]">
                        {formatUnits(pool.quoteReserve, pool.quoteDecimals, 4)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[var(--text-3)]">LP Total Supply</dt>
                      <dd className="num text-[var(--text-1)]">
                        {formatUnits(pool.lpSupply, 9, 4)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-[var(--text-3)]">Fee Breakdown</dt>
                      <dd className="num text-[var(--text-2)]">
                        {pool.lpFeeBps} bps LP · {pool.protocolFeeBps} bps Proto ·{' '}
                        {pool.creatorFeeBps} bps Creator
                      </dd>
                    </div>
                  </dl>
                  <dl className="space-y-2.5">
                    <div className="flex justify-between items-center">
                      <dt className="text-[var(--text-3)]">Pool Address</dt>
                      <dd>
                        <AddressPill address={pool.poolAddress} />
                      </dd>
                    </div>
                    <div className="flex justify-between items-center">
                      <dt className="text-[var(--text-3)]">Base Mint</dt>
                      <dd>
                        <AddressPill address={pool.baseMint} />
                      </dd>
                    </div>
                    <div className="flex justify-between items-center">
                      <dt className="text-[var(--text-3)]">Quote Mint</dt>
                      <dd>
                        <AddressPill address={pool.quoteMint} />
                      </dd>
                    </div>
                    <div className="flex justify-between items-center">
                      <dt className="text-[var(--text-3)]">LP Mint</dt>
                      <dd>
                        <AddressPill address={pool.lpMint} />
                      </dd>
                    </div>
                  </dl>
                </div>
              )}

              {bottomTab === 'locks' && (
                <div className="space-y-3 text-xs">
                  {poolLocks && poolLocks.locks.length > 0 ? (
                    <div className="space-y-2">
                      <div className="flex justify-between text-[var(--text-2)]">
                        <span>
                          Total Locked LP:{' '}
                          <strong className="num text-[var(--text-1)]">
                            {formatUnits(poolLocks.lockedLp, 9, 4)}
                          </strong>
                        </span>
                        <span className="num text-[var(--brand)]">
                          {poolLocks.lockedPctOfCirculating.toFixed(2)}% of circulating LP
                        </span>
                      </div>
                      {poolLocks.locks.map((l) => (
                        <div
                          key={l.address}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--ink-2)] px-3 py-2"
                        >
                          <AddressPill address={l.address} />
                          <span className="num text-[var(--text-1)]">
                            {formatUnits(l.amount, l.lpDecimals, 4)} LP
                          </span>
                          <span className="rounded bg-[var(--ink-3)] px-2 py-0.5 uppercase font-semibold text-[var(--brand)]">
                            {l.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="py-6 text-center text-[var(--text-3)]">
                      No LP locks recorded for this pool yet.
                    </p>
                  )}
                </div>
              )}

              {bottomTab === 'band' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <div className="rounded-lg border border-[var(--line)] bg-[var(--ink-2)] p-3 space-y-1.5">
                    <div className="font-semibold text-[var(--text-1)]">Volatility Oracle</div>
                    <div className="flex justify-between text-[var(--text-3)]">
                      <span>Status</span>
                      <span className="num text-[var(--text-1)] uppercase">
                        {bandVol?.status ?? 'none'}
                      </span>
                    </div>
                    <div className="flex justify-between text-[var(--text-3)]">
                      <span>Daily σ</span>
                      <span className="num text-[var(--brand)]">
                        {bandVol?.sigmaDay != null
                          ? `${(bandVol.sigmaDay * 100).toFixed(2)}%`
                          : '–'}
                      </span>
                    </div>
                    <div className="flex justify-between text-[var(--text-3)]">
                      <span>Observations</span>
                      <span className="num text-[var(--text-2)]">{bandVol?.points ?? 0}</span>
                    </div>
                  </div>
                  <div className="rounded-lg border border-[var(--line)] bg-[var(--ink-2)] p-3 space-y-1.5">
                    <div className="font-semibold text-[var(--text-1)]">Pool Band Stats</div>
                    <div className="flex justify-between text-[var(--text-3)]">
                      <span>Band History</span>
                      <span className="num text-[var(--text-2)]">
                        {bandPool?.history ? `${bandPool.history.days}d` : 'Insufficient history'}
                      </span>
                    </div>
                    <div className="flex justify-between text-[var(--text-3)]">
                      <span>Exits (Below / Above)</span>
                      <span className="num text-[var(--text-2)]">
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

        {/* Right Sticky Trade & Action Panel */}
        <aside className="lg:col-span-4 lg:sticky lg:top-20 surface-panel overflow-hidden">
          <div
            className="grid grid-cols-5 border-b border-[var(--line)] bg-[var(--ink-2)]"
            role="tablist"
            aria-label="Pool actions"
          >
            {(
              [
                ['swap', 'Swap'],
                ['liquidity', 'LP'],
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
                className={`py-3 text-xs font-bold transition-colors border-b-2 ${
                  actionTab === key
                    ? 'border-[var(--brand)] bg-[var(--ink-1)] text-[var(--text-1)]'
                    : 'border-transparent text-[var(--text-3)] hover:text-[var(--text-2)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="p-4">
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
