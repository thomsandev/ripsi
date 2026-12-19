import * as anchor from "@coral-xyz/anchor";
import { BN, Program } from "@coral-xyz/anchor";
import {
  createAssociatedTokenAccountIdempotent,
  createMint,
  mintTo,
} from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "chai";
import type { JuiceStaking } from "../target/types/juice_staking";
import {
  airdropSol,
  expectTxFailure,
  getTokenBalance,
  u16Le,
  waitUntilChainTime,
} from "./helpers";

function deriveStakeConfig(programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("stake_config")],
    programId
  )[0];
}

function deriveStakePool(
  programId: PublicKey,
  stakeMint: PublicKey,
  rewardMint: PublicKey,
  index: number
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from("stake_pool"),
      stakeMint.toBuffer(),
      rewardMint.toBuffer(),
      u16Le(index),
    ],
    programId
  )[0];
}

function deriveStakeVault(programId: PublicKey, stakePool: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("stake_vault"), stakePool.toBuffer()],
    programId
  )[0];
}

function deriveRewardVault(
  programId: PublicKey,
  stakePool: PublicKey
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("reward_vault"), stakePool.toBuffer()],
    programId
  )[0];
}

function deriveUserStake(
  programId: PublicKey,
  stakePool: PublicKey,
  owner: PublicKey
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("user_stake"), stakePool.toBuffer(), owner.toBuffer()],
    programId
  )[0];
}

