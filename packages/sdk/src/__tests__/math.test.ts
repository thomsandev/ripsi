import { describe, expect, it } from 'vitest';
import {
  MINIMUM_LIQUIDITY,
  STAKING_PRECISION,
  bandPrices,
  ceilDiv,
  computeBandFeeBudget,
  computeDcaSliceAmount,
  computePendingStakingRewards,
  integerSqrt,
  isInReentryZone,
  isOutOfBand,
  quoteBuy,
  quoteBuyExactQuoteIn,
  quoteCreatePool,
  quoteDeposit,
  quoteDepositFromSide,
  quoteSell,
  quoteWithdraw,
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
});
