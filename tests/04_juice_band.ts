import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  createAssociatedTokenAccountIdempotent,
  mintTo,
} from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import type { JuiceAmm } from "../target/types/juice_amm";
import type { JuiceBand } from "../target/types/juice_band";
import {
  airdropSol,
  createFundedTestPool,
  ensureAmmConfig,
  expectTxFailure,
  getTokenBalance,
  u64Le,
  waitUntilChainTime,
} from "./helpers";

function deriveBandConfig(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("band_config")],
    programId
  )[0];
}

function deriveBandObs(programId: PublicKey, pool: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("obs"), pool.toBuffer()],
    programId
  )[0];
}

function deriveBandPosition(
  programId: PublicKey,
  owner: PublicKey,
  nonce: bigint
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("band"), owner.toBuffer(), u64Le(nonce)],
    programId
  )[0];
}

function deriveBandAuth(programId: PublicKey, position: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("auth"), position.toBuffer()],
    programId
  )[0];
}

function deriveBandEscrows(programId: PublicKey, position: PublicKey) {
  const baseEscrow = PublicKey.findProgramAddressSync(
    [Buffer.from("base"), position.toBuffer()],
    programId
  )[0];
  const quoteEscrow = PublicKey.findProgramAddressSync(
    [Buffer.from("quote"), position.toBuffer()],
    programId
  )[0];
  const lpEscrow = PublicKey.findProgramAddressSync(
    [Buffer.from("lp"), position.toBuffer()],
    programId
  )[0];
  return { baseEscrow, quoteEscrow, lpEscrow };
}

function deriveOwnerStats(programId: PublicKey, owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("owner"), owner.toBuffer()],
    programId
  )[0];
}

