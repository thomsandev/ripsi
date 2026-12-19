import { BPS_DENOMINATOR, MINIMUM_LIQUIDITY, STAKING_PRECISION } from './constants.js';

export interface PoolReserves {
  baseReserve: bigint;
  quoteReserve: bigint;
  lpSupply?: bigint;
}

export interface PoolReservesWithLp {
  baseReserve: bigint;
  quoteReserve: bigint;
  lpSupply: bigint;
}

export interface AmmFeeConfig {
  lpFeeBps: number;
  protocolFeeBps: number;
  creatorFeeBps: number;
}

export interface CreatePoolQuote {
  initialLp: bigint;
  lockedLp: bigint;
  creatorLp: bigint;
}

export interface BuyQuote {
  baseAmountOut: bigint;
  quoteInNet: bigint;
  lpFee: bigint;
  protocolFee: bigint;
  creatorFee: bigint;
  totalQuoteIn: bigint;
  poolQuoteIn: bigint;
  maxQuoteIn: bigint;
  newBaseReserve: bigint;
  newQuoteReserve: bigint;
  priceImpactBps: number;
}

export interface SellQuote {
  baseAmountIn: bigint;
  quoteOutGross: bigint;
  lpFee: bigint;
  protocolFee: bigint;
  creatorFee: bigint;
  totalFees: bigint;
  userQuoteOut: bigint;
  poolQuoteOut: bigint;
  minQuoteOut: bigint;
  newBaseReserve: bigint;
  newQuoteReserve: bigint;
  priceImpactBps: number;
}

export interface DepositQuote {
  lpAmountOut: bigint;
  baseIn: bigint;
  quoteIn: bigint;
  maxBaseIn: bigint;
  maxQuoteIn: bigint;
}

export interface WithdrawQuote {
  lpAmountIn: bigint;
  baseOut: bigint;
  quoteOut: bigint;
  minBaseOut: bigint;
  minQuoteOut: bigint;
}

export function ceilDiv(num: bigint, den: bigint): bigint {
  if (den <= 0n) {
    throw new RangeError('Division by non-positive denominator');
  }
  if (num < 0n) {
    throw new RangeError('Negative numerator in ceilDiv');
  }
  if (num === 0n) {
    return 0n;
  }
  return (num + den - 1n) / den;
}

export function integerSqrt(n: bigint): bigint {
  if (n < 0n) {
    throw new RangeError('Negative input to integerSqrt');
  }
  if (n < 2n) {
    return n;
  }
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

function validateSlippageBps(slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10_000) {
    throw new RangeError(`Invalid slippageBps: ${slippageBps}`);
  }
  return BigInt(slippageBps);
}

// ---------------------------------------------------------------------------
// AMM Constant-Product Math (1:1 with programs/juice_amm/src/lib.rs)
// ---------------------------------------------------------------------------

export function quoteCreatePool(baseIn: bigint, quoteIn: bigint): CreatePoolQuote {
  if (baseIn <= 0n || quoteIn <= 0n) {
    throw new RangeError('Initial reserves must be greater than zero');
  }
  const initialLp = integerSqrt(baseIn * quoteIn);
  if (initialLp <= MINIMUM_LIQUIDITY) {
    throw new RangeError('Initial liquidity too low (must exceed MINIMUM_LIQUIDITY = 100)');
  }
  return {
    initialLp,
    lockedLp: MINIMUM_LIQUIDITY,
    creatorLp: initialLp - MINIMUM_LIQUIDITY,
  };
}

