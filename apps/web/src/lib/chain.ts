import {
  ACCOUNT_CODERS,
  deriveAmmConfigPda,
  deriveBandConfigPda,
  deriveDcaConfigPda,
  deriveLockConfigPda,
  deriveUserStakePda,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
} from '@juice-clone/sdk';
import { Connection, PublicKey, Transaction } from '@solana/web3.js';
import type { WalletContextState } from '@solana/wallet-adapter-react';

export interface WalletTokenBalance {
  mint: string;
  amount: bigint;
  decimals: number;
  ata: string;
}

export interface WalletBalances {
  solLamports: bigint;
  tokens: Map<string, WalletTokenBalance>;
}

export async function fetchWalletBalances(
  connection: Connection,
  owner: PublicKey,
): Promise<WalletBalances> {
  const [solLamports, parsedAccounts] = await Promise.all([
    connection.getBalance(owner, 'confirmed'),
    connection.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }, 'confirmed'),
  ]);

  const tokens = new Map<string, WalletTokenBalance>();
  for (const item of parsedAccounts.value) {
    const info = (item.account.data as { parsed?: { info?: Record<string, unknown> } }).parsed?.info;
    if (!info) continue;
    const mint = String(info.mint ?? '');
    const tokenAmount = info.tokenAmount as { amount?: string; decimals?: number } | undefined;
    if (!mint || !tokenAmount) continue;
    const raw = BigInt(tokenAmount.amount ?? '0');
    const decimals = Number(tokenAmount.decimals ?? 0);
    const prev = tokens.get(mint);
    tokens.set(mint, {
      mint,
      amount: (prev?.amount ?? 0n) + raw,
      decimals,
      ata: item.pubkey.toBase58(),
    });
  }

  return {
    solLamports: BigInt(solLamports),
    tokens,
  };
}

export interface OnChainAmmConfig {
  admin: PublicKey;
  protocolFeeRecipient: PublicKey;
  lpFeeBps: number;
  protocolFeeBps: number;
  creatorFeeBps: number;
}

export interface OnChainPoolInfo {
  index: number;
  creator: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  lpMint: PublicKey;
  baseReserve: bigint;
  quoteReserve: bigint;
  lpSupply: bigint;
}

export async function fetchAmmConfigAndPool(
  connection: Connection,
  poolPubkey: PublicKey,
): Promise<{ config: OnChainAmmConfig; pool: OnChainPoolInfo }> {
  const configPda = deriveAmmConfigPda();
  const [cfgInfo, poolInfo] = await connection.getMultipleAccountsInfo(
    [configPda, poolPubkey],
    'confirmed',
  );
  if (!cfgInfo) {
    throw new Error('AMM global config account not initialized on-chain.');
  }
  if (!poolInfo) {
    throw new Error('Pool account not found on-chain.');
  }
  const cfg = ACCOUNT_CODERS.juiceAmm.decode('GlobalConfig', Buffer.from(cfgInfo.data)) as {
    admin: PublicKey;
    protocol_fee_recipient: PublicKey;
    lp_fee_bps: number;
    protocol_fee_bps: number;
    creator_fee_bps: number;
  };
  const pool = ACCOUNT_CODERS.juiceAmm.decode('Pool', Buffer.from(poolInfo.data)) as {
    index: number;
    creator: PublicKey;
    base_mint: PublicKey;
    quote_mint: PublicKey;
    lp_mint: PublicKey;
    base_reserve: { toString(): string };
    quote_reserve: { toString(): string };
    lp_supply: { toString(): string };
  };

  return {
    config: {
      admin: new PublicKey(cfg.admin),
      protocolFeeRecipient: new PublicKey(cfg.protocol_fee_recipient),
      lpFeeBps: Number(cfg.lp_fee_bps),
      protocolFeeBps: Number(cfg.protocol_fee_bps),
      creatorFeeBps: Number(cfg.creator_fee_bps),
    },
    pool: {
      index: Number(pool.index),
      creator: new PublicKey(pool.creator),
      baseMint: new PublicKey(pool.base_mint),
      quoteMint: new PublicKey(pool.quote_mint),
      lpMint: new PublicKey(pool.lp_mint),
      baseReserve: BigInt(pool.base_reserve.toString()),
      quoteReserve: BigInt(pool.quote_reserve.toString()),
      lpSupply: BigInt(pool.lp_supply.toString()),
    },
  };
}

export async function fetchOnChainLockConfig(
  connection: Connection,
): Promise<{ treasury: PublicKey; feeLamports: bigint }> {
  const info = await connection.getAccountInfo(deriveLockConfigPda(), 'confirmed');
  if (!info) {
    throw new Error('Lock config account not initialized on-chain.');
  }
  const decoded = ACCOUNT_CODERS.juiceLock.decode('LockConfig', Buffer.from(info.data)) as {
    treasury: PublicKey;
    fee_lamports: { toString(): string };
  };
  return {
    treasury: new PublicKey(decoded.treasury),
    feeLamports: BigInt(decoded.fee_lamports.toString()),
  };
}

