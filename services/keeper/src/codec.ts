import { ACCOUNT_CODERS } from '@juice-clone/sdk';
import type { PublicKey } from '@solana/web3.js';
import type {
  DecodedAmmGlobalConfig,
  DecodedBandConfig,
  DecodedBandObs,
  DecodedBandPosition,
  DecodedDcaConfig,
  DecodedDcaPlan,
  DecodedObsEntry,
  DecodedPool,
} from './types.js';

function toBigInt(value: unknown): bigint {
  if (typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'number') {
    return BigInt(Math.trunc(value));
  }
  if (value && typeof (value as { toString: () => string }).toString === 'function') {
    return BigInt((value as { toString: () => string }).toString());
  }
  throw new Error(`Cannot convert value to bigint: ${String(value)}`);
}

function toNum(value: unknown): number {
  if (typeof value === 'number') {
    return value;
  }
  return Number(toBigInt(value));
}

export function decodeAmmGlobalConfig(data: Uint8Array | Buffer): DecodedAmmGlobalConfig {
  const raw = ACCOUNT_CODERS.juiceAmm.decode('GlobalConfig', Buffer.from(data)) as Record<
    string,
    unknown
  >;
  return {
    admin: raw.admin as PublicKey,
    protocolFeeRecipient: raw.protocol_fee_recipient as PublicKey,
    lpFeeBps: toNum(raw.lp_fee_bps),
    protocolFeeBps: toNum(raw.protocol_fee_bps),
    creatorFeeBps: toNum(raw.creator_fee_bps),
  };
}

export function decodePool(data: Uint8Array | Buffer): DecodedPool {
  const raw = ACCOUNT_CODERS.juiceAmm.decode('Pool', Buffer.from(data)) as Record<string, unknown>;
  return {
    index: toNum(raw.index),
    creator: raw.creator as PublicKey,
    baseMint: raw.base_mint as PublicKey,
    quoteMint: raw.quote_mint as PublicKey,
    lpMint: raw.lp_mint as PublicKey,
    poolBaseTokenAccount: raw.pool_base_token_account as PublicKey,
    poolQuoteTokenAccount: raw.pool_quote_token_account as PublicKey,
    baseReserve: toBigInt(raw.base_reserve),
    quoteReserve: toBigInt(raw.quote_reserve),
    lpSupply: toBigInt(raw.lp_supply),
    createdAt: toBigInt(raw.created_at),
  };
}

export function decodeBandConfig(data: Uint8Array | Buffer): DecodedBandConfig {
  const raw = ACCOUNT_CODERS.juiceBand.decode('BandConfig', Buffer.from(data)) as Record<
    string,
    unknown
  >;
  return {
    admin: raw.admin as PublicKey,
    keeper: raw.keeper as PublicKey,
    treasury: raw.treasury as PublicKey,
    paused: Boolean(raw.paused),
    minPositionLamports: toBigInt(raw.min_position_lamports),
    maxPositionLamports: toBigInt(raw.max_position_lamports),
    maxOwnerLamports: toBigInt(raw.max_owner_lamports),
    maxTotalLamports: toBigInt(raw.max_total_lamports),
    totalOpenLamports: toBigInt(raw.total_open_lamports),
    minRealQuote: toBigInt(raw.min_real_quote),
    minGapSecs: toBigInt(raw.min_gap_secs),
    maxLifetimeSecs: toBigInt(raw.max_lifetime_secs),
    feeEntryLamports: toBigInt(raw.fee_entry_lamports),
    feeExitLamports: toBigInt(raw.fee_exit_lamports),
    closeRewardLamports: toBigInt(raw.close_reward_lamports),
    protocolFeeBps: toNum(raw.protocol_fee_bps),
  };
}

export function decodeBandObs(data: Uint8Array | Buffer): DecodedBandObs {
  const raw = ACCOUNT_CODERS.juiceBand.decode('BandObs', Buffer.from(data)) as Record<
    string,
    unknown
  >;
  const rawEntries = (raw.entries as Array<Record<string, unknown>> | undefined) ?? [];
  const entries: DecodedObsEntry[] = rawEntries.map((entry) => ({
    ts: toBigInt(entry.ts),
    baseReserve: toBigInt(entry.base_reserve),
    quoteReserve: toBigInt(entry.quote_reserve),
  }));
  return {
    pool: raw.pool as PublicKey,
    count: toNum(raw.count),
    head: toNum(raw.head),
    entries,
  };
}

