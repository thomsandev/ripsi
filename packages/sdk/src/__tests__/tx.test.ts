import { describe, expect, it } from 'vitest';
import { Keypair, SystemProgram } from '@solana/web3.js';
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import {
  INSTRUCTION_CODERS,
  NATIVE_MINT,
  PROGRAM_IDS,
  buildBuyIx,
  buildBuyTx,
  buildCancelDcaPlanTx,
  buildClaimRewardsTx,
  buildCloseBandPositionTx,
  buildCloseDcaPlanTx,
  buildCreateBandPositionTx,
  buildCreateDcaPlanTx,
  buildCreatePoolTx,
  buildDepositTx,
  buildEnterBandIx,
  buildEnterBandTx,
  buildExecuteDcaSliceIx,
  buildExecuteDcaSliceTx,
  buildExitBandIx,
  buildExitBandTx,
  buildExtendLockTx,
  buildFundRewardsTx,
  buildLockTx,
  buildOwnerWithdrawBandTx,
  buildRecordObservationTx,
  buildRenewBandTx,
  buildSellTx,
  buildSetBandParamsTx,
  buildStakeTx,
  buildTopUpBandTx,
  buildUnlockTx,
  buildUnstakeTx,
  buildWithdrawTx,
  deriveAta,
  deriveBandPositionPda,
  deriveDcaPlanPda,
  deriveLockRecordPda,
  deriveLpMintPda,
  derivePoolPda,
  deriveStakePoolPda,
} from '../index.js';