export function quoteBuy(
  pool: PoolReserves,
  feeCfg: AmmFeeConfig,
  baseAmountOut: bigint,
  slippageBps = 0,
): BuyQuote {
  if (baseAmountOut <= 0n) {
    throw new RangeError('baseAmountOut must be greater than zero');
  }
  if (pool.baseReserve <= 0n || pool.quoteReserve <= 0n) {
    throw new RangeError('Pool has no liquidity');
  }
  if (baseAmountOut >= pool.baseReserve) {
    throw new RangeError('Insufficient pool base liquidity');
  }
  const slip = validateSlippageBps(slippageBps);

  const quoteInNet = ceilDiv(pool.quoteReserve * baseAmountOut, pool.baseReserve - baseAmountOut);
  const lpFee = ceilDiv(quoteInNet * BigInt(feeCfg.lpFeeBps), BPS_DENOMINATOR);
  const protocolFee = ceilDiv(quoteInNet * BigInt(feeCfg.protocolFeeBps), BPS_DENOMINATOR);
  const creatorFee = ceilDiv(quoteInNet * BigInt(feeCfg.creatorFeeBps), BPS_DENOMINATOR);

  const totalQuoteIn = quoteInNet + lpFee + protocolFee + creatorFee;
  const poolQuoteIn = quoteInNet + lpFee;
  const maxQuoteIn = ceilDiv(totalQuoteIn * (BPS_DENOMINATOR + slip), BPS_DENOMINATOR);

  const newBaseReserve = pool.baseReserve - baseAmountOut;
  const newQuoteReserve = pool.quoteReserve + poolQuoteIn;

  // Spot quote = quoteReserve * baseAmountOut / baseReserve
  const spotQuote = (pool.quoteReserve * baseAmountOut) / pool.baseReserve;
  const priceImpactBps =
    spotQuote > 0n && quoteInNet > spotQuote
      ? Number(((quoteInNet - spotQuote) * BPS_DENOMINATOR) / spotQuote)
      : 0;

  return {
    baseAmountOut,
    quoteInNet,
    lpFee,
    protocolFee,
    creatorFee,
    totalQuoteIn,
    poolQuoteIn,
    maxQuoteIn,
    newBaseReserve,
    newQuoteReserve,
    priceImpactBps,
  };
}

export function quoteBuyExactQuoteIn(
  pool: PoolReserves,
  feeCfg: AmmFeeConfig,
  quoteAmountIn: bigint,
  slippageBps = 0,
): BuyQuote {
  if (quoteAmountIn <= 0n) {
    throw new RangeError('quoteAmountIn must be greater than zero');
  }
  if (pool.baseReserve <= 1n || pool.quoteReserve <= 0n) {
    throw new RangeError('Insufficient pool liquidity');
  }
  validateSlippageBps(slippageBps);

  let lo = 1n;
  let hi = pool.baseReserve - 1n;
  let best: BuyQuote | null = null;

  while (lo <= hi) {
    const mid = (lo + hi) / 2n;
    const q = quoteBuy(pool, feeCfg, mid, slippageBps);
    if (q.totalQuoteIn <= quoteAmountIn) {
      best = q;
      lo = mid + 1n;
    } else {
      hi = mid - 1n;
    }
  }

  if (!best) {
    throw new RangeError('quoteAmountIn too small to buy at least 1 base unit');
  }
  return best;
}

export function quoteSell(
  pool: PoolReserves,
  feeCfg: AmmFeeConfig,
  baseAmountIn: bigint,
  slippageBps = 0,
): SellQuote {
  if (baseAmountIn <= 0n) {
    throw new RangeError('baseAmountIn must be greater than zero');
  }
  if (pool.baseReserve <= 0n || pool.quoteReserve <= 0n) {
    throw new RangeError('Pool has no liquidity');
  }
  const slip = validateSlippageBps(slippageBps);

  const quoteOutGross = (pool.quoteReserve * baseAmountIn) / (pool.baseReserve + baseAmountIn);
  const lpFee = ceilDiv(quoteOutGross * BigInt(feeCfg.lpFeeBps), BPS_DENOMINATOR);
  const protocolFee = ceilDiv(quoteOutGross * BigInt(feeCfg.protocolFeeBps), BPS_DENOMINATOR);
  const creatorFee = ceilDiv(quoteOutGross * BigInt(feeCfg.creatorFeeBps), BPS_DENOMINATOR);
  const totalFees = lpFee + protocolFee + creatorFee;

  if (quoteOutGross <= totalFees) {
    throw new RangeError('Sell amount too small after fees');
  }

  const userQuoteOut = quoteOutGross - totalFees;
  const poolQuoteOut = userQuoteOut + protocolFee + creatorFee;
  const minQuoteOut = (userQuoteOut * (BPS_DENOMINATOR - slip)) / BPS_DENOMINATOR;

  const newBaseReserve = pool.baseReserve + baseAmountIn;
  const newQuoteReserve = pool.quoteReserve - poolQuoteOut;

  const spotQuote = (pool.quoteReserve * baseAmountIn) / pool.baseReserve;
  const priceImpactBps =
    spotQuote > 0n && spotQuote > quoteOutGross
      ? Number(((spotQuote - quoteOutGross) * BPS_DENOMINATOR) / spotQuote)
      : 0;

  return {
    baseAmountIn,
    quoteOutGross,
    lpFee,
    protocolFee,
    creatorFee,
    totalFees,
    userQuoteOut,
    poolQuoteOut,
    minQuoteOut,
    newBaseReserve,
    newQuoteReserve,
    priceImpactBps,
  };
}

