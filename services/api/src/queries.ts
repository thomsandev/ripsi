import { DatabaseSync } from 'node:sqlite';
import {
  NATIVE_MINT,
  PROGRAM_IDS,
  STAKING_PRECISION,
  computePendingStakingRewards,
  type BandConfigDto,
  type BandPoolResponseDto,
  type BandPositionDto,
  type BandVolatilityResponseDto,
  type BoostDto,
  type BoostPositionDto,
  type BoostRiskTag,
  type DcaPlanDto,
  type DcaPoolResponseDto,
  type LimitOrderDto,
  type LockConfigDto,
  type LockDto,
  type LockPoolResponseDto,
  type LpOrderPoolDto,
  type OhlcCandleDto,
  type PoolDto,
  type PoolsListResponseDto,
  type SeriesPoint,
  type StakePoolDto,
  type StakePoolsResponseDto,
  type StatsDto,
  type TradeDto,
  type UserStakeDto,
  type WalletHistoryItemDto,
} from '@ripsi/sdk';
import { getIndexerJson, getIndexerState } from './db.js';

export const NATIVE_MINT_STR = NATIVE_MINT.toBase58();
export const DEFAULT_SOL_USD = 150;

export interface PoolRow {
  address: string;
  index_num: number;
  creator: string;
  base_mint: string;
  quote_mint: string;
  lp_mint: string;
  base_reserve: string;
  quote_reserve: string;
  lp_supply: string;
  lp_fee_bps: number;
  protocol_fee_bps: number;
  creator_fee_bps: number;
  price_sol: number;
  liquidity_usd: number;
  created_at: number;
  updated_at: number;
  slot: number;
  symbol: string | null;
  name: string | null;
  decimals: number;
  quote_symbol: string | null;
  quote_decimals: number;
  canonical: number;
  verified: number;
  listed: number;
  suspect: number;
  nsfw: number;
}

export interface TradeRow {
  sig: string;
  ix: number;
  pool: string;
  trader: string;
  side: string;
  base_amount: string;
  quote_amount: string;
  price_sol: number;
  price_quote: number;
  lp_fee: string;
  protocol_fee: string;
  creator_fee: string;
  ts: number;
}

export interface LockRow {
  address: string;
  owner: string;
  pool: string;
  lp_mint: string;
  vault: string;
  amount: string;
  nonce: string;
  tier: number;
  locked_at: number;
  unlock_at: number | null;
  unlocked: number;
  unlocked_at: number | null;
  fee_paid: string;
}

export interface StakePoolRow {
  address: string;
  stake_mint: string;
  reward_mint: string;
  total_staked: string;
  reward_rate_scaled: string;
  last_update_ts: number;
  period_finish_ts: number;
  reward_per_token_stored: string;
  staker_count: number;
  paused: number;
  updated_at: number;
}

export interface StakePositionRow {
  address: string;
  pool: string;
  owner: string;
  amount: string;
  reward_per_token_paid: string;
  rewards_owed: string;
  staked_at: number;
}

export interface BandPositionRow {
  address: string;
  owner: string;
  pool: string;
  base_mint: string;
  quote_mint: string;
  lp_mint: string;
  nonce: string;
  status: number;
  active: number;
  deposit_lamports: string;
  lower_bps: number;
  upper_bps: number;
  hysteresis_bps: number;
  trailing: number;
  withdraw_bps: number;
  wait_mode: number;
  min_gap_secs: number;
  max_reentries_per_day: number;
  max_cost_bps: number;
  centre_base: string;
  centre_quote: string;
  fee_budget: string;
  fee_paid: string;
  reentries: number;
  exits: number;
  last_action_at: number;
  created_at: number;
  expires_at: number;
}

export interface DcaPlanRow {
  address: string;
  owner: string;
  pool: string;
  base_mint: string;
  quote_mint: string;
  nonce: string;
  side: number;
  total_in: string;
  spent_in: string;
  received_out: string;
  fills_total: number;
  fills_done: number;
  interval_secs: number;
  next_fill_at: number;
  expires_at: number;
  max_cost_bps: number;
  limit_num: string;
  limit_den: string;
  status: number;
  created_at: number;
  closed_at: number | null;
}

const MIN_ISO_SEC = -8_640_000_000_000;
const MAX_ISO_SEC = 8_640_000_000_000;

export function toSafeIsoString(
  sec: number,
  fallbackSec: number = Math.floor(Date.now() / 1000),
): string {
  const safeFallback = Number.isFinite(fallbackSec) ? Math.trunc(fallbackSec) : 0;
  const candidate = Number.isFinite(sec) ? Math.trunc(sec) : safeFallback;
  const clamped = Math.min(MAX_ISO_SEC, Math.max(MIN_ISO_SEC, candidate));
  const d = new Date(clamped * 1000);
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

export function shortMint(mint: string): string {
  if (mint.length <= 8) return mint;
  return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}

export function resolveSolUsd(db: DatabaseSync, override?: number): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) {
    return override;
  }
  const stored = getIndexerState(db, 'sol_usd');
  if (stored) {
    const parsed = Number(stored);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_SOL_USD;
}

export function computePoolPriceAndLiquidity(
  baseReserveStr: string,
  quoteReserveStr: string,
  baseDecimals: number,
  quoteDecimals: number,
  quoteMint: string,
  solUsd: number,
): { priceQuote: number; priceSol: number; liquidityUsd: number } {
  const baseUi = Number(baseReserveStr) / 10 ** baseDecimals;
  const quoteUi = Number(quoteReserveStr) / 10 ** quoteDecimals;
  const priceQuote = baseUi > 0 && Number.isFinite(quoteUi / baseUi) ? quoteUi / baseUi : 0;
  const isSolQuote = quoteMint === NATIVE_MINT_STR;
  const priceSol = isSolQuote ? priceQuote : 0;
  const quoteUsd = isSolQuote ? solUsd : 1;
  const liquidityUsd = Number.isFinite(quoteUi) ? 2 * quoteUi * quoteUsd : 0;
  return { priceQuote, priceSol, liquidityUsd };
}

function getHistoricalPrice(
  db: DatabaseSync,
  poolAddress: string,
  cutoffTs: number,
): number | null {
  const row = db
    .prepare(
      'SELECT price_sol FROM trades WHERE pool = ? AND ts <= ? ORDER BY ts DESC, ix DESC LIMIT 1',
    )
    .get(poolAddress, cutoffTs) as { price_sol: number } | undefined;
  if (row && row.price_sol > 0) return row.price_sol;

  const first = db
    .prepare(
      'SELECT price_sol FROM trades WHERE pool = ? AND ts >= ? ORDER BY ts ASC, ix ASC LIMIT 1',
    )
    .get(poolAddress, cutoffTs) as { price_sol: number } | undefined;
  return first && first.price_sol > 0 ? first.price_sol : null;
}

function pctChange(current: number, prev: number | null): number {
  if (!prev || prev <= 0 || !Number.isFinite(current)) return 0;
  return ((current - prev) / prev) * 100;
}

