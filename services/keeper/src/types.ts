import type { Connection, Keypair, PublicKey, Transaction } from '@solana/web3.js';

export interface KeeperLogger {
  info: (msg: string, meta?: Record<string, unknown>) => void;
  warn: (msg: string, meta?: Record<string, unknown>) => void;
  error: (msg: string, meta?: Record<string, unknown>) => void;
  debug?: (msg: string, meta?: Record<string, unknown>) => void;
}

export type SendTransactionFn = (
  connection: Connection,
  tx: Transaction,
  signer: Keypair,
) => Promise<string>;

export interface KeeperCycleOptions {
  connection: Connection;
  keeper: Keypair | null;
  dryRun?: boolean;
  nowTs?: number;
  obsStaleSecs?: number;
  logger?: KeeperLogger;
  sendTransaction?: SendTransactionFn;
}

export type BandActionKind = 'record_observation' | 'enter_band' | 'exit_band';

export interface PlannedBandAction {
  kind: BandActionKind;
  pool: string;
  position?: string;
  reason: string;
  dryRun: boolean;
  signature?: string;
  tx: Transaction;
}

export interface PlannedDcaAction {
  kind: 'execute_slice';
  plan: string;
  pool: string;
  side: 0 | 1;
  sliceIn: string;
  minOutGuard: string;
  reason: string;
  dryRun: boolean;
  signature?: string;
  tx: Transaction;
}

export interface KeeperCycleError {
  scope: 'cycle' | 'band_config' | 'band_obs' | 'band_position' | 'dca_config' | 'dca_plan';
  target?: string;
  message: string;
}

export interface KeeperCycleResult {
  timestamp: number;
  dryRun: boolean;
  observationsRecorded: PlannedBandAction[];
  bandActions: PlannedBandAction[];
  dcaActions: PlannedDcaAction[];
  errors: KeeperCycleError[];
}

export interface KeeperRuntimeConfig {
  rpcUrl: string;
  keypairPath: string;
  dryRun: boolean;
  intervalMs: number;
  obsStaleSecs: number;
}

export interface DecodedAmmGlobalConfig {
  admin: PublicKey;
  protocolFeeRecipient: PublicKey;
  lpFeeBps: number;
  protocolFeeBps: number;
  creatorFeeBps: number;
}

export interface DecodedPool {
  index: number;
  creator: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  lpMint: PublicKey;
  poolBaseTokenAccount: PublicKey;
  poolQuoteTokenAccount: PublicKey;
  baseReserve: bigint;
  quoteReserve: bigint;
  lpSupply: bigint;
  createdAt: bigint;
}

export interface DecodedBandConfig {
  admin: PublicKey;
  keeper: PublicKey;
  treasury: PublicKey;
  paused: boolean;
  minPositionLamports: bigint;
  maxPositionLamports: bigint;
  maxOwnerLamports: bigint;
  maxTotalLamports: bigint;
  totalOpenLamports: bigint;
  minRealQuote: bigint;
  minGapSecs: bigint;
  maxLifetimeSecs: bigint;
  feeEntryLamports: bigint;
  feeExitLamports: bigint;
  closeRewardLamports: bigint;
  protocolFeeBps: number;
}

export interface DecodedObsEntry {
  ts: bigint;
  baseReserve: bigint;
  quoteReserve: bigint;
}

export interface DecodedBandObs {
  pool: PublicKey;
  count: number;
  head: number;
  entries: DecodedObsEntry[];
}

export interface DecodedBandPosition {
  owner: PublicKey;
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  lpMint: PublicKey;
  nonce: bigint;
  status: number;
  active: boolean;
  depositLamports: bigint;
  lowerBps: number;
  upperBps: number;
  hysteresisBps: number;
  trailing: boolean;
  withdrawBps: number;
  waitMode: number;
  minGapSecs: bigint;
  maxReentriesPerDay: number;
  maxCostBps: number;
  centreBase: bigint;
  centreQuote: bigint;
  feeBudget: bigint;
  feePaid: bigint;
  reentries: number;
  exits: number;
  lastActionAt: bigint;
  reentryTimes: bigint[];
  createdAt: bigint;
  expiresAt: bigint;
}

export interface DecodedDcaConfig {
  admin: PublicKey;
  keeper: PublicKey;
  treasury: PublicKey;
  paused: boolean;
  minIntervalSecs: bigint;
  maxDurationSecs: bigint;
  keeperFeeLamports: bigint;
  protocolFeeBps: number;
  minFillLamports: bigint;
  maxFillLamports: bigint;
  maxPlanLamports: bigint;
  maxOwnerLamports: bigint;
  maxTotalLamports: bigint;
  totalOpenLamports: bigint;
}

export interface DecodedDcaPlan {
  owner: PublicKey;
  pool: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  nonce: bigint;
  side: number;
  totalIn: bigint;
  spentIn: bigint;
  receivedOut: bigint;
  notionalLamports: bigint;
  fillsTotal: number;
  fillsDone: number;
  intervalSecs: bigint;
  startAt: bigint;
  nextFillAt: bigint;
  expiresAt: bigint;
  maxCostBps: number;
  limitNum: bigint;
  limitDen: bigint;
  keeperFeeBudget: bigint;
  keeperFeePaid: bigint;
  status: number;
  createdAt: bigint;
  closedAt: bigint;
}