export function quoteDeposit(
  pool: PoolReservesWithLp,
  lpAmountOut: bigint,
  slippageBps = 0,
): DepositQuote {
  if (lpAmountOut <= 0n) {
    throw new RangeError('lpAmountOut must be greater than zero');
  }
  if (pool.lpSupply <= 0n) {
    throw new RangeError('Pool has no LP supply');
  }
  const slip = validateSlippageBps(slippageBps);

  const baseIn = ceilDiv(lpAmountOut * pool.baseReserve, pool.lpSupply);
  const quoteIn = ceilDiv(lpAmountOut * pool.quoteReserve, pool.lpSupply);
  const maxBaseIn = ceilDiv(baseIn * (BPS_DENOMINATOR + slip), BPS_DENOMINATOR);
  const maxQuoteIn = ceilDiv(quoteIn * (BPS_DENOMINATOR + slip), BPS_DENOMINATOR);

  return {
    lpAmountOut,
    baseIn,
    quoteIn,
    maxBaseIn,
    maxQuoteIn,
  };
}

export function quoteDepositFromSide(
  pool: PoolReservesWithLp,
  side: 'base' | 'quote',
  amount: bigint,
  slippageBps = 0,
): DepositQuote {
  if (amount <= 0n) {
    throw new RangeError('Deposit amount must be greater than zero');
  }
  if (pool.lpSupply <= 0n || pool.baseReserve <= 0n || pool.quoteReserve <= 0n) {
    throw new RangeError('Pool has no liquidity');
  }

  let lpAmountOut =
    side === 'base'
      ? (amount * pool.lpSupply) / pool.baseReserve
      : (amount * pool.lpSupply) / pool.quoteReserve;

  while (lpAmountOut > 0n) {
    const required =
      side === 'base'
        ? ceilDiv(lpAmountOut * pool.baseReserve, pool.lpSupply)
        : ceilDiv(lpAmountOut * pool.quoteReserve, pool.lpSupply);
    if (required <= amount) {
      break;
    }
    lpAmountOut -= 1n;
  }

  if (lpAmountOut <= 0n) {
    throw new RangeError('Deposit amount too small for 1 LP unit');
  }

  return quoteDeposit(pool, lpAmountOut, slippageBps);
}

export function quoteWithdraw(
  pool: PoolReservesWithLp,
  lpAmountIn: bigint,
  slippageBps = 0,
): WithdrawQuote {
  if (lpAmountIn <= 0n) {
    throw new RangeError('lpAmountIn must be greater than zero');
  }
  if (pool.lpSupply <= lpAmountIn) {
    throw new RangeError('Insufficient pool LP supply (cannot burn locked minimum liquidity)');
  }
  const slip = validateSlippageBps(slippageBps);

  const baseOut = (lpAmountIn * pool.baseReserve) / pool.lpSupply;
  const quoteOut = (lpAmountIn * pool.quoteReserve) / pool.lpSupply;
  if (baseOut === 0n && quoteOut === 0n) {
    throw new RangeError('Withdraw amount too small (zero output)');
  }

  const minBaseOut = (baseOut * (BPS_DENOMINATOR - slip)) / BPS_DENOMINATOR;
  const minQuoteOut = (quoteOut * (BPS_DENOMINATOR - slip)) / BPS_DENOMINATOR;

  return {
    lpAmountIn,
    baseOut,
    quoteOut,
    minBaseOut,
    minQuoteOut,
  };
}

// ---------------------------------------------------------------------------
// Band Math (1:1 with programs/juice_band/src/lib.rs & math-DkYJV1Fu.js)
// ---------------------------------------------------------------------------

export interface BandWidthParams {
  lowerBps: number;
  upperBps: number;
  hysteresisBps: number;
}

export interface BandPriceLevels {
  centre: number;
  lower: number;
  upper: number;
  exitBelow: number;
  exitAbove: number;
  reenterLow: number;
  reenterHigh: number;
}

