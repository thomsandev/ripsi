import {
  ACCOUNT_CODERS,
  BPS_DENOMINATOR,
  PROGRAM_IDS,
  buildEnterBandTx,
  buildExitBandTx,
  buildRecordObservationTx,
  deriveAmmConfigPda,
  deriveBandAuthPda,
  deriveBandConfigPda,
  deriveBandEscrows,
  deriveBandObsPda,
  isInReentryZone,
  isOutOfBand,
  quoteWithdraw,
} from '@juice-clone/sdk';
import type { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js';
import {
  decodeAmmGlobalConfig,
  decodeBandConfig,
  decodeBandObs,
  decodeBandPosition,
  decodePool,
  decodeSplTokenAmount,
} from './codec.js';
import type {
  DecodedAmmGlobalConfig,
  DecodedBandConfig,
  DecodedBandObs,
  DecodedBandPosition,
  DecodedPool,
  KeeperCycleError,
  KeeperLogger,
  PlannedBandAction,
  SendTransactionFn,
} from './types.js';

const DEFAULT_RENT_EXEMPT_0_BYTES = 890_880n;
const DAY_SECS = 86_400n;

export interface BandPassContext {
  connection: Connection;
  keeper: Keypair | null;
  dryRun: boolean;
  nowTs: bigint;
  obsStaleSecs: number;
  logger?: KeeperLogger;
  sendTransaction: SendTransactionFn;
  poolCache: Map<string, DecodedPool | null>;
}

export interface BandPassOutput {
  observationsRecorded: PlannedBandAction[];
  bandActions: PlannedBandAction[];
  errors: KeeperCycleError[];
}

function getLatestObsTimestamp(obs: DecodedBandObs): bigint {
  let latest = 0n;
  for (const entry of obs.entries) {
    if (entry.ts > latest) {
      latest = entry.ts;
    }
  }
  return latest;
}

async function getPoolCached(
  ctx: BandPassContext,
  poolPubkey: PublicKey,
): Promise<DecodedPool | null> {
  const key = poolPubkey.toBase58();
  if (ctx.poolCache.has(key)) {
    return ctx.poolCache.get(key) ?? null;
  }
  const info = await ctx.connection.getAccountInfo(poolPubkey);
  if (!info) {
    ctx.poolCache.set(key, null);
    return null;
  }
  const decoded = decodePool(info.data);
  ctx.poolCache.set(key, decoded);
  return decoded;
}

async function dispatchBandTx(
  ctx: BandPassContext,
  tx: Transaction,
  action: Omit<PlannedBandAction, 'tx' | 'signature'>,
): Promise<PlannedBandAction> {
  if (ctx.dryRun) {
    ctx.logger?.info(`[DRY_RUN] Planned band action: ${action.kind}`, {
      pool: action.pool,
      position: action.position,
      reason: action.reason,
    });
    return { ...action, tx };
  }
  if (!ctx.keeper) {
    throw new Error('Keeper signer is required when dryRun=false');
  }
  const signature = await ctx.sendTransaction(ctx.connection, tx, ctx.keeper);
  if (action.kind === 'enter_band' || action.kind === 'exit_band') {
    ctx.poolCache.delete(action.pool);
  }
  ctx.logger?.info(`Executed band action: ${action.kind}`, {
    pool: action.pool,
    position: action.position,
    reason: action.reason,
    signature,
  });
  return { ...action, signature, tx };
}

export async function runBandPass(ctx: BandPassContext): Promise<BandPassOutput> {
  const observationsRecorded: PlannedBandAction[] = [];
  const bandActions: PlannedBandAction[] = [];
  const errors: KeeperCycleError[] = [];

  let bandConfig: DecodedBandConfig;
  let ammConfig: DecodedAmmGlobalConfig;

  try {
    const [bandCfgInfo, ammCfgInfo] = await Promise.all([
      ctx.connection.getAccountInfo(deriveBandConfigPda()),
      ctx.connection.getAccountInfo(deriveAmmConfigPda()),
    ]);

    if (!bandCfgInfo) {
      ctx.logger?.debug?.('BandConfig account not initialized; skipping band pass');
      return { observationsRecorded, bandActions, errors };
    }
    if (!ammCfgInfo) {
      errors.push({
        scope: 'band_config',
        message: 'AMM GlobalConfig account missing; cannot run band pass',
      });
      return { observationsRecorded, bandActions, errors };
    }
    bandConfig = decodeBandConfig(bandCfgInfo.data);
    ammConfig = decodeAmmGlobalConfig(ammCfgInfo.data);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.logger?.error('Failed to load BandConfig / AmmGlobalConfig', { error: message });
    errors.push({ scope: 'band_config', message });
    return { observationsRecorded, bandActions, errors };
  }

  const keeperPubkey = ctx.keeper?.publicKey ?? bandConfig.keeper;
  if (ctx.keeper && !ctx.keeper.publicKey.equals(bandConfig.keeper)) {
    ctx.logger?.warn('Active keeper signer does not match bandConfig.keeper', {
      signer: ctx.keeper.publicKey.toBase58(),
      configuredKeeper: bandConfig.keeper.toBase58(),
    });
  }

  let positionAccounts: ReadonlyArray<{ pubkey: PublicKey; account: { data: Uint8Array | Buffer } }>;
  try {
    positionAccounts = await ctx.connection.getProgramAccounts(PROGRAM_IDS.juiceBand, {
      filters: [{ memcmp: ACCOUNT_CODERS.juiceBand.memcmp('Position') }],
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.logger?.error('Failed to scan juice_band Position accounts', { error: message });
    errors.push({ scope: 'band_config', message });
    return { observationsRecorded, bandActions, errors };
  }

  const decodedPositions: Array<{ pubkey: PublicKey; data: DecodedBandPosition }> = [];
  for (const item of positionAccounts) {
    try {
      decodedPositions.push({
        pubkey: item.pubkey,
        data: decodeBandPosition(item.account.data),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.logger?.error('Failed to decode Band Position', {
        position: item.pubkey.toBase58(),
        error: message,
      });
      errors.push({
        scope: 'band_position',
        target: item.pubkey.toBase58(),
        message,
      });
    }
  }

  if (decodedPositions.length === 0) {
    return { observationsRecorded, bandActions, errors };
  }

  // Record observations for active/in-band pools if BandObs is missing or stale
  const uniquePools = new Map<string, PublicKey>();
  for (const { data: pos } of decodedPositions) {
    if (pos.active || pos.status === 1) {
      uniquePools.set(pos.pool.toBase58(), pos.pool);
    }
  }

  for (const [poolKey, poolPubkey] of uniquePools) {
    try {
      const pool = await getPoolCached(ctx, poolPubkey);
      if (!pool) {
        errors.push({
          scope: 'band_obs',
          target: poolKey,
          message: `Pool account ${poolKey} not found`,
        });
        continue;
      }

      const obsPda = deriveBandObsPda(poolPubkey);
      const obsInfo = await ctx.connection.getAccountInfo(obsPda);
      let isStale = false;
      let staleReason = '';

      if (!obsInfo) {
        isStale = true;
        staleReason = 'observation account missing';
      } else {
        const obs = decodeBandObs(obsInfo.data);
        const latestTs = getLatestObsTimestamp(obs);
        if (latestTs <= 0n) {
          isStale = true;
          staleReason = 'observation buffer empty';
        } else if (ctx.nowTs - latestTs >= BigInt(ctx.obsStaleSecs)) {
          isStale = true;
          staleReason = `observation stale (${ctx.nowTs - latestTs}s >= ${ctx.obsStaleSecs}s)`;
        }
      }

      if (isStale) {
        const tx = buildRecordObservationTx(keeperPubkey, poolPubkey);
        const recorded = await dispatchBandTx(ctx, tx, {
          kind: 'record_observation',
          pool: poolKey,
          reason: staleReason,
          dryRun: ctx.dryRun,
        });
        observationsRecorded.push(recorded);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.logger?.error('Error checking/recording observation for pool', {
        pool: poolKey,
        error: message,
      });
      errors.push({ scope: 'band_obs', target: poolKey, message });
    }
  }

  let rentMin0 = DEFAULT_RENT_EXEMPT_0_BYTES;
  try {
    rentMin0 = BigInt(await ctx.connection.getMinimumBalanceForRentExemption(0));
  } catch {
    // Keep standard rent exemption fallback if RPC doesn't support or errors
  }

  for (const { pubkey: posPubkey, data: pos } of decodedPositions) {
    const posKey = posPubkey.toBase58();
    const poolKey = pos.pool.toBase58();

    try {
      const pool = await getPoolCached(ctx, pos.pool);
      if (!pool) {
        errors.push({
          scope: 'band_position',
          target: posKey,
          message: `Pool ${poolKey} not found for position ${posKey}`,
        });
        continue;
      }

      // 1. Evaluate exit_band (status == 1)
      // Note: min_gap_secs, max_reentries_per_day, paused, and active must NOT block exit_band.
      if (pos.status === 1) {
        const breach = isOutOfBand(
          { base: pool.baseReserve, quote: pool.quoteReserve },
          { base: pos.centreBase, quote: pos.centreQuote },
          {
            lowerBps: pos.lowerBps,
            upperBps: pos.upperBps,
            hysteresisBps: pos.hysteresisBps,
          },
        );
        const lowLiq = pool.quoteReserve < bandConfig.minRealQuote;
        const expired = ctx.nowTs >= pos.expiresAt;

        if (!breach && !lowLiq && !expired) {
          continue;
        }

        const reasonParts: string[] = [];
        if (breach) reasonParts.push(`price breached (${breach})`);
        if (lowLiq) reasonParts.push('pool quoteReserve below minRealQuote');
        if (expired) reasonParts.push('position expired');

        const { lpEscrow } = deriveBandEscrows(posPubkey);
        const lpEscrowInfo = await ctx.connection.getAccountInfo(lpEscrow);
        let minBaseOut = 0n;
        let minQuoteOut = 0n;

        if (lpEscrowInfo) {
          const lpAmt = decodeSplTokenAmount(lpEscrowInfo.data);
          const lpToWithdraw = (lpAmt * BigInt(pos.withdrawBps)) / BPS_DENOMINATOR;
          if (lpToWithdraw <= 0n) {
            ctx.logger?.warn('Skipping exit_band: lp_to_withdraw is 0', { position: posKey });
            continue;
          }
          if (pool.lpSupply > lpToWithdraw) {
            const slippageBps = Math.min(Math.max(pos.maxCostBps, 50), 500);
            const wdQuote = quoteWithdraw(
              {
                baseReserve: pool.baseReserve,
                quoteReserve: pool.quoteReserve,
                lpSupply: pool.lpSupply,
              },
              lpToWithdraw,
              slippageBps,
            );
            minBaseOut = wdQuote.minBaseOut;
            minQuoteOut = wdQuote.minQuoteOut;
          }
        }

        const tx = buildExitBandTx({
          keeper: keeperPubkey,
          position: posPubkey,
          pool: pos.pool,
          baseMint: pos.baseMint,
          quoteMint: pos.quoteMint,
          poolCreator: pool.creator,
          protocolFeeRecipient: ammConfig.protocolFeeRecipient,
          lpMint: pool.lpMint,
          poolBaseTokenAccount: pool.poolBaseTokenAccount,
          poolQuoteTokenAccount: pool.poolQuoteTokenAccount,
          minBaseOut,
          minQuoteOut,
        });

        const executed = await dispatchBandTx(ctx, tx, {
          kind: 'exit_band',
          pool: poolKey,
          position: posKey,
          reason: reasonParts.join('; '),
          dryRun: ctx.dryRun,
        });
        bandActions.push(executed);
        continue;
      }

      // 2. Evaluate enter_band (status == 0 || status == 2)
      if (bandConfig.paused || !pos.active) {
        continue;
      }
      if (pos.status !== 0 && pos.status !== 2) {
        continue;
      }
      if (ctx.nowTs >= pos.expiresAt) {
        continue;
      }
      if (
        pool.quoteReserve < bandConfig.minRealQuote ||
        pool.baseReserve <= 0n ||
        pool.quoteReserve <= 0n ||
        pool.lpSupply <= 0n
      ) {
        continue;
      }

      if (pos.lastActionAt > 0n) {
        const gap =
          pos.minGapSecs > bandConfig.minGapSecs ? pos.minGapSecs : bandConfig.minGapSecs;
        if (ctx.nowTs < pos.lastActionAt + gap) {
          continue;
        }
      }

      const dayCutoff = ctx.nowTs > DAY_SECS ? ctx.nowTs - DAY_SECS : 0n;
      const recentReentries = pos.reentryTimes.filter((ts) => ts > dayCutoff).length;
      if (recentReentries >= pos.maxReentriesPerDay) {
        continue;
      }

      if (pos.status === 2) {
        const inZone = isInReentryZone(
          { base: pool.baseReserve, quote: pool.quoteReserve },
          { base: pos.centreBase, quote: pos.centreQuote },
          {
            lowerBps: pos.lowerBps,
            upperBps: pos.upperBps,
            hysteresisBps: pos.hysteresisBps,
          },
        );
        if (!inZone) {
          continue;
        }
      }

      const remBudget = pos.feeBudget >= pos.feePaid ? pos.feeBudget - pos.feePaid : 0n;
      const minBudgetNeeded =
        bandConfig.feeEntryLamports +
        bandConfig.feeExitLamports +
        bandConfig.closeRewardLamports;
      if (remBudget < minBudgetNeeded) {
        continue;
      }

      const authPda = deriveBandAuthPda(posPubkey);
      const authInfo = await ctx.connection.getAccountInfo(authPda);
      if (authInfo) {
        const authLamports = BigInt(authInfo.lamports);
        const minAuthRequired =
          rentMin0 +
          bandConfig.feeEntryLamports +
          bandConfig.feeExitLamports +
          bandConfig.closeRewardLamports;
        if (authLamports < minAuthRequired) {
          continue;
        }
      }

      const tx = buildEnterBandTx({
        keeper: keeperPubkey,
        position: posPubkey,
        pool: pos.pool,
        baseMint: pos.baseMint,
        quoteMint: pos.quoteMint,
        poolCreator: pool.creator,
        protocolFeeRecipient: ammConfig.protocolFeeRecipient,
        lpMint: pool.lpMint,
        poolBaseTokenAccount: pool.poolBaseTokenAccount,
        poolQuoteTokenAccount: pool.poolQuoteTokenAccount,
        minLpOut: 1n,
      });

      const reason =
        pos.status === 0 ? 'initial entry from waiting status' : 're-entry inside hysteresis zone';

      const executed = await dispatchBandTx(ctx, tx, {
        kind: 'enter_band',
        pool: poolKey,
        position: posKey,
        reason,
        dryRun: ctx.dryRun,
      });
      bandActions.push(executed);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.logger?.error('Error evaluating/executing Band position', {
        position: posKey,
        pool: poolKey,
        error: message,
      });
      errors.push({
        scope: 'band_position',
        target: posKey,
        message,
      });
    }
  }

  return { observationsRecorded, bandActions, errors };
}
