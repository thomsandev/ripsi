import { describe, expect, it } from 'vitest';
import {
  MINIMUM_LIQUIDITY,
  STAKING_PRECISION,
  allocateWeights,
  bandPrices,
  buildLadderPreset,
  ceilDiv,
  computeBandFeeBudget,
  computeDcaSliceAmount,
  computePendingStakingRewards,
  integerSqrt,
  isInReentryZone,
  isOutOfBand,
  normalizeLimitFraction,
  quoteBuy,
  quoteBuyExactQuoteIn,
  quoteCreatePool,
  quoteDeposit,
  quoteDepositFromSide,
  quoteSell,
  quoteWithdraw,
  quoteZapSingleSide,
  validateBandDraft,
  validateDcaDraft,
} from '../index.js';

const defaultFees = {
  lpFeeBps: 20,
  protocolFeeBps: 5,
  creatorFeeBps: 5,
};

describe('AMM constant-product math', () => {
  it('computes integerSqrt and ceilDiv accurately', () => {
    expect(integerSqrt(0n)).toBe(0n);
    expect(integerSqrt(1n)).toBe(1n);
    expect(integerSqrt(99n)).toBe(9n);
    expect(integerSqrt(100n)).toBe(10n);
    expect(integerSqrt(10n ** 18n)).toBe(10n ** 9n);

    expect(ceilDiv(0n, 10n)).toBe(0n);
    expect(ceilDiv(10n, 10n)).toBe(1n);
    expect(ceilDiv(11n, 10n)).toBe(2n);
  });

  it('quotes createPool with MINIMUM_LIQUIDITY locked', () => {
    const q = quoteCreatePool(1_000_000_000n, 1_000_000_000n);
    expect(q.initialLp).toBe(1_000_000_000n);
    expect(q.lockedLp).toBe(MINIMUM_LIQUIDITY);
    expect(q.creatorLp).toBe(1_000_000_000n - 100n);

    expect(() => quoteCreatePool(10n, 10n)).toThrow();
  });

  it('maintains k_after >= k_before on quoteBuy and matches exact fees', () => {
    const pool = {
      baseReserve: 1_000_000_000_000n, // 1,000,000 tokens (6 dec)
      quoteReserve: 50_000_000_000n, // 50 SOL
    };
    const kBefore = pool.baseReserve * pool.quoteReserve;

    for (const baseOut of [1n, 123_456n, 1_000_000_000n, 500_000_000_000n]) {
      const q = quoteBuy(pool, defaultFees, baseOut, 50);
      const kAfter = q.newBaseReserve * q.newQuoteReserve;
      expect(kAfter >= kBefore).toBe(true);
      expect(q.totalQuoteIn).toBe(q.quoteInNet + q.lpFee + q.protocolFee + q.creatorFee);
      expect(q.poolQuoteIn).toBe(q.quoteInNet + q.lpFee);
      expect(q.maxQuoteIn >= q.totalQuoteIn).toBe(true);
    }
  });

  it('quoteBuyExactQuoteIn finds max baseOut fitting within budget', () => {
    const pool = {
      baseReserve: 1_000_000_000_000n,
      quoteReserve: 50_000_000_000n,
    };
    const budget = 1_000_000_000n; // 1 SOL
    const exact = quoteBuyExactQuoteIn(pool, defaultFees, budget, 100);
    expect(exact.totalQuoteIn <= budget).toBe(true);
    // Next unit of base must exceed budget
    const nextUnit = quoteBuy(pool, defaultFees, exact.baseAmountOut + 1n, 0);
    expect(nextUnit.totalQuoteIn > budget).toBe(true);
  });

  it('maintains k_after >= k_before on quoteSell and retains LP fee in pool', () => {
    const pool = {
      baseReserve: 1_000_000_000_000n,
      quoteReserve: 50_000_000_000n,
    };
    const kBefore = pool.baseReserve * pool.quoteReserve;

    for (const baseIn of [1_000_000n, 50_000_000_000n, 500_000_000_000n]) {
      const q = quoteSell(pool, defaultFees, baseIn, 100);
      const kAfter = q.newBaseReserve * q.newQuoteReserve;
      expect(kAfter >= kBefore).toBe(true);
      expect(q.userQuoteOut).toBe(q.quoteOutGross - q.totalFees);
      expect(q.poolQuoteOut).toBe(q.userQuoteOut + q.protocolFee + q.creatorFee);
      expect(q.minQuoteOut <= q.userQuoteOut).toBe(true);
    }
  });

  it('quotes deposit, depositFromSide, and withdraw accurately', () => {
    const pool = {
      baseReserve: 1_000_000_000n,
      quoteReserve: 500_000_000n,
      lpSupply: 707_106_781n,
    };

    const dep = quoteDeposit(pool, 10_000_000n, 50);
    expect(dep.baseIn).toBe(ceilDiv(10_000_000n * pool.baseReserve, pool.lpSupply));
    expect(dep.quoteIn).toBe(ceilDiv(10_000_000n * pool.quoteReserve, pool.lpSupply));
    expect(dep.maxBaseIn >= dep.baseIn).toBe(true);
    expect(dep.maxQuoteIn >= dep.quoteIn).toBe(true);

    const fromQuote = quoteDepositFromSide(pool, 'quote', 100_000_000n, 0);
    expect(fromQuote.quoteIn <= 100_000_000n).toBe(true);

    const fromBase = quoteDepositFromSide(pool, 'base', 200_000_000n, 0);
    expect(fromBase.baseIn <= 200_000_000n).toBe(true);

    const wd = quoteWithdraw(pool, 10_000_000n, 100);
    expect(wd.baseOut).toBe((10_000_000n * pool.baseReserve) / pool.lpSupply);
    expect(wd.quoteOut).toBe((10_000_000n * pool.quoteReserve) / pool.lpSupply);
    expect(wd.minBaseOut <= wd.baseOut).toBe(true);

    expect(() => quoteWithdraw(pool, pool.lpSupply, 0)).toThrow();
  });
});

