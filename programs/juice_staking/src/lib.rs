use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

declare_id!("JD1o1bMo1LqzRoLXiu4V6qkvFBZA3RiRadCXs81SkVvp");

pub const PRECISION: u128 = 1_000_000_000_000;

#[program]
pub mod juice_staking {
    use super::*;

    pub fn initialize_config(ctx: Context<InitializeStakeConfig>) -> Result<()> {
        let cfg = &mut ctx.accounts.stake_config;
        cfg.admin = ctx.accounts.admin.key();
        cfg.paused = false;
        cfg.bump = ctx.bumps.stake_config;
        Ok(())
    }

    pub fn initialize_pool(ctx: Context<InitializeStakePool>, index: u16) -> Result<()> {
        require!(!ctx.accounts.stake_config.paused, StakingError::Paused);
        let now = Clock::get()?.unix_timestamp;

        let pool_key = ctx.accounts.stake_pool.key();
        init_pda_token_account(
            &ctx.accounts.admin.to_account_info(),
            &ctx.accounts.stake_vault.to_account_info(),
            &ctx.accounts.stake_mint.to_account_info(),
            &ctx.accounts.stake_pool.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &[b"stake_vault", pool_key.as_ref(), &[ctx.bumps.stake_vault]],
        )?;
        init_pda_token_account(
            &ctx.accounts.admin.to_account_info(),
            &ctx.accounts.reward_vault.to_account_info(),
            &ctx.accounts.reward_mint.to_account_info(),
            &ctx.accounts.stake_pool.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &[b"reward_vault", pool_key.as_ref(), &[ctx.bumps.reward_vault]],
        )?;

        let pool = &mut ctx.accounts.stake_pool;
        pool.admin = ctx.accounts.admin.key();
        pool.stake_mint = ctx.accounts.stake_mint.key();
        pool.reward_mint = ctx.accounts.reward_mint.key();
        pool.stake_vault = ctx.accounts.stake_vault.key();
        pool.reward_vault = ctx.accounts.reward_vault.key();
        pool.index = index;
        pool.total_staked = 0;
        pool.reward_rate_scaled = 0;
        pool.last_update_ts = now;
        pool.period_finish_ts = now;
        pool.reward_per_token_stored = 0;
        pool.staker_count = 0;
        pool.paused = false;
        pool.bump = ctx.bumps.stake_pool;
        pool.stake_vault_bump = ctx.bumps.stake_vault;
        pool.reward_vault_bump = ctx.bumps.reward_vault;

        emit!(StakePoolCreatedEvent {
            pool: pool.key(),
            admin: pool.admin,
            stake_mint: pool.stake_mint,
            reward_mint: pool.reward_mint,
            index,
            timestamp: now,
        });

        Ok(())
    }

