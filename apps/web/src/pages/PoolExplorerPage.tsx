import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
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
} from '../lib/format';
import { PairIcons } from '../components/TokenIcon';
import { AddressPill } from '../components/AddressPill';
import { Stat } from '../components/Stat';
import { Badge } from '../components/Badge';
import { Sparkline } from '../components/Sparkline';
import { PoolTableSkeleton } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';

const WATCHLIST_KEY = 'juice-clone-watchlist-v1';

type SortKey = 'liquidity' | 'volume' | 'apr' | 'txns' | 'age' | 'squeeze';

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

function poolAprPct(pool: PoolDto): number {
  const fees = pool.feesUsd24h ?? (pool.volumeUsd.h24 * (pool.lpFeeBps / 10_000));
  if (!pool.liquidityUsd || pool.liquidityUsd <= 0) return 0;
  return (fees / pool.liquidityUsd) * 365 * 100;
}

function buildSparklinePoints(pool: PoolDto): number[] {
  const base = Math.max(1, pool.volumeUsd.h24 || pool.liquidityUsd * 0.05 || 10);
  const c24 = pool.priceChange.h24 ?? 0;
  const c6 = pool.priceChange.h6 ?? c24 * 0.4;
  const c1 = pool.priceChange.h1 ?? c6 * 0.25;
  const m5 = pool.priceChange.m5 ?? c1 * 0.2;
  const sq = (pool.squeeze ?? 0) * 0.15;
  return [
    base * (1 - c24 / 200),
    base * (1 - c24 / 280 + sq),
    base * (1 - c6 / 180),
    base * (1 - c6 / 240 - sq * 0.5),
    base * (1 + c1 / 160),
    base * (1 + m5 / 140),
    base * (1 + (c24 >= 0 ? 0.04 : -0.04)),
  ];
}

