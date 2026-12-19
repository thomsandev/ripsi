import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ACCOUNT_CODERS,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  INSTRUCTION_CODERS,
  NATIVE_MINT,
  PROGRAM_IDS,
  deriveAmmConfigPda,
  deriveAta,
  deriveBandAuthPda,
  deriveBandConfigPda,
  deriveBandEscrows,
  deriveBandObsPda,
  deriveBandPositionPda,
  deriveDcaConfigPda,
  deriveDcaInputEscrowPda,
  deriveDcaPlanPda,
  deriveLpMintPda,
  derivePoolPda,
} from '@juice-clone/sdk';
import { type Connection, Keypair, PublicKey } from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';
import { loadKeeperKeypair, runKeeperCycle } from '../index.js';
import type { KeeperLogger } from '../types.js';

class BorshWriter {
  private parts: Buffer[] = [];

  push(buf: Buffer | Uint8Array): this {
    this.parts.push(Buffer.from(buf));
    return this;
  }

  pubkey(pk: PublicKey): this {
    return this.push(pk.toBuffer());
  }

  bool(v: boolean): this {
    const b = Buffer.alloc(1);
    b.writeUInt8(v ? 1 : 0, 0);
    return this.push(b);
  }

  u8(v: number): this {
    const b = Buffer.alloc(1);
    b.writeUInt8(v, 0);
    return this.push(b);
  }

  u16(v: number): this {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v, 0);
    return this.push(b);
  }

  u32(v: number): this {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v, 0);
    return this.push(b);
  }

  u64(v: bigint | number): this {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(v), 0);
    return this.push(b);
  }

  i64(v: bigint | number): this {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(BigInt(v), 0);
    return this.push(b);
  }

  finish(): Buffer {
    return Buffer.concat(this.parts);
  }
}

function encodeAmmGlobalConfig(p: {
  admin: PublicKey;
  protocolFeeRecipient: PublicKey;
  lpFeeBps: number;
  protocolFeeBps: number;
  creatorFeeBps: number;
}): Buffer {
  return new BorshWriter()
    .push(ACCOUNT_CODERS.juiceAmm.accountDiscriminator('GlobalConfig'))
    .pubkey(p.admin)
    .pubkey(p.protocolFeeRecipient)
    .u16(p.lpFeeBps)
    .u16(p.protocolFeeBps)
    .u16(p.creatorFeeBps)
    .u8(255)
    .finish();
}

function encodePool(p: {
  index: number;
  creator: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  lpMint: PublicKey;
  poolBaseTokenAccount: PublicKey;
  poolQuoteTokenAccount: PublicKey;
  baseReserve: bigint;
  quoteReserve: bigint;
  lpSupply: bigint;
  createdAt?: bigint;
}): Buffer {
  return new BorshWriter()
    .push(ACCOUNT_CODERS.juiceAmm.accountDiscriminator('Pool'))
    .u16(p.index)
    .pubkey(p.creator)
    .pubkey(p.baseMint)
    .pubkey(p.quoteMint)
    .pubkey(p.lpMint)
    .pubkey(p.poolBaseTokenAccount)
    .pubkey(p.poolQuoteTokenAccount)
    .u64(p.baseReserve)
    .u64(p.quoteReserve)
    .u64(p.lpSupply)
    .i64(p.createdAt ?? 1_700_000_000n)
    .u8(255)
    .u8(254)
    .finish();
}

function encodeBandConfig(p: {
  admin: PublicKey;
  keeper: PublicKey;
  treasury: PublicKey;
  paused?: boolean;
  minRealQuote?: bigint;
  minGapSecs?: bigint;
  feeEntryLamports?: bigint;
  feeExitLamports?: bigint;
  closeRewardLamports?: bigint;
}): Buffer {
  return new BorshWriter()
    .push(ACCOUNT_CODERS.juiceBand.accountDiscriminator('BandConfig'))
    .pubkey(p.admin)
    .pubkey(p.keeper)
    .pubkey(p.treasury)
    .bool(p.paused ?? false)
    .u64(100_000_000n)
    .u64(10_000_000_000n)
    .u64(50_000_000_000n)
    .u64(500_000_000_000n)
    .u64(0n)
    .u64(p.minRealQuote ?? 500_000_000n)
    .i64(p.minGapSecs ?? 1_800n)
    .i64(90n * 86_400n)
    .u64(p.feeEntryLamports ?? 1_000_000n)
    .u64(p.feeExitLamports ?? 1_000_000n)
    .u64(p.closeRewardLamports ?? 500_000n)
    .u16(20)
    .u8(255)
    .finish();
}

function encodeBandObs(
  pool: PublicKey,
  entries: Array<{ ts: bigint; baseReserve: bigint; quoteReserve: bigint }>,
): Buffer {
  const w = new BorshWriter()
    .push(ACCOUNT_CODERS.juiceBand.accountDiscriminator('BandObs'))
    .pubkey(pool)
    .u8(Math.min(entries.length, 16))
    .u8(entries.length % 16)
    .u8(255);

  for (let i = 0; i < 16; i += 1) {
    const e = entries[i] ?? { ts: 0n, baseReserve: 0n, quoteReserve: 0n };
    w.i64(e.ts).u64(e.baseReserve).u64(e.quoteReserve);
  }
  return w.finish();
}