describe('Transaction and instruction builders', () => {
  const user = Keypair.generate().publicKey;
  const keeper = Keypair.generate().publicKey;
  const treasury = Keypair.generate().publicKey;
  const protocolFeeRecipient = Keypair.generate().publicKey;
  const poolCreator = Keypair.generate().publicKey;
  const baseMint = Keypair.generate().publicKey;
  const customQuoteMint = Keypair.generate().publicKey;

  it('encodes AMM createPool + WSOL wrap and decodes args accurately', () => {
    const tx = buildCreatePoolTx({
      creator: user,
      baseMint,
      quoteMint: NATIVE_MINT,
      index: 3,
      baseAmountIn: 1_000_000_000n,
      quoteAmountIn: 500_000_000n,
    });

    // 1. user base ATA idempotent
    // 2. user WSOL ATA idempotent
    // 3. SystemProgram.transfer (500_000_000n)
    // 4. SyncNative
    // 5. juice_amm::create_pool
    expect(tx.instructions).toHaveLength(5);
    expect(tx.instructions[0]!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    expect(tx.instructions[1]!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    expect(tx.instructions[2]!.programId.equals(SystemProgram.programId)).toBe(true);
    expect(tx.instructions[3]!.programId.equals(TOKEN_PROGRAM_ID)).toBe(true);

    const createIx = tx.instructions[4]!;
    expect(createIx.programId.equals(PROGRAM_IDS.juiceAmm)).toBe(true);
    expect(createIx.keys).toHaveLength(14);
    const expectedPool = derivePoolPda(3, user, baseMint, NATIVE_MINT);
    expect(createIx.keys[3]!.pubkey.equals(expectedPool)).toBe(true);
    expect(createIx.keys[4]!.pubkey.equals(deriveLpMintPda(expectedPool))).toBe(true);

    const decoded = INSTRUCTION_CODERS.juiceAmm.decode(createIx.data);
    expect(decoded?.name).toBe('create_pool');
    expect((decoded?.data as any).index).toBe(3);
    expect((decoded?.data as any).base_amount_in.toString()).toBe('1000000000');
    expect((decoded?.data as any).quote_amount_in.toString()).toBe('500000000');
  });

  it('builds AMM buy/sell with idempotent fee ATAs and WSOL wrap/unwrap', () => {
    const pool = derivePoolPda(0, poolCreator, baseMint, NATIVE_MINT);

    const buyTx = buildBuyTx({
      user,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      poolCreator,
      protocolFeeRecipient,
      baseAmountOut: 100_000n,
      maxQuoteIn: 250_000_000n,
    });

    // user base ATA + WSOL wrap (3 ixs) + protocol fee ATA + creator fee ATA + buy ix = 7
    expect(buyTx.instructions).toHaveLength(7);
    const buyIx = buyTx.instructions[6]!;
    expect(buyIx.programId.equals(PROGRAM_IDS.juiceAmm)).toBe(true);
    expect(buyIx.keys).toHaveLength(10);
    expect(buyIx.keys[7]!.pubkey.equals(deriveAta(NATIVE_MINT, protocolFeeRecipient, true))).toBe(
      true,
    );
    expect(buyIx.keys[8]!.pubkey.equals(deriveAta(NATIVE_MINT, poolCreator, true))).toBe(true);

    const decodedBuy = INSTRUCTION_CODERS.juiceAmm.decode(buyIx.data);
    expect(decodedBuy?.name).toBe('buy');
    expect((decodedBuy?.data as any).base_amount_out.toString()).toBe('100000');
    expect((decodedBuy?.data as any).max_quote_in.toString()).toBe('250000000');

    // Non-WSOL buy skips SystemProgram.transfer & SyncNative
    const nonWsolBuyIx = buildBuyIx({
      user,
      pool,
      baseMint,
      quoteMint: customQuoteMint,
      poolCreator,
      protocolFeeRecipient,
      baseAmountOut: 50n,
      maxQuoteIn: 75n,
    });
    expect(nonWsolBuyIx.keys[7]!.pubkey.equals(deriveAta(customQuoteMint, protocolFeeRecipient, true))).toBe(true);

    const sellTx = buildSellTx({
      user,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      poolCreator,
      protocolFeeRecipient,
      baseAmountIn: 99_000n,
      minQuoteOut: 200_000_000n,
    });
    // 4 idempotent ATAs + sell + CloseAccount unwrap = 6
    expect(sellTx.instructions).toHaveLength(6);
    expect(sellTx.instructions[5]!.programId.equals(TOKEN_PROGRAM_ID)).toBe(true);
    // CloseAccount instruction opcode = 9
    expect(sellTx.instructions[5]!.data[0]).toBe(9);

    const sellNoUnwrapTx = buildSellTx({
      user,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      poolCreator,
      protocolFeeRecipient,
      baseAmountIn: 99_000n,
      minQuoteOut: 200_000_000n,
      unwrapSol: false,
    });
    expect(sellNoUnwrapTx.instructions).toHaveLength(5);
  });

  it('builds AMM deposit and withdraw transactions with WSOL handling', () => {
    const pool = derivePoolPda(0, poolCreator, baseMint, NATIVE_MINT);

    const depTx = buildDepositTx({
      user,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      lpAmountOut: 500_000n,
      maxBaseIn: 1_000_000n,
      maxQuoteIn: 250_000n,
    });
    // base ATA + wrap WSOL (3 ixs) + lp ATA + deposit = 6
    expect(depTx.instructions).toHaveLength(6);
    const depIx = depTx.instructions[5]!;
    const decodedDep = INSTRUCTION_CODERS.juiceAmm.decode(depIx.data);
    expect(decodedDep?.name).toBe('deposit');
    expect((decodedDep?.data as any).lp_amount_out.toString()).toBe('500000');

    const wdTx = buildWithdrawTx({
      user,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      lpAmountIn: 500_000n,
      minBaseOut: 900_000n,
      minQuoteOut: 200_000n,
    });
    // base ATA + quote ATA + withdraw + CloseAccount unwrap = 4
    expect(wdTx.instructions).toHaveLength(4);
    const decodedWd = INSTRUCTION_CODERS.juiceAmm.decode(wdTx.instructions[2]!.data);
    expect(decodedWd?.name).toBe('withdraw');
    expect((decodedWd?.data as any).lp_amount_in.toString()).toBe('500000');
  });

  it('builds juice_lock lock, extend, and unlock transactions', () => {
    const pool = derivePoolPda(0, poolCreator, baseMint, NATIVE_MINT);
    const lpMint = deriveLpMintPda(pool);

    const lockTx = buildLockTx({
      owner: user,
      treasury,
      pool,
      lpMint,
      tier: 2,
      amount: 10_000n,
      nonce: 1n,
      maxFeeLamports: 50_000_000n,
      confirmedForever: false,
    });
    expect(lockTx.instructions).toHaveLength(1);
    const lockIx = lockTx.instructions[0]!;
    expect(lockIx.programId.equals(PROGRAM_IDS.juiceLock)).toBe(true);
    expect(lockIx.keys).toHaveLength(10);
    const decodedLock = INSTRUCTION_CODERS.juiceLock.decode(lockIx.data);
    expect(decodedLock?.name).toBe('lock');
    expect((decodedLock?.data as any).tier).toBe(2);
    expect((decodedLock?.data as any).amount.toString()).toBe('10000');

    const lockRecord = deriveLockRecordPda(user, lpMint, 1n);
    const extendTx = buildExtendLockTx({ owner: user, treasury, lockRecord, newTier: 5 });
    expect(extendTx.instructions[0]!.keys).toHaveLength(5);
    expect(extendTx.instructions[0]!.keys[0]!.isWritable).toBe(true);
    expect(extendTx.instructions[0]!.keys[0]!.isSigner).toBe(true);

    const unlockTx = buildUnlockTx({ owner: user, lockRecord, lpMint });
    expect(unlockTx.instructions).toHaveLength(2);
    expect(unlockTx.instructions[0]!.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)).toBe(true);
    const decodedUnlock = INSTRUCTION_CODERS.juiceLock.decode(unlockTx.instructions[1]!.data);
    expect(decodedUnlock?.name).toBe('unlock');
  });

  it('builds juice_staking transactions', () => {
    const stakePool = deriveStakePoolPda(baseMint, customQuoteMint, 0);

    const fundTx = buildFundRewardsTx({
      authority: user,
      stakePool,
      rewardMint: customQuoteMint,
      amount: 5_000_000n,
      durationSecs: 86_400,
    });
    expect(fundTx.instructions).toHaveLength(2);
    const decodedFund = INSTRUCTION_CODERS.juiceStaking.decode(fundTx.instructions[1]!.data);
    expect(decodedFund?.name).toBe('fund_rewards');
    expect((decodedFund?.data as any).duration_secs.toString()).toBe('86400');

    const stakeTx = buildStakeTx({
      owner: user,
      stakePool,
      stakeMint: baseMint,
      amount: 25_000n,
    });
    expect(stakeTx.instructions).toHaveLength(1);
    const decodedStake = INSTRUCTION_CODERS.juiceStaking.decode(stakeTx.instructions[0]!.data);
    expect((decodedStake?.data as any).amount.toString()).toBe('25000');

    const unstakeTx = buildUnstakeTx({
      owner: user,
      stakePool,
      stakeMint: baseMint,
      amount: 10_000n,
    });
    expect(unstakeTx.instructions).toHaveLength(2);

    const claimTx = buildClaimRewardsTx({
      owner: user,
      stakePool,
      rewardMint: NATIVE_MINT,
    });
    expect(claimTx.instructions).toHaveLength(3); // idempotent ATA + claim + unwrap
  });

  it('builds juice_band transactions and keeper instructions matching IDL', () => {
    const pool = derivePoolPda(0, poolCreator, baseMint, NATIVE_MINT);
    const lpMint = deriveLpMintPda(pool);
    const position = deriveBandPositionPda(user, 7n);

    const obsTx = buildRecordObservationTx(keeper, pool);
    expect(obsTx.instructions[0]!.keys).toHaveLength(4);

    const createTx = buildCreateBandPositionTx({
      owner: user,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      nonce: 7n,
      depositLamports: 1_000_000_000n,
      cycles: 5,
      lowerBps: 2000,
      upperBps: 2000,
      hysteresisBps: 300,
      trailing: false,
      withdrawBps: 10_000,
      waitMode: 1,
      minGapSecs: 1800,
      maxReentriesPerDay: 4,
      maxCostBps: 150,
      lifetimeSecs: 7 * 86400,
    });
    // WSOL wrap (3 ixs) + create_position = 4
    expect(createTx.instructions).toHaveLength(4);
    const createIx = createTx.instructions[3]!;
    expect(createIx.keys).toHaveLength(16);
    const decodedCreate = INSTRUCTION_CODERS.juiceBand.decode(createIx.data);
    expect(decodedCreate?.name).toBe('create_position');
    expect((decodedCreate?.data as any).deposit_lamports.toString()).toBe('1000000000');
    expect((decodedCreate?.data as any).wait_mode).toBe(1);

    const setTx = buildSetBandParamsTx({
      owner: user,
      position,
      lowerBps: 1500,
      upperBps: 1500,
      hysteresisBps: 250,
      trailing: true,
      withdrawBps: 8000,
      waitMode: 0,
      minGapSecs: 3600,
      maxReentriesPerDay: 3,
      maxCostBps: 120,
      active: true,
    });
    expect(setTx.instructions[0]!.keys).toHaveLength(4);

    expect(buildTopUpBandTx(user, position, 10_000_000n).instructions[0]!.keys).toHaveLength(4);
    expect(buildRenewBandTx(user, position, 86400).instructions[0]!.keys).toHaveLength(3);

    const enterIx = buildEnterBandIx({
      keeper,
      position,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      poolCreator,
      protocolFeeRecipient,
      minLpOut: 123n,
    });
    expect(enterIx.keys).toHaveLength(17);
    expect((INSTRUCTION_CODERS.juiceBand.decode(enterIx.data)?.data as any).min_lp_out.toString()).toBe('123');

    const enterTx = buildEnterBandTx({
      keeper,
      position,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      poolCreator,
      protocolFeeRecipient,
      minLpOut: 123n,
    });
    expect(enterTx.instructions).toHaveLength(3); // 2 fee ATAs + enter_band

    const exitIx = buildExitBandIx({
      keeper,
      position,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      poolCreator,
      protocolFeeRecipient,
      minBaseOut: 10n,
      minQuoteOut: 20n,
    });
    expect(exitIx.keys).toHaveLength(17);

    const exitTx = buildExitBandTx({
      keeper,
      position,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      poolCreator,
      protocolFeeRecipient,
      minBaseOut: 10n,
      minQuoteOut: 20n,
    });
    expect(exitTx.instructions).toHaveLength(3);

    const ownerWithdrawTx = buildOwnerWithdrawBandTx({
      owner: user,
      position,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      deactivate: true,
    });
    expect(ownerWithdrawTx.instructions[0]!.keys).toHaveLength(12);

    const closeTx = buildCloseBandPositionTx({
      owner: user,
      keeper,
      position,
      baseMint,
      quoteMint: NATIVE_MINT,
      lpMint,
    });
    // 3 idempotent ATAs + close + CloseAccount WSOL unwrap = 5
    expect(closeTx.instructions).toHaveLength(5);
    const closeIx = closeTx.instructions[3]!;
    expect(closeIx.keys).toHaveLength(15);
    expect(closeIx.keys[0]!.pubkey.equals(user)).toBe(true);
    expect(closeIx.keys[1]!.pubkey.equals(user)).toBe(true);
    expect(closeIx.keys[2]!.pubkey.equals(keeper)).toBe(true);
  });

  it('builds juice_dca transactions matching IDL (including out_escrow & close_plan caller/owner)', () => {
    const pool = derivePoolPda(0, poolCreator, baseMint, NATIVE_MINT);
    const plan = deriveDcaPlanPda(user, 11n);

    // Side 0 (buy base with quote = WSOL) -> wraps WSOL
    const createTx = buildCreateDcaPlanTx({
      owner: user,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      nonce: 11n,
      side: 0,
      totalIn: 400_000_000n,
      fillsTotal: 4,
      intervalSecs: 300,
      maxCostBps: 150,
    });
    // WSOL wrap (3 ixs) + create_plan = 4
    expect(createTx.instructions).toHaveLength(4);
    const createIx = createTx.instructions[3]!;
    expect(createIx.keys).toHaveLength(13);
    expect(createIx.keys[3]!.pubkey.equals(NATIVE_MINT)).toBe(true); // input_mint
    expect(createIx.keys[4]!.pubkey.equals(baseMint)).toBe(true); // output_mint
    const decodedCreate = INSTRUCTION_CODERS.juiceDca.decode(createIx.data);
    expect(decodedCreate?.name).toBe('create_plan');
    expect((decodedCreate?.data as any).total_in.toString()).toBe('400000000');
    expect((decodedCreate?.data as any).fills_total).toBe(4);

    // Execute slice
    const execIx = buildExecuteDcaSliceIx({
      keeper,
      owner: user,
      plan,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      side: 0,
      poolCreator,
      protocolFeeRecipient,
      minOutGuard: 555n,
    });
    expect(execIx.keys).toHaveLength(17);
    const decodedExec = INSTRUCTION_CODERS.juiceDca.decode(execIx.data);
    expect((decodedExec?.data as any).min_out_guard.toString()).toBe('555');

    const execTx = buildExecuteDcaSliceTx({
      keeper,
      owner: user,
      plan,
      pool,
      baseMint,
      quoteMint: NATIVE_MINT,
      side: 0,
      poolCreator,
      protocolFeeRecipient,
    });
    // owner_out_token_account + protocol_fee_token_account + creator_fee_token_account + execute_slice = 4
    expect(execTx.instructions).toHaveLength(4);

    // Close / cancel plan
    const closeTx = buildCancelDcaPlanTx({
      owner: user,
      plan,
      baseMint,
      quoteMint: NATIVE_MINT,
      side: 0,
    });
    // 2 idempotent ATAs + close_plan + CloseAccount WSOL unwrap = 4
    expect(closeTx.instructions).toHaveLength(4);
    const closeIx = closeTx.instructions[2]!;
    expect(closeIx.keys).toHaveLength(12);
    expect(closeIx.keys[0]!.pubkey.equals(user)).toBe(true); // caller
    expect(closeIx.keys[1]!.pubkey.equals(user)).toBe(true); // owner

    // Keeper closing expired plan does NOT unwrap owner's WSOL
    const keeperCloseTx = buildCloseDcaPlanTx({
      caller: keeper,
      owner: user,
      plan,
      baseMint,
      quoteMint: NATIVE_MINT,
      side: 0,
    });
    expect(keeperCloseTx.instructions).toHaveLength(3);
    expect(keeperCloseTx.instructions[2]!.keys[0]!.pubkey.equals(keeper)).toBe(true);
    expect(keeperCloseTx.instructions[2]!.keys[1]!.pubkey.equals(user)).toBe(true);
  });
});
