import type { DatabaseSync } from 'node:sqlite';
import { setIndexerState } from './db.js';

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

interface PriceSource {
  name: string;
  url: string;
  parse(body: unknown): number | undefined;
}

export const SOL_USD_SOURCES: PriceSource[] = [
  {
    name: 'coingecko',
    url: 'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd',
    parse: (body) => Number((body as { solana?: { usd?: unknown } })?.solana?.usd),
  },
  {
    name: 'coinbase',
    url: 'https://api.coinbase.com/v2/prices/SOL-USD/spot',
    parse: (body) => Number((body as { data?: { amount?: unknown } })?.data?.amount),
  },
];

const FETCH_TIMEOUT_MS = 5_000;

function isSanePrice(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0 && value < 1_000_000;
}

/** Tries each source in order; returns the first sane price or null if all fail. */
export async function fetchSolUsd(
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  sources: PriceSource[] = SOL_USD_SOURCES,
): Promise<number | null> {
  for (const source of sources) {
    try {
      const res = await fetchImpl(source.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) continue;
      const price = source.parse(await res.json());
      if (isSanePrice(price)) return price;
    } catch {
      // fall through to next source
    }
  }
  return null;
}

export interface SolUsdPollerOptions {
  db: DatabaseSync;
  intervalMs?: number;
  fetchImpl?: FetchLike;
  onError?: (message: string) => void;
}

/**
 * Periodically refreshes the `sol_usd` indexer-state key that `resolveSolUsd` reads.
 * On failure the last stored price is kept. Returns a stop function.
 */
export function startSolUsdPoller(options: SolUsdPollerOptions): () => void {
  const intervalMs = options.intervalMs ?? 60_000;
  let stopped = false;

  const tick = async () => {
    const price = await fetchSolUsd(options.fetchImpl);
    if (stopped) return;
    if (price === null) {
      options.onError?.('all SOL/USD price sources failed; keeping last stored price');
      return;
    }
    setIndexerState(options.db, 'sol_usd', String(price));
    setIndexerState(options.db, 'sol_usd_updated_at', new Date().toISOString());
  };

  void tick();
  const timer = setInterval(() => void tick(), intervalMs);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