describe("juice_band", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const bandProgram = anchor.workspace.JuiceBand as Program<JuiceBand>;
  const ammProgram = anchor.workspace.JuiceAmm as Program<JuiceAmm>;
  const connection = provider.connection;
  const admin = (provider.wallet as anchor.Wallet).payer;

  const owner = Keypair.generate();
  const keeper = Keypair.generate();
  const trader = Keypair.generate();
  const treasury = Keypair.generate();

  let bandConfig: PublicKey;
  let ammConfig: PublicKey;
  let pool: PublicKey;
  let baseMint: PublicKey;
  let quoteMint: PublicKey;
  let lpMint: PublicKey;
  let poolBaseAta: PublicKey;
  let poolQuoteAta: PublicKey;
  let protocolFeeAta: PublicKey;
  let creatorFeeAta: PublicKey;
  let ownerBaseAta: PublicKey;
  let ownerQuoteAta: PublicKey;
  let ownerLpAta: PublicKey;
  let traderBaseAta: PublicKey;
  let traderQuoteAta: PublicKey;

  const POOL_BASE = 50_000_000_000n;
  const POOL_QUOTE = 50_000_000_000n;
  const DEPOSIT_LAMPORTS = 500_000_000n;

  before(async () => {
    await airdropSol(connection, owner.publicKey, 15);
    await airdropSol(connection, keeper.publicKey, 10);
    await airdropSol(connection, trader.publicKey, 10);

    const ammCfg = await ensureAmmConfig(
      ammProgram,
      admin,
      treasury.publicKey
    );
    ammConfig = ammCfg.globalConfig;

    bandConfig = deriveBandConfig(bandProgram.programId);
    await bandProgram.methods
      .initConfig(
        keeper.publicKey,
        treasury.publicKey,
        false,
        new BN(100_000_000),
        new BN("100000000000"),
        new BN("500000000000"),
        new BN("1000000000000"),
        new BN(1_000_000_000),
        new BN(1),
        new BN(7 * 86_400),
        new BN(1_000_000),
        new BN(1_000_000),
        new BN(500_000),
        5
      )
      .accountsPartial({
        admin: admin.publicKey,
        bandConfig,
      })
      .rpc();

    const poolCtx = await createFundedTestPool(
      ammProgram,
      owner,
      ammCfg.protocolFeeRecipient,
      2,
      POOL_BASE,
      POOL_QUOTE,
      10n
    );
    pool = poolCtx.pool;
    baseMint = poolCtx.baseMint;
    quoteMint = poolCtx.quoteMint;
    lpMint = poolCtx.lpMint;
    poolBaseAta = poolCtx.poolBaseTokenAccount;
    poolQuoteAta = poolCtx.poolQuoteTokenAccount;
    protocolFeeAta = poolCtx.protocolFeeAta;
    creatorFeeAta = poolCtx.creatorFeeAta;
    ownerBaseAta = poolCtx.creatorBaseAta;
    ownerQuoteAta = poolCtx.creatorQuoteAta;
    ownerLpAta = poolCtx.creatorLpAta;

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
    await mintTo(
      connection,
      owner,
      baseMint,
      traderBaseAta,
      owner.publicKey,
      POOL_BASE * 2n
    );
    await mintTo(
      connection,
      owner,
      quoteMint,
      traderQuoteAta,
      owner.publicKey,
      POOL_QUOTE * 2n
    );
  });

  it("records pool observations in BandObs ring buffer", async () => {
    const bandObs = deriveBandObs(bandProgram.programId, pool);
    await bandProgram.methods
      .recordObservation()
      .accountsPartial({
        payer: keeper.publicKey,
        pool,
        bandObs,
      })
      .signers([keeper])
      .rpc();

    const obs = await bandProgram.account.bandObs.fetch(bandObs);
    expect(obs.count).to.equal(1);
    expect(obs.entries[0].baseReserve.toString()).to.equal(POOL_BASE.toString());
    expect(obs.entries[0].quoteReserve.toString()).to.equal(
      POOL_QUOTE.toString()
    );
  });

  it("creates band position, enters band via AMM CPI, exits on breach, re-enters, and closes cleanly", async () => {
    const nonce = 1n;
    const position = deriveBandPosition(
      bandProgram.programId,
      owner.publicKey,
      nonce
    );
    const auth = deriveBandAuth(bandProgram.programId, position);
    const { baseEscrow, quoteEscrow, lpEscrow } = deriveBandEscrows(
      bandProgram.programId,
      position
    );
    const ownerStats = deriveOwnerStats(bandProgram.programId, owner.publicKey);

    await bandProgram.methods
      .createPosition(
        new BN(nonce.toString()),
        new BN(DEPOSIT_LAMPORTS.toString()),
        2,
        1000,
        1000,
        200,
        false,
        10_000,
        1,
        new BN(1),
        3,
        200,
        new BN(86_400),
        new BN(0),
        new BN(0)
      )
      .accountsPartial({
        owner: owner.publicKey,
        bandConfig,
        ammConfig,
        pool,
        baseMint,
        quoteMint,
        lpMint,
        position,
        auth,
        baseEscrow,
        quoteEscrow,
        lpEscrow,
        ownerQuoteToken: ownerQuoteAta,
        ownerStats,
      })
      .signers([owner])
      .rpc();

    let pos = await bandProgram.account.position.fetch(position);
    expect(pos.status).to.equal(0);
    expect(pos.active).to.be.true;
    expect(await getTokenBalance(connection, quoteEscrow)).to.equal(
      DEPOSIT_LAMPORTS
    );

    // Update params, top up fee budget, and renew lifetime
    await bandProgram.methods
      .setParams(
        1000,
        1000,
        200,
        false,
        10_000,
        1,
        new BN(1),
        3,
        200,
        true
      )
      .accountsPartial({
        owner: owner.publicKey,
        bandConfig,
        ammConfig,
        position,
      })
      .signers([owner])
      .rpc();

    await bandProgram.methods
      .topUp(new BN(500_000))
      .accountsPartial({
        owner: owner.publicKey,
        position,
        auth,
      })
      .signers([owner])
      .rpc();

    await bandProgram.methods
      .renew(new BN(3600))
      .accountsPartial({
        owner: owner.publicKey,
        bandConfig,
        position,
      })
      .signers([owner])
      .rpc();

    // Keeper calls enter_band -> CPI swap + deposit into juice_amm
    const keeperBalBefore = BigInt(await connection.getBalance(keeper.publicKey));
    await bandProgram.methods
      .enterBand(new BN(1))
      .accountsPartial({
        keeper: keeper.publicKey,
        bandConfig,
        ammConfig,
        position,
        auth,
        baseEscrow,
        quoteEscrow,
        lpEscrow,
        pool,
        lpMint,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        protocolFeeTokenAccount: protocolFeeAta,
        creatorFeeTokenAccount: creatorFeeAta,
      })
      .signers([keeper])
      .rpc();

    pos = await bandProgram.account.position.fetch(position);
    expect(pos.status).to.equal(1);
    expect(pos.reentries).to.equal(1);
    expect(pos.feePaid.toString()).to.equal("1000000");
    expect((await getTokenBalance(connection, lpEscrow)) > 0n).to.be.true;
    expect(
      BigInt(await connection.getBalance(keeper.publicKey)) > keeperBalBefore
    ).to.be.true;

    // Exit while price is still inside band must fail
    await expectTxFailure(
      bandProgram.methods
        .exitBand(new BN(0), new BN(0))
        .accountsPartial({
          keeper: keeper.publicKey,
          bandConfig,
          ammConfig,
          position,
          auth,
          baseEscrow,
          quoteEscrow,
          lpEscrow,
          pool,
          lpMint,
          poolBaseTokenAccount: poolBaseAta,
          poolQuoteTokenAccount: poolQuoteAta,
          protocolFeeTokenAccount: protocolFeeAta,
          creatorFeeTokenAccount: creatorFeeAta,
        })
        .signers([keeper])
        .rpc(),
      /BandConditionNotMet|6024/i
    );

    // Move spot price above upper exit threshold (+12%) via AMM buy
    await ammProgram.methods
      .buy(new BN("5000000000"), new BN("50000000000"))
      .accountsPartial({
        user: trader.publicKey,
        globalConfig: ammConfig,
        pool,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        userBaseTokenAccount: traderBaseAta,
        userQuoteTokenAccount: traderQuoteAta,
        protocolFeeTokenAccount: protocolFeeAta,
        creatorFeeTokenAccount: creatorFeeAta,
      })
      .signers([trader])
      .rpc();

    // Keeper calls exit_band -> CPI withdraw + waitMode=1 sell to quote
    await bandProgram.methods
      .exitBand(new BN(0), new BN(0))
      .accountsPartial({
        keeper: keeper.publicKey,
        bandConfig,
        ammConfig,
        position,
        auth,
        baseEscrow,
        quoteEscrow,
        lpEscrow,
        pool,
        lpMint,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        protocolFeeTokenAccount: protocolFeeAta,
        creatorFeeTokenAccount: creatorFeeAta,
      })
      .signers([keeper])
      .rpc();

    pos = await bandProgram.account.position.fetch(position);
    expect(pos.status).to.equal(2);
    expect(pos.exits).to.equal(1);
    expect(pos.feePaid.toString()).to.equal("2000000");
    expect(await getTokenBalance(connection, lpEscrow)).to.equal(0n);
    expect(await getTokenBalance(connection, baseEscrow)).to.equal(0n);
    expect((await getTokenBalance(connection, quoteEscrow)) > 0n).to.be.true;

    // Move spot price back into re-entry zone via AMM sell & wait >= minGapSecs
    await ammProgram.methods
      .sell(new BN("5000000000"), new BN(1))
      .accountsPartial({
        user: trader.publicKey,
        globalConfig: ammConfig,
        pool,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        userBaseTokenAccount: traderBaseAta,
        userQuoteTokenAccount: traderQuoteAta,
        protocolFeeTokenAccount: protocolFeeAta,
        creatorFeeTokenAccount: creatorFeeAta,
      })
      .signers([trader])
      .rpc();

    await waitUntilChainTime(
      connection,
      Number(pos.lastActionAt.toString()) + 1
    );

    await bandProgram.methods
      .enterBand(new BN(1))
      .accountsPartial({
        keeper: keeper.publicKey,
        bandConfig,
        ammConfig,
        position,
        auth,
        baseEscrow,
        quoteEscrow,
        lpEscrow,
        pool,
        lpMint,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        protocolFeeTokenAccount: protocolFeeAta,
        creatorFeeTokenAccount: creatorFeeAta,
      })
      .signers([keeper])
      .rpc();

    pos = await bandProgram.account.position.fetch(position);
    expect(pos.status).to.equal(1);
    expect(pos.reentries).to.equal(2);

    // Owner withdraws LP directly & deactivates
    await bandProgram.methods
      .ownerWithdraw(true)
      .accountsPartial({
        owner: owner.publicKey,
        position,
        auth,
        baseEscrow,
        quoteEscrow,
        lpEscrow,
        pool,
        lpMint,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
      })
      .signers([owner])
      .rpc();

    pos = await bandProgram.account.position.fetch(position);
    expect(pos.active).to.be.false;
    expect(pos.status).to.equal(2);
    expect(await getTokenBalance(connection, lpEscrow)).to.equal(0n);

    // Owner closes position -> returns escrowed tokens, closes escrows & position, drains auth
    const ownerBaseBefore = await getTokenBalance(connection, ownerBaseAta);
    const ownerQuoteBefore = await getTokenBalance(connection, ownerQuoteAta);

    await bandProgram.methods
      .close()
      .accountsPartial({
        caller: owner.publicKey,
        owner: owner.publicKey,
        keeper: keeper.publicKey,
        bandConfig,
        position,
        auth,
        baseEscrow,
        quoteEscrow,
        lpEscrow,
        ownerBaseToken: ownerBaseAta,
        ownerQuoteToken: ownerQuoteAta,
        ownerLpToken: ownerLpAta,
        ownerStats,
      })
      .signers([owner])
      .rpc();

    expect(await connection.getAccountInfo(position)).to.be.null;
    expect(await connection.getAccountInfo(baseEscrow)).to.be.null;
    expect(await connection.getAccountInfo(quoteEscrow)).to.be.null;
    expect(await connection.getAccountInfo(lpEscrow)).to.be.null;
    expect(await connection.getBalance(auth)).to.equal(0);

    const ownerBaseAfter = await getTokenBalance(connection, ownerBaseAta);
    const ownerQuoteAfter = await getTokenBalance(connection, ownerQuoteAta);
    expect(ownerBaseAfter > ownerBaseBefore).to.be.true;
    expect(ownerQuoteAfter > ownerQuoteBefore).to.be.true;

    const cfgAfter = await bandProgram.account.bandConfig.fetch(bandConfig);
    const statsAfter = await bandProgram.account.ownerStats.fetch(ownerStats);
    expect(cfgAfter.totalOpenLamports.toString()).to.equal("0");
    expect(statsAfter.openLamports.toString()).to.equal("0");
  });
});
