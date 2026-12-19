import type {
  BandConfigResponseDto,
  BandPoolResponseDto,
  BandPositionsResponseDto,
  BandVolatilityResponseDto,
  BoostPositionsResponseDto,
  BoostsResponseDto,
  DcaPlansResponseDto,
  DcaPoolResponseDto,
  HealthDto,
  LockConfigResponseDto,
  LockDetailResponseDto,
  LockPoolResponseDto,
  LocksResponseDto,
  LpOpenPoolsResponseDto,
  OhlcResponseDto,
  OrdersResponseDto,
  PoolDto,
  PoolsListResponseDto,
  SeriesResponseDto,
  StakePoolsResponseDto,
  StakePositionsResponseDto,
  StatsDto,
  StreamEventType,
  TradesResponseDto,
  WalletHistoryResponseDto,
} from '@ripsi/sdk';
import { API_URL } from './config';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function fetchJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ApiError(text || `HTTP ${res.status}`, res.status);
  }
  return (await res.json()) as T;
}

export interface PoolsQuery {
  q?: string;
  sort?: string;
  order?: 'asc' | 'desc';
  page?: number;
  limit?: number;
  minLiquidity?: number;
  quote?: string;
  tab?: string;
  includeSuspect?: boolean;
  includeUnverified?: boolean;
}

export function getHealth(signal?: AbortSignal): Promise<HealthDto> {
  return fetchJson<HealthDto>('/v1/health', signal);
}

export function getStats(signal?: AbortSignal): Promise<StatsDto> {
  return fetchJson<StatsDto>('/v1/stats', signal);
}

export function getPools(query: PoolsQuery = {}, signal?: AbortSignal): Promise<PoolsListResponseDto> {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.sort) params.set('sort', query.sort);
  if (query.order) params.set('order', query.order);
  if (query.page != null) params.set('page', String(query.page));
  if (query.limit != null) params.set('limit', String(query.limit));
  if (query.minLiquidity != null && query.minLiquidity > 0) {
    params.set('minLiquidity', String(query.minLiquidity));
  }
  if (query.quote) params.set('quote', query.quote);
  if (query.tab) params.set('tab', query.tab);
  if (query.includeSuspect != null) params.set('includeSuspect', String(query.includeSuspect));
  if (query.includeUnverified != null) {
    params.set('includeUnverified', String(query.includeUnverified));
  }
  const qs = params.toString();
  return fetchJson<PoolsListResponseDto>(`/v1/pools${qs ? `?${qs}` : ''}`, signal);
}

export function getPool(id: string, signal?: AbortSignal): Promise<PoolDto> {
  return fetchJson<PoolDto>(`/v1/pools/${encodeURIComponent(id)}`, signal);
}

export function getPoolOhlc(
  id: string,
  tf: '1m' | '5m' | '15m' | '1h' | '4h' | '1d' = '15m',
  limit = 200,
  signal?: AbortSignal,
): Promise<OhlcResponseDto> {
  return fetchJson<OhlcResponseDto>(
    `/v1/pools/${encodeURIComponent(id)}/ohlc?tf=${tf}&limit=${limit}`,
    signal,
  );
}

export function getPoolTrades(
  id: string,
  limit = 50,
  before?: string,
  signal?: AbortSignal,
): Promise<TradesResponseDto> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (before) params.set('before', before);
  return fetchJson<TradesResponseDto>(
    `/v1/pools/${encodeURIComponent(id)}/trades?${params.toString()}`,
    signal,
  );
}

export function getPoolSeries(
  id: string,
  range: '1d' | '7d' | '30d' = '7d',
  signal?: AbortSignal,
): Promise<SeriesResponseDto> {
  return fetchJson<SeriesResponseDto>(
    `/v1/pools/${encodeURIComponent(id)}/series?range=${range}`,
    signal,
  );
}

export function getLockConfig(signal?: AbortSignal): Promise<LockConfigResponseDto> {
  return fetchJson<LockConfigResponseDto>('/v1/locks/config', signal);
}

export function getRecentLocks(limit = 20, signal?: AbortSignal): Promise<LocksResponseDto> {
  return fetchJson<LocksResponseDto>(`/v1/locks/recent?limit=${limit}`, signal);
}

export function getOwnerLocks(owner: string, signal?: AbortSignal): Promise<LocksResponseDto> {
  return fetchJson<LocksResponseDto>(`/v1/locks/owner/${encodeURIComponent(owner)}`, signal);
}

export function getPoolLocks(pool: string, signal?: AbortSignal): Promise<LockPoolResponseDto> {
  return fetchJson<LockPoolResponseDto>(`/v1/locks/pool/${encodeURIComponent(pool)}`, signal);
}

export function getLockDetail(id: string, signal?: AbortSignal): Promise<LockDetailResponseDto> {
  return fetchJson<LockDetailResponseDto>(`/v1/locks/lock/${encodeURIComponent(id)}`, signal);
}

