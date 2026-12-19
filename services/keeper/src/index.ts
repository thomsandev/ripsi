import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createConsoleLogger } from './config.js';
import { startKeeper } from './cycle.js';

export * from './types.js';
export * from './config.js';
export * from './codec.js';
export * from './band.js';
export * from './dca.js';
export * from './cycle.js';

function isDirectCliRun(): boolean {
  if (process.env.VITEST) {
    return false;
  }
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isDirectCliRun()) {
  const logger = createConsoleLogger();
  startKeeper({ logger }).catch((err) => {
    logger.error('Keeper fatal startup error', {
      error: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
