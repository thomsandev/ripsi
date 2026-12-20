import type { ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type {
  BandConfigResponseDto,
  BandPositionResponseDto,
  BandPositionsResponseDto,
  DcaPlansResponseDto,
  HealthDto,
  LockConfigResponseDto,
  LockDetailResponseDto,
  LocksResponseDto,
  StakePositionsResponseDto,
} from '@ripsi/sdk';
import { getIndexerState, initSchema, openDatabase } from './db.js';
import { StreamEventBus } from './events.js';
import { Indexer } from './indexer.js';
import { startSolUsdPoller } from './price.js';
import {
  type PoolsQueryParams,
  getBandConfig,
  getLockConfig,
  getPoolDto,
  getStatsDto,
  queryBandPool,
  queryBandPositionById,
  queryBandPositions,
  queryBandVolatility,
  queryBoostPositions,
  resolveSolUsd,
  queryBoosts,
  queryDcaPlans,
  queryDcaPool,
  queryLockById,
  queryLocks,
  queryLpOpenPools,
  queryOhlc,
  queryOrders,
  queryPoolLocks,
  queryPoolSeries,
  queryPools,
  queryStakePools,
  queryStakePositions,
  queryTrades,
  queryWalletHistory,
} from './queries.js';
import { type RpcClient, createConnectionRpcClient } from './rpc.js';

export interface BuildServerOptions {
  db?: DatabaseSync;
  dbPath?: string;
  rpcClient?: RpcClient;
  rpcUrl?: string;
  cluster?: string;
  enablePoller?: boolean;
  /** Fetch live SOL/USD periodically (ignored when `solUsd` is set). */
  enablePriceFeed?: boolean;
  pollIntervalMs?: number;
  solUsd?: number;
  logger?: boolean;
}

export interface ServerBundle {
  app: FastifyInstance;
  db: DatabaseSync;
  indexer: Indexer;
  eventBus: StreamEventBus;
}

function inferCluster(rpcUrl: string): string {
  if (rpcUrl.includes('devnet')) return 'devnet';
  if (rpcUrl.includes('testnet')) return 'testnet';
  if (rpcUrl.includes('127.0.0.1') || rpcUrl.includes('localhost')) return 'localnet';
  return 'mainnet-beta';
}

export async function buildServer(options: BuildServerOptions = {}): Promise<ServerBundle> {
  const ownsDb = !options.db;
  const db = options.db ?? openDatabase(options.dbPath ?? './data/juice.db');
  if (!ownsDb) {
    initSchema(db);
  }

  const rpcUrl = options.rpcUrl ?? process.env.SOLANA_RPC_URL ?? 'https://api.devnet.solana.com';
  const cluster = options.cluster ?? inferCluster(rpcUrl);
  const rpcClient = options.rpcClient ?? createConnectionRpcClient(rpcUrl);
  // Explicit override (tests / SOL_USD env) wins; otherwise use the live price stored by the price poller.
  const solUsdOverride = options.solUsd;
  const currentSolUsd = () => resolveSolUsd(db, solUsdOverride);
  const pollIntervalMs = options.pollIntervalMs ?? 4_000;

  const eventBus = new StreamEventBus();
  const indexer = new Indexer({
    db,
    rpcClient,
    eventBus,
    pollIntervalMs,
    solUsd: solUsdOverride,
  });

  const app = Fastify({
    logger: options.logger ?? false,
  });

  await app.register(cors, { origin: true });

  const sseClients = new Set<{
    res: ServerResponse;
    unsub: () => void;
    keepalive: NodeJS.Timeout;
  }>();

  let stopPriceFeed: (() => void) | null = null;

  app.addHook('onClose', async () => {
    indexer.stop();
    stopPriceFeed?.();
    for (const client of sseClients) {
      clearInterval(client.keepalive);
      client.unsub();
      if (!client.res.writableEnded) {
        client.res.end();
      }
    }
    sseClients.clear();
    eventBus.clear();
    if (ownsDb) {
      db.close();
    }
  });

  // -------------------------------------------------------------------------
  // Health & Network Stats
  // -------------------------------------------------------------------------

  app.get('/v1/health', async (): Promise<HealthDto> => {
    let slot = Number(getIndexerState(db, 'last_indexed_slot') ?? '0') || 0;
    if (slot === 0) {
      try {
        slot = await rpcClient.getSlot('confirmed');
      } catch {
        // leave 0
      }
    }
    return {
      ok: true,
      cluster,
      slot,
      dbReady: true,
    };
  });

  app.get('/v1/stats', async () => {
    return getStatsDto(db, currentSolUsd());
  });

  // -------------------------------------------------------------------------
  // Pools, OHLC, Trades & Series
  // -------------------------------------------------------------------------

  app.get<{ Querystring: PoolsQueryParams }>('/v1/pools', async (req) => {
    return queryPools(db, req.query, currentSolUsd());
  });

  app.get<{ Params: { id: string } }>('/v1/pools/:id', async (req, reply) => {
    const pool = getPoolDto(db, req.params.id, currentSolUsd());
    if (!pool) {
      return reply.code(404).send({ error: 'Pool not found' });
    }
    return pool;
  });

  app.get<{
    Params: { id: string };
    Querystring: { tf?: string; limit?: string };
  }>('/v1/pools/:id/ohlc', async (req) => {
    return queryOhlc(db, req.params.id, req.query.tf, req.query.limit);
  });

  app.get<{
    Params: { id: string };
    Querystring: { limit?: string; before?: string };
  }>('/v1/pools/:id/trades', async (req) => {
    return queryTrades(db, req.params.id, req.query.limit, req.query.before);
  });

  app.get<{
    Params: { id: string };
    Querystring: { range?: string };
  }>('/v1/pools/:id/series', async (req) => {
    return queryPoolSeries(db, req.params.id, req.query.range, currentSolUsd());
  });

  // -------------------------------------------------------------------------
  // LP Locks
  // -------------------------------------------------------------------------

  app.get('/v1/locks/config', async (): Promise<LockConfigResponseDto> => {
    return {
      enabled: true,
      upgradeable: true,
      config: getLockConfig(db),
    };
  });

  app.get<{ Querystring: { limit?: string; status?: string } }>(
    '/v1/locks',
    async (req): Promise<LocksResponseDto> => {
      return {
        enabled: true,
        locks: queryLocks(
          db,
          { limit: Number(req.query.limit) || 50, status: req.query.status },
          currentSolUsd(),
        ),
      };
    },
  );

  app.get<{ Querystring: { limit?: string; status?: string } }>(
    '/v1/locks/recent',
    async (req): Promise<LocksResponseDto> => {
      return {
        enabled: true,
        locks: queryLocks(
          db,
          { limit: Number(req.query.limit) || 20, status: req.query.status },
          currentSolUsd(),
        ),
      };
    },
  );

  app.get<{
    Params: { owner: string };
    Querystring: { status?: string; limit?: string };
  }>('/v1/locks/owner/:owner', async (req): Promise<LocksResponseDto> => {
    return {
      enabled: true,
      locks: queryLocks(
        db,
        {
          owner: req.params.owner,
          status: req.query.status,
          limit: Number(req.query.limit) || 100,
        },
        currentSolUsd(),
      ),
    };
  });

  app.get<{ Params: { pool: string } }>('/v1/locks/pool/:pool', async (req) => {
    return queryPoolLocks(db, req.params.pool, currentSolUsd());
  });

  app.get<{ Params: { id: string } }>(
    '/v1/locks/lock/:id',
    async (req, reply): Promise<LockDetailResponseDto | ReturnType<typeof reply.send>> => {
      const lock = queryLockById(db, req.params.id, currentSolUsd());
      if (!lock) {
        return reply.code(404).send({ error: 'Lock not found' });
      }
      return {
        enabled: true,
        pageUrl: `/lock/${lock.address}`,
        upgradeable: true,
        lock,
        token: lock.token
          ? { symbol: lock.token.symbol, name: lock.token.name }
          : null,
      };
    },
  );

  // -------------------------------------------------------------------------
  // Staking
  // -------------------------------------------------------------------------

  app.get('/v1/staking/pools', async () => queryStakePools(db, currentSolUsd()));
  app.get('/v1/stake/pools', async () => queryStakePools(db, currentSolUsd()));

  app.get<{ Querystring: { owner?: string } }>(
    '/v1/staking/positions',
    async (req): Promise<StakePositionsResponseDto> => {
      return {
        enabled: true,
        positions: queryStakePositions(db, req.query.owner),
      };
    },
  );

  // -------------------------------------------------------------------------
  // Band (Range-LP Manager)
  // -------------------------------------------------------------------------

  app.get('/v1/band/config', async (): Promise<BandConfigResponseDto> => {
    return {
      enabled: true,
      config: getBandConfig(db),
    };
  });

  app.get<{ Querystring: { owner?: string; status?: string } }>(
    '/v1/band/positions',
    async (req): Promise<BandPositionsResponseDto> => {
      return {
        enabled: true,
        positions: queryBandPositions(db, {
          owner: req.query.owner,
          status: req.query.status,
        }),
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/v1/band/positions/:id',
    async (req, reply): Promise<BandPositionResponseDto | ReturnType<typeof reply.send>> => {
      const position = queryBandPositionById(db, req.params.id);
      if (!position) {
        return reply.code(404).send({ error: 'Band position not found' });
      }
      return {
        enabled: true,
        position,
      };
    },
  );

  app.get<{
    Params: { pool: string };
    Querystring: { lower?: string; upper?: string };
  }>('/v1/band/pool/:pool', async (req, reply) => {
    const lower = req.query.lower !== undefined ? Number(req.query.lower) : undefined;
    const upper = req.query.upper !== undefined ? Number(req.query.upper) : undefined;
    const result = queryBandPool(
      db,
      req.params.pool,
      Number.isFinite(lower) ? lower : undefined,
      Number.isFinite(upper) ? upper : undefined,
    );
    if (!result) {
      return reply.code(404).send({ error: 'Pool not found' });
    }
    return result;
  });

  app.get<{ Params: { pool: string } }>('/v1/band/volatility/:pool', async (req) => {
    return queryBandVolatility(db, req.params.pool);
  });

  // -------------------------------------------------------------------------
  // DCA
  // -------------------------------------------------------------------------

  app.get<{ Querystring: { owner?: string; status?: string } }>(
    '/v1/dca/plans',
    async (req): Promise<DcaPlansResponseDto> => {
      return {
        enabled: true,
        plans: queryDcaPlans(db, {
          owner: req.query.owner,
          status: req.query.status,
        }),
      };
    },
  );

  app.get<{ Params: { pool: string } }>('/v1/dca/pool/:pool', async (req) => {
    return queryDcaPool(db, req.params.pool);
  });

  app.get('/v1/boosts', async () => {
    return { enabled: true, boosts: queryBoosts(db, currentSolUsd()) };
  });

  app.get('/v1/boosts/positions', async (req) => {
    const q = (req.query as Record<string, string | undefined>) ?? {};
    const owner = q.owner?.trim() ?? '';
    return { owner, positions: owner ? queryBoostPositions(db, owner) : [] };
  });

  app.get('/v1/orders', async (req) => {
    const q = (req.query as Record<string, string | undefined>) ?? {};
    return {
      orders: queryOrders(db, {
        owner: q.owner?.trim() || undefined,
        pool: q.pool?.trim() || undefined,
      }),
    };
  });

  app.get('/v1/lp/pools', async () => {
    return { pools: queryLpOpenPools(db, currentSolUsd()) };
  });

  app.get('/v1/wallets/:wallet/history', async (req) => {
    const { wallet } = req.params as { wallet: string };
    return { wallet, items: queryWalletHistory(db, wallet) };
  });

  // -------------------------------------------------------------------------
  // SSE Stream
  // -------------------------------------------------------------------------

  app.get('/v1/stream', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    const origin = req.headers.origin;
    const headers: Record<string, string> = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': origin ?? '*',
    };
    if (origin) {
      headers.Vary = 'Origin';
    }
    res.writeHead(200, headers);
    res.flushHeaders?.();

    const helloId = eventBus.nextId();
    const helloPayload = JSON.stringify({
      ok: true,
      cluster,
      ts: Date.now(),
    });
    res.write(`event: hello\nid: ${helloId}\ndata: ${helloPayload}\n\n`);

    const unsub = eventBus.subscribe((evt) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${evt.event}\nid: ${evt.id}\ndata: ${JSON.stringify(evt.data)}\n\n`);
    });

    const keepalive = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keepalive\n\n');
      }
    }, 15_000);
    keepalive.unref?.();

    const clientEntry = { res, unsub, keepalive };
    sseClients.add(clientEntry);

    const cleanup = () => {
      clearInterval(keepalive);
      unsub();
      sseClients.delete(clientEntry);
      if (!res.writableEnded) {
        res.end();
      }
    };

    req.raw.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  });

  if (options.enablePoller) {
    indexer.start();
  }

  if (options.enablePriceFeed && solUsdOverride === undefined) {
    stopPriceFeed = startSolUsdPoller({
      db,
      onError: (msg) => app.log.warn(`[price] ${msg}`),
    });
  }

  return { app, db, indexer, eventBus };
}