describe("juice_staking", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.JuiceStaking as Program<JuiceStaking>;
  const connection = provider.connection;
  const admin = (provider.wallet as anchor.Wallet).payer;

  const stakerA = Keypair.generate();
  const stakerB = Keypair.generate();

  let stakeConfig: PublicKey;
  let stakeMint: PublicKey;
  let rewardMint: PublicKey;
  let stakePool: PublicKey;
  let stakeVault: PublicKey;
  let rewardVault: PublicKey;

  let adminRewardAta: PublicKey;
  let stakerAStakeAta: PublicKey;
  let stakerARewardAta: PublicKey;
  let stakerBStakeAta: PublicKey;
  let stakerBRewardAta: PublicKey;

  const FUND_AMOUNT = 1_000_000_000n;
  const DURATION_SECS = 100;

  before(async () => {
    await airdropSol(connection, stakerA.publicKey, 10);
    await airdropSol(connection, stakerB.publicKey, 10);

    stakeConfig = deriveStakeConfig(program.programId);
    await program.methods
      .initializeConfig()
      .accountsPartial({
        admin: admin.publicKey,
        stakeConfig,
      })
      .rpc();

    stakeMint = await createMint(connection, admin, admin.publicKey, null, 9);
    rewardMint = await createMint(connection, admin, admin.publicKey, null, 6);

    adminRewardAta = await createAssociatedTokenAccountIdempotent(
      connection,
      admin,
      rewardMint,
      admin.publicKey
    );
    stakerAStakeAta = await createAssociatedTokenAccountIdempotent(
      connection,
      admin,
      stakeMint,
      stakerA.publicKey
    );
    stakerARewardAta = await createAssociatedTokenAccountIdempotent(
      connection,
      admin,
      rewardMint,
      stakerA.publicKey
    );
    stakerBStakeAta = await createAssociatedTokenAccountIdempotent(
      connection,
      admin,
      stakeMint,
      stakerB.publicKey
    );
    stakerBRewardAta = await createAssociatedTokenAccountIdempotent(
      connection,
      admin,
      rewardMint,
      stakerB.publicKey
    );

    await mintTo(
      connection,
      admin,
      rewardMint,
      adminRewardAta,
      admin.publicKey,
      FUND_AMOUNT * 2n
    );
    await mintTo(
      connection,
      admin,
      stakeMint,
      stakerAStakeAta,
      admin.publicKey,
      1_000_000_000n
    );
    await mintTo(
      connection,
      admin,
      stakeMint,
      stakerBStakeAta,
      admin.publicKey,
      1_000_000_000n
    );

    stakePool = deriveStakePool(program.programId, stakeMint, rewardMint, 0);
    stakeVault = deriveStakeVault(program.programId, stakePool);
    rewardVault = deriveRewardVault(program.programId, stakePool);
  });

  it("initializes stake pool and funds rewards", async () => {
    await program.methods
      .initializePool(0)
      .accountsPartial({
        admin: admin.publicKey,
        stakeConfig,
        stakeMint,
        rewardMint,
        stakePool,
        stakeVault,
        rewardVault,
      })
      .rpc();

    // Unauthorized fund_rewards must fail
    await expectTxFailure(
      program.methods
        .fundRewards(new BN(1_000), new BN(10))
        .accountsPartial({
          authority: stakerA.publicKey,
          stakeConfig,
          stakePool,
          rewardVault,
          funderRewardToken: stakerARewardAta,
        })
        .signers([stakerA])
        .rpc(),
      /Unauthorized|6000/i
    );

    await program.methods
      .fundRewards(new BN(FUND_AMOUNT.toString()), new BN(DURATION_SECS))
      .accountsPartial({
        authority: admin.publicKey,
        stakeConfig,
        stakePool,
        rewardVault,
        funderRewardToken: adminRewardAta,
      })
      .rpc();

    const poolAcc = await program.account.stakePool.fetch(stakePool);
    expect(poolAcc.totalStaked.toString()).to.equal("0");
    expect(poolAcc.stakerCount).to.equal(0);
    expect(BigInt(poolAcc.rewardRateScaled.toString()) > 0n).to.be.true;
    expect(await getTokenBalance(connection, rewardVault)).to.equal(FUND_AMOUNT);
  });

  it("stakes, accrues rewards over time, claims with conservation, and unstakes", async () => {
    const userStakeA = deriveUserStake(
      program.programId,
      stakePool,
      stakerA.publicKey
    );
    const userStakeB = deriveUserStake(
      program.programId,
      stakePool,
      stakerB.publicKey
    );

    // Zero stake rejected
    await expectTxFailure(
      program.methods
        .stake(new BN(0))
        .accountsPartial({
          owner: stakerA.publicKey,
          stakeConfig,
          stakePool,
          stakeVault,
          userStake: userStakeA,
          userStakeToken: stakerAStakeAta,
        })
        .signers([stakerA])
        .rpc(),
      /ZeroAmount|6002/i
    );

    const stakeAmountA = 500_000_000n;
    await program.methods
      .stake(new BN(stakeAmountA.toString()))
      .accountsPartial({
        owner: stakerA.publicKey,
        stakeConfig,
        stakePool,
        stakeVault,
        userStake: userStakeA,
        userStakeToken: stakerAStakeAta,
      })
      .signers([stakerA])
      .rpc();

    let poolAcc = await program.account.stakePool.fetch(stakePool);
    expect(poolAcc.totalStaked.toString()).to.equal(stakeAmountA.toString());
    expect(poolAcc.stakerCount).to.equal(1);
    expect(await getTokenBalance(connection, stakeVault)).to.equal(stakeAmountA);

    const stakeAData = await program.account.userStake.fetch(userStakeA);
    const stakedAtA = Number(stakeAData.stakedAt.toString());

    // Wait >= 2s on chain so rewards accrue before B enters
    await waitUntilChainTime(connection, stakedAtA + 2);

    const stakeAmountB = 500_000_000n;
    await program.methods
      .stake(new BN(stakeAmountB.toString()))
      .accountsPartial({
        owner: stakerB.publicKey,
        stakeConfig,
        stakePool,
        stakeVault,
        userStake: userStakeB,
        userStakeToken: stakerBStakeAta,
      })
      .signers([stakerB])
      .rpc();

    poolAcc = await program.account.stakePool.fetch(stakePool);
    expect(poolAcc.totalStaked.toString()).to.equal(
      (stakeAmountA + stakeAmountB).toString()
    );
    expect(poolAcc.stakerCount).to.equal(2);

    const stakeBData = await program.account.userStake.fetch(userStakeB);
    await waitUntilChainTime(
      connection,
      Number(stakeBData.stakedAt.toString()) + 2
    );

    // Claim rewards for A and B and verify conservation
    const vaultBeforeClaim = await getTokenBalance(connection, rewardVault);
    await program.methods
      .claimRewards()
      .accountsPartial({
        owner: stakerA.publicKey,
        stakePool,
        rewardVault,
        userStake: userStakeA,
        userRewardToken: stakerARewardAta,
      })
      .signers([stakerA])
      .rpc();

    await program.methods
      .claimRewards()
      .accountsPartial({
        owner: stakerB.publicKey,
        stakePool,
        rewardVault,
        userStake: userStakeB,
        userRewardToken: stakerBRewardAta,
      })
      .signers([stakerB])
      .rpc();

    const claimedA = await getTokenBalance(connection, stakerARewardAta);
    const claimedB = await getTokenBalance(connection, stakerBRewardAta);
    const vaultAfterClaim = await getTokenBalance(connection, rewardVault);

    expect(claimedA > 0n, "Staker A should receive > 0 rewards").to.be.true;
    expect(claimedB > 0n, "Staker B should receive > 0 rewards").to.be.true;
    expect(
      claimedA > claimedB,
      "Staker A staked earlier so A should earn more than B"
    ).to.be.true;
    expect(vaultBeforeClaim - vaultAfterClaim).to.equal(claimedA + claimedB);
    expect(vaultAfterClaim + claimedA + claimedB).to.equal(FUND_AMOUNT);

    // Over-unstake must fail
    await expectTxFailure(
      program.methods
        .unstake(new BN((stakeAmountA + 1n).toString()))
        .accountsPartial({
          owner: stakerA.publicKey,
          stakePool,
          stakeVault,
          userStake: userStakeA,
          userStakeToken: stakerAStakeAta,
        })
        .signers([stakerA])
        .rpc(),
      /InsufficientStake|6005/i
    );

    // Full unstake for A decrements stakerCount back to 1
    await program.methods
      .unstake(new BN(stakeAmountA.toString()))
      .accountsPartial({
        owner: stakerA.publicKey,
        stakePool,
        stakeVault,
        userStake: userStakeA,
        userStakeToken: stakerAStakeAta,
      })
      .signers([stakerA])
      .rpc();

    poolAcc = await program.account.stakePool.fetch(stakePool);
    expect(poolAcc.totalStaked.toString()).to.equal(stakeAmountB.toString());
    expect(poolAcc.stakerCount).to.equal(1);
    expect(await getTokenBalance(connection, stakerAStakeAta)).to.equal(
      1_000_000_000n
    );
  });
});
