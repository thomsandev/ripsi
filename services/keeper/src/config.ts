import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Keypair } from '@solana/web3.js';
import type { KeeperLogger, KeeperRuntimeConfig } from './types.js';

export const DEFAULT_SOLANA_RPC_URL = 'https://api.devnet.solana.com';
export const DEFAULT_INTERVAL_MS = 5_000;
export const DEFAULT_OBS_STALE_SECS = 300;

export function resolveHomePath(rawPath: string): string {
  if (rawPath === '~') {
    return os.homedir();
  }
  if (rawPath.startsWith('~/')) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return path.resolve(rawPath);
}

export function parseBoolEnv(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value.trim() === '') {
    return defaultValue;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

export function parsePositiveIntEnv(value: string | undefined, defaultValue: number): number {
  if (value === undefined || value.trim() === '') {
    return defaultValue;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return defaultValue;
  }
  return parsed;
}

export function loadKeeperConfig(env: NodeJS.ProcessEnv = process.env): KeeperRuntimeConfig {
  const defaultKeypair = path.join(os.homedir(), '.config', 'solana', 'id.json');
  const keypairPath = resolveHomePath(env.KEEPER_KEYPAIR_PATH || defaultKeypair);
  return {
    rpcUrl: env.SOLANA_RPC_URL?.trim() || DEFAULT_SOLANA_RPC_URL,
    keypairPath,
    dryRun: parseBoolEnv(env.DRY_RUN, false),
    intervalMs: parsePositiveIntEnv(env.KEEPER_INTERVAL_MS, DEFAULT_INTERVAL_MS),
    obsStaleSecs: parsePositiveIntEnv(env.OBS_STALE_SECS, DEFAULT_OBS_STALE_SECS),
  };
}

export function loadKeeperKeypair(
  keypairPath: string,
  dryRun: boolean,
  logger?: KeeperLogger,
): Keypair | null {
  const resolved = resolveHomePath(keypairPath);
  if (!fs.existsSync(resolved)) {
    if (dryRun) {
      logger?.warn('Keeper keypair file not found; continuing in DRY_RUN mode without signer', {
        keypairPath: resolved,
      });
      return null;
    }
    throw new Error(`Keeper keypair file not found at ${resolved} (set KEEPER_KEYPAIR_PATH or DRY_RUN=true)`);
  }

  try {
    const raw = fs.readFileSync(resolved, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length !== 64) {
      throw new Error('Keypair JSON must be a 64-byte array');
    }
    return Keypair.fromSecretKey(Uint8Array.from(parsed as number[]));
  } catch (err) {
    if (dryRun) {
      logger?.warn('Failed to parse keeper keypair; continuing in DRY_RUN mode without signer', {
        keypairPath: resolved,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
    throw err;
  }
}

export function createConsoleLogger(): KeeperLogger {
  const format = (level: string, msg: string, meta?: Record<string, unknown>) => {
    const ts = new Date().toISOString();
    const suffix = meta && Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : '';
    return `[${ts}] [${level}] ${msg}${suffix}`;
  };
  return {
    info: (msg, meta) => console.log(format('INFO', msg, meta)),
    warn: (msg, meta) => console.warn(format('WARN', msg, meta)),
    error: (msg, meta) => console.error(format('ERROR', msg, meta)),
    debug: (msg, meta) => {
      if (process.env.DEBUG) {
        console.debug(format('DEBUG', msg, meta));
      }
    },
  };
}