export interface ReservePoint {
  base: bigint;
  quote: bigint;
}

export function bandPrices(centrePrice: number, params: BandWidthParams): BandPriceLevels {
  const scale = (bps: number) => centrePrice * (1 + bps / 10_000);
  return {
    centre: centrePrice,
    lower: scale(-params.lowerBps),
    upper: scale(params.upperBps),
    exitBelow: scale(-params.lowerBps - params.hysteresisBps),
    exitAbove: scale(params.upperBps + params.hysteresisBps),
    reenterLow: scale(-params.lowerBps + params.hysteresisBps),
    reenterHigh: scale(params.upperBps - params.hysteresisBps),
  };
}

export function isOutOfBand(
  spot: ReservePoint,
  centre: ReservePoint,
  params: BandWidthParams,
): 'below' | 'above' | null {
  const lhs = spot.quote * centre.base * BPS_DENOMINATOR;
  const rhsBase = centre.quote * spot.base;
  const lowFactor = BPS_DENOMINATOR - BigInt(params.lowerBps + params.hysteresisBps);
  const highFactor = BPS_DENOMINATOR + BigInt(params.upperBps + params.hysteresisBps);
  if (lhs < rhsBase * lowFactor) {
    return 'below';
  }
  if (lhs > rhsBase * highFactor) {
    return 'above';
  }
  return null;
}

export function isInReentryZone(
  spot: ReservePoint,
  centre: ReservePoint,
  params: BandWidthParams,
): boolean {
  const lhs = spot.quote * centre.base * BPS_DENOMINATOR;
  const rhsBase = centre.quote * spot.base;
  const lowFactor = BPS_DENOMINATOR - BigInt(params.lowerBps) + BigInt(params.hysteresisBps);
  const highFactor = BPS_DENOMINATOR + BigInt(params.upperBps) - BigInt(params.hysteresisBps);
  return lhs >= rhsBase * lowFactor && lhs <= rhsBase * highFactor;
}

export interface BandFeeConfig {
  feeEntryLamports: bigint;
  feeExitLamports: bigint;
  closeRewardLamports: bigint;
}

export function computeBandFeeBudget(cfg: BandFeeConfig, cycles: number): bigint {
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > 100) {
    throw new RangeError(`cycles must be an integer in 1..100, got ${cycles}`);
  }
  return BigInt(cycles + 1) * (cfg.feeEntryLamports + cfg.feeExitLamports) + cfg.closeRewardLamports;
}

export interface BandDraftInput {
  depositLamports: bigint;
  cycles: number;
  lowerBps: number;
  upperBps: number;
  hysteresisBps: number;
  trailing: boolean;
  withdrawBps: number;
  waitMode: number;
  minGapSecs: number;
  maxReentriesPerDay: number;
  maxCostBps: number;
  lifetimeSecs: number;
}

export interface BandValidationConfig {
  paused: boolean;
  minPositionLamports: bigint;
  maxPositionLamports: bigint;
  maxOwnerLamports: bigint;
  maxTotalLamports: bigint;
  totalOpenLamports: bigint;
  minRealQuote: bigint;
  minGapSecs: number;
  maxLifetimeSecs: number;
  feeEntryLamports: bigint;
  feeExitLamports: bigint;
  closeRewardLamports: bigint;
  protocolFeeBps: number;
}

export interface BandValidationContext {
  config: BandValidationConfig;
  poolQuoteReserve: bigint;
  poolFeeBps: number;
  ownerOpenLamports: bigint;
}

export interface ValidationProblem {
  code: string;
  message: string;
}

export interface BandValidationResult {
  ok: boolean;
  problems: ValidationProblem[];
  feeBudget: bigint;
}

