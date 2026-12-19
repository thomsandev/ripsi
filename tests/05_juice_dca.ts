import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import type { JuiceAmm } from "../target/types/juice_amm";
import type { JuiceDca } from "../target/types/juice_dca";
import {
  airdropSol,
  createFundedTestPool,
  ensureAmmConfig,
  expectTxFailure,
  getTokenBalance,
  u64Le,
  waitUntilChainTime,
} from "./helpers";

function deriveDcaConfig(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("dca_config")],
    programId
  )[0];
}

function deriveDcaPlan(
  programId: PublicKey,
  owner: PublicKey,
  nonce: bigint
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("dca"), owner.toBuffer(), u64Le(nonce)],
    programId
  )[0];
}

function deriveDcaAuth(programId: PublicKey, plan: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("dca_auth"), plan.toBuffer()],
    programId
  )[0];
}

function deriveDcaEscrows(programId: PublicKey, plan: PublicKey) {
  const inputEscrow = PublicKey.findProgramAddressSync(
    [Buffer.from("dca_in"), plan.toBuffer()],
    programId
  )[0];
  const outEscrow = PublicKey.findProgramAddressSync(
    [Buffer.from("dca_out"), plan.toBuffer()],
    programId
  )[0];
  return { inputEscrow, outEscrow };
}

function deriveDcaOwnerStats(programId: PublicKey, owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("dca_owner"), owner.toBuffer()],
    programId
  )[0];
}

