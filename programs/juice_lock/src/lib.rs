use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

declare_id!("EZusC8hSyH6Hvf7jaLVpHsN6hnwHm4xpZzDuCds7ZrXt");

pub const FOREVER_TIMESTAMP: i64 = i64::MAX;
pub const MAX_FEE_LAMPORTS: u64 = 50_000_000;

// Devnet/test durations (in seconds) matching juicepools.app config:
// 0: 7m (420s), 1: 30m (1800s), 2: 90m (5400s), 3: 180m (10800s), 4: 365m (21900s), 5: Forever
#[cfg(feature = "mainnet-durations")]
pub const TIER_DURATIONS: [i64; 5] = [604_800, 2_592_000, 7_776_000, 15_552_000, 31_536_000];
#[cfg(not(feature = "mainnet-durations"))]
pub const TIER_DURATIONS: [i64; 5] = [420, 1_800, 5_400, 10_800, 21_900];

#[program]
pub mod juice_lock {
    use super::*;

    pub fn initialize_config(ctx: Context<InitializeLockConfig>, fee_lamports: u64) -> Result<()> {
        require!(fee_lamports * 2 <= MAX_FEE_LAMPORTS, LockError::FeeOutOfRange);
        let cfg = &mut ctx.accounts.lock_config;
        cfg.admin = ctx.accounts.admin.key();
        cfg.treasury = ctx.accounts.treasury.key();
        cfg.fee_lamports = fee_lamports;
        cfg.bump = ctx.bumps.lock_config;
        Ok(())
    }

    pub fn lock(
        ctx: Context<LockLp>,
        tier: u8,
        amount: u64,
        nonce: u64,
        max_fee_lamports: u64,
        confirmed_forever: bool,
    ) -> Result<()> {
        require!(tier <= 5, LockError::InvalidTier);
        require!(tier != 5 || confirmed_forever, LockError::ForeverNotConfirmed);
        require!(amount > 0, LockError::ZeroAmount);
        let cfg = &ctx.accounts.lock_config;
        let effective_fee = if tier == 5 {
            cfg.fee_lamports.checked_mul(2).ok_or(LockError::MathOverflow)?
        } else {
            cfg.fee_lamports
        };
        require!(
            effective_fee <= max_fee_lamports && effective_fee <= MAX_FEE_LAMPORTS,
            LockError::FeeOutOfRange
        );

        if effective_fee > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.owner.to_account_info(),
                        to: ctx.accounts.treasury.to_account_info(),
                    },
                ),
                effective_fee,
            )?;
        }

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.owner_token.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
        )?;

        let now = Clock::get()?.unix_timestamp;
        let unlock_at = if tier == 5 {
            FOREVER_TIMESTAMP
        } else {
            now.checked_add(TIER_DURATIONS[tier as usize]).ok_or(LockError::MathOverflow)?
        };

        let record = &mut ctx.accounts.lock_record;
        record.owner = ctx.accounts.owner.key();
        record.pool = ctx.accounts.pool.key();
        record.lp_mint = ctx.accounts.lp_mint.key();
        record.vault = ctx.accounts.vault.key();
        record.amount = amount;
        record.nonce = nonce;
        record.tier = tier;
        record.locked_at = now;
        record.unlock_at = unlock_at;
        record.unlocked = false;
        record.bump = ctx.bumps.lock_record;
        record.vault_bump = ctx.bumps.vault;

        emit!(LockedEvent {
            record: record.key(),
            owner: record.owner,
            pool: record.pool,
            lp_mint: record.lp_mint,
            amount,
            tier,
            unlock_at,
        });

        Ok(())
    }

    pub fn extend(ctx: Context<ExtendLock>, new_tier: u8) -> Result<()> {
        require!(new_tier <= 5, LockError::InvalidTier);
        let cfg = &ctx.accounts.lock_config;
        let record = &mut ctx.accounts.lock_record;
        require!(!record.unlocked, LockError::AlreadyUnlocked);
        require!(record.unlock_at != FOREVER_TIMESTAMP, LockError::AlreadyForever);

        let now = Clock::get()?.unix_timestamp;
        let new_unlock_at = if new_tier == 5 {
            FOREVER_TIMESTAMP
        } else {
            now.checked_add(TIER_DURATIONS[new_tier as usize]).ok_or(LockError::MathOverflow)?
        };
        require!(new_unlock_at > record.unlock_at, LockError::CannotShortenLock);

        let effective_fee = if new_tier == 5 {
            cfg.fee_lamports.checked_mul(2).ok_or(LockError::MathOverflow)?
        } else {
            cfg.fee_lamports
        };
        require!(effective_fee <= MAX_FEE_LAMPORTS, LockError::FeeOutOfRange);

        if effective_fee > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.owner.to_account_info(),
                        to: ctx.accounts.treasury.to_account_info(),
                    },
                ),
                effective_fee,
            )?;
        }

        record.tier = new_tier;
        record.unlock_at = new_unlock_at;

        emit!(ExtendedEvent {
            record: record.key(),
            owner: record.owner,
            new_tier,
            new_unlock_at,
        });

        Ok(())
    }

    pub fn unlock(ctx: Context<UnlockLp>) -> Result<()> {
        let record = &mut ctx.accounts.lock_record;
        require!(!record.unlocked, LockError::AlreadyUnlocked);
        require!(record.unlock_at != FOREVER_TIMESTAMP, LockError::LockedForever);

        let now = Clock::get()?.unix_timestamp;
        require!(now >= record.unlock_at, LockError::StillLocked);

        let nonce_bytes = record.nonce.to_le_bytes();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"lock",
            record.owner.as_ref(),
            record.lp_mint.as_ref(),
            &nonce_bytes,
            &[record.bump],
        ]];

        let amount = record.amount;
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.destination.to_account_info(),
                    authority: record.to_account_info(),
                },
                signer_seeds,
            ),
            amount,
        )?;

        record.unlocked = true;

        emit!(UnlockedEvent {
            record: record.key(),
            owner: record.owner,
            lp_mint: record.lp_mint,
            amount,
            timestamp: now,
        });

        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitializeLockConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    /// CHECK: treasury pubkey
    pub treasury: UncheckedAccount<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + LockConfig::INIT_SPACE,
        seeds = [b"lock_config"],
        bump
    )]
    pub lock_config: Account<'info, LockConfig>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(tier: u8, amount: u64, nonce: u64)]