export function validateBandDraft(
  draft: BandDraftInput,
  ctx: BandValidationContext,
): BandValidationResult {
  const cfg = ctx.config;
  const problems: ValidationProblem[] = [];

  if (cfg.paused) {
    problems.push({ code: 'Paused', message: 'Band program is currently paused.' });
  }
  if (!Number.isInteger(draft.lowerBps) || draft.lowerBps < 500 || draft.lowerBps > 5_000) {
    problems.push({ code: 'InvalidBandWidth', message: 'lowerBps must be between 500 and 5000.' });
  }
  if (!Number.isInteger(draft.upperBps) || draft.upperBps < 500 || draft.upperBps > 5_000) {
    problems.push({ code: 'InvalidBandWidth', message: 'upperBps must be between 500 and 5000.' });
  }
  const minSide = Math.min(draft.lowerBps, draft.upperBps);
  if (
    !Number.isInteger(draft.hysteresisBps) ||
    draft.hysteresisBps < 100 ||
    draft.hysteresisBps > 1_000 ||
    draft.hysteresisBps * 2 > minSide
  ) {
    problems.push({
      code: 'InvalidHysteresis',
      message: 'hysteresisBps must be 100..=1000 and at most half of narrower side.',
    });
  }
  if (!Number.isInteger(draft.withdrawBps) || draft.withdrawBps < 5_000 || draft.withdrawBps > 10_000) {
    problems.push({ code: 'InvalidWithdrawBps', message: 'withdrawBps must be 5000..=10000.' });
  }
  if (draft.waitMode !== 0 && draft.waitMode !== 1) {
    problems.push({ code: 'InvalidWaitMode', message: 'waitMode must be 0 or 1.' });
  }
  const gapFloor = cfg.minGapSecs < 1_800 ? cfg.minGapSecs : 1_800;
  if (draft.minGapSecs < gapFloor || draft.minGapSecs > 604_800) {
    problems.push({
      code: 'InvalidMinGap',
      message: `minGapSecs must be between ${gapFloor} and 604800.`,
    });
  }
  if (
    !Number.isInteger(draft.maxReentriesPerDay) ||
    draft.maxReentriesPerDay < 1 ||
    draft.maxReentriesPerDay > 6
  ) {
    problems.push({ code: 'InvalidMaxReentries', message: 'maxReentriesPerDay must be 1..=6.' });
  }
  const minCostBps = ctx.poolFeeBps + cfg.protocolFeeBps + 30;
  if (
    !Number.isInteger(draft.maxCostBps) ||
    draft.maxCostBps < 50 ||
    draft.maxCostBps > 300 ||
    draft.maxCostBps < minCostBps
  ) {
    problems.push({
      code: 'InvalidMaxCost',
      message: `maxCostBps must be in ${Math.max(50, minCostBps)}..=300.`,
    });
  }
  if (!Number.isInteger(draft.cycles) || draft.cycles < 1 || draft.cycles > 100) {
    problems.push({ code: 'InvalidCycles', message: 'cycles must be 1..=100.' });
  }
  if (draft.lifetimeSecs < 86_400 || draft.lifetimeSecs > cfg.maxLifetimeSecs) {
    problems.push({
      code: 'InvalidLifetime',
      message: `lifetimeSecs must be between 86400 and ${cfg.maxLifetimeSecs}.`,
    });
  }
  if (draft.depositLamports < cfg.minPositionLamports) {
    problems.push({
      code: 'DepositTooSmall',
      message: `depositLamports below minimum ${cfg.minPositionLamports}.`,
    });
  }
  if (draft.depositLamports > cfg.maxPositionLamports) {
    problems.push({
      code: 'DepositTooLarge',
      message: `depositLamports above maximum ${cfg.maxPositionLamports}.`,
    });
  }
  if (ctx.poolQuoteReserve < cfg.minRealQuote) {
    problems.push({
      code: 'PoolLiquidityTooLow',
      message: `Pool quote reserve below minRealQuote (${cfg.minRealQuote}).`,
    });
  }
  if (ctx.ownerOpenLamports + draft.depositLamports > cfg.maxOwnerLamports) {
    problems.push({
      code: 'OwnerCapExceeded',
      message: 'Owner open lamports cap exceeded.',
    });
  }
  if (cfg.totalOpenLamports + draft.depositLamports > cfg.maxTotalLamports) {
    problems.push({
      code: 'GlobalCapExceeded',
      message: 'Global open lamports cap exceeded.',
    });
  }

  const feeBudget =
    Number.isInteger(draft.cycles) && draft.cycles >= 1 && draft.cycles <= 100
      ? computeBandFeeBudget(cfg, draft.cycles)
      : 0n;

  return {
    ok: problems.length === 0,
    problems,
    feeBudget,
  };
}

// ---------------------------------------------------------------------------
// Staking Math (1:1 with programs/juice_staking/src/lib.rs)
// ---------------------------------------------------------------------------

