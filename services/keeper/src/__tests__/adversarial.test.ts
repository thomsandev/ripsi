import {
  ACCOUNT_CODERS,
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
import { type Connection, Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';
import { loadKeeperConfig, runKeeperCycle } from '../index.js';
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
  lpFeeBps?: number;
  protocolFeeBps?: number;
  creatorFeeBps?: number;
}): Buffer {
  return new BorshWriter()
    .push(ACCOUNT_CODERS.juiceAmm.accountDiscriminator('GlobalConfig'))
    .pubkey(p.admin)
    .pubkey(p.protocolFeeRecipient)
    .u16(p.lpFeeBps ?? 20)
    .u16(p.protocolFeeBps ?? 5)
    .u16(p.creatorFeeBps ?? 5)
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
    .i64(1_700_000_000n)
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
    .u64(1_000_000n)
    .u64(1_000_000n)
    .u64(500_000n)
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
  lowerBps?: number;
  upperBps?: number;
  hysteresisBps?: number;
  withdrawBps?: number;
  waitMode?: number;
  minGapSecs?: bigint;
  maxReentriesPerDay?: number;
  maxCostBps?: number;
  centreBase: bigint;
  centreQuote: bigint;
  feeBudget?: bigint;
  feePaid?: bigint;
  lastActionAt?: bigint;
  reentryTimes?: bigint[];
  expiresAt: bigint;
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
    .u64(1_000_000_000n)
    .u16(p.lowerBps ?? 1_000)
    .u16(p.upperBps ?? 1_000)
    .u16(p.hysteresisBps ?? 200)
    .bool(false)
    .u16(p.withdrawBps ?? 10_000)
    .u8(p.waitMode ?? 1)
    .i64(p.minGapSecs ?? 1_800n)
    .u8(p.maxReentriesPerDay ?? 3)
    .u16(p.maxCostBps ?? 150)
    .u64(p.centreBase)
    .u64(p.centreQuote)
    .u64(p.feeBudget ?? 10_000_000n)
    .u64(p.feePaid ?? 0n)
    .u32(0)
    .u32(0)
    .i64(p.lastActionAt ?? 0n);

  const times = p.reentryTimes ?? [];
  for (let i = 0; i < 6; i += 1) {
    w.i64(times[i] ?? 0n);
  }
  return w.i64(1_700_000_000n).i64(p.expiresAt).u8(255).u8(254).finish();
}

function encodeDcaConfig(p: {
  admin: PublicKey;
  keeper: PublicKey;
  treasury: PublicKey;
  paused?: boolean;
}): Buffer {
  return new BorshWriter()
    .push(ACCOUNT_CODERS.juiceDca.accountDiscriminator('DcaConfig'))
    .pubkey(p.admin)
    .pubkey(p.keeper)
    .pubkey(p.treasury)
    .bool(p.paused ?? false)
    .i64(60n)
    .i64(30n * 86_400n)
    .u64(500_000n)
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
    .i64(300n)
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
  buf.writeUInt8(1, 108);
  return buf;
}

interface MockEntry {
  data: Buffer;
  lamports?: number;
  owner?: PublicKey;
}

