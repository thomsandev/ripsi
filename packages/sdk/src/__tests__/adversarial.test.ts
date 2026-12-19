import { describe, expect, it } from 'vitest';
import { Keypair } from '@solana/web3.js';
import {
  BPS_DENOMINATOR,
  MINIMUM_LIQUIDITY,
  NATIVE_MINT,
  PROGRAM_IDS,
  STAKING_PRECISION,
  bandPrices,
  buildBuyTx,
  buildCloseBandPositionTx,
  buildCloseDcaPlanTx,
  buildCreateBandPositionTx,
  buildCreateDcaPlanTx,
  buildEnterBandTx,
  buildExitBandTx,
  buildSellTx,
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

// Deterministic PRNG (Mulberry32) for reproducible adversarial fuzzing
function makePrng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('Adversarial AMM cryptoeconomic math', () => {
  it('enforces MINIMUM_LIQUIDITY = 100 exact boundary on quoteCreatePool', () => {
    // sqrt(100 * 100) = 100 -> must throw (must strictly exceed MINIMUM_LIQUIDITY)
    expect(() => quoteCreatePool(100n, 100n)).toThrow();
    expect(() => quoteCreatePool(10_000n, 1n)).toThrow();
    expect(() => quoteCreatePool(0n, 1_000_000n)).toThrow();
    expect(() => quoteCreatePool(1_000_000n, 0n)).toThrow();

    // sqrt(101 * 101) = 101 -> succeeds with creatorLp = 1n
    const minOk = quoteCreatePool(101n, 101n);
    expect(minOk.initialLp).toBe(101n);
    expect(minOk.lockedLp).toBe(100n);
    expect(minOk.creatorLp).toBe(1n);

    // Asymmetric extreme minimum: 1n * 10201n -> sqrt = 101
    const asymOk = quoteCreatePool(1n, 10_201n);
    expect(asymOk.initialLp).toBe(101n);
    expect(asymOk.creatorLp).toBe(1n);
  });

  it('handles extreme reserve ratios without precision collapse or invariant violation', () => {
    const extremePools = [
      { baseReserve: 10n ** 15n, quoteReserve: 10n }, // ultra-cheap base
      { baseReserve: 10n, quoteReserve: 10n ** 15n }, // ultra-expensive base
      { baseReserve: 2n, quoteReserve: 10n ** 12n }, // minimal base=2
      { baseReserve: 10n ** 12n, quoteReserve: 2n }, // minimal quote=2
    ];

    for (const pool of extremePools) {
      const kBefore = pool.baseReserve * pool.quoteReserve;
      // Buy 1 base unit
      const buy1 = quoteBuy(pool, defaultFees, 1n, 0);
      expect(buy1.newBaseReserve * buy1.newQuoteReserve >= kBefore).toBe(true);
      expect(buy1.quoteInNet >= 1n).toBe(true);
      // Fee ceiling: any non-zero fee bps on quoteInNet >= 1 must produce >= 1n fee
      expect(buy1.lpFee >= 1n).toBe(true);
      expect(buy1.protocolFee >= 1n).toBe(true);
      expect(buy1.creatorFee >= 1n).toBe(true);

      // Zero fee config produces 0 fees
      const zeroFeeBuy = quoteBuy(pool, { lpFeeBps: 0, protocolFeeBps: 0, creatorFeeBps: 0 }, 1n, 0);
      expect(zeroFeeBuy.lpFee).toBe(0n);
      expect(zeroFeeBuy.protocolFee).toBe(0n);
      expect(zeroFeeBuy.creatorFee).toBe(0n);
      expect(zeroFeeBuy.newBaseReserve * zeroFeeBuy.newQuoteReserve >= kBefore).toBe(true);
    }
  });

  it('rejects dust 1-lamport sells where fees consume quoteOutGross and accepts smallest profitable sell', () => {
    const pool = {
      baseReserve: 1_000_000_000n,
      quoteReserve: 1_000_000_000n,
    };
    // 1 base unit -> quoteOutGross = 0 -> fees 0 -> throws
    expect(() => quoteSell(pool, defaultFees, 1n, 0)).toThrow();
    // 3 base units -> quoteOutGross = 2 -> ceil fees = 1 + 1 + 1 = 3 >= 2 -> throws
    expect(() => quoteSell(pool, defaultFees, 3n, 0)).toThrow();
    // 4 base units -> quoteOutGross = 3 -> ceil fees = 1 + 1 + 1 = 3 -> userQuoteOut = 0 -> throws
    expect(() => quoteSell(pool, defaultFees, 4n, 0)).toThrow();
    // 5 base units -> quoteOutGross = 4 -> ceil fees = 1 + 1 + 1 = 3 -> userQuoteOut = 1n -> succeeds
    const minSell = quoteSell(pool, defaultFees, 5n, 0);
    expect(minSell.quoteOutGross).toBe(4n);
    expect(minSell.totalFees).toBe(3n);
    expect(minSell.userQuoteOut).toBe(1n);
    expect(minSell.newBaseReserve * minSell.newQuoteReserve >= pool.baseReserve * pool.quoteReserve).toBe(true);
  });

  it('maintains k_after >= k_before across 200 randomized boundary buys and sells', () => {
    const rand = makePrng(0xdeadbeef);
    let pool = {
      baseReserve: 500_000_000_000n,
      quoteReserve: 50_000_000_000n,
    };
    const initialK = pool.baseReserve * pool.quoteReserve;
    let prevK = initialK;

    for (let i = 0; i < 200; i++) {
      const kBefore = pool.baseReserve * pool.quoteReserve;
      expect(kBefore >= prevK).toBe(true);

      const doBuy = i % 2 === 0 ? rand() < 0.7 : rand() < 0.3;
      if (doBuy && pool.baseReserve > 100n) {
        // Mix small dust buys and large up-to-20% buys
        const frac = i % 10 === 0 ? 0.2 : rand() * 0.05;
        let baseOut = BigInt(Math.floor(Number(pool.baseReserve) * frac));
        if (baseOut < 1n) baseOut = 1n;
        if (baseOut >= pool.baseReserve) baseOut = pool.baseReserve - 1n;

        const q = quoteBuy(pool, defaultFees, baseOut, 100);
        const kAfter = q.newBaseReserve * q.newQuoteReserve;
        expect(kAfter >= kBefore).toBe(true);
        expect(q.totalQuoteIn).toBe(q.quoteInNet + q.lpFee + q.protocolFee + q.creatorFee);
        expect(q.poolQuoteIn).toBe(q.quoteInNet + q.lpFee);
        pool = { baseReserve: q.newBaseReserve, quoteReserve: q.newQuoteReserve };
        prevK = kAfter;
      } else {
        const frac = i % 11 === 0 ? 0.25 : rand() * 0.05;
        let baseIn = BigInt(Math.max(10, Math.floor(Number(pool.baseReserve) * frac)));
        try {
          const q = quoteSell(pool, defaultFees, baseIn, 100);
          const kAfter = q.newBaseReserve * q.newQuoteReserve;
          expect(kAfter >= kBefore).toBe(true);
          expect(q.userQuoteOut).toBe(q.quoteOutGross - q.totalFees);
          expect(q.poolQuoteOut).toBe(q.quoteOutGross - q.lpFee);
          pool = { baseReserve: q.newBaseReserve, quoteReserve: q.newQuoteReserve };
          prevK = kAfter;
        } catch (err) {
          // Only acceptable failure is dust sell below fee floor
          expect(String(err)).toMatch(/too small after fees/i);
        }
      }
    }

    expect(pool.baseReserve * pool.quoteReserve >= initialK).toBe(true);
  });

  it('verifies quoteBuyExactQuoteIn consistency with quoteBuy across budgets and ratios', () => {
    const pools = [
      { baseReserve: 1_000_000_000_000n, quoteReserve: 50_000_000_000n },
      { baseReserve: 100_000n, quoteReserve: 10_000_000_000n },
      { baseReserve: 10_000_000_000n, quoteReserve: 100_000n },
    ];

    for (const pool of pools) {
      const minCost = quoteBuy(pool, defaultFees, 1n, 0).totalQuoteIn;
      if (minCost > 1n) {
        expect(() => quoteBuyExactQuoteIn(pool, defaultFees, minCost - 1n, 0)).toThrow();
      }
      const exactMin = quoteBuyExactQuoteIn(pool, defaultFees, minCost, 0);
      expect(exactMin.baseAmountOut).toBeGreaterThanOrEqual(1n);
      expect(exactMin.totalQuoteIn).toBeLessThanOrEqual(minCost);

      for (const mult of [2n, 100n, 10_000n]) {
        const budget = minCost * mult + 7n;
        const exact = quoteBuyExactQuoteIn(pool, defaultFees, budget, 50);
        const direct = quoteBuy(pool, defaultFees, exact.baseAmountOut, 50);
        expect(exact).toEqual(direct);
        expect(exact.totalQuoteIn).toBeLessThanOrEqual(budget);
        if (exact.baseAmountOut + 1n < pool.baseReserve) {
          const next = quoteBuy(pool, defaultFees, exact.baseAmountOut + 1n, 50);
          expect(next.totalQuoteIn).toBeGreaterThan(budget);
        }
      }
    }
  });

  it('enforces quoteWithdraw zero-output guard and asymmetric non-zero output allowance', () => {
    // Both outputs floor to 0 -> must throw
    expect(() =>
      quoteWithdraw(
        { baseReserve: 1_000n, quoteReserve: 1_000n, lpSupply: 10_000n },
        1n,
        0,
      ),
    ).toThrow(/zero output/i);

    // baseOut = 100n > 0, quoteOut = 0n -> allowed (matches Rust: base_out > 0 || quote_out > 0)
    const asym = quoteWithdraw(
      { baseReserve: 1_000_000n, quoteReserve: 10n, lpSupply: 10_000n },
      1n,
      0,
    );
    expect(asym.baseOut).toBe(100n);
    expect(asym.quoteOut).toBe(0n);

    // Cannot withdraw >= lpSupply
    expect(() =>
      quoteWithdraw(
        { baseReserve: 1_000_000n, quoteReserve: 1_000_000n, lpSupply: 1_000_000n },
        1_000_000n,
        0,
      ),
    ).toThrow();
  });

  it('validates depositFromSide never exceeds target side input and rejects invalid slippage', () => {
    const pool = {
      baseReserve: 123_456_789n,
      quoteReserve: 987_654_321n,
      lpSupply: 349_142_551n,
    };
    const depQ = quoteDepositFromSide(pool, 'quote', 50_000_000n, 25);
    expect(depQ.quoteIn).toBeLessThanOrEqual(50_000_000n);
    const depB = quoteDepositFromSide(pool, 'base', 50_000_000n, 25);
    expect(depB.baseIn).toBeLessThanOrEqual(50_000_000n);

    expect(() => quoteDepositFromSide(pool, 'quote', 1n, 0)).toThrow(/too small/i);
    expect(() => quoteBuy(pool, defaultFees, 1000n, -1)).toThrow();
    expect(() => quoteBuy(pool, defaultFees, 1000n, 10_000)).toThrow();
    expect(() => quoteSell(pool, defaultFees, 1000n, 1.5)).toThrow();
    expect(() => quoteDeposit(pool, 100n, 10_000)).toThrow();
  });
});

describe('Adversarial Staking math', () => {
  it('preserves precision under tiny rewards (amount < duration_secs) and identifies sub-unit truncation floor', () => {
    const duration = 30n * 86_400n; // 2,592,000s
    // 10_000 units (< duration_secs) over 30 days
    const tinyAmount = 10_000n;
    const rateScaled = (tinyAmount * STAKING_PRECISION) / duration;
    expect(rateScaled).toBeGreaterThan(0n);

    const pool = {
      totalStaked: 1_000n,
      rewardRateScaled: rateScaled,
      lastUpdateTs: 1_000_000,
      periodFinishTs: 1_000_000 + Number(duration),
      rewardPerTokenStored: 0n,
    };
    const user = { amount: 1_000n, rewardPerTokenPaid: 0n, rewardsOwed: 0n };
    const earned = computePendingStakingRewards(pool, user, pool.periodFinishTs);
    // Should capture nearly all 10_000 units despite amount << duration_secs
    expect(earned).toBeGreaterThanOrEqual(9_990n);
    expect(earned).toBeLessThanOrEqual(tinyAmount);

    // Extreme boundary: 1 unit over 30 days -> rateScaled = floor(10^12 / 2,592,000) = 385,802
    // 2,592,000 * 385,802 = 999,998,784,000 < 10^12, so max total claimable is 0 (safe under-emission, never over-emits)
    const oneUnitRate = (1n * STAKING_PRECISION) / duration;
    const oneUnitEarned = computePendingStakingRewards(
      { ...pool, rewardRateScaled: oneUnitRate },
      user,
      pool.periodFinishTs,
    );
    expect(oneUnitEarned).toBe(0n);
  });

  it('handles zero-stake period advancement without division by zero and preserves rewardsOwed', () => {
    const pool = {
      totalStaked: 0n,
      rewardRateScaled: 100n * STAKING_PRECISION,
      lastUpdateTs: 1_000,
      periodFinishTs: 2_000,
      rewardPerTokenStored: 5n * STAKING_PRECISION,
    };
    const user = {
      amount: 0n,
      rewardPerTokenPaid: 5n * STAKING_PRECISION,
      rewardsOwed: 42_000n,
    };
    expect(computePendingStakingRewards(pool, user, 1_500)).toBe(42_000n);
    expect(computePendingStakingRewards(pool, user, 9_999)).toBe(42_000n);
    // Even if nowTs < lastUpdateTs (stale clock), should not underflow
    expect(computePendingStakingRewards(pool, user, 500)).toBe(42_000n);
  });

  it('maintains proportional splits and reward conservation across multiple stakers', () => {
    const funded = 1_000_000_000n;
    const duration = 1_000n;
    const rateScaled = (funded * STAKING_PRECISION) / duration;
    const t0 = 1_700_000_000;

    // Weights 1 : 3 : 6 -> shares 10%, 30%, 60%
    const totalStaked = 10_000_000n;
    const pool = {
      totalStaked,
      rewardRateScaled: rateScaled,
      lastUpdateTs: t0,
      periodFinishTs: t0 + Number(duration),
      rewardPerTokenStored: 0n,
    };

    const u1 = computePendingStakingRewards(
      pool,
      { amount: 1_000_000n, rewardPerTokenPaid: 0n, rewardsOwed: 0n },
      t0 + 1_000,
    );
    const u2 = computePendingStakingRewards(
      pool,
      { amount: 3_000_000n, rewardPerTokenPaid: 0n, rewardsOwed: 0n },
      t0 + 1_000,
    );
    const u3 = computePendingStakingRewards(
      pool,
      { amount: 6_000_000n, rewardPerTokenPaid: 0n, rewardsOwed: 0n },
      t0 + 1_000,
    );

    expect(u1).toBe(100_000_000n);
    expect(u2).toBe(300_000_000n);
    expect(u3).toBe(600_000_000n);
    expect(u1 + u2 + u3).toBeLessThanOrEqual(funded);

    // Non-divisible totalStaked = 3n -> conservation holds (sum <= funded)
    const pool3 = { ...pool, totalStaked: 3n };
    const a = computePendingStakingRewards(pool3, { amount: 1n, rewardPerTokenPaid: 0n, rewardsOwed: 0n }, t0 + 1_000);
    const b = computePendingStakingRewards(pool3, { amount: 1n, rewardPerTokenPaid: 0n, rewardsOwed: 0n }, t0 + 1_000);
    const c = computePendingStakingRewards(pool3, { amount: 1n, rewardPerTokenPaid: 0n, rewardsOwed: 0n }, t0 + 1_000);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(a + b + c).toBeLessThanOrEqual(funded);
    expect(a + b + c).toBeGreaterThanOrEqual(funded - 3n);
  });
});

describe('Adversarial Band math & validation', () => {
  it('enforces exact cross-multiplication inequalities on exit and reentry boundaries', () => {
    // Non-1:1 centre reserves: C_b = 333_333, C_q = 777_777
    const centre = { base: 333_333n, quote: 777_777n };
    const params = { lowerBps: 1500, upperBps: 2500, hysteresisBps: 300 };
    // exitBelow factor = 10000 - 1500 - 300 = 8200
    // exitAbove factor = 10000 + 2500 + 300 = 12800
    // reentryLow factor = 10000 - 1500 + 300 = 8800
    // reentryHigh factor = 10000 + 2500 - 300 = 12200

    // Construct exact equality spot at s_b = centre.base * 10_000
    const sB = centre.base * 10_000n;
    const exactExitLowQ = centre.quote * 8_200n;
    expect(isOutOfBand({ base: sB, quote: exactExitLowQ }, centre, params)).toBeNull();
    expect(isOutOfBand({ base: sB, quote: exactExitLowQ - 1n }, centre, params)).toBe('below');

    const exactExitHighQ = centre.quote * 12_800n;
    expect(isOutOfBand({ base: sB, quote: exactExitHighQ }, centre, params)).toBeNull();
    expect(isOutOfBand({ base: sB, quote: exactExitHighQ + 1n }, centre, params)).toBe('above');

    const exactReentryLowQ = centre.quote * 8_800n;
    expect(isInReentryZone({ base: sB, quote: exactReentryLowQ }, centre, params)).toBe(true);
    expect(isInReentryZone({ base: sB, quote: exactReentryLowQ - 1n }, centre, params)).toBe(false);

    const exactReentryHighQ = centre.quote * 12_200n;
    expect(isInReentryZone({ base: sB, quote: exactReentryHighQ }, centre, params)).toBe(true);
    expect(isInReentryZone({ base: sB, quote: exactReentryHighQ + 1n }, centre, params)).toBe(false);

    const levels = bandPrices(2.0, params);
    expect(levels.exitBelow).toBeCloseTo(2.0 * 0.82);
    expect(levels.exitAbove).toBeCloseTo(2.0 * 1.28);
    expect(levels.reenterLow).toBeCloseTo(2.0 * 0.88);
    expect(levels.reenterHigh).toBeCloseTo(2.0 * 1.22);
  });

  it('computes Band fee budget and rejects out-of-range cycles', () => {
    const feeCfg = {
      feeEntryLamports: 2_000_000n,
      feeExitLamports: 3_000_000n,
      closeRewardLamports: 1_000_000n,
    };
    expect(computeBandFeeBudget(feeCfg, 1)).toBe(2n * 5_000_000n + 1_000_000n);
    expect(computeBandFeeBudget(feeCfg, 100)).toBe(101n * 5_000_000n + 1_000_000n);
    expect(() => computeBandFeeBudget(feeCfg, 0)).toThrow();
    expect(() => computeBandFeeBudget(feeCfg, 101)).toThrow();
    expect(() => computeBandFeeBudget(feeCfg, -1)).toThrow();
    expect(() => computeBandFeeBudget(feeCfg, 2.5)).toThrow();
  });

  it('catches all invalid parameter combinations in validateBandDraft', () => {
    const baseCfg = {
      paused: false,
      minPositionLamports: 100_000_000n,
      maxPositionLamports: 5_000_000_000n,
      maxOwnerLamports: 8_000_000_000n,
      maxTotalLamports: 12_000_000_000n,
      totalOpenLamports: 10_000_000_000n,
      minRealQuote: 1_000_000_000n,
      minGapSecs: 1800,
      maxLifetimeSecs: 30 * 86_400,
      feeEntryLamports: 1_000_000n,
      feeExitLamports: 1_000_000n,
      closeRewardLamports: 500_000n,
      protocolFeeBps: 10,
    };
    const validDraft = {
      depositLamports: 1_000_000_000n,
      cycles: 1,
      lowerBps: 500,
      upperBps: 5000,
      hysteresisBps: 250, // exact boundary: 2 * 250 === min(500, 5000)
      trailing: true,
      withdrawBps: 5000,
      waitMode: 1,
      minGapSecs: 1800,
      maxReentriesPerDay: 6,
      maxCostBps: 70, // exact min: poolFeeBps(30) + protocolFeeBps(10) + 30 = 70
      lifetimeSecs: 86_400,
    };
    const validCtx = {
      config: baseCfg,
      poolQuoteReserve: 1_000_000_000n,
      poolFeeBps: 30,
      ownerOpenLamports: 7_000_000_000n,
    };

    expect(validateBandDraft(validDraft, validCtx).ok).toBe(true);

    // 2 * hysteresis > min(lower, upper)
    const badHyst = validateBandDraft({ ...validDraft, hysteresisBps: 251 }, validCtx);
    expect(badHyst.ok).toBe(false);
    expect(badHyst.problems.map((p) => p.code)).toContain('InvalidHysteresis');

    // maxCostBps 1 bps below minCostBps (70)
    const badCost = validateBandDraft({ ...validDraft, maxCostBps: 69 }, validCtx);
    expect(badCost.ok).toBe(false);
    expect(badCost.problems.map((p) => p.code)).toContain('InvalidMaxCost');

    // Owner cap exceeded by 1 lamport
    const ownerCap = validateBandDraft(
      { ...validDraft, depositLamports: 1_000_000_001n },
      validCtx,
    );
    expect(ownerCap.ok).toBe(false);
    expect(ownerCap.problems.map((p) => p.code)).toContain('OwnerCapExceeded');

    // Global cap exceeded by 1 lamport
    const globalCap = validateBandDraft(
      { ...validDraft, depositLamports: 2_000_000_001n },
      { ...validCtx, ownerOpenLamports: 0n },
    );
    expect(globalCap.ok).toBe(false);
    expect(globalCap.problems.map((p) => p.code)).toContain('GlobalCapExceeded');

    // Test-mode minGapSecs < 1800 allows cfg.minGapSecs floor
    const testCfg = { ...baseCfg, minGapSecs: 1 };
    expect(validateBandDraft({ ...validDraft, minGapSecs: 1 }, { ...validCtx, config: testCfg }).ok).toBe(true);
    expect(validateBandDraft({ ...validDraft, minGapSecs: 0 }, { ...validCtx, config: testCfg }).ok).toBe(false);

    // Paused config
    expect(
      validateBandDraft(validDraft, { ...validCtx, config: { ...baseCfg, paused: true } }).problems.map((p) => p.code),
    ).toContain('Paused');
  });
});

describe('Adversarial DCA math & validation', () => {
  it('conserves total input across indivisible remainder slices', () => {
    for (const [totalIn, fillsTotal] of [
      [1_000_000_007n, 3],
      [999_999_999n, 7],
      [100n, 13],
      [17n, 2],
    ] as const) {
      let remaining = totalIn;
      let sum = 0n;
      for (let done = 0; done < fillsTotal; done++) {
        const slice = computeDcaSliceAmount(remaining, fillsTotal, done);
        expect(slice).toBeGreaterThan(0n);
        expect(slice).toBeLessThanOrEqual(remaining);
        sum += slice;
        remaining -= slice;
      }
      expect(remaining).toBe(0n);
      expect(sum).toBe(totalIn);
      expect(computeDcaSliceAmount(0n, fillsTotal, fillsTotal)).toBe(0n);
    }
  });

  it('validates DCA drafts across boundary conditions for buy and sell', () => {
    const cfg = {
      paused: false,
      minIntervalSecs: 60,
      maxDurationSecs: 600,
      keeperFeeLamports: 500_000n,
      minFillLamports: 10_000_000n,
      maxFillLamports: 500_000_000n,
      maxPlanLamports: 1_000_000_000n,
      maxOwnerLamports: 1_500_000_000n,
      maxTotalLamports: 2_000_000_000n,
      totalOpenLamports: 1_000_000_000n,
    };
    const pool = { baseReserve: 100_000_000n, quoteReserve: 200_000_000n }; // spot = 2 quote/base

    // Sell (side = 1): 50_000_000 base => notional = 100_000_000 quote, 10 fills => 10_000_000/fill (exact min), 10 * 60 = 600s (exact max)
    const sellExact = validateDcaDraft(
      { side: 1, totalIn: 50_000_000n, fillsTotal: 10, intervalSecs: 60, maxCostBps: 50 },
      { config: cfg, pool, ownerOpenLamports: 1_400_000_000n },
    );
    expect(sellExact.ok).toBe(true);
    expect(sellExact.notionalLamports).toBe(100_000_000n);
    expect(sellExact.perFillLamports).toBe(10_000_000n);
    expect(sellExact.keeperFeeBudget).toBe(5_000_000n);

    // Duration exceeds maxDurationSecs by 1s
    const badDur = validateDcaDraft(
      { side: 1, totalIn: 50_000_000n, fillsTotal: 10, intervalSecs: 61, maxCostBps: 50 },
      { config: cfg, pool, ownerOpenLamports: 0n },
    );
    expect(badDur.ok).toBe(false);
    expect(badDur.problems.map((p) => p.code)).toContain('DurationTooLong');

    // Invalid maxCostBps boundaries
    expect(
      validateDcaDraft(
        { side: 0, totalIn: 100_000_000n, fillsTotal: 2, intervalSecs: 60, maxCostBps: 49 },
        { config: cfg, pool, ownerOpenLamports: 0n },
      ).problems.map((p) => p.code),
    ).toContain('InvalidMaxCost');
    expect(
      validateDcaDraft(
        { side: 0, totalIn: 100_000_000n, fillsTotal: 2, intervalSecs: 60, maxCostBps: 501 },
        { config: cfg, pool, ownerOpenLamports: 0n },
      ).problems.map((p) => p.code),
    ).toContain('InvalidMaxCost');

    // FillTooSmall, FillTooLarge, PlanTooLarge, OwnerCapExceeded, GlobalCapExceeded
    const hugeBuy = validateDcaDraft(
      { side: 0, totalIn: 1_200_000_000n, fillsTotal: 2, intervalSecs: 60, maxCostBps: 500 },
      { config: cfg, pool, ownerOpenLamports: 400_000_000n },
    );
    const codes = hugeBuy.problems.map((p) => p.code);
    expect(codes).toContain('FillTooLarge');
    expect(codes).toContain('PlanTooLarge');
    expect(codes).toContain('OwnerCapExceeded');
    expect(codes).toContain('GlobalCapExceeded');
  });

  it('builds valid WSOL wrap/unwrap and fee-ATA instructions without missing accounts', () => {
    const owner = Keypair.generate().publicKey;
    const keeper = Keypair.generate().publicKey;
    const baseMint = Keypair.generate().publicKey;
    const pool = Keypair.generate().publicKey;
    const lpMint = Keypair.generate().publicKey;
    const poolCreator = Keypair.generate().publicKey;
    const protocolFeeRecipient = Keypair.generate().publicKey;

    const buyTx = buildBuyTx({
      user: owner,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      poolCreator,
      protocolFeeRecipient,
      baseAmountOut: 1000n,
      maxQuoteIn: 2000n,
    });
    expect(buyTx.instructions.at(-1)!.programId.equals(PROGRAM_IDS.juiceAmm)).toBe(true);

    const sellTx = buildSellTx({
      user: owner,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      poolCreator,
      protocolFeeRecipient,
      baseAmountIn: 1000n,
      minQuoteOut: 500n,
    });
    expect(sellTx.instructions.length).toBe(6);

    const bandCreate = buildCreateBandPositionTx({
      owner,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      nonce: 1n,
      depositLamports: 100_000_000n,
      cycles: 2,
      lowerBps: 1000,
      upperBps: 1000,
      hysteresisBps: 200,
      trailing: false,
      withdrawBps: 10_000,
      waitMode: 1,
      minGapSecs: 1800,
      maxReentriesPerDay: 3,
      maxCostBps: 150,
      lifetimeSecs: 86_400,
    });
    expect(bandCreate.instructions.at(-1)!.programId.equals(PROGRAM_IDS.juiceBand)).toBe(true);

    const enterTx = buildEnterBandTx({
      keeper,
      position: Keypair.generate().publicKey,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      poolCreator,
      protocolFeeRecipient,
      minLpOut: 1n,
    });
    expect(enterTx.instructions.length).toBe(3);

    const exitTx = buildExitBandTx({
      keeper,
      position: Keypair.generate().publicKey,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      poolCreator,
      protocolFeeRecipient,
      minBaseOut: 0n,
      minQuoteOut: 0n,
    });
    expect(exitTx.instructions.length).toBe(3);

    const closeBand = buildCloseBandPositionTx({
      owner,
      keeper,
      position: Keypair.generate().publicKey,
      baseMint,
      quoteMint: NATIVE_MINT,
      lpMint,
    });
    expect(closeBand.instructions.length).toBe(5);

    const dcaCreate = buildCreateDcaPlanTx({
      owner,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      nonce: 1n,
      side: 0,
      totalIn: 100_000_000n,
      fillsTotal: 2,
      intervalSecs: 60,
      maxCostBps: 150,
    });
    expect(dcaCreate.instructions.length).toBe(4);

    const closeDca = buildCloseDcaPlanTx({
      owner,
      plan: Keypair.generate().publicKey,
      baseMint,
      quoteMint: NATIVE_MINT,
      side: 0,
    });
    expect(closeDca.instructions.length).toBe(4);
  });
});