export interface StakePoolMathState {
  totalStaked: bigint;
  rewardRateScaled: bigint;
  lastUpdateTs: bigint | number;
  periodFinishTs: bigint | number;
  rewardPerTokenStored: bigint;
}

export interface UserStakeMathState {
  amount: bigint;
  rewardPerTokenPaid: bigint;
  rewardsOwed: bigint;
}

export function computePendingStakingRewards(
  pool: StakePoolMathState,
  userStake: UserStakeMathState,
  nowTs: bigint | number,
): bigint {
  const now = BigInt(nowTs);
  const periodFinish = BigInt(pool.periodFinishTs);
  const lastUpdate = BigInt(pool.lastUpdateTs);
  const applicableTs = now < periodFinish ? now : periodFinish;

  let rpt = pool.rewardPerTokenStored;
  if (pool.totalStaked > 0n && applicableTs > lastUpdate) {
    const elapsed = applicableTs - lastUpdate;
    const delta = (elapsed * pool.rewardRateScaled) / pool.totalStaked;
    rpt += delta;
  }

  const diff = rpt >= userStake.rewardPerTokenPaid ? rpt - userStake.rewardPerTokenPaid : 0n;
  const earned = (userStake.amount * diff) / STAKING_PRECISION;
  return userStake.rewardsOwed + earned;
}

// ---------------------------------------------------------------------------
// DCA Math (1:1 with programs/juice_dca/src/lib.rs)
// ---------------------------------------------------------------------------

export function computeDcaSliceAmount(
  remainingIn: bigint,
  fillsTotal: number,
  fillsDone: number,
): bigint {
  if (remainingIn <= 0n) {
    return 0n;
  }
  const remFills = fillsTotal - fillsDone;
  if (remFills <= 0) {
    return 0n;
  }
  if (remFills === 1) {
    return remainingIn;
  }
  return remainingIn / BigInt(remFills);
}

export interface DcaDraftInput {
  side: 0 | 1;
  totalIn: bigint;
  fillsTotal: number;
  intervalSecs: number;
  maxCostBps: number;
}

export interface DcaValidationConfig {
  paused: boolean;
  minIntervalSecs: number;
  maxDurationSecs: number;
  keeperFeeLamports: bigint;
  minFillLamports: bigint;
  maxFillLamports: bigint;
  maxPlanLamports: bigint;
  maxOwnerLamports: bigint;
  maxTotalLamports: bigint;
  totalOpenLamports: bigint;
}

export interface DcaValidationContext {
  config: DcaValidationConfig;
  pool: PoolReserves;
  ownerOpenLamports: bigint;
}

export interface DcaValidationResult {
  ok: boolean;
  problems: ValidationProblem[];
  notionalLamports: bigint;
  perFillLamports: bigint;
  keeperFeeBudget: bigint;
}