function encodeBandPosition(p: {
  owner: PublicKey;
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  lpMint: PublicKey;
  nonce?: bigint;
  status: number;
  active?: boolean;
  depositLamports?: bigint;
  lowerBps?: number;
  upperBps?: number;
  hysteresisBps?: number;
  trailing?: boolean;
  withdrawBps?: number;
  waitMode?: number;
  minGapSecs?: bigint;
  maxReentriesPerDay?: number;
  maxCostBps?: number;
  centreBase: bigint;
  centreQuote: bigint;
  feeBudget?: bigint;
  feePaid?: bigint;
  reentries?: number;
  exits?: number;
  lastActionAt?: bigint;
  reentryTimes?: bigint[];
  createdAt?: bigint;
  expiresAt?: bigint;
}): Buffer {
  const w = new BorshWriter()
    .push(ACCOUNT_CODERS.juiceBand.accountDiscriminator('Position'))
    .pubkey(p.owner)
    .pubkey(p.pool)
    .pubkey(p.baseMint)
    .pubkey(p.quoteMint)
    .pubkey(p.lpMint)
    .u64(p.nonce ?? 1n)
    .u8(p.status)
    .bool(p.active ?? true)
    .u64(p.depositLamports ?? 1_000_000_000n)
    .u16(p.lowerBps ?? 1_000)
    .u16(p.upperBps ?? 1_000)
    .u16(p.hysteresisBps ?? 200)
    .bool(p.trailing ?? false)
    .u16(p.withdrawBps ?? 10_000)
    .u8(p.waitMode ?? 1)
    .i64(p.minGapSecs ?? 1_800n)
    .u8(p.maxReentriesPerDay ?? 3)
    .u16(p.maxCostBps ?? 150)
    .u64(p.centreBase)
    .u64(p.centreQuote)
    .u64(p.feeBudget ?? 10_000_000n)
    .u64(p.feePaid ?? 0n)
    .u32(p.reentries ?? 0)
    .u32(p.exits ?? 0)
    .i64(p.lastActionAt ?? 0n);

  const times = p.reentryTimes ?? [];
  for (let i = 0; i < 6; i += 1) {
    w.i64(times[i] ?? 0n);
  }

  return w
    .i64(p.createdAt ?? 1_700_000_000n)
    .i64(p.expiresAt ?? 1_700_100_000n)
    .u8(255)
    .u8(254)
    .finish();
}

function encodeDcaConfig(p: {
  admin: PublicKey;
  keeper: PublicKey;
  treasury: PublicKey;
  paused?: boolean;
  keeperFeeLamports?: bigint;
}): Buffer {
  return new BorshWriter()
    .push(ACCOUNT_CODERS.juiceDca.accountDiscriminator('DcaConfig'))
    .pubkey(p.admin)
    .pubkey(p.keeper)
    .pubkey(p.treasury)
    .bool(p.paused ?? false)
    .i64(60n)
    .i64(30n * 86_400n)
    .u64(p.keeperFeeLamports ?? 500_000n)
    .u16(10)
    .u64(10_000_000n)
    .u64(10_000_000_000n)
    .u64(50_000_000_000n)
    .u64(100_000_000_000n)
    .u64(1_000_000_000_000n)
    .u64(0n)
    .u8(255)
    .finish();
}

function encodeDcaPlan(p: {
  owner: PublicKey;
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  nonce?: bigint;
  side: 0 | 1;
  totalIn: bigint;
  spentIn?: bigint;
  fillsTotal: number;
  fillsDone: number;
  intervalSecs?: bigint;
  nextFillAt: bigint;
  expiresAt: bigint;
  maxCostBps?: number;
  limitNum?: bigint;
  limitDen?: bigint;
  status?: number;
}): Buffer {
  return new BorshWriter()
    .push(ACCOUNT_CODERS.juiceDca.accountDiscriminator('DcaPlan'))
    .pubkey(p.owner)
    .pubkey(p.pool)
    .pubkey(p.baseMint)
    .pubkey(p.quoteMint)
    .u64(p.nonce ?? 1n)
    .u8(p.side)
    .u64(p.totalIn)
    .u64(p.spentIn ?? 0n)
    .u64(0n)
    .u64(p.totalIn)
    .u16(p.fillsTotal)
    .u16(p.fillsDone)
    .i64(p.intervalSecs ?? 300n)
    .i64(1_700_000_000n)
    .i64(p.nextFillAt)
    .i64(p.expiresAt)
    .u16(p.maxCostBps ?? 150)
    .u64(p.limitNum ?? 0n)
    .u64(p.limitDen ?? 0n)
    .u64(BigInt(p.fillsTotal) * 500_000n)
    .u64(BigInt(p.fillsDone) * 500_000n)
    .u8(p.status ?? 0)
    .i64(1_700_000_000n)
    .i64(0n)
    .u8(255)
    .u8(254)
    .finish();
}

function encodeSplTokenAccount(mint: PublicKey, owner: PublicKey, amount: bigint): Buffer {
  const buf = Buffer.alloc(165);
  mint.toBuffer().copy(buf, 0);
  owner.toBuffer().copy(buf, 32);
  buf.writeBigUInt64LE(amount, 64);
  buf.writeUInt8(1, 108); // AccountState::Initialized
  return buf;
}

interface MockAccountEntry {
  data: Buffer;
  lamports?: number;
  owner?: PublicKey;
}

function createMockConnection(
  accounts: Map<string, MockAccountEntry>,
  options?: {
    onGetProgramAccounts?: (programId: PublicKey) => void;
  },
): Connection {
  return {
    getAccountInfo: vi.fn(async (pubkey: PublicKey) => {
      const entry = accounts.get(pubkey.toBase58());
      if (!entry) return null;
      return {
        data: entry.data,
        executable: false,
        lamports: entry.lamports ?? 10_000_000,
        owner: entry.owner ?? PublicKey.default,
      };
    }),
    getProgramAccounts: vi.fn(async (programId: PublicKey, config?: { filters?: Array<{ memcmp?: { offset: number; bytes: string } }> }) => {
      options?.onGetProgramAccounts?.(programId);
      const out: Array<{ pubkey: PublicKey; account: { data: Buffer; lamports: number } }> = [];
      const discriminator = config?.filters?.[0]?.memcmp
        ? ACCOUNT_CODERS.juiceBand.accountDiscriminator('Position')
        : null;
      void discriminator;

      // Filter by matching memcmp discriminator bytes if provided
      const filterBytes = config?.filters?.[0]?.memcmp?.bytes;
      for (const [key, entry] of accounts.entries()) {
        if (entry.owner && !entry.owner.equals(programId)) {
          continue;
        }
        if (filterBytes) {
          const expected =
            programId.equals(PROGRAM_IDS.juiceBand)
              ? ACCOUNT_CODERS.juiceBand.accountDiscriminator('Position')
              : ACCOUNT_CODERS.juiceDca.accountDiscriminator('DcaPlan');
          if (!entry.data.subarray(0, 8).equals(expected)) {
            continue;
          }
        }
        out.push({
          pubkey: new PublicKey(key),
          account: {
            data: entry.data,
            lamports: entry.lamports ?? 10_000_000,
          },
        });
      }
      return out;
    }),
    getMinimumBalanceForRentExemption: vi.fn(async () => 890_880),
  } as unknown as Connection;
}