    pub fn fund_rewards(
        ctx: Context<FundRewards>,
        amount: u64,
        duration_secs: i64,
    ) -> Result<()> {
        require!(amount > 0, StakingError::ZeroAmount);
        require!(duration_secs > 0, StakingError::InvalidDuration);

        let authority_key = ctx.accounts.authority.key();
        require!(
            authority_key == ctx.accounts.stake_pool.admin
                || authority_key == ctx.accounts.stake_config.admin,
            StakingError::Unauthorized
        );

        let now = Clock::get()?.unix_timestamp;
        let pool = &mut ctx.accounts.stake_pool;
        update_pool_rewards(pool, now)?;

        let remaining_scaled: u128 = if now < pool.period_finish_ts {
            let rem_secs = (pool.period_finish_ts - now) as u128;
            rem_secs
                .checked_mul(pool.reward_rate_scaled)
                .ok_or(StakingError::MathOverflow)?
        } else {
            0
        };

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.funder_reward_token.to_account_info(),
                    to: ctx.accounts.reward_vault.to_account_info(),
                    authority: ctx.accounts.authority.to_account_info(),
                },
            ),
            amount,
        )?;

        let added_scaled = (amount as u128)
            .checked_mul(PRECISION)
            .ok_or(StakingError::MathOverflow)?;
        let total_scaled = added_scaled
            .checked_add(remaining_scaled)
            .ok_or(StakingError::MathOverflow)?;

        pool.reward_rate_scaled = total_scaled / (duration_secs as u128);
        pool.last_update_ts = now;
        pool.period_finish_ts = now
            .checked_add(duration_secs)
            .ok_or(StakingError::MathOverflow)?;

        emit!(RewardsFundedEvent {
            pool: pool.key(),
            funder: authority_key,
            amount,
            duration_secs,
            reward_rate_scaled: pool.reward_rate_scaled,
            period_finish_ts: pool.period_finish_ts,
        });

        Ok(())
    }

    pub fn stake(ctx: Context<StakeTokens>, amount: u64) -> Result<()> {
        require!(!ctx.accounts.stake_config.paused, StakingError::Paused);
        require!(!ctx.accounts.stake_pool.paused, StakingError::Paused);
        require!(amount > 0, StakingError::ZeroAmount);

        let now = Clock::get()?.unix_timestamp;
        let pool = &mut ctx.accounts.stake_pool;
        update_pool_rewards(pool, now)?;

        let user = &mut ctx.accounts.user_stake;
        if user.owner == Pubkey::default() {
            user.owner = ctx.accounts.owner.key();
            user.pool = pool.key();
            user.amount = 0;
            user.reward_per_token_paid = pool.reward_per_token_stored;
            user.rewards_owed = 0;
            user.staked_at = now;
            user.bump = ctx.bumps.user_stake;
        } else {
            require_keys_eq!(user.owner, ctx.accounts.owner.key(), StakingError::Unauthorized);
            require_keys_eq!(user.pool, pool.key(), StakingError::InvalidPool);
            accrue_user_rewards(pool, user)?;
        }

        let was_zero = user.amount == 0;
        if was_zero {
            user.staked_at = now;
            pool.staker_count = pool
                .staker_count
                .checked_add(1)
                .ok_or(StakingError::MathOverflow)?;
        }

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_stake_token.to_account_info(),
                    to: ctx.accounts.stake_vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
        )?;

        user.amount = user
            .amount
            .checked_add(amount)
            .ok_or(StakingError::MathOverflow)?;
        pool.total_staked = pool
            .total_staked
            .checked_add(amount)
            .ok_or(StakingError::MathOverflow)?;

        emit!(StakedEvent {
            pool: pool.key(),
            owner: user.owner,
            amount,
            total_staked: pool.total_staked,
            timestamp: now,
        });

        Ok(())
    }

    pub fn unstake(ctx: Context<UnstakeTokens>, amount: u64) -> Result<()> {
        require!(amount > 0, StakingError::ZeroAmount);

        let now = Clock::get()?.unix_timestamp;
        let pool = &mut ctx.accounts.stake_pool;
        let user = &mut ctx.accounts.user_stake;
        require!(user.amount >= amount, StakingError::InsufficientStake);

        update_pool_rewards(pool, now)?;
        accrue_user_rewards(pool, user)?;

        let index_bytes = pool.index.to_le_bytes();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"stake_pool",
            pool.stake_mint.as_ref(),
            pool.reward_mint.as_ref(),
            &index_bytes,
            &[pool.bump],
        ]];

        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.stake_vault.to_account_info(),
                    to: ctx.accounts.user_stake_token.to_account_info(),
                    authority: pool.to_account_info(),
                },
                signer_seeds,
            ),
            amount,
        )?;

        user.amount = user
            .amount
            .checked_sub(amount)
            .ok_or(StakingError::MathOverflow)?;
        pool.total_staked = pool
            .total_staked
            .checked_sub(amount)
            .ok_or(StakingError::MathOverflow)?;

        if user.amount == 0 {
            pool.staker_count = pool
                .staker_count
                .checked_sub(1)
                .ok_or(StakingError::MathOverflow)?;
        }

        emit!(UnstakedEvent {
            pool: pool.key(),
            owner: user.owner,
            amount,
            total_staked: pool.total_staked,
            timestamp: now,
        });

        Ok(())
    }

    pub fn claim_rewards(ctx: Context<ClaimRewards>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let pool = &mut ctx.accounts.stake_pool;
        let user = &mut ctx.accounts.user_stake;

        update_pool_rewards(pool, now)?;
        accrue_user_rewards(pool, user)?;

        let total_owed = user.rewards_owed;
        let paid = total_owed.min(ctx.accounts.reward_vault.amount);
        require!(paid > 0, StakingError::NothingToClaim);

        let index_bytes = pool.index.to_le_bytes();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"stake_pool",
            pool.stake_mint.as_ref(),
            pool.reward_mint.as_ref(),
            &index_bytes,
            &[pool.bump],
        ]];

        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.reward_vault.to_account_info(),
                    to: ctx.accounts.user_reward_token.to_account_info(),
                    authority: pool.to_account_info(),
                },
                signer_seeds,
            ),
            paid,
        )?;

        user.rewards_owed = total_owed
            .checked_sub(paid)
            .ok_or(StakingError::MathOverflow)?;

        emit!(RewardsClaimedEvent {
            pool: pool.key(),
            owner: user.owner,
            amount: paid,
            timestamp: now,
        });

        if user.rewards_owed > 0 {
            emit!(RewardsPartialEvent {
                pool: pool.key(),
                owner: user.owner,
                paid,
                remaining_owed: user.rewards_owed,
                timestamp: now,
            });
        }

        Ok(())
    }
}

