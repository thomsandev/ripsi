import * as anchor from '@coral-xyz/anchor';
import BN from 'bn.js';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import {
  type AccountMeta,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  IDLS,
  NATIVE_MINT,
  PROGRAM_IDS,
  SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from './constants.js';
import {
  deriveAmmConfigPda,
  deriveBandAuthPda,
  deriveBandConfigPda,
  deriveBandEscrows,
  deriveBandObsPda,
  deriveBandOwnerStatsPda,
  deriveBandPositionPda,
  deriveDcaAuthPda,
  deriveDcaConfigPda,
  deriveDcaInputEscrowPda,
  deriveDcaOutEscrowPda,
  deriveDcaOwnerStatsPda,
  deriveDcaPlanPda,
  deriveLockConfigPda,
  deriveLockRecordPda,
  deriveLockVaultPda,
  deriveLpMintPda,
  derivePoolPda,
  deriveRewardVaultPda,
  deriveStakeConfigPda,
  deriveStakePoolPda,
  deriveStakeVaultPda,
  deriveUserStakePda,
} from './pda.js';

export const INSTRUCTION_CODERS = {
  juiceAmm: new anchor.BorshInstructionCoder(IDLS.juiceAmm),
  juiceLock: new anchor.BorshInstructionCoder(IDLS.juiceLock),
  juiceStaking: new anchor.BorshInstructionCoder(IDLS.juiceStaking),
  juiceBand: new anchor.BorshInstructionCoder(IDLS.juiceBand),
  juiceDca: new anchor.BorshInstructionCoder(IDLS.juiceDca),
} as const;

export const ACCOUNT_CODERS = {
  juiceAmm: new anchor.BorshAccountsCoder(IDLS.juiceAmm),
  juiceLock: new anchor.BorshAccountsCoder(IDLS.juiceLock),
  juiceStaking: new anchor.BorshAccountsCoder(IDLS.juiceStaking),
  juiceBand: new anchor.BorshAccountsCoder(IDLS.juiceBand),
  juiceDca: new anchor.BorshAccountsCoder(IDLS.juiceDca),
} as const;

export const EVENT_CODERS = {
  juiceAmm: new anchor.BorshEventCoder(IDLS.juiceAmm),
  juiceLock: new anchor.BorshEventCoder(IDLS.juiceLock),
  juiceStaking: new anchor.BorshEventCoder(IDLS.juiceStaking),
  juiceBand: new anchor.BorshEventCoder(IDLS.juiceBand),
  juiceDca: new anchor.BorshEventCoder(IDLS.juiceDca),
} as const;

function toBn(v: bigint | number): BN {
  return new BN(typeof v === 'bigint' ? v.toString() : Math.trunc(v).toString());
}

function ro(pubkey: PublicKey): AccountMeta {
  return { pubkey, isSigner: false, isWritable: false };
}

function rw(pubkey: PublicKey): AccountMeta {
  return { pubkey, isSigner: false, isWritable: true };
}

function signerRo(pubkey: PublicKey): AccountMeta {
  return { pubkey, isSigner: true, isWritable: false };
}

function signerRw(pubkey: PublicKey): AccountMeta {
  return { pubkey, isSigner: true, isWritable: true };
}

export function deriveAta(
  mint: PublicKey,
  owner: PublicKey,
  allowOwnerOffCurve = true,
  tokenProgramId: PublicKey = TOKEN_PROGRAM_ID,
): PublicKey {
  return getAssociatedTokenAddressSync(mint, owner, allowOwnerOffCurve, tokenProgramId);
}

export function buildIdempotentAtaIx(
  payer: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
  tokenProgramId: PublicKey = TOKEN_PROGRAM_ID,
): { ata: PublicKey; ix: TransactionInstruction } {
  const ata = deriveAta(mint, owner, true, tokenProgramId);
  const ix = createAssociatedTokenAccountIdempotentInstruction(
    payer,
    ata,
    owner,
    mint,
    tokenProgramId,
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  return { ata, ix };
}

export function buildWrapSolIxs(
  owner: PublicKey,
  lamports: bigint,
  payer: PublicKey = owner,
): { ata: PublicKey; instructions: TransactionInstruction[] } {
  const { ata, ix: createAtaIx } = buildIdempotentAtaIx(payer, owner, NATIVE_MINT);
  const instructions: TransactionInstruction[] = [createAtaIx];
  if (lamports > 0n) {
    instructions.push(
      SystemProgram.transfer({
        fromPubkey: owner,
        toPubkey: ata,
        lamports,
      }),
      createSyncNativeInstruction(ata, TOKEN_PROGRAM_ID),
    );
  }
  return { ata, instructions };
}

export function buildUnwrapSolIx(
  owner: PublicKey,
  ata: PublicKey = deriveAta(NATIVE_MINT, owner, false),
  destination: PublicKey = owner,
): TransactionInstruction {
  return createCloseAccountInstruction(ata, destination, owner, [], TOKEN_PROGRAM_ID);
}

// ===========================================================================
// 1. juice_amm Builders
// ===========================================================================

export interface InitializeAmmConfigParams {
  admin: PublicKey;
  protocolFeeRecipient: PublicKey;
  lpFeeBps: number;
  protocolFeeBps: number;
  creatorFeeBps: number;
  programId?: PublicKey;
}

export function buildInitializeAmmConfigIx(
  params: InitializeAmmConfigParams,
): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceAmm;
  const globalConfig = deriveAmmConfigPda(programId);
  const data = INSTRUCTION_CODERS.juiceAmm.encode('initialize_config', {
    lp_fee_bps: params.lpFeeBps,
    protocol_fee_bps: params.protocolFeeBps,
    creator_fee_bps: params.creatorFeeBps,
  });
  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.admin),
      ro(params.protocolFeeRecipient),
      rw(globalConfig),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildInitializeAmmConfigTx(params: InitializeAmmConfigParams): Transaction {
  return new Transaction().add(buildInitializeAmmConfigIx(params));
}

export interface CreatePoolParams {
  creator: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  index: number;
  baseAmountIn: bigint;
  quoteAmountIn: bigint;
  programId?: PublicKey;
}

export function buildCreatePoolIx(params: CreatePoolParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceAmm;
  const pool = derivePoolPda(
    params.index,
    params.creator,
    params.baseMint,
    params.quoteMint,
    programId,
  );
  const lpMint = deriveLpMintPda(pool, programId);
  const poolBaseTokenAccount = deriveAta(params.baseMint, pool, true);
  const poolQuoteTokenAccount = deriveAta(params.quoteMint, pool, true);
  const poolLpTokenAccount = deriveAta(lpMint, pool, true);
  const userBaseTokenAccount = deriveAta(params.baseMint, params.creator, false);
  const userQuoteTokenAccount = deriveAta(params.quoteMint, params.creator, false);
  const userLpTokenAccount = deriveAta(lpMint, params.creator, false);

  const data = INSTRUCTION_CODERS.juiceAmm.encode('create_pool', {
    index: params.index,
    base_amount_in: toBn(params.baseAmountIn),
    quote_amount_in: toBn(params.quoteAmountIn),
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.creator),
      ro(params.baseMint),
      ro(params.quoteMint),
      rw(pool),
      rw(lpMint),
      rw(poolBaseTokenAccount),
      rw(poolQuoteTokenAccount),
      rw(poolLpTokenAccount),
      rw(userBaseTokenAccount),
      rw(userQuoteTokenAccount),
      rw(userLpTokenAccount),
      ro(TOKEN_PROGRAM_ID),
      ro(ASSOCIATED_TOKEN_PROGRAM_ID),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildCreatePoolTx(params: CreatePoolParams): Transaction {
  const tx = new Transaction();
  tx.add(buildIdempotentAtaIx(params.creator, params.creator, params.baseMint).ix);
  if (params.quoteMint.equals(NATIVE_MINT)) {
    tx.add(...buildWrapSolIxs(params.creator, params.quoteAmountIn).instructions);
  } else {
    tx.add(buildIdempotentAtaIx(params.creator, params.creator, params.quoteMint).ix);
  }
  tx.add(buildCreatePoolIx(params));
  return tx;
}

export interface SwapAmmParams {
  user: PublicKey;
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  poolCreator: PublicKey;
  protocolFeeRecipient: PublicKey;
  poolBaseTokenAccount?: PublicKey;
  poolQuoteTokenAccount?: PublicKey;
  userBaseTokenAccount?: PublicKey;
  userQuoteTokenAccount?: PublicKey;
  protocolFeeTokenAccount?: PublicKey;
  creatorFeeTokenAccount?: PublicKey;
  programId?: PublicKey;
}

export interface BuyParams extends SwapAmmParams {
  baseAmountOut: bigint;
  maxQuoteIn: bigint;
}

export function buildBuyIx(params: BuyParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceAmm;
  const globalConfig = deriveAmmConfigPda(programId);
  const poolBase = params.poolBaseTokenAccount ?? deriveAta(params.baseMint, params.pool, true);
  const poolQuote = params.poolQuoteTokenAccount ?? deriveAta(params.quoteMint, params.pool, true);
  const userBase = params.userBaseTokenAccount ?? deriveAta(params.baseMint, params.user, false);
  const userQuote = params.userQuoteTokenAccount ?? deriveAta(params.quoteMint, params.user, false);
  const protocolFeeAta =
    params.protocolFeeTokenAccount ??
    deriveAta(params.quoteMint, params.protocolFeeRecipient, true);
  const creatorFeeAta =
    params.creatorFeeTokenAccount ?? deriveAta(params.quoteMint, params.poolCreator, true);

  const data = INSTRUCTION_CODERS.juiceAmm.encode('buy', {
    base_amount_out: toBn(params.baseAmountOut),
    max_quote_in: toBn(params.maxQuoteIn),
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.user),
      ro(globalConfig),
      rw(params.pool),
      rw(poolBase),
      rw(poolQuote),
      rw(userBase),
      rw(userQuote),
      rw(protocolFeeAta),
      rw(creatorFeeAta),
      ro(TOKEN_PROGRAM_ID),
    ],
    data,
  });
}

export function buildBuyTx(params: BuyParams): Transaction {
  const tx = new Transaction();
  tx.add(buildIdempotentAtaIx(params.user, params.user, params.baseMint).ix);
  if (params.quoteMint.equals(NATIVE_MINT)) {
    tx.add(...buildWrapSolIxs(params.user, params.maxQuoteIn).instructions);
  } else {
    tx.add(buildIdempotentAtaIx(params.user, params.user, params.quoteMint).ix);
  }
  tx.add(buildIdempotentAtaIx(params.user, params.protocolFeeRecipient, params.quoteMint).ix);
  tx.add(buildIdempotentAtaIx(params.user, params.poolCreator, params.quoteMint).ix);
  tx.add(buildBuyIx(params));
  return tx;
}

export interface SellParams extends SwapAmmParams {
  baseAmountIn: bigint;
  minQuoteOut: bigint;
  unwrapSol?: boolean;
}

export function buildSellIx(params: SellParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceAmm;
  const globalConfig = deriveAmmConfigPda(programId);
  const poolBase = params.poolBaseTokenAccount ?? deriveAta(params.baseMint, params.pool, true);
  const poolQuote = params.poolQuoteTokenAccount ?? deriveAta(params.quoteMint, params.pool, true);
  const userBase = params.userBaseTokenAccount ?? deriveAta(params.baseMint, params.user, false);
  const userQuote = params.userQuoteTokenAccount ?? deriveAta(params.quoteMint, params.user, false);
  const protocolFeeAta =
    params.protocolFeeTokenAccount ??
    deriveAta(params.quoteMint, params.protocolFeeRecipient, true);
  const creatorFeeAta =
    params.creatorFeeTokenAccount ?? deriveAta(params.quoteMint, params.poolCreator, true);

  const data = INSTRUCTION_CODERS.juiceAmm.encode('sell', {
    base_amount_in: toBn(params.baseAmountIn),
    min_quote_out: toBn(params.minQuoteOut),
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.user),
      ro(globalConfig),
      rw(params.pool),
      rw(poolBase),
      rw(poolQuote),
      rw(userBase),
      rw(userQuote),
      rw(protocolFeeAta),
      rw(creatorFeeAta),
      ro(TOKEN_PROGRAM_ID),
    ],
    data,
  });
}