pub struct LockLp<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"lock_config"], bump = lock_config.bump)]
    pub lock_config: Box<Account<'info, LockConfig>>,
    /// CHECK: verified against lock_config.treasury
    #[account(mut, address = lock_config.treasury)]
    pub treasury: UncheckedAccount<'info>,
    #[account(constraint = pool.lp_mint == lp_mint.key() @ LockError::InvalidPool)]
    pub pool: Box<Account<'info, juice_amm::Pool>>,
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = lp_mint, token::authority = owner)]
    pub owner_token: Box<Account<'info, TokenAccount>>,
    #[account(
        init,
        payer = owner,
        space = 8 + LockRecord::INIT_SPACE,
        seeds = [b"lock", owner.key().as_ref(), lp_mint.key().as_ref(), &nonce.to_le_bytes()],
        bump
    )]
    pub lock_record: Box<Account<'info, LockRecord>>,
    #[account(
        init,
        payer = owner,
        seeds = [b"vault", lock_record.key().as_ref()],
        bump,
        token::mint = lp_mint,
        token::authority = lock_record,
    )]
    pub vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ExtendLock<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"lock_config"], bump = lock_config.bump)]
    pub lock_config: Account<'info, LockConfig>,
    /// CHECK: verified against lock_config.treasury
    #[account(mut, address = lock_config.treasury)]
    pub treasury: UncheckedAccount<'info>,
    #[account(
        mut,
        has_one = owner,
        seeds = [b"lock", owner.key().as_ref(), lock_record.lp_mint.as_ref(), &lock_record.nonce.to_le_bytes()],
        bump = lock_record.bump
    )]
    pub lock_record: Account<'info, LockRecord>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UnlockLp<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        mut,
        has_one = owner,
        seeds = [b"lock", owner.key().as_ref(), lock_record.lp_mint.as_ref(), &lock_record.nonce.to_le_bytes()],
        bump = lock_record.bump
    )]
    pub lock_record: Account<'info, LockRecord>,
    #[account(
        mut,
        address = lock_record.vault,
    )]
    pub vault: Account<'info, TokenAccount>,
    #[account(address = lock_record.lp_mint)]
    pub lp_mint: Account<'info, Mint>,
    #[account(mut, token::mint = lp_mint, token::authority = owner)]
    pub destination: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[account]
#[derive(InitSpace)]
pub struct LockConfig {
    pub admin: Pubkey,
    pub treasury: Pubkey,
    pub fee_lamports: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct LockRecord {
    pub owner: Pubkey,
    pub pool: Pubkey,
    pub lp_mint: Pubkey,
    pub vault: Pubkey,
    pub amount: u64,
    pub nonce: u64,
    pub tier: u8,
    pub locked_at: i64,
    pub unlock_at: i64,
    pub unlocked: bool,
    pub bump: u8,
    pub vault_bump: u8,
}

#[event]
pub struct LockedEvent {
    pub record: Pubkey,
    pub owner: Pubkey,
    pub pool: Pubkey,
    pub lp_mint: Pubkey,
    pub amount: u64,
    pub tier: u8,
    pub unlock_at: i64,
}

#[event]
pub struct ExtendedEvent {
    pub record: Pubkey,
    pub owner: Pubkey,
    pub new_tier: u8,
    pub new_unlock_at: i64,
}

#[event]
pub struct UnlockedEvent {
    pub record: Pubkey,
    pub owner: Pubkey,
    pub lp_mint: Pubkey,
    pub amount: u64,
    pub timestamp: i64,
}

#[error_code]
pub enum LockError {
    #[msg("Invalid lock tier")]
    InvalidTier,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Fee out of range")]
    FeeOutOfRange,
    #[msg("Lock already unlocked")]
    AlreadyUnlocked,
    #[msg("Lock is already forever")]
    AlreadyForever,
    #[msg("Cannot shorten an existing lock")]
    CannotShortenLock,
    #[msg("Forever locks (tier 5) are irreversible and cannot be unlocked")]
    LockedForever,
    #[msg("Lock duration has not expired yet")]
    StillLocked,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Pool does not match LP mint")]
    InvalidPool,
    #[msg("Tier 5 (forever) requires confirmed_forever = true — this lock can never be unlocked")]
    ForeverNotConfirmed,
}
