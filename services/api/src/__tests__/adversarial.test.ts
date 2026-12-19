import { Keypair, PublicKey } from '@solana/web3.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ACCOUNT_CODERS,
  EVENT_CODERS,
  FOREVER_TIMESTAMP,
  IDLS,
  INSTRUCTION_CODERS,
  NATIVE_MINT,
  PROGRAM_IDS,
  buildInitializeLockConfigIx,
  deriveAmmConfigPda,
  deriveBandConfigPda,
  deriveBandObsPda,
  deriveBandPositionPda,
  deriveDcaConfigPda,
  deriveDcaPlanPda,
  deriveLockConfigPda,
  deriveLockRecordPda,
  deriveLockVaultPda,
  deriveLpMintPda,
  derivePoolPda,
  deriveRewardVaultPda,
  deriveStakePoolPda,
  deriveStakeVaultPda,
  deriveUserStakePda,
} from '@juice-clone/sdk';
import { openDatabase } from '../db.js';
import { StreamEventBus } from '../events.js';
import type {
  RpcClient,
  RpcConfirmedSignatureInfo,
  RpcProgramAccount,
  RpcTransactionInfo,
} from '../rpc.js';
import { buildServer } from '../server.js';

type BnInstance = { toString(): string };
type BnConstructor = new (value: string | number) => BnInstance;

const samplePk = Keypair.generate().publicKey;
const sampleIx = buildInitializeLockConfigIx({
  admin: samplePk,
  treasury: samplePk,
  feeLamports: 1n,
});
const decodedSample = INSTRUCTION_CODERS.juiceLock.decode(sampleIx.data) as {
  data: { fee_lamports: BnInstance };
};
const BN = decodedSample.data.fee_lamports.constructor as BnConstructor;

function bn(v: bigint | number | string): BnInstance {
  return new BN(typeof v === 'bigint' ? v.toString() : String(v));
}

const U64_MAX = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;
const I64_MAX = (1n << 63n) - 1n;

function encodeEventLog(
  programKey: keyof typeof EVENT_CODERS,
  eventName: string,
  payload: Record<string, unknown>,
): string {
  const idl = IDLS[programKey] as unknown as {
    events?: Array<{ name: string; discriminator?: number[] }>;
  };
  const evtMeta = idl.events?.find((e) => e.name === eventName);
  if (!evtMeta?.discriminator) {
    throw new Error(`Missing discriminator for ${programKey}.${eventName}`);
  }
  const coder = EVENT_CODERS[programKey] as unknown as {
    layouts: Map<string, { encode(src: unknown, buf: Buffer): number }>;
  };
  const layout = coder.layouts.get(eventName);
  if (!layout) {
    throw new Error(`Missing layout for ${programKey}.${eventName}`);
  }
  const body = Buffer.alloc(1024);
  const len = layout.encode(payload, body);
  const full = Buffer.concat([Buffer.from(evtMeta.discriminator), body.subarray(0, len)]);
  return `Program data: ${full.toString('base64')}`;
}

function assertAllNumbersFinite(obj: unknown, path = 'root'): void {
  if (typeof obj === 'number') {
    expect(Number.isFinite(obj), `Expected finite number at ${path}, got ${obj}`).toBe(true);
    return;
  }
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => assertAllNumbersFinite(v, `${path}[${i}]`));
    return;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      assertAllNumbersFinite(v, `${path}.${k}`);
    }
  }
}

function createEmptyRpcClient(throwOnSlot = false): RpcClient {
  return {
    async getSlot() {
      if (throwOnSlot) throw new Error('RPC slot unavailable');
      return 0;
    },
    async getProgramAccounts() {
      return [];
    },
    async getSignaturesForAddress() {
      return [];
    },
    async getParsedTransaction() {
      return null;
    },
    async getTransaction() {
      return null;
    },
  };
}