export function buildSellTx(params: SellParams): Transaction {
  const tx = new Transaction();
  tx.add(buildIdempotentAtaIx(params.user, params.user, params.baseMint).ix);
  const userQuoteAta = params.userQuoteTokenAccount ?? deriveAta(params.quoteMint, params.user, false);
  tx.add(buildIdempotentAtaIx(params.user, params.user, params.quoteMint).ix);
  tx.add(buildIdempotentAtaIx(params.user, params.protocolFeeRecipient, params.quoteMint).ix);
  tx.add(buildIdempotentAtaIx(params.user, params.poolCreator, params.quoteMint).ix);
  tx.add(buildSellIx(params));
  if (params.quoteMint.equals(NATIVE_MINT) && params.unwrapSol !== false) {
    tx.add(buildUnwrapSolIx(params.user, userQuoteAta, params.user));
  }
  return tx;
}

export interface LiquidityOpParams {
  user: PublicKey;
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  lpMint?: PublicKey;
  poolBaseTokenAccount?: PublicKey;
  poolQuoteTokenAccount?: PublicKey;
  userBaseTokenAccount?: PublicKey;
  userQuoteTokenAccount?: PublicKey;
  userLpTokenAccount?: PublicKey;
  programId?: PublicKey;
}

export interface DepositParams extends LiquidityOpParams {
  lpAmountOut: bigint;
  maxBaseIn: bigint;
  maxQuoteIn: bigint;
}

export function buildDepositIx(params: DepositParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceAmm;
  const lpMint = params.lpMint ?? deriveLpMintPda(params.pool, programId);
  const poolBase = params.poolBaseTokenAccount ?? deriveAta(params.baseMint, params.pool, true);
  const poolQuote = params.poolQuoteTokenAccount ?? deriveAta(params.quoteMint, params.pool, true);
  const userBase = params.userBaseTokenAccount ?? deriveAta(params.baseMint, params.user, false);
  const userQuote = params.userQuoteTokenAccount ?? deriveAta(params.quoteMint, params.user, false);
  const userLp = params.userLpTokenAccount ?? deriveAta(lpMint, params.user, false);

  const data = INSTRUCTION_CODERS.juiceAmm.encode('deposit', {
    lp_amount_out: toBn(params.lpAmountOut),
    max_base_in: toBn(params.maxBaseIn),
    max_quote_in: toBn(params.maxQuoteIn),
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.user),
      rw(params.pool),
      rw(lpMint),
      rw(poolBase),
      rw(poolQuote),
      rw(userBase),
      rw(userQuote),
      rw(userLp),
      ro(TOKEN_PROGRAM_ID),
    ],
    data,
  });
}

