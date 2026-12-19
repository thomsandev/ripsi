import {
  ACCOUNT_CODERS,
  BPS_DENOMINATOR,
  PROGRAM_IDS,
  buildExecuteDcaSliceTx,
  ceilDiv,
  computeDcaSliceAmount,
  deriveAmmConfigPda,
  deriveDcaConfigPda,
  deriveDcaInputEscrowPda,
  quoteBuyExactQuoteIn,
  quoteSell,
} from '@juice-clone/sdk';
import type { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js';
import {
  decodeAmmGlobalConfig,
  decodeDcaConfig,
  decodeDcaPlan,
  decodePool,
  decodeSplTokenAmount,
} from './codec.js';
import type {
  DecodedAmmGlobalConfig,
  DecodedDcaConfig,
  DecodedDcaPlan,
  DecodedPool,
  KeeperCycleError,
  KeeperLogger,
  PlannedDcaAction,
  SendTransactionFn,
} from './types.js';

export interface DcaPassContext {
  connection: Connection;
  keeper: Keypair | null;
  dryRun: boolean;
  nowTs: bigint;
  logger?: KeeperLogger;
  sendTransaction: SendTransactionFn;
  poolCache: Map<string, DecodedPool | null>;
}

export interface DcaPassOutput {
  dcaActions: PlannedDcaAction[];
  errors: KeeperCycleError[];
}

async function getPoolCached(
  ctx: DcaPassContext,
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

async function dispatchDcaTx(
  ctx: DcaPassContext,
  tx: Transaction,
  action: Omit<PlannedDcaAction, 'tx' | 'signature'>,
): Promise<PlannedDcaAction> {
  if (ctx.dryRun) {
    ctx.logger?.info('[DRY_RUN] Planned DCA action: execute_slice', {
      plan: action.plan,
      pool: action.pool,
      side: action.side,
      sliceIn: action.sliceIn,
      minOutGuard: action.minOutGuard,
    });
    return { ...action, tx };
  }
  if (!ctx.keeper) {
    throw new Error('Keeper signer is required when dryRun=false');
  }
  const signature = await ctx.sendTransaction(ctx.connection, tx, ctx.keeper);
  ctx.poolCache.delete(action.pool);
  ctx.logger?.info('Executed DCA slice', {
    plan: action.plan,
    pool: action.pool,
    side: action.side,
    sliceIn: action.sliceIn,
    minOutGuard: action.minOutGuard,
    signature,
  });
  return { ...action, signature, tx };
}

export async function runDcaPass(ctx: DcaPassContext): Promise<DcaPassOutput> {
  const dcaActions: PlannedDcaAction[] = [];
  const errors: KeeperCycleError[] = [];

  let dcaConfig: DecodedDcaConfig;
  let ammConfig: DecodedAmmGlobalConfig;

  try {
    const [dcaCfgInfo, ammCfgInfo] = await Promise.all([
      ctx.connection.getAccountInfo(deriveDcaConfigPda()),
      ctx.connection.getAccountInfo(deriveAmmConfigPda()),
    ]);

    if (!dcaCfgInfo) {
      ctx.logger?.debug?.('DcaConfig account not initialized; skipping DCA pass');
      return { dcaActions, errors };
    }
    if (!ammCfgInfo) {
      errors.push({
        scope: 'dca_config',
        message: 'AMM GlobalConfig account missing; cannot run DCA pass',
      });
      return { dcaActions, errors };
    }
    dcaConfig = decodeDcaConfig(dcaCfgInfo.data);
    ammConfig = decodeAmmGlobalConfig(ammCfgInfo.data);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.logger?.error('Failed to load DcaConfig / AmmGlobalConfig', { error: message });
    errors.push({ scope: 'dca_config', message });
    return { dcaActions, errors };
  }

  if (dcaConfig.paused) {
    ctx.logger?.debug?.('DCA program is paused; skipping DCA pass');
    return { dcaActions, errors };
  }

  const keeperPubkey = ctx.keeper?.publicKey ?? dcaConfig.keeper;
  if (ctx.keeper && !ctx.keeper.publicKey.equals(dcaConfig.keeper)) {
    ctx.logger?.warn('Active keeper signer does not match dcaConfig.keeper', {
      signer: ctx.keeper.publicKey.toBase58(),
      configuredKeeper: dcaConfig.keeper.toBase58(),
    });
  }

  let planAccounts: ReadonlyArray<{ pubkey: PublicKey; account: { data: Uint8Array | Buffer } }>;
  try {
    planAccounts = await ctx.connection.getProgramAccounts(PROGRAM_IDS.juiceDca, {
      filters: [{ memcmp: ACCOUNT_CODERS.juiceDca.memcmp('DcaPlan') }],
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    ctx.logger?.error('Failed to scan juice_dca DcaPlan accounts', { error: message });
    errors.push({ scope: 'dca_config', message });
    return { dcaActions, errors };
  }

  const decodedPlans: Array<{ pubkey: PublicKey; data: DecodedDcaPlan }> = [];
  for (const item of planAccounts) {
    try {
      decodedPlans.push({
        pubkey: item.pubkey,
        data: decodeDcaPlan(item.account.data),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.logger?.error('Failed to decode DcaPlan', {
        plan: item.pubkey.toBase58(),
        error: message,
      });
      errors.push({
        scope: 'dca_plan',
        target: item.pubkey.toBase58(),
        message,
      });
    }
  }

  const feeCfg = {
    lpFeeBps: ammConfig.lpFeeBps,
    protocolFeeBps: ammConfig.protocolFeeBps,
    creatorFeeBps: ammConfig.creatorFeeBps,
  };

  for (const { pubkey: planPubkey, data: plan } of decodedPlans) {
    const planKey = planPubkey.toBase58();
    const poolKey = plan.pool.toBase58();

    try {
      if (plan.status !== 0) {
        continue;
      }
      if (plan.fillsDone >= plan.fillsTotal) {
        continue;
      }
      if (ctx.nowTs < plan.nextFillAt || ctx.nowTs > plan.expiresAt) {
        continue;
      }
      if (plan.side !== 0 && plan.side !== 1) {
        errors.push({
          scope: 'dca_plan',
          target: planKey,
          message: `Invalid DCA side ${plan.side}`,
        });
        continue;
      }

      const pool = await getPoolCached(ctx, plan.pool);
      if (!pool) {
        errors.push({
          scope: 'dca_plan',
          target: planKey,
          message: `Pool ${poolKey} not found for DCA plan ${planKey}`,
        });
        continue;
      }

      if (pool.baseReserve <= 0n || pool.quoteReserve <= 0n) {
        continue;
      }
      if (plan.side === 0 && pool.baseReserve <= 1n) {
        continue;
      }

      // Optional price limit check (1:1 with programs/juice_dca/src/lib.rs)
      if (plan.limitNum > 0n && plan.limitDen > 0n) {
        const lhs = pool.quoteReserve * plan.limitDen;
        const rhs = plan.limitNum * pool.baseReserve;
        if (plan.side === 0 && lhs > rhs) {
          continue;
        }
        if (plan.side === 1 && lhs < rhs) {
          continue;
        }
      }

      const inputEscrowPda = deriveDcaInputEscrowPda(planPubkey);
      const inputEscrowInfo = await ctx.connection.getAccountInfo(inputEscrowPda);
      const remainingIn = inputEscrowInfo
        ? decodeSplTokenAmount(inputEscrowInfo.data)
        : plan.totalIn > plan.spentIn
          ? plan.totalIn - plan.spentIn
          : 0n;

      const sliceIn = computeDcaSliceAmount(remainingIn, plan.fillsTotal, plan.fillsDone);
      if (sliceIn <= 0n) {
        continue;
      }

      let minOutGuard = 1n;

      if (plan.side === 0) {
        const quote = quoteBuyExactQuoteIn(
          { baseReserve: pool.baseReserve, quoteReserve: pool.quoteReserve },
          feeCfg,
          sliceIn,
          0,
        );
        const spotQuote = (pool.quoteReserve * quote.baseAmountOut) / pool.baseReserve;
        if (spotQuote > 0n) {
          const overhead = quote.totalQuoteIn > spotQuote ? quote.totalQuoteIn - spotQuote : 0n;
          const costBps = ceilDiv(overhead * BPS_DENOMINATOR, spotQuote);
          if (costBps > BigInt(plan.maxCostBps)) {
            ctx.logger?.debug?.('Skipping DCA buy slice: costBps exceeds maxCostBps', {
              plan: planKey,
              costBps: costBps.toString(),
              maxCostBps: plan.maxCostBps,
            });
            continue;
          }
        }
        const guarded = (quote.baseAmountOut * 9_900n) / BPS_DENOMINATOR;
        minOutGuard = guarded > 1n ? guarded : 1n;
      } else {
        const quote = quoteSell(
          { baseReserve: pool.baseReserve, quoteReserve: pool.quoteReserve },
          feeCfg,
          sliceIn,
          0,
        );
        const spotQuote = (pool.quoteReserve * sliceIn) / pool.baseReserve;
        if (spotQuote > 0n) {
          const overhead = spotQuote > quote.userQuoteOut ? spotQuote - quote.userQuoteOut : 0n;
          const costBps = ceilDiv(overhead * BPS_DENOMINATOR, spotQuote);
          if (costBps > BigInt(plan.maxCostBps)) {
            ctx.logger?.debug?.('Skipping DCA sell slice: costBps exceeds maxCostBps', {
              plan: planKey,
              costBps: costBps.toString(),
              maxCostBps: plan.maxCostBps,
            });
            continue;
          }
        }
        const guarded = (quote.userQuoteOut * 9_900n) / BPS_DENOMINATOR;
        minOutGuard = guarded > 1n ? guarded : 1n;
      }

      const tx = buildExecuteDcaSliceTx({
        keeper: keeperPubkey,
        owner: plan.owner,
        plan: planPubkey,
        pool: plan.pool,
        baseMint: plan.baseMint,
        quoteMint: plan.quoteMint,
        side: plan.side as 0 | 1,
        poolCreator: pool.creator,
        protocolFeeRecipient: ammConfig.protocolFeeRecipient,
        minOutGuard,
        poolBaseTokenAccount: pool.poolBaseTokenAccount,
        poolQuoteTokenAccount: pool.poolQuoteTokenAccount,
      });

      const executed = await dispatchDcaTx(ctx, tx, {
        kind: 'execute_slice',
        plan: planKey,
        pool: poolKey,
        side: plan.side as 0 | 1,
        sliceIn: sliceIn.toString(),
        minOutGuard: minOutGuard.toString(),
        reason: `slice ${plan.fillsDone + 1}/${plan.fillsTotal} ready`,
        dryRun: ctx.dryRun,
      });
      dcaActions.push(executed);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.logger?.error('Error evaluating/executing DCA plan', {
        plan: planKey,
        pool: poolKey,
        error: message,
      });
      errors.push({
        scope: 'dca_plan',
        target: planKey,
        message,
      });
    }
  }

  return { dcaActions, errors };
}
