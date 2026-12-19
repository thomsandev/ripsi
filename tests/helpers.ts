import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotent,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  mintTo,
} from "@solana/spl-token";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Signer,
} from "@solana/web3.js";
import { expect } from "chai";
import type { JuiceAmm } from "../target/types/juice_amm";

export const BPS_DENOM = 10_000n;
export const MINIMUM_LIQUIDITY = 100n;

export function u16Le(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n, 0);
  return b;
}

export function u64Le(n: bigint | number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n), 0);
  return b;
}

export function integerSqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + n / x) >> 1n;
  }
  return x;
}

export function ceilDiv(num: bigint, den: bigint): bigint {
  return (num + den - 1n) / den;
}

export async function airdropSol(
  connection: Connection,
  pubkey: PublicKey,
  sol: number
): Promise<void> {
  const sig = await connection.requestAirdrop(pubkey, sol * LAMPORTS_PER_SOL);
  const latest = await connection.getLatestBlockhash();
  await connection.confirmTransaction(
    { signature: sig, ...latest },
    "confirmed"
  );
}

export async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitUntilChainTime(
  connection: Connection,
  targetUnixTs: number,
  timeoutMs = 20_000
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const slot = await connection.getSlot("confirmed");
    const blockTime = await connection.getBlockTime(slot);
    if (blockTime !== null && blockTime >= targetUnixTs) {
      return blockTime;
    }
    await sleepMs(400);
  }
  throw new Error(`Timed out waiting for chain time >= ${targetUnixTs}`);
}

export async function expectTxFailure(
  promise: Promise<unknown>,
  expectedPattern?: RegExp | string
): Promise<void> {
  let failed = false;
  try {
    await promise;
  } catch (err: unknown) {
    failed = true;
    if (expectedPattern) {
      const text =
        err instanceof Error
          ? `${err.message} ${JSON.stringify(err)}`
          : String(err);
      if (typeof expectedPattern === "string") {
        expect(text.toLowerCase()).to.include(expectedPattern.toLowerCase());
      } else {
        expect(text).to.match(expectedPattern);
      }
    }
  }
  expect(failed, "Expected transaction to fail, but it succeeded").to.be.true;
}

export function deriveAmmGlobalConfig(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("global_config")],
    programId
  )[0];
}

export function deriveAmmPoolPda(
  programId: PublicKey,
  index: number,
  creator: PublicKey,
  baseMint: PublicKey,
  quoteMint: PublicKey
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from("pool"),
      u16Le(index),
      creator.toBuffer(),
      baseMint.toBuffer(),
      quoteMint.toBuffer(),
    ],
    programId
  )[0];
}

export function deriveLpMintPda(
  programId: PublicKey,
  pool: PublicKey
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("pool_lp_mint"), pool.toBuffer()],
    programId
  )[0];
}

export async function ensureAmmConfig(
  ammProgram: Program<JuiceAmm>,
  admin: Signer,
  fallbackRecipient: PublicKey
): Promise<{ globalConfig: PublicKey; protocolFeeRecipient: PublicKey }> {
  const globalConfig = deriveAmmGlobalConfig(ammProgram.programId);
  const info = await ammProgram.provider.connection.getAccountInfo(
    globalConfig
  );
  if (!info) {
    await ammProgram.methods
      .initializeConfig(20, 5, 5)
      .accountsPartial({
        admin: admin.publicKey,
        protocolFeeRecipient: fallbackRecipient,
        globalConfig,
      })
      .rpc();
  }
  const cfg = await ammProgram.account.globalConfig.fetch(globalConfig);
  return {
    globalConfig,
    protocolFeeRecipient: cfg.protocolFeeRecipient,
  };
}

export interface CreatedPoolContext {
  baseMint: PublicKey;
  quoteMint: PublicKey;
  pool: PublicKey;
  lpMint: PublicKey;
  poolBaseTokenAccount: PublicKey;
  poolQuoteTokenAccount: PublicKey;
  poolLpTokenAccount: PublicKey;
  creatorBaseAta: PublicKey;
  creatorQuoteAta: PublicKey;
  creatorLpAta: PublicKey;
  protocolFeeAta: PublicKey;
  creatorFeeAta: PublicKey;
}

export async function createFundedTestPool(
  ammProgram: Program<JuiceAmm>,
  payer: Keypair,
  protocolFeeRecipient: PublicKey,
  index: number,
  baseAmount: bigint,
  quoteAmount: bigint,
  extraMintMultiplier = 10n
): Promise<CreatedPoolContext> {
  const connection = ammProgram.provider.connection;
  const baseMint = await createMint(connection, payer, payer.publicKey, null, 6);
  const quoteMint = await createMint(
    connection,
    payer,
    payer.publicKey,
    null,
    9
  );

  const creatorBaseAta = await createAssociatedTokenAccountIdempotent(
    connection,
    payer,
    baseMint,
    payer.publicKey
  );
  const creatorQuoteAta = await createAssociatedTokenAccountIdempotent(
    connection,
    payer,
    quoteMint,
    payer.publicKey
  );

  await mintTo(
    connection,
    payer,
    baseMint,
    creatorBaseAta,
    payer.publicKey,
    baseAmount * extraMintMultiplier
  );
  await mintTo(
    connection,
    payer,
    quoteMint,
    creatorQuoteAta,
    payer.publicKey,
    quoteAmount * extraMintMultiplier
  );

  const pool = deriveAmmPoolPda(
    ammProgram.programId,
    index,
    payer.publicKey,
    baseMint,
    quoteMint
  );
  const lpMint = deriveLpMintPda(ammProgram.programId, pool);
  const poolBaseTokenAccount = getAssociatedTokenAddressSync(
    baseMint,
    pool,
    true
  );
  const poolQuoteTokenAccount = getAssociatedTokenAddressSync(
    quoteMint,
    pool,
    true
  );
  const poolLpTokenAccount = getAssociatedTokenAddressSync(lpMint, pool, true);
  const creatorLpAta = getAssociatedTokenAddressSync(
    lpMint,
    payer.publicKey,
    false
  );

  await ammProgram.methods
    .createPool(
      index,
      new BN(baseAmount.toString()),
      new BN(quoteAmount.toString())
    )
    .accountsPartial({
      creator: payer.publicKey,
      baseMint,
      quoteMint,
      pool,
      lpMint,
      poolBaseTokenAccount,
      poolQuoteTokenAccount,
      poolLpTokenAccount,
      userBaseTokenAccount: creatorBaseAta,
      userQuoteTokenAccount: creatorQuoteAta,
      userLpTokenAccount: creatorLpAta,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    })
    .signers([payer])
    .rpc();

  const protocolFeeAta = await createAssociatedTokenAccountIdempotent(
    connection,
    payer,
    quoteMint,
    protocolFeeRecipient
  );
  const creatorFeeAta = creatorQuoteAta;

  return {
    baseMint,
    quoteMint,
    pool,
    lpMint,
    poolBaseTokenAccount,
    poolQuoteTokenAccount,
    poolLpTokenAccount,
    creatorBaseAta,
    creatorQuoteAta,
    creatorLpAta,
    protocolFeeAta,
    creatorFeeAta,
  };
}

export async function getTokenBalance(
  connection: Connection,
  ata: PublicKey
): Promise<bigint> {
  const acc = await getAccount(connection, ata);
  return acc.amount;
}