export function buildDepositTx(params: DepositParams): Transaction {
  const programId = params.programId ?? PROGRAM_IDS.juiceAmm;
  const lpMint = params.lpMint ?? deriveLpMintPda(params.pool, programId);
  const tx = new Transaction();
  tx.add(buildIdempotentAtaIx(params.user, params.user, params.baseMint).ix);
  if (params.quoteMint.equals(NATIVE_MINT)) {
    tx.add(...buildWrapSolIxs(params.user, params.maxQuoteIn).instructions);
  } else {
    tx.add(buildIdempotentAtaIx(params.user, params.user, params.quoteMint).ix);
  }
  tx.add(buildIdempotentAtaIx(params.user, params.user, lpMint).ix);
  tx.add(buildDepositIx(params));
  return tx;
}

export interface WithdrawParams extends LiquidityOpParams {
  lpAmountIn: bigint;
  minBaseOut: bigint;
  minQuoteOut: bigint;
  unwrapSol?: boolean;
}

export function buildWithdrawIx(params: WithdrawParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceAmm;
  const lpMint = params.lpMint ?? deriveLpMintPda(params.pool, programId);
  const poolBase = params.poolBaseTokenAccount ?? deriveAta(params.baseMint, params.pool, true);
  const poolQuote = params.poolQuoteTokenAccount ?? deriveAta(params.quoteMint, params.pool, true);
  const userBase = params.userBaseTokenAccount ?? deriveAta(params.baseMint, params.user, false);
  const userQuote = params.userQuoteTokenAccount ?? deriveAta(params.quoteMint, params.user, false);
  const userLp = params.userLpTokenAccount ?? deriveAta(lpMint, params.user, false);

  const data = INSTRUCTION_CODERS.juiceAmm.encode('withdraw', {
    lp_amount_in: toBn(params.lpAmountIn),
    min_base_out: toBn(params.minBaseOut),
    min_quote_out: toBn(params.minQuoteOut),
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.user),
      rw(params.pool),
      rw(lpMint),
      rw(poolBase),
      rw(poolQuote),
      rw(userBase),
      rw(userQuote),
      rw(userLp),
      ro(TOKEN_PROGRAM_ID),
    ],
    data,
  });
}

export function buildWithdrawTx(params: WithdrawParams): Transaction {
  const tx = new Transaction();
  const userQuoteAta = params.userQuoteTokenAccount ?? deriveAta(params.quoteMint, params.user, false);
  tx.add(buildIdempotentAtaIx(params.user, params.user, params.baseMint).ix);
  tx.add(buildIdempotentAtaIx(params.user, params.user, params.quoteMint).ix);
  tx.add(buildWithdrawIx(params));
  if (params.quoteMint.equals(NATIVE_MINT) && params.unwrapSol !== false) {
    tx.add(buildUnwrapSolIx(params.user, userQuoteAta, params.user));
  }
  return tx;
}

// ===========================================================================
// 2. juice_lock Builders
// ===========================================================================

export interface InitializeLockConfigParams {
  admin: PublicKey;
  treasury: PublicKey;
  feeLamports: bigint;
  programId?: PublicKey;
}

export function buildInitializeLockConfigIx(
  params: InitializeLockConfigParams,
): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceLock;
  const lockConfig = deriveLockConfigPda(programId);
  const data = INSTRUCTION_CODERS.juiceLock.encode('initialize_config', {
    fee_lamports: toBn(params.feeLamports),
  });
  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.admin),
      ro(params.treasury),
      rw(lockConfig),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildInitializeLockConfigTx(params: InitializeLockConfigParams): Transaction {
  return new Transaction().add(buildInitializeLockConfigIx(params));
}

export interface LockLpParams {
  owner: PublicKey;
  treasury: PublicKey;
  pool: PublicKey;
  lpMint: PublicKey;
  tier: number;
  amount: bigint;
  nonce: bigint | number;
  maxFeeLamports: bigint;
  /** Must be true when tier === 5 (forever lock — irreversible). */
  confirmedForever: boolean;
  ownerToken?: PublicKey;
  programId?: PublicKey;
}

export function buildLockIx(params: LockLpParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceLock;
  const lockConfig = deriveLockConfigPda(programId);
  const lockRecord = deriveLockRecordPda(params.owner, params.lpMint, params.nonce, programId);
  const vault = deriveLockVaultPda(lockRecord, programId);
  const ownerToken = params.ownerToken ?? deriveAta(params.lpMint, params.owner, false);

  const data = INSTRUCTION_CODERS.juiceLock.encode('lock', {
    tier: params.tier,
    amount: toBn(params.amount),
    nonce: toBn(params.nonce),
    max_fee_lamports: toBn(params.maxFeeLamports),
    confirmed_forever: params.confirmedForever,
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.owner),
      ro(lockConfig),
      rw(params.treasury),
      ro(params.pool),
      ro(params.lpMint),
      rw(ownerToken),
      rw(lockRecord),
      rw(vault),
      ro(TOKEN_PROGRAM_ID),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildLockTx(params: LockLpParams): Transaction {
  return new Transaction().add(buildLockIx(params));
}

export interface ExtendLockParams {
  owner: PublicKey;
  treasury: PublicKey;
  lockRecord: PublicKey;
  newTier: number;
  lockConfig?: PublicKey;
  programId?: PublicKey;
}

export function buildExtendLockIx(params: ExtendLockParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceLock;
  const lockConfig = params.lockConfig ?? deriveLockConfigPda(programId);
  const data = INSTRUCTION_CODERS.juiceLock.encode('extend', {
    new_tier: params.newTier,
  });
  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.owner),
      ro(lockConfig),
      rw(params.treasury),
      rw(params.lockRecord),
      ro(SystemProgram.programId),
    ],
    data,
  });
}

export function buildExtendLockTx(params: ExtendLockParams): Transaction {
  return new Transaction().add(buildExtendLockIx(params));
}

export interface UnlockLpParams {
  owner: PublicKey;
  lockRecord: PublicKey;
  lpMint: PublicKey;
  vault?: PublicKey;
  destination?: PublicKey;
  programId?: PublicKey;
}

export function buildUnlockIx(params: UnlockLpParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceLock;
  const vault = params.vault ?? deriveLockVaultPda(params.lockRecord, programId);
  const destination = params.destination ?? deriveAta(params.lpMint, params.owner, false);
  const data = INSTRUCTION_CODERS.juiceLock.encode('unlock', {});
  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.owner),
      rw(params.lockRecord),
      rw(vault),
      ro(params.lpMint),
      rw(destination),
      ro(TOKEN_PROGRAM_ID),
    ],
    data,
  });
}

export function buildUnlockTx(params: UnlockLpParams): Transaction {
  const tx = new Transaction();
  if (!params.destination) {
    tx.add(buildIdempotentAtaIx(params.owner, params.owner, params.lpMint).ix);
  }
  tx.add(buildUnlockIx(params));
  return tx;
}

// ===========================================================================
// 3. juice_staking Builders
// ===========================================================================

