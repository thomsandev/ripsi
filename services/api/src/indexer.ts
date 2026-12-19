import { DatabaseSync } from 'node:sqlite';
import { PublicKey } from '@solana/web3.js';
import {
  ACCOUNT_CODERS,
  EVENT_CODERS,
  FOREVER_TIMESTAMP,
  IDLS,
  PROGRAM_IDS,
  deriveDcaPlanPda,
  deriveLpMintPda,
  type TradeDto,
} from '@juice-clone/sdk';
import { getIndexerJson, getIndexerState, setIndexerJson, setIndexerState } from './db.js';
import { StreamEventBus } from './events.js';
import {
  DEFAULT_SOL_USD,
  NATIVE_MINT_STR,
  TIMEFRAME_SECONDS,
  VALID_TIMEFRAMES,
  computePoolPriceAndLiquidity,
  getBandConfig,
  getLockConfig,
  getPoolDto,
  getStatsDto,
  resolveSolUsd,
  shortMint,
} from './queries.js';
import type { RpcClient, RpcConfirmedSignatureInfo, RpcTransactionInfo } from './rpc.js';

type ProgramKey = keyof typeof PROGRAM_IDS;

interface DiscriminatorEntry {
  name: string;
  disc: Uint8Array;
}

function buildAccountDiscriminators(
  idlAccounts: Array<{ name: string; discriminator?: number[] }> | undefined,
): DiscriminatorEntry[] {
  if (!idlAccounts) return [];
  return idlAccounts
    .filter((a) => Array.isArray(a.discriminator) && a.discriminator.length === 8)
    .map((a) => ({
      name: a.name,
      disc: Uint8Array.from(a.discriminator!),
    }));
}

const ACCOUNT_DISCS: Record<ProgramKey, DiscriminatorEntry[]> = {
  juiceAmm: buildAccountDiscriminators(IDLS.juiceAmm.accounts as DiscriminatorEntry[] | undefined),
  juiceLock: buildAccountDiscriminators(IDLS.juiceLock.accounts as DiscriminatorEntry[] | undefined),
  juiceStaking: buildAccountDiscriminators(
    IDLS.juiceStaking.accounts as DiscriminatorEntry[] | undefined,
  ),
  juiceBand: buildAccountDiscriminators(IDLS.juiceBand.accounts as DiscriminatorEntry[] | undefined),
  juiceDca: buildAccountDiscriminators(IDLS.juiceDca.accounts as DiscriminatorEntry[] | undefined),
};

function matchAccountName(programKey: ProgramKey, data: Uint8Array): string | null {
  if (data.length < 8) return null;
  const entries = ACCOUNT_DISCS[programKey];
  for (const entry of entries) {
    let match = true;
    for (let i = 0; i < 8; i++) {
      if (data[i] !== entry.disc[i]) {
        match = false;
        break;
      }
    }
    if (match) return entry.name;
  }
  return null;
}

function toBigIntStr(v: unknown, fallback = '0'): string {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return Math.trunc(v).toString();
  if (typeof v === 'string') return v;
  if (typeof (v as { toString?: () => string }).toString === 'function') {
    return (v as { toString: () => string }).toString();
  }
  return fallback;
}