export function rowToPoolDto(
  db: DatabaseSync,
  row: PoolRow,
  solUsd: number,
  nowSec: number = Math.floor(Date.now() / 1000),
): PoolDto {
  const since24h = nowSec - 86_400;
  const agg = db
    .prepare(
      `SELECT
         SUM(CASE WHEN side = 'buy' THEN 1 ELSE 0 END) AS buys,
         SUM(CASE WHEN side = 'sell' THEN 1 ELSE 0 END) AS sells,
         SUM(CAST(quote_amount AS REAL)) AS raw_quote_vol
       FROM trades
       WHERE pool = ? AND ts >= ?`,
    )
    .get(row.address, since24h) as
    | { buys: number | null; sells: number | null; raw_quote_vol: number | null }
    | undefined;

  const buys = agg?.buys ?? 0;
  const sells = agg?.sells ?? 0;
  const rawQuoteVol = agg?.raw_quote_vol ?? 0;
  const quoteDecimals = row.quote_decimals ?? 9;
  const isSolQuote = row.quote_mint === NATIVE_MINT_STR;
  const quoteUiVol = rawQuoteVol / 10 ** quoteDecimals;
  const volume24hUsd = quoteUiVol * (isSolQuote ? solUsd : 1);
  const feesUsd24h = volume24hUsd * (row.lp_fee_bps / 10_000);

  const { priceQuote, priceSol, liquidityUsd } = computePoolPriceAndLiquidity(
    row.base_reserve,
    row.quote_reserve,
    row.decimals ?? 9,
    quoteDecimals,
    row.quote_mint,
    solUsd,
  );
  const effectiveLiquidityUsd = liquidityUsd > 0 ? liquidityUsd : row.liquidity_usd;
  const effectivePriceSol = priceSol > 0 ? priceSol : row.price_sol;
  const squeeze =
    effectiveLiquidityUsd > 0 ? (feesUsd24h / effectiveLiquidityUsd) * 100 * 365 : null;

  const p5m = getHistoricalPrice(db, row.address, nowSec - 300);
  const p1h = getHistoricalPrice(db, row.address, nowSec - 3_600);
  const p6h = getHistoricalPrice(db, row.address, nowSec - 21_600);
  const p24h = getHistoricalPrice(db, row.address, since24h);

  const symbol = row.symbol || shortMint(row.base_mint);
  const name = row.name || `Juice ${symbol}`;
  const quoteSymbol = row.quote_symbol || (isSolQuote ? 'SOL' : shortMint(row.quote_mint));

  const createdSec = row.created_at > 0 ? row.created_at : nowSec;
  const updatedSec = row.updated_at > 0 ? row.updated_at : createdSec;

  return {
    id: row.address,
    poolAddress: row.address,
    baseMint: row.base_mint,
    quoteMint: row.quote_mint,
    lpMint: row.lp_mint,
    symbol,
    name,
    decimals: row.decimals ?? 9,
    quoteSymbol,
    quoteDecimals,
    baseReserve: row.base_reserve,
    quoteReserve: row.quote_reserve,
    lpSupply: row.lp_supply,
    lpFeeBps: row.lp_fee_bps,
    protocolFeeBps: row.protocol_fee_bps,
    creatorFeeBps: row.creator_fee_bps,
    priceSol: effectivePriceSol,
    priceQuote,
    liquidityUsd: effectiveLiquidityUsd,
    volumeUsd: { h24: volume24hUsd },
    feesUsd24h,
    squeeze,
    priceChange: {
      m5: pctChange(effectivePriceSol, p5m),
      h1: pctChange(effectivePriceSol, p1h),
      h6: pctChange(effectivePriceSol, p6h),
      h24: pctChange(effectivePriceSol, p24h),
    },
    txns24h: { buys, sells },
    ageHours: Math.max(0, (nowSec - createdSec) / 3600),
    canonical: Boolean(row.canonical),
    verified: Boolean(row.verified),
    listed: Boolean(row.listed),
    suspect: Boolean(row.suspect),
    nsfw: Boolean(row.nsfw),
    pairCreatedAt: toSafeIsoString(createdSec, nowSec),
    updatedAt: toSafeIsoString(updatedSec, createdSec),
  };
}

export function getPoolDto(
  db: DatabaseSync,
  id: string,
  solUsd?: number,
): PoolDto | null {
  const row = db
    .prepare('SELECT * FROM pools WHERE address = ?')
    .get(id) as PoolRow | undefined;
  if (!row) return null;
  return rowToPoolDto(db, row, resolveSolUsd(db, solUsd));
}

export interface PoolsQueryParams {
  q?: string;
  sort?: string;
  order?: string;
  page?: string | number;
  limit?: string | number;
  minLiquidity?: string | number;
  quote?: string;
  tab?: string;
  lp?: string;
  lockedMin?: string | number;
  includeSuspect?: string;
  includeUnverified?: string;
  hideNsfw?: string;
  listedOnly?: string;
}

function isTruthyParam(v: unknown): boolean {
  return v === '1' || v === 'true' || v === true || v === 1;
}

function getPoolLockedPct(db: DatabaseSync, poolAddress: string, lpSupplyStr: string): number {
  const supply = Number(lpSupplyStr);
  if (!Number.isFinite(supply) || supply <= 0) return 0;
  const rows = db
    .prepare('SELECT amount FROM locks WHERE pool = ? AND unlocked = 0')
    .all(poolAddress) as Array<{ amount: string }>;
  let locked = 0;
  for (const r of rows) {
    locked += Number(r.amount);
  }
  return Math.min(100, (locked / supply) * 100);
}

