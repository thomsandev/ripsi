import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowDownUp,
  BadgeCheck,
  Plus,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react';
import type { PoolDto, StatsDto } from '@juice-clone/sdk';
import { getPools, getStats } from '../lib/api';
import {
  formatAgeHours,
  formatCompactNumber,
  formatPct,
  formatPrice,
  formatSol,
  formatUsd,
  shortenAddress,
} from '../lib/format';
import { PairIcons } from '../components/TokenIcon';

const WATCHLIST_KEY = 'juice-clone-watchlist-v1';

function loadWatchlist(): Set<string> {
  try {
    const raw = localStorage.getItem(WATCHLIST_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

export function PoolExplorerPage({ lastStreamTick }: { lastStreamTick: number }) {
  const navigate = useNavigate();

  const [stats, setStats] = useState<StatsDto | null>(null);
  const [pools, setPools] = useState<PoolDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<'all' | 'canonical' | 'verified' | 'watchlist'>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [quoteFilter, setQuoteFilter] = useState('');
  const [sort, setSort] = useState<'liquidity' | 'volume' | 'squeeze' | 'age' | 'txns'>('liquidity');
  const [order, setOrder] = useState<'desc' | 'asc'>('desc');
  const [minLiquidity, setMinLiquidity] = useState<number>(0);
  const [page, setPage] = useState(1);
  const limit = 25;

  const [watchlist, setWatchlist] = useState<Set<string>>(loadWatchlist);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [search]);

  const fetchAll = useCallback(async (signal?: AbortSignal) => {
    try {
      const [statsRes, poolsRes] = await Promise.all([
        getStats(signal).catch(() => null),
        getPools(
          {
            q: debouncedSearch || undefined,
            sort,
            order,
            page,
            limit,
            minLiquidity: minLiquidity > 0 ? minLiquidity : undefined,
            quote: quoteFilter || undefined,
            tab: tab === 'watchlist' ? 'all' : tab,
            includeSuspect: true,
            includeUnverified: true,
          },
          signal,
        ),
      ]);
      if (statsRes) setStats(statsRes);
      setPools(poolsRes.pools);
      setTotal(poolsRes.total);
      setError(null);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Unable to reach indexer API');
      }
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, sort, order, page, minLiquidity, quoteFilter, tab]);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchAll(ctrl.signal);
    return () => ctrl.abort();
  }, [fetchAll, lastStreamTick]);

  function toggleWatchlist(poolId: string) {
    setWatchlist((prev) => {
      const next = new Set(prev);
      if (next.has(poolId)) next.delete(poolId);
      else next.add(poolId);
      try {
        localStorage.setItem(WATCHLIST_KEY, JSON.stringify([...next]));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  }

  function handleSort(col: typeof sort) {
    if (sort === col) {
      setOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSort(col);
      setOrder('desc');
    }
    setPage(1);
  }

  const displayedPools = useMemo(() => {
    if (tab !== 'watchlist') return pools;
    return pools.filter((p) => watchlist.has(p.id) || watchlist.has(p.poolAddress));
  }, [pools, tab, watchlist]);

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 space-y-6">
      {/* Hero & Network Stats Bar */}
      <section className="surface-card relative overflow-hidden p-6">
        <div
          className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full opacity-20 blur-3xl"
          style={{ background: 'radial-gradient(circle, #4de8ac, transparent 70%)' }}
          aria-hidden="true"
        />
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
          <div className="max-w-xl">
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[var(--text-1)]">
              Liquidity infrastructure on Solana Devnet
            </h1>
            <p className="mt-2 text-sm text-[var(--text-2)]">
              Scan constant-product pools, inspect 24h fee squeeze, provide liquidity, lock LP, or
              automate Range-LP bands and DCA directly from your wallet.
            </p>
            <div className="mt-4 flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => navigate('/create')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand)] px-4 py-2 text-sm font-bold text-[var(--on-brand)] hover:bg-[var(--brand-hi)] transition-colors"
              >
                <Plus className="h-4 w-4" /> Create pool
              </button>
              <button
                type="button"
                onClick={() => navigate('/simulator')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-4 py-2 text-sm font-semibold text-[var(--text-1)] hover:bg-[var(--ink-3)]"
              >
                Open simulator
              </button>
            </div>
          </div>

          <dl className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 shrink-0">
            <div className="rounded-xl border border-[var(--line-strong)] bg-[var(--ink-1)]/90 px-3.5 py-3">
              <dt className="text-[11px] font-semibold text-[var(--text-3)]">Pools</dt>
              <dd className="mt-1 text-xl font-bold num text-[var(--text-1)]">
                {stats ? stats.poolCount.toLocaleString() : '–'}
              </dd>
            </div>
            <div className="rounded-xl border border-[var(--line-strong)] bg-[var(--ink-1)]/90 px-3.5 py-3">
              <dt className="text-[11px] font-semibold text-[var(--text-3)]">Total TVL</dt>
              <dd className="mt-1 text-xl font-bold num text-[var(--text-1)]">
                {stats ? formatUsd(stats.totalLiquidityUsd) : '–'}
              </dd>
              {stats && (
                <span className="text-[11px] num text-[var(--text-3)]">
                  {formatSol(stats.totalLiquiditySol, 2)}
                </span>
              )}
            </div>
            <div className="rounded-xl border border-[var(--line-strong)] bg-[var(--ink-1)]/90 px-3.5 py-3">
              <dt className="text-[11px] font-semibold text-[var(--text-3)]">24h Volume</dt>
              <dd className="mt-1 text-xl font-bold num text-[var(--text-1)]">
                {stats ? formatUsd(stats.volume24hUsd) : '–'}
              </dd>
              {stats && (
                <span className="text-[11px] num text-[var(--text-3)]">
                  {formatSol(stats.volume24hSol, 2)}
                </span>
              )}
            </div>
            <div className="rounded-xl border border-[var(--line-strong)] bg-[var(--ink-1)]/90 px-3.5 py-3">
              <dt className="text-[11px] font-semibold text-[var(--text-3)]">24h Trades</dt>
              <dd className="mt-1 text-xl font-bold num text-[var(--text-1)]">
                {stats ? stats.tradeCount24h.toLocaleString() : '–'}
              </dd>
            </div>
            <div className="rounded-xl border border-[var(--line-strong)] bg-[var(--ink-1)]/90 px-3.5 py-3">
              <dt className="text-[11px] font-semibold text-[var(--text-3)]">LP Locks</dt>
              <dd className="mt-1 text-xl font-bold num text-[var(--brand)]">
                {stats ? stats.lockCount.toLocaleString() : '–'}
              </dd>
              {stats && (
                <span className="text-[11px] num text-[var(--text-3)]">
                  SOL ${stats.solUsd.toFixed(2)}
                </span>
              )}
            </div>
          </dl>
        </div>
      </section>

      {/* Filter & Controls Toolbar */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-5" role="tablist" aria-label="Pool filters">
            {(
              [
                ['all', 'All Pools'],
                ['canonical', 'Canonical'],
                ['verified', 'Verified'],
                ['watchlist', `Watchlist (${watchlist.size})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => {
                  setTab(key);
                  setPage(1);
                }}
                className={`relative pb-1.5 text-base font-bold transition-colors ${
                  tab === key
                    ? 'text-[var(--text-1)]'
                    : 'text-[var(--text-3)] hover:text-[var(--text-2)]'
                }`}
              >
                {label}
                {tab === key && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 rounded bg-[var(--brand)]" />
                )}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-3)]" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search symbol, name, mint…"
                aria-label="Search pools"
                className="h-9 w-full rounded-lg border border-[var(--line)] bg-[var(--ink-1)] pl-9 pr-8 text-sm text-[var(--text-1)] placeholder:text-[var(--text-3)] focus:border-[var(--brand-line)] focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-3)] hover:text-[var(--text-1)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <select
              value={quoteFilter}
              onChange={(e) => {
                setQuoteFilter(e.target.value);
                setPage(1);
              }}
              aria-label="Filter by quote asset"
              className="h-9 rounded-lg border border-[var(--line)] bg-[var(--ink-1)] px-3 text-xs font-semibold text-[var(--text-2)] focus:border-[var(--brand-line)] focus:outline-none"
            >
              <option value="">All quotes</option>
              <option value="SOL">SOL pairs</option>
            </select>

            <select
              value={minLiquidity}
              onChange={(e) => {
                setMinLiquidity(Number(e.target.value));
                setPage(1);
              }}
              aria-label="Minimum TVL"
              className="h-9 rounded-lg border border-[var(--line)] bg-[var(--ink-1)] px-3 text-xs font-semibold text-[var(--text-2)] focus:border-[var(--brand-line)] focus:outline-none"
            >
              <option value={0}>Any TVL</option>
              <option value={100}>TVL ≥ $100</option>
              <option value={1000}>TVL ≥ $1K</option>
              <option value={10000}>TVL ≥ $10K</option>
            </select>

            <button
              type="button"
              onClick={() => fetchAll()}
              title="Refresh pools"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--ink-1)] text-[var(--text-2)] hover:text-[var(--text-1)]"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Pools Table */}
        <div className="surface-panel overflow-hidden">
          {error ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-sm font-semibold text-[var(--down)]">
                Indexer API unavailable ({error})
              </p>
              <p className="text-xs text-[var(--text-3)]">
                Ensure <code className="num text-[var(--text-2)]">@juice-clone/api</code> is running
                on <code className="num text-[var(--text-2)]">{import.meta.env.VITE_API_URL || 'http://localhost:8787'}</code>,
                or create a pool directly on Devnet via <span className="text-[var(--text-2)]">/create</span>.
              </p>
              <button
                type="button"
                onClick={() => fetchAll()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--ink-2)] px-3.5 py-1.5 text-xs font-semibold text-[var(--text-1)] hover:bg-[var(--ink-3)]"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Retry
              </button>
            </div>
          ) : loading && displayedPools.length === 0 ? (
            <div className="p-12 text-center text-sm text-[var(--text-3)]">Loading pools…</div>
          ) : displayedPools.length === 0 ? (
            <div className="p-12 text-center space-y-3">
              <p className="text-sm font-semibold text-[var(--text-2)]">
                {tab === 'watchlist'
                  ? 'No pools in your watchlist yet.'
                  : 'No pools match your filters.'}
              </p>
              <button
                type="button"
                onClick={() => navigate('/create')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand)] px-4 py-2 text-xs font-bold text-[var(--on-brand)]"
              >
                <Plus className="h-3.5 w-3.5" /> Create first pool
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--line)] bg-[var(--ink-2)] text-xs font-semibold text-[var(--text-3)]">
                    <th className="w-10 px-3 py-3" aria-label="Watchlist" />
                    <th className="px-3 py-3">Pair</th>
                    <th className="px-3 py-3 text-right">Price</th>
                    <th className="px-3 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('liquidity')}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-1)]"
                      >
                        TVL <ArrowDownUp className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="px-3 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('volume')}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-1)]"
                      >
                        Vol 24h <ArrowDownUp className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="hidden md:table-cell px-3 py-3 text-right">Fees 24h</th>
                    <th className="px-3 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('squeeze')}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-1)]"
                      >
                        Squeeze <ArrowDownUp className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="hidden lg:table-cell px-3 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('txns')}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-1)]"
                      >
                        24h Txns <ArrowDownUp className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="hidden sm:table-cell px-3 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('age')}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-1)]"
                      >
                        Age <ArrowDownUp className="h-3 w-3" />
                      </button>
                    </th>
                    <th className="w-20 px-3 py-3 text-right" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line)]">
                  {displayedPools.map((pool) => {
                    const isStarred =
                      watchlist.has(pool.id) || watchlist.has(pool.poolAddress);
                    const ch24 = pool.priceChange?.h24 ?? 0;
                    const totalTx = (pool.txns24h?.buys ?? 0) + (pool.txns24h?.sells ?? 0);

                    return (
                      <tr
                        key={pool.poolAddress}
                        onClick={() => navigate(`/pool/${pool.id}`)}
                        className="cursor-pointer transition-colors hover:bg-[var(--ink-3)]/70"
                      >
                        <td
                          className="px-3 py-3"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleWatchlist(pool.id);
                          }}
                        >
                          <button
                            type="button"
                            aria-label={isStarred ? 'Remove from watchlist' : 'Add to watchlist'}
                            className={`inline-grid h-7 w-7 place-items-center rounded ${
                              isStarred
                                ? 'text-[var(--brand)]'
                                : 'text-[var(--text-3)] hover:text-[var(--text-1)]'
                            }`}
                          >
                            <Star
                              className="h-4 w-4"
                              fill={isStarred ? 'currentColor' : 'none'}
                            />
                          </button>
                        </td>

                        <td className="px-3 py-3">
                          <div className="flex items-center gap-3">
                            <PairIcons
                              baseSymbol={pool.symbol}
                              baseMint={pool.baseMint}
                              quoteSymbol={pool.quoteSymbol}
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-1)]">
                                <span>
                                  {pool.symbol}
                                  <span className="text-[var(--text-3)] font-medium">
                                    /{pool.quoteSymbol}
                                  </span>
                                </span>
                                {pool.verified && (
                                  <BadgeCheck
                                    className="h-3.5 w-3.5 text-[var(--brand)]"
                                    aria-label="Verified pool"
                                  />
                                )}
                                {pool.suspect && (
                                  <span className="rounded bg-[var(--warn-wash)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--warn)]">
                                    Flagged
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-[var(--text-3)] flex items-center gap-2">
                                <span className="truncate max-w-[140px]">{pool.name}</span>
                                <span className="num">{shortenAddress(pool.poolAddress)}</span>
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="px-3 py-3 text-right">
                          <div className="num font-medium text-[var(--text-1)]">
                            {formatPrice(pool.priceQuote)} {pool.quoteSymbol}
                          </div>
                          <div
                            className={`num text-xs ${
                              ch24 > 0
                                ? 'text-[var(--up)]'
                                : ch24 < 0
                                  ? 'text-[var(--down)]'
                                  : 'text-[var(--text-3)]'
                            }`}
                          >
                            {formatPct(ch24)}
                          </div>
                        </td>

                        <td className="px-3 py-3 text-right num font-medium text-[var(--text-1)]">
                          {formatUsd(pool.liquidityUsd)}
                        </td>

                        <td className="px-3 py-3 text-right num text-[var(--text-2)]">
                          {formatUsd(pool.volumeUsd?.h24)}
                        </td>

                        <td className="hidden md:table-cell px-3 py-3 text-right num text-[var(--text-2)]">
                          {formatUsd(pool.feesUsd24h)}
                        </td>

                        <td className="px-3 py-3 text-right">
                          <span className="num font-semibold text-[var(--brand)]">
                            {pool.squeeze != null ? `${pool.squeeze.toFixed(1)}%` : '–'}
                          </span>
                        </td>

                        <td className="hidden lg:table-cell px-3 py-3 text-right num text-[var(--text-2)]">
                          <div>{formatCompactNumber(totalTx, 0)}</div>
                          <div className="text-[11px] text-[var(--text-3)]">
                            {pool.txns24h?.buys ?? 0}B / {pool.txns24h?.sells ?? 0}S
                          </div>
                        </td>

                        <td className="hidden sm:table-cell px-3 py-3 text-right num text-[var(--text-2)]">
                          {formatAgeHours(pool.ageHours)}
                        </td>

                        <td
                          className="px-3 py-3 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => navigate(`/pool/${pool.id}`)}
                            className="rounded-md border border-[var(--line-strong)] bg-[var(--ink-2)] px-2.5 py-1 text-xs font-semibold text-[var(--text-1)] hover:border-[var(--brand-line)] hover:bg-[var(--brand)] hover:text-[var(--on-brand)] transition-colors"
                          >
                            Open
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Pagination */}
        {total > limit && (
          <div className="flex items-center justify-between text-xs text-[var(--text-3)]">
            <span className="num">
              Showing {(page - 1) * limit + 1}–{Math.min(page * limit, total)} of {total} pools
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded border border-[var(--line)] bg-[var(--ink-1)] px-3 py-1 font-semibold text-[var(--text-2)] disabled:opacity-40"
              >
                Prev
              </button>
              <span className="num">
                Page {page} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="rounded border border-[var(--line)] bg-[var(--ink-1)] px-3 py-1 font-semibold text-[var(--text-2)] disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