function toSafeInt(v: unknown, fallback = 0): number {
  const str = toBigIntStr(v, String(fallback));
  try {
    const b = BigInt(str);
    if (b >= BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
    if (b <= BigInt(Number.MIN_SAFE_INTEGER)) return Number.MIN_SAFE_INTEGER;
    return Number(b);
  } catch {
    return fallback;
  }
}

function toUnlockTimestamp(v: unknown, tier: number): number | null {
  if (tier === 5) return null;
  const str = toBigIntStr(v, '0');
  try {
    const b = BigInt(str);
    if (b >= FOREVER_TIMESTAMP || b >= 9_000_000_000_000_000n) {
      return null;
    }
    return Number(b);
  } catch {
    return null;
  }
}

function toPubkeyStr(v: unknown): string {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (v instanceof PublicKey) return v.toBase58();
  if (typeof (v as { toBase58?: () => string }).toBase58 === 'function') {
    return (v as { toBase58: () => string }).toBase58();
  }
  return String(v);
}

export interface IndexerOptions {
  db: DatabaseSync;
  rpcClient: RpcClient;
  eventBus: StreamEventBus;
  pollIntervalMs?: number;
  solUsd?: number;
  onError?: (err: unknown, context: string) => void;
}

export class Indexer {
  private readonly db: DatabaseSync;
  private readonly rpc: RpcClient;
  private readonly bus: StreamEventBus;
  private readonly pollIntervalMs: number;
  private readonly solUsd: number;
  private readonly onError: (err: unknown, context: string) => void;
  private readonly mintDecimalsCache = new Map<string, number>([[NATIVE_MINT_STR, 9]]);
  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;
  private stopped = false;

  constructor(options: IndexerOptions) {
    this.db = options.db;
    this.rpc = options.rpcClient;
    this.bus = options.eventBus;
    this.pollIntervalMs = options.pollIntervalMs ?? 4_000;
    this.solUsd = options.solUsd ?? DEFAULT_SOL_USD;
    this.onError =
      options.onError ??
      ((err, ctx) => {
        if (process.env.NODE_ENV !== 'test') {
          console.warn(`[indexer] ${ctx}:`, err instanceof Error ? err.message : err);
        }
      });

    if (options.solUsd !== undefined && Number.isFinite(options.solUsd) && options.solUsd > 0) {
      setIndexerState(this.db, 'sol_usd', String(options.solUsd));
    }
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    void this.pollOnce();
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async pollOnce(): Promise<void> {
    if (this.inFlight || this.stopped) return;
    this.inFlight = true;
    try {
      let currentSlot = Number(getIndexerState(this.db, 'last_indexed_slot') ?? '0') || 0;
      try {
        currentSlot = await this.rpc.getSlot('confirmed');
      } catch (err) {
        this.onError(err, 'getSlot');
      }

      await this.pollAllProgramAccounts(currentSlot);
      await this.pollAllProgramSignatures();

      const nowIso = new Date().toISOString();
      setIndexerState(this.db, 'last_indexed_slot', String(currentSlot));
      setIndexerState(this.db, 'last_indexed_at', nowIso);

      this.bus.emit('stats', getStatsDto(this.db, resolveSolUsd(this.db, this.solUsd)));
    } finally {
      this.inFlight = false;
    }
  }

  private async resolveMintDecimals(mint: string): Promise<number> {
    const cached = this.mintDecimalsCache.get(mint);
    if (cached !== undefined) return cached;

    if (this.rpc.getAccountInfo) {
      try {
        const info = await this.rpc.getAccountInfo(new PublicKey(mint), 'confirmed');
        if (info && info.data.length >= 45) {
          const dec = info.data[44]!;
          if (dec <= 18) {
            this.mintDecimalsCache.set(mint, dec);
            return dec;
          }
        }
      } catch {
        // fallback to 9
      }
    }
    this.mintDecimalsCache.set(mint, 9);
    return 9;
  }

  private async pollAllProgramAccounts(slot: number): Promise<void> {
    const programs: ProgramKey[] = [
      'juiceAmm',
      'juiceLock',
      'juiceStaking',
      'juiceBand',
      'juiceDca',
    ];

    for (const key of programs) {
      if (this.stopped) return;
      try {
        const accounts = await this.rpc.getProgramAccounts(PROGRAM_IDS[key], {
          commitment: 'confirmed',
        });
        for (const item of accounts) {
          const data = Buffer.isBuffer(item.account.data)
            ? item.account.data
            : Buffer.from(item.account.data);
          const accountName = matchAccountName(key, data);
          if (!accountName) continue;

          try {
            const decoded = ACCOUNT_CODERS[key].decode(accountName, data) as Record<
              string,
              unknown
            >;
            await this.handleDecodedAccount(key, accountName, item.pubkey.toBase58(), decoded, slot);
          } catch (decodeErr) {
            this.onError(decodeErr, `decode ${key}.${accountName} ${item.pubkey.toBase58()}`);
          }
        }
      } catch (err) {
        this.onError(err, `getProgramAccounts(${key})`);
      }
    }
  }

  private async handleDecodedAccount(
    programKey: ProgramKey,
    accountName: string,
    address: string,
    decoded: Record<string, unknown>,
    slot: number,
  ): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    const solUsd = resolveSolUsd(this.db, this.solUsd);

    if (programKey === 'juiceAmm') {
      if (accountName === 'GlobalConfig') {
        setIndexerJson(this.db, 'amm_config', {
          admin: toPubkeyStr(decoded.admin),
          protocolFeeRecipient: toPubkeyStr(decoded.protocol_fee_recipient),
          lpFeeBps: toSafeInt(decoded.lp_fee_bps, 20),
          protocolFeeBps: toSafeInt(decoded.protocol_fee_bps, 5),
          creatorFeeBps: toSafeInt(decoded.creator_fee_bps, 5),
        });
        return;
      }

      if (accountName === 'Pool') {
        const baseMint = toPubkeyStr(decoded.base_mint);
        const quoteMint = toPubkeyStr(decoded.quote_mint);
        const lpMint = toPubkeyStr(decoded.lp_mint);
        const baseReserve = toBigIntStr(decoded.base_reserve);
        const quoteReserve = toBigIntStr(decoded.quote_reserve);
        const lpSupply = toBigIntStr(decoded.lp_supply);
        const baseDecimals = await this.resolveMintDecimals(baseMint);
        const quoteDecimals = await this.resolveMintDecimals(quoteMint);

        const ammCfg = getIndexerJson<{
          lpFeeBps?: number;
          protocolFeeBps?: number;
          creatorFeeBps?: number;
        }>(this.db, 'amm_config');

        const lpFeeBps = ammCfg?.lpFeeBps ?? 20;
        const protocolFeeBps = ammCfg?.protocolFeeBps ?? 5;
        const creatorFeeBps = ammCfg?.creatorFeeBps ?? 5;

        const { priceSol, liquidityUsd } = computePoolPriceAndLiquidity(
          baseReserve,
          quoteReserve,
          baseDecimals,
          quoteDecimals,
          quoteMint,
          solUsd,
        );

        const existing = this.db
          .prepare('SELECT address, base_reserve, quote_reserve, lp_supply FROM pools WHERE address = ?')
          .get(address) as
          | { address: string; base_reserve: string; quote_reserve: string; lp_supply: string }
          | undefined;

        const createdAt = toSafeInt(decoded.created_at, nowSec) || nowSec;
        this.db
          .prepare(
            `INSERT INTO pools (
               address, index_num, creator, base_mint, quote_mint, lp_mint,
               base_reserve, quote_reserve, lp_supply,
               lp_fee_bps, protocol_fee_bps, creator_fee_bps,
               price_sol, liquidity_usd, created_at, updated_at, slot,
               symbol, name, decimals, quote_symbol, quote_decimals
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(address) DO UPDATE SET
               index_num = excluded.index_num,
               creator = COALESCE(NULLIF(excluded.creator, ''), pools.creator),
               base_mint = COALESCE(NULLIF(excluded.base_mint, ''), pools.base_mint),
               quote_mint = COALESCE(NULLIF(excluded.quote_mint, ''), pools.quote_mint),
               lp_mint = COALESCE(NULLIF(excluded.lp_mint, ''), pools.lp_mint),
               base_reserve = excluded.base_reserve,
               quote_reserve = excluded.quote_reserve,
               lp_supply = excluded.lp_supply,
               lp_fee_bps = excluded.lp_fee_bps,
               protocol_fee_bps = excluded.protocol_fee_bps,
               creator_fee_bps = excluded.creator_fee_bps,
               price_sol = excluded.price_sol,
               liquidity_usd = excluded.liquidity_usd,
               updated_at = excluded.updated_at,
               slot = MAX(pools.slot, excluded.slot),
               decimals = excluded.decimals,
               quote_decimals = excluded.quote_decimals`,
          )
          .run(
            address,
            toSafeInt(decoded.index, 0),
            toPubkeyStr(decoded.creator),
            baseMint,
            quoteMint,
            lpMint,
            baseReserve,
            quoteReserve,
            lpSupply,
            lpFeeBps,
            protocolFeeBps,
            creatorFeeBps,
            priceSol,
            liquidityUsd,
            createdAt,
            nowSec,
            slot,
            shortMint(baseMint),
            `Juice ${shortMint(baseMint)}`,
            baseDecimals,
            quoteMint === NATIVE_MINT_STR ? 'SOL' : shortMint(quoteMint),
            quoteDecimals,
          );

        const dto = getPoolDto(this.db, address, solUsd);
        if (dto) {
          if (!existing) {
            this.bus.emit('pool.new', dto);
          } else if (
            existing.base_reserve !== baseReserve ||
            existing.quote_reserve !== quoteReserve ||
            existing.lp_supply !== lpSupply
          ) {
            this.bus.emit('metrics', dto);
          }
        }
      }
      return;
    }

    if (programKey === 'juiceLock') {
      if (accountName === 'LockConfig') {
        setIndexerJson(this.db, 'lock_config', {
          admin: toPubkeyStr(decoded.admin),
          treasury: toPubkeyStr(decoded.treasury),
          feeLamports: toBigIntStr(decoded.fee_lamports, '10000000'),
          pausedNew: false,
        });
        return;
      }

      if (accountName === 'LockRecord') {
        const tier = toSafeInt(decoded.tier, 0);
        const unlockAt = toUnlockTimestamp(decoded.unlock_at, tier);
        const unlocked = decoded.unlocked ? 1 : 0;
        const lockCfg = getLockConfig(this.db);

        this.db
          .prepare(
            `INSERT INTO locks (
               address, owner, pool, lp_mint, vault, amount, nonce, tier,
               locked_at, unlock_at, unlocked, unlocked_at, fee_paid
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(address) DO UPDATE SET
               owner = COALESCE(NULLIF(excluded.owner, ''), locks.owner),
               pool = COALESCE(NULLIF(excluded.pool, ''), locks.pool),
               lp_mint = COALESCE(NULLIF(excluded.lp_mint, ''), locks.lp_mint),
               vault = COALESCE(NULLIF(excluded.vault, ''), locks.vault),
               amount = excluded.amount,
               nonce = excluded.nonce,
               tier = excluded.tier,
               locked_at = excluded.locked_at,
               unlock_at = excluded.unlock_at,
               unlocked = excluded.unlocked,
               unlocked_at = COALESCE(locks.unlocked_at, excluded.unlocked_at),
               fee_paid = COALESCE(NULLIF(excluded.fee_paid, '0'), locks.fee_paid)`,
          )
          .run(
            address,
            toPubkeyStr(decoded.owner),
            toPubkeyStr(decoded.pool),
            toPubkeyStr(decoded.lp_mint),
            toPubkeyStr(decoded.vault),
            toBigIntStr(decoded.amount),
            toBigIntStr(decoded.nonce),
            tier,
            toSafeInt(decoded.locked_at, nowSec),
            unlockAt,
            unlocked,
            unlocked ? nowSec : null,
            lockCfg.feeLamports,
          );
      }
      return;
    }

    if (programKey === 'juiceStaking') {
      if (accountName === 'StakePool') {
        this.db
          .prepare(
            `INSERT INTO stake_pools (
               address, stake_mint, reward_mint, total_staked, reward_rate_scaled,
               last_update_ts, period_finish_ts, reward_per_token_stored,
               staker_count, paused, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(address) DO UPDATE SET
               total_staked = excluded.total_staked,
               reward_rate_scaled = excluded.reward_rate_scaled,
               last_update_ts = excluded.last_update_ts,
               period_finish_ts = excluded.period_finish_ts,
               reward_per_token_stored = excluded.reward_per_token_stored,
               staker_count = excluded.staker_count,
               paused = excluded.paused,
               updated_at = excluded.updated_at`,
          )
          .run(
            address,
            toPubkeyStr(decoded.stake_mint),
            toPubkeyStr(decoded.reward_mint),
            toBigIntStr(decoded.total_staked),
            toBigIntStr(decoded.reward_rate_scaled),
            toSafeInt(decoded.last_update_ts, nowSec),
            toSafeInt(decoded.period_finish_ts, 0),
            toBigIntStr(decoded.reward_per_token_stored),
            toSafeInt(decoded.staker_count, 0),
            decoded.paused ? 1 : 0,
            nowSec,
          );
        return;
      }

      if (accountName === 'UserStake') {
        this.db
          .prepare(
            `INSERT INTO stake_positions (
               address, pool, owner, amount, reward_per_token_paid, rewards_owed, staked_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(address) DO UPDATE SET
               amount = excluded.amount,
               reward_per_token_paid = excluded.reward_per_token_paid,
               rewards_owed = excluded.rewards_owed,
               staked_at = excluded.staked_at`,
          )
          .run(
            address,
            toPubkeyStr(decoded.pool),
            toPubkeyStr(decoded.owner),
            toBigIntStr(decoded.amount),
            toBigIntStr(decoded.reward_per_token_paid),
            toBigIntStr(decoded.rewards_owed),
            toSafeInt(decoded.staked_at, nowSec),
          );
      }
      return;
    }

    if (programKey === 'juiceBand') {
      if (accountName === 'BandConfig') {
        setIndexerJson(this.db, 'band_config', {
          paused: Boolean(decoded.paused),
          minPositionLamports: toBigIntStr(decoded.min_position_lamports),
          maxPositionLamports: toBigIntStr(decoded.max_position_lamports),
          maxOwnerLamports: toBigIntStr(decoded.max_owner_lamports),
          maxTotalLamports: toBigIntStr(decoded.max_total_lamports),
          totalOpenLamports: toBigIntStr(decoded.total_open_lamports),
          minRealQuote: toBigIntStr(decoded.min_real_quote),
          minGapSecs: toBigIntStr(decoded.min_gap_secs),
          maxLifetimeSecs: toBigIntStr(decoded.max_lifetime_secs),
          feeEntryLamports: toBigIntStr(decoded.fee_entry_lamports),
          feeExitLamports: toBigIntStr(decoded.fee_exit_lamports),
          closeRewardLamports: toBigIntStr(decoded.close_reward_lamports),
          protocolFeeBps: toSafeInt(decoded.protocol_fee_bps, 10),
        });
        return;
      }

      if (accountName === 'BandObs') {
        const pool = toPubkeyStr(decoded.pool);
        const entries = Array.isArray(decoded.entries)
          ? (decoded.entries as Array<Record<string, unknown>>)
          : [];
        const stmt = this.db.prepare(
          `INSERT INTO band_observations (pool, ts, base_reserve, quote_reserve)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(pool, ts) DO UPDATE SET
             base_reserve = excluded.base_reserve,
             quote_reserve = excluded.quote_reserve`,
        );
        for (const e of entries) {
          const ts = toSafeInt(e.ts, 0);
          if (ts > 0) {
            stmt.run(pool, ts, toBigIntStr(e.base_reserve), toBigIntStr(e.quote_reserve));
          }
        }
        return;
      }

      if (accountName === 'Position') {
        const existing = this.db
          .prepare('SELECT status FROM band_positions WHERE address = ?')
          .get(address) as { status: number } | undefined;
        if (existing?.status === 3) return;

        this.db
          .prepare(
            `INSERT INTO band_positions (
               address, owner, pool, base_mint, quote_mint, lp_mint, nonce,
               status, active, deposit_lamports, lower_bps, upper_bps, hysteresis_bps,
               trailing, withdraw_bps, wait_mode, min_gap_secs, max_reentries_per_day,
               max_cost_bps, centre_base, centre_quote, fee_budget, fee_paid,
               reentries, exits, last_action_at, created_at, expires_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(address) DO UPDATE SET
               owner = COALESCE(NULLIF(excluded.owner, ''), band_positions.owner),
               pool = COALESCE(NULLIF(excluded.pool, ''), band_positions.pool),
               base_mint = COALESCE(NULLIF(excluded.base_mint, ''), band_positions.base_mint),
               quote_mint = COALESCE(NULLIF(excluded.quote_mint, ''), band_positions.quote_mint),
               lp_mint = COALESCE(NULLIF(excluded.lp_mint, ''), band_positions.lp_mint),
               nonce = excluded.nonce,
               status = excluded.status,
               active = excluded.active,
               deposit_lamports = excluded.deposit_lamports,
               lower_bps = excluded.lower_bps,
               upper_bps = excluded.upper_bps,
               hysteresis_bps = excluded.hysteresis_bps,
               trailing = excluded.trailing,
               withdraw_bps = excluded.withdraw_bps,
               wait_mode = excluded.wait_mode,
               min_gap_secs = excluded.min_gap_secs,
               max_reentries_per_day = excluded.max_reentries_per_day,
               max_cost_bps = excluded.max_cost_bps,
               centre_base = excluded.centre_base,
               centre_quote = excluded.centre_quote,
               fee_budget = excluded.fee_budget,
               fee_paid = excluded.fee_paid,
               reentries = excluded.reentries,
               exits = excluded.exits,
               last_action_at = excluded.last_action_at,
               created_at = excluded.created_at,
               expires_at = excluded.expires_at`,
          )
          .run(
            address,
            toPubkeyStr(decoded.owner),
            toPubkeyStr(decoded.pool),
            toPubkeyStr(decoded.base_mint),
            toPubkeyStr(decoded.quote_mint),
            toPubkeyStr(decoded.lp_mint),
            toBigIntStr(decoded.nonce),
            toSafeInt(decoded.status, 0),
            decoded.active ? 1 : 0,
            toBigIntStr(decoded.deposit_lamports),
            toSafeInt(decoded.lower_bps, 2000),
            toSafeInt(decoded.upper_bps, 2000),
            toSafeInt(decoded.hysteresis_bps, 300),
            decoded.trailing ? 1 : 0,
            toSafeInt(decoded.withdraw_bps, 10000),
            toSafeInt(decoded.wait_mode, 0),
            toSafeInt(decoded.min_gap_secs, 1800),
            toSafeInt(decoded.max_reentries_per_day, 3),
            toSafeInt(decoded.max_cost_bps, 150),
            toBigIntStr(decoded.centre_base),
            toBigIntStr(decoded.centre_quote),
            toBigIntStr(decoded.fee_budget),
            toBigIntStr(decoded.fee_paid),
            toSafeInt(decoded.reentries, 0),
            toSafeInt(decoded.exits, 0),
            toSafeInt(decoded.last_action_at, 0),
            toSafeInt(decoded.created_at, nowSec),
            toSafeInt(decoded.expires_at, nowSec + 86_400),
          );
      }
      return;
    }

    if (programKey === 'juiceDca') {
      if (accountName === 'DcaConfig') {
        setIndexerJson(this.db, 'dca_config', {
          admin: toPubkeyStr(decoded.admin),
          keeper: toPubkeyStr(decoded.keeper),
          treasury: toPubkeyStr(decoded.treasury),
          paused: Boolean(decoded.paused),
          minIntervalSecs: toSafeInt(decoded.min_interval_secs, 60),
          maxDurationSecs: toSafeInt(decoded.max_duration_secs, 30 * 86_400),
          keeperFeeLamports: toBigIntStr(decoded.keeper_fee_lamports, '0'),
          protocolFeeBps: toSafeInt(decoded.protocol_fee_bps, 0),
          minFillLamports: toBigIntStr(decoded.min_fill_lamports, '0'),
          maxFillLamports: toBigIntStr(decoded.max_fill_lamports, '0'),
          maxPlanLamports: toBigIntStr(decoded.max_plan_lamports, '0'),
          maxOwnerLamports: toBigIntStr(decoded.max_owner_lamports, '0'),
          maxTotalLamports: toBigIntStr(decoded.max_total_lamports, '0'),
          totalOpenLamports: toBigIntStr(decoded.total_open_lamports, '0'),
        });
        return;
      }

      if (accountName === 'DcaPlan') {
        const existing = this.db
          .prepare('SELECT status FROM dca_plans WHERE address = ?')
          .get(address) as { status: number } | undefined;
        if (existing?.status === 3) return;

        const closedAtRaw = toSafeInt(decoded.closed_at, 0);
        this.db
          .prepare(
            `INSERT INTO dca_plans (
               address, owner, pool, base_mint, quote_mint, nonce, side,
               total_in, spent_in, received_out, fills_total, fills_done,
               interval_secs, next_fill_at, expires_at, max_cost_bps,
               limit_num, limit_den, status, created_at, closed_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(address) DO UPDATE SET
               owner = COALESCE(NULLIF(excluded.owner, ''), dca_plans.owner),
               pool = COALESCE(NULLIF(excluded.pool, ''), dca_plans.pool),
               base_mint = COALESCE(NULLIF(excluded.base_mint, ''), dca_plans.base_mint),
               quote_mint = COALESCE(NULLIF(excluded.quote_mint, ''), dca_plans.quote_mint),
               nonce = excluded.nonce,
               side = excluded.side,
               total_in = excluded.total_in,
               spent_in = excluded.spent_in,
               received_out = excluded.received_out,
               fills_total = excluded.fills_total,
               fills_done = excluded.fills_done,
               interval_secs = excluded.interval_secs,
               next_fill_at = excluded.next_fill_at,
               expires_at = excluded.expires_at,
               max_cost_bps = excluded.max_cost_bps,
               limit_num = excluded.limit_num,
               limit_den = excluded.limit_den,
               status = excluded.status,
               created_at = excluded.created_at,
               closed_at = excluded.closed_at`,
          )
          .run(
            address,
            toPubkeyStr(decoded.owner),
            toPubkeyStr(decoded.pool),
            toPubkeyStr(decoded.base_mint),
            toPubkeyStr(decoded.quote_mint),
            toBigIntStr(decoded.nonce),
            toSafeInt(decoded.side, 0),
            toBigIntStr(decoded.total_in),
            toBigIntStr(decoded.spent_in),
            toBigIntStr(decoded.received_out),
            toSafeInt(decoded.fills_total, 2),
            toSafeInt(decoded.fills_done, 0),
            toSafeInt(decoded.interval_secs, 60),
            toSafeInt(decoded.next_fill_at, nowSec),
            toSafeInt(decoded.expires_at, nowSec + 3600),
            toSafeInt(decoded.max_cost_bps, 150),
            toBigIntStr(decoded.limit_num),
            toBigIntStr(decoded.limit_den),
            toSafeInt(decoded.status, 0),
            toSafeInt(decoded.created_at, nowSec),
            closedAtRaw > 0 ? closedAtRaw : null,
          );
      }
    }
  }

  private async pollAllProgramSignatures(): Promise<void> {
    const programs: ProgramKey[] = [
      'juiceAmm',
      'juiceLock',
      'juiceStaking',
      'juiceBand',
      'juiceDca',
    ];
    const limit = 50;

    for (const key of programs) {
      if (this.stopped) return;
      const stateKey = `last_sig:${key}`;
      const until = getIndexerState(this.db, stateKey) ?? undefined;
      try {
        const allSigs: RpcConfirmedSignatureInfo[] = [];
        const seenInPoll = new Set<string>();
        let before: string | undefined;

        while (!this.stopped) {
          const opts: { limit: number; until?: string; before?: string } = { limit };
          if (until) opts.until = until;
          if (before) opts.before = before;

          const page = await this.rpc.getSignaturesForAddress(
            PROGRAM_IDS[key],
            opts,
            'confirmed',
          );
          if (page.length === 0) break;

          let added = 0;
          for (const s of page) {
            if (!seenInPoll.has(s.signature)) {
              seenInPoll.add(s.signature);
              allSigs.push(s);
              added += 1;
            }
          }

          if (page.length < limit || added === 0) break;
          before = page[page.length - 1]!.signature;
        }

        if (allSigs.length === 0) continue;

        // Process oldest -> newest; advance cursor only up to the newest signature
        // with no older failed tx fetches in this batch.
        const ordered = [...allSigs].reverse();
        let safeCursor: string | null = null;
        let hasFailure = false;

        for (const sigInfo of ordered) {
          if (this.stopped) {
            if (safeCursor) {
              setIndexerState(this.db, stateKey, safeCursor);
            }
            return;
          }
          if (sigInfo.err !== null && sigInfo.err !== undefined) {
            if (!hasFailure) safeCursor = sigInfo.signature;
            continue;
          }

          const seen = this.db
            .prepare('SELECT 1 FROM processed_sigs WHERE sig = ?')
            .get(sigInfo.signature);
          if (seen) {
            if (!hasFailure) safeCursor = sigInfo.signature;
            continue;
          }

          let tx: RpcTransactionInfo | null = null;
          try {
            if (this.rpc.getParsedTransaction) {
              tx = await this.rpc.getParsedTransaction(sigInfo.signature, {
                commitment: 'confirmed',
                maxSupportedTransactionVersion: 0,
              });
            } else if (this.rpc.getTransaction) {
              tx = await this.rpc.getTransaction(sigInfo.signature, {
                commitment: 'confirmed',
                maxSupportedTransactionVersion: 0,
              });
            }
          } catch (txErr) {
            this.onError(txErr, `getTransaction(${sigInfo.signature})`);
            hasFailure = true;
            continue;
          }

          if (!tx || tx.meta?.err) {
            if (!hasFailure) safeCursor = sigInfo.signature;
            continue;
          }

          await this.processTransactionLogs(
            sigInfo.signature,
            tx.slot || sigInfo.slot,
            tx.blockTime ?? sigInfo.blockTime ?? Math.floor(Date.now() / 1000),
            tx.meta?.logMessages ?? [],
          );

          this.db
            .prepare(
              'INSERT OR IGNORE INTO processed_sigs (sig, slot, block_time) VALUES (?, ?, ?)',
            )
            .run(
              sigInfo.signature,
              tx.slot || sigInfo.slot,
              tx.blockTime ?? sigInfo.blockTime ?? null,
            );

          if (!hasFailure) {
            safeCursor = sigInfo.signature;
          }
        }

        if (safeCursor) {
          setIndexerState(this.db, stateKey, safeCursor);
        }
      } catch (err) {
        this.onError(err, `getSignaturesForAddress(${key})`);
      }
    }
  }

  private async processTransactionLogs(
    signature: string,
    slot: number,
    blockTime: number,
    logMessages: readonly string[],
  ): Promise<void> {
    const coderOrder: ProgramKey[] = [
      'juiceAmm',
      'juiceLock',
      'juiceStaking',
      'juiceBand',
      'juiceDca',
    ];

    let eventIdx = 0;
    for (const line of logMessages) {
      let base64Payload: string | null = null;
      if (line.startsWith('Program data: ')) {
        base64Payload = line.slice('Program data: '.length).trim();
      } else if (line.startsWith('Program log: ')) {
        base64Payload = line.slice('Program log: '.length).trim();
      }
      if (!base64Payload) continue;

      for (const prog of coderOrder) {
        let decoded: { name: string; data: unknown } | null = null;
        try {
          decoded = EVENT_CODERS[prog].decode(base64Payload);
        } catch {
          decoded = null;
        }
        if (decoded) {
          await this.handleDecodedEvent(
            prog,
            decoded.name,
            decoded.data as Record<string, unknown>,
            signature,
            eventIdx,
            slot,
            blockTime,
          );
          eventIdx += 1;
          break;
        }
      }
    }
  }

  private async handleDecodedEvent(
    programKey: ProgramKey,
    eventName: string,
    data: Record<string, unknown>,
    signature: string,
    ix: number,
    slot: number,
    blockTime: number,
  ): Promise<void> {
    const solUsd = resolveSolUsd(this.db, this.solUsd);

    if (programKey === 'juiceAmm') {
      if (eventName === 'CreatePoolEvent') {
        const poolAddr = toPubkeyStr(data.pool);
        const baseMint = toPubkeyStr(data.base_mint);
        const quoteMint = toPubkeyStr(data.quote_mint);
        const lpMint = toPubkeyStr(data.lp_mint);
        const baseReserve = toBigIntStr(data.base_amount);
        const quoteReserve = toBigIntStr(data.quote_amount);
        const lpSupply = toBigIntStr(data.lp_supply);
        const ts = toSafeInt(data.timestamp, blockTime) || blockTime;
        const baseDecimals = await this.resolveMintDecimals(baseMint);
        const quoteDecimals = await this.resolveMintDecimals(quoteMint);
        const { priceSol, liquidityUsd } = computePoolPriceAndLiquidity(
          baseReserve,
          quoteReserve,
          baseDecimals,
          quoteDecimals,
          quoteMint,
          solUsd,
        );

        const existing = this.db
          .prepare('SELECT 1 FROM pools WHERE address = ?')
          .get(poolAddr);

        const res = this.db
          .prepare(
            `INSERT OR IGNORE INTO pools (
               address, index_num, creator, base_mint, quote_mint, lp_mint,
               base_reserve, quote_reserve, lp_supply,
               lp_fee_bps, protocol_fee_bps, creator_fee_bps,
               price_sol, liquidity_usd, created_at, updated_at, slot,
               symbol, name, decimals, quote_symbol, quote_decimals
             ) VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, 20, 5, 5, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            poolAddr,
            toPubkeyStr(data.creator),
            baseMint,
            quoteMint,
            lpMint,
            baseReserve,
            quoteReserve,
            lpSupply,
            priceSol,
            liquidityUsd,
            ts,
            ts,
            slot,
            shortMint(baseMint),
            `Juice ${shortMint(baseMint)}`,
            baseDecimals,
            quoteMint === NATIVE_MINT_STR ? 'SOL' : shortMint(quoteMint),
            quoteDecimals,
          );

        if (!existing && res.changes > 0) {
          const dto = getPoolDto(this.db, poolAddr, solUsd);
          if (dto) this.bus.emit('pool.new', dto);
        }
        return;
      }

      if (eventName === 'TradeEvent') {
        const poolAddr = toPubkeyStr(data.pool);
        const trader = toPubkeyStr(data.trader);
        const side: 'buy' | 'sell' = data.is_buy ? 'buy' : 'sell';
        const baseAmount = toBigIntStr(data.base_amount);
        const quoteAmount = toBigIntStr(data.quote_amount);
        const lpFee = toBigIntStr(data.lp_fee);
        const protocolFee = toBigIntStr(data.protocol_fee);
        const creatorFee = toBigIntStr(data.creator_fee);
        const baseReserve = toBigIntStr(data.base_reserve);
        const quoteReserve = toBigIntStr(data.quote_reserve);
        const ts = toSafeInt(data.timestamp, blockTime) || blockTime;

        const poolRow = this.db
          .prepare('SELECT decimals, quote_decimals, quote_mint, updated_at FROM pools WHERE address = ?')
          .get(poolAddr) as
          | { decimals: number; quote_decimals: number; quote_mint: string; updated_at: number }
          | undefined;

        const baseDecimals = poolRow?.decimals ?? 9;
        const quoteDecimals = poolRow?.quote_decimals ?? 9;
        const quoteMint = poolRow?.quote_mint ?? NATIVE_MINT_STR;

        const baseUi = Number(baseAmount) / 10 ** baseDecimals;
        const quoteUi = Number(quoteAmount) / 10 ** quoteDecimals;
        const priceQuote = baseUi > 0 && Number.isFinite(quoteUi / baseUi) ? quoteUi / baseUi : 0;
        const priceSol = quoteMint === NATIVE_MINT_STR ? priceQuote : 0;

        const inserted = this.db
          .prepare(
            `INSERT OR IGNORE INTO trades (
               sig, ix, pool, trader, side, base_amount, quote_amount,
               price_sol, price_quote, lp_fee, protocol_fee, creator_fee, ts
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            signature,
            ix,
            poolAddr,
            trader,
            side,
            baseAmount,
            quoteAmount,
            priceSol,
            priceQuote,
            lpFee,
            protocolFee,
            creatorFee,
            ts,
          );

        if (inserted.changes > 0) {
          this.aggregateTradeIntoCandles(poolAddr, ts, priceSol, quoteUi);

          if (poolRow && ts >= poolRow.updated_at) {
            const { priceSol: spotSol, liquidityUsd } = computePoolPriceAndLiquidity(
              baseReserve,
              quoteReserve,
              baseDecimals,
              quoteDecimals,
              quoteMint,
              solUsd,
            );
            this.db
              .prepare(
                `UPDATE pools
                 SET base_reserve = ?, quote_reserve = ?, price_sol = ?, liquidity_usd = ?, updated_at = ?, slot = MAX(slot, ?)
                 WHERE address = ?`,
              )
              .run(baseReserve, quoteReserve, spotSol, liquidityUsd, ts, slot, poolAddr);
          }

          const tradeDto: TradeDto = {
            sig: signature,
            ix,
            t: ts,
            side,
            base: baseAmount,
            quote: quoteAmount,
            priceQuote,
            priceSol,
            wallet: trader,
          };
          this.bus.emit('trade', { pool: poolAddr, ...tradeDto });
        }
        return;
      }

      if (eventName === 'DepositEvent' || eventName === 'WithdrawEvent') {
        const poolAddr = toPubkeyStr(data.pool);
        const ts = toSafeInt(data.timestamp, blockTime) || blockTime;
        const baseReserve = toBigIntStr(data.base_reserve);
        const quoteReserve = toBigIntStr(data.quote_reserve);
        const poolRow = this.db
          .prepare('SELECT decimals, quote_decimals, quote_mint, updated_at FROM pools WHERE address = ?')
          .get(poolAddr) as
          | { decimals: number; quote_decimals: number; quote_mint: string; updated_at: number }
          | undefined;
        if (poolRow && ts >= poolRow.updated_at) {
          const { priceSol, liquidityUsd } = computePoolPriceAndLiquidity(
            baseReserve,
            quoteReserve,
            poolRow.decimals,
            poolRow.quote_decimals,
            poolRow.quote_mint,
            solUsd,
          );
          this.db
            .prepare(
              'UPDATE pools SET base_reserve = ?, quote_reserve = ?, price_sol = ?, liquidity_usd = ?, updated_at = ? WHERE address = ?',
            )
            .run(baseReserve, quoteReserve, priceSol, liquidityUsd, ts, poolAddr);
        }
      }
      return;
    }

    if (programKey === 'juiceLock') {
      if (eventName === 'LockedEvent') {
        const record = toPubkeyStr(data.record);
        const tier = toSafeInt(data.tier, 0);
        const unlockAt = toUnlockTimestamp(data.unlock_at, tier);
        const lockCfg = getLockConfig(this.db);
        this.db
          .prepare(
            `INSERT INTO locks (
               address, owner, pool, lp_mint, vault, amount, nonce, tier,
               locked_at, unlock_at, unlocked, unlocked_at, fee_paid
             ) VALUES (?, ?, ?, ?, '', ?, '0', ?, ?, ?, 0, NULL, ?)
             ON CONFLICT(address) DO UPDATE SET
               amount = excluded.amount,
               tier = excluded.tier,
               unlock_at = excluded.unlock_at`,
          )
          .run(
            record,
            toPubkeyStr(data.owner),
            toPubkeyStr(data.pool),
            toPubkeyStr(data.lp_mint),
            toBigIntStr(data.amount),
            tier,
            blockTime,
            unlockAt,
            lockCfg.feeLamports,
          );
      } else if (eventName === 'ExtendedEvent') {
        const record = toPubkeyStr(data.record);
        const newTier = toSafeInt(data.new_tier, 0);
        const unlockAt = toUnlockTimestamp(data.new_unlock_at, newTier);
        this.db
          .prepare('UPDATE locks SET tier = ?, unlock_at = ? WHERE address = ?')
          .run(newTier, unlockAt, record);
      } else if (eventName === 'UnlockedEvent') {
        const record = toPubkeyStr(data.record);
        const ts = toSafeInt(data.timestamp, blockTime) || blockTime;
        this.db
          .prepare('UPDATE locks SET unlocked = 1, unlocked_at = ? WHERE address = ?')
          .run(ts, record);
      }
      return;
    }

    if (programKey === 'juiceStaking') {
      if (eventName === 'StakePoolCreatedEvent') {
        const ts = toSafeInt(data.timestamp, blockTime) || blockTime;
        this.db
          .prepare(
            `INSERT OR IGNORE INTO stake_pools (
               address, stake_mint, reward_mint, total_staked, reward_rate_scaled,
               last_update_ts, period_finish_ts, reward_per_token_stored,
               staker_count, paused, updated_at
             ) VALUES (?, ?, ?, '0', '0', ?, 0, '0', 0, 0, ?)`,
          )
          .run(
            toPubkeyStr(data.pool),
            toPubkeyStr(data.stake_mint),
            toPubkeyStr(data.reward_mint),
            ts,
            ts,
          );
      } else if (eventName === 'RewardsFundedEvent') {
        this.db
          .prepare(
            `UPDATE stake_pools
             SET reward_rate_scaled = ?, period_finish_ts = ?, updated_at = ?
             WHERE address = ?`,
          )
          .run(
            toBigIntStr(data.reward_rate_scaled),
            toSafeInt(data.period_finish_ts, blockTime),
            blockTime,
            toPubkeyStr(data.pool),
          );
      } else if (eventName === 'StakedEvent' || eventName === 'UnstakedEvent') {
        const ts = toSafeInt(data.timestamp, blockTime) || blockTime;
        this.db
          .prepare('UPDATE stake_pools SET total_staked = ?, updated_at = ? WHERE address = ?')
          .run(toBigIntStr(data.total_staked), ts, toPubkeyStr(data.pool));
      }
      return;
    }

    if (programKey === 'juiceBand') {
      if (eventName === 'Observed') {
        this.db
          .prepare(
            `INSERT INTO band_observations (pool, ts, base_reserve, quote_reserve)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(pool, ts) DO UPDATE SET
               base_reserve = excluded.base_reserve,
               quote_reserve = excluded.quote_reserve`,
          )
          .run(
            toPubkeyStr(data.pool),
            toSafeInt(data.ts, blockTime),
            toBigIntStr(data.base_reserve),
            toBigIntStr(data.quote_reserve),
          );
      } else if (eventName === 'PositionCreated') {
        const pos = toPubkeyStr(data.position);
        const pool = toPubkeyStr(data.pool);
        const poolRow = this.db
          .prepare('SELECT base_mint, quote_mint, lp_mint FROM pools WHERE address = ?')
          .get(pool) as { base_mint: string; quote_mint: string; lp_mint: string } | undefined;
        this.db
          .prepare(
            `INSERT OR IGNORE INTO band_positions (
               address, owner, pool, base_mint, quote_mint, lp_mint, nonce,
               status, active, deposit_lamports, lower_bps, upper_bps, hysteresis_bps,
               trailing, withdraw_bps, wait_mode, min_gap_secs, max_reentries_per_day,
               max_cost_bps, centre_base, centre_quote, fee_budget, fee_paid,
               reentries, exits, last_action_at, created_at, expires_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, ?, 2000, 2000, 300, 0, 10000, 0, 1800, 3, 150, '0', '0', ?, '0', 0, 0, 0, ?, ?)`,
          )
          .run(
            pos,
            toPubkeyStr(data.owner),
            pool,
            poolRow?.base_mint ?? '',
            poolRow?.quote_mint ?? NATIVE_MINT_STR,
            poolRow?.lp_mint ?? deriveLpMintPda(new PublicKey(pool)).toBase58(),
            toBigIntStr(data.nonce),
            toBigIntStr(data.deposit_lamports),
            toBigIntStr(data.fee_budget),
            blockTime,
            toSafeInt(data.expires_at, blockTime + 86_400),
          );
      } else if (eventName === 'ParamsChanged') {
        this.db
          .prepare(
            'UPDATE band_positions SET lower_bps = ?, upper_bps = ?, hysteresis_bps = ?, active = ? WHERE address = ?',
          )
          .run(
            toSafeInt(data.lower_bps, 2000),
            toSafeInt(data.upper_bps, 2000),
            toSafeInt(data.hysteresis_bps, 300),
            data.active ? 1 : 0,
            toPubkeyStr(data.position),
          );
      } else if (eventName === 'ToppedUp') {
        this.db
          .prepare('UPDATE band_positions SET fee_budget = ? WHERE address = ?')
          .run(toBigIntStr(data.fee_budget), toPubkeyStr(data.position));
      } else if (eventName === 'Renewed') {
        this.db
          .prepare('UPDATE band_positions SET expires_at = ? WHERE address = ?')
          .run(toSafeInt(data.expires_at, blockTime), toPubkeyStr(data.position));
      } else if (eventName === 'Entered') {
        const ts = toSafeInt(data.timestamp, blockTime);
        this.db
          .prepare(
            `UPDATE band_positions
             SET status = 1, centre_base = ?, centre_quote = ?, reentries = reentries + 1, last_action_at = ?
             WHERE address = ?`,
          )
          .run(
            toBigIntStr(data.centre_base),
            toBigIntStr(data.centre_quote),
            ts,
            toPubkeyStr(data.position),
          );
      } else if (eventName === 'Exited') {
        const ts = toSafeInt(data.timestamp, blockTime);
        this.db
          .prepare(
            'UPDATE band_positions SET status = 2, exits = exits + 1, last_action_at = ? WHERE address = ?',
          )
          .run(ts, toPubkeyStr(data.position));
      } else if (eventName === 'Closed') {
        this.db
          .prepare('UPDATE band_positions SET status = 3, active = 0 WHERE address = ?')
          .run(toPubkeyStr(data.position));
      }
      return;
    }

    if (programKey === 'juiceDca') {
      if (eventName === 'DcaPlanCreated') {
        const owner = toPubkeyStr(data.owner);
        const nonce = toBigIntStr(data.nonce);
        const planAddr =
          toPubkeyStr(data.plan) ||
          deriveDcaPlanPda(new PublicKey(owner), BigInt(nonce)).toBase58();
        const pool = toPubkeyStr(data.pool);
        const poolRow = this.db
          .prepare('SELECT base_mint, quote_mint FROM pools WHERE address = ?')
          .get(pool) as { base_mint: string; quote_mint: string } | undefined;

        this.db
          .prepare(
            `INSERT OR IGNORE INTO dca_plans (
               address, owner, pool, base_mint, quote_mint, nonce, side,
               total_in, spent_in, received_out, fills_total, fills_done,
               interval_secs, next_fill_at, expires_at, max_cost_bps,
               limit_num, limit_den, status, created_at, closed_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '0', '0', ?, 0, ?, ?, ?, 150, '0', '0', 0, ?, NULL)`,
          )
          .run(
            planAddr,
            owner,
            pool,
            poolRow?.base_mint ?? '',
            poolRow?.quote_mint ?? NATIVE_MINT_STR,
            nonce,
            toSafeInt(data.side, 0),
            toBigIntStr(data.total_in),
            toSafeInt(data.fills_total, 2),
            toSafeInt(data.interval_secs, 60),
            blockTime,
            toSafeInt(data.expires_at, blockTime + 3600),
            blockTime,
          );
      } else if (eventName === 'DcaSliceExecuted') {
        const planAddr = toPubkeyStr(data.plan);
        const fillsDone = toSafeInt(data.fills_done, 0);
        const fillsTotal = toSafeInt(data.fills_total, 0);
        const ts = toSafeInt(data.timestamp, blockTime);
        const existing = this.db
          .prepare('SELECT spent_in, received_out, interval_secs FROM dca_plans WHERE address = ?')
          .get(planAddr) as
          | { spent_in: string; received_out: string; interval_secs: number }
          | undefined;
        if (existing) {
          const newSpent = (BigInt(existing.spent_in) + BigInt(toBigIntStr(data.spent_in))).toString();
          const newRecv = (
            BigInt(existing.received_out) + BigInt(toBigIntStr(data.received_out))
          ).toString();
          const status = fillsDone >= fillsTotal ? 1 : 0;
          this.db
            .prepare(
              `UPDATE dca_plans
               SET spent_in = ?, received_out = ?, fills_done = ?, next_fill_at = ?, status = ?
               WHERE address = ?`,
            )
            .run(newSpent, newRecv, fillsDone, ts + existing.interval_secs, status, planAddr);
        }
      } else if (eventName === 'DcaPlanCancelled') {
        const planAddr = toPubkeyStr(data.plan);
        const ts = toSafeInt(data.timestamp, blockTime);
        const status = toSafeInt(data.status, 3);
        this.db
          .prepare('UPDATE dca_plans SET status = ?, closed_at = ? WHERE address = ?')
          .run(status, ts, planAddr);
      }
    }
  }

  private aggregateTradeIntoCandles(
    pool: string,
    ts: number,
    priceSol: number,
    volumeSol: number,
  ): void {
    if (!Number.isFinite(priceSol) || priceSol < 0) return;
    const vol = Number.isFinite(volumeSol) && volumeSol > 0 ? volumeSol : 0;
    const stmt = this.db.prepare(
      `INSERT INTO candles (pool, tf, bucket_ts, open, high, low, close, volume_sol)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(pool, tf, bucket_ts) DO UPDATE SET
         high = MAX(candles.high, excluded.high),
         low = MIN(candles.low, excluded.low),
         close = excluded.close,
         volume_sol = candles.volume_sol + excluded.volume_sol`,
    );

    for (const tf of VALID_TIMEFRAMES) {
      const sec = TIMEFRAME_SECONDS[tf];
      const bucketTs = Math.floor(ts / sec) * sec;
      stmt.run(pool, tf, bucketTs, priceSol, priceSol, priceSol, priceSol, vol);
    }
  }
}