export function queryPools(
  db: DatabaseSync,
  params: PoolsQueryParams,
  solUsd?: number,
): PoolsListResponseDto {
  const resolvedSolUsd = resolveSolUsd(db, solUsd);
  const nowSec = Math.floor(Date.now() / 1000);
  const rows = db.prepare('SELECT * FROM pools').all() as unknown as PoolRow[];
  let items = rows.map((row) => ({
    dto: rowToPoolDto(db, row, resolvedSolUsd, nowSec),
    lockedPct: getPoolLockedPct(db, row.address, row.lp_supply),
  }));

  if (!isTruthyParam(params.includeSuspect)) {
    items = items.filter((x) => !x.dto.suspect);
  }
  if (params.includeUnverified === '0' || params.includeUnverified === 'false') {
    items = items.filter((x) => x.dto.verified);
  } else if (!isTruthyParam(params.includeUnverified)) {
    items = items.filter((x) => x.dto.verified);
  }
  if (isTruthyParam(params.hideNsfw)) {
    items = items.filter((x) => !x.dto.nsfw);
  }
  if (isTruthyParam(params.listedOnly)) {
    items = items.filter((x) => x.dto.listed);
  }

  if (params.q && params.q.trim()) {
    const q = params.q.trim().toLowerCase();
    items = items.filter(
      ({ dto }) =>
        dto.poolAddress.toLowerCase().includes(q) ||
        dto.baseMint.toLowerCase().includes(q) ||
        dto.quoteMint.toLowerCase().includes(q) ||
        dto.lpMint.toLowerCase().includes(q) ||
        dto.symbol.toLowerCase().includes(q) ||
        dto.name.toLowerCase().includes(q),
    );
  }

  if (params.quote && params.quote.trim()) {
    const qt = params.quote.trim().toLowerCase();
    items = items.filter(
      ({ dto }) =>
        dto.quoteMint.toLowerCase() === qt || dto.quoteSymbol.toLowerCase() === qt,
    );
  }

  if (params.minLiquidity !== undefined && params.minLiquidity !== '') {
    const minLiq = Number(params.minLiquidity);
    if (Number.isFinite(minLiq) && minLiq > 0) {
      items = items.filter(({ dto }) => dto.liquidityUsd >= minLiq);
    }
  }

  if (isTruthyParam(params.lp)) {
    items = items.filter(({ dto, lockedPct }) => lockedPct > 0 || BigInt(dto.lpSupply) > 0n);
  }

  if (params.lockedMin !== undefined && params.lockedMin !== '') {
    const minPct = Number(params.lockedMin);
    if (Number.isFinite(minPct) && minPct > 0) {
      items = items.filter(({ lockedPct }) => lockedPct >= minPct);
    }
  }

  if (params.tab) {
    switch (params.tab) {
      case 'new':
        items = items.filter(({ dto }) => dto.ageHours <= 24);
        break;
      case 'locked':
        items = items.filter(({ lockedPct }) => lockedPct > 0);
        break;
      case 'verified':
        items = items.filter(({ dto }) => dto.verified);
        break;
      case 'canonical':
        items = items.filter(({ dto }) => dto.canonical);
        break;
      case 'trending':
        items = items.filter(({ dto }) => dto.txns24h.buys + dto.txns24h.sells > 0 || dto.volumeUsd.h24 > 0);
        break;
      default:
        break;
    }
  }

  const sortKey = params.sort ?? (params.tab === 'new' ? 'created' : 'liquidity');
  const asc = params.order === 'asc';
  const dir = asc ? 1 : -1;

  items.sort((a, b) => {
    let av = 0;
    let bv = 0;
    switch (sortKey) {
      case 'volume':
        av = a.dto.volumeUsd.h24;
        bv = b.dto.volumeUsd.h24;
        break;
      case 'fees':
        av = a.dto.feesUsd24h;
        bv = b.dto.feesUsd24h;
        break;
      case 'squeeze':
        av = a.dto.squeeze ?? -Infinity;
        bv = b.dto.squeeze ?? -Infinity;
        break;
      case 'priceChange':
      case 'change':
        av = a.dto.priceChange.h24;
        bv = b.dto.priceChange.h24;
        break;
      case 'txns':
        av = a.dto.txns24h.buys + a.dto.txns24h.sells;
        bv = b.dto.txns24h.buys + b.dto.txns24h.sells;
        break;
      case 'age':
        av = a.dto.ageHours;
        bv = b.dto.ageHours;
        break;
      case 'created':
        av = Date.parse(a.dto.pairCreatedAt);
        bv = Date.parse(b.dto.pairCreatedAt);
        break;
      case 'price':
        av = a.dto.priceSol;
        bv = b.dto.priceSol;
        break;
      case 'liquidity':
      default:
        av = a.dto.liquidityUsd;
        bv = b.dto.liquidityUsd;
        break;
    }
    if (av !== bv) return (av - bv) * dir;
    return a.dto.poolAddress.localeCompare(b.dto.poolAddress);
  });

  const rawPage = Number(params.page);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.trunc(rawPage) : 1;
  const rawLimit = Number(params.limit);
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(100, Math.trunc(rawLimit)) : 25;
  const total = items.length;
  const start = (page - 1) * limit;
  const pools = items.slice(start, start + limit).map((x) => x.dto);

  return { pools, total, page, limit };
}

export function getStatsDto(db: DatabaseSync, solUsd?: number): StatsDto {
  const resolvedSolUsd = resolveSolUsd(db, solUsd);
  const nowSec = Math.floor(Date.now() / 1000);
  const since24h = nowSec - 86_400;

  const poolRows = db.prepare('SELECT * FROM pools').all() as unknown as PoolRow[];
  let totalLiquidityUsd = 0;
  for (const r of poolRows) {
    const { liquidityUsd } = computePoolPriceAndLiquidity(
      r.base_reserve,
      r.quote_reserve,
      r.decimals ?? 9,
      r.quote_decimals ?? 9,
      r.quote_mint,
      resolvedSolUsd,
    );
    totalLiquidityUsd += liquidityUsd > 0 ? liquidityUsd : r.liquidity_usd;
  }
  const totalLiquiditySol = resolvedSolUsd > 0 ? totalLiquidityUsd / resolvedSolUsd : 0;

  const tradeAgg = db
    .prepare(
      `SELECT
         COUNT(*) AS cnt,
         SUM(CAST(t.quote_amount AS REAL) / POWER(10, COALESCE(p.quote_decimals, 9))) AS vol_sol
       FROM trades t
       LEFT JOIN pools p ON p.address = t.pool
       WHERE t.ts >= ?`,
    )
    .get(since24h) as { cnt: number; vol_sol: number | null } | undefined;

  const volume24hSol = tradeAgg?.vol_sol ?? 0;
  const volume24hUsd = volume24hSol * resolvedSolUsd;
  const tradeCount24h = tradeAgg?.cnt ?? 0;

  const lockAgg = db
    .prepare('SELECT COUNT(*) AS cnt FROM locks WHERE unlocked = 0')
    .get() as { cnt: number } | undefined;

  const lastIndexedSlot = Number(getIndexerState(db, 'last_indexed_slot') ?? '0') || 0;
  const lastIndexedAt = getIndexerState(db, 'last_indexed_at');

  return {
    poolCount: poolRows.length,
    totalLiquidityUsd,
    totalLiquiditySol,
    volume24hUsd,
    volume24hSol,
    tradeCount24h,
    lockCount: lockAgg?.cnt ?? 0,
    solUsd: resolvedSolUsd,
    lastIndexedSlot,
    lastIndexedAt,
  };
}

export const VALID_TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'] as const;
export type Timeframe = (typeof VALID_TIMEFRAMES)[number];

export const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3_600,
  '4h': 14_400,
  '1d': 86_400,
};

export function queryOhlc(
  db: DatabaseSync,
  pool: string,
  tfRaw: string = '1h',
  limitRaw: string | number = 200,
): { pool: string; tf: string; syncing: boolean; candles: OhlcCandleDto[] } {
  const tf: Timeframe = (VALID_TIMEFRAMES as readonly string[]).includes(tfRaw)
    ? (tfRaw as Timeframe)
    : '1h';
  const rawLimit = Number(limitRaw);
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(1000, Math.trunc(rawLimit)) : 200;

  const rows = db
    .prepare(
      'SELECT bucket_ts, open, high, low, close, volume_sol FROM candles WHERE pool = ? AND tf = ? ORDER BY bucket_ts DESC LIMIT ?',
    )
    .all(pool, tf, limit) as unknown as Array<{
    bucket_ts: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume_sol: number;
  }>;

  const candles: OhlcCandleDto[] = rows.reverse().map((r) => ({
    t: r.bucket_ts,
    o: r.open,
    h: r.high,
    l: r.low,
    c: r.close,
    v: r.volume_sol,
  }));

  return { pool, tf, syncing: false, candles };
}