export function buildInitializeStakeConfigIx(
  admin: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceStaking,
): TransactionInstruction {
  const stakeConfig = deriveStakeConfigPda(programId);
  const data = INSTRUCTION_CODERS.juiceStaking.encode('initialize_config', {});
  return new TransactionInstruction({
    programId,
    keys: [signerRw(admin), rw(stakeConfig), ro(SYSTEM_PROGRAM_ID)],
    data,
  });
}

export function buildInitializeStakeConfigTx(
  admin: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceStaking,
): Transaction {
  return new Transaction().add(buildInitializeStakeConfigIx(admin, programId));
}

export interface InitializeStakePoolParams {
  admin: PublicKey;
  stakeMint: PublicKey;
  rewardMint: PublicKey;
  index: number;
  programId?: PublicKey;
}

export function buildInitializeStakePoolIx(
  params: InitializeStakePoolParams,
): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceStaking;
  const stakeConfig = deriveStakeConfigPda(programId);
  const stakePool = deriveStakePoolPda(params.stakeMint, params.rewardMint, params.index, programId);
  const stakeVault = deriveStakeVaultPda(stakePool, programId);
  const rewardVault = deriveRewardVaultPda(stakePool, programId);
  const data = INSTRUCTION_CODERS.juiceStaking.encode('initialize_pool', {
    index: params.index,
  });
  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.admin),
      ro(stakeConfig),
      ro(params.stakeMint),
      ro(params.rewardMint),
      rw(stakePool),
      rw(stakeVault),
      rw(rewardVault),
      ro(TOKEN_PROGRAM_ID),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildInitializeStakePoolTx(params: InitializeStakePoolParams): Transaction {
  return new Transaction().add(buildInitializeStakePoolIx(params));
}

export interface FundRewardsParams {
  authority: PublicKey;
  stakePool: PublicKey;
  rewardMint: PublicKey;
  amount: bigint;
  durationSecs: bigint | number;
  funderRewardToken?: PublicKey;
  rewardVault?: PublicKey;
  programId?: PublicKey;
}

export function buildFundRewardsIx(params: FundRewardsParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceStaking;
  const stakeConfig = deriveStakeConfigPda(programId);
  const rewardVault = params.rewardVault ?? deriveRewardVaultPda(params.stakePool, programId);
  const funderRewardToken =
    params.funderRewardToken ?? deriveAta(params.rewardMint, params.authority, false);
  const data = INSTRUCTION_CODERS.juiceStaking.encode('fund_rewards', {
    amount: toBn(params.amount),
    duration_secs: toBn(params.durationSecs),
  });
  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.authority),
      ro(stakeConfig),
      rw(params.stakePool),
      rw(rewardVault),
      rw(funderRewardToken),
      ro(TOKEN_PROGRAM_ID),
    ],
    data,
  });
}

export function buildFundRewardsTx(params: FundRewardsParams): Transaction {
  const tx = new Transaction();
  if (params.rewardMint.equals(NATIVE_MINT)) {
    tx.add(...buildWrapSolIxs(params.authority, params.amount).instructions);
  } else {
    tx.add(buildIdempotentAtaIx(params.authority, params.authority, params.rewardMint).ix);
  }
  tx.add(buildFundRewardsIx(params));
  return tx;
}

export interface StakeTokensParams {
  owner: PublicKey;
  stakePool: PublicKey;
  stakeMint: PublicKey;
  amount: bigint;
  stakeVault?: PublicKey;
  userStakeToken?: PublicKey;
  programId?: PublicKey;
}

export function buildStakeIx(params: StakeTokensParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceStaking;
  const stakeConfig = deriveStakeConfigPda(programId);
  const stakeVault = params.stakeVault ?? deriveStakeVaultPda(params.stakePool, programId);
  const userStake = deriveUserStakePda(params.stakePool, params.owner, programId);
  const userStakeToken =
    params.userStakeToken ?? deriveAta(params.stakeMint, params.owner, false);
  const data = INSTRUCTION_CODERS.juiceStaking.encode('stake', {
    amount: toBn(params.amount),
  });
  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.owner),
      ro(stakeConfig),
      rw(params.stakePool),
      rw(stakeVault),
      rw(userStake),
      rw(userStakeToken),
      ro(TOKEN_PROGRAM_ID),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildStakeTx(params: StakeTokensParams): Transaction {
  const tx = new Transaction();
  if (params.stakeMint.equals(NATIVE_MINT)) {
    tx.add(...buildWrapSolIxs(params.owner, params.amount).instructions);
  }
  tx.add(buildStakeIx(params));
  return tx;
}

export interface UnstakeTokensParams {
  owner: PublicKey;
  stakePool: PublicKey;
  stakeMint: PublicKey;
  amount: bigint;
  stakeVault?: PublicKey;
  userStakeToken?: PublicKey;
  unwrapSol?: boolean;
  programId?: PublicKey;
}

export function buildUnstakeIx(params: UnstakeTokensParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceStaking;
  const stakeVault = params.stakeVault ?? deriveStakeVaultPda(params.stakePool, programId);
  const userStake = deriveUserStakePda(params.stakePool, params.owner, programId);
  const userStakeToken =
    params.userStakeToken ?? deriveAta(params.stakeMint, params.owner, false);
  const data = INSTRUCTION_CODERS.juiceStaking.encode('unstake', {
    amount: toBn(params.amount),
  });
  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.owner),
      rw(params.stakePool),
      rw(stakeVault),
      rw(userStake),
      rw(userStakeToken),
      ro(TOKEN_PROGRAM_ID),
    ],
    data,
  });
}

export function buildUnstakeTx(params: UnstakeTokensParams): Transaction {
  const tx = new Transaction();
  const userStakeToken =
    params.userStakeToken ?? deriveAta(params.stakeMint, params.owner, false);
  tx.add(buildIdempotentAtaIx(params.owner, params.owner, params.stakeMint).ix);
  tx.add(buildUnstakeIx(params));
  if (params.stakeMint.equals(NATIVE_MINT) && params.unwrapSol !== false) {
    tx.add(buildUnwrapSolIx(params.owner, userStakeToken, params.owner));
  }
  return tx;
}

export interface ClaimRewardsParams {
  owner: PublicKey;
  stakePool: PublicKey;
  rewardMint: PublicKey;
  rewardVault?: PublicKey;
  userRewardToken?: PublicKey;
  unwrapSol?: boolean;
  programId?: PublicKey;
}

export function buildClaimRewardsIx(params: ClaimRewardsParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceStaking;
  const rewardVault = params.rewardVault ?? deriveRewardVaultPda(params.stakePool, programId);
  const userStake = deriveUserStakePda(params.stakePool, params.owner, programId);
  const userRewardToken =
    params.userRewardToken ?? deriveAta(params.rewardMint, params.owner, false);
  const data = INSTRUCTION_CODERS.juiceStaking.encode('claim_rewards', {});
  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.owner),
      rw(params.stakePool),
      rw(rewardVault),
      rw(userStake),
      rw(userRewardToken),
      ro(TOKEN_PROGRAM_ID),
    ],
    data,
  });
}

export function buildClaimRewardsTx(params: ClaimRewardsParams): Transaction {
  const tx = new Transaction();
  const userRewardToken =
    params.userRewardToken ?? deriveAta(params.rewardMint, params.owner, false);
  tx.add(buildIdempotentAtaIx(params.owner, params.owner, params.rewardMint).ix);
  tx.add(buildClaimRewardsIx(params));
  if (params.rewardMint.equals(NATIVE_MINT) && params.unwrapSol !== false) {
    tx.add(buildUnwrapSolIx(params.owner, userRewardToken, params.owner));
  }
  return tx;
}

