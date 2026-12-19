import { describe, expect, it } from 'vitest';
import { Keypair, PublicKey } from '@solana/web3.js';
import {
  PROGRAM_IDS,
  deriveAmmConfigPda,
  deriveBandAuthPda,
  deriveBandConfigPda,
  deriveBandEscrows,
  deriveBandObsPda,
  deriveBandOwnerStatsPda,
  deriveBandPositionPda,
  deriveDcaAuthPda,
  deriveDcaConfigPda,
  deriveDcaInputEscrowPda,
  deriveDcaOutEscrowPda,
  deriveDcaOwnerStatsPda,
  deriveDcaPlanPda,
  deriveLockConfigPda,
  deriveLockRecordPda,
  deriveLockVaultPda,
  deriveLpMintPda,
  derivePoolPda,
  deriveRewardVaultPda,
  deriveStakeConfigPda,
  deriveStakePoolPda,
  deriveStakeVaultPda,
  deriveUserStakePda,
} from '../index.js';

const enc = (s: string) => new TextEncoder().encode(s);
const u16Le = (n: number) => {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, true);
  return b;
};
const u64Le = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
};

describe('PDA derivations', () => {
  const owner = Keypair.generate().publicKey;
  const baseMint = Keypair.generate().publicKey;
  const quoteMint = Keypair.generate().publicKey;
  const rewardMint = Keypair.generate().publicKey;

  it('derives juice_amm PDAs matching Rust seeds', () => {
    const [expectedCfg] = PublicKey.findProgramAddressSync(
      [enc('global_config')],
      PROGRAM_IDS.juiceAmm,
    );
    expect(deriveAmmConfigPda().equals(expectedCfg)).toBe(true);

    const index = 42;
    const [expectedPool] = PublicKey.findProgramAddressSync(
      [enc('pool'), u16Le(index), owner.toBytes(), baseMint.toBytes(), quoteMint.toBytes()],
      PROGRAM_IDS.juiceAmm,
    );
    const pool = derivePoolPda(index, owner, baseMint, quoteMint);
    expect(pool.equals(expectedPool)).toBe(true);

    const [expectedLpMint] = PublicKey.findProgramAddressSync(
      [enc('pool_lp_mint'), pool.toBytes()],
      PROGRAM_IDS.juiceAmm,
    );
    expect(deriveLpMintPda(pool).equals(expectedLpMint)).toBe(true);

    expect(derivePoolPda(0, owner, baseMint, quoteMint).equals(pool)).toBe(false);
  });

  it('derives juice_lock PDAs matching Rust seeds', () => {
    const lpMint = Keypair.generate().publicKey;
    const nonce = 123456789n;

    const [expectedCfg] = PublicKey.findProgramAddressSync(
      [enc('lock_config')],
      PROGRAM_IDS.juiceLock,
    );
    expect(deriveLockConfigPda().equals(expectedCfg)).toBe(true);

    const [expectedRecord] = PublicKey.findProgramAddressSync(
      [enc('lock'), owner.toBytes(), lpMint.toBytes(), u64Le(nonce)],
      PROGRAM_IDS.juiceLock,
    );
    const record = deriveLockRecordPda(owner, lpMint, nonce);
    expect(record.equals(expectedRecord)).toBe(true);

    const [expectedVault] = PublicKey.findProgramAddressSync(
      [enc('vault'), record.toBytes()],
      PROGRAM_IDS.juiceLock,
    );
    expect(deriveLockVaultPda(record).equals(expectedVault)).toBe(true);
  });

  it('derives juice_staking PDAs matching Rust seeds', () => {
    const [expectedCfg] = PublicKey.findProgramAddressSync(
      [enc('stake_config')],
      PROGRAM_IDS.juiceStaking,
    );
    expect(deriveStakeConfigPda().equals(expectedCfg)).toBe(true);

    const index = 7;
    const [expectedPool] = PublicKey.findProgramAddressSync(
      [enc('stake_pool'), baseMint.toBytes(), rewardMint.toBytes(), u16Le(index)],
      PROGRAM_IDS.juiceStaking,
    );
    const stakePool = deriveStakePoolPda(baseMint, rewardMint, index);
    expect(stakePool.equals(expectedPool)).toBe(true);

    const [expectedStakeVault] = PublicKey.findProgramAddressSync(
      [enc('stake_vault'), stakePool.toBytes()],
      PROGRAM_IDS.juiceStaking,
    );
    const [expectedRewardVault] = PublicKey.findProgramAddressSync(
      [enc('reward_vault'), stakePool.toBytes()],
      PROGRAM_IDS.juiceStaking,
    );
    const [expectedUserStake] = PublicKey.findProgramAddressSync(
      [enc('user_stake'), stakePool.toBytes(), owner.toBytes()],
      PROGRAM_IDS.juiceStaking,
    );

    expect(deriveStakeVaultPda(stakePool).equals(expectedStakeVault)).toBe(true);
    expect(deriveRewardVaultPda(stakePool).equals(expectedRewardVault)).toBe(true);
    expect(deriveUserStakePda(stakePool, owner).equals(expectedUserStake)).toBe(true);
  });

  it('derives juice_band PDAs matching Rust seeds', () => {
    const pool = Keypair.generate().publicKey;
    const nonce = 99n;

    const [expectedCfg] = PublicKey.findProgramAddressSync(
      [enc('band_config')],
      PROGRAM_IDS.juiceBand,
    );
    expect(deriveBandConfigPda().equals(expectedCfg)).toBe(true);

    const [expectedPos] = PublicKey.findProgramAddressSync(
      [enc('band'), owner.toBytes(), u64Le(nonce)],
      PROGRAM_IDS.juiceBand,
    );
    const pos = deriveBandPositionPda(owner, nonce);
    expect(pos.equals(expectedPos)).toBe(true);

    const [expectedAuth] = PublicKey.findProgramAddressSync(
      [enc('auth'), pos.toBytes()],
      PROGRAM_IDS.juiceBand,
    );
    const [expectedBase] = PublicKey.findProgramAddressSync(
      [enc('base'), pos.toBytes()],
      PROGRAM_IDS.juiceBand,
    );
    const [expectedQuote] = PublicKey.findProgramAddressSync(
      [enc('quote'), pos.toBytes()],
      PROGRAM_IDS.juiceBand,
    );
    const [expectedLp] = PublicKey.findProgramAddressSync(
      [enc('lp'), pos.toBytes()],
      PROGRAM_IDS.juiceBand,
    );
    const [expectedObs] = PublicKey.findProgramAddressSync(
      [enc('obs'), pool.toBytes()],
      PROGRAM_IDS.juiceBand,
    );
    const [expectedOwnerStats] = PublicKey.findProgramAddressSync(
      [enc('owner'), owner.toBytes()],
      PROGRAM_IDS.juiceBand,
    );

    expect(deriveBandAuthPda(pos).equals(expectedAuth)).toBe(true);
    const escrows = deriveBandEscrows(pos);
    expect(escrows.baseEscrow.equals(expectedBase)).toBe(true);
    expect(escrows.quoteEscrow.equals(expectedQuote)).toBe(true);
    expect(escrows.lpEscrow.equals(expectedLp)).toBe(true);
    expect(deriveBandObsPda(pool).equals(expectedObs)).toBe(true);
    expect(deriveBandOwnerStatsPda(owner).equals(expectedOwnerStats)).toBe(true);
  });

  it('derives juice_dca PDAs matching Rust seeds', () => {
    const nonce = 555n;

    const [expectedCfg] = PublicKey.findProgramAddressSync(
      [enc('dca_config')],
      PROGRAM_IDS.juiceDca,
    );
    expect(deriveDcaConfigPda().equals(expectedCfg)).toBe(true);

    const [expectedPlan] = PublicKey.findProgramAddressSync(
      [enc('dca'), owner.toBytes(), u64Le(nonce)],
      PROGRAM_IDS.juiceDca,
    );
    const plan = deriveDcaPlanPda(owner, nonce);
    expect(plan.equals(expectedPlan)).toBe(true);

    const [expectedAuth] = PublicKey.findProgramAddressSync(
      [enc('dca_auth'), plan.toBytes()],
      PROGRAM_IDS.juiceDca,
    );
    const [expectedIn] = PublicKey.findProgramAddressSync(
      [enc('dca_in'), plan.toBytes()],
      PROGRAM_IDS.juiceDca,
    );
    const [expectedOut] = PublicKey.findProgramAddressSync(
      [enc('dca_out'), plan.toBytes()],
      PROGRAM_IDS.juiceDca,
    );
    const [expectedOwnerStats] = PublicKey.findProgramAddressSync(
      [enc('dca_owner'), owner.toBytes()],
      PROGRAM_IDS.juiceDca,
    );

    expect(deriveDcaAuthPda(plan).equals(expectedAuth)).toBe(true);
    expect(deriveDcaInputEscrowPda(plan).equals(expectedIn)).toBe(true);
    expect(deriveDcaOutEscrowPda(plan).equals(expectedOut)).toBe(true);
    expect(deriveDcaOwnerStatsPda(owner).equals(expectedOwnerStats)).toBe(true);
  });

  it('rejects out-of-range u16/u64 PDA arguments', () => {
    expect(() => derivePoolPda(-1, owner, baseMint, quoteMint)).toThrow();
    expect(() => derivePoolPda(65536, owner, baseMint, quoteMint)).toThrow();
    expect(() => deriveLockRecordPda(owner, baseMint, -1n)).toThrow();
  });
});
