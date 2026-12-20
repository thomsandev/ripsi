import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { initSchema, getIndexerState } from '../db.js';
import { fetchSolUsd, startSolUsdPoller, type FetchLike } from '../price.js';
import { DEFAULT_SOL_USD, resolveSolUsd } from '../queries.js';

const respond = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

describe('SOL/USD price feed', () => {
  it('uses the first source when it succeeds', async () => {
    const fetchImpl: FetchLike = async (url) =>
      url.includes('coingecko') ? respond(200, { solana: { usd: 61.5 } }) : respond(500, {});
    expect(await fetchSolUsd(fetchImpl)).toBe(61.5);
  });

  it('falls back to coinbase when coingecko fails or returns garbage', async () => {
    const fetchImpl: FetchLike = async (url) =>
      url.includes('coingecko')
        ? respond(200, { solana: { usd: 'nope' } })
        : respond(200, { data: { amount: '59.44' } });
    expect(await fetchSolUsd(fetchImpl)).toBe(59.44);
  });

  it('returns null when every source fails', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error('network down');
    };
    expect(await fetchSolUsd(fetchImpl)).toBeNull();
  });

  it('poller stores the price that resolveSolUsd reads, and explicit override still wins', async () => {
    const db = new DatabaseSync(':memory:');
    initSchema(db);
    expect(resolveSolUsd(db)).toBe(DEFAULT_SOL_USD);

    const stop = startSolUsdPoller({
      db,
      fetchImpl: async () => respond(200, { solana: { usd: 72.25 } }),
    });
    await new Promise((r) => setTimeout(r, 10));
    stop();

    expect(getIndexerState(db, 'sol_usd')).toBe('72.25');
    expect(resolveSolUsd(db)).toBe(72.25);
    expect(resolveSolUsd(db, 100)).toBe(100);
    db.close();
  });
});