// ===========================================================================
// 4. juice_band Builders
// ===========================================================================

export interface InitBandConfigParams {
  admin: PublicKey;
  keeper: PublicKey;
  treasury: PublicKey;
  paused: boolean;
  minPositionLamports: bigint;
  maxPositionLamports: bigint;
  maxOwnerLamports: bigint;
  maxTotalLamports: bigint;
  minRealQuote: bigint;
  minGapSecs: bigint | number;
  maxLifetimeSecs: bigint | number;
  feeEntryLamports: bigint;
  feeExitLamports: bigint;
  closeRewardLamports: bigint;
  protocolFeeBps: number;
  programId?: PublicKey;
}

export function buildInitBandConfigIx(params: InitBandConfigParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceBand;
  const bandConfig = deriveBandConfigPda(programId);
  const data = INSTRUCTION_CODERS.juiceBand.encode('init_config', {
    keeper: params.keeper,
    treasury: params.treasury,
    paused: params.paused,
    min_position_lamports: toBn(params.minPositionLamports),
    max_position_lamports: toBn(params.maxPositionLamports),
    max_owner_lamports: toBn(params.maxOwnerLamports),
    max_total_lamports: toBn(params.maxTotalLamports),
    min_real_quote: toBn(params.minRealQuote),
    min_gap_secs: toBn(params.minGapSecs),
    max_lifetime_secs: toBn(params.maxLifetimeSecs),
    fee_entry_lamports: toBn(params.feeEntryLamports),
    fee_exit_lamports: toBn(params.feeExitLamports),
    close_reward_lamports: toBn(params.closeRewardLamports),
    protocol_fee_bps: params.protocolFeeBps,
  });
  return new TransactionInstruction({
    programId,
    keys: [signerRw(params.admin), rw(bandConfig), ro(SYSTEM_PROGRAM_ID)],
    data,
  });
}

export function buildInitBandConfigTx(params: InitBandConfigParams): Transaction {
  return new Transaction().add(buildInitBandConfigIx(params));
}

export function buildRecordObservationIx(
  payer: PublicKey,
  pool: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceBand,
): TransactionInstruction {
  const bandObs = deriveBandObsPda(pool, programId);
  const data = INSTRUCTION_CODERS.juiceBand.encode('record_observation', {});
  return new TransactionInstruction({
    programId,
    keys: [signerRw(payer), ro(pool), rw(bandObs), ro(SYSTEM_PROGRAM_ID)],
    data,
  });
}

export function buildRecordObservationTx(
  payer: PublicKey,
  pool: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceBand,
): Transaction {
  return new Transaction().add(buildRecordObservationIx(payer, pool, programId));
}

export interface CreateBandPositionParams {
  owner: PublicKey;
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  lpMint?: PublicKey;
  nonce: bigint | number;
  depositLamports: bigint;
  cycles: number;
  lowerBps: number;
  upperBps: number;
  hysteresisBps: number;
  trailing: boolean;
  withdrawBps: number;
  waitMode: number;
  minGapSecs: bigint | number;
  maxReentriesPerDay: number;
  maxCostBps: number;
  lifetimeSecs: bigint | number;
  centreBase?: bigint;
  centreQuote?: bigint;
  ownerQuoteToken?: PublicKey;
  ammProgramId?: PublicKey;
  programId?: PublicKey;
}

export function buildCreateBandPositionIx(
  params: CreateBandPositionParams,
): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceBand;
  const ammProgramId = params.ammProgramId ?? PROGRAM_IDS.juiceAmm;
  const bandConfig = deriveBandConfigPda(programId);
  const ammConfig = deriveAmmConfigPda(ammProgramId);
  const lpMint = params.lpMint ?? deriveLpMintPda(params.pool, ammProgramId);
  const position = deriveBandPositionPda(params.owner, params.nonce, programId);
  const auth = deriveBandAuthPda(position, programId);
  const { baseEscrow, quoteEscrow, lpEscrow } = deriveBandEscrows(position, programId);
  const ownerQuoteToken =
    params.ownerQuoteToken ?? deriveAta(params.quoteMint, params.owner, false);
  const ownerStats = deriveBandOwnerStatsPda(params.owner, programId);

  const data = INSTRUCTION_CODERS.juiceBand.encode('create_position', {
    nonce: toBn(params.nonce),
    deposit_lamports: toBn(params.depositLamports),
    cycles: params.cycles,
    lower_bps: params.lowerBps,
    upper_bps: params.upperBps,
    hysteresis_bps: params.hysteresisBps,
    trailing: params.trailing,
    withdraw_bps: params.withdrawBps,
    wait_mode: params.waitMode,
    min_gap_secs: toBn(params.minGapSecs),
    max_reentries_per_day: params.maxReentriesPerDay,
    max_cost_bps: params.maxCostBps,
    lifetime_secs: toBn(params.lifetimeSecs),
    centre_base: toBn(params.centreBase ?? 0n),
    centre_quote: toBn(params.centreQuote ?? 0n),
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.owner),
      rw(bandConfig),
      ro(ammConfig),
      ro(params.pool),
      ro(params.baseMint),
      ro(params.quoteMint),
      ro(lpMint),
      rw(position),
      rw(auth),
      rw(baseEscrow),
      rw(quoteEscrow),
      rw(lpEscrow),
      rw(ownerQuoteToken),
      rw(ownerStats),
      ro(TOKEN_PROGRAM_ID),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildCreateBandPositionTx(params: CreateBandPositionParams): Transaction {
  const tx = new Transaction();
  if (params.quoteMint.equals(NATIVE_MINT)) {
    tx.add(...buildWrapSolIxs(params.owner, params.depositLamports).instructions);
  } else {
    tx.add(buildIdempotentAtaIx(params.owner, params.owner, params.quoteMint).ix);
  }
  tx.add(buildCreateBandPositionIx(params));
  return tx;
}

export interface SetBandParamsInput {
  owner: PublicKey;
  position: PublicKey;
  lowerBps: number;
  upperBps: number;
  hysteresisBps: number;
  trailing: boolean;
  withdrawBps: number;
  waitMode: number;
  minGapSecs: bigint | number;
  maxReentriesPerDay: number;
  maxCostBps: number;
  active: boolean;
  ammProgramId?: PublicKey;
  programId?: PublicKey;
}

export function buildSetBandParamsIx(params: SetBandParamsInput): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceBand;
  const ammProgramId = params.ammProgramId ?? PROGRAM_IDS.juiceAmm;
  const bandConfig = deriveBandConfigPda(programId);
  const ammConfig = deriveAmmConfigPda(ammProgramId);
  const data = INSTRUCTION_CODERS.juiceBand.encode('set_params', {
    lower_bps: params.lowerBps,
    upper_bps: params.upperBps,
    hysteresis_bps: params.hysteresisBps,
    trailing: params.trailing,
    withdraw_bps: params.withdrawBps,
    wait_mode: params.waitMode,
    min_gap_secs: toBn(params.minGapSecs),
    max_reentries_per_day: params.maxReentriesPerDay,
    max_cost_bps: params.maxCostBps,
    active: params.active,
  });
  return new TransactionInstruction({
    programId,
    keys: [signerRo(params.owner), ro(bandConfig), ro(ammConfig), rw(params.position)],
    data,
  });
}

