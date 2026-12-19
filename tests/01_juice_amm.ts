import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotent,
  createMint,
  getAssociatedTokenAddressSync,
  mintTo,
} from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import type { JuiceAmm } from "../target/types/juice_amm";
import {
  BPS_DENOM,
  MINIMUM_LIQUIDITY,
  airdropSol,
  ceilDiv,
  deriveAmmPoolPda,
  deriveLpMintPda,
  ensureAmmConfig,
  expectTxFailure,
  getTokenBalance,
  integerSqrt,
} from "./helpers";

describe("juice_amm", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.JuiceAmm as Program<JuiceAmm>;
  const connection = provider.connection;
  const admin = (provider.wallet as anchor.Wallet).payer;

  const creator = Keypair.generate();
  const trader = Keypair.generate();
  const feeRecipientKeypair = Keypair.generate();

  let globalConfig: PublicKey;
  let protocolFeeRecipient: PublicKey;
  let baseMint: PublicKey;
  let quoteMint: PublicKey;
  let pool: PublicKey;
  let lpMint: PublicKey;
  let poolBaseAta: PublicKey;
  let poolQuoteAta: PublicKey;
  let poolLpAta: PublicKey;
  let creatorBaseAta: PublicKey;
  let creatorQuoteAta: PublicKey;
  let creatorLpAta: PublicKey;
  let traderBaseAta: PublicKey;
  let traderQuoteAta: PublicKey;
  let traderLpAta: PublicKey;
  let protocolFeeAta: PublicKey;

  const INITIAL_BASE = 1_000_000_000n;
  const INITIAL_QUOTE = 10_000_000_000n;

  before(async () => {
    await airdropSol(connection, creator.publicKey, 10);
    await airdropSol(connection, trader.publicKey, 10);

    const cfgRes = await ensureAmmConfig(
      program,
      admin,
      feeRecipientKeypair.publicKey
    );
    globalConfig = cfgRes.globalConfig;
    protocolFeeRecipient = cfgRes.protocolFeeRecipient;

    baseMint = await createMint(connection, creator, creator.publicKey, null, 6);
    quoteMint = await createMint(
      connection,
      creator,
      creator.publicKey,
      null,
      9
    );

    creatorBaseAta = await createAssociatedTokenAccountIdempotent(
      connection,
      creator,
      baseMint,
      creator.publicKey
    );
    creatorQuoteAta = await createAssociatedTokenAccountIdempotent(
      connection,
      creator,
      quoteMint,
      creator.publicKey
    );
    traderBaseAta = await createAssociatedTokenAccountIdempotent(
      connection,
      trader,
      baseMint,
      trader.publicKey
    );
    traderQuoteAta = await createAssociatedTokenAccountIdempotent(
      connection,
      trader,
      quoteMint,
      trader.publicKey
    );
    protocolFeeAta = await createAssociatedTokenAccountIdempotent(
      connection,
      creator,
      quoteMint,
      protocolFeeRecipient
    );

    await mintTo(
      connection,
      creator,
      baseMint,
      creatorBaseAta,
      creator.publicKey,
      INITIAL_BASE * 5n
    );
    await mintTo(
      connection,
      creator,
      quoteMint,
      creatorQuoteAta,
      creator.publicKey,
      INITIAL_QUOTE * 5n
    );
    await mintTo(
      connection,
      creator,
      baseMint,
      traderBaseAta,
      creator.publicKey,
      INITIAL_BASE * 5n
    );
    await mintTo(
      connection,
      creator,
      quoteMint,
      traderQuoteAta,
      creator.publicKey,
      INITIAL_QUOTE * 5n
    );

    pool = deriveAmmPoolPda(
      program.programId,
      0,
      creator.publicKey,
      baseMint,
      quoteMint
    );
    lpMint = deriveLpMintPda(program.programId, pool);
    poolBaseAta = getAssociatedTokenAddressSync(baseMint, pool, true);
    poolQuoteAta = getAssociatedTokenAddressSync(quoteMint, pool, true);
    poolLpAta = getAssociatedTokenAddressSync(lpMint, pool, true);
    creatorLpAta = getAssociatedTokenAddressSync(
      lpMint,
      creator.publicKey,
      false
    );
  });

  it("initializes global config with 20/5/5 bps fees", async () => {
    const cfg = await program.account.globalConfig.fetch(globalConfig);
    expect(cfg.lpFeeBps).to.equal(20);
    expect(cfg.protocolFeeBps).to.equal(5);
    expect(cfg.creatorFeeBps).to.equal(5);
  });

  it("creates a pool and locks MINIMUM_LIQUIDITY = 100", async () => {
    await program.methods
      .createPool(
        0,
        new BN(INITIAL_BASE.toString()),
        new BN(INITIAL_QUOTE.toString())
      )
      .accountsPartial({
        creator: creator.publicKey,
        baseMint,
        quoteMint,
        pool,
        lpMint,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        poolLpTokenAccount: poolLpAta,
        userBaseTokenAccount: creatorBaseAta,
        userQuoteTokenAccount: creatorQuoteAta,
        userLpTokenAccount: creatorLpAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      })
      .signers([creator])
      .rpc();

    const poolAcc = await program.account.pool.fetch(pool);
    const expectedInitLp = integerSqrt(INITIAL_BASE * INITIAL_QUOTE);
    expect(poolAcc.baseReserve.toString()).to.equal(INITIAL_BASE.toString());
    expect(poolAcc.quoteReserve.toString()).to.equal(INITIAL_QUOTE.toString());
    expect(poolAcc.lpSupply.toString()).to.equal(expectedInitLp.toString());

    const lockedLp = await getTokenBalance(connection, poolLpAta);
    const creatorLp = await getTokenBalance(connection, creatorLpAta);
    expect(lockedLp).to.equal(MINIMUM_LIQUIDITY);
    expect(creatorLp).to.equal(expectedInitLp - MINIMUM_LIQUIDITY);

    traderLpAta = await createAssociatedTokenAccountIdempotent(
      connection,
      trader,
      lpMint,
      trader.publicKey
    );
  });

  it("executes buy preserving k_after >= k_before and splits fees accurately", async () => {
    const cfg = await program.account.globalConfig.fetch(globalConfig);
    const poolBefore = await program.account.pool.fetch(pool);
    const bBefore = BigInt(poolBefore.baseReserve.toString());
    const qBefore = BigInt(poolBefore.quoteReserve.toString());
    const kBefore = bBefore * qBefore;

    const protoBefore = await getTokenBalance(connection, protocolFeeAta);
    const creatorBefore = await getTokenBalance(connection, creatorQuoteAta);
    const traderBaseBefore = await getTokenBalance(connection, traderBaseAta);

    const baseOut = 50_000_000n;
    const quoteInNet = ceilDiv(qBefore * baseOut, bBefore - baseOut);
    const lpFee = ceilDiv(quoteInNet * BigInt(cfg.lpFeeBps), BPS_DENOM);
    const protocolFee = ceilDiv(
      quoteInNet * BigInt(cfg.protocolFeeBps),
      BPS_DENOM
    );
    const creatorFee = ceilDiv(
      quoteInNet * BigInt(cfg.creatorFeeBps),
      BPS_DENOM
    );
    const totalQuoteIn = quoteInNet + lpFee + protocolFee + creatorFee;

    // Slippage guard rejection when maxQuoteIn is 1 lamport too low
    await expectTxFailure(
      program.methods
        .buy(
          new BN(baseOut.toString()),
          new BN((totalQuoteIn - 1n).toString())
        )
        .accountsPartial({
          user: trader.publicKey,
          globalConfig,
          pool,
          poolBaseTokenAccount: poolBaseAta,
          poolQuoteTokenAccount: poolQuoteAta,
          userBaseTokenAccount: traderBaseAta,
          userQuoteTokenAccount: traderQuoteAta,
          protocolFeeTokenAccount: protocolFeeAta,
          creatorFeeTokenAccount: creatorQuoteAta,
        })
        .signers([trader])
        .rpc(),
      /SlippageExceeded|6005/i
    );

    await program.methods
      .buy(new BN(baseOut.toString()), new BN(totalQuoteIn.toString()))
      .accountsPartial({
        user: trader.publicKey,
        globalConfig,
        pool,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        userBaseTokenAccount: traderBaseAta,
        userQuoteTokenAccount: traderQuoteAta,
        protocolFeeTokenAccount: protocolFeeAta,
        creatorFeeTokenAccount: creatorQuoteAta,
      })
      .signers([trader])
      .rpc();

    const poolAfter = await program.account.pool.fetch(pool);
    const bAfter = BigInt(poolAfter.baseReserve.toString());
    const qAfter = BigInt(poolAfter.quoteReserve.toString());
    const kAfter = bAfter * qAfter;

    expect(kAfter >= kBefore, "Constant product k decreased on buy").to.be.true;
    expect(bBefore - bAfter).to.equal(baseOut);
    expect(qAfter - qBefore).to.equal(quoteInNet + lpFee);
    expect(await getTokenBalance(connection, protocolFeeAta)).to.equal(
      protoBefore + protocolFee
    );
    expect(await getTokenBalance(connection, creatorQuoteAta)).to.equal(
      creatorBefore + creatorFee
    );
    expect(await getTokenBalance(connection, traderBaseAta)).to.equal(
      traderBaseBefore + baseOut
    );
  });

  it("executes sell preserving k_after >= k_before and enforces slippage", async () => {
    const cfg = await program.account.globalConfig.fetch(globalConfig);
    const poolBefore = await program.account.pool.fetch(pool);
    const bBefore = BigInt(poolBefore.baseReserve.toString());
    const qBefore = BigInt(poolBefore.quoteReserve.toString());
    const kBefore = bBefore * qBefore;

    const protoBefore = await getTokenBalance(connection, protocolFeeAta);
    const creatorBefore = await getTokenBalance(connection, creatorQuoteAta);
    const traderQuoteBefore = await getTokenBalance(connection, traderQuoteAta);

    const baseIn = 25_000_000n;
    const quoteOutGross = (qBefore * baseIn) / (bBefore + baseIn);
    const lpFee = ceilDiv(quoteOutGross * BigInt(cfg.lpFeeBps), BPS_DENOM);
    const protocolFee = ceilDiv(
      quoteOutGross * BigInt(cfg.protocolFeeBps),
      BPS_DENOM
    );
    const creatorFee = ceilDiv(
      quoteOutGross * BigInt(cfg.creatorFeeBps),
      BPS_DENOM
    );
    const userQuoteOut = quoteOutGross - lpFee - protocolFee - creatorFee;

    await expectTxFailure(
      program.methods
        .sell(
          new BN(baseIn.toString()),
          new BN((userQuoteOut + 1n).toString())
        )
        .accountsPartial({
          user: trader.publicKey,
          globalConfig,
          pool,
          poolBaseTokenAccount: poolBaseAta,
          poolQuoteTokenAccount: poolQuoteAta,
          userBaseTokenAccount: traderBaseAta,
          userQuoteTokenAccount: traderQuoteAta,
          protocolFeeTokenAccount: protocolFeeAta,
          creatorFeeTokenAccount: creatorQuoteAta,
        })
        .signers([trader])
        .rpc(),
      /SlippageExceeded|6005/i
    );

    await program.methods
      .sell(new BN(baseIn.toString()), new BN(userQuoteOut.toString()))
      .accountsPartial({
        user: trader.publicKey,
        globalConfig,
        pool,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        userBaseTokenAccount: traderBaseAta,
        userQuoteTokenAccount: traderQuoteAta,
        protocolFeeTokenAccount: protocolFeeAta,
        creatorFeeTokenAccount: creatorQuoteAta,
      })
      .signers([trader])
      .rpc();

    const poolAfter = await program.account.pool.fetch(pool);
    const bAfter = BigInt(poolAfter.baseReserve.toString());
    const qAfter = BigInt(poolAfter.quoteReserve.toString());
    const kAfter = bAfter * qAfter;

    expect(kAfter >= kBefore, "Constant product k decreased on sell").to.be
      .true;
    expect(bAfter - bBefore).to.equal(baseIn);
    expect(qBefore - qAfter).to.equal(userQuoteOut + protocolFee + creatorFee);
    expect(await getTokenBalance(connection, protocolFeeAta)).to.equal(
      protoBefore + protocolFee
    );
    expect(await getTokenBalance(connection, creatorQuoteAta)).to.equal(
      creatorBefore + creatorFee
    );
    expect(await getTokenBalance(connection, traderQuoteAta)).to.equal(
      traderQuoteBefore + userQuoteOut
    );
  });

  it("supports proportional deposit and withdraw with slippage and zero/min-liquidity guards", async () => {
    const poolBefore = await program.account.pool.fetch(pool);
    const bBefore = BigInt(poolBefore.baseReserve.toString());
    const qBefore = BigInt(poolBefore.quoteReserve.toString());
    const lpSupplyBefore = BigInt(poolBefore.lpSupply.toString());

    const lpOut = 100_000_000n;
    const expectedBaseIn = ceilDiv(lpOut * bBefore, lpSupplyBefore);
    const expectedQuoteIn = ceilDiv(lpOut * qBefore, lpSupplyBefore);

    await expectTxFailure(
      program.methods
        .deposit(
          new BN(lpOut.toString()),
          new BN(expectedBaseIn.toString()),
          new BN((expectedQuoteIn - 1n).toString())
        )
        .accountsPartial({
          user: trader.publicKey,
          pool,
          lpMint,
          poolBaseTokenAccount: poolBaseAta,
          poolQuoteTokenAccount: poolQuoteAta,
          userBaseTokenAccount: traderBaseAta,
          userQuoteTokenAccount: traderQuoteAta,
          userLpTokenAccount: traderLpAta,
        })
        .signers([trader])
        .rpc(),
      /SlippageExceeded|6005/i
    );

    await program.methods
      .deposit(
        new BN(lpOut.toString()),
        new BN(expectedBaseIn.toString()),
        new BN(expectedQuoteIn.toString())
      )
      .accountsPartial({
        user: trader.publicKey,
        pool,
        lpMint,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        userBaseTokenAccount: traderBaseAta,
        userQuoteTokenAccount: traderQuoteAta,
        userLpTokenAccount: traderLpAta,
      })
      .signers([trader])
      .rpc();

    expect(await getTokenBalance(connection, traderLpAta)).to.equal(lpOut);
    const poolAfterDep = await program.account.pool.fetch(pool);
    expect(poolAfterDep.lpSupply.toString()).to.equal(
      (lpSupplyBefore + lpOut).toString()
    );

    // Withdraw half
    const lpIn = 50_000_000n;
    const bDep = BigInt(poolAfterDep.baseReserve.toString());
    const qDep = BigInt(poolAfterDep.quoteReserve.toString());
    const lpSupplyDep = BigInt(poolAfterDep.lpSupply.toString());
    const expectedBaseOut = (lpIn * bDep) / lpSupplyDep;
    const expectedQuoteOut = (lpIn * qDep) / lpSupplyDep;

    await expectTxFailure(
      program.methods
        .withdraw(
          new BN(0),
          new BN(0),
          new BN(0)
        )
        .accountsPartial({
          user: trader.publicKey,
          pool,
          lpMint,
          poolBaseTokenAccount: poolBaseAta,
          poolQuoteTokenAccount: poolQuoteAta,
          userBaseTokenAccount: traderBaseAta,
          userQuoteTokenAccount: traderQuoteAta,
          userLpTokenAccount: traderLpAta,
        })
        .signers([trader])
        .rpc(),
      /ZeroAmount|6000/i
    );

    await expectTxFailure(
      program.methods
        .withdraw(
          new BN(lpSupplyDep.toString()),
          new BN(0),
          new BN(0)
        )
        .accountsPartial({
          user: trader.publicKey,
          pool,
          lpMint,
          poolBaseTokenAccount: poolBaseAta,
          poolQuoteTokenAccount: poolQuoteAta,
          userBaseTokenAccount: traderBaseAta,
          userQuoteTokenAccount: traderQuoteAta,
          userLpTokenAccount: traderLpAta,
        })
        .signers([trader])
        .rpc(),
      /InsufficientLiquidity|6004/i
    );

    await expectTxFailure(
      program.methods
        .withdraw(
          new BN(lpIn.toString()),
          new BN(expectedBaseOut.toString()),
          new BN((expectedQuoteOut + 1n).toString())
        )
        .accountsPartial({
          user: trader.publicKey,
          pool,
          lpMint,
          poolBaseTokenAccount: poolBaseAta,
          poolQuoteTokenAccount: poolQuoteAta,
          userBaseTokenAccount: traderBaseAta,
          userQuoteTokenAccount: traderQuoteAta,
          userLpTokenAccount: traderLpAta,
        })
        .signers([trader])
        .rpc(),
      /SlippageExceeded|6005/i
    );

    await program.methods
      .withdraw(
        new BN(lpIn.toString()),
        new BN(expectedBaseOut.toString()),
        new BN(expectedQuoteOut.toString())
      )
      .accountsPartial({
        user: trader.publicKey,
        pool,
        lpMint,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        userBaseTokenAccount: traderBaseAta,
        userQuoteTokenAccount: traderQuoteAta,
        userLpTokenAccount: traderLpAta,
      })
      .signers([trader])
      .rpc();

    expect(await getTokenBalance(connection, traderLpAta)).to.equal(
      lpOut - lpIn
    );
    const poolAfterWd = await program.account.pool.fetch(pool);
    expect(poolAfterWd.lpSupply.toString()).to.equal(
      (lpSupplyDep - lpIn).toString()
    );
    expect(poolAfterWd.baseReserve.toString()).to.equal(
      (bDep - expectedBaseOut).toString()
    );
    expect(poolAfterWd.quoteReserve.toString()).to.equal(
      (qDep - expectedQuoteOut).toString()
    );
  });
});