function createAdversarialConnection(
  accounts: Map<string, MockEntry>,
  programOverrides?: Map<string, Array<{ pubkey: PublicKey; account: { data: Buffer; lamports: number; owner: PublicKey } }>>,
) {
  const sendRawTransaction = vi.fn(async () => 'unexpected-raw-sig');
  const connection = {
    getAccountInfo: vi.fn(async (pubkey: PublicKey) => {
      const e = accounts.get(pubkey.toBase58());
      if (!e) return null;
      return {
        data: e.data,
        executable: false,
        lamports: e.lamports ?? 10_000_000,
        owner: e.owner ?? PublicKey.default,
      };
    }),
    getProgramAccounts: vi.fn(
      async (
        programId: PublicKey,
        config?: { filters?: Array<{ memcmp?: { offset: number; bytes: string } }> },
      ) => {
        const ov = programOverrides?.get(programId.toBase58());
        if (ov) return ov;
        const filterBytes = config?.filters?.[0]?.memcmp?.bytes;
        const out: Array<{
          pubkey: PublicKey;
          account: { data: Buffer; lamports: number; owner: PublicKey };
        }> = [];
        for (const [k, e] of accounts.entries()) {
          if (e.owner && !e.owner.equals(programId)) continue;
          if (!e.owner) continue;
          if (filterBytes) {
            const expected = programId.equals(PROGRAM_IDS.juiceBand)
              ? ACCOUNT_CODERS.juiceBand.accountDiscriminator('Position')
              : ACCOUNT_CODERS.juiceDca.accountDiscriminator('DcaPlan');
            if (!e.data.subarray(0, 8).equals(expected)) {
              continue;
            }
          }
          out.push({
            pubkey: new PublicKey(k),
            account: {
              data: e.data,
              lamports: e.lamports ?? 10_000_000,
              owner: e.owner,
            },
          });
        }
        return out;
      },
    ),
    getMinimumBalanceForRentExemption: vi.fn(async () => 890_880),
    sendRawTransaction,
    getLatestBlockhash: vi.fn(async () => ({
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 999_999,
    })),
  } as unknown as Connection & { sendRawTransaction: ReturnType<typeof vi.fn> };

  return connection;
}

function silentLogger(): KeeperLogger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