describe('services/api adversarial suite', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('handles empty database across all endpoints without crashing or returning NaN/Infinity', async () => {
    const db = openDatabase(':memory:');
    const { app } = await buildServer({
      db,
      rpcClient: createEmptyRpcClient(true),
      cluster: 'devnet',
      enablePoller: false,
    });
    cleanups.push(async () => {
      await app.close();
      db.close();
    });

    const health = await app.inject({ method: 'GET', url: '/v1/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true, cluster: 'devnet', slot: 0, dbReady: true });

    const stats = await app.inject({ method: 'GET', url: '/v1/stats' });
    expect(stats.statusCode).toBe(200);
    expect(stats.json()).toEqual({
      poolCount: 0,
      totalLiquidityUsd: 0,
      totalLiquiditySol: 0,
      volume24hUsd: 0,
      volume24hSol: 0,
      tradeCount24h: 0,
      lockCount: 0,
      solUsd: 150,
      lastIndexedSlot: 0,
      lastIndexedAt: null,
    });

    const pools = await app.inject({ method: 'GET', url: '/v1/pools' });
    expect(pools.statusCode).toBe(200);
    expect(pools.json()).toEqual({ pools: [], total: 0, page: 1, limit: 25 });

    const missingPoolId = Keypair.generate().publicKey.toBase58();
    expect((await app.inject({ method: 'GET', url: `/v1/pools/${missingPoolId}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/pools/${missingPoolId}/ohlc` })).json().candles).toEqual([]);
    expect((await app.inject({ method: 'GET', url: `/v1/pools/${missingPoolId}/trades` })).json().trades).toEqual([]);
    expect((await app.inject({ method: 'GET', url: `/v1/pools/${missingPoolId}/series` })).json().points).toEqual([]);

    expect((await app.inject({ method: 'GET', url: '/v1/locks/config' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/locks' })).json().locks).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/v1/locks/recent' })).json().locks).toEqual([]);
    expect((await app.inject({ method: 'GET', url: `/v1/locks/owner/${missingPoolId}` })).json().locks).toEqual([]);
    expect((await app.inject({ method: 'GET', url: `/v1/locks/pool/${missingPoolId}` })).json()).toMatchObject({
      enabled: true,
      lockedLp: '0',
      lockedPctOfCirculating: 0,
      nextUnlockAt: null,
      locks: [],
    });
    expect((await app.inject({ method: 'GET', url: `/v1/locks/lock/${missingPoolId}` })).statusCode).toBe(404);

    const stakePools = await app.inject({ method: 'GET', url: '/v1/staking/pools' });
    expect(stakePools.statusCode).toBe(200);
    expect(stakePools.json()).toMatchObject({
      initialised: true,
      pools: [],
      totals: { stakedValue: { usd: null, sol: null }, stakers: 0 },
    });
    expect((await app.inject({ method: 'GET', url: '/v1/staking/positions' })).json().positions).toEqual([]);

    expect((await app.inject({ method: 'GET', url: '/v1/band/config' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/band/positions' })).json().positions).toEqual([]);
    expect((await app.inject({ method: 'GET', url: `/v1/band/positions/${missingPoolId}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/band/pool/${missingPoolId}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/v1/band/volatility/${missingPoolId}` })).json()).toMatchObject({
      enabled: true,
      status: 'none',
      sigmaDay: null,
      points: 0,
    });

    expect((await app.inject({ method: 'GET', url: '/v1/dca/plans' })).json().plans).toEqual([]);
    expect((await app.inject({ method: 'GET', url: `/v1/dca/pool/${missingPoolId}` })).json()).toMatchObject({
      enabled: true,
      pool: missingPoolId,
      plansCount: 0,
    });
  });

  it('neutralizes SQLite injection attempts and handles extreme pagination/invalid query params', async () => {
    const db = openDatabase(':memory:');
    const admin = Keypair.generate().publicKey;
    const baseMint = Keypair.generate().publicKey;
    const pool = derivePoolPda(0, admin, baseMint, NATIVE_MINT);
    const lpMint = deriveLpMintPda(pool);

    const poolData = await ACCOUNT_CODERS.juiceAmm.encode('Pool', {
      index: 0,
      creator: admin,
      base_mint: baseMint,
      quote_mint: NATIVE_MINT,
      lp_mint: lpMint,
      pool_base_token_account: Keypair.generate().publicKey,
      pool_quote_token_account: Keypair.generate().publicKey,
      base_reserve: bn(1_000_000_000n),
      quote_reserve: bn(10_000_000_000n),
      lp_supply: bn(100_000_000n),
      created_at: bn(1_700_000_000n),
      bump: 254,
      lp_mint_bump: 253,
    });

    const rpcClient: RpcClient = {
      async getSlot() {
        return 100;
      },
      async getProgramAccounts(programId) {
        if (programId.equals(PROGRAM_IDS.juiceAmm)) {
          return [{ pubkey: pool, account: { data: poolData } }];
        }
        return [];
      },
      async getSignaturesForAddress() {
        return [];
      },
    };

    const { app, indexer } = await buildServer({
      db,
      rpcClient,
      cluster: 'devnet',
      enablePoller: false,
    });
    cleanups.push(async () => {
      await app.close();
      db.close();
    });

    await indexer.pollOnce();

    const sqliPayloads = [
      "' OR '1'='1",
      "'; DROP TABLE pools; --",
      '" UNION SELECT sql FROM sqlite_master --',
      '1; DELETE FROM trades; --',
      'liquidity DESC; DROP TABLE locks;--',
    ];

    for (const payload of sqliPayloads) {
      const enc = encodeURIComponent(payload);
      const poolsRes = await app.inject({
        method: 'GET',
        url: `/v1/pools?q=${enc}&sort=${enc}&order=${enc}&quote=${enc}&tab=${enc}&minLiquidity=${enc}&lockedMin=${enc}`,
      });
      expect(poolsRes.statusCode).toBe(200);
      expect(poolsRes.json().pools).toEqual([]);

      const poolById = await app.inject({ method: 'GET', url: `/v1/pools/${enc}` });
      expect(poolById.statusCode).toBe(404);

      const tradesRes = await app.inject({
        method: 'GET',
        url: `/v1/pools/${enc}/trades?before=${enc}&limit=${enc}`,
      });
      expect(tradesRes.statusCode).toBe(200);
      expect(tradesRes.json().trades).toEqual([]);

      const locksOwner = await app.inject({
        method: 'GET',
        url: `/v1/locks/owner/${enc}?status=${enc}&limit=${enc}`,
      });
      expect(locksOwner.statusCode).toBe(200);
      expect(locksOwner.json().locks).toEqual([]);

      const lockId = await app.inject({ method: 'GET', url: `/v1/locks/lock/${enc}` });
      expect(lockId.statusCode).toBe(404);

      const stakePos = await app.inject({ method: 'GET', url: `/v1/staking/positions?owner=${enc}` });
      expect(stakePos.statusCode).toBe(200);

      const bandPos = await app.inject({
        method: 'GET',
        url: `/v1/band/positions?owner=${enc}&status=${enc}`,
      });
      expect(bandPos.statusCode).toBe(200);

      const bandId = await app.inject({ method: 'GET', url: `/v1/band/positions/${enc}` });
      expect(bandId.statusCode).toBe(404);

      const dcaPlans = await app.inject({
        method: 'GET',
        url: `/v1/dca/plans?owner=${enc}&status=${enc}`,
      });
      expect(dcaPlans.statusCode).toBe(200);
    }

    // Confirm database tables and seeded pool row survived all SQLi probes
    const poolCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM pools').get() as { cnt: number };
    expect(poolCountRow.cnt).toBe(1);

    // Extreme pagination & invalid timeframes
    const extremeQueries = [
      '/v1/pools?page=-1&limit=0',
      '/v1/pools?page=0&limit=999999',
      '/v1/pools?page=NaN&limit=NaN',
      '/v1/pools?page=abc&limit=-50',
      '/v1/pools?limit=Infinity',
    ];
    for (const url of extremeQueries) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.page).toBeGreaterThanOrEqual(1);
      expect(body.limit).toBeGreaterThanOrEqual(1);
      expect(body.limit).toBeLessThanOrEqual(100);
      expect(Array.isArray(body.pools)).toBe(true);
    }

    const ohlcInvalid = await app.inject({
      method: 'GET',
      url: `/v1/pools/${pool.toBase58()}/ohlc?tf=invalid&limit=999999`,
    });
    expect(ohlcInvalid.statusCode).toBe(200);
    expect(ohlcInvalid.json().tf).toBe('1h');

    const ohlcZero = await app.inject({
      method: 'GET',
      url: `/v1/pools/${pool.toBase58()}/ohlc?tf=1m&limit=-10`,
    });
    expect(ohlcZero.statusCode).toBe(200);

    const seriesInvalid = await app.inject({
      method: 'GET',
      url: `/v1/pools/${pool.toBase58()}/series?range=invalid`,
    });
    expect(seriesInvalid.statusCode).toBe(200);
    expect(seriesInvalid.json().range).toBe('7d');

    const tradesInvalidCursor = await app.inject({
      method: 'GET',
      url: `/v1/pools/${pool.toBase58()}/trades?limit=0&before=NaN:NaN`,
    });
    expect(tradesInvalidCursor.statusCode).toBe(200);
    expect(tradesInvalidCursor.json().trades).toEqual([]);
  });

  it('preserves u64::MAX / u128::MAX reserves and amounts without NaN, Infinity, or precision crashes', async () => {
    const db = openDatabase(':memory:');
    const admin = Keypair.generate().publicKey;
    const owner = Keypair.generate().publicKey;
    const keeper = Keypair.generate().publicKey;
    const treasury = Keypair.generate().publicKey;
    const baseMint = Keypair.generate().publicKey;
    const rewardMint = Keypair.generate().publicKey;

    const pool = derivePoolPda(65535, admin, baseMint, NATIVE_MINT);
    const lpMint = deriveLpMintPda(pool);
    const lockAddr = deriveLockRecordPda(owner, lpMint, U64_MAX);
    const lockVault = deriveLockVaultPda(lockAddr);
    const stakePool = deriveStakePoolPda(lpMint, rewardMint, 65535);
    const stakeVault = deriveStakeVaultPda(stakePool);
    const rewardVault = deriveRewardVaultPda(stakePool);
    const userStake = deriveUserStakePda(stakePool, owner);
    const bandConfig = deriveBandConfigPda();
    const bandPos = deriveBandPositionPda(owner, U64_MAX);
    const dcaConfig = deriveDcaConfigPda();
    const dcaPlan = deriveDcaPlanPda(owner, U64_MAX);

    const nowSec = Math.floor(Date.now() / 1000);

    const poolData = await ACCOUNT_CODERS.juiceAmm.encode('Pool', {
      index: 65535,
      creator: admin,
      base_mint: baseMint,
      quote_mint: NATIVE_MINT,
      lp_mint: lpMint,
      pool_base_token_account: Keypair.generate().publicKey,
      pool_quote_token_account: Keypair.generate().publicKey,
      base_reserve: bn(U64_MAX),
      quote_reserve: bn(U64_MAX),
      lp_supply: bn(U64_MAX),
      created_at: bn(nowSec - 100),
      bump: 254,
      lp_mint_bump: 253,
    });

    // Tier 4 with unlock_at = I64_MAX (> MAX_SAFE_INTEGER) must not crash SQLite
    const lockData = await ACCOUNT_CODERS.juiceLock.encode('LockRecord', {
      owner,
      pool,
      lp_mint: lpMint,
      vault: lockVault,
      amount: bn(U64_MAX),
      nonce: bn(U64_MAX),
      tier: 4,
      locked_at: bn(nowSec - 100),
      unlock_at: bn(I64_MAX),
      unlocked: false,
      bump: 249,
      vault_bump: 248,
    });

    const stakePoolData = await ACCOUNT_CODERS.juiceStaking.encode('StakePool', {
      admin,
      stake_mint: lpMint,
      reward_mint: rewardMint,
      stake_vault: stakeVault,
      reward_vault: rewardVault,
      index: 65535,
      total_staked: bn(U64_MAX),
      reward_rate_scaled: bn(U128_MAX),
      last_update_ts: bn(nowSec - 10),
      period_finish_ts: bn(nowSec + 86_400),
      reward_per_token_stored: bn(U128_MAX),
      staker_count: 1,
      paused: false,
      bump: 245,
      stake_vault_bump: 244,
      reward_vault_bump: 243,
    });

    const userStakeData = await ACCOUNT_CODERS.juiceStaking.encode('UserStake', {
      owner,
      pool: stakePool,
      amount: bn(U64_MAX),
      reward_per_token_paid: bn(0n),
      rewards_owed: bn(U64_MAX),
      staked_at: bn(nowSec - 100),
      bump: 242,
    });

    const bandCfgData = await ACCOUNT_CODERS.juiceBand.encode('BandConfig', {
      admin,
      keeper,
      treasury,
      paused: false,
      min_position_lamports: bn(1n),
      max_position_lamports: bn(U64_MAX),
      max_owner_lamports: bn(U64_MAX),
      max_total_lamports: bn(U64_MAX),
      total_open_lamports: bn(U64_MAX),
      min_real_quote: bn(U64_MAX),
      min_gap_secs: bn(1_800),
      max_lifetime_secs: bn(90 * 86_400),
      fee_entry_lamports: bn(1n),
      fee_exit_lamports: bn(1n),
      close_reward_lamports: bn(1n),
      protocol_fee_bps: 10,
      bump: 241,
    });

    const bandPosData = await ACCOUNT_CODERS.juiceBand.encode('Position', {
      owner,
      pool,
      base_mint: baseMint,
      quote_mint: NATIVE_MINT,
      lp_mint: lpMint,
      nonce: bn(U64_MAX),
      status: 1,
      active: true,
      deposit_lamports: bn(U64_MAX),
      lower_bps: 2000,
      upper_bps: 2000,
      hysteresis_bps: 300,
      trailing: false,
      withdraw_bps: 10_000,
      wait_mode: 1,
      min_gap_secs: bn(1_800),
      max_reentries_per_day: 4,
      max_cost_bps: 150,
      centre_base: bn(U64_MAX),
      centre_quote: bn(U64_MAX),
      fee_budget: bn(U64_MAX),
      fee_paid: bn(0n),
      reentries: 1,
      exits: 0,
      last_action_at: bn(nowSec),
      reentry_times: [bn(nowSec), bn(0), bn(0), bn(0), bn(0), bn(0)],
      created_at: bn(nowSec - 100),
      expires_at: bn(nowSec + 86_400),
      bump: 239,
      auth_bump: 238,
    });

    const dcaCfgData = await ACCOUNT_CODERS.juiceDca.encode('DcaConfig', {
      admin,
      keeper,
      treasury,
      paused: false,
      min_interval_secs: bn(60),
      max_duration_secs: bn(30 * 86_400),
      keeper_fee_lamports: bn(U64_MAX),
      protocol_fee_bps: 10,
      min_fill_lamports: bn(1n),
      max_fill_lamports: bn(U64_MAX),
      max_plan_lamports: bn(U64_MAX),
      max_owner_lamports: bn(U64_MAX),
      max_total_lamports: bn(U64_MAX),
      total_open_lamports: bn(U64_MAX),
      bump: 237,
    });

    const dcaPlanData = await ACCOUNT_CODERS.juiceDca.encode('DcaPlan', {
      owner,
      pool,
      base_mint: baseMint,
      quote_mint: NATIVE_MINT,
      nonce: bn(U64_MAX),
      side: 0,
      total_in: bn(U64_MAX),
      spent_in: bn(U64_MAX),
      received_out: bn(U64_MAX),
      notional_lamports: bn(U64_MAX),
      fills_total: 4,
      fills_done: 1,
      interval_secs: bn(60),
      start_at: bn(nowSec - 100),
      next_fill_at: bn(nowSec),
      expires_at: bn(nowSec + 3600),
      max_cost_bps: 150,
      limit_num: bn(U64_MAX),
      limit_den: bn(U64_MAX),
      keeper_fee_budget: bn(U64_MAX),
      keeper_fee_paid: bn(0n),
      status: 0,
      created_at: bn(nowSec - 100),
      closed_at: bn(0),
      bump: 236,
      auth_bump: 235,
    });

    const tradeLog = encodeEventLog('juiceAmm', 'TradeEvent', {
      pool,
      trader: owner,
      is_buy: true,
      base_amount: bn(U64_MAX),
      quote_amount: bn(U64_MAX),
      lp_fee: bn(U64_MAX),
      protocol_fee: bn(U64_MAX),
      creator_fee: bn(U64_MAX),
      base_reserve: bn(U64_MAX),
      quote_reserve: bn(U64_MAX),
      timestamp: bn(nowSec - 5),
    });

    const rpcClient: RpcClient = {
      async getSlot() {
        return Number.MAX_SAFE_INTEGER;
      },
      async getProgramAccounts(programId) {
        if (programId.equals(PROGRAM_IDS.juiceAmm)) {
          return [{ pubkey: pool, account: { data: poolData } }];
        }
        if (programId.equals(PROGRAM_IDS.juiceLock)) {
          return [{ pubkey: lockAddr, account: { data: lockData } }];
        }
        if (programId.equals(PROGRAM_IDS.juiceStaking)) {
          return [
            { pubkey: stakePool, account: { data: stakePoolData } },
            { pubkey: userStake, account: { data: userStakeData } },
          ];
        }
        if (programId.equals(PROGRAM_IDS.juiceBand)) {
          return [
            { pubkey: bandConfig, account: { data: bandCfgData } },
            { pubkey: bandPos, account: { data: bandPosData } },
          ];
        }
        if (programId.equals(PROGRAM_IDS.juiceDca)) {
          return [
            { pubkey: dcaConfig, account: { data: dcaCfgData } },
            { pubkey: dcaPlan, account: { data: dcaPlanData } },
          ];
        }
        return [];
      },
      async getSignaturesForAddress(addr) {
        if (addr.equals(PROGRAM_IDS.juiceAmm)) {
          return [{ signature: 'sig-max-trade', slot: 999, err: null, blockTime: nowSec - 5 }];
        }
        return [];
      },
      async getParsedTransaction(sig) {
        if (sig === 'sig-max-trade') {
          return { slot: 999, blockTime: nowSec - 5, meta: { err: null, logMessages: [tradeLog] } };
        }
        return null;
      },
    };

    const { app, indexer } = await buildServer({
      db,
      rpcClient,
      cluster: 'devnet',
      enablePoller: false,
    });
    cleanups.push(async () => {
      await app.close();
      db.close();
    });

    await indexer.pollOnce();

    const u64MaxStr = U64_MAX.toString();
    const u128MaxStr = U128_MAX.toString();

    const stats = (await app.inject({ method: 'GET', url: '/v1/stats' })).json();
    assertAllNumbersFinite(stats, 'stats');

    const poolDto = (await app.inject({ method: 'GET', url: `/v1/pools/${pool.toBase58()}` })).json();
    expect(poolDto.baseReserve).toBe(u64MaxStr);
    expect(poolDto.quoteReserve).toBe(u64MaxStr);
    expect(poolDto.lpSupply).toBe(u64MaxStr);
    assertAllNumbersFinite(poolDto, 'poolDto');

    const tradesBody = (await app.inject({ method: 'GET', url: `/v1/pools/${pool.toBase58()}/trades` })).json();
    expect(tradesBody.trades[0].base).toBe(u64MaxStr);
    expect(tradesBody.trades[0].quote).toBe(u64MaxStr);
    assertAllNumbersFinite(tradesBody, 'trades');

    const lockPoolBody = (await app.inject({ method: 'GET', url: `/v1/locks/pool/${pool.toBase58()}` })).json();
    expect(lockPoolBody.lockedLp).toBe(u64MaxStr);
    assertAllNumbersFinite(lockPoolBody, 'lockPool');

    const stakePoolsBody = (await app.inject({ method: 'GET', url: '/v1/staking/pools' })).json();
    expect(stakePoolsBody.pools[0].totalStaked.amount).toBe(u64MaxStr);
    expect(stakePoolsBody.pools[0].rewardRateScaled).toBe(u128MaxStr);
    assertAllNumbersFinite(stakePoolsBody, 'stakePools');

    const stakePosBody = (await app.inject({ method: 'GET', url: `/v1/staking/positions?owner=${owner.toBase58()}` })).json();
    expect(stakePosBody.positions[0].amount).toBe(u64MaxStr);
    expect(BigInt(stakePosBody.positions[0].rewardsOwed)).toBeGreaterThanOrEqual(U64_MAX);
    assertAllNumbersFinite(stakePosBody, 'stakePositions');

    const bandPosBody = (await app.inject({ method: 'GET', url: `/v1/band/positions/${bandPos.toBase58()}` })).json();
    expect(bandPosBody.position.depositLamports).toBe(u64MaxStr);
    expect(bandPosBody.position.feeBudget).toBe(u64MaxStr);
    assertAllNumbersFinite(bandPosBody, 'bandPosition');

    const dcaBody = (await app.inject({ method: 'GET', url: `/v1/dca/plans?owner=${owner.toBase58()}` })).json();
    expect(dcaBody.plans[0].totalIn).toBe(u64MaxStr);
    expect(dcaBody.plans[0].limitNum).toBe(u64MaxStr);
    expect(dcaBody.plans[0].limitDen).toBe(u64MaxStr);
    assertAllNumbersFinite(dcaBody, 'dcaPlans');
  });

  it(
    'manages SSE /v1/stream lifecycle, Last-Event-ID headers, clean disconnects without listener leaks, and throwing listeners',
    { timeout: 15_000 },
    async () => {
    const bus = new StreamEventBus();
    const receivedByHealthy: string[] = [];
    const unsubThrowing = bus.subscribe(() => {
      throw new Error('broken socket write');
    });
    const unsubHealthy = bus.subscribe((evt) => {
      receivedByHealthy.push(evt.id);
    });
    const emitted = bus.emit('stats', { test: true });
    expect(receivedByHealthy).toEqual([emitted.id]);
    unsubThrowing();
    unsubHealthy();
    expect(bus.subscriberCount).toBe(0);

    const db = openDatabase(':memory:');
    const { app, eventBus } = await buildServer({
      db,
      rpcClient: createEmptyRpcClient(false),
      cluster: 'devnet',
      enablePoller: false,
    });
    cleanups.push(async () => {
      await app.close();
      db.close();
    });

    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    const ctrlA = new AbortController();
    const ctrlB = new AbortController();

    const resA = await fetch(`${baseUrl}/v1/stream`, {
      signal: ctrlA.signal,
      headers: {
        'Last-Event-ID': '1000-1',
        Origin: 'http://localhost:5173',
      },
    });
    const resB = await fetch(`${baseUrl}/v1/stream`, { signal: ctrlB.signal });

    expect(resA.status).toBe(200);
    expect(resA.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(resA.headers.get('vary')).toBe('Origin');
    expect(resB.status).toBe(200);

    const readerA = resA.body!.getReader();
    const readerB = resB.body!.getReader();
    const decoder = new TextDecoder();

    const helloA = decoder.decode((await readerA.read()).value);
    const helloB = decoder.decode((await readerB.read()).value);
    expect(helloA).toMatch(/event: hello\nid: \d+-\d+\ndata: /);
    expect(helloB).toMatch(/event: hello\nid: \d+-\d+\ndata: /);
    expect(eventBus.subscriberCount).toBe(2);

    // Disconnect client A cleanly
    ctrlA.abort();
    await readerA.cancel().catch(() => {});

    // Wait for HTTP close propagation
    for (let i = 0; i < 20 && eventBus.subscriberCount > 1; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(eventBus.subscriberCount).toBe(1);

    // Broadcast after client A disconnected must still reach client B cleanly
    const evt = eventBus.emit('trade', { sig: 'sse-after-disconnect', ix: 0 });
    const chunkB = decoder.decode((await readerB.read()).value);
    expect(chunkB).toContain(`event: trade\nid: ${evt.id}\ndata: `);
    expect(chunkB).toContain('sse-after-disconnect');

    ctrlB.abort();
    await readerB.cancel().catch(() => {});
    for (let i = 0; i < 20 && eventBus.subscriberCount > 0; i += 1) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(eventBus.subscriberCount).toBe(0);
  });

  it('enforces indexer trade (sig, ix) idempotency and survives malformed RPC accounts/logs', async () => {
    const db = openDatabase(':memory:');
    const admin = Keypair.generate().publicKey;
    const trader = Keypair.generate().publicKey;
    const baseMint = Keypair.generate().publicKey;
    const pool = derivePoolPda(0, admin, baseMint, NATIVE_MINT);
    const lpMint = deriveLpMintPda(pool);

    const nowSec = Math.floor(Date.now() / 1000);
    const validPoolData = await ACCOUNT_CODERS.juiceAmm.encode('Pool', {
      index: 0,
      creator: admin,
      base_mint: baseMint,
      quote_mint: NATIVE_MINT,
      lp_mint: lpMint,
      pool_base_token_account: Keypair.generate().publicKey,
      pool_quote_token_account: Keypair.generate().publicKey,
      base_reserve: bn(1_000_000_000_000n),
      quote_reserve: bn(10_000_000_000n),
      lp_supply: bn(100_000_000_000n),
      created_at: bn(nowSec - 1_000),
      bump: 254,
      lp_mint_bump: 253,
    });

    const poolDisc = ACCOUNT_CODERS.juiceAmm.accountDiscriminator('Pool');
    const lockDisc = ACCOUNT_CODERS.juiceLock.accountDiscriminator('LockRecord');
    const bandPosDisc = ACCOUNT_CODERS.juiceBand.accountDiscriminator('Position');
    const dcaPlanDisc = ACCOUNT_CODERS.juiceDca.accountDiscriminator('DcaPlan');
    const stakeDisc = ACCOUNT_CODERS.juiceStaking.accountDiscriminator('StakePool');

    const tradeLog = encodeEventLog('juiceAmm', 'TradeEvent', {
      pool,
      trader,
      is_buy: true,
      base_amount: bn(100_000_000_000n),
      quote_amount: bn(1_000_000_000n), // 1.0 SOL
      lp_fee: bn(2_000_000n),
      protocol_fee: bn(500_000n),
      creator_fee: bn(500_000n),
      base_reserve: bn(900_000_000_000n),
      quote_reserve: bn(11_000_000_000n),
      timestamp: bn(nowSec - 10),
    });

    const ammEvtMeta = (IDLS.juiceAmm as unknown as {
      events: Array<{ name: string; discriminator: number[] }>;
    }).events.find((e) => e.name === 'TradeEvent')!;
    const truncatedEventLog = `Program data: ${Buffer.concat([
      Buffer.from(ammEvtMeta.discriminator),
      Buffer.from([1, 2, 3]),
    ]).toString('base64')}`;

    const programAccounts = new Map<string, RpcProgramAccount[]>([
      [
        PROGRAM_IDS.juiceAmm.toBase58(),
        [
          { pubkey: Keypair.generate().publicKey, account: { data: Buffer.alloc(0) } },
          { pubkey: Keypair.generate().publicKey, account: { data: Buffer.from([1, 2, 3, 4]) } },
          {
            pubkey: Keypair.generate().publicKey,
            account: { data: Buffer.concat([poolDisc, Buffer.from([1, 2, 3])]) },
          },
          { pubkey: pool, account: { data: validPoolData } },
        ],
      ],
      [
        PROGRAM_IDS.juiceLock.toBase58(),
        [
          {
            pubkey: Keypair.generate().publicKey,
            account: { data: Buffer.concat([lockDisc, Buffer.alloc(10)]) },
          },
        ],
      ],
      [
        PROGRAM_IDS.juiceStaking.toBase58(),
        [
          {
            pubkey: Keypair.generate().publicKey,
            account: { data: Buffer.concat([stakeDisc, Buffer.alloc(12)]) },
          },
        ],
      ],
      [
        PROGRAM_IDS.juiceBand.toBase58(),
        [
          {
            pubkey: Keypair.generate().publicKey,
            account: { data: Buffer.concat([bandPosDisc, Buffer.alloc(8)]) },
          },
        ],
      ],
      [
        PROGRAM_IDS.juiceDca.toBase58(),
        [
          {
            pubkey: Keypair.generate().publicKey,
            account: { data: Buffer.concat([dcaPlanDisc, Buffer.alloc(8)]) },
          },
        ],
      ],
    ]);

    const signatures = new Map<string, RpcConfirmedSignatureInfo[]>([
      [
        PROGRAM_IDS.juiceAmm.toBase58(),
        [
          { signature: 'sig-dup-trade', slot: 502, err: null, blockTime: nowSec - 10 },
          { signature: 'sig-bad-logs', slot: 501, err: null, blockTime: nowSec - 20 },
          { signature: 'sig-failed-tx', slot: 500, err: { InstructionError: [0, { Custom: 1 }] }, blockTime: nowSec - 30 },
          { signature: 'sig-missing-tx', slot: 499, err: null, blockTime: nowSec - 40 },
        ],
      ],
    ]);

    const transactions = new Map<string, RpcTransactionInfo>([
      [
        'sig-dup-trade',
        { slot: 502, blockTime: nowSec - 10, meta: { err: null, logMessages: [tradeLog] } },
      ],
      [
        'sig-bad-logs',
        {
          slot: 501,
          blockTime: nowSec - 20,
          meta: {
            err: null,
            logMessages: [
              'Program data: !!!not-valid-base64!!!',
              truncatedEventLog,
              'Program log: arbitrary string',
            ],
          },
        },
      ],
    ]);

    const indexerErrors: Array<{ ctx: string; msg: string }> = [];
    const rpcClient: RpcClient = {
      async getSlot() {
        return 502;
      },
      async getProgramAccounts(pid) {
        return programAccounts.get(pid.toBase58()) ?? [];
      },
      async getSignaturesForAddress(addr, opts) {
        const list = signatures.get(addr.toBase58()) ?? [];
        if (!opts?.until) return list;
        const idx = list.findIndex((s) => s.signature === opts.until);
        return idx >= 0 ? list.slice(0, idx) : list;
      },
      async getParsedTransaction(sig) {
        return transactions.get(sig) ?? null;
      },
      async getAccountInfo() {
        return { data: Buffer.from([1, 2, 3]) }; // malformed mint -> defaults to 9 decimals
      },
    };

    const { app, indexer, eventBus } = await buildServer({
      db,
      rpcClient,
      cluster: 'devnet',
      enablePoller: false,
    });
    cleanups.push(async () => {
      await app.close();
      db.close();
    });

    // Capture emitted trade events
    const tradeEvents: unknown[] = [];
    eventBus.subscribe((evt) => {
      if (evt.event === 'trade') tradeEvents.push(evt);
    });

    await expect(indexer.pollOnce()).resolves.toBeUndefined();

    // Verify healthy pool + valid trade indexed despite malformed siblings
    expect((await app.inject({ method: 'GET', url: '/v1/pools' })).json().total).toBe(1);
    const trades1 = (await app.inject({ method: 'GET', url: `/v1/pools/${pool.toBase58()}/trades` })).json();
    expect(trades1.trades).toHaveLength(1);
    expect(tradeEvents).toHaveLength(1);

    const candles1 = (await app.inject({ method: 'GET', url: `/v1/pools/${pool.toBase58()}/ohlc?tf=1d` })).json();
    expect(candles1.candles[0].v).toBeCloseTo(1.0, 5);

    // Clear processed_sigs and last_sig to force full replay of 'sig-dup-trade' (ix=0)
    db.exec("DELETE FROM processed_sigs; DELETE FROM indexer_state WHERE key LIKE 'last_sig:%';");
    await indexer.pollOnce();

    // Must be idempotent: still 1 trade, still 1.0 SOL candle volume, no duplicate trade SSE event
    const trades2 = (await app.inject({ method: 'GET', url: `/v1/pools/${pool.toBase58()}/trades` })).json();
    expect(trades2.trades).toHaveLength(1);
    const candles2 = (await app.inject({ method: 'GET', url: `/v1/pools/${pool.toBase58()}/ohlc?tf=1d` })).json();
    expect(candles2.candles[0].v).toBeCloseTo(1.0, 5);
    expect(tradeEvents).toHaveLength(1);
    void indexerErrors;
  });

  it('[BUG REPRO] /v1/pools?page=Infinity returns page=null instead of a finite positive integer', async () => {
    const db = openDatabase(':memory:');
    const { app } = await buildServer({
      db,
      rpcClient: createEmptyRpcClient(false),
      cluster: 'devnet',
      enablePoller: false,
    });
    cleanups.push(async () => {
      await app.close();
      db.close();
    });

    const res = await app.inject({ method: 'GET', url: '/v1/pools?page=Infinity' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Number.isInteger(body.page)).toBe(true);
    expect(body.page).toBeGreaterThanOrEqual(1);
  });

  it('[BUG REPRO] Pool with created_at = i64::MAX crashes rowToPoolDto with RangeError: Invalid time value (HTTP 500)', async () => {
    const db = openDatabase(':memory:');
    const admin = Keypair.generate().publicKey;
    const baseMint = Keypair.generate().publicKey;
    const pool = derivePoolPda(0, admin, baseMint, NATIVE_MINT);
    const lpMint = deriveLpMintPda(pool);

    const poolData = await ACCOUNT_CODERS.juiceAmm.encode('Pool', {
      index: 0,
      creator: admin,
      base_mint: baseMint,
      quote_mint: NATIVE_MINT,
      lp_mint: lpMint,
      pool_base_token_account: Keypair.generate().publicKey,
      pool_quote_token_account: Keypair.generate().publicKey,
      base_reserve: bn(1_000_000_000n),
      quote_reserve: bn(1_000_000_000n),
      lp_supply: bn(1_000_000_000n),
      created_at: bn(I64_MAX),
      bump: 254,
      lp_mint_bump: 253,
    });

    const { app, indexer } = await buildServer({
      db,
      rpcClient: {
        async getSlot() {
          return 1;
        },
        async getProgramAccounts(pid) {
          if (pid.equals(PROGRAM_IDS.juiceAmm)) {
            return [{ pubkey: pool, account: { data: poolData } }];
          }
          return [];
        },
        async getSignaturesForAddress() {
          return [];
        },
      },
      cluster: 'devnet',
      enablePoller: false,
    });
    cleanups.push(async () => {
      await app.close();
      db.close();
    });

    await indexer.pollOnce();
    const res = await app.inject({ method: 'GET', url: `/v1/pools/${pool.toBase58()}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().poolAddress).toBe(pool.toBase58());
  });
});