export function queryTrades(
  db: DatabaseSync,
  pool: string,
  limitRaw: string | number = 50,
  beforeRaw?: string,
): { pool: string; syncing: boolean; next: string | null; trades: TradeDto[] } {
  const rawLimit = Number(limitRaw);
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(200, Math.trunc(rawLimit)) : 50;
  let rows: TradeRow[];

  if (beforeRaw && beforeRaw.trim()) {
    const trimmed = beforeRaw.trim();
    if (trimmed.includes(':')) {
      const [tsStr, ixStr] = trimmed.split(':');
      const ts = Number(tsStr);
      const ix = Number(ixStr);
      if (Number.isFinite(ts) && Number.isFinite(ix)) {
        rows = db
          .prepare(
            `SELECT * FROM trades
             WHERE pool = ? AND (ts < ? OR (ts = ? AND ix < ?))
             ORDER BY ts DESC, ix DESC LIMIT ?`,
          )
          .all(pool, ts, ts, ix, limit + 1) as unknown as TradeRow[];
      } else {
        rows = [];
      }
    } else if (/^\d+$/.test(trimmed)) {
      const ts = Number(trimmed);
      if (Number.isFinite(ts)) {
        rows = db
          .prepare('SELECT * FROM trades WHERE pool = ? AND ts < ? ORDER BY ts DESC, ix DESC LIMIT ?')
          .all(pool, ts, limit + 1) as unknown as TradeRow[];
      } else {
        rows = [];
      }
    } else {
      const anchor = db
        .prepare('SELECT ts, ix FROM trades WHERE pool = ? AND sig = ? ORDER BY ix ASC LIMIT 1')
        .get(pool, trimmed) as { ts: number; ix: number } | undefined;
      if (anchor) {
        rows = db
          .prepare(
            `SELECT * FROM trades
             WHERE pool = ? AND (ts < ? OR (ts = ? AND ix < ?))
             ORDER BY ts DESC, ix DESC LIMIT ?`,
          )
          .all(pool, anchor.ts, anchor.ts, anchor.ix, limit + 1) as unknown as TradeRow[];
      } else {
        rows = [];
      }
    }
  } else {
    rows = db
      .prepare('SELECT * FROM trades WHERE pool = ? ORDER BY ts DESC, ix DESC LIMIT ?')
      .all(pool, limit + 1) as unknown as TradeRow[];
  }

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  const next = hasMore && lastRow ? `${lastRow.ts}:${lastRow.ix}` : null;

  const trades: TradeDto[] = pageRows.map((r) => ({
    sig: r.sig,
    ix: r.ix,
    t: r.ts,
    side: r.side === 'sell' ? 'sell' : 'buy',
    base: r.base_amount,
    quote: r.quote_amount,
    priceQuote: r.price_quote > 0 ? r.price_quote : r.price_sol,
    priceSol: r.price_sol,
    wallet: r.trader,
  }));

  return { pool, syncing: false, next, trades };
}

export function queryPoolSeries(
  db: DatabaseSync,
  pool: string,
  rangeRaw: string = '7d',
  solUsd?: number,
): { pool: string; range: '1d' | '7d' | '30d'; points: SeriesPoint[] } {
  const resolvedSolUsd = resolveSolUsd(db, solUsd);
  const range: '1d' | '7d' | '30d' =
    rangeRaw === '1d' || rangeRaw === '7d' || rangeRaw === '30d' ? rangeRaw : '7d';
  const nowSec = Math.floor(Date.now() / 1000);
  const windowSec = range === '1d' ? 86_400 : range === '7d' ? 7 * 86_400 : 30 * 86_400;
  const tf: Timeframe = range === '1d' ? '15m' : range === '7d' ? '1h' : '4h';
  const since = nowSec - windowSec;

  const rows = db
    .prepare(
      'SELECT bucket_ts, close, volume_sol FROM candles WHERE pool = ? AND tf = ? AND bucket_ts >= ? ORDER BY bucket_ts ASC',
    )
    .all(pool, tf, since) as unknown as Array<{
    bucket_ts: number;
    close: number;
    volume_sol: number;
  }>;

  const points: SeriesPoint[] = rows.map((r) => [
    r.bucket_ts,
    r.close,
    r.close * resolvedSolUsd,
    r.volume_sol * resolvedSolUsd,
  ]);

  if (points.length === 0) {
    const poolDto = getPoolDto(db, pool, resolvedSolUsd);
    if (poolDto) {
      points.push([
        nowSec,
        poolDto.priceSol,
        poolDto.priceSol * resolvedSolUsd,
        poolDto.volumeUsd.h24,
      ]);
    }
  }

  return { pool, range, points };
}

// ---------------------------------------------------------------------------
// Locks
// ---------------------------------------------------------------------------

export function getLockConfig(db: DatabaseSync): LockConfigDto {
  const stored = getIndexerJson<{
    treasury?: string;
    feeLamports?: string;
    pausedNew?: boolean;
  }>(db, 'lock_config');
  return {
    treasury: stored?.treasury ?? PROGRAM_IDS.juiceLock.toBase58(),
    feeLamports: stored?.feeLamports ?? '10000000',
    pausedNew: stored?.pausedNew ?? false,
  };
}

export function rowToLockDto(
  db: DatabaseSync,
  row: LockRow,
  solUsd: number,
  nowSec: number = Math.floor(Date.now() / 1000),
): LockDto {
  const poolRow = db
    .prepare('SELECT * FROM pools WHERE address = ? OR lp_mint = ? LIMIT 1')
    .get(row.pool, row.lp_mint) as PoolRow | undefined;

  const forever = row.tier === 5 || row.unlock_at === null;
  let status: LockDto['status'];
  if (row.unlocked === 1) {
    status = 'unlocked';
  } else if (forever) {
    status = 'forever';
  } else if ((row.unlock_at ?? 0) <= nowSec) {
    status = 'ready';
  } else {
    status = 'locked';
  }

  let pctOfCirculating: number | null = null;
  let valueUsd: number | null = null;
  let valueSol: number | null = null;

  if (poolRow) {
    const supply = Number(poolRow.lp_supply);
    const lockedAmt = Number(row.amount);
    if (Number.isFinite(supply) && supply > 0 && Number.isFinite(lockedAmt)) {
      pctOfCirculating = Math.min(100, (lockedAmt / supply) * 100);
      const { liquidityUsd } = computePoolPriceAndLiquidity(
        poolRow.base_reserve,
        poolRow.quote_reserve,
        poolRow.decimals ?? 9,
        poolRow.quote_decimals ?? 9,
        poolRow.quote_mint,
        solUsd,
      );
      const poolLiqUsd = liquidityUsd > 0 ? liquidityUsd : poolRow.liquidity_usd;
      valueUsd = (lockedAmt / supply) * poolLiqUsd;
      valueSol = solUsd > 0 ? valueUsd / solUsd : null;
    }
  }

  const symbol = poolRow?.symbol ?? (poolRow ? shortMint(poolRow.base_mint) : null);
  const name = poolRow?.name ?? (symbol ? `Juice ${symbol}` : null);

  return {
    address: row.address,
    owner: row.owner,
    pool: row.pool,
    lpMint: row.lp_mint,
    vault: row.vault,
    amount: row.amount,
    lpDecimals: 9,
    tier: row.tier,
    forever,
    startAt: row.locked_at,
    unlockAt: forever ? null : row.unlock_at,
    nonce: row.nonce,
    feePaid: row.fee_paid,
    status,
    unlockedAt: row.unlocked_at,
    pctOfCirculating,
    valueUsd,
    valueSol,
    token: poolRow
      ? {
          symbol,
          name,
          decimals: poolRow.decimals ?? 9,
        }
      : null,
  };
}