describe('services/keeper adversarial suite', () => {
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

  function seedHealthyPoolAndConfigs(accounts: Map<string, MockEntry>, nowTs: number, quoteReserve = 2_000_000_000_000n) {
    accounts.set(deriveAmmConfigPda().toBase58(), {
      owner: PROGRAM_IDS.juiceAmm,
      data: encodeAmmGlobalConfig({ admin, protocolFeeRecipient }),
    });
    accounts.set(deriveBandConfigPda().toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandConfig({ admin, keeper: keeper.publicKey, treasury }),
    });
    accounts.set(deriveDcaConfigPda().toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaConfig({ admin, keeper: keeper.publicKey, treasury }),
    });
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
        quoteReserve,
        lpSupply: 1_414_213_562_373n,
      }),
    });
    accounts.set(deriveBandObsPda(pool).toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandObs(pool, [
        { ts: BigInt(nowTs - 10), baseReserve: 1_000_000_000_000n, quoteReserve },
      ]),
    });
  }

  it('survives malformed, truncated, and wrong-owner account buffers without crashing runKeeperCycle', async () => {
    const accounts = new Map<string, MockEntry>();
    const nowTs = 1_700_100_000;
    seedHealthyPoolAndConfigs(accounts, nowTs);

    // Healthy Band position
    const goodPos = deriveBandPositionPda(owner, 1n);
    const goodPosData = encodeBandPosition({
      owner,
      pool,
      baseMint,
      quoteMint,
      lpMint,
      nonce: 1n,
      status: 0,
      centreBase: 1_000_000_000_000n,
      centreQuote: 2_000_000_000_000n,
      expiresAt: BigInt(nowTs + 86_400),
    });
    accounts.set(deriveBandAuthPda(goodPos).toBase58(), {
      data: Buffer.alloc(0),
      lamports: 10_000_000,
    });

    // Healthy DCA plan
    const goodPlan = deriveDcaPlanPda(owner, 1n);
    const goodPlanData = encodeDcaPlan({
      owner,
      pool,
      baseMint,
      quoteMint,
      nonce: 1n,
      side: 0,
      totalIn: 400_000_000n,
      fillsTotal: 4,
      fillsDone: 0,
      nextFillAt: BigInt(nowTs - 1),
      expiresAt: BigInt(nowTs + 3_600),
    });
    accounts.set(deriveDcaInputEscrowPda(goodPlan).toBase58(), {
      data: encodeSplTokenAccount(quoteMint, owner, 400_000_000n),
    });

    // Second Band position whose lpEscrow is truncated (< 72 bytes)
    const badEscrowPos = deriveBandPositionPda(owner, 2n);
    const badEscrowPosData = encodeBandPosition({
      owner,
      pool,
      baseMint,
      quoteMint,
      lpMint,
      nonce: 2n,
      status: 1,
      centreBase: 1_000_000_000_000n,
      centreQuote: 2_000_000_000_000n,
      expiresAt: BigInt(nowTs - 1), // expired -> tries to read lpEscrow
    });
    accounts.set(deriveBandEscrows(badEscrowPos).lpEscrow.toBase58(), {
      data: Buffer.alloc(32), // truncated SPL token buffer
    });

    // Second DCA plan whose inputEscrow is truncated (< 72 bytes)
    const badEscrowPlan = deriveDcaPlanPda(owner, 2n);
    const badEscrowPlanData = encodeDcaPlan({
      owner,
      pool,
      baseMint,
      quoteMint,
      nonce: 2n,
      side: 0,
      totalIn: 400_000_000n,
      fillsTotal: 4,
      fillsDone: 0,
      nextFillAt: BigInt(nowTs - 1),
      expiresAt: BigInt(nowTs + 3_600),
    });
    accounts.set(deriveDcaInputEscrowPda(badEscrowPlan).toBase58(), {
      data: Buffer.alloc(16), // truncated SPL token buffer
    });

    // Corrupt BandObs on pool (must not prevent Band positions from evaluating!)
    accounts.set(deriveBandObsPda(pool).toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: Buffer.concat([
        ACCOUNT_CODERS.juiceBand.accountDiscriminator('BandObs'),
        Buffer.from([0xff, 0xee]),
      ]),
    });

    // Inject garbage/truncated/wrong-owner buffers into getProgramAccounts
    const programOverrides = new Map([
      [
        PROGRAM_IDS.juiceBand.toBase58(),
        [
          { pubkey: Keypair.generate().publicKey, account: { data: Buffer.alloc(0), lamports: 1, owner: SystemProgram.programId } },
          { pubkey: Keypair.generate().publicKey, account: { data: Buffer.from([1, 2, 3]), lamports: 1, owner: SystemProgram.programId } },
          {
            pubkey: Keypair.generate().publicKey,
            account: {
              data: encodeSplTokenAccount(lpMint, owner, 100n), // wrong-owner SPL token buffer
              lamports: 2_039_280,
              owner: new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
            },
          },
          { pubkey: badEscrowPos, account: { data: badEscrowPosData, lamports: 10_000_000, owner: PROGRAM_IDS.juiceBand } },
          { pubkey: goodPos, account: { data: goodPosData, lamports: 10_000_000, owner: PROGRAM_IDS.juiceBand } },
        ],
      ],
      [
        PROGRAM_IDS.juiceDca.toBase58(),
        [
          { pubkey: Keypair.generate().publicKey, account: { data: Buffer.alloc(0), lamports: 1, owner: SystemProgram.programId } },
          {
            pubkey: Keypair.generate().publicKey,
            account: {
              data: Buffer.concat([
                ACCOUNT_CODERS.juiceDca.accountDiscriminator('DcaPlan'),
                Buffer.alloc(12),
              ]),
              lamports: 1,
              owner: PROGRAM_IDS.juiceDca,
            },
          },
          { pubkey: badEscrowPlan, account: { data: badEscrowPlanData, lamports: 10_000_000, owner: PROGRAM_IDS.juiceDca } },
          { pubkey: goodPlan, account: { data: goodPlanData, lamports: 10_000_000, owner: PROGRAM_IDS.juiceDca } },
        ],
      ],
    ]);

    const connection = createAdversarialConnection(accounts, programOverrides);
    const sendTransaction = vi.fn(async () => 'healthy-sig');

    const result = await runKeeperCycle({
      connection,
      keeper,
      dryRun: false,
      nowTs,
      logger: silentLogger(),
      sendTransaction,
    });

    // Healthy position and healthy plan MUST still execute despite malformed siblings & bad BandObs
    expect(result.bandActions).toHaveLength(1);
    expect(result.bandActions[0]?.position).toBe(goodPos.toBase58());
    expect(result.dcaActions).toHaveLength(1);
    expect(result.dcaActions[0]?.plan).toBe(goodPlan.toBase58());
    expect(result.errors.length).toBeGreaterThanOrEqual(5);
  });

  it('survives truncated BandConfig and DcaConfig buffers without uncaught exceptions', async () => {
    const accounts = new Map<string, MockEntry>();
    accounts.set(deriveAmmConfigPda().toBase58(), { data: Buffer.alloc(10) });
    accounts.set(deriveBandConfigPda().toBase58(), { data: Buffer.alloc(10) });
    accounts.set(deriveDcaConfigPda().toBase58(), { data: Buffer.alloc(10) });

    const result = await runKeeperCycle({
      connection: createAdversarialConnection(accounts),
      keeper,
      dryRun: false,
      nowTs: 1_700_100_000,
      logger: silentLogger(),
    });

    expect(result.bandActions).toHaveLength(0);
    expect(result.dcaActions).toHaveLength(0);
    expect(result.errors.some((e) => e.scope === 'band_config')).toBe(true);
    expect(result.errors.some((e) => e.scope === 'dca_config')).toBe(true);
  });

  it('isolates per-position and per-plan RPC send failures so remaining healthy items still process', async () => {
    const accounts = new Map<string, MockEntry>();
    const nowTs = 1_700_200_000;
    seedHealthyPoolAndConfigs(accounts, nowTs);

    const failPos = deriveBandPositionPda(owner, 10n);
    const okPos = deriveBandPositionPda(owner, 11n);
    for (const [nonce, posPda] of [[10n, failPos], [11n, okPos]] as const) {
      accounts.set(posPda.toBase58(), {
        owner: PROGRAM_IDS.juiceBand,
        data: encodeBandPosition({
          owner,
          pool,
          baseMint,
          quoteMint,
          lpMint,
          nonce,
          status: 0,
          centreBase: 1_000_000_000_000n,
          centreQuote: 2_000_000_000_000n,
          expiresAt: BigInt(nowTs + 86_400),
        }),
      });
      accounts.set(deriveBandAuthPda(posPda).toBase58(), {
        data: Buffer.alloc(0),
        lamports: 10_000_000,
      });
    }

    const failPlan = deriveDcaPlanPda(owner, 10n);
    const okPlan = deriveDcaPlanPda(owner, 11n);
    for (const [nonce, planPda] of [[10n, failPlan], [11n, okPlan]] as const) {
      accounts.set(planPda.toBase58(), {
        owner: PROGRAM_IDS.juiceDca,
        data: encodeDcaPlan({
          owner,
          pool,
          baseMint,
          quoteMint,
          nonce,
          side: 0,
          totalIn: 400_000_000n,
          fillsTotal: 4,
          fillsDone: 0,
          nextFillAt: BigInt(nowTs - 1),
          expiresAt: BigInt(nowTs + 3_600),
        }),
      });
      accounts.set(deriveDcaInputEscrowPda(planPda).toBase58(), {
        data: encodeSplTokenAccount(quoteMint, owner, 400_000_000n),
      });
    }

    const sendTransaction = vi.fn(async (_conn: Connection, tx: Transaction) => {
      const hasFailPos = tx.instructions.some((ix) => ix.keys.some((k) => k.pubkey.equals(failPos)));
      const hasFailPlan = tx.instructions.some((ix) => ix.keys.some((k) => k.pubkey.equals(failPlan)));
      if (hasFailPos) throw new Error('RPC rejected failPos');
      if (hasFailPlan) throw new Error('RPC rejected failPlan');
      return 'ok-tx-sig';
    });

    const result = await runKeeperCycle({
      connection: createAdversarialConnection(accounts),
      keeper,
      dryRun: false,
      nowTs,
      logger: silentLogger(),
      sendTransaction,
    });

    expect(result.bandActions).toHaveLength(1);
    expect(result.bandActions[0]?.position).toBe(okPos.toBase58());
    expect(result.bandActions[0]?.signature).toBe('ok-tx-sig');

    expect(result.dcaActions).toHaveLength(1);
    expect(result.dcaActions[0]?.plan).toBe(okPlan.toBase58());
    expect(result.dcaActions[0]?.signature).toBe('ok-tx-sig');

    expect(result.errors).toEqual([
      expect.objectContaining({ scope: 'band_position', target: failPos.toBase58() }),
      expect.objectContaining({ scope: 'dca_plan', target: failPlan.toBase58() }),
    ]);
  });

  it('enforces Band boundary conditions: expiry & min_real_quote bypass min_gap_secs; status=2 hysteresis deadband neither enters nor exits', async () => {
    const accounts = new Map<string, MockEntry>();
    const nowTs = 1_700_300_000;
    // Pool spot = 2.0 (base=1e12, quote=2e12)
    seedHealthyPoolAndConfigs(accounts, nowTs, 2_000_000_000_000n);

    // 1. status=1 expired (nowTs === expiresAt) with min_gap_secs NOT passed (lastActionAt = nowTs - 1) & paused/inactive -> MUST exit
    const expiredInBand = deriveBandPositionPda(owner, 21n);
    accounts.set(expiredInBand.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 21n,
        status: 1,
        active: false,
        centreBase: 1_000_000_000_000n,
        centreQuote: 2_000_000_000_000n,
        lastActionAt: BigInt(nowTs - 1),
        minGapSecs: 86_400n,
        expiresAt: BigInt(nowTs),
      }),
    });
    accounts.set(deriveBandEscrows(expiredInBand).lpEscrow.toBase58(), {
      data: encodeSplTokenAccount(lpMint, deriveBandAuthPda(expiredInBand), 100_000_000n),
    });

    // 2. status=2 inside lower hysteresis deadband (centre=2.22, lowerBps=1000, hysteresis=200 => exitBelow=1.9536, reenterLow=2.0424; spot=2.0 is in (1.9536, 2.0424))
    // MUST neither enter nor exit!
    const deadbandLower = deriveBandPositionPda(owner, 22n);
    accounts.set(deadbandLower.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 22n,
        status: 2,
        lowerBps: 1_000,
        upperBps: 1_000,
        hysteresisBps: 200,
        centreBase: 1_000_000_000_000n,
        centreQuote: 2_220_000_000_000n,
        lastActionAt: BigInt(nowTs - 10_000),
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });

    // 3. status=2 inside upper hysteresis deadband (centre=1.818, exitAbove=2.036, reenterHigh=1.963; spot=2.0 is in (1.963, 2.036))
    // MUST neither enter nor exit!
    const deadbandUpper = deriveBandPositionPda(owner, 23n);
    accounts.set(deadbandUpper.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 23n,
        status: 2,
        lowerBps: 1_000,
        upperBps: 1_000,
        hysteresisBps: 200,
        centreBase: 1_000_000_000_000n,
        centreQuote: 1_818_000_000_000n,
        lastActionAt: BigInt(nowTs - 10_000),
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });

    const res1 = await runKeeperCycle({
      connection: createAdversarialConnection(accounts),
      keeper,
      dryRun: true,
      nowTs,
      logger: silentLogger(),
    });

    expect(res1.errors).toHaveLength(0);
    expect(res1.bandActions).toHaveLength(1);
    expect(res1.bandActions[0]?.position).toBe(expiredInBand.toBase58());
    expect(res1.bandActions[0]?.kind).toBe('exit_band');

    // Now test status=1 below min_real_quote even when min_gap_secs has NOT passed (lastActionAt = nowTs - 1)
    const accounts2 = new Map<string, MockEntry>();
    seedHealthyPoolAndConfigs(accounts2, nowTs, 499_999_999n); // 1 lamport below minRealQuote=500_000_000n
    const lowLiqInBand = deriveBandPositionPda(owner, 24n);
    accounts2.set(lowLiqInBand.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 24n,
        status: 1,
        centreBase: 1_000_000_000_000n,
        centreQuote: 499_999_999n, // price exact match (in-band), only liquidity is below minRealQuote
        lastActionAt: BigInt(nowTs - 1),
        minGapSecs: 86_400n,
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });
    accounts2.set(deriveBandEscrows(lowLiqInBand).lpEscrow.toBase58(), {
      data: encodeSplTokenAccount(lpMint, deriveBandAuthPda(lowLiqInBand), 100_000_000n),
    });

    const res2 = await runKeeperCycle({
      connection: createAdversarialConnection(accounts2),
      keeper,
      dryRun: true,
      nowTs,
      logger: silentLogger(),
    });
    expect(res2.errors).toHaveLength(0);
    expect(res2.bandActions).toHaveLength(1);
    expect(res2.bandActions[0]?.position).toBe(lowLiqInBand.toBase58());
    expect(res2.bandActions[0]?.kind).toBe('exit_band');
  });

  it('enforces DCA boundaries: skips fillsDone==fillsTotal, expired, and price limit violated', async () => {
    const accounts = new Map<string, MockEntry>();
    const nowTs = 1_700_400_000;
    seedHealthyPoolAndConfigs(accounts, nowTs, 2_000_000_000_000n); // spot = 2.0

    // 1. fillsDone == fillsTotal -> skip
    const completedPlan = deriveDcaPlanPda(owner, 31n);
    accounts.set(completedPlan.toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaPlan({
        owner,
        pool,
        baseMint,
        quoteMint,
        nonce: 31n,
        side: 0,
        totalIn: 400_000_000n,
        spentIn: 400_000_000n,
        fillsTotal: 4,
        fillsDone: 4,
        nextFillAt: BigInt(nowTs - 10),
        expiresAt: BigInt(nowTs + 3_600),
      }),
    });

    // 2. Expired (nowTs > expiresAt) -> skip
    const expiredPlan = deriveDcaPlanPda(owner, 32n);
    accounts.set(expiredPlan.toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaPlan({
        owner,
        pool,
        baseMint,
        quoteMint,
        nonce: 32n,
        side: 0,
        totalIn: 400_000_000n,
        fillsTotal: 4,
        fillsDone: 1,
        nextFillAt: BigInt(nowTs - 100),
        expiresAt: BigInt(nowTs - 1),
      }),
    });

    // 3. Buy price limit violated by 1 unit (limit 1.999999999999 < spot 2.0) -> skip
    const buyLimitFail = deriveDcaPlanPda(owner, 33n);
    accounts.set(buyLimitFail.toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaPlan({
        owner,
        pool,
        baseMint,
        quoteMint,
        nonce: 33n,
        side: 0,
        totalIn: 400_000_000n,
        fillsTotal: 4,
        fillsDone: 0,
        nextFillAt: BigInt(nowTs - 10),
        expiresAt: BigInt(nowTs + 3_600),
        limitNum: 2_000_000_000_000n - 1n,
        limitDen: 1_000_000_000_000n,
      }),
    });

    // 4. Sell price limit violated by 1 unit (limit 2.000000000001 > spot 2.0) -> skip
    const sellLimitFail = deriveDcaPlanPda(owner, 34n);
    accounts.set(sellLimitFail.toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaPlan({
        owner,
        pool,
        baseMint,
        quoteMint,
        nonce: 34n,
        side: 1,
        totalIn: 400_000_000n,
        fillsTotal: 4,
        fillsDone: 0,
        nextFillAt: BigInt(nowTs - 10),
        expiresAt: BigInt(nowTs + 3_600),
        limitNum: 2_000_000_000_000n + 1n,
        limitDen: 1_000_000_000_000n,
      }),
    });

    const result = await runKeeperCycle({
      connection: createAdversarialConnection(accounts),
      keeper,
      dryRun: true,
      nowTs,
      logger: silentLogger(),
    });

    expect(result.errors).toHaveLength(0);
    expect(result.dcaActions).toHaveLength(0);
  });

  it('DRY_RUN=true never invokes sendRawTransaction even with eligible obs, enter_band, exit_band, and dca actions', async () => {
    const cfg = loadKeeperConfig({ DRY_RUN: 'true' });
    expect(cfg.dryRun).toBe(true);

    const accounts = new Map<string, MockEntry>();
    const nowTs = 1_700_500_000;
    seedHealthyPoolAndConfigs(accounts, nowTs, 2_000_000_000_000n);

    // Make BandObs stale so record_observation is also planned
    accounts.set(deriveBandObsPda(pool).toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandObs(pool, [
        { ts: BigInt(nowTs - 1_000), baseReserve: 1_000_000_000_000n, quoteReserve: 2_000_000_000_000n },
      ]),
    });

    const enterPos = deriveBandPositionPda(owner, 41n);
    accounts.set(enterPos.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 41n,
        status: 0,
        centreBase: 1_000_000_000_000n,
        centreQuote: 2_000_000_000_000n,
        expiresAt: BigInt(nowTs + 86_400),
      }),
    });
    accounts.set(deriveBandAuthPda(enterPos).toBase58(), {
      data: Buffer.alloc(0),
      lamports: 10_000_000,
    });

    const exitPos = deriveBandPositionPda(owner, 42n);
    accounts.set(exitPos.toBase58(), {
      owner: PROGRAM_IDS.juiceBand,
      data: encodeBandPosition({
        owner,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        nonce: 42n,
        status: 1,
        centreBase: 1_000_000_000_000n,
        centreQuote: 2_000_000_000_000n,
        expiresAt: BigInt(nowTs), // expired
      }),
    });
    accounts.set(deriveBandEscrows(exitPos).lpEscrow.toBase58(), {
      data: encodeSplTokenAccount(lpMint, deriveBandAuthPda(exitPos), 100_000_000n),
    });

    const dcaPlan = deriveDcaPlanPda(owner, 41n);
    accounts.set(dcaPlan.toBase58(), {
      owner: PROGRAM_IDS.juiceDca,
      data: encodeDcaPlan({
        owner,
        pool,
        baseMint,
        quoteMint,
        nonce: 41n,
        side: 0,
        totalIn: 400_000_000n,
        fillsTotal: 4,
        fillsDone: 0,
        nextFillAt: BigInt(nowTs),
        expiresAt: BigInt(nowTs + 3_600),
      }),
    });
    accounts.set(deriveDcaInputEscrowPda(dcaPlan).toBase58(), {
      data: encodeSplTokenAccount(quoteMint, owner, 400_000_000n),
    });

    const connection = createAdversarialConnection(accounts);
    // Do NOT override sendTransaction so defaultSendTransaction (which would use connection) is tested too
    const result = await runKeeperCycle({
      connection,
      keeper,
      dryRun: cfg.dryRun,
      nowTs,
      obsStaleSecs: 300,
      logger: silentLogger(),
    });

    expect(result.dryRun).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.observationsRecorded).toHaveLength(1);
    expect(result.bandActions).toHaveLength(2);
    expect(result.dcaActions).toHaveLength(1);
    expect(connection.sendRawTransaction).not.toHaveBeenCalled();
    for (const action of [...result.observationsRecorded, ...result.bandActions, ...result.dcaActions]) {
      expect(action.dryRun).toBe(true);
      expect(action.signature).toBeUndefined();
    }
  });
});