fn update_pool_rewards(pool: &mut StakePool, now: i64) -> Result<()> {
    let applicable_ts = now.min(pool.period_finish_ts);
    if pool.total_staked > 0 && applicable_ts > pool.last_update_ts {
        let elapsed = (applicable_ts - pool.last_update_ts) as u128;
        let delta = elapsed
            .checked_mul(pool.reward_rate_scaled)
            .ok_or(StakingError::MathOverflow)?
            / (pool.total_staked as u128);
        pool.reward_per_token_stored = pool
            .reward_per_token_stored
            .checked_add(delta)
            .ok_or(StakingError::MathOverflow)?;
    }
    if applicable_ts > pool.last_update_ts {
        pool.last_update_ts = applicable_ts;
    }
    Ok(())
}

fn accrue_user_rewards(pool: &StakePool, user: &mut UserStake) -> Result<()> {
    let diff = pool
        .reward_per_token_stored
        .checked_sub(user.reward_per_token_paid)
        .ok_or(StakingError::MathOverflow)?;
    let earned_u128 = (user.amount as u128)
        .checked_mul(diff)
        .ok_or(StakingError::MathOverflow)?
        / PRECISION;
    let earned = u64::try_from(earned_u128).map_err(|_| StakingError::MathOverflow)?;
    user.rewards_owed = user
        .rewards_owed
        .checked_add(earned)
        .ok_or(StakingError::MathOverflow)?;
    user.reward_per_token_paid = pool.reward_per_token_stored;
    Ok(())
}