export async function fetchOnChainBandConfig(connection: Connection): Promise<{
  keeper: PublicKey;
  treasury: PublicKey;
  paused: boolean;
  minPositionLamports: bigint;
  maxPositionLamports: bigint;
  maxOwnerLamports: bigint;
  maxTotalLamports: bigint;
  totalOpenLamports: bigint;
  minRealQuote: bigint;
  minGapSecs: number;
  maxLifetimeSecs: number;
  feeEntryLamports: bigint;
  feeExitLamports: bigint;
  closeRewardLamports: bigint;
  protocolFeeBps: number;
}> {
  const info = await connection.getAccountInfo(deriveBandConfigPda(), 'confirmed');
  if (!info) {
    throw new Error('Band config account not initialized on-chain.');
  }
  const d = ACCOUNT_CODERS.juiceBand.decode('BandConfig', Buffer.from(info.data)) as Record<
    string,
    unknown
  >;
  return {
    keeper: new PublicKey(d.keeper as PublicKey),
    treasury: new PublicKey(d.treasury as PublicKey),
    paused: Boolean(d.paused),
    minPositionLamports: BigInt(String(d.min_position_lamports)),
    maxPositionLamports: BigInt(String(d.max_position_lamports)),
    maxOwnerLamports: BigInt(String(d.max_owner_lamports)),
    maxTotalLamports: BigInt(String(d.max_total_lamports)),
    totalOpenLamports: BigInt(String(d.total_open_lamports)),
    minRealQuote: BigInt(String(d.min_real_quote)),
    minGapSecs: Number(d.min_gap_secs),
    maxLifetimeSecs: Number(d.max_lifetime_secs),
    feeEntryLamports: BigInt(String(d.fee_entry_lamports)),
    feeExitLamports: BigInt(String(d.fee_exit_lamports)),
    closeRewardLamports: BigInt(String(d.close_reward_lamports)),
    protocolFeeBps: Number(d.protocol_fee_bps),
  };
}

export async function fetchOnChainDcaConfig(connection: Connection): Promise<{
  keeper: PublicKey;
  paused: boolean;
  minIntervalSecs: number;
  maxDurationSecs: number;
  keeperFeeLamports: bigint;
  minFillLamports: bigint;
  maxFillLamports: bigint;
  maxPlanLamports: bigint;
  maxOwnerLamports: bigint;
  maxTotalLamports: bigint;
  totalOpenLamports: bigint;
}> {
  const info = await connection.getAccountInfo(deriveDcaConfigPda(), 'confirmed');
  if (!info) {
    throw new Error('DCA config account not initialized on-chain.');
  }
  const d = ACCOUNT_CODERS.juiceDca.decode('DcaConfig', Buffer.from(info.data)) as Record<
    string,
    unknown
  >;
  return {
    keeper: new PublicKey(d.keeper as PublicKey),
    paused: Boolean(d.paused),
    minIntervalSecs: Number(d.min_interval_secs),
    maxDurationSecs: Number(d.max_duration_secs),
    keeperFeeLamports: BigInt(String(d.keeper_fee_lamports)),
    minFillLamports: BigInt(String(d.min_fill_lamports)),
    maxFillLamports: BigInt(String(d.max_fill_lamports)),
    maxPlanLamports: BigInt(String(d.max_plan_lamports)),
    maxOwnerLamports: BigInt(String(d.max_owner_lamports)),
    maxTotalLamports: BigInt(String(d.max_total_lamports)),
    totalOpenLamports: BigInt(String(d.total_open_lamports)),
  };
}

export async function fetchOnChainUserStake(
  connection: Connection,
  stakePool: PublicKey,
  owner: PublicKey,
): Promise<{
  amount: bigint;
  rewardPerTokenPaid: bigint;
  rewardsOwed: bigint;
} | null> {
  const pda = deriveUserStakePda(stakePool, owner);
  const info = await connection.getAccountInfo(pda, 'confirmed');
  if (!info) return null;
  const d = ACCOUNT_CODERS.juiceStaking.decode('UserStake', Buffer.from(info.data)) as Record<
    string,
    unknown
  >;
  return {
    amount: BigInt(String(d.amount)),
    rewardPerTokenPaid: BigInt(String(d.reward_per_token_paid)),
    rewardsOwed: BigInt(String(d.rewards_owed)),
  };
}

export async function fetchOnChainStakePoolMath(
  connection: Connection,
  stakePool: PublicKey,
): Promise<{
  totalStaked: bigint;
  rewardRateScaled: bigint;
  lastUpdateTs: number;
  periodFinishTs: number;
  rewardPerTokenStored: bigint;
} | null> {
  const info = await connection.getAccountInfo(stakePool, 'confirmed');
  if (!info) return null;
  const d = ACCOUNT_CODERS.juiceStaking.decode('StakePool', Buffer.from(info.data)) as Record<
    string,
    unknown
  >;
  return {
    totalStaked: BigInt(String(d.total_staked)),
    rewardRateScaled: BigInt(String(d.reward_rate_scaled)),
    lastUpdateTs: Number(d.last_update_ts),
    periodFinishTs: Number(d.period_finish_ts),
    rewardPerTokenStored: BigInt(String(d.reward_per_token_stored)),
  };
}

export async function sendAndConfirmWalletTx(
  connection: Connection,
  wallet: WalletContextState,
  tx: Transaction,
): Promise<string> {
  if (!wallet.publicKey) {
    throw new Error('Connect a Solana wallet first.');
  }
  const latest = await connection.getLatestBlockhash('confirmed');
  tx.feePayer = wallet.publicKey;
  tx.recentBlockhash = latest.blockhash;
  const signature = await wallet.sendTransaction(tx, connection, {
    preflightCommitment: 'confirmed',
  });
  await connection.confirmTransaction(
    {
      signature,
      blockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight,
    },
    'confirmed',
  );
  return signature;
}

export function isWsolMint(mint: string): boolean {
  return mint === NATIVE_MINT.toBase58();
}