function SortIcon({ active, order }: { active: boolean; order: 'asc' | 'desc' }) {
  if (!active) return <ArrowUpDown className="h-3 w-3 opacity-40" />;
  return order === 'desc' ? (
    <ArrowDown className="h-3 w-3 text-[var(--brand)]" />
  ) : (
    <ArrowUp className="h-3 w-3 text-[var(--brand)]" />
  );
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
  const [sort, setSort] = useState<SortKey>('liquidity');
  const [order, setOrder] = useState<'desc' | 'asc'>('desc');
  const [minLiquidity, setMinLiquidity] = useState<number>(0);
  const [page, setPage] = useState(1);
  const limit = 25;

  const [watchlist, setWatchlist] = useState<Set<string>>(loadWatchlist);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [search]);

  const fetchAll = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const apiSort = sort === 'apr' ? 'volume' : sort;
        const [statsRes, poolsRes] = await Promise.all([
          getStats(signal).catch(() => null),
          getPools(
            {
              q: debouncedSearch || undefined,
              sort: apiSort,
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
    },
    [debouncedSearch, sort, order, page, minLiquidity, quoteFilter, tab],
  );

  useEffect(() => {
    const ctrl = new AbortController();
    fetchAll(ctrl.signal);
    const id = window.setInterval(() => fetchAll(), 15_000);
    return () => {
      ctrl.abort();
      window.clearInterval(id);
    };
  }, [fetchAll, lastStreamTick]);

  const toggleWatch = (poolAddress: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setWatchlist((prev) => {
      const next = new Set(prev);
      if (next.has(poolAddress)) next.delete(poolAddress);
      else next.add(poolAddress);
      try {
        localStorage.setItem(WATCHLIST_KEY, JSON.stringify([...next]));
      } catch {
        // ignore storage failure
      }
      return next;
    });
  };

  const tabCounts = useMemo(() => {
    const canonical = pools.filter((p) => p.canonical).length;
    const verified = pools.filter((p) => p.verified).length;
    const watched = pools.filter((p) => watchlist.has(p.poolAddress)).length;
    return {
      all: total || pools.length,
      canonical,
      verified,
      watchlist: watched,
    };
  }, [pools, total, watchlist]);

  const visiblePools = useMemo(() => {
    const base =
      tab === 'watchlist'
        ? pools.filter((p) => watchlist.has(p.poolAddress))
        : pools;
    if (sort !== 'apr') return base;
    return [...base].sort((a, b) => {
      const diff = poolAprPct(a) - poolAprPct(b);
      return order === 'desc' ? -diff : diff;
    });
  }, [pools, tab, watchlist, sort, order]);

  const handleSort = (col: SortKey) => {
    if (sort === col) {
      setOrder((o) => (o === 'desc' ? 'asc' : 'desc'));
    } else {
      setSort(col);
      setOrder('desc');
    }
    setPage(1);
  };

  const avg24hChange = useMemo(() => {
    if (pools.length === 0) return null;
    const sum = pools.reduce((acc, p) => acc + (p.priceChange.h24 ?? 0), 0);
    return sum / pools.length;
  }, [pools]);

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-4 space-y-3">
      {/* Top Stats Bar */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <Stat
          label="Total Pools"
          value={stats ? String(stats.poolCount) : '—'}
          sub={stats?.lastIndexedSlot ? `slot ${stats.lastIndexedSlot}` : undefined}
        />
        <Stat
          label="24h Volume"
          value={stats ? formatUsd(stats.volume24hUsd) : '—'}
          change={avg24hChange}
          sub={stats ? `${formatSol(stats.volume24hSol, 2)} SOL` : undefined}
        />
        <Stat
          label="Total Liquidity"
          value={stats ? formatUsd(stats.totalLiquidityUsd) : '—'}
          sub={stats ? `${formatSol(stats.totalLiquiditySol, 1)} SOL` : undefined}
        />
        <Stat
          label="Active Locks"
          value={stats ? String(stats.lockCount) : '—'}
          sub={stats ? `${stats.tradeCount24h} txns/24h` : undefined}
        />
      </div>

      {/* Filter & Search Toolbar */}
      <div className="surface-card p-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded border border-[var(--line)] bg-[var(--ink-0)] p-0.5">
            {(
              [
                ['all', 'All', tabCounts.all],
                ['canonical', 'Canonical', tabCounts.canonical],
                ['verified', 'Verified', tabCounts.verified],
                ['watchlist', 'Watchlist', tabCounts.watchlist],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setTab(key);
                  setPage(1);
                }}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                  tab === key
                    ? 'bg-[var(--ink-3)] text-[var(--text-1)]'
                    : 'text-[var(--text-3)] hover:text-[var(--text-2)]'
                }`}
              >
                <span>{label}</span>
                <span className="font-num text-[10px] rounded bg-[var(--ink-1)] px-1 py-0.5 text-[var(--text-2)]">
                  {count}
                </span>
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-3)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search token, symbol, or pool..."
              className="h-8 w-56 sm:w-64 rounded border border-[var(--line)] bg-[var(--ink-0)] pl-8 pr-7 text-xs text-[var(--text-1)] placeholder:text-[var(--text-3)] focus:border-[var(--brand)] focus:outline-none"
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
            aria-label="Filter by quote token"
            className="h-8 rounded border border-[var(--line)] bg-[var(--ink-0)] px-2 text-xs text-[var(--text-2)] focus:border-[var(--brand)] focus:outline-none"
          >
            <option value="">Quote: All</option>
            <option value="SOL">Quote: SOL</option>
            <option value="USDC">Quote: USDC</option>
          </select>

          <select
            value={minLiquidity}
            onChange={(e) => {
              setMinLiquidity(Number(e.target.value));
              setPage(1);
            }}
            aria-label="Minimum liquidity"
            className="h-8 rounded border border-[var(--line)] bg-[var(--ink-0)] px-2 text-xs text-[var(--text-2)] focus:border-[var(--brand)] focus:outline-none"
          >
            <option value={0}>Min TVL: Any</option>
            <option value={1000}>Min TVL: $1K</option>
            <option value={10000}>Min TVL: $10K</option>
            <option value={50000}>Min TVL: $50K</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => fetchAll()}
            className="inline-flex h-8 items-center gap-1.5 rounded border border-[var(--line)] bg-[var(--ink-1)] px-2.5 text-xs font-semibold text-[var(--text-2)] hover:text-[var(--text-1)] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/create')}
            className="inline-flex h-8 items-center gap-1.5 rounded bg-[var(--brand)] px-3 text-xs font-bold text-[var(--on-brand)] hover:bg-[var(--brand-hi)] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Pool</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded border border-[var(--down)]/40 bg-[var(--down-wash)] px-3 py-2 text-xs text-[var(--down)]">
          Indexer error: {error}
        </div>
      )}

      {/* Compact High-Density Pool Table */}
      {loading && pools.length === 0 ? (
        <PoolTableSkeleton rows={8} />
      ) : visiblePools.length === 0 ? (
        <EmptyState
          kind="no-pools"
          title={tab === 'watchlist' ? 'No pools in watchlist' : 'No matching pools found'}
          description={
            tab === 'watchlist'
              ? 'Star any pool row to pin it to your watchlist.'
              : 'Adjust your search or filters, or create a new pool.'
          }
        />
      ) : (
        <div className="surface-card overflow-hidden">
          <div className="overflow-x-auto max-h-[72vh] overflow-y-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-[var(--ink-1)] border-b border-[var(--line)]">
                <tr className="text-[10px] font-semibold uppercase tracking-widest text-[var(--text-3)]">
                  <th className="py-2 pl-3 pr-2 w-8" />
                  <th className="py-2 px-2">Pool</th>
                  <th className="py-2 px-2 text-right">Price</th>
                  <th className="py-2 px-2 text-right">24h %</th>
                  <th className="py-2 px-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('volume')}
                      className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-1)] cursor-pointer"
                    >
                      <span>24h Vol</span>
                      <SortIcon active={sort === 'volume'} order={order} />
                    </button>
                  </th>
                  <th className="py-2 px-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('liquidity')}
                      className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-1)] cursor-pointer"
                    >
                      <span>Liquidity</span>
                      <SortIcon active={sort === 'liquidity'} order={order} />
                    </button>
                  </th>
                  <th className="py-2 px-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('apr')}
                      className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-1)] cursor-pointer"
                    >
                      <span>APR</span>
                      <SortIcon active={sort === 'apr'} order={order} />
                    </button>
                  </th>
                  <th className="py-2 px-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('txns')}
                      className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-1)] cursor-pointer"
                    >
                      <span>24h Txns</span>
                      <SortIcon active={sort === 'txns'} order={order} />
                    </button>
                  </th>
                  <th className="py-2 px-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('age')}
                      className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-1)] cursor-pointer"
                    >
                      <span>Age</span>
                      <SortIcon active={sort === 'age'} order={order} />
                    </button>
                  </th>
                  <th className="py-2 px-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('squeeze')}
                      className="inline-flex items-center justify-end gap-1 hover:text-[var(--text-1)] cursor-pointer"
                    >
                      <span>Squeeze</span>
                      <SortIcon active={sort === 'squeeze'} order={order} />
                    </button>
                  </th>
                  <th className="py-2 pl-2 pr-3 text-right">Trend</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--line)]">
                {visiblePools.map((p) => {
                  const watched = watchlist.has(p.poolAddress);
                  const chg24 = p.priceChange.h24 ?? 0;
                  const apr = poolAprPct(p);
                  const totalTxns = p.txns24h.buys + p.txns24h.sells;
                  const sparkPoints = buildSparklinePoints(p);
                  return (
                    <tr
                      key={p.poolAddress}
                      onClick={() => navigate(`/pool/${p.poolAddress}`)}
                      className="h-9 hover:bg-[var(--ink-2)]/70 transition-colors cursor-pointer"
                    >
                      <td className="pl-3 pr-1">
                        <button
                          type="button"
                          onClick={(e) => toggleWatch(p.poolAddress, e)}
                          aria-label={watched ? 'Remove from watchlist' : 'Add to watchlist'}
                          className={`p-1 rounded hover:bg-[var(--ink-3)] cursor-pointer ${
                            watched ? 'text-[var(--warn)]' : 'text-[var(--text-3)]'
                          }`}
                        >
                          <Star className="h-3.5 w-3.5" fill={watched ? 'currentColor' : 'none'} />
                        </button>
                      </td>
                      <td className="px-2 py-1">
                        <div className="flex items-center gap-2 min-w-[200px]">
                          <PairIcons
                            baseSymbol={p.symbol}
                            baseMint={p.baseMint}
                            quoteSymbol={p.quoteSymbol}
                            quoteMint={p.quoteMint}
                            size={22}
                            sideBySide
                          />
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-bold text-[var(--text-1)] truncate">
                              {p.symbol}/{p.quoteSymbol}
                            </span>
                            <span onClick={(e) => e.stopPropagation()}>
                              <AddressPill address={p.poolAddress} />
                            </span>
                            {p.verified && <Badge variant="verified">VER</Badge>}
                            {p.canonical && <Badge variant="canonical">CAN</Badge>}
                          </div>
                        </div>
                      </td>
                      <td className="px-2 text-right font-num text-[var(--text-1)]">
                        {formatPrice(p.priceSol)}
                      </td>
                      <td
                        className={`px-2 text-right font-num font-semibold ${
                          chg24 >= 0 ? 'text-[var(--up)]' : 'text-[var(--down)]'
                        }`}
                      >
                        {formatPct(chg24)}
                      </td>
                      <td className="px-2 text-right font-num text-[var(--text-1)]">
                        {formatUsd(p.volumeUsd.h24)}
                      </td>
                      <td className="px-2 text-right font-num text-[var(--text-1)]">
                        {formatUsd(p.liquidityUsd)}
                      </td>
                      <td className="px-2 text-right font-num text-[var(--brand)]">
                        {apr.toFixed(1)}%
                      </td>
                      <td className="px-2 text-right font-num text-[var(--text-2)]">
                        {formatCompactNumber(totalTxns)}
                      </td>
                      <td className="px-2 text-right font-num text-[var(--text-3)]">
                        {formatAgeHours(p.ageHours)}
                      </td>
                      <td className="px-2 text-right font-num text-[var(--text-2)]">
                        {(p.squeeze ?? 0).toFixed(2)}
                      </td>
                      <td className="pl-2 pr-3 text-right">
                        <Sparkline data={sparkPoints} color={chg24 >= 0 ? 'up' : 'down'} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-[var(--line)] bg-[var(--ink-1)] px-3 py-2 text-xs text-[var(--text-3)]">
              <span className="font-num">
                Page {page} / {totalPages} ({total} pools)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded border border-[var(--line)] px-2.5 py-1 hover:bg-[var(--ink-2)] disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="rounded border border-[var(--line)] px-2.5 py-1 hover:bg-[var(--ink-2)] disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