#[inline(never)]
fn init_pda_token_account<'info>(
    payer: &AccountInfo<'info>,
    account: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    token_program: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    seeds: &[&[u8]],
) -> Result<()> {
    let rent = Rent::get()?.minimum_balance(TokenAccount::LEN);
    if account.lamports() == 0 {
        system_program::create_account(
            CpiContext::new_with_signer(
                system_program.clone(),
                system_program::CreateAccount {
                    from: payer.clone(),
                    to: account.clone(),
                },
                &[seeds],
            ),
            rent,
            TokenAccount::LEN as u64,
            &anchor_spl::token::ID,
        )?;
    } else {
        let needed = rent.saturating_sub(account.lamports());
        if needed > 0 {
            system_program::transfer(
                CpiContext::new(
                    system_program.clone(),
                    system_program::Transfer {
                        from: payer.clone(),
                        to: account.clone(),
                    },
                ),
                needed,
            )?;
        }
        anchor_lang::system_program::allocate(
            CpiContext::new_with_signer(
                system_program.clone(),
                anchor_lang::system_program::Allocate {
                    account_to_allocate: account.clone(),
                },
                &[seeds],
            ),
            TokenAccount::LEN as u64,
        )?;
        anchor_lang::system_program::assign(
            CpiContext::new_with_signer(
                system_program.clone(),
                anchor_lang::system_program::Assign {
                    account_to_assign: account.clone(),
                },
                &[seeds],
            ),
            &anchor_spl::token::ID,
        )?;
    }
    token::initialize_account3(CpiContext::new(
        token_program.clone(),
        token::InitializeAccount3 {
            account: account.clone(),
            mint: mint.clone(),
            authority: authority.clone(),
        },
    ))?;
    Ok(())
}

#[derive(Accounts)]
pub struct InitializeStakeConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + StakeConfig::INIT_SPACE,
        seeds = [b"stake_config"],
        bump
    )]
    pub stake_config: Account<'info, StakeConfig>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(index: u16)]
pub struct InitializeStakePool<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [b"stake_config"], bump = stake_config.bump)]
    pub stake_config: Box<Account<'info, StakeConfig>>,
    pub stake_mint: Box<Account<'info, Mint>>,
    pub reward_mint: Box<Account<'info, Mint>>,
    #[account(
        init,
        payer = admin,
        space = 8 + StakePool::INIT_SPACE,
        seeds = [b"stake_pool".as_ref(), stake_mint.key().as_ref(), reward_mint.key().as_ref(), &index.to_le_bytes()[..]],
        bump
    )]
    pub stake_pool: Box<Account<'info, StakePool>>,
    /// CHECK: initialized as SPL TokenAccount via init_pda_token_account
    #[account(
        mut,
        seeds = [b"stake_vault", stake_pool.key().as_ref()],
        bump,
    )]
    pub stake_vault: UncheckedAccount<'info>,
    /// CHECK: initialized as SPL TokenAccount via init_pda_token_account
    #[account(
        mut,
        seeds = [b"reward_vault", stake_pool.key().as_ref()],
        bump,
    )]
    pub reward_vault: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct FundRewards<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(seeds = [b"stake_config"], bump = stake_config.bump)]
    pub stake_config: Account<'info, StakeConfig>,
    #[account(
        mut,
        seeds = [b"stake_pool".as_ref(), stake_pool.stake_mint.as_ref(), stake_pool.reward_mint.as_ref(), &stake_pool.index.to_le_bytes()[..]],
        bump = stake_pool.bump
    )]
    pub stake_pool: Account<'info, StakePool>,
    #[account(mut, address = stake_pool.reward_vault)]
    pub reward_vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = stake_pool.reward_mint, token::authority = authority)]
    pub funder_reward_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct StakeTokens<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(seeds = [b"stake_config"], bump = stake_config.bump)]
    pub stake_config: Account<'info, StakeConfig>,
    #[account(
        mut,
        seeds = [b"stake_pool".as_ref(), stake_pool.stake_mint.as_ref(), stake_pool.reward_mint.as_ref(), &stake_pool.index.to_le_bytes()[..]],
        bump = stake_pool.bump
    )]
    pub stake_pool: Account<'info, StakePool>,
    #[account(mut, address = stake_pool.stake_vault)]
    pub stake_vault: Account<'info, TokenAccount>,
    #[account(
        init_if_needed,
        payer = owner,
        space = 8 + UserStake::INIT_SPACE,
        seeds = [b"user_stake", stake_pool.key().as_ref(), owner.key().as_ref()],
        bump
    )]
    pub user_stake: Account<'info, UserStake>,
    #[account(mut, token::mint = stake_pool.stake_mint, token::authority = owner)]
    pub user_stake_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UnstakeTokens<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        mut,
        seeds = [b"stake_pool".as_ref(), stake_pool.stake_mint.as_ref(), stake_pool.reward_mint.as_ref(), &stake_pool.index.to_le_bytes()[..]],
        bump = stake_pool.bump
    )]
    pub stake_pool: Account<'info, StakePool>,
    #[account(mut, address = stake_pool.stake_vault)]
    pub stake_vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        has_one = owner,
        seeds = [b"user_stake", stake_pool.key().as_ref(), owner.key().as_ref()],
        bump = user_stake.bump
    )]
    pub user_stake: Account<'info, UserStake>,
    #[account(mut, token::mint = stake_pool.stake_mint, token::authority = owner)]
    pub user_stake_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ClaimRewards<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        mut,
        seeds = [b"stake_pool".as_ref(), stake_pool.stake_mint.as_ref(), stake_pool.reward_mint.as_ref(), &stake_pool.index.to_le_bytes()[..]],
        bump = stake_pool.bump
    )]
    pub stake_pool: Account<'info, StakePool>,
    #[account(mut, address = stake_pool.reward_vault)]
    pub reward_vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        has_one = owner,
        seeds = [b"user_stake", stake_pool.key().as_ref(), owner.key().as_ref()],
        bump = user_stake.bump
    )]
    pub user_stake: Account<'info, UserStake>,
    #[account(mut, token::mint = stake_pool.reward_mint, token::authority = owner)]
    pub user_reward_token: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[account]