export function queryLocks(
  db: DatabaseSync,
  opts: { owner?: string; pool?: string; status?: string; limit?: number } = {},
  solUsd?: number,
): LockDto[] {
  const resolvedSolUsd = resolveSolUsd(db, solUsd);
  const nowSec = Math.floor(Date.now() / 1000);
  const rawLimit = Number(opts.limit);
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(200, Math.trunc(rawLimit)) : 50;

  let rows: LockRow[];
  if (opts.owner) {
    rows = db
      .prepare('SELECT * FROM locks WHERE owner = ? ORDER BY locked_at DESC LIMIT ?')
      .all(opts.owner, limit) as unknown as LockRow[];
  } else if (opts.pool) {
    rows = db
      .prepare('SELECT * FROM locks WHERE pool = ? ORDER BY locked_at DESC LIMIT ?')
      .all(opts.pool, limit) as unknown as LockRow[];
  } else {
    rows = db
      .prepare('SELECT * FROM locks ORDER BY locked_at DESC LIMIT ?')
      .all(limit) as unknown as LockRow[];
  }

  let dtos = rows.map((r) => rowToLockDto(db, r, resolvedSolUsd, nowSec));
  if (opts.status && opts.status !== 'all') {
    dtos = dtos.filter((d) => d.status === opts.status);
  }
  return dtos;
}

export function queryPoolLocks(
  db: DatabaseSync,
  pool: string,
  solUsd?: number,
): LockPoolResponseDto {
  const locks = queryLocks(db, { pool, limit: 200 }, solUsd);
  const poolRow = db
    .prepare('SELECT lp_supply FROM pools WHERE address = ?')
    .get(pool) as { lp_supply: string } | undefined;

  let lockedLpBig = 0n;
  let nextUnlockAt: number | null = null;
  for (const lock of locks) {
    if (lock.status === 'unlocked') continue;
    lockedLpBig += BigInt(lock.amount);
    if (!lock.forever && lock.unlockAt !== null) {
      if (nextUnlockAt === null || lock.unlockAt < nextUnlockAt) {
        nextUnlockAt = lock.unlockAt;
      }
    }
  }

  const lpSupply = poolRow ? Number(poolRow.lp_supply) : 0;
  const lockedPctOfCirculating =
    lpSupply > 0 ? Math.min(100, (Number(lockedLpBig) / lpSupply) * 100) : 0;

  return {
    enabled: true,
    lockedLp: lockedLpBig.toString(),
    lockedPctOfCirculating,
    nextUnlockAt,
    locks,
  };
}

export function queryLockById(
  db: DatabaseSync,
  id: string,
  solUsd?: number,
): LockDto | null {
  const row = db.prepare('SELECT * FROM locks WHERE address = ?').get(id) as LockRow | undefined;
  if (!row) return null;
  return rowToLockDto(db, row, resolveSolUsd(db, solUsd));
}

// ---------------------------------------------------------------------------
// Staking
// ---------------------------------------------------------------------------

export function queryStakePools(
  db: DatabaseSync,
  solUsd?: number,
): StakePoolsResponseDto {
  const resolvedSolUsd = resolveSolUsd(db, solUsd);
  const nowSec = Math.floor(Date.now() / 1000);
  const rows = db
    .prepare('SELECT * FROM stake_pools ORDER BY updated_at DESC')
    .all() as unknown as StakePoolRow[];

  const ammLpMints = new Set(
    (db.prepare('SELECT lp_mint FROM pools').all() as unknown as Array<{ lp_mint: string }>).map(
      (r) => r.lp_mint,
    ),
  );

  let totalStakers = 0;
  let totalUsd = 0;
  let hasUsd = false;
  let latestUpdated = 0;

  const pools: StakePoolDto[] = rows.map((r) => {
    const isLp = ammLpMints.has(r.stake_mint);
    const totalStakedBig = BigInt(r.total_staked);
    const uiAmount = Number(totalStakedBig) / 1e9;
    const rateScaled = BigInt(r.reward_rate_scaled);
    let aprPct: number | null = null;
    if (totalStakedBig > 0n && r.period_finish_ts > nowSec && rateScaled > 0n) {
      const annualRewards = (Number(rateScaled) / Number(STAKING_PRECISION)) * 86_400 * 365;
      aprPct = (annualRewards / Number(totalStakedBig)) * 100;
    }
    totalStakers += r.staker_count;
    if (r.updated_at > latestUpdated) latestUpdated = r.updated_at;

    if (isLp) {
      const pRow = db
        .prepare('SELECT * FROM pools WHERE lp_mint = ? LIMIT 1')
        .get(r.stake_mint) as PoolRow | undefined;
      if (pRow && BigInt(pRow.lp_supply) > 0n) {
        const { liquidityUsd } = computePoolPriceAndLiquidity(
          pRow.base_reserve,
          pRow.quote_reserve,
          pRow.decimals ?? 9,
          pRow.quote_decimals ?? 9,
          pRow.quote_mint,
          resolvedSolUsd,
        );
        const liq = liquidityUsd > 0 ? liquidityUsd : pRow.liquidity_usd;
        totalUsd += (Number(totalStakedBig) / Number(pRow.lp_supply)) * liq;
        hasUsd = true;
      }
    }

    return {
      address: r.address,
      kind: isLp ? 'lp' : 'token',
      stakeMint: r.stake_mint,
      rewardMint: r.reward_mint,
      totalStaked: {
        amount: r.total_staked,
        uiAmount,
      },
      rewardRateScaled: r.reward_rate_scaled,
      lastUpdateTs: r.last_update_ts,
      periodFinishTs: r.period_finish_ts,
      stakers: r.staker_count,
      aprPct,
      paused: Boolean(r.paused),
    };
  });

  const ageSec = latestUpdated > 0 ? Math.max(0, nowSec - latestUpdated) : 0;

  return {
    initialised: true,
    stale: false,
    ageSec,
    pools,
    totals: {
      stakedValue: {
        usd: hasUsd ? totalUsd : null,
        sol: hasUsd && resolvedSolUsd > 0 ? totalUsd / resolvedSolUsd : null,
      },
      stakers: totalStakers,
    },
  };
}

export function queryStakePositions(db: DatabaseSync, owner?: string): UserStakeDto[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const rows = owner
    ? (db
        .prepare('SELECT * FROM stake_positions WHERE owner = ? ORDER BY staked_at DESC')
        .all(owner) as unknown as StakePositionRow[])
    : (db
        .prepare('SELECT * FROM stake_positions ORDER BY staked_at DESC')
        .all() as unknown as StakePositionRow[]);

  const poolStmt = db.prepare('SELECT * FROM stake_pools WHERE address = ?');

  return rows.map((r) => {
    const poolRow = poolStmt.get(r.pool) as StakePoolRow | undefined;
    let rewardsOwed = r.rewards_owed;
    if (poolRow) {
      try {
        const pending = computePendingStakingRewards(
          {
            totalStaked: BigInt(poolRow.total_staked),
            rewardRateScaled: BigInt(poolRow.reward_rate_scaled),
            lastUpdateTs: poolRow.last_update_ts,
            periodFinishTs: poolRow.period_finish_ts,
            rewardPerTokenStored: BigInt(poolRow.reward_per_token_stored),
          },
          {
            amount: BigInt(r.amount),
            rewardPerTokenPaid: BigInt(r.reward_per_token_paid),
            rewardsOwed: BigInt(r.rewards_owed),
          },
          nowSec,
        );
        rewardsOwed = pending.toString();
      } catch {
        // fallback to stored rewards_owed
      }
    }
    return {
      address: r.address,
      pool: r.pool,
      owner: r.owner,
      amount: r.amount,
      rewardsOwed,
      stakedAt: r.staked_at,
    };
  });
}

// ---------------------------------------------------------------------------
// Band
// ---------------------------------------------------------------------------

