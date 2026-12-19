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
} from '@ripsi/sdk';
import { openDatabase } from '../db.js';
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

interface MockFixture {
  slot: number;
  programAccounts: Map<string, RpcProgramAccount[]>;
  signatures: Map<string, RpcConfirmedSignatureInfo[]>;
  transactions: Map<string, RpcTransactionInfo>;
  failSlot?: boolean;
  failProgram?: string;
}

function createMockRpcClient(fixture: MockFixture): RpcClient {
  return {
    async getSlot() {
      if (fixture.failSlot) {
        throw new Error('Transient RPC getSlot timeout');
      }
      return fixture.slot;
    },
    async getProgramAccounts(programId: PublicKey) {
      const key = programId.toBase58();
      if (fixture.failProgram === key) {
        throw new Error(`Transient RPC getProgramAccounts error for ${key}`);
      }
      return fixture.programAccounts.get(key) ?? [];
    },
    async getSignaturesForAddress(address: PublicKey, opts?: { until?: string }) {
      const list = fixture.signatures.get(address.toBase58()) ?? [];
      if (!opts?.until) return list;
      const idx = list.findIndex((s) => s.signature === opts.until);
      return idx >= 0 ? list.slice(0, idx) : list;
    },
    async getParsedTransaction(sig: string) {
      return fixture.transactions.get(sig) ?? null;
    },
    async getTransaction(sig: string) {
      return fixture.transactions.get(sig) ?? null;
    },
  };
}