export function validateDcaDraft(
  draft: DcaDraftInput,
  ctx: DcaValidationContext,
): DcaValidationResult {
  const cfg = ctx.config;
  const problems: ValidationProblem[] = [];

  if (cfg.paused) {
    problems.push({ code: 'Paused', message: 'DCA program is currently paused.' });
  }
  if (draft.side !== 0 && draft.side !== 1) {
    problems.push({ code: 'InvalidSide', message: 'side must be 0 (buy) or 1 (sell).' });
  }
  if (draft.totalIn <= 0n) {
    problems.push({ code: 'ZeroAmount', message: 'totalIn must be greater than zero.' });
  }
  if (!Number.isInteger(draft.fillsTotal) || draft.fillsTotal < 2) {
    problems.push({ code: 'InvalidFillsTotal', message: 'fillsTotal must be at least 2.' });
  }
  if (draft.intervalSecs < cfg.minIntervalSecs) {
    problems.push({
      code: 'InvalidInterval',
      message: `intervalSecs must be at least ${cfg.minIntervalSecs}.`,
    });
  }
  const totalDuration = draft.fillsTotal * draft.intervalSecs;
  if (totalDuration > cfg.maxDurationSecs) {
    problems.push({
      code: 'DurationTooLong',
      message: `Total duration (${totalDuration}s) exceeds maxDurationSecs (${cfg.maxDurationSecs}s).`,
    });
  }
  if (!Number.isInteger(draft.maxCostBps) || draft.maxCostBps < 50 || draft.maxCostBps > 500) {
    problems.push({ code: 'InvalidMaxCost', message: 'maxCostBps must be between 50 and 500.' });
  }
  if (ctx.pool.baseReserve <= 0n || ctx.pool.quoteReserve <= 0n) {
    problems.push({ code: 'EmptyPool', message: 'Pool has no liquidity.' });
  }

  const notionalLamports =
    draft.side === 0
      ? draft.totalIn
      : ctx.pool.baseReserve > 0n
        ? (draft.totalIn * ctx.pool.quoteReserve) / ctx.pool.baseReserve
        : 0n;

  const perFillLamports =
    draft.fillsTotal > 0 ? notionalLamports / BigInt(draft.fillsTotal) : 0n;

  if (perFillLamports < cfg.minFillLamports) {
    problems.push({
      code: 'FillTooSmall',
      message: `Per-fill notional (${perFillLamports}) below minimum (${cfg.minFillLamports}).`,
    });
  }
  if (perFillLamports > cfg.maxFillLamports) {
    problems.push({
      code: 'FillTooLarge',
      message: `Per-fill notional (${perFillLamports}) above maximum (${cfg.maxFillLamports}).`,
    });
  }
  if (notionalLamports > cfg.maxPlanLamports) {
    problems.push({
      code: 'PlanTooLarge',
      message: `Plan notional (${notionalLamports}) exceeds maxPlanLamports (${cfg.maxPlanLamports}).`,
    });
  }
  if (ctx.ownerOpenLamports + notionalLamports > cfg.maxOwnerLamports) {
    problems.push({
      code: 'OwnerCapExceeded',
      message: 'Owner open lamports cap exceeded.',
    });
  }
  if (cfg.totalOpenLamports + notionalLamports > cfg.maxTotalLamports) {
    problems.push({
      code: 'GlobalCapExceeded',
      message: 'Global open lamports cap exceeded.',
    });
  }

  const keeperFeeBudget =
    draft.fillsTotal > 0 ? BigInt(draft.fillsTotal) * cfg.keeperFeeLamports : 0n;

  return {
    ok: problems.length === 0,
    problems,
    notionalLamports,
    perFillLamports,
    keeperFeeBudget,
  };
}

export function allocateWeights(budget: bigint, weights: number[]): bigint[] {
  if (!weights.length) return [];
  if (weights.some((w) => !Number.isInteger(w) || w < 0)) {
    throw new Error('Weights must be non-negative integers.');
  }
  const sum = BigInt(weights.reduce((acc, w) => acc + w, 0));
  if (sum === 0n || budget <= 0n) return weights.map(() => 0n);
  const out = weights.map((w) => (budget * BigInt(w)) / sum);
  const rem = budget - out.reduce((acc, v) => acc + v, 0n);
  for (let i = out.length - 1; i >= 0; i--) {
    if (weights[i]! > 0) {
      out[i] = out[i]! + rem;
      break;
    }
  }
  return out;
}

const U64_MAX = (1n << 64n) - 1n;

export function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

export function normalizeLimitFraction(
  rawNum: bigint,
  rawDen: bigint,
): { limitNum: bigint; limitDen: bigint } {
  if (rawNum <= 0n || rawDen <= 0n) {
    throw new Error('Limit price numerator and denominator must be positive.');
  }
  const g = gcdBigInt(rawNum, rawDen);
  let num = rawNum / g;
  let den = rawDen / g;

  if (num > U64_MAX || den > U64_MAX) {
    const maxVal = num > den ? num : den;
    // Scale both down by ceil(maxVal / U64_MAX)
    const divisor = (maxVal + U64_MAX - 1n) / U64_MAX;
    num = num / divisor;
    den = den / divisor;
    if (num <= 0n || den <= 0n || num > U64_MAX || den > U64_MAX) {
      throw new Error('Limit price ratio cannot be represented within u64 bounds.');
    }
    const g2 = gcdBigInt(num, den);
    num /= g2;
    den /= g2;
  }

  // Verify price is preserved within 1 bps: |num/den - rawNum/rawDen| / (rawNum/rawDen) <= 1e-4
  const lhs = num * rawDen;
  const rhs = rawNum * den;
  const diff = lhs >= rhs ? lhs - rhs : rhs - lhs;
  if (diff * 10_000n > rhs) {
    throw new Error('Limit price ratio cannot be represented within u64 bounds within 1 bps tolerance.');
  }

  return { limitNum: num, limitDen: den };
}