export function getStakePools(signal?: AbortSignal): Promise<StakePoolsResponseDto> {
  return fetchJson<StakePoolsResponseDto>('/v1/staking/pools', signal);
}

export function getStakePositions(
  owner: string,
  signal?: AbortSignal,
): Promise<StakePositionsResponseDto> {
  return fetchJson<StakePositionsResponseDto>(
    `/v1/staking/positions?owner=${encodeURIComponent(owner)}`,
    signal,
  );
}

export function getBandConfig(signal?: AbortSignal): Promise<BandConfigResponseDto> {
  return fetchJson<BandConfigResponseDto>('/v1/band/config', signal);
}

export function getBandPositions(
  owner?: string,
  status = 'all',
  signal?: AbortSignal,
): Promise<BandPositionsResponseDto> {
  const params = new URLSearchParams({ status });
  if (owner) params.set('owner', owner);
  return fetchJson<BandPositionsResponseDto>(`/v1/band/positions?${params.toString()}`, signal);
}

export function getBandPool(pool: string, signal?: AbortSignal): Promise<BandPoolResponseDto> {
  return fetchJson<BandPoolResponseDto>(`/v1/band/pool/${encodeURIComponent(pool)}`, signal);
}

export function getBandVolatility(
  pool: string,
  signal?: AbortSignal,
): Promise<BandVolatilityResponseDto> {
  return fetchJson<BandVolatilityResponseDto>(
    `/v1/band/volatility/${encodeURIComponent(pool)}`,
    signal,
  );
}

export function getDcaPlans(
  owner?: string,
  status = 'all',
  signal?: AbortSignal,
): Promise<DcaPlansResponseDto> {
  const params = new URLSearchParams({ status });
  if (owner) params.set('owner', owner);
  return fetchJson<DcaPlansResponseDto>(`/v1/dca/plans?${params.toString()}`, signal);
}

export function getDcaPool(pool: string, signal?: AbortSignal): Promise<DcaPoolResponseDto> {
  return fetchJson<DcaPoolResponseDto>(`/v1/dca/pool/${encodeURIComponent(pool)}`, signal);
}

export interface StreamHandlers {
  onStatus?: (connected: boolean) => void;
  onEvent?: (event: StreamEventType, payload: unknown) => void;
}

export function subscribeStream(handlers: StreamHandlers): () => void {
  if (typeof EventSource === 'undefined') {
    return () => {};
  }
  const source = new EventSource(`${API_URL}/v1/stream`);
  const events: StreamEventType[] = ['hello', 'stats', 'pool.new', 'metrics', 'trade'];

  const handleOpen = () => handlers.onStatus?.(true);
  const handleError = () => handlers.onStatus?.(false);

  source.addEventListener('open', handleOpen);
  source.addEventListener('error', handleError);

  const listeners = events.map((ev) => {
    const fn = (msg: MessageEvent) => {
      try {
        const parsed = JSON.parse(msg.data);
        handlers.onEvent?.(ev, parsed);
      } catch {
        handlers.onEvent?.(ev, msg.data);
      }
    };
    source.addEventListener(ev, fn);
    return { ev, fn };
  });

  return () => {
    source.removeEventListener('open', handleOpen);
    source.removeEventListener('error', handleError);
    for (const { ev, fn } of listeners) {
      source.removeEventListener(ev, fn);
    }
    source.close();
  };
}

export function getBoosts(signal?: AbortSignal): Promise<BoostsResponseDto> {
  return fetchJson<BoostsResponseDto>('/v1/boosts', signal);
}

export function getBoostPositions(owner: string, signal?: AbortSignal): Promise<BoostPositionsResponseDto> {
  return fetchJson<BoostPositionsResponseDto>(
    `/v1/boosts/positions?owner=${encodeURIComponent(owner)}`,
    signal,
  );
}

export function getOrders(
  opts: { owner?: string; pool?: string } = {},
  signal?: AbortSignal,
): Promise<OrdersResponseDto> {
  const params = new URLSearchParams();
  if (opts.owner) params.set('owner', opts.owner);
  if (opts.pool) params.set('pool', opts.pool);
  const qs = params.toString();
  return fetchJson<OrdersResponseDto>(`/v1/orders${qs ? `?${qs}` : ''}`, signal);
}

export function getLpOpenPools(signal?: AbortSignal): Promise<LpOpenPoolsResponseDto> {
  return fetchJson<LpOpenPoolsResponseDto>('/v1/lp/pools', signal);
}

export function getWalletHistory(wallet: string, signal?: AbortSignal): Promise<WalletHistoryResponseDto> {
  return fetchJson<WalletHistoryResponseDto>(
    `/v1/wallets/${encodeURIComponent(wallet)}/history`,
    signal,
  );
}