#[derive(InitSpace)]
pub struct StakeConfig {
    pub admin: Pubkey,
    pub paused: bool,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct StakePool {
    pub admin: Pubkey,
    pub stake_mint: Pubkey,
    pub reward_mint: Pubkey,
    pub stake_vault: Pubkey,
    pub reward_vault: Pubkey,
    pub index: u16,
    pub total_staked: u64,
    pub reward_rate_scaled: u128,
    pub last_update_ts: i64,
    pub period_finish_ts: i64,
    pub reward_per_token_stored: u128,
    pub staker_count: u32,
    pub paused: bool,
    pub bump: u8,
    pub stake_vault_bump: u8,
    pub reward_vault_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct UserStake {
    pub owner: Pubkey,
    pub pool: Pubkey,
    pub amount: u64,
    pub reward_per_token_paid: u128,
    pub rewards_owed: u64,
    pub staked_at: i64,
    pub bump: u8,
}

#[event]
pub struct StakePoolCreatedEvent {
    pub pool: Pubkey,
    pub admin: Pubkey,
    pub stake_mint: Pubkey,
    pub reward_mint: Pubkey,
    pub index: u16,
    pub timestamp: i64,
}

#[event]
pub struct RewardsFundedEvent {
    pub pool: Pubkey,
    pub funder: Pubkey,
    pub amount: u64,
    pub duration_secs: i64,
    pub reward_rate_scaled: u128,
    pub period_finish_ts: i64,
}

#[event]
pub struct StakedEvent {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
    pub total_staked: u64,
    pub timestamp: i64,
}

#[event]
pub struct UnstakedEvent {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
    pub total_staked: u64,
    pub timestamp: i64,
}

#[event]
pub struct RewardsClaimedEvent {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
    pub timestamp: i64,
}

#[event]
pub struct RewardsPartialEvent {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub paid: u64,
    pub remaining_owed: u64,
    pub timestamp: i64,
}

#[error_code]
pub enum StakingError {
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("Staking is paused")]
    Paused,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Duration must be greater than zero")]
    InvalidDuration,
    #[msg("Invalid stake pool")]
    InvalidPool,
    #[msg("Insufficient staked balance")]
    InsufficientStake,
    #[msg("Nothing to claim")]
    NothingToClaim,
    #[msg("Math overflow")]
    MathOverflow,
}
