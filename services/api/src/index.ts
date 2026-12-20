import { buildServer } from './server.js';

export { openDatabase, initSchema } from './db.js';
export { StreamEventBus } from './events.js';
export { Indexer, type IndexerOptions } from './indexer.js';
export {
  createConnectionRpcClient,
  type RpcAccountInfo,
  type RpcClient,
  type RpcConfirmedSignatureInfo,
  type RpcProgramAccount,
  type RpcTransactionInfo,
} from './rpc.js';
export { buildServer, type BuildServerOptions, type ServerBundle } from './server.js';
export * from './queries.js';
export { fetchSolUsd, startSolUsdPoller } from './price.js';

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? '8787') || 8787;
  const host = process.env.HOST ?? '0.0.0.0';
  const rpcUrl = process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com';
  const dbPath = process.env.DB_PATH ?? './data/juice.db';
  const pollIntervalMs = Number(process.env.POLL_INTERVAL_MS ?? '4000') || 4_000;
  // SOL_USD pins a fixed price (e.g. for local testing); otherwise the API polls a live feed.
  const solUsd = process.env.SOL_USD ? Number(process.env.SOL_USD) : undefined;
  const enablePriceFeed = process.env.PRICE_FEED !== '0';

  const { app } = await buildServer({
    dbPath,
    rpcUrl,
    pollIntervalMs,
    solUsd,
    enablePoller: true,
    enablePriceFeed,
    logger: true,
  });

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };

  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });

  await app.listen({ port, host });
  console.log(`@ripsi/api listening on http://${host}:${port} (rpc=${rpcUrl})`);
}

const isEntrypoint =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith('/index.js') ||
    process.argv[1].endsWith('/index.ts') ||
    process.argv[1].endsWith('\\index.js') ||
    process.argv[1].endsWith('\\index.ts'));

if (isEntrypoint) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
