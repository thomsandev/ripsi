import {
  Connection,
  type Keypair,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import { runBandPass } from './band.js';
import {
  DEFAULT_OBS_STALE_SECS,
  createConsoleLogger,
  loadKeeperConfig,
  loadKeeperKeypair,
} from './config.js';
import { runDcaPass } from './dca.js';
import type {
  DecodedPool,
  KeeperCycleError,
  KeeperCycleOptions,
  KeeperCycleResult,
  KeeperLogger,
  SendTransactionFn,
} from './types.js';

export const defaultSendTransaction: SendTransactionFn = async (connection, tx, signer) => {
  return sendAndConfirmTransaction(connection, tx, [signer], {
    commitment: 'confirmed',
    preflightCommitment: 'confirmed',
  });
};

export async function runKeeperCycle(opts: KeeperCycleOptions): Promise<KeeperCycleResult> {
  const dryRun = Boolean(opts.dryRun);
  const nowSec = opts.nowTs ?? Math.floor(Date.now() / 1000);
  const nowTs = BigInt(nowSec);
  const obsStaleSecs = opts.obsStaleSecs ?? DEFAULT_OBS_STALE_SECS;
  const logger = opts.logger;
  const sendTransaction = opts.sendTransaction ?? defaultSendTransaction;
  const poolCache = new Map<string, DecodedPool | null>();

  const errors: KeeperCycleError[] = [];

  if (!dryRun && !opts.keeper) {
    const message = 'Keeper keypair is missing while dryRun=false';
    logger?.error(message);
    errors.push({ scope: 'cycle', message });
    return {
      timestamp: nowSec,
      dryRun,
      observationsRecorded: [],
      bandActions: [],
      dcaActions: [],
      errors,
    };
  }

  let observationsRecorded: KeeperCycleResult['observationsRecorded'] = [];
  let bandActions: KeeperCycleResult['bandActions'] = [];
  let dcaActions: KeeperCycleResult['dcaActions'] = [];

  try {
    const bandRes = await runBandPass({
      connection: opts.connection,
      keeper: opts.keeper,
      dryRun,
      nowTs,
      obsStaleSecs,
      logger,
      sendTransaction,
      poolCache,
    });
    observationsRecorded = bandRes.observationsRecorded;
    bandActions = bandRes.bandActions;
    errors.push(...bandRes.errors);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger?.error('Unhandled error during band pass', { error: message });
    errors.push({ scope: 'cycle', message });
  }

  try {
    const dcaRes = await runDcaPass({
      connection: opts.connection,
      keeper: opts.keeper,
      dryRun,
      nowTs,
      logger,
      sendTransaction,
      poolCache,
    });
    dcaActions = dcaRes.dcaActions;
    errors.push(...dcaRes.errors);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger?.error('Unhandled error during DCA pass', { error: message });
    errors.push({ scope: 'cycle', message });
  }

  return {
    timestamp: nowSec,
    dryRun,
    observationsRecorded,
    bandActions,
    dcaActions,
    errors,
  };
}

export interface StartKeeperOptions {
  rpcUrl?: string;
  keypairPath?: string;
  dryRun?: boolean;
  intervalMs?: number;
  obsStaleSecs?: number;
  connection?: Connection;
  keeper?: Keypair | null;
  logger?: KeeperLogger;
  sendTransaction?: SendTransactionFn;
  registerSignalHandlers?: boolean;
  exitOnSignal?: boolean;
}

export interface KeeperHandle {
  stop: () => Promise<void>;
  getLastResult: () => KeeperCycleResult | null;
}

export async function startKeeper(options: StartKeeperOptions = {}): Promise<KeeperHandle> {
  const envCfg = loadKeeperConfig();
  const rpcUrl = options.rpcUrl ?? envCfg.rpcUrl;
  const keypairPath = options.keypairPath ?? envCfg.keypairPath;
  const dryRun = options.dryRun ?? envCfg.dryRun;
  const intervalMs = options.intervalMs ?? envCfg.intervalMs;
  const obsStaleSecs = options.obsStaleSecs ?? envCfg.obsStaleSecs;
  const logger = options.logger ?? createConsoleLogger();

  const keeper =
    options.keeper !== undefined ? options.keeper : loadKeeperKeypair(keypairPath, dryRun, logger);
  const connection = options.connection ?? new Connection(rpcUrl, 'confirmed');

  logger.info('Starting juice-clone keeper', {
    rpcUrl,
    dryRun,
    intervalMs,
    obsStaleSecs,
    keeper: keeper?.publicKey.toBase58() ?? null,
  });

  let stopped = false;
  let inFlight: Promise<void> | null = null;
  let lastResult: KeeperCycleResult | null = null;
  let timer: NodeJS.Timeout | null = null;

  const tick = async () => {
    if (stopped || inFlight) {
      return;
    }
    inFlight = (async () => {
      try {
        lastResult = await runKeeperCycle({
          connection,
          keeper,
          dryRun,
          obsStaleSecs,
          logger,
          sendTransaction: options.sendTransaction,
        });
        logger.info('Keeper cycle complete', {
          dryRun: lastResult.dryRun,
          observations: lastResult.observationsRecorded.length,
          bandActions: lastResult.bandActions.length,
          dcaActions: lastResult.dcaActions.length,
          errors: lastResult.errors.length,
        });
      } catch (err) {
        logger.error('Unexpected keeper tick failure', {
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        inFlight = null;
      }
    })();
    await inFlight;
  };

  await tick();

  if (!stopped) {
    timer = setInterval(() => {
      void tick();
    }, intervalMs);
  }

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (inFlight) {
      await inFlight;
    }
    logger.info('Keeper stopped cleanly');
  };

  if (options.registerSignalHandlers !== false) {
    const onSignal = (signal: NodeJS.Signals) => {
      logger.info(`Received ${signal}; shutting down keeper`);
      void stop().finally(() => {
        if (options.exitOnSignal !== false) {
          process.exit(0);
        }
      });
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  }

  return {
    stop,
    getLastResult: () => lastResult,
  };
}