export function getBandConfig(db: DatabaseSync): BandConfigDto {
  const stored = getIndexerJson<Partial<BandConfigDto>>(db, 'band_config');
  return {
    paused: stored?.paused ?? false,
    minPositionLamports: stored?.minPositionLamports ?? '100000000',
    maxPositionLamports: stored?.maxPositionLamports ?? '100000000000',
    maxOwnerLamports: stored?.maxOwnerLamports ?? '500000000000',
    maxTotalLamports: stored?.maxTotalLamports ?? '5000000000000',
    totalOpenLamports: stored?.totalOpenLamports ?? '0',
    minRealQuote: stored?.minRealQuote ?? '1000000000',
    minGapSecs: stored?.minGapSecs ?? '1800',
    maxLifetimeSecs: stored?.maxLifetimeSecs ?? String(90 * 86_400),
    feeEntryLamports: stored?.feeEntryLamports ?? '5000000',
    feeExitLamports: stored?.feeExitLamports ?? '5000000',
    closeRewardLamports: stored?.closeRewardLamports ?? '2000000',
    protocolFeeBps: stored?.protocolFeeBps ?? 10,
  };
}

function bandStatusString(status: number): BandPositionDto['status'] {
  switch (status) {
    case 1:
      return 'in';
    case 2:
      return 'out';
    case 3:
      return 'closed';
    case 0:
    default:
      return 'waiting';
  }
}

