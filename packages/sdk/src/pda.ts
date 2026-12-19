import { PublicKey } from '@solana/web3.js';
import { PROGRAM_IDS } from './constants.js';

const encoder = new TextEncoder();

function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

function u16LeBytes(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new RangeError(`u16 out of range: ${value}`);
  }
  const buf = new Uint8Array(2);
  new DataView(buf.buffer).setUint16(0, value, true);
  return buf;
}

function u64LeBytes(value: bigint | number): Uint8Array {
  const bn = typeof value === 'bigint' ? value : BigInt(value);
  if (bn < 0n || bn > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError(`u64 out of range: ${value}`);
  }
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setBigUint64(0, bn, true);
  return buf;
}

function findPda(seeds: Uint8Array[], programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(seeds, programId)[0];
}

// ---------------------------------------------------------------------------
// juice_amm PDAs
// ---------------------------------------------------------------------------

export function deriveAmmConfigPda(programId: PublicKey = PROGRAM_IDS.juiceAmm): PublicKey {
  return findPda([utf8('global_config')], programId);
}

export function derivePoolPda(
  index: number,
  creator: PublicKey,
  baseMint: PublicKey,
  quoteMint: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceAmm,
): PublicKey {
  return findPda(
    [utf8('pool'), u16LeBytes(index), creator.toBytes(), baseMint.toBytes(), quoteMint.toBytes()],
    programId,
  );
}

export function deriveLpMintPda(
  pool: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceAmm,
): PublicKey {
  return findPda([utf8('pool_lp_mint'), pool.toBytes()], programId);
}

// ---------------------------------------------------------------------------
// juice_lock PDAs
// ---------------------------------------------------------------------------

export function deriveLockConfigPda(programId: PublicKey = PROGRAM_IDS.juiceLock): PublicKey {
  return findPda([utf8('lock_config')], programId);
}

export function deriveLockRecordPda(
  owner: PublicKey,
  lpMint: PublicKey,
  nonce: bigint | number,
  programId: PublicKey = PROGRAM_IDS.juiceLock,
): PublicKey {
  return findPda(
    [utf8('lock'), owner.toBytes(), lpMint.toBytes(), u64LeBytes(nonce)],
    programId,
  );
}

export function deriveLockVaultPda(
  lockRecord: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceLock,
): PublicKey {
  return findPda([utf8('vault'), lockRecord.toBytes()], programId);
}

// ---------------------------------------------------------------------------
// juice_staking PDAs
// ---------------------------------------------------------------------------

export function deriveStakeConfigPda(programId: PublicKey = PROGRAM_IDS.juiceStaking): PublicKey {
  return findPda([utf8('stake_config')], programId);
}

export function deriveStakePoolPda(
  stakeMint: PublicKey,
  rewardMint: PublicKey,
  index: number,
  programId: PublicKey = PROGRAM_IDS.juiceStaking,
): PublicKey {
  return findPda(
    [utf8('stake_pool'), stakeMint.toBytes(), rewardMint.toBytes(), u16LeBytes(index)],
    programId,
  );
}

export function deriveStakeVaultPda(
  stakePool: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceStaking,
): PublicKey {
  return findPda([utf8('stake_vault'), stakePool.toBytes()], programId);
}

export function deriveRewardVaultPda(
  stakePool: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceStaking,
): PublicKey {
  return findPda([utf8('reward_vault'), stakePool.toBytes()], programId);
}

export function deriveUserStakePda(
  stakePool: PublicKey,
  owner: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceStaking,
): PublicKey {
  return findPda([utf8('user_stake'), stakePool.toBytes(), owner.toBytes()], programId);
}

// ---------------------------------------------------------------------------
// juice_band PDAs
// ---------------------------------------------------------------------------

export function deriveBandConfigPda(programId: PublicKey = PROGRAM_IDS.juiceBand): PublicKey {
  return findPda([utf8('band_config')], programId);
}

export function deriveBandPositionPda(
  owner: PublicKey,
  nonce: bigint | number,
  programId: PublicKey = PROGRAM_IDS.juiceBand,
): PublicKey {
  return findPda([utf8('band'), owner.toBytes(), u64LeBytes(nonce)], programId);
}

export function deriveBandAuthPda(
  position: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceBand,
): PublicKey {
  return findPda([utf8('auth'), position.toBytes()], programId);
}

export interface BandEscrows {
  baseEscrow: PublicKey;
  quoteEscrow: PublicKey;
  lpEscrow: PublicKey;
}

export function deriveBandEscrows(
  position: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceBand,
): BandEscrows {
  return {
    baseEscrow: findPda([utf8('base'), position.toBytes()], programId),
    quoteEscrow: findPda([utf8('quote'), position.toBytes()], programId),
    lpEscrow: findPda([utf8('lp'), position.toBytes()], programId),
  };
}

export function deriveBandObsPda(
  pool: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceBand,
): PublicKey {
  return findPda([utf8('obs'), pool.toBytes()], programId);
}

export function deriveBandOwnerStatsPda(
  owner: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceBand,
): PublicKey {
  return findPda([utf8('owner'), owner.toBytes()], programId);
}

// ---------------------------------------------------------------------------
// juice_dca PDAs
// ---------------------------------------------------------------------------

export function deriveDcaConfigPda(programId: PublicKey = PROGRAM_IDS.juiceDca): PublicKey {
  return findPda([utf8('dca_config')], programId);
}

export function deriveDcaPlanPda(
  owner: PublicKey,
  nonce: bigint | number,
  programId: PublicKey = PROGRAM_IDS.juiceDca,
): PublicKey {
  return findPda([utf8('dca'), owner.toBytes(), u64LeBytes(nonce)], programId);
}

export function deriveDcaAuthPda(
  plan: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceDca,
): PublicKey {
  return findPda([utf8('dca_auth'), plan.toBytes()], programId);
}

export function deriveDcaInputEscrowPda(
  plan: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceDca,
): PublicKey {
  return findPda([utf8('dca_in'), plan.toBytes()], programId);
}

export function deriveDcaOutEscrowPda(
  plan: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceDca,
): PublicKey {
  return findPda([utf8('dca_out'), plan.toBytes()], programId);
}

export function deriveDcaOwnerStatsPda(
  owner: PublicKey,
  programId: PublicKey = PROGRAM_IDS.juiceDca,
): PublicKey {
  return findPda([utf8('dca_owner'), owner.toBytes()], programId);
}