export function buildSetBandParamsTx(params: SetBandParamsInput): Transaction {
  return new Transaction().add(buildSetBandParamsIx(params));
}

export function buildTopUpBandIx(
  owner: PublicKey,
  position: PublicKey,
  lamports: bigint,
  programId: PublicKey = PROGRAM_IDS.juiceBand,
): TransactionInstruction {
  const auth = deriveBandAuthPda(position, programId);
  const data = INSTRUCTION_CODERS.juiceBand.encode('top_up', {
    lamports: toBn(lamports),
  });
  return new TransactionInstruction({
    programId,
    keys: [signerRw(owner), rw(position), rw(auth), ro(SYSTEM_PROGRAM_ID)],
    data,
  });
}

export function buildTopUpBandTx(
  owner: PublicKey,
  position: PublicKey,
  lamports: bigint,
  programId: PublicKey = PROGRAM_IDS.juiceBand,
): Transaction {
  return new Transaction().add(buildTopUpBandIx(owner, position, lamports, programId));
}

export function buildRenewBandIx(
  owner: PublicKey,
  position: PublicKey,
  extendSecs: bigint | number,
  programId: PublicKey = PROGRAM_IDS.juiceBand,
): TransactionInstruction {
  const bandConfig = deriveBandConfigPda(programId);
  const data = INSTRUCTION_CODERS.juiceBand.encode('renew', {
    extend_secs: toBn(extendSecs),
  });
  return new TransactionInstruction({
    programId,
    keys: [signerRo(owner), ro(bandConfig), rw(position)],
    data,
  });
}

export function buildRenewBandTx(
  owner: PublicKey,
  position: PublicKey,
  extendSecs: bigint | number,
  programId: PublicKey = PROGRAM_IDS.juiceBand,
): Transaction {
  return new Transaction().add(buildRenewBandIx(owner, position, extendSecs, programId));
}

export interface KeeperBandOpBaseParams {
  keeper: PublicKey;
  position: PublicKey;
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  poolCreator: PublicKey;
  protocolFeeRecipient: PublicKey;
  lpMint?: PublicKey;
  poolBaseTokenAccount?: PublicKey;
  poolQuoteTokenAccount?: PublicKey;
  protocolFeeTokenAccount?: PublicKey;
  creatorFeeTokenAccount?: PublicKey;
  ammProgramId?: PublicKey;
  programId?: PublicKey;
}

export interface EnterBandParams extends KeeperBandOpBaseParams {
  minLpOut: bigint;
}

