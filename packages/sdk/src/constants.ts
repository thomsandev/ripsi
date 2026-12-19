import { PublicKey, SystemProgram } from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID as SPL_ASSOCIATED_TOKEN_PROGRAM_ID,
  NATIVE_MINT as SPL_NATIVE_MINT,
  TOKEN_PROGRAM_ID as SPL_TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import type { Idl } from '@coral-xyz/anchor';

import juiceAmmIdl from './idl/juice_amm.json';
import juiceLockIdl from './idl/juice_lock.json';
import juiceStakingIdl from './idl/juice_staking.json';
import juiceBandIdl from './idl/juice_band.json';
import juiceDcaIdl from './idl/juice_dca.json';

export const PROGRAM_IDS = {
  juiceAmm: new PublicKey('Ckh8C5uJmWSKBBVz2Udpku2g1zfwzV9BFen9brEKuxTP'),
  juiceLock: new PublicKey('EZusC8hSyH6Hvf7jaLVpHsN6hnwHm4xpZzDuCds7ZrXt'),
  juiceStaking: new PublicKey('JD1o1bMo1LqzRoLXiu4V6qkvFBZA3RiRadCXs81SkVvp'),
  juiceBand: new PublicKey('sxkZZiVbkvX92BeANWR1Awng3WQG1wbSuJtgiVS4Zhb'),
  juiceDca: new PublicKey('8P3uvBSZssRzUzwpZzKiPkSgVT5iZRaFZeb1mHhQmm3c'),
} as const;

export const IDLS = {
  juiceAmm: juiceAmmIdl as unknown as Idl,
  juiceLock: juiceLockIdl as unknown as Idl,
  juiceStaking: juiceStakingIdl as unknown as Idl,
  juiceBand: juiceBandIdl as unknown as Idl,
  juiceDca: juiceDcaIdl as unknown as Idl,
} as const;

export const BPS_DENOMINATOR = 10_000n;
export const MINIMUM_LIQUIDITY = 100n;
export const STAKING_PRECISION = 10n ** 12n;

export const DEVNET_LOCK_DURATIONS = [420, 1_800, 5_400, 10_800, 21_900] as const;
export const MAINNET_LOCK_DURATIONS = [604_800, 2_592_000, 7_776_000, 15_552_000, 31_536_000] as const;

export interface LockTierInfo {
  tier: number;
  label: string;
  devnetLabel: string;
  mainnetLabel: string;
  devnetSeconds: number | null;
  mainnetSeconds: number | null;
  days: number | null;
  forever: boolean;
}

export const LOCK_TIERS: readonly LockTierInfo[] = [
  {
    tier: 0,
    label: '7 min',
    devnetLabel: '7 min',
    mainnetLabel: '1 week',
    devnetSeconds: DEVNET_LOCK_DURATIONS[0],
    mainnetSeconds: MAINNET_LOCK_DURATIONS[0],
    days: 7,
    forever: false,
  },
  {
    tier: 1,
    label: '30 min',
    devnetLabel: '30 min',
    mainnetLabel: '1 month',
    devnetSeconds: DEVNET_LOCK_DURATIONS[1],
    mainnetSeconds: MAINNET_LOCK_DURATIONS[1],
    days: 30,
    forever: false,
  },
  {
    tier: 2,
    label: '90 min',
    devnetLabel: '90 min',
    mainnetLabel: '3 months',
    devnetSeconds: DEVNET_LOCK_DURATIONS[2],
    mainnetSeconds: MAINNET_LOCK_DURATIONS[2],
    days: 90,
    forever: false,
  },
  {
    tier: 3,
    label: '180 min',
    devnetLabel: '180 min',
    mainnetLabel: '6 months',
    devnetSeconds: DEVNET_LOCK_DURATIONS[3],
    mainnetSeconds: MAINNET_LOCK_DURATIONS[3],
    days: 180,
    forever: false,
  },
  {
    tier: 4,
    label: '365 min',
    devnetLabel: '365 min',
    mainnetLabel: '1 year',
    devnetSeconds: DEVNET_LOCK_DURATIONS[4],
    mainnetSeconds: MAINNET_LOCK_DURATIONS[4],
    days: 365,
    forever: false,
  },
  {
    tier: 5,
    label: 'Forever',
    devnetLabel: 'Forever',
    mainnetLabel: 'Forever',
    devnetSeconds: null,
    mainnetSeconds: null,
    days: null,
    forever: true,
  },
] as const;

export const FOREVER_TIMESTAMP = (1n << 63n) - 1n; // i64::MAX = 9223372036854775807n
export const MAX_FEE_LAMPORTS = 50_000_000n;

export const NATIVE_MINT = SPL_NATIVE_MINT;
export const TOKEN_PROGRAM_ID = SPL_TOKEN_PROGRAM_ID;
export const ASSOCIATED_TOKEN_PROGRAM_ID = SPL_ASSOCIATED_TOKEN_PROGRAM_ID;
export const SYSTEM_PROGRAM_ID = SystemProgram.programId;