export function rowToBandPositionDto(
  row: BandPositionRow,
  cfg: BandConfigDto,
  applyCfgMinGap = true,
): BandPositionDto {
  const cycleCost = BigInt(cfg.feeEntryLamports) + BigInt(cfg.feeExitLamports);
  const closeReserve = BigInt(cfg.closeRewardLamports);
  const remaining = BigInt(row.fee_budget) - BigInt(row.fee_paid) - closeReserve;
  const movesLeft =
    cycleCost > 0n && remaining > 0n ? Number(remaining / cycleCost) : 0;

  const cfgMinGap = applyCfgMinGap ? Number(cfg?.minGapSecs) : NaN;
  const effectiveMinGap = Number.isFinite(cfgMinGap)
    ? Math.max(row.min_gap_secs, cfgMinGap)
    : row.min_gap_secs;

  return {
    address: row.address,
    owner: row.owner,
    pool: row.pool,
    baseMint: row.base_mint,
    quoteMint: row.quote_mint,
    lpMint: row.lp_mint,
    nonce: row.nonce,
    status: bandStatusString(row.status),
    active: Boolean(row.active),
    depositLamports: row.deposit_lamports,
    lowerBps: row.lower_bps,
    upperBps: row.upper_bps,
    hysteresisBps: row.hysteresis_bps,
    trailing: Boolean(row.trailing),
    withdrawBps: row.withdraw_bps,
    waitMode: row.wait_mode === 1 ? 'out_of_range' : 'keep_both',
    minGapSecs: row.min_gap_secs,
    maxReentriesPerDay: row.max_reentries_per_day,
    maxCostBps: row.max_cost_bps,
    centreBase: row.centre_base,
    centreQuote: row.centre_quote,
    feeBudget: row.fee_budget,
    feePaid: row.fee_paid,
    movesLeft,
    reentries: row.reentries,
    exits: row.exits,
    nextActionAt:
      row.last_action_at > 0 ? row.last_action_at + effectiveMinGap : null,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

export function queryBandPositions(
  db: DatabaseSync,
  opts: { owner?: string; status?: string } = {},
): BandPositionDto[] {
  const hasStoredCfg = getIndexerJson<Partial<BandConfigDto>>(db, 'band_config') !== null;
  const cfg = getBandConfig(db);
  const rows = opts.owner
    ? (db
        .prepare('SELECT * FROM band_positions WHERE owner = ? ORDER BY created_at DESC')
        .all(opts.owner) as unknown as BandPositionRow[])
    : (db
        .prepare('SELECT * FROM band_positions ORDER BY created_at DESC')
        .all() as unknown as BandPositionRow[]);

  let dtos = rows.map((r) => rowToBandPositionDto(r, cfg, hasStoredCfg));
  if (opts.status && opts.status !== 'all') {
    dtos = dtos.filter((d) => d.status === opts.status);
  }
  return dtos;
}

export function queryBandPositionById(db: DatabaseSync, id: string): BandPositionDto | null {
  const row = db
    .prepare('SELECT * FROM band_positions WHERE address = ?')
    .get(id) as BandPositionRow | undefined;
  if (!row) return null;
  const hasStoredCfg = getIndexerJson<Partial<BandConfigDto>>(db, 'band_config') !== null;
  return rowToBandPositionDto(row, getBandConfig(db), hasStoredCfg);
}

export function queryBandPool(
  db: DatabaseSync,
  pool: string,
  lowerBps?: number,
  upperBps?: number,
): BandPoolResponseDto | null {
  const row = db
    .prepare('SELECT base_reserve, quote_reserve FROM pools WHERE address = ?')
    .get(pool) as { base_reserve: string; quote_reserve: string } | undefined;
  if (!row) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  const windowHours = 72;
  const since = nowSec - windowHours * 3_600;
  const candles = db
    .prepare(
      'SELECT bucket_ts, close FROM candles WHERE pool = ? AND tf = ? AND bucket_ts >= ? ORDER BY bucket_ts ASC',
    )
    .all(pool, '1h', since) as unknown as Array<{ bucket_ts: number; close: number }>;

  let history: BandPoolResponseDto['history'] = null;
  if (candles.length >= 2) {
    const firstPrice = candles[0]!.close;
    const loBps = lowerBps ?? 2000;
    const hiBps = upperBps ?? 2000;
    const low = firstPrice * (1 - loBps / 10_000);
    const high = firstPrice * (1 + hiBps / 10_000);
    let hoursOutside = 0;
    let exitsBelow = 0;
    let exitsAbove = 0;
    for (const c of candles) {
      if (c.close < low) {
        hoursOutside += 1;
        exitsBelow += 1;
      } else if (c.close > high) {
        hoursOutside += 1;
        exitsAbove += 1;
      }
    }
    history = {
      days: Math.max(1, Math.round(candles.length / 24)),
      hoursTotal: candles.length,
      hoursOutside,
      exitsBelow,
      exitsAbove,
    };
  }

  return {
    enabled: true,
    pool,
    reserves: {
      base: row.base_reserve,
      quote: row.quote_reserve,
      lpQuote: row.quote_reserve,
    },
    history,
  };
}

export function queryBandVolatility(
  db: DatabaseSync,
  pool: string,
): BandVolatilityResponseDto {
  const windowHours = 72;
  const nowSec = Math.floor(Date.now() / 1000);
  const since = nowSec - windowHours * 3_600;

  // Prefer 1h candles; fall back to band_observations
  const candles = db
    .prepare(
      'SELECT bucket_ts AS ts, close AS price FROM candles WHERE pool = ? AND tf = ? AND bucket_ts >= ? ORDER BY bucket_ts ASC',
    )
    .all(pool, '1h', since) as unknown as Array<{ ts: number; price: number }>;

  let series: Array<{ ts: number; price: number }> = candles.filter((c) => c.price > 0);
  if (series.length < 6) {
    const obs = db
      .prepare(
        'SELECT ts, base_reserve, quote_reserve FROM band_observations WHERE pool = ? AND ts >= ? ORDER BY ts ASC',
      )
      .all(pool, since) as unknown as Array<{
      ts: number;
      base_reserve: string;
      quote_reserve: string;
    }>;
    const obsSeries = obs
      .map((o) => {
        const b = Number(o.base_reserve);
        const q = Number(o.quote_reserve);
        return { ts: o.ts, price: b > 0 ? q / b : 0 };
      })
      .filter((p) => p.price > 0);
    if (obsSeries.length > series.length) {
      series = obsSeries;
    }
  }

  const points = series.length;
  if (points === 0) {
    return { enabled: true, status: 'none', sigmaDay: null, points: 0, windowHours };
  }
  const latestTs = series[points - 1]!.ts;
  if (nowSec - latestTs > 6 * 3_600) {
    return { enabled: true, status: 'stale', sigmaDay: null, points, windowHours };
  }
  if (points < 6) {
    return { enabled: true, status: 'sparse', sigmaDay: null, points, windowHours };
  }
  const spanHours = (latestTs - series[0]!.ts) / 3_600;
  if (spanHours < 24 && points < 12) {
    return { enabled: true, status: 'young', sigmaDay: null, points, windowHours };
  }

  const returns: number[] = [];
  let totalDtHours = 0;
  for (let i = 1; i < series.length; i++) {
    const prev = series[i - 1]!;
    const curr = series[i]!;
    const dtHours = Math.max(1 / 60, (curr.ts - prev.ts) / 3_600);
    if (prev.price > 0 && curr.price > 0) {
      returns.push(Math.log(curr.price / prev.price) / Math.sqrt(dtHours));
      totalDtHours += dtHours;
    }
  }
  if (returns.length === 0 || totalDtHours <= 0) {
    return { enabled: true, status: 'sparse', sigmaDay: null, points, windowHours };
  }

  const mean = returns.reduce((acc, v) => acc + v, 0) / returns.length;
  const variance =
    returns.reduce((acc, v) => acc + (v - mean) ** 2, 0) / Math.max(1, returns.length - 1);
  const sigmaHour = Math.sqrt(variance);
  const sigmaDay = sigmaHour * Math.sqrt(24);

  return {
    enabled: true,
    status: 'ok',
    sigmaDay: Number.isFinite(sigmaDay) ? sigmaDay : null,
    points,
    windowHours,
  };
}

// ---------------------------------------------------------------------------
// DCA
// ---------------------------------------------------------------------------

function dcaStatusString(
  status: number,
  expiresAt: number,
  nowSec: number,
): DcaPlanDto['status'] {
  if (status === 1) return 'done';
  if (status === 2) return 'expired';
  if (status === 3) return 'closed';
  if (expiresAt > 0 && expiresAt <= nowSec) return 'expired';
  return 'active';
}

export function rowToDcaPlanDto(
  db: DatabaseSync,
  row: DcaPlanRow,
  nowSec: number = Math.floor(Date.now() / 1000),
): DcaPlanDto {
  const poolRow = db
    .prepare('SELECT symbol, name, decimals, base_mint FROM pools WHERE address = ? LIMIT 1')
    .get(row.pool) as
    | { symbol: string | null; name: string | null; decimals: number; base_mint: string }
    | undefined;

  return {
    address: row.address,
    owner: row.owner,
    pool: row.pool,
    baseMint: row.base_mint,
    quoteMint: row.quote_mint,
    nonce: row.nonce,
    side: row.side === 1 ? 'sell' : 'buy',
    status: dcaStatusString(row.status, row.expires_at, nowSec),
    totalIn: row.total_in,
    spentIn: row.spent_in,
    receivedOut: row.received_out,
    fillsTotal: row.fills_total,
    fillsDone: row.fills_done,
    intervalSecs: row.interval_secs,
    nextFillAt: row.next_fill_at,
    expiresAt: row.expires_at,
    maxCostBps: row.max_cost_bps,
    limitNum: row.limit_num,
    limitDen: row.limit_den,
    createdAt: row.created_at,
    closedAt: row.closed_at,
    token: poolRow
      ? {
          symbol: poolRow.symbol ?? shortMint(poolRow.base_mint),
          name: poolRow.name ?? null,
          decimals: poolRow.decimals ?? 9,
        }
      : null,
  };
}

export function queryDcaPlans(
  db: DatabaseSync,
  opts: { owner?: string; status?: string } = {},
): DcaPlanDto[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const rows = opts.owner
    ? (db
        .prepare('SELECT * FROM dca_plans WHERE owner = ? ORDER BY created_at DESC')
        .all(opts.owner) as unknown as DcaPlanRow[])
    : (db
        .prepare('SELECT * FROM dca_plans ORDER BY created_at DESC')
        .all() as unknown as DcaPlanRow[]);

  let dtos = rows.map((r) => rowToDcaPlanDto(db, r, nowSec));
  if (opts.status && opts.status !== 'all') {
    dtos = dtos.filter((d) => d.status === opts.status);
  }
  return dtos;
}

export function queryDcaPool(db: DatabaseSync, pool: string): DcaPoolResponseDto {
  const poolRow = db
    .prepare('SELECT base_reserve, quote_reserve FROM pools WHERE address = ?')
    .get(pool) as { base_reserve: string; quote_reserve: string } | undefined;

  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM dca_plans WHERE pool = ? AND status = 0')
    .get(pool) as { cnt: number } | undefined;

  const reasons: string[] = [];
  if (!poolRow) {
    reasons.push('Pool not indexed');
  } else if (BigInt(poolRow.base_reserve) <= 0n || BigInt(poolRow.quote_reserve) <= 0n) {
    reasons.push('Pool has no liquidity');
  }

  return {
    enabled: true,
    pool,
    plansCount: countRow?.cnt ?? 0,
    reasons,
  };
}

export function queryBoosts(db: DatabaseSync, solUsd = DEFAULT_SOL_USD): BoostDto[] {
  const stakeRes = queryStakePools(db, solUsd);
  const nowSec = Math.floor(Date.now() / 1000);
  const poolsByLp = new Map<string, PoolRow>();
  const poolsByBaseMint = new Map<string, PoolRow>();
  const allPools = db.prepare('SELECT * FROM pools').all() as unknown as PoolRow[];
  for (const p of allPools) {
    poolsByLp.set(p.lp_mint, p);
    if (!poolsByBaseMint.has(p.base_mint)) {
      poolsByBaseMint.set(p.base_mint, p);
    }
  }

  return stakeRes.pools
    .filter((sp) => sp.kind === 'lp' || poolsByLp.has(sp.stakeMint))
    .map((sp) => {
      const amm = poolsByLp.get(sp.stakeMint);
      const riskTags: BoostRiskTag[] = [];
      if (amm) {
        const ageHours = (nowSec - amm.created_at) / 3600;
        if (ageHours < 168) riskTags.push('new_token');
        if (!amm.verified) riskTags.push('unverified');
      } else {
        riskTags.push('thin_market');
      }
      const startAt = sp.lastUpdateTs ?? 0;
      const durationSecs = Math.max(0, sp.periodFinishTs - startAt);
      const totalRewardsBig =
        (BigInt(sp.rewardRateScaled) * BigInt(durationSecs)) / STAKING_PRECISION;
      const rewardSymbol =
        sp.rewardMint === NATIVE_MINT_STR
          ? 'SOL'
          : (poolsByBaseMint.get(sp.rewardMint)?.symbol ?? sp.rewardMint.slice(0, 4));
      return {
        id: sp.address,
        stakePoolAddress: sp.address,
        ammPoolAddress: amm?.address ?? null,
        lpMint: sp.stakeMint,
        rewardMint: sp.rewardMint,
        rewardSymbol,
        totalRewards: totalRewardsBig.toString(),
        rewardRateScaled: sp.rewardRateScaled,
        durationSecs,
        startAt,
        endAt: sp.periodFinishTs,
        totalStaked: sp.totalStaked.amount,
        stakers: sp.stakers,
        aprPct: sp.aprPct,
        riskTags,
        active: !sp.paused && sp.periodFinishTs > nowSec,
      };
    });
}

export function queryBoostPositions(db: DatabaseSync, owner: string): BoostPositionDto[] {
  const positions = queryStakePositions(db, owner);
  return positions.map((pos) => ({
    boostId: pos.pool,
    stakePoolAddress: pos.pool,
    owner: pos.owner,
    stakedLp: pos.amount,
    rewardsOwed: pos.rewardsOwed,
    stakedAt: pos.stakedAt,
  }));
}

export function queryOrders(
  db: DatabaseSync,
  opts: { owner?: string; pool?: string } = {},
): LimitOrderDto[] {
  const plans = queryDcaPlans(db, { owner: opts.owner, status: 'all' });
  return plans
    .filter(
      (p) =>
        (!opts.pool || p.pool === opts.pool) &&
        BigInt(p.limitNum) > 0n &&
        BigInt(p.limitDen) > 0n,
    )
    .map((p) => ({
      address: p.address,
      owner: p.owner,
      pool: p.pool,
      side: p.side,
      status:
        p.status === 'done'
          ? 'filled'
          : p.status === 'closed'
            ? 'cancelled'
            : p.status,
      totalIn: p.totalIn,
      spentIn: p.spentIn,
      receivedOut: p.receivedOut,
      fillsTotal: p.fillsTotal,
      fillsDone: p.fillsDone,
      limitNum: p.limitNum,
      limitDen: p.limitDen,
      createdAt: p.createdAt,
      expiresAt: p.expiresAt,
    }));
}

export function queryLpOpenPools(db: DatabaseSync, solUsd = DEFAULT_SOL_USD): LpOrderPoolDto[] {
  const res = queryPools(db, { limit: 100, includeSuspect: '1', includeUnverified: '1' }, solUsd);
  const bandCounts = new Map<string, number>();
  const rows = db
    .prepare('SELECT pool, COUNT(*) AS cnt FROM band_positions WHERE status IN (0, 1, 2) GROUP BY pool')
    .all() as unknown as Array<{ pool: string; cnt: number }>;
  for (const r of rows) bandCounts.set(r.pool, r.cnt);

  return res.pools.map((p) => {
    const reasons: string[] = [];
    if (p.liquidityUsd < 1000) reasons.push('Low liquidity (< $1,000)');
    return {
      poolAddress: p.poolAddress,
      symbol: p.symbol,
      quoteSymbol: p.quoteSymbol,
      liquidityUsd: p.liquidityUsd,
      volume24hUsd: p.volumeUsd.h24,
      squeeze: p.squeeze ?? 0,
      activeBands: bandCounts.get(p.poolAddress) ?? 0,
      eligible: reasons.length === 0,
      reasons,
    };
  });
}

function formatRawUnits(raw: string, decimals: number, maxFrac = 4): string {
  try {
    const v = BigInt(raw);
    const scale = 10n ** BigInt(decimals);
    const whole = v / scale;
    const rem = v % scale;
    if (rem === 0n) return whole.toString();
    const frac = rem.toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
    return frac.length > 0 ? `${whole}.${frac}` : whole.toString();
  } catch {
    return raw;
  }
}

export function queryWalletHistory(db: DatabaseSync, wallet: string): WalletHistoryItemDto[] {
  const items: WalletHistoryItemDto[] = [];
  const poolMeta = new Map<
    string,
    { symbol: string; quoteSymbol: string; decimals: number; quoteDecimals: number }
  >();
  const poolRows = db
    .prepare('SELECT address, symbol, quote_symbol, decimals, quote_decimals FROM pools')
    .all() as unknown as Array<{
    address: string;
    symbol: string | null;
    quote_symbol: string | null;
    decimals: number | null;
    quote_decimals: number | null;
  }>;
  for (const p of poolRows) {
    poolMeta.set(p.address, {
      symbol: p.symbol ?? 'BASE',
      quoteSymbol: p.quote_symbol ?? 'SOL',
      decimals: p.decimals ?? 9,
      quoteDecimals: p.quote_decimals ?? 9,
    });
  }

  const trades = db
    .prepare('SELECT sig, ix, pool, side, base_amount, quote_amount, ts FROM trades WHERE trader = ? ORDER BY ts DESC LIMIT 50')
    .all(wallet) as unknown as Array<{
      sig: string;
      ix: number;
      pool: string;
      side: string;
      base_amount: string;
      quote_amount: string;
      ts: number;
    }>;
  for (const t of trades) {
    const meta = poolMeta.get(t.pool);
    const qAmt = formatRawUnits(t.quote_amount, meta?.quoteDecimals ?? 9);
    const bAmt = formatRawUnits(t.base_amount, meta?.decimals ?? 9);
    items.push({
      id: `trade:${t.sig}:${t.ix}`,
      kind: 'swap',
      pool: t.pool,
      summary: `${t.side.toUpperCase()} swap`,
      amountText: `${qAmt} ${meta?.quoteSymbol ?? 'SOL'} / ${bAmt} ${meta?.symbol ?? 'BASE'}`,
      timestamp: t.ts,
      status: 'confirmed',
      signature: t.sig,
    });
  }

  const locks = queryLocks(db, { owner: wallet, limit: 50 });
  for (const l of locks) {
    items.push({
      id: `lock:${l.address}`,
      kind: 'lock',
      pool: l.pool,
      summary: `LP Lock (Tier ${l.tier})`,
      amountText: `${formatRawUnits(l.amount, l.lpDecimals ?? 9)} LP`,
      timestamp: l.startAt,
      status: l.status,
      signature: null,
    });
  }

  const dcas = queryDcaPlans(db, { owner: wallet, status: 'all' });
  for (const d of dcas) {
    const meta = poolMeta.get(d.pool);
    const isBuy = d.side === 'buy';
    const dec = isBuy ? (meta?.quoteDecimals ?? 9) : (meta?.decimals ?? 9);
    const sym = isBuy ? (meta?.quoteSymbol ?? 'SOL') : (meta?.symbol ?? 'BASE');
    items.push({
      id: `dca:${d.address}`,
      kind: 'dca',
      pool: d.pool,
      summary: `${d.side.toUpperCase()} DCA (${d.fillsDone}/${d.fillsTotal})`,
      amountText: `${formatRawUnits(d.totalIn, dec)} ${sym}`,
      timestamp: d.createdAt,
      status: d.status,
      signature: null,
    });
  }

  const bands = queryBandPositions(db, { owner: wallet, status: 'all' });
  for (const b of bands) {
    const meta = poolMeta.get(b.pool);
    items.push({
      id: `band:${b.address}`,
      kind: 'band',
      pool: b.pool,
      summary: `Band (-${b.lowerBps}/+${b.upperBps} bps)`,
      amountText: `${formatRawUnits(b.depositLamports, meta?.quoteDecimals ?? 9)} ${meta?.quoteSymbol ?? 'SOL'}`,
      timestamp: b.createdAt,
      status: b.status,
      signature: null,
    });
  }

  items.sort((a, b) => b.timestamp - a.timestamp);
  return items.slice(0, 100);
}