describe("juice_dca", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const dcaProgram = anchor.workspace.JuiceDca as Program<JuiceDca>;
  const ammProgram = anchor.workspace.JuiceAmm as Program<JuiceAmm>;
  const connection = provider.connection;
  const admin = (provider.wallet as anchor.Wallet).payer;

  const owner = Keypair.generate();
  const keeper = Keypair.generate();
  const treasury = Keypair.generate();

  let dcaConfig: PublicKey;
  let ammConfig: PublicKey;
  let pool: PublicKey;
  let baseMint: PublicKey;
  let quoteMint: PublicKey;
  let poolBaseAta: PublicKey;
  let poolQuoteAta: PublicKey;
  let protocolFeeAta: PublicKey;
  let creatorFeeAta: PublicKey;
  let ownerBaseAta: PublicKey;
  let ownerQuoteAta: PublicKey;

  const POOL_BASE = 50_000_000_000n;
  const POOL_QUOTE = 50_000_000_000n;

  before(async () => {
    await airdropSol(connection, owner.publicKey, 15);
    await airdropSol(connection, keeper.publicKey, 10);

    const ammCfg = await ensureAmmConfig(
      ammProgram,
      admin,
      treasury.publicKey
    );
    ammConfig = ammCfg.globalConfig;

    dcaConfig = deriveDcaConfig(dcaProgram.programId);
    await dcaProgram.methods
      .initConfig(
        keeper.publicKey,
        treasury.publicKey,
        false,
        new BN(2),
        new BN(3600),
        new BN(500_000),
        5,
        new BN(10_000_000),
        new BN("50000000000"),
        new BN("100000000000"),
        new BN("200000000000"),
        new BN("1000000000000")
      )
      .accountsPartial({
        admin: admin.publicKey,
        dcaConfig,
      })
      .rpc();

    const poolCtx = await createFundedTestPool(
      ammProgram,
      owner,
      ammCfg.protocolFeeRecipient,
      3,
      POOL_BASE,
      POOL_QUOTE,
      10n
    );
    pool = poolCtx.pool;
    baseMint = poolCtx.baseMint;
    quoteMint = poolCtx.quoteMint;
    poolBaseAta = poolCtx.poolBaseTokenAccount;
    poolQuoteAta = poolCtx.poolQuoteTokenAccount;
    protocolFeeAta = poolCtx.protocolFeeAta;
    creatorFeeAta = poolCtx.creatorFeeAta;
    ownerBaseAta = poolCtx.creatorBaseAta;
    ownerQuoteAta = poolCtx.creatorQuoteAta;
  });

  it("executes buy DCA slices to completion with interval guard and closes cleanly", async () => {
    const nonce = 1n;
    const totalIn = 200_000_000n;
    const plan = deriveDcaPlan(dcaProgram.programId, owner.publicKey, nonce);
    const auth = deriveDcaAuth(dcaProgram.programId, plan);
    const { inputEscrow, outEscrow } = deriveDcaEscrows(
      dcaProgram.programId,
      plan
    );
    const ownerStats = deriveDcaOwnerStats(
      dcaProgram.programId,
      owner.publicKey
    );

    await dcaProgram.methods
      .createPlan(
        new BN(nonce.toString()),
        0,
        new BN(totalIn.toString()),
        2,
        new BN(2),
        new BN(0),
        200,
        new BN(0),
        new BN(0)
      )
      .accountsPartial({
        owner: owner.publicKey,
        dcaConfig,
        pool,
        inputMint: quoteMint,
        outputMint: baseMint,
        plan,
        auth,
        inputEscrow,
        outEscrow,
        ownerInToken: ownerQuoteAta,
        ownerStats,
      })
      .signers([owner])
      .rpc();

    let planAcc = await dcaProgram.account.dcaPlan.fetch(plan);
    expect(planAcc.status).to.equal(0);
    expect(planAcc.fillsDone).to.equal(0);
    expect(await getTokenBalance(connection, inputEscrow)).to.equal(totalIn);

    const ownerBaseBefore = await getTokenBalance(connection, ownerBaseAta);
    const keeperBalBefore = BigInt(await connection.getBalance(keeper.publicKey));

    // Slice 1 of 2
    await dcaProgram.methods
      .executeSlice(new BN(1))
      .accountsPartial({
        keeper: keeper.publicKey,
        dcaConfig,
        ammConfig,
        plan,
        auth,
        inputEscrow,
        outEscrow,
        ownerOutTokenAccount: ownerBaseAta,
        ownerStats,
        pool,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        protocolFeeTokenAccount: protocolFeeAta,
        creatorFeeTokenAccount: creatorFeeAta,
      })
      .signers([keeper])
      .rpc();

    planAcc = await dcaProgram.account.dcaPlan.fetch(plan);
    expect(planAcc.fillsDone).to.equal(1);
    expect(BigInt(planAcc.spentIn.toString()) > 0n).to.be.true;
    expect(BigInt(planAcc.receivedOut.toString()) > 0n).to.be.true;
    expect(planAcc.keeperFeePaid.toString()).to.equal("500000");
    expect(
      BigInt(await connection.getBalance(keeper.publicKey)) > keeperBalBefore
    ).to.be.true;
    expect(await getTokenBalance(connection, ownerBaseAta)).to.equal(
      ownerBaseBefore + BigInt(planAcc.receivedOut.toString())
    );

    // Immediate slice 2 must fail with TooEarly
    await expectTxFailure(
      dcaProgram.methods
        .executeSlice(new BN(1))
        .accountsPartial({
          keeper: keeper.publicKey,
          dcaConfig,
          ammConfig,
          plan,
          auth,
          inputEscrow,
          outEscrow,
          ownerOutTokenAccount: ownerBaseAta,
          ownerStats,
          pool,
          poolBaseTokenAccount: poolBaseAta,
          poolQuoteTokenAccount: poolQuoteAta,
          protocolFeeTokenAccount: protocolFeeAta,
          creatorFeeTokenAccount: creatorFeeAta,
        })
        .signers([keeper])
        .rpc(),
      /TooEarly|6019/i
    );

    // Wait for nextFillAt
    await waitUntilChainTime(
      connection,
      Number(planAcc.nextFillAt.toString())
    );

    // Slice 2 of 2
    await dcaProgram.methods
      .executeSlice(new BN(1))
      .accountsPartial({
        keeper: keeper.publicKey,
        dcaConfig,
        ammConfig,
        plan,
        auth,
        inputEscrow,
        outEscrow,
        ownerOutTokenAccount: ownerBaseAta,
        ownerStats,
        pool,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        protocolFeeTokenAccount: protocolFeeAta,
        creatorFeeTokenAccount: creatorFeeAta,
      })
      .signers([keeper])
      .rpc();

    planAcc = await dcaProgram.account.dcaPlan.fetch(plan);
    expect(planAcc.fillsDone).to.equal(2);
    expect(planAcc.status).to.equal(1);
    expect(await getTokenBalance(connection, ownerBaseAta)).to.equal(
      ownerBaseBefore + BigInt(planAcc.receivedOut.toString())
    );

    const cfgAfterDone = await dcaProgram.account.dcaConfig.fetch(dcaConfig);
    const statsAfterDone = await dcaProgram.account.dcaOwnerStats.fetch(
      ownerStats
    );
    expect(cfgAfterDone.totalOpenLamports.toString()).to.equal("0");
    expect(statsAfterDone.openLamports.toString()).to.equal("0");

    // Close completed plan
    await dcaProgram.methods
      .closePlan()
      .accountsPartial({
        caller: owner.publicKey,
        owner: owner.publicKey,
        dcaConfig,
        plan,
        auth,
        inputEscrow,
        outEscrow,
        ownerInTokenAccount: ownerQuoteAta,
        ownerOutTokenAccount: ownerBaseAta,
        ownerStats,
      })
      .signers([owner])
      .rpc();

    expect(await connection.getAccountInfo(plan)).to.be.null;
    expect(await connection.getAccountInfo(inputEscrow)).to.be.null;
    expect(await connection.getAccountInfo(outEscrow)).to.be.null;
    expect(await connection.getBalance(auth)).to.equal(0);
  });

  it("enforces price limit, executes sell DCA slice, and refunds on close_plan", async () => {
    const ownerStats = deriveDcaOwnerStats(
      dcaProgram.programId,
      owner.publicKey
    );

    // Plan 2: sell with unreachable high limit price (quote/base >= 10)
    const nonceLimit = 2n;
    const planLimit = deriveDcaPlan(
      dcaProgram.programId,
      owner.publicKey,
      nonceLimit
    );
    const authLimit = deriveDcaAuth(dcaProgram.programId, planLimit);
    const escLimit = deriveDcaEscrows(dcaProgram.programId, planLimit);

    await dcaProgram.methods
      .createPlan(
        new BN(nonceLimit.toString()),
        1,
        new BN("200000000"),
        2,
        new BN(2),
        new BN(0),
        200,
        new BN(10),
        new BN(1)
      )
      .accountsPartial({
        owner: owner.publicKey,
        dcaConfig,
        pool,
        inputMint: baseMint,
        outputMint: quoteMint,
        plan: planLimit,
        auth: authLimit,
        inputEscrow: escLimit.inputEscrow,
        outEscrow: escLimit.outEscrow,
        ownerInToken: ownerBaseAta,
        ownerStats,
      })
      .signers([owner])
      .rpc();

    await expectTxFailure(
      dcaProgram.methods
        .executeSlice(new BN(1))
        .accountsPartial({
          keeper: keeper.publicKey,
          dcaConfig,
          ammConfig,
          plan: planLimit,
          auth: authLimit,
          inputEscrow: escLimit.inputEscrow,
          outEscrow: escLimit.outEscrow,
          ownerOutTokenAccount: ownerQuoteAta,
          ownerStats,
          pool,
          poolBaseTokenAccount: poolBaseAta,
          poolQuoteTokenAccount: poolQuoteAta,
          protocolFeeTokenAccount: protocolFeeAta,
          creatorFeeTokenAccount: creatorFeeAta,
        })
        .signers([keeper])
        .rpc(),
      /PriceLimitNotMet|6022/i
    );

    await dcaProgram.methods
      .closePlan()
      .accountsPartial({
        caller: owner.publicKey,
        owner: owner.publicKey,
        dcaConfig,
        plan: planLimit,
        auth: authLimit,
        inputEscrow: escLimit.inputEscrow,
        outEscrow: escLimit.outEscrow,
        ownerInTokenAccount: ownerBaseAta,
        ownerOutTokenAccount: ownerQuoteAta,
        ownerStats,
      })
      .signers([owner])
      .rpc();

    // Plan 3: sell without price limit -> execute 1 slice -> close early & verify refund
    const nonceSell = 3n;
    const totalSellIn = 200_000_000n;
    const planSell = deriveDcaPlan(
      dcaProgram.programId,
      owner.publicKey,
      nonceSell
    );
    const authSell = deriveDcaAuth(dcaProgram.programId, planSell);
    const escSell = deriveDcaEscrows(dcaProgram.programId, planSell);

    await dcaProgram.methods
      .createPlan(
        new BN(nonceSell.toString()),
        1,
        new BN(totalSellIn.toString()),
        2,
        new BN(2),
        new BN(0),
        200,
        new BN(0),
        new BN(0)
      )
      .accountsPartial({
        owner: owner.publicKey,
        dcaConfig,
        pool,
        inputMint: baseMint,
        outputMint: quoteMint,
        plan: planSell,
        auth: authSell,
        inputEscrow: escSell.inputEscrow,
        outEscrow: escSell.outEscrow,
        ownerInToken: ownerBaseAta,
        ownerStats,
      })
      .signers([owner])
      .rpc();

    const ownerQuoteBefore = await getTokenBalance(connection, ownerQuoteAta);
    await dcaProgram.methods
      .executeSlice(new BN(1))
      .accountsPartial({
        keeper: keeper.publicKey,
        dcaConfig,
        ammConfig,
        plan: planSell,
        auth: authSell,
        inputEscrow: escSell.inputEscrow,
        outEscrow: escSell.outEscrow,
        ownerOutTokenAccount: ownerQuoteAta,
        ownerStats,
        pool,
        poolBaseTokenAccount: poolBaseAta,
        poolQuoteTokenAccount: poolQuoteAta,
        protocolFeeTokenAccount: protocolFeeAta,
        creatorFeeTokenAccount: creatorFeeAta,
      })
      .signers([keeper])
      .rpc();

    const sellAcc = await dcaProgram.account.dcaPlan.fetch(planSell);
    expect(sellAcc.fillsDone).to.equal(1);
    expect(sellAcc.spentIn.toString()).to.equal("100000000");
    expect(
      (await getTokenBalance(connection, ownerQuoteAta)) > ownerQuoteBefore
    ).to.be.true;

    const ownerBaseBeforeCancel = await getTokenBalance(
      connection,
      ownerBaseAta
    );
    await dcaProgram.methods
      .closePlan()
      .accountsPartial({
        caller: owner.publicKey,
        owner: owner.publicKey,
        dcaConfig,
        plan: planSell,
        auth: authSell,
        inputEscrow: escSell.inputEscrow,
        outEscrow: escSell.outEscrow,
        ownerInTokenAccount: ownerBaseAta,
        ownerOutTokenAccount: ownerQuoteAta,
        ownerStats,
      })
      .signers([owner])
      .rpc();

    expect(await getTokenBalance(connection, ownerBaseAta)).to.equal(
      ownerBaseBeforeCancel + 100_000_000n
    );
    expect(await connection.getAccountInfo(planSell)).to.be.null;
    expect(await connection.getBalance(authSell)).to.equal(0);

    const cfgFinal = await dcaProgram.account.dcaConfig.fetch(dcaConfig);
    const statsFinal = await dcaProgram.account.dcaOwnerStats.fetch(ownerStats);
    expect(cfgFinal.totalOpenLamports.toString()).to.equal("0");
    expect(statsFinal.openLamports.toString()).to.equal("0");
  });
});