export function buildLadderPreset(
  preset: 'dip' | 'band-sell',
  budget: bigint,
  spotNum: bigint,
  spotDen: bigint,
): Array<{
  id: string;
  side: 'buy' | 'sell';
  pctOffset: number;
  amount: bigint;
  limitNum: bigint;
  limitDen: bigint;
}> {
  if (budget <= 0n || spotNum <= 0n || spotDen <= 0n) return [];
  const makeLimit = (pctOffset: number) => {
    const factor = Math.max(100, Math.round((100 + pctOffset) * 100));
    return normalizeLimitFraction(spotNum * BigInt(factor), spotDen * 10_000n);
  };

  if (preset === 'dip') {
    const pcts = [-10, -20, -40];
    const amounts = allocateWeights(budget, [1, 2, 3]);
    return pcts.map((pct, i) => ({
      id: `dip-${i}`,
      side: 'buy' as const,
      pctOffset: pct,
      amount: amounts[i] ?? 0n,
      ...makeLimit(pct),
    }));
  }
  if (preset === 'band-sell') {
    const pcts = [25, 50, 100];
    const amounts = allocateWeights(budget, [1, 1, 1]);
    return pcts.map((pct, i) => ({
      id: `sell-${i}`,
      side: 'sell' as const,
      pctOffset: pct,
      amount: amounts[i] ?? 0n,
      ...makeLimit(pct),
    }));
  }
  throw new Error(`Unsupported ladder preset: ${String(preset)}`);
}

export function quoteZapSingleSide(
  side: 'base' | 'quote',
  totalIn: bigint,
  pool: {
    baseReserve: bigint;
    quoteReserve: bigint;
    lpSupply: bigint;
    lpFeeBps: number;
    protocolFeeBps: number;
    creatorFeeBps: number;
  },
): {
  swapIn: bigint;
  swapOut: bigint;
  depositBase: bigint;
  depositQuote: bigint;
  expectedLpOut: bigint;
} {
  if (totalIn <= 1n || pool.baseReserve <= 0n || pool.quoteReserve <= 0n || pool.lpSupply <= 0n) {
    return {
      swapIn: 0n,
      swapOut: 0n,
      depositBase: 0n,
      depositQuote: 0n,
      expectedLpOut: 0n,
    };
  }

  const swapIn = totalIn / 2n;
  const remaining = totalIn - swapIn;
  const fees = {
    lpFeeBps: pool.lpFeeBps,
    protocolFeeBps: pool.protocolFeeBps,
    creatorFeeBps: pool.creatorFeeBps,
  };

  if (side === 'quote') {
    const buyQ = quoteBuyExactQuoteIn(
      { baseReserve: pool.baseReserve, quoteReserve: pool.quoteReserve },
      fees,
      swapIn,
    );
    const postBase = pool.baseReserve - buyQ.baseAmountOut;
    const postQuote = pool.quoteReserve + buyQ.quoteInNet + buyQ.lpFee;
    const lpFromBase = (buyQ.baseAmountOut * pool.lpSupply) / postBase;
    const lpFromQuote = (remaining * pool.lpSupply) / postQuote;
    const expectedLpOut = lpFromBase < lpFromQuote ? lpFromBase : lpFromQuote;
    return {
      swapIn: buyQ.totalQuoteIn,
      swapOut: buyQ.baseAmountOut,
      depositBase: buyQ.baseAmountOut,
      depositQuote: remaining,
      expectedLpOut,
    };
  }

  const sellQ = quoteSell(
    { baseReserve: pool.baseReserve, quoteReserve: pool.quoteReserve },
    fees,
    swapIn,
  );
  const postBase = pool.baseReserve + swapIn;
  const postQuote = pool.quoteReserve - sellQ.quoteOutGross + sellQ.lpFee;
  const lpFromBase = (remaining * pool.lpSupply) / postBase;
  const lpFromQuote = (sellQ.userQuoteOut * pool.lpSupply) / postQuote;
  const expectedLpOut = lpFromBase < lpFromQuote ? lpFromBase : lpFromQuote;
  return {
    swapIn,
    swapOut: sellQ.userQuoteOut,
    depositBase: remaining,
    depositQuote: sellQ.userQuoteOut,
    expectedLpOut,
  };
}