export function buildEnterBandIx(params: EnterBandParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceBand;
  const ammProgramId = params.ammProgramId ?? PROGRAM_IDS.juiceAmm;
  const bandConfig = deriveBandConfigPda(programId);
  const ammConfig = deriveAmmConfigPda(ammProgramId);
  const auth = deriveBandAuthPda(params.position, programId);
  const { baseEscrow, quoteEscrow, lpEscrow } = deriveBandEscrows(params.position, programId);
  const lpMint = params.lpMint ?? deriveLpMintPda(params.pool, ammProgramId);
  const poolBase = params.poolBaseTokenAccount ?? deriveAta(params.baseMint, params.pool, true);
  const poolQuote = params.poolQuoteTokenAccount ?? deriveAta(params.quoteMint, params.pool, true);
  const protocolFeeAta =
    params.protocolFeeTokenAccount ??
    deriveAta(params.quoteMint, params.protocolFeeRecipient, true);
  const creatorFeeAta =
    params.creatorFeeTokenAccount ?? deriveAta(params.quoteMint, params.poolCreator, true);

  const data = INSTRUCTION_CODERS.juiceBand.encode('enter_band', {
    min_lp_out: toBn(params.minLpOut),
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.keeper),
      ro(bandConfig),
      ro(ammConfig),
      rw(params.position),
      rw(auth),
      rw(baseEscrow),
      rw(quoteEscrow),
      rw(lpEscrow),
      rw(params.pool),
      rw(lpMint),
      rw(poolBase),
      rw(poolQuote),
      rw(protocolFeeAta),
      rw(creatorFeeAta),
      ro(ammProgramId),
      ro(TOKEN_PROGRAM_ID),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildEnterBandTx(params: EnterBandParams): Transaction {
  const tx = new Transaction();
  tx.add(buildIdempotentAtaIx(params.keeper, params.protocolFeeRecipient, params.quoteMint).ix);
  tx.add(buildIdempotentAtaIx(params.keeper, params.poolCreator, params.quoteMint).ix);
  tx.add(buildEnterBandIx(params));
  return tx;
}

export interface ExitBandParams extends KeeperBandOpBaseParams {
  minBaseOut: bigint;
  minQuoteOut: bigint;
}

export function buildExitBandIx(params: ExitBandParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceBand;
  const ammProgramId = params.ammProgramId ?? PROGRAM_IDS.juiceAmm;
  const bandConfig = deriveBandConfigPda(programId);
  const ammConfig = deriveAmmConfigPda(ammProgramId);
  const auth = deriveBandAuthPda(params.position, programId);
  const { baseEscrow, quoteEscrow, lpEscrow } = deriveBandEscrows(params.position, programId);
  const lpMint = params.lpMint ?? deriveLpMintPda(params.pool, ammProgramId);
  const poolBase = params.poolBaseTokenAccount ?? deriveAta(params.baseMint, params.pool, true);
  const poolQuote = params.poolQuoteTokenAccount ?? deriveAta(params.quoteMint, params.pool, true);
  const protocolFeeAta =
    params.protocolFeeTokenAccount ??
    deriveAta(params.quoteMint, params.protocolFeeRecipient, true);
  const creatorFeeAta =
    params.creatorFeeTokenAccount ?? deriveAta(params.quoteMint, params.poolCreator, true);

  const data = INSTRUCTION_CODERS.juiceBand.encode('exit_band', {
    min_base_out: toBn(params.minBaseOut),
    min_quote_out: toBn(params.minQuoteOut),
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.keeper),
      ro(bandConfig),
      ro(ammConfig),
      rw(params.position),
      rw(auth),
      rw(baseEscrow),
      rw(quoteEscrow),
      rw(lpEscrow),
      rw(params.pool),
      rw(lpMint),
      rw(poolBase),
      rw(poolQuote),
      rw(protocolFeeAta),
      rw(creatorFeeAta),
      ro(ammProgramId),
      ro(TOKEN_PROGRAM_ID),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildExitBandTx(params: ExitBandParams): Transaction {
  const tx = new Transaction();
  tx.add(buildIdempotentAtaIx(params.keeper, params.protocolFeeRecipient, params.quoteMint).ix);
  tx.add(buildIdempotentAtaIx(params.keeper, params.poolCreator, params.quoteMint).ix);
  tx.add(buildExitBandIx(params));
  return tx;
}

export interface OwnerWithdrawBandParams {
  owner: PublicKey;
  position: PublicKey;
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  deactivate: boolean;
  lpMint?: PublicKey;
  poolBaseTokenAccount?: PublicKey;
  poolQuoteTokenAccount?: PublicKey;
  ammProgramId?: PublicKey;
  programId?: PublicKey;
}

export function buildOwnerWithdrawBandIx(
  params: OwnerWithdrawBandParams,
): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceBand;
  const ammProgramId = params.ammProgramId ?? PROGRAM_IDS.juiceAmm;
  const auth = deriveBandAuthPda(params.position, programId);
  const { baseEscrow, quoteEscrow, lpEscrow } = deriveBandEscrows(params.position, programId);
  const lpMint = params.lpMint ?? deriveLpMintPda(params.pool, ammProgramId);
  const poolBase = params.poolBaseTokenAccount ?? deriveAta(params.baseMint, params.pool, true);
  const poolQuote = params.poolQuoteTokenAccount ?? deriveAta(params.quoteMint, params.pool, true);

  const data = INSTRUCTION_CODERS.juiceBand.encode('owner_withdraw', {
    deactivate: params.deactivate,
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRo(params.owner),
      rw(params.position),
      rw(auth),
      rw(baseEscrow),
      rw(quoteEscrow),
      rw(lpEscrow),
      rw(params.pool),
      rw(lpMint),
      rw(poolBase),
      rw(poolQuote),
      ro(ammProgramId),
      ro(TOKEN_PROGRAM_ID),
    ],
    data,
  });
}

export function buildOwnerWithdrawBandTx(params: OwnerWithdrawBandParams): Transaction {
  return new Transaction().add(buildOwnerWithdrawBandIx(params));
}

export interface CloseBandPositionParams {
  caller?: PublicKey;
  owner: PublicKey;
  keeper: PublicKey;
  position: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  lpMint: PublicKey;
  ownerBaseToken?: PublicKey;
  ownerQuoteToken?: PublicKey;
  ownerLpToken?: PublicKey;
  unwrapSol?: boolean;
  programId?: PublicKey;
}

export function buildCloseBandPositionIx(
  params: CloseBandPositionParams,
): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceBand;
  const caller = params.caller ?? params.owner;
  const bandConfig = deriveBandConfigPda(programId);
  const auth = deriveBandAuthPda(params.position, programId);
  const { baseEscrow, quoteEscrow, lpEscrow } = deriveBandEscrows(params.position, programId);
  const ownerBaseToken = params.ownerBaseToken ?? deriveAta(params.baseMint, params.owner, false);
  const ownerQuoteToken =
    params.ownerQuoteToken ?? deriveAta(params.quoteMint, params.owner, false);
  const ownerLpToken = params.ownerLpToken ?? deriveAta(params.lpMint, params.owner, false);
  const ownerStats = deriveBandOwnerStatsPda(params.owner, programId);

  const data = INSTRUCTION_CODERS.juiceBand.encode('close', {});

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(caller),
      rw(params.owner),
      rw(params.keeper),
      rw(bandConfig),
      rw(params.position),
      rw(auth),
      rw(baseEscrow),
      rw(quoteEscrow),
      rw(lpEscrow),
      rw(ownerBaseToken),
      rw(ownerQuoteToken),
      rw(ownerLpToken),
      rw(ownerStats),
      ro(TOKEN_PROGRAM_ID),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildCloseBandPositionTx(params: CloseBandPositionParams): Transaction {
  const caller = params.caller ?? params.owner;
  const tx = new Transaction();
  const ownerQuoteToken =
    params.ownerQuoteToken ?? deriveAta(params.quoteMint, params.owner, false);
  tx.add(buildIdempotentAtaIx(caller, params.owner, params.baseMint).ix);
  tx.add(buildIdempotentAtaIx(caller, params.owner, params.quoteMint).ix);
  tx.add(buildIdempotentAtaIx(caller, params.owner, params.lpMint).ix);
  tx.add(buildCloseBandPositionIx(params));
  if (
    params.quoteMint.equals(NATIVE_MINT) &&
    params.unwrapSol !== false &&
    caller.equals(params.owner)
  ) {
    tx.add(buildUnwrapSolIx(params.owner, ownerQuoteToken, params.owner));
  }
  return tx;
}

// ===========================================================================
// 5. juice_dca Builders
// ===========================================================================

export interface InitDcaConfigParams {
  admin: PublicKey;
  keeper: PublicKey;
  treasury: PublicKey;
  paused: boolean;
  minIntervalSecs: bigint | number;
  maxDurationSecs: bigint | number;
  keeperFeeLamports: bigint;
  protocolFeeBps: number;
  minFillLamports: bigint;
  maxFillLamports: bigint;
  maxPlanLamports: bigint;
  maxOwnerLamports: bigint;
  maxTotalLamports: bigint;
  programId?: PublicKey;
}

export function buildInitDcaConfigIx(params: InitDcaConfigParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceDca;
  const dcaConfig = deriveDcaConfigPda(programId);
  const data = INSTRUCTION_CODERS.juiceDca.encode('init_config', {
    keeper: params.keeper,
    treasury: params.treasury,
    paused: params.paused,
    min_interval_secs: toBn(params.minIntervalSecs),
    max_duration_secs: toBn(params.maxDurationSecs),
    keeper_fee_lamports: toBn(params.keeperFeeLamports),
    protocol_fee_bps: params.protocolFeeBps,
    min_fill_lamports: toBn(params.minFillLamports),
    max_fill_lamports: toBn(params.maxFillLamports),
    max_plan_lamports: toBn(params.maxPlanLamports),
    max_owner_lamports: toBn(params.maxOwnerLamports),
    max_total_lamports: toBn(params.maxTotalLamports),
  });
  return new TransactionInstruction({
    programId,
    keys: [signerRw(params.admin), rw(dcaConfig), ro(SYSTEM_PROGRAM_ID)],
    data,
  });
}

export function buildInitDcaConfigTx(params: InitDcaConfigParams): Transaction {
  return new Transaction().add(buildInitDcaConfigIx(params));
}

export interface CreateDcaPlanParams {
  owner: PublicKey;
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  nonce: bigint | number;
  side: 0 | 1;
  totalIn: bigint;
  fillsTotal: number;
  intervalSecs: bigint | number;
  startAt?: bigint | number;
  maxCostBps: number;
  limitNum?: bigint;
  limitDen?: bigint;
  ownerInToken?: PublicKey;
  programId?: PublicKey;
}

export function buildCreateDcaPlanIx(params: CreateDcaPlanParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceDca;
  const dcaConfig = deriveDcaConfigPda(programId);
  const inputMint = params.side === 0 ? params.quoteMint : params.baseMint;
  const outputMint = params.side === 0 ? params.baseMint : params.quoteMint;
  const plan = deriveDcaPlanPda(params.owner, params.nonce, programId);
  const auth = deriveDcaAuthPda(plan, programId);
  const inputEscrow = deriveDcaInputEscrowPda(plan, programId);
  const outEscrow = deriveDcaOutEscrowPda(plan, programId);
  const ownerInToken = params.ownerInToken ?? deriveAta(inputMint, params.owner, false);
  const ownerStats = deriveDcaOwnerStatsPda(params.owner, programId);

  const data = INSTRUCTION_CODERS.juiceDca.encode('create_plan', {
    nonce: toBn(params.nonce),
    side: params.side,
    total_in: toBn(params.totalIn),
    fills_total: params.fillsTotal,
    interval_secs: toBn(params.intervalSecs),
    start_at: toBn(params.startAt ?? 0),
    max_cost_bps: params.maxCostBps,
    limit_num: toBn(params.limitNum ?? 0n),
    limit_den: toBn(params.limitDen ?? 0n),
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.owner),
      rw(dcaConfig),
      ro(params.pool),
      ro(inputMint),
      ro(outputMint),
      rw(plan),
      rw(auth),
      rw(inputEscrow),
      rw(outEscrow),
      rw(ownerInToken),
      rw(ownerStats),
      ro(TOKEN_PROGRAM_ID),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildCreateDcaPlanTx(params: CreateDcaPlanParams): Transaction {
  const tx = new Transaction();
  const inputMint = params.side === 0 ? params.quoteMint : params.baseMint;
  if (inputMint.equals(NATIVE_MINT)) {
    tx.add(...buildWrapSolIxs(params.owner, params.totalIn).instructions);
  } else {
    tx.add(buildIdempotentAtaIx(params.owner, params.owner, inputMint).ix);
  }
  tx.add(buildCreateDcaPlanIx(params));
  return tx;
}

export interface ExecuteDcaSliceParams {
  keeper: PublicKey;
  owner: PublicKey;
  plan: PublicKey;
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  side: 0 | 1;
  poolCreator: PublicKey;
  protocolFeeRecipient: PublicKey;
  minOutGuard?: bigint;
  ownerOutTokenAccount?: PublicKey;
  poolBaseTokenAccount?: PublicKey;
  poolQuoteTokenAccount?: PublicKey;
  protocolFeeTokenAccount?: PublicKey;
  creatorFeeTokenAccount?: PublicKey;
  ammProgramId?: PublicKey;
  programId?: PublicKey;
}

export function buildExecuteDcaSliceIx(params: ExecuteDcaSliceParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceDca;
  const ammProgramId = params.ammProgramId ?? PROGRAM_IDS.juiceAmm;
  const dcaConfig = deriveDcaConfigPda(programId);
  const ammConfig = deriveAmmConfigPda(ammProgramId);
  const auth = deriveDcaAuthPda(params.plan, programId);
  const inputEscrow = deriveDcaInputEscrowPda(params.plan, programId);
  const outEscrow = deriveDcaOutEscrowPda(params.plan, programId);
  const outputMint = params.side === 0 ? params.baseMint : params.quoteMint;
  const ownerOutTokenAccount =
    params.ownerOutTokenAccount ?? deriveAta(outputMint, params.owner, false);
  const ownerStats = deriveDcaOwnerStatsPda(params.owner, programId);
  const poolBase = params.poolBaseTokenAccount ?? deriveAta(params.baseMint, params.pool, true);
  const poolQuote = params.poolQuoteTokenAccount ?? deriveAta(params.quoteMint, params.pool, true);
  const protocolFeeAta =
    params.protocolFeeTokenAccount ??
    deriveAta(params.quoteMint, params.protocolFeeRecipient, true);
  const creatorFeeAta =
    params.creatorFeeTokenAccount ?? deriveAta(params.quoteMint, params.poolCreator, true);

  const data = INSTRUCTION_CODERS.juiceDca.encode('execute_slice', {
    min_out_guard: toBn(params.minOutGuard ?? 0n),
  });

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(params.keeper),
      rw(dcaConfig),
      ro(ammConfig),
      rw(params.plan),
      rw(auth),
      rw(inputEscrow),
      rw(outEscrow),
      rw(ownerOutTokenAccount),
      rw(ownerStats),
      rw(params.pool),
      rw(poolBase),
      rw(poolQuote),
      rw(protocolFeeAta),
      rw(creatorFeeAta),
      ro(ammProgramId),
      ro(TOKEN_PROGRAM_ID),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildExecuteDcaSliceTx(params: ExecuteDcaSliceParams): Transaction {
  const tx = new Transaction();
  const outputMint = params.side === 0 ? params.baseMint : params.quoteMint;
  tx.add(buildIdempotentAtaIx(params.keeper, params.owner, outputMint).ix);
  tx.add(buildIdempotentAtaIx(params.keeper, params.protocolFeeRecipient, params.quoteMint).ix);
  tx.add(buildIdempotentAtaIx(params.keeper, params.poolCreator, params.quoteMint).ix);
  tx.add(buildExecuteDcaSliceIx(params));
  return tx;
}

export interface CloseDcaPlanParams {
  caller?: PublicKey;
  owner: PublicKey;
  plan: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  side: 0 | 1;
  ownerInTokenAccount?: PublicKey;
  ownerOutTokenAccount?: PublicKey;
  unwrapSol?: boolean;
  programId?: PublicKey;
}

export function buildCloseDcaPlanIx(params: CloseDcaPlanParams): TransactionInstruction {
  const programId = params.programId ?? PROGRAM_IDS.juiceDca;
  const caller = params.caller ?? params.owner;
  const dcaConfig = deriveDcaConfigPda(programId);
  const auth = deriveDcaAuthPda(params.plan, programId);
  const inputEscrow = deriveDcaInputEscrowPda(params.plan, programId);
  const outEscrow = deriveDcaOutEscrowPda(params.plan, programId);
  const inputMint = params.side === 0 ? params.quoteMint : params.baseMint;
  const outputMint = params.side === 0 ? params.baseMint : params.quoteMint;
  const ownerInTokenAccount =
    params.ownerInTokenAccount ?? deriveAta(inputMint, params.owner, false);
  const ownerOutTokenAccount =
    params.ownerOutTokenAccount ?? deriveAta(outputMint, params.owner, false);
  const ownerStats = deriveDcaOwnerStatsPda(params.owner, programId);

  const data = INSTRUCTION_CODERS.juiceDca.encode('close_plan', {});

  return new TransactionInstruction({
    programId,
    keys: [
      signerRw(caller),
      rw(params.owner),
      rw(dcaConfig),
      rw(params.plan),
      rw(auth),
      rw(inputEscrow),
      rw(outEscrow),
      rw(ownerInTokenAccount),
      rw(ownerOutTokenAccount),
      rw(ownerStats),
      ro(TOKEN_PROGRAM_ID),
      ro(SYSTEM_PROGRAM_ID),
    ],
    data,
  });
}

export function buildCloseDcaPlanTx(params: CloseDcaPlanParams): Transaction {
  const caller = params.caller ?? params.owner;
  const inputMint = params.side === 0 ? params.quoteMint : params.baseMint;
  const outputMint = params.side === 0 ? params.baseMint : params.quoteMint;
  const ownerInTokenAccount =
    params.ownerInTokenAccount ?? deriveAta(inputMint, params.owner, false);
  const ownerOutTokenAccount =
    params.ownerOutTokenAccount ?? deriveAta(outputMint, params.owner, false);

  const tx = new Transaction();
  tx.add(buildIdempotentAtaIx(caller, params.owner, inputMint).ix);
  tx.add(buildIdempotentAtaIx(caller, params.owner, outputMint).ix);
  tx.add(buildCloseDcaPlanIx(params));

  if (params.unwrapSol !== false && caller.equals(params.owner)) {
    if (inputMint.equals(NATIVE_MINT)) {
      tx.add(buildUnwrapSolIx(params.owner, ownerInTokenAccount, params.owner));
    } else if (outputMint.equals(NATIVE_MINT)) {
      tx.add(buildUnwrapSolIx(params.owner, ownerOutTokenAccount, params.owner));
    }
  }
  return tx;
}

export const buildCancelDcaPlanIx = buildCloseDcaPlanIx;
export const buildCancelDcaPlanTx = buildCloseDcaPlanTx;