export function decodeBandPosition(data: Uint8Array | Buffer): DecodedBandPosition {
  const raw = ACCOUNT_CODERS.juiceBand.decode('Position', Buffer.from(data)) as Record<
    string,
    unknown
  >;
  const rawReentryTimes = (raw.reentry_times as unknown[] | undefined) ?? [];
  return {
    owner: raw.owner as PublicKey,
    pool: raw.pool as PublicKey,
    baseMint: raw.base_mint as PublicKey,
    quoteMint: raw.quote_mint as PublicKey,
    lpMint: raw.lp_mint as PublicKey,
    nonce: toBigInt(raw.nonce),
    status: toNum(raw.status),
    active: Boolean(raw.active),
    depositLamports: toBigInt(raw.deposit_lamports),
    lowerBps: toNum(raw.lower_bps),
    upperBps: toNum(raw.upper_bps),
    hysteresisBps: toNum(raw.hysteresis_bps),
    trailing: Boolean(raw.trailing),
    withdrawBps: toNum(raw.withdraw_bps),
    waitMode: toNum(raw.wait_mode),
    minGapSecs: toBigInt(raw.min_gap_secs),
    maxReentriesPerDay: toNum(raw.max_reentries_per_day),
    maxCostBps: toNum(raw.max_cost_bps),
    centreBase: toBigInt(raw.centre_base),
    centreQuote: toBigInt(raw.centre_quote),
    feeBudget: toBigInt(raw.fee_budget),
    feePaid: toBigInt(raw.fee_paid),
    reentries: toNum(raw.reentries),
    exits: toNum(raw.exits),
    lastActionAt: toBigInt(raw.last_action_at),
    reentryTimes: rawReentryTimes.map(toBigInt),
    createdAt: toBigInt(raw.created_at),
    expiresAt: toBigInt(raw.expires_at),
  };
}

export function decodeDcaConfig(data: Uint8Array | Buffer): DecodedDcaConfig {
  const raw = ACCOUNT_CODERS.juiceDca.decode('DcaConfig', Buffer.from(data)) as Record<
    string,
    unknown
  >;
  return {
    admin: raw.admin as PublicKey,
    keeper: raw.keeper as PublicKey,
    treasury: raw.treasury as PublicKey,
    paused: Boolean(raw.paused),
    minIntervalSecs: toBigInt(raw.min_interval_secs),
    maxDurationSecs: toBigInt(raw.max_duration_secs),
    keeperFeeLamports: toBigInt(raw.keeper_fee_lamports),
    protocolFeeBps: toNum(raw.protocol_fee_bps),
    minFillLamports: toBigInt(raw.min_fill_lamports),
    maxFillLamports: toBigInt(raw.max_fill_lamports),
    maxPlanLamports: toBigInt(raw.max_plan_lamports),
    maxOwnerLamports: toBigInt(raw.max_owner_lamports),
    maxTotalLamports: toBigInt(raw.max_total_lamports),
    totalOpenLamports: toBigInt(raw.total_open_lamports),
  };
}

export function decodeDcaPlan(data: Uint8Array | Buffer): DecodedDcaPlan {
  const raw = ACCOUNT_CODERS.juiceDca.decode('DcaPlan', Buffer.from(data)) as Record<
    string,
    unknown
  >;
  return {
    owner: raw.owner as PublicKey,
    pool: raw.pool as PublicKey,
    baseMint: raw.base_mint as PublicKey,
    quoteMint: raw.quote_mint as PublicKey,
    nonce: toBigInt(raw.nonce),
    side: toNum(raw.side),
    totalIn: toBigInt(raw.total_in),
    spentIn: toBigInt(raw.spent_in),
    receivedOut: toBigInt(raw.received_out),
    notionalLamports: toBigInt(raw.notional_lamports),
    fillsTotal: toNum(raw.fills_total),
    fillsDone: toNum(raw.fills_done),
    intervalSecs: toBigInt(raw.interval_secs),
    startAt: toBigInt(raw.start_at),
    nextFillAt: toBigInt(raw.next_fill_at),
    expiresAt: toBigInt(raw.expires_at),
    maxCostBps: toNum(raw.max_cost_bps),
    limitNum: toBigInt(raw.limit_num),
    limitDen: toBigInt(raw.limit_den),
    keeperFeeBudget: toBigInt(raw.keeper_fee_budget),
    keeperFeePaid: toBigInt(raw.keeper_fee_paid),
    status: toNum(raw.status),
    createdAt: toBigInt(raw.created_at),
    closedAt: toBigInt(raw.closed_at),
  };
}

/**
 * Reads SPL Token account `amount` (u64 LE at byte offset 64..72).
 */
export function decodeSplTokenAmount(data: Uint8Array | Buffer): bigint {
  if (data.length < 72) {
    throw new Error(`Invalid SPL token account buffer length: ${data.length}`);
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getBigUint64(64, true);
}
