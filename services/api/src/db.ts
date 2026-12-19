import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }
  initSchema(db);
  return db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pools (
      address TEXT PRIMARY KEY,
      index_num INTEGER NOT NULL,
      creator TEXT NOT NULL,
      base_mint TEXT NOT NULL,
      quote_mint TEXT NOT NULL,
      lp_mint TEXT NOT NULL,
      base_reserve TEXT NOT NULL,
      quote_reserve TEXT NOT NULL,
      lp_supply TEXT NOT NULL,
      lp_fee_bps INTEGER NOT NULL DEFAULT 20,
      protocol_fee_bps INTEGER NOT NULL DEFAULT 5,
      creator_fee_bps INTEGER NOT NULL DEFAULT 5,
      price_sol REAL NOT NULL DEFAULT 0,
      liquidity_usd REAL NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      slot INTEGER NOT NULL DEFAULT 0,
      symbol TEXT,
      name TEXT,
      decimals INTEGER NOT NULL DEFAULT 9,
      quote_symbol TEXT,
      quote_decimals INTEGER NOT NULL DEFAULT 9,
      canonical INTEGER NOT NULL DEFAULT 1,
      verified INTEGER NOT NULL DEFAULT 1,
      listed INTEGER NOT NULL DEFAULT 1,
      suspect INTEGER NOT NULL DEFAULT 0,
      nsfw INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_pools_created_at ON pools(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pools_liquidity ON pools(liquidity_usd DESC);
    CREATE INDEX IF NOT EXISTS idx_pools_lp_mint ON pools(lp_mint);

    CREATE TABLE IF NOT EXISTS trades (
      sig TEXT NOT NULL,
      ix INTEGER NOT NULL,
      pool TEXT NOT NULL,
      trader TEXT NOT NULL,
      side TEXT NOT NULL,
      base_amount TEXT NOT NULL,
      quote_amount TEXT NOT NULL,
      price_sol REAL NOT NULL,
      price_quote REAL NOT NULL DEFAULT 0,
      lp_fee TEXT NOT NULL,
      protocol_fee TEXT NOT NULL,
      creator_fee TEXT NOT NULL,
      ts INTEGER NOT NULL,
      PRIMARY KEY (sig, ix)
    );

    CREATE INDEX IF NOT EXISTS idx_trades_pool_ts ON trades(pool, ts DESC, ix DESC);
    CREATE INDEX IF NOT EXISTS idx_trades_ts ON trades(ts DESC);

    CREATE TABLE IF NOT EXISTS candles (
      pool TEXT NOT NULL,
      tf TEXT NOT NULL,
      bucket_ts INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume_sol REAL NOT NULL,
      PRIMARY KEY (pool, tf, bucket_ts)
    );

    CREATE INDEX IF NOT EXISTS idx_candles_lookup ON candles(pool, tf, bucket_ts DESC);

    CREATE TABLE IF NOT EXISTS locks (
      address TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      pool TEXT NOT NULL,
      lp_mint TEXT NOT NULL,
      vault TEXT NOT NULL,
      amount TEXT NOT NULL,
      nonce TEXT NOT NULL,
      tier INTEGER NOT NULL,
      locked_at INTEGER NOT NULL,
      unlock_at INTEGER,
      unlocked INTEGER NOT NULL DEFAULT 0,
      unlocked_at INTEGER,
      fee_paid TEXT NOT NULL DEFAULT '0'
    );

    CREATE INDEX IF NOT EXISTS idx_locks_owner ON locks(owner, locked_at DESC);
    CREATE INDEX IF NOT EXISTS idx_locks_pool ON locks(pool, locked_at DESC);

    CREATE TABLE IF NOT EXISTS stake_pools (
      address TEXT PRIMARY KEY,
      stake_mint TEXT NOT NULL,
      reward_mint TEXT NOT NULL,
      total_staked TEXT NOT NULL,
      reward_rate_scaled TEXT NOT NULL,
      last_update_ts INTEGER NOT NULL DEFAULT 0,
      period_finish_ts INTEGER NOT NULL DEFAULT 0,
      reward_per_token_stored TEXT NOT NULL DEFAULT '0',
      staker_count INTEGER NOT NULL DEFAULT 0,
      paused INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS stake_positions (
      address TEXT PRIMARY KEY,
      pool TEXT NOT NULL,
      owner TEXT NOT NULL,
      amount TEXT NOT NULL,
      reward_per_token_paid TEXT NOT NULL DEFAULT '0',
      rewards_owed TEXT NOT NULL DEFAULT '0',
      staked_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_stake_positions_owner ON stake_positions(owner);
    CREATE INDEX IF NOT EXISTS idx_stake_positions_pool ON stake_positions(pool);

    CREATE TABLE IF NOT EXISTS band_positions (
      address TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      pool TEXT NOT NULL,
      base_mint TEXT NOT NULL,
      quote_mint TEXT NOT NULL,
      lp_mint TEXT NOT NULL,
      nonce TEXT NOT NULL DEFAULT '0',
      status INTEGER NOT NULL,
      active INTEGER NOT NULL,
      deposit_lamports TEXT NOT NULL,
      lower_bps INTEGER NOT NULL,
      upper_bps INTEGER NOT NULL,
      hysteresis_bps INTEGER NOT NULL,
      trailing INTEGER NOT NULL DEFAULT 0,
      withdraw_bps INTEGER NOT NULL,
      wait_mode INTEGER NOT NULL,
      min_gap_secs INTEGER NOT NULL,
      max_reentries_per_day INTEGER NOT NULL DEFAULT 3,
      max_cost_bps INTEGER NOT NULL DEFAULT 150,
      centre_base TEXT NOT NULL DEFAULT '0',
      centre_quote TEXT NOT NULL DEFAULT '0',
      fee_budget TEXT NOT NULL,
      fee_paid TEXT NOT NULL,
      reentries INTEGER NOT NULL,
      exits INTEGER NOT NULL,
      last_action_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_band_positions_owner ON band_positions(owner);
    CREATE INDEX IF NOT EXISTS idx_band_positions_pool ON band_positions(pool);

    CREATE TABLE IF NOT EXISTS band_observations (
      pool TEXT NOT NULL,
      ts INTEGER NOT NULL,
      base_reserve TEXT NOT NULL,
      quote_reserve TEXT NOT NULL,
      PRIMARY KEY (pool, ts)
    );

    CREATE INDEX IF NOT EXISTS idx_band_obs_pool ON band_observations(pool, ts DESC);

    CREATE TABLE IF NOT EXISTS dca_plans (
      address TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      pool TEXT NOT NULL,
      base_mint TEXT NOT NULL DEFAULT '',
      quote_mint TEXT NOT NULL DEFAULT '',
      nonce TEXT NOT NULL DEFAULT '0',
      side INTEGER NOT NULL,
      total_in TEXT NOT NULL,
      spent_in TEXT NOT NULL,
      received_out TEXT NOT NULL,
      fills_total INTEGER NOT NULL,
      fills_done INTEGER NOT NULL,
      interval_secs INTEGER NOT NULL,
      next_fill_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      max_cost_bps INTEGER NOT NULL DEFAULT 150,
      limit_num TEXT NOT NULL DEFAULT '0',
      limit_den TEXT NOT NULL DEFAULT '0',
      status INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      closed_at INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_dca_plans_owner ON dca_plans(owner);
    CREATE INDEX IF NOT EXISTS idx_dca_plans_pool ON dca_plans(pool);

    CREATE TABLE IF NOT EXISTS indexer_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS processed_sigs (
      sig TEXT PRIMARY KEY,
      slot INTEGER NOT NULL,
      block_time INTEGER
    );
  `);
}

export function getIndexerState(db: DatabaseSync, key: string): string | null {
  const row = db
    .prepare('SELECT value FROM indexer_state WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setIndexerState(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    'INSERT INTO indexer_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

export function getIndexerJson<T>(db: DatabaseSync, key: string): T | null {
  const raw = getIndexerState(db, key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function setIndexerJson(db: DatabaseSync, key: string, value: unknown): void {
  setIndexerState(db, key, JSON.stringify(value));
}
