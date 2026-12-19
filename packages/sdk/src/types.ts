export interface HealthDto {
  ok: boolean;
  cluster: string;
  slot: number;
  dbReady: boolean;
}

export interface StatsDto {
  poolCount: number;
  totalLiquidityUsd: number;
  totalLiquiditySol: number;
  volume24hUsd: number;
  volume24hSol: number;
  tradeCount24h: number;
  lockCount: number;
  solUsd: number;
  lastIndexedSlot: number;
  lastIndexedAt: string | null;
}

export interface PoolDto {
  id: string;
  poolAddress: string;
  baseMint: string;
  quoteMint: string;
  lpMint: string;
  symbol: string;
  name: string;
  decimals: number;
  quoteSymbol: string;
  quoteDecimals: number;
  baseReserve: string;
  quoteReserve: string;
  lpSupply: string;
  lpFeeBps: number;
  protocolFeeBps: number;
  creatorFeeBps: number;
  priceSol: number;
  priceQuote: number;
  liquidityUsd: number;
  volumeUsd: {
    h24: number;
  };
  feesUsd24h: number;
  squeeze: number | null;
  priceChange: {
    m5: number;
    h1: number;
    h6: number;
    h24: number;
  };
  txns24h: {
    buys: number;
    sells: number;
  };
  ageHours: number;
  canonical: boolean;
  verified: boolean;
  listed: boolean;
  suspect: boolean;
  nsfw: boolean;
  pairCreatedAt: string;
  updatedAt: string;
}

export interface PoolsListResponseDto {
  pools: PoolDto[];
  total: number;
  page: number;
  limit: number;
}

