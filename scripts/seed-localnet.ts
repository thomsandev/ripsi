import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotent,
  createMint,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
  mintTo,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import juiceAmmIdl from "../target/idl/juice_amm.json" with { type: "json" };
import juiceLockIdl from "../target/idl/juice_lock.json" with { type: "json" };

const RPC_URL = process.env.SOLANA_RPC_URL ?? process.env.RPC ?? "http://127.0.0.1:8899";
const WALLET_PATH =
  process.env.WALLET_PATH ?? path.join(os.homedir(), ".config/solana/id.json");

function u16Le(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n, 0);
  return b;
}

function u64Le(n: bigint | number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n), 0);
  return b;
}

async function main() {
  const secret = JSON.parse(fs.readFileSync(WALLET_PATH, "utf8")) as number[];
  const payer = Keypair.fromSecretKey(Uint8Array.from(secret));
  const connection = new Connection(RPC_URL, "confirmed");
  const wallet = new anchor.Wallet(payer);
  const provider = new anchor.AnchorProvider(connection, wallet, {
    commitment: "confirmed",
  });
  anchor.setProvider(provider);

  const ammProgram = new Program(juiceAmmIdl as anchor.Idl, provider);
  const lockProgram = new Program(juiceLockIdl as anchor.Idl, provider);

  console.log(`Seeding at ${RPC_URL} with payer ${payer.publicKey.toBase58()}`);

  const [globalConfig] = PublicKey.findProgramAddressSync(
    [Buffer.from("global_config")],
    ammProgram.programId
  );
  const [lockConfig] = PublicKey.findProgramAddressSync(
    [Buffer.from("lock_config")],
    lockProgram.programId
  );

  // 1. Initialize AMM GlobalConfig if needed
  let protocolFeeRecipient = payer.publicKey;
  const existingAmmCfg = await connection.getAccountInfo(globalConfig);
  if (!existingAmmCfg) {
    await ammProgram.methods
      .initializeConfig(20, 5, 5)
      .accountsStrict({
        admin: payer.publicKey,
        protocolFeeRecipient,
        globalConfig,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    console.log("Initialized juice_amm GlobalConfig:", globalConfig.toBase58());
  } else {
    const decoded = ammProgram.coder.accounts.decode("globalConfig", existingAmmCfg.data) as {
      protocolFeeRecipient: PublicKey;
    };
    protocolFeeRecipient = decoded.protocolFeeRecipient;
    console.log("Existing juice_amm GlobalConfig:", globalConfig.toBase58());
  }

  // 2. Initialize LockConfig if needed
  let lockTreasury = payer.publicKey;
  const existingLockCfg = await connection.getAccountInfo(lockConfig);
  if (!existingLockCfg) {
    await lockProgram.methods
      .initializeConfig(new BN(1_000_000))
      .accountsStrict({
        admin: payer.publicKey,
        treasury: lockTreasury,
        lockConfig,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    console.log("Initialized juice_lock LockConfig:", lockConfig.toBase58());
  } else {
    const decoded = lockProgram.coder.accounts.decode("lockConfig", existingLockCfg.data) as {
      treasury: PublicKey;
    };
    lockTreasury = decoded.treasury;
    console.log("Existing juice_lock LockConfig:", lockConfig.toBase58());
  }

  // 3. Wrap 120 SOL into WSOL for pool creation & swaps
  const userQuoteAta = await createAssociatedTokenAccountIdempotent(
    connection,
    payer,
    NATIVE_MINT,
    payer.publicKey
  );
  const wrapTx = new Transaction().add(
    SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: userQuoteAta,
      lamports: Math.round(Number(process.env.WRAP_SOL ?? "120") * LAMPORTS_PER_SOL),
    }),
    createSyncNativeInstruction(userQuoteAta)
  );
  await sendAndConfirmTransaction(connection, wrapTx, [payer]);

  const protocolFeeAta = await createAssociatedTokenAccountIdempotent(
    connection,
    payer,
    NATIVE_MINT,
    protocolFeeRecipient
  );

  // SEED_SCALE shrinks quote liquidity for devnet (e.g. 0.01 => 0.5/0.25/0.12 SOL pools).
  const scale = Number(process.env.SEED_SCALE ?? "1");
  const specs = [
    { label: "RIPSI/SOL", baseTokens: 1_000_000n, quoteSol: 50, buys: [2_000n, 3_500n], sells: [1_000n] },
    { label: "PUMP/SOL", baseTokens: 5_000_000n, quoteSol: 25, buys: [15_000n, 25_000n], sells: [8_000n] },
    { label: "PEPE/SOL", baseTokens: 10_000_000n, quoteSol: 12, buys: [40_000n], sells: [15_000n] },
  ];

  const decimals = 6;
  const baseScale = 10n ** BigInt(decimals);

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const baseMint = await createMint(connection, payer, payer.publicKey, null, decimals);
    const userBaseAta = await createAssociatedTokenAccountIdempotent(
      connection,
      payer,
      baseMint,
      payer.publicKey
    );
    const initialBase = spec.baseTokens * baseScale;
    const initialQuote = BigInt(Math.round(spec.quoteSol * scale * LAMPORTS_PER_SOL));

    await mintTo(
      connection,
      payer,
      baseMint,
      userBaseAta,
      payer.publicKey,
      initialBase * 2n
    );

    const [pool] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("pool"),
        u16Le(0),
        payer.publicKey.toBuffer(),
        baseMint.toBuffer(),
        NATIVE_MINT.toBuffer(),
      ],
      ammProgram.programId
    );
    const [lpMint] = PublicKey.findProgramAddressSync(
      [Buffer.from("pool_lp_mint"), pool.toBuffer()],
      ammProgram.programId
    );
    const poolBaseAta = getAssociatedTokenAddressSync(baseMint, pool, true);
    const poolQuoteAta = getAssociatedTokenAddressSync(NATIVE_MINT, pool, true);
    const poolLpAta = getAssociatedTokenAddressSync(lpMint, pool, true);
    const userLpAta = getAssociatedTokenAddressSync(lpMint, payer.publicKey);

    await ammProgram.methods
      .createPool(0, new BN(initialBase.toString()), new BN(initialQuote.toString()))
      .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })])
      .accountsStrict({
        creator: payer.publicKey,
        baseMint,
        quoteMint: NATIVE_MINT,
        pool,
        lpMint,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        poolLpTokenAccount: poolLpAta,
        userBaseTokenAccount: userBaseAta,
        userQuoteTokenAccount: userQuoteAta,
        userLpTokenAccount: userLpAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    console.log(`Created ${spec.label} pool: ${pool.toBase58()} (baseMint=${baseMint.toBase58()})`);

    for (const buyAmt of spec.buys) {
      const outUnits = buyAmt * baseScale;
      await ammProgram.methods
        .buy(new BN(outUnits.toString()), new BN(Math.round(20 * scale * LAMPORTS_PER_SOL).toString()))
        .accountsStrict({
          user: payer.publicKey,
          globalConfig,
          pool,
          poolBaseTokenAccount: poolBaseAta,
          poolQuoteTokenAccount: poolQuoteAta,
          userBaseTokenAccount: userBaseAta,
          userQuoteTokenAccount: userQuoteAta,
          protocolFeeTokenAccount: protocolFeeAta,
          creatorFeeTokenAccount: userQuoteAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
    }

    for (const sellAmt of spec.sells) {
      const inUnits = sellAmt * baseScale;
      await ammProgram.methods
        .sell(new BN(inUnits.toString()), new BN(1))
        .accountsStrict({
          user: payer.publicKey,
          globalConfig,
          pool,
          poolBaseTokenAccount: poolBaseAta,
          poolQuoteTokenAccount: poolQuoteAta,
          userBaseTokenAccount: userBaseAta,
          userQuoteTokenAccount: userQuoteAta,
          protocolFeeTokenAccount: protocolFeeAta,
          creatorFeeTokenAccount: userQuoteAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();
    }

    // Lock 25% of LP tokens on the first pool (RIPSI/SOL)
    if (i === 0) {
      const lpBal = await connection.getTokenAccountBalance(userLpAta);
      const lockAmt = BigInt(lpBal.value.amount) / 4n;
      const nonce = BigInt(Date.now());
      const [lockRecord] = PublicKey.findProgramAddressSync(
        [Buffer.from("lock"), payer.publicKey.toBuffer(), lpMint.toBuffer(), u64Le(nonce)],
        lockProgram.programId
      );
      const [vault] = PublicKey.findProgramAddressSync(
        [Buffer.from("vault"), lockRecord.toBuffer()],
        lockProgram.programId
      );
      await lockProgram.methods
        .lock(1, new BN(lockAmt.toString()), new BN(nonce.toString()), new BN(20_000_000), false)
        .accountsStrict({
          owner: payer.publicKey,
          lockConfig,
          treasury: lockTreasury,
          pool,
          lpMint,
          ownerToken: userLpAta,
          lockRecord,
          vault,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
      console.log(`Locked ${lockAmt.toString()} LP tokens on RIPSI/SOL: ${lockRecord.toBase58()}`);
    }
  }

  console.log("Seeding complete!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
