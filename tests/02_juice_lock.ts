import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  createInitializeMintInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  unpackAccount,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { expect } from "chai";
import { Clock, FailedTransactionMetadata, LiteSVM } from "litesvm";
import path from "path";
import type { JuiceAmm } from "../target/types/juice_amm";
import type { JuiceLock } from "../target/types/juice_lock";
import {
  airdropSol,
  createFundedTestPool,
  ensureAmmConfig,
  expectTxFailure,
  getTokenBalance,
  u64Le,
} from "./helpers";

function deriveLockConfig(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("lock_config")],
    programId
  )[0];
}

function deriveLockRecord(
  programId: PublicKey,
  owner: PublicKey,
  lpMint: PublicKey,
  nonce: bigint
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from("lock"),
      owner.toBuffer(),
      lpMint.toBuffer(),
      u64Le(nonce),
    ],
    programId
  )[0];
}

function deriveLockVault(
  programId: PublicKey,
  lockRecord: PublicKey
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), lockRecord.toBuffer()],
    programId
  )[0];
}

describe("juice_lock", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const lockProgram = anchor.workspace.JuiceLock as Program<JuiceLock>;
  const ammProgram = anchor.workspace.JuiceAmm as Program<JuiceAmm>;
  const connection = provider.connection;
  const admin = (provider.wallet as anchor.Wallet).payer;

  const owner = Keypair.generate();
  const treasuryKeypair = Keypair.generate();

  let lockConfig: PublicKey;
  let treasury: PublicKey;
  let feeLamports: bigint;
  let pool: PublicKey;
  let lpMint: PublicKey;
  let ownerLpAta: PublicKey;

  before(async () => {
    await airdropSol(connection, owner.publicKey, 10);

    lockConfig = deriveLockConfig(lockProgram.programId);
    const info = await connection.getAccountInfo(lockConfig);
    if (!info) {
      await lockProgram.methods
        .initializeConfig(new BN(10_000_000))
        .accountsPartial({
          admin: admin.publicKey,
          treasury: treasuryKeypair.publicKey,
          lockConfig,
        })
        .rpc();
    }
    const cfg = await lockProgram.account.lockConfig.fetch(lockConfig);
    treasury = cfg.treasury;
    feeLamports = BigInt(cfg.feeLamports.toString());

    const ammCfg = await ensureAmmConfig(
      ammProgram,
      admin,
      treasuryKeypair.publicKey
    );
    const poolCtx = await createFundedTestPool(
      ammProgram,
      owner,
      ammCfg.protocolFeeRecipient,
      1,
      1_000_000_000n,
      10_000_000_000n
    );
    pool = poolCtx.pool;
    lpMint = poolCtx.lpMint;
    ownerLpAta = poolCtx.creatorLpAta;
  });

  it("locks LP tokens (tier 0 = 420s), rejects early unlock, and supports extend", async () => {
    const nonce = 1n;
    const lockAmount = 500_000_000n;
    const lockRecord = deriveLockRecord(
      lockProgram.programId,
      owner.publicKey,
      lpMint,
      nonce
    );
    const vault = deriveLockVault(lockProgram.programId, lockRecord);

    const treasuryBalBefore = BigInt(await connection.getBalance(treasury));
    const ownerLpBefore = await getTokenBalance(connection, ownerLpAta);

    await lockProgram.methods
      .lock(
        0,
        new BN(lockAmount.toString()),
        new BN(nonce.toString()),
        new BN(feeLamports.toString()),
        false
      )
      .accountsPartial({
        owner: owner.publicKey,
        lockConfig,
        treasury,
        pool,
        lpMint,
        ownerToken: ownerLpAta,
        lockRecord,
        vault,
      })
      .signers([owner])
      .rpc();

    const record = await lockProgram.account.lockRecord.fetch(lockRecord);
    expect(record.owner.equals(owner.publicKey)).to.be.true;
    expect(record.amount.toString()).to.equal(lockAmount.toString());
    expect(record.tier).to.equal(0);
    expect(record.unlocked).to.be.false;
    expect(
      BigInt(record.unlockAt.toString()) - BigInt(record.lockedAt.toString())
    ).to.equal(420n);

    expect(await getTokenBalance(connection, vault)).to.equal(lockAmount);
    expect(await getTokenBalance(connection, ownerLpAta)).to.equal(
      ownerLpBefore - lockAmount
    );
    const treasuryBalAfter = BigInt(await connection.getBalance(treasury));
    expect(treasuryBalAfter - treasuryBalBefore).to.equal(feeLamports);

    // Early unlock must fail with StillLocked
    await expectTxFailure(
      lockProgram.methods
        .unlock()
        .accountsPartial({
          owner: owner.publicKey,
          lockRecord,
          vault,
          lpMint,
          destination: ownerLpAta,
        })
        .signers([owner])
        .rpc(),
      /StillLocked|6007/i
    );

    // Extend from tier 0 (420s) to tier 1 (1800s) and verify fee is charged
    const treasuryBeforeExtend = await connection.getBalance(treasury);
    await lockProgram.methods
      .extend(1)
      .accountsPartial({
        owner: owner.publicKey,
        lockConfig,
        treasury,
        lockRecord,
      })
      .signers([owner])
      .rpc();
    const treasuryAfterExtend = await connection.getBalance(treasury);
    expect(BigInt(treasuryAfterExtend - treasuryBeforeExtend)).to.equal(feeLamports);

    const extended = await lockProgram.account.lockRecord.fetch(lockRecord);
    expect(extended.tier).to.equal(1);
    expect(BigInt(extended.unlockAt.toString()) > BigInt(record.unlockAt.toString())).to.be.true;

    // Shortening lock back to tier 0 must fail
    await expectTxFailure(
      lockProgram.methods
        .extend(0)
        .accountsPartial({
          owner: owner.publicKey,
          lockConfig,
          treasury,
          lockRecord,
        })
        .signers([owner])
        .rpc(),
      /CannotShortenLock|6005/i
    );
  });

  it("creates forever lock (tier 5) and rejects extend and unlock", async () => {
    const nonce = 2n;
    const lockAmount = 100_000_000n;
    const lockRecord = deriveLockRecord(
      lockProgram.programId,
      owner.publicKey,
      lpMint,
      nonce
    );
    const vault = deriveLockVault(lockProgram.programId, lockRecord);

    // Tier 5 charges 2x fee premium; confirmed_forever must be true
    await lockProgram.methods
      .lock(
        5,
        new BN(lockAmount.toString()),
        new BN(nonce.toString()),
        new BN((feeLamports * 2n).toString()),
        true
      )
      .accountsPartial({
        owner: owner.publicKey,
        lockConfig,
        treasury,
        pool,
        lpMint,
        ownerToken: ownerLpAta,
        lockRecord,
        vault,
      })
      .signers([owner])
      .rpc();

    const record = await lockProgram.account.lockRecord.fetch(lockRecord);
    expect(record.tier).to.equal(5);
    expect(record.unlockAt.toString()).to.equal("9223372036854775807");

    await expectTxFailure(
      lockProgram.methods
        .extend(5)
        .accountsPartial({
          owner: owner.publicKey,
          lockConfig,
          treasury,
          lockRecord,
        })
        .signers([owner])
        .rpc(),
      /AlreadyForever|6004/i
    );

    await expectTxFailure(
      lockProgram.methods
        .unlock()
        .accountsPartial({
          owner: owner.publicKey,
          lockRecord,
          vault,
          lpMint,
          destination: ownerLpAta,
        })
        .signers([owner])
        .rpc(),
      /LockedForever|6006/i
    );
  });

  it("allows post-expiry unlock after 420s and after extend via LiteSVM clock warp", async () => {
    const svm = new LiteSVM();
    const soPath = path.resolve(
      __dirname,
      "../target/deploy/juice_lock.so"
    );
    svm.addProgramFromFile(lockProgram.programId, soPath);

    const t0 = 1_750_000_000n;
    const initClock = svm.getClock();
    svm.setClock(
      new Clock(
        initClock.slot + 10n,
        initClock.epochStartTimestamp,
        initClock.epoch,
        initClock.leaderScheduleEpoch,
        t0
      )
    );

    const svmAdmin = Keypair.generate();
    const svmTreasury = Keypair.generate();
    const svmOwner = Keypair.generate();
    const mintKp = Keypair.generate();
    const dummyPool = Keypair.generate().publicKey;

    svm.airdrop(svmAdmin.publicKey, 10_000_000_000n);
    svm.airdrop(svmOwner.publicKey, 10_000_000_000n);

    // Seed dummyPool as a valid juice_amm::Pool account whose lpMint == mintKp.publicKey
    const poolBytes = await ammProgram.coder.accounts.encode("pool", {
      index: 0,
      creator: svmOwner.publicKey,
      baseMint: PublicKey.default,
      quoteMint: PublicKey.default,
      lpMint: mintKp.publicKey,
      poolBaseTokenAccount: PublicKey.default,
      poolQuoteTokenAccount: PublicKey.default,
      baseReserve: new BN(1_000_000_000),
      quoteReserve: new BN(1_000_000_000),
      lpSupply: new BN(1_000_000_000),
      createdAt: new BN(t0.toString()),
      bump: 255,
      lpMintBump: 255,
    });
    svm.setAccount(dummyPool, {
      lamports: 10_000_000,
      data: poolBytes,
      owner: ammProgram.programId,
      executable: false,
    });

    const sendSvm = (ixs: TransactionInstruction[], signers: Keypair[]) => {
      const tx = new Transaction();
      tx.recentBlockhash = svm.latestBlockhash();
      tx.feePayer = signers[0].publicKey;
      tx.add(...ixs);
      tx.sign(...signers);
      return svm.sendTransaction(tx);
    };

    // Create LP mint & owner ATA & mint 1_000_000_000 tokens
    const mintRent = svm.minimumBalanceForRentExemption(BigInt(MINT_SIZE));
    const ownerAta = getAssociatedTokenAddressSync(
      mintKp.publicKey,
      svmOwner.publicKey
    );
    const setupRes = sendSvm(
      [
        SystemProgram.createAccount({
          fromPubkey: svmOwner.publicKey,
          newAccountPubkey: mintKp.publicKey,
          lamports: Number(mintRent),
          space: MINT_SIZE,
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeMintInstruction(
          mintKp.publicKey,
          9,
          svmOwner.publicKey,
          null
        ),
        createAssociatedTokenAccountInstruction(
          svmOwner.publicKey,
          ownerAta,
          svmOwner.publicKey,
          mintKp.publicKey
        ),
        createMintToInstruction(
          mintKp.publicKey,
          ownerAta,
          svmOwner.publicKey,
          1_000_000_000n
        ),
      ],
      [svmOwner, mintKp]
    );
    expect(setupRes instanceof FailedTransactionMetadata).to.be.false;

    // Initialize lock_config
    const svmLockCfg = deriveLockConfig(lockProgram.programId);
    const initCfgData = lockProgram.coder.instruction.encode(
      "initializeConfig",
      { feeLamports: new BN(5_000_000) }
    );
    const initCfgRes = sendSvm(
      [
        new TransactionInstruction({
          programId: lockProgram.programId,
          keys: [
            { pubkey: svmAdmin.publicKey, isSigner: true, isWritable: true },
            {
              pubkey: svmTreasury.publicKey,
              isSigner: false,
              isWritable: false,
            },
            { pubkey: svmLockCfg, isSigner: false, isWritable: true },
            {
              pubkey: SystemProgram.programId,
              isSigner: false,
              isWritable: false,
            },
          ],
          data: initCfgData,
        }),
      ],
      [svmAdmin]
    );
    expect(initCfgRes instanceof FailedTransactionMetadata).to.be.false;

    // Lock tier 0 (420s)
    const nonce1 = 10n;
    const amt1 = 400_000_000n;
    const rec1 = deriveLockRecord(
      lockProgram.programId,
      svmOwner.publicKey,
      mintKp.publicKey,
      nonce1
    );
    const vault1 = deriveLockVault(lockProgram.programId, rec1);
    const lockData1 = lockProgram.coder.instruction.encode("lock", {
      tier: 0,
      amount: new BN(amt1.toString()),
      nonce: new BN(nonce1.toString()),
      maxFeeLamports: new BN(5_000_000),
      confirmedForever: false,
    });
    const lockRes1 = sendSvm(
      [
        new TransactionInstruction({
          programId: lockProgram.programId,
          keys: [
            { pubkey: svmOwner.publicKey, isSigner: true, isWritable: true },
            { pubkey: svmLockCfg, isSigner: false, isWritable: false },
            {
              pubkey: svmTreasury.publicKey,
              isSigner: false,
              isWritable: true,
            },
            { pubkey: dummyPool, isSigner: false, isWritable: false },
            { pubkey: mintKp.publicKey, isSigner: false, isWritable: false },
            { pubkey: ownerAta, isSigner: false, isWritable: true },
            { pubkey: rec1, isSigner: false, isWritable: true },
            { pubkey: vault1, isSigner: false, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            {
              pubkey: SystemProgram.programId,
              isSigner: false,
              isWritable: false,
            },
          ],
          data: lockData1,
        }),
      ],
      [svmOwner]
    );
    expect(lockRes1 instanceof FailedTransactionMetadata).to.be.false;

    const unlockData = lockProgram.coder.instruction.encode("unlock", {});
    const unlockIx = (rec: PublicKey, v: PublicKey) =>
      new TransactionInstruction({
        programId: lockProgram.programId,
        keys: [
          { pubkey: svmOwner.publicKey, isSigner: true, isWritable: true },
          { pubkey: rec, isSigner: false, isWritable: true },
          { pubkey: v, isSigner: false, isWritable: true },
          { pubkey: mintKp.publicKey, isSigner: false, isWritable: false },
          { pubkey: ownerAta, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: unlockData,
      });

    // Warp +100s -> still locked
    let c = svm.getClock();
    svm.setClock(
      new Clock(
        c.slot + 250n,
        c.epochStartTimestamp,
        c.epoch,
        c.leaderScheduleEpoch,
        t0 + 100n
      )
    );
    const earlyRes = sendSvm([unlockIx(rec1, vault1)], [svmOwner]);
    expect(earlyRes instanceof FailedTransactionMetadata).to.be.true;

    // Warp past 420s expiry (t0 + 425s) -> unlock succeeds
    svm.expireBlockhash();
    c = svm.getClock();
    svm.setClock(
      new Clock(
        c.slot + 1000n,
        c.epochStartTimestamp,
        c.epoch,
        c.leaderScheduleEpoch,
        t0 + 425n
      )
    );
    const unlockRes = sendSvm([unlockIx(rec1, vault1)], [svmOwner]);
    expect(
      unlockRes instanceof FailedTransactionMetadata,
      unlockRes instanceof FailedTransactionMetadata ? unlockRes.toString() : ""
    ).to.be.false;

    const recAccInfo = svm.getAccount(rec1);
    expect(recAccInfo).to.not.be.null;
    const decodedRec = lockProgram.coder.accounts.decode(
      "lockRecord",
      Buffer.from(recAccInfo!.data)
    );
    expect(decodedRec.unlocked).to.be.true;

    const ownerAtaAcc = svm.getAccount(ownerAta);
    const vault1Acc = svm.getAccount(vault1);
    expect(
      unpackAccount(ownerAta, {
        ...ownerAtaAcc!,
        data: Buffer.from(ownerAtaAcc!.data),
      }).amount
    ).to.equal(1_000_000_000n);
    expect(
      unpackAccount(vault1, {
        ...vault1Acc!,
        data: Buffer.from(vault1Acc!.data),
      }).amount
    ).to.equal(0n);

    // Second lock: extend tier 0 -> tier 1 (1800s) and verify expiry moves to extended timestamp
    const t1 = t0 + 425n;
    const nonce2 = 11n;
    const rec2 = deriveLockRecord(
      lockProgram.programId,
      svmOwner.publicKey,
      mintKp.publicKey,
      nonce2
    );
    const vault2 = deriveLockVault(lockProgram.programId, rec2);
    const lockData2 = lockProgram.coder.instruction.encode("lock", {
      tier: 0,
      amount: new BN("250000000"),
      nonce: new BN(nonce2.toString()),
      maxFeeLamports: new BN(5_000_000),
    });
    const lockRes2 = sendSvm(
      [
        new TransactionInstruction({
          programId: lockProgram.programId,
          keys: [
            { pubkey: svmOwner.publicKey, isSigner: true, isWritable: true },
            { pubkey: svmLockCfg, isSigner: false, isWritable: false },
            {
              pubkey: svmTreasury.publicKey,
              isSigner: false,
              isWritable: true,
            },
            { pubkey: dummyPool, isSigner: false, isWritable: false },
            { pubkey: mintKp.publicKey, isSigner: false, isWritable: false },
            { pubkey: ownerAta, isSigner: false, isWritable: true },
            { pubkey: rec2, isSigner: false, isWritable: true },
            { pubkey: vault2, isSigner: false, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            {
              pubkey: SystemProgram.programId,
              isSigner: false,
              isWritable: false,
            },
          ],
          data: lockData2,
        }),
      ],
      [svmOwner]
    );
    expect(lockRes2 instanceof FailedTransactionMetadata).to.be.false;

    const extendData = lockProgram.coder.instruction.encode("extend", {
      newTier: 1,
    });
    const extendRes = sendSvm(
      [
        new TransactionInstruction({
          programId: lockProgram.programId,
          keys: [
            { pubkey: svmOwner.publicKey, isSigner: true, isWritable: true },
            { pubkey: svmLockCfg, isSigner: false, isWritable: false },
            { pubkey: svmTreasury.publicKey, isSigner: false, isWritable: true },
            { pubkey: rec2, isSigner: false, isWritable: true },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: extendData,
        }),
      ],
      [svmOwner]
    );
    expect(extendRes instanceof FailedTransactionMetadata).to.be.false;

    // At t1 + 500s (past original 420s, before extended 1800s) -> must still fail
    svm.expireBlockhash();
    c = svm.getClock();
    svm.setClock(
      new Clock(
        c.slot + 1500n,
        c.epochStartTimestamp,
        c.epoch,
        c.leaderScheduleEpoch,
        t1 + 500n
      )
    );
    const midRes = sendSvm([unlockIx(rec2, vault2)], [svmOwner]);
    expect(midRes instanceof FailedTransactionMetadata).to.be.true;

    // At t1 + 1850s -> unlock succeeds
    svm.expireBlockhash();
    c = svm.getClock();
    svm.setClock(
      new Clock(
        c.slot + 4000n,
        c.epochStartTimestamp,
        c.epoch,
        c.leaderScheduleEpoch,
        t1 + 1850n
      )
    );
    const finalUnlockRes = sendSvm([unlockIx(rec2, vault2)], [svmOwner]);
    expect(finalUnlockRes instanceof FailedTransactionMetadata).to.be.false;
  });
});