describe('Band, Staking, and DCA math', () => {
  it('computes Band price levels and exact cross-multiplication checks', () => {
    const params = { lowerBps: 2000, upperBps: 2000, hysteresisBps: 300 };
    const levels = bandPrices(1.0, params);
    expect(levels.lower).toBeCloseTo(0.8);
    expect(levels.upper).toBeCloseTo(1.2);
    expect(levels.exitBelow).toBeCloseTo(0.77);
    expect(levels.exitAbove).toBeCloseTo(1.23);
    expect(levels.reenterLow).toBeCloseTo(0.83);
    expect(levels.reenterHigh).toBeCloseTo(1.17);

    const centre = { base: 100_000n, quote: 100_000n };
    expect(isOutOfBand({ base: 100_000n, quote: 76_999n }, centre, params)).toBe('below');
    expect(isOutOfBand({ base: 100_000n, quote: 77_000n }, centre, params)).toBeNull();
    expect(isOutOfBand({ base: 100_000n, quote: 123_000n }, centre, params)).toBeNull();
    expect(isOutOfBand({ base: 100_000n, quote: 123_001n }, centre, params)).toBe('above');

    expect(isInReentryZone({ base: 100_000n, quote: 83_000n }, centre, params)).toBe(true);
    expect(isInReentryZone({ base: 100_000n, quote: 82_999n }, centre, params)).toBe(false);
    expect(isInReentryZone({ base: 100_000n, quote: 117_000n }, centre, params)).toBe(true);
    expect(isInReentryZone({ base: 100_000n, quote: 117_001n }, centre, params)).toBe(false);
  });

  it('validates Band drafts and computes fee budget', () => {
    const config = {
      paused: false,
      minPositionLamports: 100_000_000n,
      maxPositionLamports: 10_000_000_000n,
      maxOwnerLamports: 20_000_000_000n,
      maxTotalLamports: 100_000_000_000n,
      totalOpenLamports: 1_000_000_000n,
      minRealQuote: 1_000_000_000n,
      minGapSecs: 1800,
      maxLifetimeSecs: 30 * 86400,
      feeEntryLamports: 5_000_000n,
      feeExitLamports: 5_000_000n,
      closeRewardLamports: 2_000_000n,
      protocolFeeBps: 10,
    };

    const budget = computeBandFeeBudget(config, 5);
    expect(budget).toBe(6n * 10_000_000n + 2_000_000n);

    const valid = validateBandDraft(
      {
        depositLamports: 500_000_000n,
        cycles: 5,
        lowerBps: 2000,
        upperBps: 2000,
        hysteresisBps: 300,
        trailing: false,
        withdrawBps: 10_000,
        waitMode: 0,
        minGapSecs: 3600,
        maxReentriesPerDay: 4,
        maxCostBps: 150,
        lifetimeSecs: 7 * 86400,
      },
      {
        config,
        poolQuoteReserve: 5_000_000_000n,
        poolFeeBps: 30,
        ownerOpenLamports: 0n,
      },
    );
    expect(valid.ok).toBe(true);
    expect(valid.feeBudget).toBe(budget);

    const invalid = validateBandDraft(
      {
        depositLamports: 10_000n,
        cycles: 0,
        lowerBps: 100,
        upperBps: 2000,
        hysteresisBps: 500,
        trailing: false,
        withdrawBps: 1000,
        waitMode: 2,
        minGapSecs: 10,
        maxReentriesPerDay: 10,
        maxCostBps: 40,
        lifetimeSecs: 100,
      },
      {
        config,
        poolQuoteReserve: 100n,
        poolFeeBps: 30,
        ownerOpenLamports: 0n,
      },
    );
    expect(invalid.ok).toBe(false);
    expect(invalid.problems.length).toBeGreaterThan(5);
  });

  it('computes pending staking rewards with 10^12 precision and clamps at periodFinishTs', () => {
    const rewardAmount = 1_000_000n; // 1 USDC (6 decimals) over 30 days
    const duration = 30n * 86_400n;
    const rewardRateScaled = (rewardAmount * STAKING_PRECISION) / duration;

    const pool = {
      totalStaked: 2_000_000n,
      rewardRateScaled,
      lastUpdateTs: 1000,
      periodFinishTs: 1000 + Number(duration),
      rewardPerTokenStored: 0n,
    };

    const user = {
      amount: 1_000_000n, // 50% of pool
      rewardPerTokenPaid: 0n,
      rewardsOwed: 50n,
    };

    const midTs = 1000 + Number(duration / 2n);
    const midRewards = computePendingStakingRewards(pool, user, midTs);
    // Should be ~250_000 + 50 (minus integer division truncation <= 1)
    expect(midRewards).toBeGreaterThanOrEqual(250_040n);
    expect(midRewards).toBeLessThanOrEqual(250_050n);

    // Past periodFinishTs should cap at periodFinishTs
    const endRewards = computePendingStakingRewards(pool, user, pool.periodFinishTs);
    const postRewards = computePendingStakingRewards(pool, user, pool.periodFinishTs + 999_999);
    expect(postRewards).toBe(endRewards);
    expect(endRewards).toBeGreaterThanOrEqual(499_900n);
  });

  it('computes DCA slice amounts and validates DCA drafts', () => {
    expect(computeDcaSliceAmount(1_000n, 4, 0)).toBe(250n);
    expect(computeDcaSliceAmount(750n, 4, 1)).toBe(250n);
    expect(computeDcaSliceAmount(253n, 4, 3)).toBe(253n);
    expect(computeDcaSliceAmount(253n, 4, 4)).toBe(0n);

    const cfg = {
      paused: false,
      minIntervalSecs: 60,
      maxDurationSecs: 30 * 86_400,
      keeperFeeLamports: 1_000_000n,
      minFillLamports: 50_000_000n,
      maxFillLamports: 5_000_000_000n,
      maxPlanLamports: 10_000_000_000n,
      maxOwnerLamports: 20_000_000_000n,
      maxTotalLamports: 100_000_000_000n,
      totalOpenLamports: 0n,
    };

    const res = validateDcaDraft(
      {
        side: 0,
        totalIn: 1_000_000_000n,
        fillsTotal: 4,
        intervalSecs: 300,
        maxCostBps: 150,
      },
      {
        config: cfg,
        pool: { baseReserve: 10_000_000_000n, quoteReserve: 5_000_000_000n },
        ownerOpenLamports: 0n,
      },
    );
    expect(res.ok).toBe(true);
    expect(res.notionalLamports).toBe(1_000_000_000n);
    expect(res.perFillLamports).toBe(250_000_000n);
    expect(res.keeperFeeBudget).toBe(4_000_000n);
  });

  it('allocates weights with exact remainder handling', () => {
    const out = allocateWeights(100n, [1, 2, 3]);
    expect(out).toEqual([16n, 33n, 51n]);
    expect(out.reduce((a, b) => a + b, 0n)).toBe(100n);

    // Trailing zero weight should not receive remainder
    expect(allocateWeights(10n, [1, 2, 0])).toEqual([3n, 7n, 0n]);
    expect(() => allocateWeights(100n, [1, -1])).toThrow();
  });

  it('normalizes limit fractions and builds ladder presets for 6/9-decimal reserves near 1e18', () => {
    const U64_MAX = (1n << 64n) - 1n;
    // 1e18 * 11_000 would overflow u64 without GCD/rescaling
    const base18 = 1_000_000_000_000_000_000n; // 1e18 (9-dec huge reserve)
    const quote6 = 500_000_000_000_000_000n; // 5e17 (6-dec scaled reserve)
    const norm = normalizeLimitFraction(quote6 * 9_000n, base18 * 10_000n);
    expect(norm.limitNum).toBeLessThanOrEqual(U64_MAX);
    expect(norm.limitDen).toBeLessThanOrEqual(U64_MAX);
    expect(norm.limitNum).toBe(9n);
    expect(norm.limitDen).toBe(20n);

    // Rescaling non-reducible huge primes near 1e18 * 10_000
    const pNum = 1_000_000_000_000_000_003n * 9_000n;
    const pDen = 1_000_000_000_000_000_009n * 10_000n;
    const rescaled = normalizeLimitFraction(pNum, pDen);
    expect(rescaled.limitNum).toBeLessThanOrEqual(U64_MAX);
    expect(rescaled.limitDen).toBeLessThanOrEqual(U64_MAX);
    expect(rescaled.limitNum > 0n && rescaled.limitDen > 0n).toBe(true);
    const lhs = rescaled.limitNum * pDen;
    const rhs = pNum * rescaled.limitDen;
    const diff = lhs >= rhs ? lhs - rhs : rhs - lhs;
    expect(diff * 10_000n <= rhs).toBe(true);

    // Throws when ratio rounds denominator to 0 or exceeds 1 bps tolerance
    expect(() => normalizeLimitFraction(1n << 120n, 1n)).toThrow();
    expect(() => normalizeLimitFraction((1n << 80n) + 1n, 10_000n)).toThrow();

    const dipRungs = buildLadderPreset('dip', 600_000_000n, quote6, base18);
    expect(dipRungs).toHaveLength(3);
    expect(dipRungs.every((r) => r.side === 'buy')).toBe(true);
    expect(dipRungs.reduce((a, r) => a + r.amount, 0n)).toBe(600_000_000n);
    expect(dipRungs.every((r) => r.limitNum <= U64_MAX && r.limitDen <= U64_MAX)).toBe(true);
    for (const r of dipRungs) {
      const mult = BigInt((100 + r.pctOffset) * 100);
      const origNum = quote6 * mult;
      const origDen = base18 * 10_000n;
      const rLhs = r.limitNum * origDen;
      const rRhs = origNum * r.limitDen;
      const rDiff = rLhs >= rRhs ? rLhs - rRhs : rRhs - rLhs;
      expect(rDiff * 10_000n <= rRhs).toBe(true);
    }

    const sellRungs = buildLadderPreset('band-sell', 1_000_000n, quote6, base18);
    expect(sellRungs).toHaveLength(3);
    expect(sellRungs.every((r) => r.side === 'sell')).toBe(true);
    expect(sellRungs.reduce((a, r) => a + r.amount, 0n)).toBe(1_000_000n);
    expect(sellRungs.every((r) => r.limitNum <= U64_MAX && r.limitDen <= U64_MAX)).toBe(true);
  });

  it('quotes single-sided zap matching sequential swap + deposit', () => {
    const pool = {
      baseReserve: 100_000_000_000n,
      quoteReserve: 10_000_000_000n,
      lpSupply: 31_622_776_601n,
      ...defaultFees,
    };

    // Quote-side single zap
    const qZap = quoteZapSingleSide('quote', 1_000_000_000n, pool);
    const buyQ = quoteBuyExactQuoteIn(
      { baseReserve: pool.baseReserve, quoteReserve: pool.quoteReserve },
      defaultFees,
      qZap.swapIn,
      0,
    );
    expect(qZap.swapOut).toBe(buyQ.baseAmountOut);
    const postBuyPool = {
      baseReserve: buyQ.newBaseReserve,
      quoteReserve: buyQ.newQuoteReserve,
      lpSupply: pool.lpSupply,
    };
    const depFromBuy = quoteDeposit(postBuyPool, qZap.expectedLpOut, 0);
    expect(depFromBuy.baseIn).toBeLessThanOrEqual(qZap.depositBase + 1n);
    expect(depFromBuy.quoteIn).toBeLessThanOrEqual(qZap.depositQuote + 1n);

    // Base-side single zap
    const bZap = quoteZapSingleSide('base', 5_000_000_000n, pool);
    const sellQ = quoteSell(
      { baseReserve: pool.baseReserve, quoteReserve: pool.quoteReserve },
      defaultFees,
      bZap.swapIn,
      0,
    );
    expect(bZap.swapOut).toBe(sellQ.userQuoteOut);
    expect(bZap.expectedLpOut).toBeGreaterThan(0n);
    const postSellPool = {
      baseReserve: sellQ.newBaseReserve,
      quoteReserve: sellQ.newQuoteReserve,
      lpSupply: pool.lpSupply,
    };
    const depFromSell = quoteDeposit(postSellPool, bZap.expectedLpOut, 0);
    expect(depFromSell.baseIn).toBeLessThanOrEqual(bZap.depositBase + 1n);
    expect(depFromSell.quoteIn).toBeLessThanOrEqual(bZap.depositQuote + 1n);
  });
});