describe('services/api (@ripsi/api)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('initializes all SQLite tables on :memory:', () => {
    const db = openDatabase(':memory:');
    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const names = new Set(rows.map((r) => r.name));
    for (const expected of [
      'pools',
      'trades',
      'candles',
      'locks',
      'stake_pools',
      'stake_positions',
      'band_positions',
      'band_observations',
      'dca_plans',
      'indexer_state',
      'processed_sigs',
    ]) {
      expect(names.has(expected)).toBe(true);
    }
    db.close();
  });

  it('indexes all 5 programs + events, serves REST endpoints, tolerates transient RPC errors, and streams SSE', async () => {
    const db = openDatabase(':memory:');
    const admin = Keypair.generate().publicKey;
    const treasury = Keypair.generate().publicKey;
    const keeper = Keypair.generate().publicKey;
    const owner = Keypair.generate().publicKey;
    const trader = Keypair.generate().publicKey;
    const baseMint1 = Keypair.generate().publicKey;
    const baseMint2 = Keypair.generate().publicKey;
    const customQuoteMint = Keypair.generate().publicKey;
    const rewardMint = Keypair.generate().publicKey;

    const pool1 = derivePoolPda(0, admin, baseMint1, NATIVE_MINT);
    const lpMint1 = deriveLpMintPda(pool1);
    const pool2 = derivePoolPda(1, admin, baseMint2, customQuoteMint);
    const lpMint2 = deriveLpMintPda(pool2);

    const ammConfigPda = deriveAmmConfigPda();
    const lockConfigPda = deriveLockConfigPda();
    const lock1 = deriveLockRecordPda(owner, lpMint1, 1n);
    const lock1Vault = deriveLockVaultPda(lock1);
    const lock2 = deriveLockRecordPda(owner, lpMint1, 2n);
    const lock2Vault = deriveLockVaultPda(lock2);
    const lock3 = deriveLockRecordPda(owner, lpMint1, 3n);

    const stakePool = deriveStakePoolPda(lpMint1, rewardMint, 0);
    const stakeVault = deriveStakeVaultPda(stakePool);
    const rewardVault = deriveRewardVaultPda(stakePool);
    const userStake = deriveUserStakePda(stakePool, owner);

    const bandConfigPda = deriveBandConfigPda();
    const bandPos = deriveBandPositionPda(owner, 1n);
    const bandObsPda = deriveBandObsPda(pool1);

    const dcaConfigPda = deriveDcaConfigPda();
    const dcaPlan = deriveDcaPlanPda(owner, 1n);

    const nowSec = Math.floor(Date.now() / 1000);
    const t0 = nowSec - 3_600;
    const t1 = nowSec - 1_800;
    const t2 = nowSec - 300;

    // Encode all on-chain accounts via ACCOUNT_CODERS
    const ammConfigData = await ACCOUNT_CODERS.juiceAmm.encode('GlobalConfig', {
      admin,
      protocol_fee_recipient: treasury,
      lp_fee_bps: 20,
      protocol_fee_bps: 5,
      creator_fee_bps: 5,
      bump: 255,
    });

    const pool1Data = await ACCOUNT_CODERS.juiceAmm.encode('Pool', {
      index: 0,
      creator: admin,
      base_mint: baseMint1,
      quote_mint: NATIVE_MINT,
      lp_mint: lpMint1,
      pool_base_token_account: Keypair.generate().publicKey,
      pool_quote_token_account: Keypair.generate().publicKey,
      base_reserve: bn(1_000_000_000_000n),
      quote_reserve: bn(10_000_000_000n), // 10 SOL -> $3,000 liq @ $150/SOL
      lp_supply: bn(100_000_000_000n),
      created_at: bn(nowSec - 7_200),
      bump: 254,
      lp_mint_bump: 253,
    });

    const pool2Data = await ACCOUNT_CODERS.juiceAmm.encode('Pool', {
      index: 1,
      creator: admin,
      base_mint: baseMint2,
      quote_mint: customQuoteMint,
      lp_mint: lpMint2,
      pool_base_token_account: Keypair.generate().publicKey,
      pool_quote_token_account: Keypair.generate().publicKey,
      base_reserve: bn(500_000_000_000n),
      quote_reserve: bn(100_000_000_000n), // 100 tokens -> $200 liq
      lp_supply: bn(50_000_000_000n),
      created_at: bn(nowSec - 172_800), // 2 days old
      bump: 252,
      lp_mint_bump: 251,
    });

    const lockConfigData = await ACCOUNT_CODERS.juiceLock.encode('LockConfig', {
      admin,
      treasury,
      fee_lamports: bn(10_000_000n),
      bump: 250,
    });

    const lock1Data = await ACCOUNT_CODERS.juiceLock.encode('LockRecord', {
      owner,
      pool: pool1,
      lp_mint: lpMint1,
      vault: lock1Vault,
      amount: bn(25_000_000_000n), // 25% of pool1 LP
      nonce: bn(1n),
      tier: 1,
      locked_at: bn(nowSec - 1_000),
      unlock_at: bn(nowSec + 800),
      unlocked: false,
      bump: 249,
      vault_bump: 248,
    });

    // Tier 5 Forever lock with i64::MAX must not throw ERR_OUT_OF_RANGE in node:sqlite
    const lock2Data = await ACCOUNT_CODERS.juiceLock.encode('LockRecord', {
      owner,
      pool: pool1,
      lp_mint: lpMint1,
      vault: lock2Vault,
      amount: bn(15_000_000_000n), // +15% => 40% total locked on pool1
      nonce: bn(2n),
      tier: 5,
      locked_at: bn(nowSec - 500),
      unlock_at: bn(FOREVER_TIMESTAMP),
      unlocked: false,
      bump: 247,
      vault_bump: 246,
    });

    const stakePoolData = await ACCOUNT_CODERS.juiceStaking.encode('StakePool', {
      admin,
      stake_mint: lpMint1,
      reward_mint: rewardMint,
      stake_vault: stakeVault,
      reward_vault: rewardVault,
      index: 0,
      total_staked: bn(20_000_000_000n),
      reward_rate_scaled: bn(1_000_000_000_000n),
      last_update_ts: bn(nowSec - 60),
      period_finish_ts: bn(nowSec + 86_400),
      reward_per_token_stored: bn(500_000_000_000n),
      staker_count: 1,
      paused: false,
      bump: 245,
      stake_vault_bump: 244,
      reward_vault_bump: 243,
    });

    const userStakeData = await ACCOUNT_CODERS.juiceStaking.encode('UserStake', {
      owner,
      pool: stakePool,
      amount: bn(20_000_000_000n),
      reward_per_token_paid: bn(0n),
      rewards_owed: bn(100_000n),
      staked_at: bn(nowSec - 600),
      bump: 242,
    });

    const bandConfigData = await ACCOUNT_CODERS.juiceBand.encode('BandConfig', {
      admin,
      keeper,
      treasury,
      paused: false,
      min_position_lamports: bn(100_000_000n),
      max_position_lamports: bn(50_000_000_000n),
      max_owner_lamports: bn(100_000_000_000n),
      max_total_lamports: bn(1_000_000_000_000n),
      total_open_lamports: bn(1_000_000_000n),
      min_real_quote: bn(1_000_000_000n),
      min_gap_secs: bn(1_800),
      max_lifetime_secs: bn(90 * 86_400),
      fee_entry_lamports: bn(5_000_000n),
      fee_exit_lamports: bn(5_000_000n),
      close_reward_lamports: bn(2_000_000n),
      protocol_fee_bps: 10,
      bump: 241,
    });

    const obsEntries = Array.from({ length: 16 }, (_, i) =>
      i < 12
        ? {
            ts: bn(nowSec - (12 - i) * 3_600),
            base_reserve: bn(1_000_000_000_000n),
            quote_reserve: bn(10_000_000_000n + BigInt((i % 2 === 0 ? 1 : -1) * 200_000_000)),
          }
        : {
            ts: bn(0),
            base_reserve: bn(0),
            quote_reserve: bn(0),
          },
    );
    const bandObsData = await ACCOUNT_CODERS.juiceBand.encode('BandObs', {
      pool: pool1,
      count: 12,
      head: 12,
      bump: 240,
      entries: obsEntries,
    });

    const bandPosData = await ACCOUNT_CODERS.juiceBand.encode('Position', {
      owner,
      pool: pool1,
      base_mint: baseMint1,
      quote_mint: NATIVE_MINT,
      lp_mint: lpMint1,
      nonce: bn(1n),
      status: 1,
      active: true,
      deposit_lamports: bn(1_000_000_000n),
      lower_bps: 2000,
      upper_bps: 2000,
      hysteresis_bps: 300,
      trailing: false,
      withdraw_bps: 10_000,
      wait_mode: 1,
      min_gap_secs: bn(1_800),
      max_reentries_per_day: 4,
      max_cost_bps: 150,
      centre_base: bn(1_000_000_000_000n),
      centre_quote: bn(10_000_000_000n),
      fee_budget: bn(52_000_000n),
      fee_paid: bn(5_000_000n),
      reentries: 1,
      exits: 0,
      last_action_at: bn(nowSec - 600),
      reentry_times: [bn(nowSec - 600), bn(0), bn(0), bn(0), bn(0), bn(0)],
      created_at: bn(nowSec - 3_600),
      expires_at: bn(nowSec + 86_400),
      bump: 239,
      auth_bump: 238,
    });

    const dcaConfigData = await ACCOUNT_CODERS.juiceDca.encode('DcaConfig', {
      admin,
      keeper,
      treasury,
      paused: false,
      min_interval_secs: bn(60),
      max_duration_secs: bn(30 * 86_400),
      keeper_fee_lamports: bn(1_000_000n),
      protocol_fee_bps: 10,
      min_fill_lamports: bn(50_000_000n),
      max_fill_lamports: bn(10_000_000_000n),
      max_plan_lamports: bn(50_000_000_000n),
      max_owner_lamports: bn(100_000_000_000n),
      max_total_lamports: bn(1_000_000_000_000n),
      total_open_lamports: bn(400_000_000n),
      bump: 237,
    });

    const dcaPlanData = await ACCOUNT_CODERS.juiceDca.encode('DcaPlan', {
      owner,
      pool: pool1,
      base_mint: baseMint1,
      quote_mint: NATIVE_MINT,
      nonce: bn(1n),
      side: 0,
      total_in: bn(400_000_000n),
      spent_in: bn(100_000_000n),
      received_out: bn(9_900_000_000n),
      notional_lamports: bn(400_000_000n),
      fills_total: 4,
      fills_done: 1,
      interval_secs: bn(300),
      start_at: bn(nowSec - 300),
      next_fill_at: bn(nowSec + 300),
      expires_at: bn(nowSec + 3_600),
      max_cost_bps: 150,
      limit_num: bn(0n),
      limit_den: bn(0n),
      keeper_fee_budget: bn(4_000_000n),
      keeper_fee_paid: bn(1_000_000n),
      status: 0,
      created_at: bn(nowSec - 300),
      closed_at: bn(0),
      bump: 236,
      auth_bump: 235,
    });

    // Encode event logs
    const tradeLog0 = encodeEventLog('juiceAmm', 'TradeEvent', {
      pool: pool1,
      trader,
      is_buy: true,
      base_amount: bn(100_000_000_000n),
      quote_amount: bn(1_000_000_000n),
      lp_fee: bn(2_000_000n),
      protocol_fee: bn(500_000n),
      creator_fee: bn(500_000n),
      base_reserve: bn(900_000_000_000n),
      quote_reserve: bn(11_000_000_000n),
      timestamp: bn(t0),
    });
    const tradeLog1 = encodeEventLog('juiceAmm', 'TradeEvent', {
      pool: pool1,
      trader,
      is_buy: false,
      base_amount: bn(50_000_000_000n),
      quote_amount: bn(600_000_000n),
      lp_fee: bn(1_200_000n),
      protocol_fee: bn(300_000n),
      creator_fee: bn(300_000n),
      base_reserve: bn(950_000_000_000n),
      quote_reserve: bn(10_400_000_000n),
      timestamp: bn(t1),
    });
    const tradeLog2 = encodeEventLog('juiceAmm', 'TradeEvent', {
      pool: pool1,
      trader,
      is_buy: true,
      base_amount: bn(40_000_000_000n),
      quote_amount: bn(450_000_000n),
      lp_fee: bn(900_000n),
      protocol_fee: bn(225_000n),
      creator_fee: bn(225_000n),
      base_reserve: bn(910_000_000_000n),
      quote_reserve: bn(10_850_000_000n),
      timestamp: bn(t2),
    });

    const lockEventsLog = [
      encodeEventLog('juiceLock', 'LockedEvent', {
        record: lock3,
        owner,
        pool: pool1,
        lp_mint: lpMint1,
        amount: bn(5_000_000_000n),
        tier: 0,
        unlock_at: bn(nowSec + 420),
      }),
      encodeEventLog('juiceLock', 'ExtendedEvent', {
        record: lock3,
        owner,
        new_tier: 2,
        new_unlock_at: bn(nowSec + 5_400),
      }),
      encodeEventLog('juiceLock', 'UnlockedEvent', {
        record: lock3,
        owner,
        lp_mint: lpMint1,
        amount: bn(5_000_000_000n),
        timestamp: bn(nowSec - 10),
      }),
    ];

    const fixture: MockFixture = {
      slot: 123_456,
      programAccounts: new Map([
        [
          PROGRAM_IDS.juiceAmm.toBase58(),
          [
            { pubkey: ammConfigPda, account: { data: ammConfigData } },
            { pubkey: pool1, account: { data: pool1Data } },
            { pubkey: pool2, account: { data: pool2Data } },
          ],
        ],
        [
          PROGRAM_IDS.juiceLock.toBase58(),
          [
            { pubkey: lockConfigPda, account: { data: lockConfigData } },
            { pubkey: lock1, account: { data: lock1Data } },
            { pubkey: lock2, account: { data: lock2Data } },
          ],
        ],
        [
          PROGRAM_IDS.juiceStaking.toBase58(),
          [
            { pubkey: stakePool, account: { data: stakePoolData } },
            { pubkey: userStake, account: { data: userStakeData } },
          ],
        ],
        [
          PROGRAM_IDS.juiceBand.toBase58(),
          [
            { pubkey: bandConfigPda, account: { data: bandConfigData } },
            { pubkey: bandObsPda, account: { data: bandObsData } },
            { pubkey: bandPos, account: { data: bandPosData } },
          ],
        ],
        [
          PROGRAM_IDS.juiceDca.toBase58(),
          [
            { pubkey: dcaConfigPda, account: { data: dcaConfigData } },
            { pubkey: dcaPlan, account: { data: dcaPlanData } },
          ],
        ],
      ]),
      signatures: new Map([
        [
          PROGRAM_IDS.juiceAmm.toBase58(),
          [
            { signature: 'sig-trade-2', slot: 123_455, err: null, blockTime: t2 },
            { signature: 'sig-trade-1', slot: 123_454, err: null, blockTime: t1 },
            { signature: 'sig-trade-0', slot: 123_453, err: null, blockTime: t0 },
          ],
        ],
        [
          PROGRAM_IDS.juiceLock.toBase58(),
          [{ signature: 'sig-lock-lifecycle', slot: 123_456, err: null, blockTime: nowSec - 10 }],
        ],
      ]),
      transactions: new Map([
        ['sig-trade-0', { slot: 123_453, blockTime: t0, meta: { err: null, logMessages: [tradeLog0] } }],
        ['sig-trade-1', { slot: 123_454, blockTime: t1, meta: { err: null, logMessages: [tradeLog1] } }],
        ['sig-trade-2', { slot: 123_455, blockTime: t2, meta: { err: null, logMessages: [tradeLog2] } }],
        [
          'sig-lock-lifecycle',
          { slot: 123_456, blockTime: nowSec - 10, meta: { err: null, logMessages: lockEventsLog } },
        ],
      ]),
    };

    const rpcClient = createMockRpcClient(fixture);
    const { app, indexer } = await buildServer({
      db,
      rpcClient,
      cluster: 'devnet',
      enablePoller: false,
      solUsd: 150,
    });
    cleanups.push(async () => {
      await app.close();
      db.close();
    });

    // Run deterministic poll
    await indexer.pollOnce();

    // Verify transient RPC failure tolerance
    fixture.failSlot = true;
    fixture.failProgram = PROGRAM_IDS.juiceDca.toBase58();
    await expect(indexer.pollOnce()).resolves.toBeUndefined();
    fixture.failSlot = false;
    fixture.failProgram = undefined;

    // 1. /v1/health & /v1/stats
    const healthRes = await app.inject({ method: 'GET', url: '/v1/health' });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json()).toEqual({
      ok: true,
      cluster: 'devnet',
      slot: 123_456,
      dbReady: true,
    });

    const statsRes = await app.inject({ method: 'GET', url: '/v1/stats' });
    expect(statsRes.statusCode).toBe(200);
    const stats = statsRes.json();
    expect(stats.poolCount).toBe(2);
    expect(stats.tradeCount24h).toBe(3);
    expect(stats.lockCount).toBe(2); // lock1 + lock2 (lock3 is unlocked)
    expect(stats.solUsd).toBe(150);
    expect(stats.lastIndexedSlot).toBe(123_456);
    expect(stats.totalLiquidityUsd).toBeGreaterThan(3_000);

    // 2. /v1/pools filtering, sorting, pagination
    const poolsAll = await app.inject({ method: 'GET', url: '/v1/pools?sort=liquidity&order=desc' });
    expect(poolsAll.statusCode).toBe(200);
    const poolsBody = poolsAll.json();
    expect(poolsBody.total).toBe(2);
    expect(poolsBody.pools[0].poolAddress).toBe(pool1.toBase58());
    expect(poolsBody.pools[0].txns24h).toEqual({ buys: 2, sells: 1 });

    const poolsFiltered = await app.inject({
      method: 'GET',
      url: `/v1/pools?quote=SOL&minLiquidity=1000&tab=locked&lockedMin=30&q=${baseMint1.toBase58().slice(0, 6)}`,
    });
    expect(poolsFiltered.json().total).toBe(1);
    expect(poolsFiltered.json().pools[0].poolAddress).toBe(pool1.toBase58());

    const poolsPaged = await app.inject({
      method: 'GET',
      url: '/v1/pools?sort=liquidity&order=asc&page=1&limit=1',
    });
    expect(poolsPaged.json().pools).toHaveLength(1);
    expect(poolsPaged.json().pools[0].poolAddress).toBe(pool2.toBase58());

    // 3. /v1/pools/:id
    const poolDetail = await app.inject({ method: 'GET', url: `/v1/pools/${pool1.toBase58()}` });
    expect(poolDetail.statusCode).toBe(200);
    expect(poolDetail.json().lpMint).toBe(lpMint1.toBase58());

    const poolMissing = await app.inject({
      method: 'GET',
      url: `/v1/pools/${Keypair.generate().publicKey.toBase58()}`,
    });
    expect(poolMissing.statusCode).toBe(404);

    // 4. /v1/pools/:id/ohlc
    const ohlcRes = await app.inject({
      method: 'GET',
      url: `/v1/pools/${pool1.toBase58()}/ohlc?tf=1d&limit=10`,
    });
    expect(ohlcRes.statusCode).toBe(200);
    const ohlc = ohlcRes.json();
    expect(ohlc.tf).toBe('1d');
    expect(ohlc.candles.length).toBeGreaterThanOrEqual(1);
    expect(ohlc.candles[0].v).toBeCloseTo(2.05, 2); // 1.0 + 0.6 + 0.45 SOL

    // 5. /v1/pools/:id/trades + cursor pagination
    const tradesPage1 = await app.inject({
      method: 'GET',
      url: `/v1/pools/${pool1.toBase58()}/trades?limit=2`,
    });
    expect(tradesPage1.statusCode).toBe(200);
    const tp1 = tradesPage1.json();
    expect(tp1.trades).toHaveLength(2);
    expect(tp1.trades[0].sig).toBe('sig-trade-2');
    expect(tp1.next).toBeTruthy();

    const tradesPage2 = await app.inject({
      method: 'GET',
      url: `/v1/pools/${pool1.toBase58()}/trades?limit=2&before=${encodeURIComponent(tp1.next)}`,
    });
    expect(tradesPage2.json().trades).toHaveLength(1);
    expect(tradesPage2.json().trades[0].sig).toBe('sig-trade-0');

    // 6. /v1/pools/:id/series
    const seriesRes = await app.inject({
      method: 'GET',
      url: `/v1/pools/${pool1.toBase58()}/series?range=7d`,
    });
    expect(seriesRes.statusCode).toBe(200);
    expect(seriesRes.json().points.length).toBeGreaterThanOrEqual(1);

    // 7. /v1/locks/*
    const lockCfgRes = await app.inject({ method: 'GET', url: '/v1/locks/config' });
    expect(lockCfgRes.statusCode).toBe(200);
    expect(lockCfgRes.json().config.feeLamports).toBe('10000000');

    const locksRecentRes = await app.inject({ method: 'GET', url: '/v1/locks/recent?limit=10' });
    expect(locksRecentRes.statusCode).toBe(200);
    expect(locksRecentRes.json().locks).toHaveLength(3);

    const locksOwnerRes = await app.inject({
      method: 'GET',
      url: `/v1/locks/owner/${owner.toBase58()}`,
    });
    expect(locksOwnerRes.json().locks).toHaveLength(3);

    const locksPoolRes = await app.inject({
      method: 'GET',
      url: `/v1/locks/pool/${pool1.toBase58()}`,
    });
    const lpBody = locksPoolRes.json();
    expect(lpBody.lockedLp).toBe('40000000000');
    expect(lpBody.lockedPctOfCirculating).toBeCloseTo(40, 1);

    const lock2Detail = await app.inject({
      method: 'GET',
      url: `/v1/locks/lock/${lock2.toBase58()}`,
    });
    expect(lock2Detail.statusCode).toBe(200);
    expect(lock2Detail.json().lock.forever).toBe(true);
    expect(lock2Detail.json().lock.status).toBe('forever');
    expect(lock2Detail.json().lock.unlockAt).toBeNull();

    const lock3Detail = await app.inject({
      method: 'GET',
      url: `/v1/locks/lock/${lock3.toBase58()}`,
    });
    expect(lock3Detail.json().lock.status).toBe('unlocked');
    expect(lock3Detail.json().lock.tier).toBe(2);

    // 8. /v1/staking/*
    const stakingPoolsRes = await app.inject({ method: 'GET', url: '/v1/staking/pools' });
    expect(stakingPoolsRes.statusCode).toBe(200);
    expect(stakingPoolsRes.json().pools).toHaveLength(1);
    expect(stakingPoolsRes.json().pools[0].kind).toBe('lp');

    const stakeAliasRes = await app.inject({ method: 'GET', url: '/v1/stake/pools' });
    expect(stakeAliasRes.statusCode).toBe(200);
    expect(stakeAliasRes.json().pools).toHaveLength(1);

    const stakePosRes = await app.inject({
      method: 'GET',
      url: `/v1/staking/positions?owner=${owner.toBase58()}`,
    });
    expect(stakePosRes.statusCode).toBe(200);
    expect(stakePosRes.json().positions).toHaveLength(1);
    expect(BigInt(stakePosRes.json().positions[0].rewardsOwed)).toBeGreaterThan(100_000n);

    // 9. /v1/band/*
    const bandCfgRes = await app.inject({ method: 'GET', url: '/v1/band/config' });
    expect(bandCfgRes.statusCode).toBe(200);
    expect(bandCfgRes.json().config.protocolFeeBps).toBe(10);

    const bandPosList = await app.inject({
      method: 'GET',
      url: `/v1/band/positions?owner=${owner.toBase58()}&status=in`,
    });
    expect(bandPosList.json().positions).toHaveLength(1);
    expect(bandPosList.json().positions[0].waitMode).toBe('out_of_range');

    const bandPosOne = await app.inject({
      method: 'GET',
      url: `/v1/band/positions/${bandPos.toBase58()}`,
    });
    expect(bandPosOne.statusCode).toBe(200);
    expect(bandPosOne.json().position.movesLeft).toBe(4);

    const bandPoolRes = await app.inject({
      method: 'GET',
      url: `/v1/band/pool/${pool1.toBase58()}`,
    });
    expect(bandPoolRes.statusCode).toBe(200);
    expect(bandPoolRes.json().reserves.quote).toBe('10000000000');

    const bandVolRes = await app.inject({
      method: 'GET',
      url: `/v1/band/volatility/${pool1.toBase58()}`,
    });
    expect(bandVolRes.statusCode).toBe(200);
    expect(bandVolRes.json().status).toBe('ok');
    expect(bandVolRes.json().sigmaDay).toBeGreaterThan(0);

    // 10. /v1/dca/*
    const dcaPlansRes = await app.inject({
      method: 'GET',
      url: `/v1/dca/plans?owner=${owner.toBase58()}&status=active`,
    });
    expect(dcaPlansRes.statusCode).toBe(200);
    expect(dcaPlansRes.json().plans).toHaveLength(1);
    expect(dcaPlansRes.json().plans[0].side).toBe('buy');

    const dcaPoolRes = await app.inject({
      method: 'GET',
      url: `/v1/dca/pool/${pool1.toBase58()}`,
    });
    expect(dcaPoolRes.statusCode).toBe(200);
    expect(dcaPoolRes.json().plansCount).toBe(1);

    // 10b. /v1/boosts, /v1/boosts/positions, /v1/orders, /v1/lp/pools, /v1/wallets/:w/history
    const boostsRes = await app.inject({ method: 'GET', url: '/v1/boosts' });
    expect(boostsRes.statusCode).toBe(200);
    const boostsBody = boostsRes.json();
    expect(Array.isArray(boostsBody.boosts)).toBe(true);
    expect(boostsBody.boosts.length).toBeGreaterThanOrEqual(1);
    const b0 = boostsBody.boosts[0];
    expect(b0.rewardSymbol).toBeTruthy();
    expect(b0.startAt).toBeGreaterThan(0);
    expect(BigInt(b0.totalRewards)).toBeGreaterThan(0n);
    expect(b0.totalRewards).not.toBe(b0.totalStaked);

    const boostPosRes = await app.inject({
      method: 'GET',
      url: `/v1/boosts/positions?owner=${owner.toBase58()}`,
    });
    expect(boostPosRes.statusCode).toBe(200);
    expect(Array.isArray(boostPosRes.json().positions)).toBe(true);
    expect(boostPosRes.json().positions.length).toBeGreaterThanOrEqual(1);
    expect(boostPosRes.json().positions[0].owner).toBe(owner.toBase58());

    const ordersRes = await app.inject({
      method: 'GET',
      url: `/v1/orders?owner=${owner.toBase58()}`,
    });
    expect(ordersRes.statusCode).toBe(200);
    expect(Array.isArray(ordersRes.json().orders)).toBe(true);

    const lpPoolsRes = await app.inject({ method: 'GET', url: '/v1/lp/pools' });
    expect(lpPoolsRes.statusCode).toBe(200);
    expect(lpPoolsRes.json().pools.length).toBeGreaterThanOrEqual(1);

    const histRes = await app.inject({
      method: 'GET',
      url: `/v1/wallets/${owner.toBase58()}/history`,
    });
    expect(histRes.statusCode).toBe(200);
    const histItems = histRes.json().items as Array<{
      kind: string;
      amountText: string;
    }>;
    expect(histItems.length).toBeGreaterThanOrEqual(1);
    const dcaHist = histItems.find((h) => h.kind === 'dca');
    if (dcaHist) {
      expect(dcaHist.amountText).toContain('SOL');
    }

    // 11. SSE /v1/stream (real HTTP connection, immediate hello + live trade event, clean close)
    const baseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const controller = new AbortController();
    const sseRes = await fetch(`${baseUrl}/v1/stream`, { signal: controller.signal });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    const firstChunk = await reader.read();
    const helloText = decoder.decode(firstChunk.value);
    expect(helloText).toContain('event: hello');
    expect(helloText).toContain('id: ');
    expect(helloText).toContain('"ok":true');

    // Emit a new live trade via a subsequent pollOnce
    const t3 = nowSec - 5;
    const tradeLog3 = encodeEventLog('juiceAmm', 'TradeEvent', {
      pool: pool1,
      trader,
      is_buy: true,
      base_amount: bn(10_000_000_000n),
      quote_amount: bn(120_000_000n),
      lp_fee: bn(240_000n),
      protocol_fee: bn(60_000n),
      creator_fee: bn(60_000n),
      base_reserve: bn(900_000_000_000n),
      quote_reserve: bn(10_970_000_000n),
      timestamp: bn(t3),
    });
    fixture.slot = 123_457;
    fixture.signatures.set(PROGRAM_IDS.juiceAmm.toBase58(), [
      { signature: 'sig-trade-3', slot: 123_457, err: null, blockTime: t3 },
      ...(fixture.signatures.get(PROGRAM_IDS.juiceAmm.toBase58()) ?? []),
    ]);
    fixture.transactions.set('sig-trade-3', {
      slot: 123_457,
      blockTime: t3,
      meta: { err: null, logMessages: [tradeLog3] },
    });

    await indexer.pollOnce();

    let accumulated = '';
    for (let i = 0; i < 5; i++) {
      const next = await reader.read();
      if (next.done) break;
      accumulated += decoder.decode(next.value);
      if (accumulated.includes('event: trade') && accumulated.includes('event: stats')) {
        break;
      }
    }
    expect(accumulated).toContain('event: trade');
    expect(accumulated).toContain('sig-trade-3');
    expect(accumulated).toContain('event: stats');

    controller.abort();
    await reader.cancel().catch(() => {});
  });
});