function createSilentLogger(): KeeperLogger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
}

describe('services/keeper', () => {
  const admin = Keypair.generate().publicKey;
  const keeper = Keypair.generate();
  const treasury = Keypair.generate().publicKey;
  const protocolFeeRecipient = Keypair.generate().publicKey;
  const poolCreator = Keypair.generate().publicKey;
  const owner = Keypair.generate().publicKey;
  const baseMint = Keypair.generate().publicKey;
  const quoteMint = NATIVE_MINT;

  const pool = derivePoolPda(0, poolCreator, baseMint, quoteMint);
  const lpMint = deriveLpMintPda(pool);
  const poolBaseTokenAccount = deriveAta(baseMint, pool, true);
  const poolQuoteTokenAccount = deriveAta(quoteMint, pool, true);

  function seedBaseConfigs(accounts: Map<string, MockAccountEntry>, paused = false) {
    accounts.set(deriveAmmConfigPda().toBase58(), {
      owner: PROGRAM_IDS.juiceAmm,
      data: encodeAmmGlobalConfig({
        admin,
        protocolFeeRecipient,
        lpFeeBps: 20,
        protocolFeeBps: 5,
        creatorFeeBps: 5,
      }),
    });
    accounts.set(deriveBandConfigPda().toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandConfig({
        admin,
        keeper: keeper.publicKey,
        treasury,
        paused,
        minRealQuote: 500_000_000n,
        minGapSecs: 1_800n,
      }),
    });
    accounts.set(deriveDcaConfigPda().toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaConfig({
        admin,
        keeper: keeper.publicKey,
        treasury,
        paused,
      }),
    });
  }

  it('handles empty RPC state cleanly with zero errors', async () => {
    const accounts = new Map<string, MockAccountEntry>();
    const connection = createMockConnection(accounts);
    const result = await runKeeperCycle({
      connection,
      keeper,
      dryRun: false,
      nowTs: 1_700_005_000,
      logger: createSilentLogger(),
    });

    expect(result.observationsRecorded).toHaveLength(0);
    expect(result.bandActions).toHaveLength(0);
    expect(result.dcaActions).toHaveLength(0);
    expect(result.errors).toHaveLength(0);
  });

  it('records stale Band observation and executes enter_band with idempotent fee ATAs', async () => {
    const accounts = new Map<string, MockAccountEntry>();
    seedBaseConfigs(accounts);

    const nowTs = 1_700_010_000;
    accounts.set(pool.toBase58(), {
      owner: PROGRAM_IDS.juiceAmm,
      data: encodePool({
        index: 0,
        creator: poolCreator,
        baseMint,
        quoteMint,
        lpMint,
        poolBaseTokenAccount,
        poolQuoteTokenAccount,
        baseReserve: 1_000_000_000n,
        quoteReserve: 2_000_000_000n,
        lpSupply: 1_414_213_562n,
      }),
    });

    // Stale observation (600s old >= 300s threshold)
    accounts.set(deriveBandObsPda(pool).toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandObs(pool, [
        {
          ts: BigInt(nowTs - 600),
          baseReserve: 1_000_000_000n,
          quoteReserve: 2_000_000_000n,
        },
      ]),
    });

    const posPda = deriveBandPositionPda(owner, 1n);
    const authPda = deriveBandAuthPda(posPda);
    accounts.set(posPda.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 1n,
        status: 0,
        active: true,
        centreBase: 1_000_000_000n,
        centreQuote: 2_000_000_000n,
        feeBudget: 10_000_000n,
        feePaid: 0n,
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });
    accounts.set(authPda.toBase58(), {
      data: Buffer.alloc(0),
      lamports: 10_890_880,
    });

    const sentTxs: string[] = [];
    const sendTransaction = vi.fn(async () => {
      const sig = `sig-${sentTxs.length + 1}`;
      sentTxs.push(sig);
      return sig;
    });

    const result = await runKeeperCycle({
      connection: createMockConnection(accounts),
      keeper,
      dryRun: false,
      nowTs,
      obsStaleSecs: 300,
      logger: createSilentLogger(),
      sendTransaction,
    });

    expect(result.errors).toHaveLength(0);
    expect(result.observationsRecorded).toHaveLength(1);
    expect(result.observationsRecorded[0]?.kind).toBe('record_observation');
    expect(result.bandActions).toHaveLength(1);
    expect(result.bandActions[0]?.kind).toBe('enter_band');
    expect(result.bandActions[0]?.signature).toBe('sig-2');
    expect(sendTransaction).toHaveBeenCalledTimes(2);

    // Verify enter_band tx prepends 2 idempotent fee ATAs + enter_band ix
    const enterTx = result.bandActions[0]!.tx;
    expect(enterTx.instructions).toHaveLength(3);
    expect(enterTx.instructions[0]!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    expect(enterTx.instructions[1]!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    const decodedIx = INSTRUCTION_CODERS.juiceBand.decode(enterTx.instructions[2]!.data);
    expect(decodedIx?.name).toBe('enter_band');
  });

  it('respects enter_band guards (gap, daily reentry cap, reentry zone, fee budget, min_real_quote)', async () => {
    const accounts = new Map<string, MockAccountEntry>();
    seedBaseConfigs(accounts);

    const nowTs = 1_700_020_000;
    accounts.set(pool.toBase58(), {
      owner: PROGRAM_IDS.juiceAmm,
      data: encodePool({
        index: 0,
        creator: poolCreator,
        baseMint,
        quoteMint,
        lpMint,
        poolBaseTokenAccount,
        poolQuoteTokenAccount,
        baseReserve: 1_000_000_000n,
        quoteReserve: 2_000_000_000n,
        lpSupply: 1_414_213_562n,
      }),
    });
    // Fresh observation so no record_observation tx
    accounts.set(deriveBandObsPda(pool).toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandObs(pool, [
        { ts: BigInt(nowTs - 10), baseReserve: 1_000_000_000n, quoteReserve: 2_000_000_000n },
      ]),
    });

    // 1. Blocked by min_gap_secs
    accounts.set(deriveBandPositionPda(owner, 10n).toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 10n,
        status: 2,
        centreBase: 1_000_000_000n,
        centreQuote: 2_000_000_000n,
        lastActionAt: BigInt(nowTs - 600),
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });

    // 2. Blocked by daily reentry cap (2 of 2 used today)
    accounts.set(deriveBandPositionPda(owner, 11n).toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 11n,
        status: 2,
        centreBase: 1_000_000_000n,
        centreQuote: 2_000_000_000n,
        maxReentriesPerDay: 2,
        reentryTimes: [BigInt(nowTs - 4_000), BigInt(nowTs - 8_000)],
        lastActionAt: BigInt(nowTs - 3_600),
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });

    // 3. Blocked by outside reentry zone (centre quote 1_000_000_000 vs spot 2_000_000_000 = +100% > +8%)
    accounts.set(deriveBandPositionPda(owner, 12n).toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 12n,
        status: 2,
        centreBase: 1_000_000_000n,
        centreQuote: 1_000_000_000n,
        lastActionAt: BigInt(nowTs - 3_600),
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });

    // 4. Blocked by insufficient fee budget
    accounts.set(deriveBandPositionPda(owner, 13n).toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 13n,
        status: 0,
        centreBase: 1_000_000_000n,
        centreQuote: 2_000_000_000n,
        feeBudget: 3_000_000n,
        feePaid: 2_000_000n, // only 1_000_000 left < entry+exit+close = 2_500_000
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });

    // 5. Eligible re-entry (status == 2, inside reentry zone, gap met, cap ok, budget ok)
    const eligiblePda = deriveBandPositionPda(owner, 14n);
    accounts.set(eligiblePda.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 14n,
        status: 2,
        centreBase: 1_000_000_000n,
        centreQuote: 2_000_000_000n,
        maxReentriesPerDay: 3,
        reentryTimes: [BigInt(nowTs - 90_000)], // > 24h ago
        lastActionAt: BigInt(nowTs - 2_000),
        feeBudget: 10_000_000n,
        feePaid: 2_000_000n,
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });
    accounts.set(deriveBandAuthPda(eligiblePda).toBase58(), {
      data: Buffer.alloc(0),
      lamports: 8_890_880,
    });

    const result = await runKeeperCycle({
      connection: createMockConnection(accounts),
      keeper: null, // dryRun mode without signer
      dryRun: true,
      nowTs,
      logger: createSilentLogger(),
    });

    expect(result.errors).toHaveLength(0);
    expect(result.observationsRecorded).toHaveLength(0);
    expect(result.bandActions).toHaveLength(1);
    expect(result.bandActions[0]?.kind).toBe('enter_band');
    expect(result.bandActions[0]?.position).toBe(eligiblePda.toBase58());
    expect(result.bandActions[0]?.dryRun).toBe(true);
    expect(result.bandActions[0]?.signature).toBeUndefined();
  });

  it('triggers exit_band on price breach, low pool liquidity, and expiry regardless of min_gap_secs', async () => {
    const accounts = new Map<string, MockAccountEntry>();
    seedBaseConfigs(accounts);

    const nowTs = 1_700_030_000;
    // Pool price = 2.5 quote/base; minRealQuote = 500_000_000
    accounts.set(pool.toBase58(), {
      owner: PROGRAM_IDS.juiceAmm,
      data: encodePool({
        index: 0,
        creator: poolCreator,
        baseMint,
        quoteMint,
        lpMint,
        poolBaseTokenAccount,
        poolQuoteTokenAccount,
        baseReserve: 1_000_000_000n,
        quoteReserve: 2_500_000_000n,
        lpSupply: 1_581_138_830n,
      }),
    });
    accounts.set(deriveBandObsPda(pool).toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandObs(pool, [
        { ts: BigInt(nowTs - 15), baseReserve: 1_000_000_000n, quoteReserve: 2_500_000_000n },
      ]),
    });

    // Position A: status == 1, centre = 2.0, exitAbove = 2.0 * 1.12 = 2.24 -> 2.5 > 2.24 breached!
    // Even though lastActionAt = nowTs - 10 (inside min_gap_secs), exit_band MUST trigger.
    const posA = deriveBandPositionPda(owner, 21n);
    accounts.set(posA.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 21n,
        status: 1,
        centreBase: 1_000_000_000n,
        centreQuote: 2_000_000_000n,
        lowerBps: 1_000,
        upperBps: 1_000,
        hysteresisBps: 200,
        lastActionAt: BigInt(nowTs - 10),
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });
    accounts.set(deriveBandEscrows(posA).lpEscrow.toBase58(), {
      data: encodeSplTokenAccount(lpMint, deriveBandAuthPda(posA), 100_000_000n),
    });

    // Position B: status == 1, price in-band (centre 2.5), but expired!
    const posB = deriveBandPositionPda(owner, 22n);
    accounts.set(posB.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 22n,
        status: 1,
        centreBase: 1_000_000_000n,
        centreQuote: 2_500_000_000n,
        expiresAt: BigInt(nowTs), // now >= expiresAt
      }),
    });
    accounts.set(deriveBandEscrows(posB).lpEscrow.toBase58(), {
      data: encodeSplTokenAccount(lpMint, deriveBandAuthPda(posB), 50_000_000n),
    });

    // Position C: status == 1, price in-band and not expired, should stay in band
    const posC = deriveBandPositionPda(owner, 23n);
    accounts.set(posC.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 23n,
        status: 1,
        centreBase: 1_000_000_000n,
        centreQuote: 2_500_000_000n,
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });

    const sendTransaction = vi.fn(async () => 'exit-sig');
    const result = await runKeeperCycle({
      connection: createMockConnection(accounts),
      keeper,
      dryRun: false,
      nowTs,
      logger: createSilentLogger(),
      sendTransaction,
    });

    expect(result.errors).toHaveLength(0);
    expect(result.bandActions).toHaveLength(2);
    expect(result.bandActions.map((a) => a.position)).toEqual([
      posA.toBase58(),
      posB.toBase58(),
    ]);
    for (const action of result.bandActions) {
      expect(action.kind).toBe('exit_band');
      expect(action.tx.instructions).toHaveLength(3);
      expect(action.tx.instructions[0]!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
      expect(action.tx.instructions[1]!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
      expect(INSTRUCTION_CODERS.juiceBand.decode(action.tx.instructions[2]!.data)?.name).toBe(
        'exit_band',
      );
    }

    // Also verify low liquidity trigger (< minRealQuote)
    accounts.set(pool.toBase58(), {
      owner: PROGRAM_IDS.juiceAmm,
      data: encodePool({
        index: 0,
        creator: poolCreator,
        baseMint,
        quoteMint,
        lpMint,
        poolBaseTokenAccount,
        poolQuoteTokenAccount,
        baseReserve: 100_000_000n,
        quoteReserve: 250_000_000n, // < 500_000_000 minRealQuote
        lpSupply: 158_113_883n,
      }),
    });
    const lowLiqResult = await runKeeperCycle({
      connection: createMockConnection(accounts),
      keeper,
      dryRun: true,
      nowTs,
      logger: createSilentLogger(),
    });
    expect(lowLiqResult.bandActions.some((a) => a.position === posC.toBase58())).toBe(true);
  });

  it('executes eligible DCA buy and sell slices and enforces schedule, limit, and maxCostBps', async () => {
    const accounts = new Map<string, MockAccountEntry>();
    seedBaseConfigs(accounts);

    const nowTs = 1_700_040_000;
    // Deep pool so small slice has ~30bps fee overhead (< 150bps maxCostBps)
    accounts.set(pool.toBase58(), {
      owner: PROGRAM_IDS.juiceAmm,
      data: encodePool({
        index: 0,
        creator: poolCreator,
        baseMint,
        quoteMint,
        lpMint,
        poolBaseTokenAccount,
        poolQuoteTokenAccount,
        baseReserve: 1_000_000_000_000n,
        quoteReserve: 2_000_000_000_000n, // price = 2.0 quote/base
        lpSupply: 1_414_213_562_373n,
      }),
    });

    // 1. Eligible BUY plan (side=0, limit 2.1 >= 2.0)
    const buyPlan = deriveDcaPlanPda(owner, 1n);
    accounts.set(buyPlan.toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaPlan({
        owner,
        pool,
        baseMint,
        quoteMint,
        nonce: 1n,
        side: 0,
        totalIn: 400_000_000n,
        fillsTotal: 4,
        fillsDone: 0,
        nextFillAt: BigInt(nowTs - 5),
        expiresAt: BigInt(nowTs + 3_600),
        maxCostBps: 150,
        limitNum: 21n,
        limitDen: 10n,
      }),
    });
    accounts.set(deriveDcaInputEscrowPda(buyPlan).toBase58(), {
      data: encodeSplTokenAccount(quoteMint, owner, 400_000_000n),
    });

    // 2. Eligible SELL plan (side=1, limit 1.9 <= 2.0)
    const sellPlan = deriveDcaPlanPda(owner, 2n);
    accounts.set(sellPlan.toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaPlan({
        owner,
        pool,
        baseMint,
        quoteMint,
        nonce: 2n,
        side: 1,
        totalIn: 200_000_000n,
        fillsTotal: 2,
        fillsDone: 1,
        nextFillAt: BigInt(nowTs),
        expiresAt: BigInt(nowTs + 3_600),
        maxCostBps: 150,
        limitNum: 19n,
        limitDen: 10n,
      }),
    });
    accounts.set(deriveDcaInputEscrowPda(sellPlan).toBase58(), {
      data: encodeSplTokenAccount(baseMint, owner, 100_000_000n),
    });

    // 3. Blocked by future nextFillAt
    const futurePlan = deriveDcaPlanPda(owner, 3n);
    accounts.set(futurePlan.toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaPlan({
        owner,
        pool,
        baseMint,
        quoteMint,
        nonce: 3n,
        side: 0,
        totalIn: 200_000_000n,
        fillsTotal: 2,
        fillsDone: 0,
        nextFillAt: BigInt(nowTs + 60),
        expiresAt: BigInt(nowTs + 3_600),
      }),
    });

    // 4. Blocked by price limit (buy limit 1.5 < spot 2.0)
    const limitBlockedPlan = deriveDcaPlanPda(owner, 4n);
    accounts.set(limitBlockedPlan.toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaPlan({
        owner,
        pool,
        baseMint,
        quoteMint,
        nonce: 4n,
        side: 0,
        totalIn: 200_000_000n,
        fillsTotal: 2,
        fillsDone: 0,
        nextFillAt: BigInt(nowTs - 10),
        expiresAt: BigInt(nowTs + 3_600),
        limitNum: 15n,
        limitDen: 10n,
      }),
    });

    // 5. Blocked by maxCostBps (huge slice causes high price impact > 50 bps)
    const costBlockedPlan = deriveDcaPlanPda(owner, 5n);
    accounts.set(costBlockedPlan.toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaPlan({
        owner,
        pool,
        baseMint,
        quoteMint,
        nonce: 5n,
        side: 0,
        totalIn: 200_000_000_000n,
        fillsTotal: 2,
        fillsDone: 0,
        nextFillAt: BigInt(nowTs - 10),
        expiresAt: BigInt(nowTs + 3_600),
        maxCostBps: 50,
      }),
    });
    accounts.set(deriveDcaInputEscrowPda(costBlockedPlan).toBase58(), {
      data: encodeSplTokenAccount(quoteMint, owner, 200_000_000_000n),
    });

    const sendTransaction = vi.fn(async () => 'dca-sig');
    const result = await runKeeperCycle({
      connection: createMockConnection(accounts),
      keeper,
      dryRun: false,
      nowTs,
      logger: createSilentLogger(),
      sendTransaction,
    });

    expect(result.errors).toHaveLength(0);
    expect(result.dcaActions).toHaveLength(2);
    expect(result.dcaActions[0]?.plan).toBe(buyPlan.toBase58());
    expect(result.dcaActions[0]?.sliceIn).toBe('100000000');
    expect(result.dcaActions[1]?.plan).toBe(sellPlan.toBase58());
    expect(result.dcaActions[1]?.sliceIn).toBe('100000000');

    for (const action of result.dcaActions) {
      expect(action.signature).toBe('dca-sig');
      // owner_out_token_account + protocol_fee_token_account + creator_fee_token_account + execute_slice = 4
      expect(action.tx.instructions).toHaveLength(4);
      expect(action.tx.instructions[0]!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
      expect(action.tx.instructions[1]!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
      expect(action.tx.instructions[2]!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
      const decoded = INSTRUCTION_CODERS.juiceDca.decode(action.tx.instructions[3]!.data);
      expect(decoded?.name).toBe('execute_slice');
    }
  });

  it('catches per-account and RPC errors cleanly without throwing uncaught exceptions', async () => {
    const accounts = new Map<string, MockAccountEntry>();
    seedBaseConfigs(accounts);

    const nowTs = 1_700_050_000;
    accounts.set(pool.toBase58(), {
      owner: PROGRAM_IDS.juiceAmm,
      data: encodePool({
        index: 0,
        creator: poolCreator,
        baseMint,
        quoteMint,
        lpMint,
        poolBaseTokenAccount,
        poolQuoteTokenAccount,
        baseReserve: 1_000_000_000_000n,
        quoteReserve: 2_000_000_000_000n,
        lpSupply: 1_414_213_562_373n,
      }),
    });

    // Corrupted Band Position buffer with valid discriminator
    const badPos = deriveBandPositionPda(owner, 99n);
    accounts.set(badPos.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: Buffer.concat([
        ACCOUNT_CODERS.juiceBand.accountDiscriminator('Position'),
        Buffer.from([1, 2, 3]),
      ]),
    });

    // Valid DCA plan whose sendTransaction rejects
    const failingPlan = deriveDcaPlanPda(owner, 77n);
    accounts.set(failingPlan.toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaPlan({
        owner,
        pool,
        baseMint,
        quoteMint,
        nonce: 77n,
        side: 0,
        totalIn: 200_000_000n,
        fillsTotal: 2,
        fillsDone: 0,
        nextFillAt: BigInt(nowTs - 1),
        expiresAt: BigInt(nowTs + 3_600),
      }),
    });
    accounts.set(deriveDcaInputEscrowPda(failingPlan).toBase58(), {
      data: encodeSplTokenAccount(quoteMint, owner, 200_000_000n),
    });

    const logger = createSilentLogger();
    const result = await runKeeperCycle({
      connection: createMockConnection(accounts),
      keeper,
      dryRun: false,
      nowTs,
      logger,
      sendTransaction: vi.fn(async () => {
        throw new Error('simulated RPC send failure');
      }),
    });

    expect(result.errors.length).toBe(2);
    expect(result.errors[0]?.scope).toBe('band_position');
    expect(result.errors[1]?.scope).toBe('dca_plan');
    expect(result.errors[1]?.message).toContain('simulated RPC send failure');

    // Top-level RPC failure on getProgramAccounts is also caught cleanly
    const throwingConnection = {
      getAccountInfo: vi.fn(async () => {
        throw new Error('RPC connection refused');
      }),
      getProgramAccounts: vi.fn(async () => {
        throw new Error('RPC connection refused');
      }),
      getMinimumBalanceForRentExemption: vi.fn(async () => 890_880),
    } as unknown as Connection;

    const rpcErrResult = await runKeeperCycle({
      connection: throwingConnection,
      keeper,
      dryRun: false,
      nowTs,
      logger,
    });
    expect(rpcErrResult.errors.length).toBeGreaterThanOrEqual(2);
  });

  it('loads keypair when present and allows missing keypair only in DRY_RUN', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'juice-keeper-test-'));
    try {
      const missingPath = path.join(tmpDir, 'missing.json');
      expect(loadKeeperKeypair(missingPath, true, createSilentLogger())).toBeNull();
      expect(() => loadKeeperKeypair(missingPath, false, createSilentLogger())).toThrow(
        /not found/,
      );

      const kp = Keypair.generate();
      const validPath = path.join(tmpDir, 'id.json');
      fs.writeFileSync(validPath, JSON.stringify(Array.from(kp.secretKey)), 'utf8');
      const loaded = loadKeeperKeypair(validPath, false, createSilentLogger());
      expect(loaded?.publicKey.equals(kp.publicKey)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('invalidates poolCache after exit_band and enter_band so runDcaPass reads fresh reserves', async () => {
    // 1) exit_band mutates pool reserves so a DCA buy plan becomes eligible under its price limit
    {
      const accounts = new Map<string, MockAccountEntry>();
      seedBaseConfigs(accounts);
      const nowTs = 1_700_060_000;

      accounts.set(pool.toBase58(), {
        owner: PROGRAM_IDS.juiceAmm,
        data: encodePool({
          index: 0,
          creator: poolCreator,
          baseMint,
          quoteMint,
          lpMint,
          poolBaseTokenAccount,
          poolQuoteTokenAccount,
          baseReserve: 1_000_000_000_000n,
          quoteReserve: 2_000_000_000_000n, // initial spot = 2.0
          lpSupply: 1_414_213_562_373n,
        }),
      });
      accounts.set(deriveBandObsPda(pool).toBase58(), {
        owner: PROGRAM_IDS.juiceBand,
        data: encodeBandObs(pool, [
          { ts: BigInt(nowTs - 10), baseReserve: 1_000_000_000_000n, quoteReserve: 2_000_000_000_000n },
        ]),
      });

      const posPda = deriveBandPositionPda(owner, 51n);
      accounts.set(posPda.toBase58(), {
        owner: PROGRAM_IDS.juiceBand,
        data: encodeBandPosition({
          owner,
          pool,
          baseMint,
          quoteMint,
          lpMint,
          nonce: 51n,
          status: 1,
          centreBase: 1_000_000_000_000n,
          centreQuote: 2_000_000_000_000n,
          expiresAt: BigInt(nowTs), // expired -> triggers exit_band
        }),
      });
      accounts.set(deriveBandEscrows(posPda).lpEscrow.toBase58(), {
        data: encodeSplTokenAccount(lpMint, deriveBandAuthPda(posPda), 100_000_000n),
      });

      // DCA buy plan with limit 1.8: blocked at initial 2.0, eligible after exit_band updates spot to 1.5
      const buyPlan = deriveDcaPlanPda(owner, 51n);
      accounts.set(buyPlan.toBase58(), {
        owner: PROGRAM_IDS.juiceDca,
        data: encodeDcaPlan({
          owner,
          pool,
          baseMint,
          quoteMint,
          nonce: 51n,
          side: 0,
          totalIn: 200_000_000n,
          fillsTotal: 2,
          fillsDone: 0,
          nextFillAt: BigInt(nowTs - 5),
          expiresAt: BigInt(nowTs + 3_600),
          limitNum: 18n,
          limitDen: 10n,
        }),
      });
      accounts.set(deriveDcaInputEscrowPda(buyPlan).toBase58(), {
        data: encodeSplTokenAccount(quoteMint, owner, 200_000_000n),
      });

      const connection = createMockConnection(accounts);
      const sendTransaction = vi.fn(async (_conn, tx) => {
        const ix = tx.instructions.at(-1);
        const decodedBand = ix ? INSTRUCTION_CODERS.juiceBand.decode(ix.data) : null;
        if (decodedBand?.name === 'exit_band') {
          accounts.set(pool.toBase58(), {
            owner: PROGRAM_IDS.juiceAmm,
            data: encodePool({
              index: 0,
              creator: poolCreator,
              baseMint,
              quoteMint,
              lpMint,
              poolBaseTokenAccount,
              poolQuoteTokenAccount,
              baseReserve: 1_000_000_000_000n,
              quoteReserve: 1_500_000_000_000n, // post-exit spot = 1.5 <= 1.8
              lpSupply: 1_224_744_871_391n,
            }),
          });
        }
        return 'tx-sig';
      });

      const result = await runKeeperCycle({
        connection,
        keeper,
        dryRun: false,
        nowTs,
        logger: createSilentLogger(),
        sendTransaction,
      });

      expect(result.errors).toHaveLength(0);
      expect(result.bandActions).toHaveLength(1);
      expect(result.bandActions[0]?.kind).toBe('exit_band');
      expect(result.dcaActions).toHaveLength(1);
      expect(result.dcaActions[0]?.plan).toBe(buyPlan.toBase58());

      const poolFetchCount = (connection.getAccountInfo as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([pk]) => (pk as PublicKey).equals(pool),
      ).length;
      expect(poolFetchCount).toBe(2);
    }

    // 2) enter_band mutates pool reserves so runDcaPass quotes against fresh post-entry reserves
    {
      const accounts = new Map<string, MockAccountEntry>();
      seedBaseConfigs(accounts);
      const nowTs = 1_700_065_000;

      accounts.set(pool.toBase58(), {
        owner: PROGRAM_IDS.juiceAmm,
        data: encodePool({
          index: 0,
          creator: poolCreator,
          baseMint,
          quoteMint,
          lpMint,
          poolBaseTokenAccount,
          poolQuoteTokenAccount,
          baseReserve: 1_000_000_000_000n,
          quoteReserve: 2_000_000_000_000n, // initial spot = 2.0
          lpSupply: 1_414_213_562_373n,
        }),
      });
      accounts.set(deriveBandObsPda(pool).toBase58(), {
        owner: PROGRAM_IDS.juiceBand,
        data: encodeBandObs(pool, [
          { ts: BigInt(nowTs - 10), baseReserve: 1_000_000_000_000n, quoteReserve: 2_000_000_000_000n },
        ]),
      });

      const posPda = deriveBandPositionPda(owner, 52n);
      accounts.set(posPda.toBase58(), {
        owner: PROGRAM_IDS.juiceBand,
        data: encodeBandPosition({
          owner,
          pool,
          baseMint,
          quoteMint,
          lpMint,
          nonce: 52n,
          status: 0,
          active: true,
          centreBase: 1_000_000_000_000n,
          centreQuote: 2_000_000_000_000n,
          expiresAt: BigInt(nowTs + 86_400),
        }),
      });
      accounts.set(deriveBandAuthPda(posPda).toBase58(), {
        data: Buffer.alloc(0),
        lamports: 10_890_880,
      });

      const buyPlan = deriveDcaPlanPda(owner, 52n);
      accounts.set(buyPlan.toBase58(), {
        owner: PROGRAM_IDS.juiceDca,
        data: encodeDcaPlan({
          owner,
          pool,
          baseMint,
          quoteMint,
          nonce: 52n,
          side: 0,
          totalIn: 200_000_000n,
          fillsTotal: 2,
          fillsDone: 0,
          nextFillAt: BigInt(nowTs - 5),
          expiresAt: BigInt(nowTs + 3_600),
        }),
      });
      accounts.set(deriveDcaInputEscrowPda(buyPlan).toBase58(), {
        data: encodeSplTokenAccount(quoteMint, owner, 200_000_000n),
      });

      const connection = createMockConnection(accounts);
      const sendTransaction = vi.fn(async (_conn, tx) => {
        const ix = tx.instructions.at(-1);
        const decodedBand = ix ? INSTRUCTION_CODERS.juiceBand.decode(ix.data) : null;
        if (decodedBand?.name === 'enter_band') {
          accounts.set(pool.toBase58(), {
            owner: PROGRAM_IDS.juiceAmm,
            data: encodePool({
              index: 0,
              creator: poolCreator,
              baseMint,
              quoteMint,
              lpMint,
              poolBaseTokenAccount,
              poolQuoteTokenAccount,
              baseReserve: 1_000_000_000_000n,
              quoteReserve: 3_000_000_000_000n, // post-entry spot = 3.0
              lpSupply: 1_732_050_807_568n,
            }),
          });
        }
        return 'tx-sig';
      });

      const result = await runKeeperCycle({
        connection,
        keeper,
        dryRun: false,
        nowTs,
        logger: createSilentLogger(),
        sendTransaction,
      });

      expect(result.errors).toHaveLength(0);
      expect(result.bandActions).toHaveLength(1);
      expect(result.bandActions[0]?.kind).toBe('enter_band');
      expect(result.dcaActions).toHaveLength(1);
      // At spot 3.0, 100_000_000 quote yields ~33.2M base (minOutGuard ~32.9M),
      // whereas stale spot 2.0 would quote ~49.3M.
      expect(BigInt(result.dcaActions[0]!.minOutGuard)).toBeLessThan(35_000_000n);

      const poolFetchCount = (connection.getAccountInfo as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([pk]) => (pk as PublicKey).equals(pool),
      ).length;
      expect(poolFetchCount).toBe(2);
    }
  });

  it('keeps poolCache in dryRun mode and invalidates between sequential DCA slices on the same pool', async () => {
    // 1) dryRun=true shares cached pool entry across Band and DCA passes
    {
      const accounts = new Map<string, MockAccountEntry>();
      seedBaseConfigs(accounts);
      const nowTs = 1_700_070_000;

      accounts.set(pool.toBase58(), {
        owner: PROGRAM_IDS.juiceAmm,
        data: encodePool({
          index: 0,
          creator: poolCreator,
          baseMint,
          quoteMint,
          lpMint,
          poolBaseTokenAccount,
          poolQuoteTokenAccount,
          baseReserve: 1_000_000_000_000n,
          quoteReserve: 2_000_000_000_000n,
          lpSupply: 1_414_213_562_373n,
        }),
      });
      accounts.set(deriveBandObsPda(pool).toBase58(), {
        owner: PROGRAM_IDS.juiceBand,
        data: encodeBandObs(pool, [
          { ts: BigInt(nowTs - 10), baseReserve: 1_000_000_000_000n, quoteReserve: 2_000_000_000_000n },
        ]),
      });

      const posPda = deriveBandPositionPda(owner, 61n);
      accounts.set(posPda.toBase58(), {
        owner: PROGRAM_IDS.juiceBand,
        data: encodeBandPosition({
          owner,
          pool,
          baseMint,
          quoteMint,
          lpMint,
          nonce: 61n,
          status: 0,
          active: true,
          centreBase: 1_000_000_000_000n,
          centreQuote: 2_000_000_000_000n,
          expiresAt: BigInt(nowTs + 86_400),
        }),
      });
      accounts.set(deriveBandAuthPda(posPda).toBase58(), {
        data: Buffer.alloc(0),
        lamports: 10_890_880,
      });

      const buyPlan = deriveDcaPlanPda(owner, 61n);
      accounts.set(buyPlan.toBase58(), {
        owner: PROGRAM_IDS.juiceDca,
        data: encodeDcaPlan({
          owner,
          pool,
          baseMint,
          quoteMint,
          nonce: 61n,
          side: 0,
          totalIn: 200_000_000n,
          fillsTotal: 2,
          fillsDone: 0,
          nextFillAt: BigInt(nowTs - 5),
          expiresAt: BigInt(nowTs + 3_600),
        }),
      });
      accounts.set(deriveDcaInputEscrowPda(buyPlan).toBase58(), {
        data: encodeSplTokenAccount(quoteMint, owner, 200_000_000n),
      });

      const connection = createMockConnection(accounts);
      const result = await runKeeperCycle({
        connection,
        keeper: null,
        dryRun: true,
        nowTs,
        logger: createSilentLogger(),
      });

      expect(result.errors).toHaveLength(0);
      expect(result.bandActions).toHaveLength(1);
      expect(result.dcaActions).toHaveLength(1);
      const poolFetchCount = (connection.getAccountInfo as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([pk]) => (pk as PublicKey).equals(pool),
      ).length;
      expect(poolFetchCount).toBe(1);
    }

    // 2) Sequential DCA plans on the same pool re-fetch after the first execute_slice
    {
      const accounts = new Map<string, MockAccountEntry>();
      seedBaseConfigs(accounts);
      const nowTs = 1_700_075_000;

      accounts.set(pool.toBase58(), {
        owner: PROGRAM_IDS.juiceAmm,
        data: encodePool({
          index: 0,
          creator: poolCreator,
          baseMint,
          quoteMint,
          lpMint,
          poolBaseTokenAccount,
          poolQuoteTokenAccount,
          baseReserve: 1_000_000_000_000n,
          quoteReserve: 2_000_000_000_000n, // initial spot = 2.0
          lpSupply: 1_414_213_562_373n,
        }),
      });

      const plan1 = deriveDcaPlanPda(owner, 62n);
      accounts.set(plan1.toBase58(), {
        owner: PROGRAM_IDS.juiceDca,
        data: encodeDcaPlan({
          owner,
          pool,
          baseMint,
          quoteMint,
          nonce: 62n,
          side: 0,
          totalIn: 200_000_000n,
          fillsTotal: 2,
          fillsDone: 0,
          nextFillAt: BigInt(nowTs - 5),
          expiresAt: BigInt(nowTs + 3_600),
          limitNum: 25n,
          limitDen: 10n,
        }),
      });
      accounts.set(deriveDcaInputEscrowPda(plan1).toBase58(), {
        data: encodeSplTokenAccount(quoteMint, owner, 200_000_000n),
      });

      // Second buy plan has limit 2.1: eligible at 2.0, blocked if plan1 moves spot to 2.2
      const plan2 = deriveDcaPlanPda(owner, 63n);
      accounts.set(plan2.toBase58(), {
        owner: PROGRAM_IDS.juiceDca,
        data: encodeDcaPlan({
          owner,
          pool,
          baseMint,
          quoteMint,
          nonce: 63n,
          side: 0,
          totalIn: 200_000_000n,
          fillsTotal: 2,
          fillsDone: 0,
          nextFillAt: BigInt(nowTs - 5),
          expiresAt: BigInt(nowTs + 3_600),
          limitNum: 21n,
          limitDen: 10n,
        }),
      });
      accounts.set(deriveDcaInputEscrowPda(plan2).toBase58(), {
        data: encodeSplTokenAccount(quoteMint, owner, 200_000_000n),
      });

      const connection = createMockConnection(accounts);
      const sendTransaction = vi.fn(async () => {
        accounts.set(pool.toBase58(), {
          owner: PROGRAM_IDS.juiceAmm,
          data: encodePool({
            index: 0,
            creator: poolCreator,
            baseMint,
            quoteMint,
            lpMint,
            poolBaseTokenAccount,
            poolQuoteTokenAccount,
            baseReserve: 1_000_000_000_000n,
            quoteReserve: 2_200_000_000_000n, // post-slice spot = 2.2 > 2.1
            lpSupply: 1_414_213_562_373n,
          }),
        });
        return 'dca-sig';
      });

      const result = await runKeeperCycle({
        connection,
        keeper,
        dryRun: false,
        nowTs,
        logger: createSilentLogger(),
        sendTransaction,
      });

      expect(result.errors).toHaveLength(0);
      expect(result.dcaActions).toHaveLength(1);
      expect(result.dcaActions[0]?.plan).toBe(plan1.toBase58());
      const poolFetchCount = (connection.getAccountInfo as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([pk]) => (pk as PublicKey).equals(pool),
      ).length;
      expect(poolFetchCount).toBe(2);
    }
  });
});