export interface OhlcCandleDto {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface OhlcResponseDto {
  pool: string;
  tf: string;
  syncing: boolean;
  candles: OhlcCandleDto[];
}

export interface TradeDto {
  sig: string;
  ix: number;
  t: number;
  side: 'buy' | 'sell';
  base: string;
  quote: string;
  priceQuote: number;
  priceSol: number;
  wallet: string;
}

export interface TradesResponseDto {
  pool: string;
  syncing: boolean;
  next: string | null;
  trades: TradeDto[];
}

export type SeriesPoint = [number, number, number, number];

export interface SeriesResponseDto {
  pool: string;
  range: '1d' | '7d' | '30d';
  points: SeriesPoint[];
}

export interface LockConfigDto {
  treasury: string;
  feeLamports: string;
  pausedNew: boolean;
}

export interface LockConfigResponseDto {
  enabled: boolean;
  upgradeable: boolean;
  config: LockConfigDto;
}

export interface LockTokenMetaDto {
  symbol: string | null;
  name: string | null;
  decimals: number | null;
}

export interface LockDto {
  address: string;
  owner: string;
  pool: string;
  lpMint: string;
  vault: string;
  amount: string;
  lpDecimals: number;
  tier: number;
  forever: boolean;
  startAt: number;
  unlockAt: number | null;
  nonce: string;
  feePaid: string;
  status: 'locked' | 'ready' | 'forever' | 'unlocked';
  unlockedAt: number | null;
  pctOfCirculating: number | null;
  valueUsd: number | null;
  valueSol: number | null;
  token: LockTokenMetaDto | null;
}

export interface LocksResponseDto {
  enabled: boolean;
  locks: LockDto[];
}

export interface LockPoolResponseDto {
  enabled: boolean;
  lockedLp: string;
  lockedPctOfCirculating: number;
  nextUnlockAt: number | null;
  locks: LockDto[];
}

export interface LockDetailResponseDto {
  enabled: boolean;
  pageUrl: string;
  upgradeable: boolean;
  lock: LockDto;
  token: {
    symbol: string | null;
    name: string | null;
  } | null;
}

export interface StakePoolDto {
  address: string;
  kind: 'lp' | 'token';
  stakeMint: string;
  rewardMint: string;
  totalStaked: {
    amount: string;
    uiAmount: number;
  };
  rewardRateScaled: string;
  lastUpdateTs?: number;
  periodFinishTs: number;
  stakers: number;
  aprPct: number | null;
  paused: boolean;
}

export interface UserStakeDto {
  address: string;
  pool: string;
  owner: string;
  amount: string;
  rewardsOwed: string;
  stakedAt: number;
}

export interface StakePoolsResponseDto {
  initialised: boolean;
  stale: boolean;
  ageSec: number;
  pools: StakePoolDto[];
  totals: {
    stakedValue: {
      usd: number | null;
      sol: number | null;
    };
    stakers: number;
  };
}

export interface StakePositionsResponseDto {
  enabled: boolean;
  positions: UserStakeDto[];
}

export interface BandConfigDto {
  paused: boolean;
  minPositionLamports: string;
  maxPositionLamports: string;
  maxOwnerLamports: string;
  maxTotalLamports: string;
  totalOpenLamports: string;
  minRealQuote: string;
  minGapSecs: string;
  maxLifetimeSecs: string;
  feeEntryLamports: string;
  feeExitLamports: string;
  closeRewardLamports: string;
  protocolFeeBps: number;
}

export interface BandPositionDto {
  address: string;
  owner: string;
  pool: string;
  baseMint: string;
  quoteMint: string;
  lpMint: string;
  nonce: string;
  status: 'waiting' | 'in' | 'out' | 'closed';
  active: boolean;
  depositLamports: string;
  lowerBps: number;
  upperBps: number;
  hysteresisBps: number;
  trailing: boolean;
  withdrawBps: number;
  waitMode: 'keep_both' | 'out_of_range';
  minGapSecs: number;
  maxReentriesPerDay: number;
  maxCostBps: number;
  centreBase: string;
  centreQuote: string;
  feeBudget: string;
  feePaid: string;
  movesLeft: number;
  reentries: number;
  exits: number;
  nextActionAt: number | null;
  createdAt: number;
  expiresAt: number;
}

export interface BandConfigResponseDto {
  enabled: boolean;
  config: BandConfigDto;
}

export interface BandPositionsResponseDto {
  enabled: boolean;
  positions: BandPositionDto[];
}

export interface BandPositionResponseDto {
  enabled: boolean;
  position: BandPositionDto;
}

export interface BandPoolResponseDto {
  enabled: boolean;
  pool: string;
  reserves: {
    base: string;
    quote: string;
    lpQuote: string;
  };
  history: {
    days: number;
    hoursTotal: number;
    hoursOutside: number;
    exitsBelow: number;
    exitsAbove: number;
  } | null;
}

export interface BandVolatilityResponseDto {
  enabled: boolean;
  status: 'ok' | 'young' | 'sparse' | 'stale' | 'none';
  sigmaDay: number | null;
  points: number;
  windowHours: number;
}

export interface DcaPlanDto {
  address: string;
  owner: string;
  pool: string;
  baseMint: string;
  quoteMint: string;
  nonce: string;
  side: 'buy' | 'sell';
  status: 'active' | 'done' | 'expired' | 'closed';
  totalIn: string;
  spentIn: string;
  receivedOut: string;
  fillsTotal: number;
  fillsDone: number;
  intervalSecs: number;
  nextFillAt: number;
  expiresAt: number;
  maxCostBps: number;
  limitNum: string;
  limitDen: string;
  createdAt: number;
  closedAt: number | null;
  token: LockTokenMetaDto | null;
}

export interface DcaPlansResponseDto {
  enabled: boolean;
  plans: DcaPlanDto[];
}

export interface DcaPoolResponseDto {
  enabled: boolean;
  pool: string;
  plansCount: number;
  reasons: string[];
}

export type StreamEventType = 'hello' | 'stats' | 'pool.new' | 'metrics' | 'trade';

export interface StreamEventDto<T = unknown> {
  id: string;
  event: StreamEventType;
  data: T;
}

export type BoostRiskTag =
  | 'mintable'
  | 'freezable'
  | 'new_token'
  | 'thin_market'
  | 'unverified';

export interface BoostDto {
  id: string;
  stakePoolAddress: string;
  ammPoolAddress: string | null;
  lpMint: string;
  rewardMint: string;
  rewardSymbol: string;
  totalRewards: string;
  rewardRateScaled: string;
  durationSecs: number;
  startAt: number;
  endAt: number;
  totalStaked: string;
  stakers: number;
  aprPct: number | null;
  riskTags: BoostRiskTag[];
  active: boolean;
}

export interface BoostsResponseDto {
  enabled: boolean;
  boosts: BoostDto[];
}

export interface BoostPositionDto {
  boostId: string;
  stakePoolAddress: string;
  owner: string;
  stakedLp: string;
  rewardsOwed: string;
  stakedAt: number;
}

export interface BoostPositionsResponseDto {
  owner: string;
  positions: BoostPositionDto[];
}

export type LadderPresetId = 'dip' | 'band-sell';

export interface LadderRungDto {
  id: string;
  side: 'buy' | 'sell';
  pctOffset: number;
  amount: string;
  limitNum: string;
  limitDen: string;
}

export interface LimitOrderDto {
  address: string;
  owner: string;
  pool: string;
  side: 'buy' | 'sell';
  status: 'active' | 'filled' | 'expired' | 'cancelled';
  totalIn: string;
  spentIn: string;
  receivedOut: string;
  fillsTotal: number;
  fillsDone: number;
  limitNum: string;
  limitDen: string;
  createdAt: number;
  expiresAt: number;
}

export interface OrdersResponseDto {
  orders: LimitOrderDto[];
}

export interface LpOrderPoolDto {
  poolAddress: string;
  symbol: string;
  quoteSymbol: string;
  liquidityUsd: number;
  volume24hUsd: number;
  squeeze: number;
  activeBands: number;
  eligible: boolean;
  reasons: string[];
}

export interface LpOpenPoolsResponseDto {
  pools: LpOrderPoolDto[];
}

export interface WalletHistoryItemDto {
  id: string;
  kind: 'swap' | 'lock' | 'stake' | 'band' | 'dca';
  pool: string | null;
  summary: string;
  amountText: string;
  timestamp: number;
  status: string;
  signature: string | null;
}

export interface WalletHistoryResponseDto {
  wallet: string;
  items: WalletHistoryItemDto[];
}
