use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token::{self, CloseAccount, Mint, Token, TokenAccount, Transfer};
use juice_amm::program::JuiceAmm;

declare_id!("sxkZZiVbkvX92BeANWR1Awng3WQG1wbSuJtgiVS4Zhb");

pub const BPS_DENOMINATOR: u128 = 10_000;
pub const OBS_CAPACITY: usize = 16;
pub const MAX_LIFETIME_UPPER_SECS: i64 = 90 * 86_400;
pub const MAX_FEE_LAMPORTS: u64 = 50_000_000;

#[program]
pub mod juice_band {
    use super::*;

    #[allow(clippy::too_many_arguments)]
    pub fn init_config(
        ctx: Context<InitBandConfig>,
        keeper: Pubkey,
        treasury: Pubkey,
        paused: bool,
        min_position_lamports: u64,
        max_position_lamports: u64,
        max_owner_lamports: u64,
        max_total_lamports: u64,
        min_real_quote: u64,
        min_gap_secs: i64,
        max_lifetime_secs: i64,
        fee_entry_lamports: u64,
        fee_exit_lamports: u64,
        close_reward_lamports: u64,
        protocol_fee_bps: u16,
    ) -> Result<()> {
        require!(
            max_lifetime_secs >= 86_400 && max_lifetime_secs <= MAX_LIFETIME_UPPER_SECS,
            BandError::InvalidLifetime
        );
        require!(
            min_position_lamports <= max_position_lamports,
            BandError::InvalidConfig
        );
        require!(min_gap_secs >= 0, BandError::InvalidConfig);
        require!(protocol_fee_bps <= 500, BandError::InvalidConfig);
        require!(
            fee_entry_lamports <= MAX_FEE_LAMPORTS
                && fee_exit_lamports <= MAX_FEE_LAMPORTS
                && close_reward_lamports <= MAX_FEE_LAMPORTS,
            BandError::InvalidConfig
        );

        let cfg = &mut ctx.accounts.band_config;
        if cfg.admin != Pubkey::default() {
            require_keys_eq!(cfg.admin, ctx.accounts.admin.key(), BandError::Unauthorized);
            let fees_changed = fee_entry_lamports != cfg.fee_entry_lamports
                || fee_exit_lamports != cfg.fee_exit_lamports
                || close_reward_lamports != cfg.close_reward_lamports
                || protocol_fee_bps != cfg.protocol_fee_bps;
            require!(
                !fees_changed || cfg.total_open_lamports == 0,
                BandError::PositionsOpenCannotChangeFee
            );
        } else {
            cfg.admin = ctx.accounts.admin.key();
            cfg.total_open_lamports = 0;
            cfg.bump = ctx.bumps.band_config;
        }

        cfg.keeper = keeper;
        cfg.treasury = treasury;
        cfg.paused = paused;
        cfg.min_position_lamports = min_position_lamports;
        cfg.max_position_lamports = max_position_lamports;
        cfg.max_owner_lamports = max_owner_lamports;
        cfg.max_total_lamports = max_total_lamports;
        cfg.min_real_quote = min_real_quote;
        cfg.min_gap_secs = min_gap_secs;
        cfg.max_lifetime_secs = max_lifetime_secs;
        cfg.fee_entry_lamports = fee_entry_lamports;
        cfg.fee_exit_lamports = fee_exit_lamports;
        cfg.close_reward_lamports = close_reward_lamports;
        cfg.protocol_fee_bps = protocol_fee_bps;

        emit!(ConfigChanged {
            admin: cfg.admin,
            keeper: cfg.keeper,
            paused: cfg.paused,
            min_position_lamports: cfg.min_position_lamports,
            max_position_lamports: cfg.max_position_lamports,
            min_real_quote: cfg.min_real_quote,
        });

        Ok(())
    }

    pub fn record_observation(ctx: Context<RecordObservation>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let pool = &ctx.accounts.pool;
        let obs = &mut ctx.accounts.band_obs;

        if obs.pool == Pubkey::default() {
            obs.pool = pool.key();
            obs.count = 0;
            obs.head = 0;
            obs.bump = ctx.bumps.band_obs;
        }

        let idx = (obs.head as usize) % OBS_CAPACITY;
        obs.entries[idx] = ObsEntry {
            ts: now,
            base_reserve: pool.base_reserve,
            quote_reserve: pool.quote_reserve,
        };
        obs.head = ((idx + 1) % OBS_CAPACITY) as u8;
        if (obs.count as usize) < OBS_CAPACITY {
            obs.count += 1;
        }

        emit!(Observed {
            pool: obs.pool,
            ts: now,
            base_reserve: pool.base_reserve,
            quote_reserve: pool.quote_reserve,
        });

        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_position(
        ctx: Context<CreatePosition>,
        nonce: u64,
        deposit_lamports: u64,
        cycles: u16,
        lower_bps: u16,
        upper_bps: u16,
        hysteresis_bps: u16,
        trailing: bool,
        withdraw_bps: u16,
        wait_mode: u8,
        min_gap_secs: i64,
        max_reentries_per_day: u8,
        max_cost_bps: u16,
        lifetime_secs: i64,
        centre_base: u64,
        centre_quote: u64,
    ) -> Result<()> {
        let cfg = &mut ctx.accounts.band_config;
        require!(!cfg.paused, BandError::Paused);

        let amm_cfg = &ctx.accounts.amm_config;
        let pool_fee_bps = amm_cfg
            .lp_fee_bps
            .checked_add(amm_cfg.protocol_fee_bps)
            .and_then(|v| v.checked_add(amm_cfg.creator_fee_bps))
            .ok_or(BandError::MathOverflow)?;

        validate_band_params(
            cfg,
            pool_fee_bps,
            lower_bps,
            upper_bps,
            hysteresis_bps,
            withdraw_bps,
            wait_mode,
            min_gap_secs,
            max_reentries_per_day,
            max_cost_bps,
        )?;

        require!(
            (1..=100).contains(&cycles),
            BandError::InvalidCycles
        );
        require!(
            lifetime_secs >= 86_400 && lifetime_secs <= cfg.max_lifetime_secs,
            BandError::InvalidLifetime
        );
        require!(
            deposit_lamports >= cfg.min_position_lamports,
            BandError::DepositTooSmall
        );
        require!(
            deposit_lamports <= cfg.max_position_lamports,
            BandError::DepositTooLarge
        );

        let pool = &ctx.accounts.pool;
        require!(
            pool.quote_reserve >= cfg.min_real_quote,
            BandError::PoolLiquidityTooLow
        );

        let stats = &mut ctx.accounts.owner_stats;
        if stats.owner == Pubkey::default() {
            stats.owner = ctx.accounts.owner.key();
            stats.open_lamports = 0;
            stats.position_count = 0;
            stats.bump = ctx.bumps.owner_stats;
        }

        let new_owner_open = stats
            .open_lamports
            .checked_add(deposit_lamports)
            .ok_or(BandError::MathOverflow)?;
        require!(
            new_owner_open <= cfg.max_owner_lamports,
            BandError::OwnerCapExceeded
        );

        let new_total_open = cfg
            .total_open_lamports
            .checked_add(deposit_lamports)
            .ok_or(BandError::MathOverflow)?;
        require!(
            new_total_open <= cfg.max_total_lamports,
            BandError::GlobalCapExceeded
        );

        let round_trip_fee = cfg
            .fee_entry_lamports
            .checked_add(cfg.fee_exit_lamports)
            .ok_or(BandError::MathOverflow)?;
        let fee_budget = (cycles as u64 + 1)
            .checked_mul(round_trip_fee)
            .and_then(|v| v.checked_add(cfg.close_reward_lamports))
            .ok_or(BandError::MathOverflow)?;

        // Initialize base, quote, and lp escrow token accounts via #[inline(never)] helper
        let pos_key = ctx.accounts.position.key();
        init_pda_token_account(
            &ctx.accounts.owner.to_account_info(),
            &ctx.accounts.base_escrow.to_account_info(),
            &ctx.accounts.base_mint.to_account_info(),
            &ctx.accounts.auth.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &[b"base", pos_key.as_ref(), &[ctx.bumps.base_escrow]],
        )?;
        init_pda_token_account(
            &ctx.accounts.owner.to_account_info(),
            &ctx.accounts.quote_escrow.to_account_info(),
            &ctx.accounts.quote_mint.to_account_info(),
            &ctx.accounts.auth.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &[b"quote", pos_key.as_ref(), &[ctx.bumps.quote_escrow]],
        )?;
        init_pda_token_account(
            &ctx.accounts.owner.to_account_info(),
            &ctx.accounts.lp_escrow.to_account_info(),
            &ctx.accounts.lp_mint.to_account_info(),
            &ctx.accounts.auth.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &[b"lp", pos_key.as_ref(), &[ctx.bumps.lp_escrow]],
        )?;

        // Transfer quote deposit into quote_escrow
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.owner_quote_token.to_account_info(),
                    to: ctx.accounts.quote_escrow.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            deposit_lamports,
        )?;

        // Fund auth PDA with rent-exempt minimum for 0 bytes + fee_budget
        let rent_min = Rent::get()?.minimum_balance(0);
        let auth_funding = rent_min
            .checked_add(fee_budget)
            .ok_or(BandError::MathOverflow)?;
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.owner.to_account_info(),
                    to: ctx.accounts.auth.to_account_info(),
                },
            ),
            auth_funding,
        )?;

        let now = Clock::get()?.unix_timestamp;
        let expires_at = now
            .checked_add(lifetime_secs)
            .ok_or(BandError::MathOverflow)?;

        let (c_base, c_quote) = if centre_base > 0 && centre_quote > 0 {
            (centre_base, centre_quote)
        } else {
            (pool.base_reserve, pool.quote_reserve)
        };

        let pos = &mut ctx.accounts.position;
        pos.owner = ctx.accounts.owner.key();
        pos.pool = pool.key();
        pos.base_mint = pool.base_mint;
        pos.quote_mint = pool.quote_mint;
        pos.lp_mint = pool.lp_mint;
        pos.nonce = nonce;
        pos.status = 0; // waiting
        pos.active = true;
        pos.deposit_lamports = deposit_lamports;
        pos.lower_bps = lower_bps;
        pos.upper_bps = upper_bps;
        pos.hysteresis_bps = hysteresis_bps;
        pos.trailing = trailing;
        pos.withdraw_bps = withdraw_bps;
        pos.wait_mode = wait_mode;
        pos.min_gap_secs = min_gap_secs;
        pos.max_reentries_per_day = max_reentries_per_day;
        pos.max_cost_bps = max_cost_bps;
        pos.centre_base = c_base;
        pos.centre_quote = c_quote;
        pos.fee_budget = fee_budget;
        pos.fee_paid = 0;
        pos.reentries = 0;
        pos.exits = 0;
        pos.last_action_at = 0;
        pos.reentry_times = [0; 6];
        pos.created_at = now;
        pos.expires_at = expires_at;
        pos.bump = ctx.bumps.position;
        pos.auth_bump = ctx.bumps.auth;

        cfg.total_open_lamports = new_total_open;
        stats.open_lamports = new_owner_open;
        stats.position_count = stats
            .position_count
            .checked_add(1)
            .ok_or(BandError::MathOverflow)?;

        emit!(PositionCreated {
            position: pos.key(),
            owner: pos.owner,
            pool: pos.pool,
            nonce,
            deposit_lamports,
            fee_budget,
            expires_at,
        });

        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn set_params(
        ctx: Context<SetBandParams>,
        lower_bps: u16,
        upper_bps: u16,
        hysteresis_bps: u16,
        trailing: bool,
        withdraw_bps: u16,
        wait_mode: u8,
        min_gap_secs: i64,
        max_reentries_per_day: u8,
        max_cost_bps: u16,
        active: bool,
    ) -> Result<()> {
        let cfg = &ctx.accounts.band_config;
        let amm_cfg = &ctx.accounts.amm_config;
        let pool_fee_bps = amm_cfg
            .lp_fee_bps
            .checked_add(amm_cfg.protocol_fee_bps)
            .and_then(|v| v.checked_add(amm_cfg.creator_fee_bps))
            .ok_or(BandError::MathOverflow)?;

        validate_band_params(
            cfg,
            pool_fee_bps,
            lower_bps,
            upper_bps,
            hysteresis_bps,
            withdraw_bps,
            wait_mode,
            min_gap_secs,
            max_reentries_per_day,
            max_cost_bps,
        )?;

        let pos = &mut ctx.accounts.position;
        pos.lower_bps = lower_bps;
        pos.upper_bps = upper_bps;
        pos.hysteresis_bps = hysteresis_bps;
        pos.trailing = trailing;
        pos.withdraw_bps = withdraw_bps;
        pos.wait_mode = wait_mode;
        pos.min_gap_secs = min_gap_secs;
        pos.max_reentries_per_day = max_reentries_per_day;
        pos.max_cost_bps = max_cost_bps;
        pos.active = active;

        emit!(ParamsChanged {
            position: pos.key(),
            owner: pos.owner,
            lower_bps,
            upper_bps,
            hysteresis_bps,
            active,
        });

        Ok(())
    }

    pub fn top_up(ctx: Context<TopUpBand>, lamports: u64) -> Result<()> {
        require!(lamports > 0, BandError::ZeroAmount);

        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.owner.to_account_info(),
                    to: ctx.accounts.auth.to_account_info(),
                },
            ),
            lamports,
        )?;

        let pos = &mut ctx.accounts.position;
        pos.fee_budget = pos
            .fee_budget
            .checked_add(lamports)
            .ok_or(BandError::MathOverflow)?;

        emit!(ToppedUp {
            position: pos.key(),
            owner: pos.owner,
            lamports,
            fee_budget: pos.fee_budget,
        });

        Ok(())
    }

    pub fn renew(ctx: Context<RenewBand>, extend_secs: i64) -> Result<()> {
        require!(extend_secs > 0, BandError::InvalidLifetime);
        let now = Clock::get()?.unix_timestamp;
        let cfg = &ctx.accounts.band_config;
        let pos = &mut ctx.accounts.position;

        let base_ts = pos.expires_at.max(now);
        let max_expires = now
            .checked_add(cfg.max_lifetime_secs)
            .ok_or(BandError::MathOverflow)?;
        let new_expires = base_ts
            .checked_add(extend_secs)
            .ok_or(BandError::MathOverflow)?
            .min(max_expires);
        require!(new_expires > pos.expires_at, BandError::InvalidLifetime);

        pos.expires_at = new_expires;

        emit!(Renewed {
            position: pos.key(),
            owner: pos.owner,
            expires_at: new_expires,
        });

        Ok(())
    }

    pub fn enter_band(ctx: Context<KeeperBandOp>, min_lp_out: u64) -> Result<()> {
        let cfg = &ctx.accounts.band_config;
        require!(!cfg.paused, BandError::Paused);

        let now = Clock::get()?.unix_timestamp;
        let pos = &mut ctx.accounts.position;
        require!(pos.active, BandError::PositionPaused);
        require!(now < pos.expires_at, BandError::PositionExpired);
        require!(pos.status == 0 || pos.status == 2, BandError::InvalidStatus);

        let pool = &ctx.accounts.pool;
        require!(
            pool.quote_reserve >= cfg.min_real_quote,
            BandError::PoolLiquidityTooLow
        );
        require!(
            pool.base_reserve > 0 && pool.quote_reserve > 0 && pool.lp_supply > 0,
            BandError::PoolLiquidityTooLow
        );

        if pos.last_action_at > 0 {
            let gap = pos.min_gap_secs.max(cfg.min_gap_secs);
            let next_ok = pos
                .last_action_at
                .checked_add(gap)
                .ok_or(BandError::MathOverflow)?;
            require!(now >= next_ok, BandError::MinGapNotMet);
        }

        let day_cutoff = now.checked_sub(86_400).ok_or(BandError::MathOverflow)?;
        let recent_reentries = pos
            .reentry_times
            .iter()
            .filter(|&&ts| ts > 0 && ts > day_cutoff)
            .count();
        require!(
            recent_reentries < pos.max_reentries_per_day as usize,
            BandError::DailyReentryCapReached
        );

        if pos.status == 2 {
            require!(
                is_in_reentry_zone(
                    pool.base_reserve,
                    pool.quote_reserve,
                    pos.centre_base,
                    pos.centre_quote,
                    pos.lower_bps,
                    pos.upper_bps,
                    pos.hysteresis_bps,
                )?,
                BandError::BandConditionNotMet
            );
        }

        if pos.status == 0 || pos.trailing {
            pos.centre_base = pool.base_reserve;
            pos.centre_quote = pool.quote_reserve;
        }

        // Enforce fee budget and auth rent invariants
        let rem_budget = pos
            .fee_budget
            .checked_sub(pos.fee_paid)
            .ok_or(BandError::InsufficientFeeBudget)?;
        let min_budget_needed = cfg
            .fee_entry_lamports
            .checked_add(cfg.fee_exit_lamports)
            .and_then(|v| v.checked_add(cfg.close_reward_lamports))
            .ok_or(BandError::MathOverflow)?;
        require!(rem_budget >= min_budget_needed, BandError::InsufficientFeeBudget);

        let rent_min = Rent::get()?.minimum_balance(0);
        let post_auth_lamports = ctx
            .accounts
            .auth
            .lamports()
            .checked_sub(cfg.fee_entry_lamports)
            .ok_or(BandError::InsufficientFeeBudget)?;
        let min_auth_post = rent_min
            .checked_add(cfg.fee_exit_lamports)
            .and_then(|v| v.checked_add(cfg.close_reward_lamports))
            .ok_or(BandError::MathOverflow)?;
        require!(post_auth_lamports >= min_auth_post, BandError::InsufficientFeeBudget);

        let pos_key = pos.key();
        let auth_seeds: &[&[&[u8]]] = &[&[b"auth", pos_key.as_ref(), &[pos.auth_bump]]];

        let b_0 = ctx.accounts.base_escrow.amount as u128;
        let q_0 = ctx.accounts.quote_escrow.amount as u128;
        let b_pool = pool.base_reserve as u128;
        let q_pool = pool.quote_reserve as u128;
        let amm_cfg = &ctx.accounts.amm_config;

        let lhs_ratio = b_0.checked_mul(q_pool).ok_or(BandError::MathOverflow)?;
        let rhs_ratio = q_0.checked_mul(b_pool).ok_or(BandError::MathOverflow)?;

        if lhs_ratio < rhs_ratio {
            // Excess quote -> buy base
            let (base_out, max_quote_in) = find_rebalance_buy(
                b_0,
                q_0,
                b_pool,
                q_pool,
                amm_cfg.lp_fee_bps,
                amm_cfg.protocol_fee_bps,
                amm_cfg.creator_fee_bps,
            )?;
            if base_out > 0 {
                let spot_quote = q_pool
                    .checked_mul(base_out as u128)
                    .ok_or(BandError::MathOverflow)?
                    / b_pool;
                if spot_quote > 0 {
                    let overhead = (max_quote_in as u128).saturating_sub(spot_quote);
                    let cost_bps = ceil_div(
                        overhead
                            .checked_mul(BPS_DENOMINATOR)
                            .ok_or(BandError::MathOverflow)?,
                        spot_quote,
                    )?;
                    require!(cost_bps <= pos.max_cost_bps as u128, BandError::CostTooHigh);
                }

                let cpi_accounts = juice_amm::cpi::accounts::SwapOp {
                    user: ctx.accounts.auth.to_account_info(),
                    global_config: ctx.accounts.amm_config.to_account_info(),
                    pool: ctx.accounts.pool.to_account_info(),
                    pool_base_token_account: ctx.accounts.pool_base_token_account.to_account_info(),
                    pool_quote_token_account: ctx.accounts.pool_quote_token_account.to_account_info(),
                    user_base_token_account: ctx.accounts.base_escrow.to_account_info(),
                    user_quote_token_account: ctx.accounts.quote_escrow.to_account_info(),
                    protocol_fee_token_account: ctx.accounts.protocol_fee_token_account.to_account_info(),
                    creator_fee_token_account: ctx.accounts.creator_fee_token_account.to_account_info(),
                    token_program: ctx.accounts.token_program.to_account_info(),
                };
                juice_amm::cpi::buy(
                    CpiContext::new_with_signer(
                        ctx.accounts.amm_program.to_account_info(),
                        cpi_accounts,
                        auth_seeds,
                    ),
                    base_out,
                    max_quote_in,
                )?;
                ctx.accounts.pool.reload()?;
                ctx.accounts.base_escrow.reload()?;
                ctx.accounts.quote_escrow.reload()?;
            }
        } else if lhs_ratio > rhs_ratio {
            // Excess base -> sell base
            let (base_in, min_quote_out) = find_rebalance_sell(
                b_0,
                q_0,
                b_pool,
                q_pool,
                amm_cfg.lp_fee_bps,
                amm_cfg.protocol_fee_bps,
                amm_cfg.creator_fee_bps,
            )?;
            if base_in > 0 && min_quote_out > 0 {
                let spot_quote = q_pool
                    .checked_mul(base_in as u128)
                    .ok_or(BandError::MathOverflow)?
                    / b_pool;
                if spot_quote > 0 {
                    let overhead = spot_quote.saturating_sub(min_quote_out as u128);
                    let cost_bps = ceil_div(
                        overhead
                            .checked_mul(BPS_DENOMINATOR)
                            .ok_or(BandError::MathOverflow)?,
                        spot_quote,
                    )?;
                    require!(cost_bps <= pos.max_cost_bps as u128, BandError::CostTooHigh);
                }

                let cpi_accounts = juice_amm::cpi::accounts::SwapOp {
                    user: ctx.accounts.auth.to_account_info(),
                    global_config: ctx.accounts.amm_config.to_account_info(),
                    pool: ctx.accounts.pool.to_account_info(),
                    pool_base_token_account: ctx.accounts.pool_base_token_account.to_account_info(),
                    pool_quote_token_account: ctx.accounts.pool_quote_token_account.to_account_info(),
                    user_base_token_account: ctx.accounts.base_escrow.to_account_info(),
                    user_quote_token_account: ctx.accounts.quote_escrow.to_account_info(),
                    protocol_fee_token_account: ctx.accounts.protocol_fee_token_account.to_account_info(),
                    creator_fee_token_account: ctx.accounts.creator_fee_token_account.to_account_info(),
                    token_program: ctx.accounts.token_program.to_account_info(),
                };
                juice_amm::cpi::sell(
                    CpiContext::new_with_signer(
                        ctx.accounts.amm_program.to_account_info(),
                        cpi_accounts,
                        auth_seeds,
                    ),
                    base_in,
                    min_quote_out,
                )?;
                ctx.accounts.pool.reload()?;
                ctx.accounts.base_escrow.reload()?;
                ctx.accounts.quote_escrow.reload()?;
            }
        }

        // Compute max LP tokens deliverable from escrow balances
        let b_esc = ctx.accounts.base_escrow.amount;
        let q_esc = ctx.accounts.quote_escrow.amount;
        let p_b = ctx.accounts.pool.base_reserve;
        let p_q = ctx.accounts.pool.quote_reserve;
        let p_lp = ctx.accounts.pool.lp_supply;

        let lp_from_base = (b_esc as u128)
            .checked_mul(p_lp as u128)
            .ok_or(BandError::MathOverflow)?
            / (p_b as u128);
        let lp_from_quote = (q_esc as u128)
            .checked_mul(p_lp as u128)
            .ok_or(BandError::MathOverflow)?
            / (p_q as u128);
        let mut lp_out = u64::try_from(lp_from_base.min(lp_from_quote))
            .map_err(|_| BandError::MathOverflow)?;

        while lp_out > 0 {
            let need_b = ceil_div(
                (lp_out as u128)
                    .checked_mul(p_b as u128)
                    .ok_or(BandError::MathOverflow)?,
                p_lp as u128,
            )?;
            let need_q = ceil_div(
                (lp_out as u128)
                    .checked_mul(p_q as u128)
                    .ok_or(BandError::MathOverflow)?,
                p_lp as u128,
            )?;
            if need_b <= b_esc as u128 && need_q <= q_esc as u128 {
                break;
            }
            lp_out -= 1;
        }

        require!(lp_out > 0 && lp_out >= min_lp_out, BandError::SlippageExceeded);

        let deposit_accounts = juice_amm::cpi::accounts::LiquidityOp {
            user: ctx.accounts.auth.to_account_info(),
            pool: ctx.accounts.pool.to_account_info(),
            lp_mint: ctx.accounts.lp_mint.to_account_info(),
            pool_base_token_account: ctx.accounts.pool_base_token_account.to_account_info(),
            pool_quote_token_account: ctx.accounts.pool_quote_token_account.to_account_info(),
            user_base_token_account: ctx.accounts.base_escrow.to_account_info(),
            user_quote_token_account: ctx.accounts.quote_escrow.to_account_info(),
            user_lp_token_account: ctx.accounts.lp_escrow.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
        };
        juice_amm::cpi::deposit(
            CpiContext::new_with_signer(
                ctx.accounts.amm_program.to_account_info(),
                deposit_accounts,
                auth_seeds,
            ),
            lp_out,
            b_esc,
            q_esc,
        )?;

        if cfg.fee_entry_lamports > 0 {
            system_program::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.auth.to_account_info(),
                        to: ctx.accounts.keeper.to_account_info(),
                    },
                    auth_seeds,
                ),
                cfg.fee_entry_lamports,
            )?;
        }

        pos.status = 1;
        pos.last_action_at = now;
        pos.reentries = pos.reentries.checked_add(1).ok_or(BandError::MathOverflow)?;
        pos.reentry_times.rotate_right(1);
        pos.reentry_times[0] = now;
        pos.fee_paid = pos
            .fee_paid
            .checked_add(cfg.fee_entry_lamports)
            .ok_or(BandError::MathOverflow)?;

        emit!(Entered {
            position: pos_key,
            pool: pos.pool,
            lp_out,
            centre_base: pos.centre_base,
            centre_quote: pos.centre_quote,
            timestamp: now,
        });

        Ok(())
    }

    pub fn exit_band(
        ctx: Context<KeeperBandOp>,
        min_base_out: u64,
        min_quote_out: u64,
    ) -> Result<()> {
        let cfg = &ctx.accounts.band_config;
        let now = Clock::get()?.unix_timestamp;
        let pos = &mut ctx.accounts.position;
        require!(pos.status == 1, BandError::InvalidStatus);

        let pool = &ctx.accounts.pool;
        let breach = check_exit_breach(
            pool.base_reserve,
            pool.quote_reserve,
            pos.centre_base,
            pos.centre_quote,
            pos.lower_bps,
            pos.upper_bps,
            pos.hysteresis_bps,
        )?;
        let low_liq = pool.quote_reserve < cfg.min_real_quote;
        let expired = now >= pos.expires_at;

        require!(
            breach.is_some() || low_liq || expired,
            BandError::BandConditionNotMet
        );

        let lp_amt = ctx.accounts.lp_escrow.amount;
        let lp_to_withdraw = u64::try_from(
            (lp_amt as u128)
                .checked_mul(pos.withdraw_bps as u128)
                .ok_or(BandError::MathOverflow)?
                / BPS_DENOMINATOR,
        )
        .map_err(|_| BandError::MathOverflow)?;
        require!(lp_to_withdraw > 0, BandError::ZeroAmount);

        let pos_key = pos.key();
        let auth_seeds: &[&[&[u8]]] = &[&[b"auth", pos_key.as_ref(), &[pos.auth_bump]]];

        let withdraw_accounts = juice_amm::cpi::accounts::LiquidityOp {
            user: ctx.accounts.auth.to_account_info(),
            pool: ctx.accounts.pool.to_account_info(),
            lp_mint: ctx.accounts.lp_mint.to_account_info(),
            pool_base_token_account: ctx.accounts.pool_base_token_account.to_account_info(),
            pool_quote_token_account: ctx.accounts.pool_quote_token_account.to_account_info(),
            user_base_token_account: ctx.accounts.base_escrow.to_account_info(),
            user_quote_token_account: ctx.accounts.quote_escrow.to_account_info(),
            user_lp_token_account: ctx.accounts.lp_escrow.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
        };
        juice_amm::cpi::withdraw(
            CpiContext::new_with_signer(
                ctx.accounts.amm_program.to_account_info(),
                withdraw_accounts,
                auth_seeds,
            ),
            lp_to_withdraw,
            min_base_out,
            min_quote_out,
        )?;

        ctx.accounts.pool.reload()?;
        ctx.accounts.base_escrow.reload()?;
        ctx.accounts.quote_escrow.reload()?;

        // Only swap to single out-of-range asset when wait_mode == 1 AND spot price actually breached band
        if pos.wait_mode == 1 {
            if let Some(side) = breach {
                let p_b = ctx.accounts.pool.base_reserve as u128;
                let p_q = ctx.accounts.pool.quote_reserve as u128;
                let amm_cfg = &ctx.accounts.amm_config;
                match side {
                    BreachSide::Below => {
                        let q_avail = ctx.accounts.quote_escrow.amount;
                        if q_avail > 0 && p_b > 1 {
                            let (base_out, total_in) = find_max_buy_within_quote(
                                q_avail,
                                p_b,
                                p_q,
                                amm_cfg.lp_fee_bps,
                                amm_cfg.protocol_fee_bps,
                                amm_cfg.creator_fee_bps,
                            )?;
                            if base_out > 0 {
                                let spot_quote = p_q
                                    .checked_mul(base_out as u128)
                                    .ok_or(BandError::MathOverflow)?
                                    / p_b;
                                if spot_quote > 0 {
                                    let overhead = (total_in as u128).saturating_sub(spot_quote);
                                    let cost_bps = ceil_div(
                                        overhead
                                            .checked_mul(BPS_DENOMINATOR)
                                            .ok_or(BandError::MathOverflow)?,
                                        spot_quote,
                                    )?;
                                    require!(cost_bps <= pos.max_cost_bps as u128, BandError::CostTooHigh);
                                }
                                let cpi_accounts = juice_amm::cpi::accounts::SwapOp {
                                    user: ctx.accounts.auth.to_account_info(),
                                    global_config: ctx.accounts.amm_config.to_account_info(),
                                    pool: ctx.accounts.pool.to_account_info(),
                                    pool_base_token_account: ctx.accounts.pool_base_token_account.to_account_info(),
                                    pool_quote_token_account: ctx.accounts.pool_quote_token_account.to_account_info(),
                                    user_base_token_account: ctx.accounts.base_escrow.to_account_info(),
                                    user_quote_token_account: ctx.accounts.quote_escrow.to_account_info(),
                                    protocol_fee_token_account: ctx.accounts.protocol_fee_token_account.to_account_info(),
                                    creator_fee_token_account: ctx.accounts.creator_fee_token_account.to_account_info(),
                                    token_program: ctx.accounts.token_program.to_account_info(),
                                };
                                juice_amm::cpi::buy(
                                    CpiContext::new_with_signer(
                                        ctx.accounts.amm_program.to_account_info(),
                                        cpi_accounts,
                                        auth_seeds,
                                    ),
                                    base_out,
                                    total_in,
                                )?;
                            }
                        }
                    }
                    BreachSide::Above => {
                        let b_avail = ctx.accounts.base_escrow.amount;
                        if b_avail > 0 && p_q > 0 {
                            let (user_quote_out, _) = compute_sell_out(
                                b_avail,
                                p_b,
                                p_q,
                                amm_cfg.lp_fee_bps,
                                amm_cfg.protocol_fee_bps,
                                amm_cfg.creator_fee_bps,
                            )?;
                            if user_quote_out > 0 {
                                let spot_quote = p_q
                                    .checked_mul(b_avail as u128)
                                    .ok_or(BandError::MathOverflow)?
                                    / p_b;
                                if spot_quote > 0 {
                                    let overhead = spot_quote.saturating_sub(user_quote_out as u128);
                                    let cost_bps = ceil_div(
                                        overhead
                                            .checked_mul(BPS_DENOMINATOR)
                                            .ok_or(BandError::MathOverflow)?,
                                        spot_quote,
                                    )?;
                                    require!(cost_bps <= pos.max_cost_bps as u128, BandError::CostTooHigh);
                                }
                                let cpi_accounts = juice_amm::cpi::accounts::SwapOp {
                                    user: ctx.accounts.auth.to_account_info(),
                                    global_config: ctx.accounts.amm_config.to_account_info(),
                                    pool: ctx.accounts.pool.to_account_info(),
                                    pool_base_token_account: ctx.accounts.pool_base_token_account.to_account_info(),
                                    pool_quote_token_account: ctx.accounts.pool_quote_token_account.to_account_info(),
                                    user_base_token_account: ctx.accounts.base_escrow.to_account_info(),
                                    user_quote_token_account: ctx.accounts.quote_escrow.to_account_info(),
                                    protocol_fee_token_account: ctx.accounts.protocol_fee_token_account.to_account_info(),
                                    creator_fee_token_account: ctx.accounts.creator_fee_token_account.to_account_info(),
                                    token_program: ctx.accounts.token_program.to_account_info(),
                                };
                                juice_amm::cpi::sell(
                                    CpiContext::new_with_signer(
                                        ctx.accounts.amm_program.to_account_info(),
                                        cpi_accounts,
                                        auth_seeds,
                                    ),
                                    b_avail,
                                    user_quote_out,
                                )?;
                            }
                        }
                    }
                }
            }
        }

        if cfg.fee_exit_lamports > 0 {
            let min_auth_for_fee = Rent::get()?
                .minimum_balance(0)
                .checked_add(cfg.fee_exit_lamports)
                .ok_or(BandError::MathOverflow)?;
            if ctx.accounts.auth.lamports() >= min_auth_for_fee {
                system_program::transfer(
                    CpiContext::new_with_signer(
                        ctx.accounts.system_program.to_account_info(),
                        system_program::Transfer {
                            from: ctx.accounts.auth.to_account_info(),
                            to: ctx.accounts.keeper.to_account_info(),
                        },
                        auth_seeds,
                    ),
                    cfg.fee_exit_lamports,
                )?;
                pos.fee_paid = pos
                    .fee_paid
                    .checked_add(cfg.fee_exit_lamports)
                    .ok_or(BandError::MathOverflow)?;
            }
        }

        pos.status = 2;
        pos.last_action_at = now;
        pos.exits = pos.exits.checked_add(1).ok_or(BandError::MathOverflow)?;

        emit!(Exited {
            position: pos_key,
            pool: pos.pool,
            lp_withdrawn: lp_to_withdraw,
            timestamp: now,
        });

        Ok(())
    }

    pub fn owner_withdraw(ctx: Context<OwnerWithdrawBand>, deactivate: bool) -> Result<()> {
        let pos = &mut ctx.accounts.position;
        let lp_amt = ctx.accounts.lp_escrow.amount;

        if lp_amt > 0 {
            let pos_key = pos.key();
            let auth_seeds: &[&[&[u8]]] = &[&[b"auth", pos_key.as_ref(), &[pos.auth_bump]]];

            let withdraw_accounts = juice_amm::cpi::accounts::LiquidityOp {
                user: ctx.accounts.auth.to_account_info(),
                pool: ctx.accounts.pool.to_account_info(),
                lp_mint: ctx.accounts.lp_mint.to_account_info(),
                pool_base_token_account: ctx.accounts.pool_base_token_account.to_account_info(),
                pool_quote_token_account: ctx.accounts.pool_quote_token_account.to_account_info(),
                user_base_token_account: ctx.accounts.base_escrow.to_account_info(),
                user_quote_token_account: ctx.accounts.quote_escrow.to_account_info(),
                user_lp_token_account: ctx.accounts.lp_escrow.to_account_info(),
                token_program: ctx.accounts.token_program.to_account_info(),
            };
            juice_amm::cpi::withdraw(
                CpiContext::new_with_signer(
                    ctx.accounts.amm_program.to_account_info(),
                    withdraw_accounts,
                    auth_seeds,
                ),
                lp_amt,
                0,
                0,
            )?;
        }

        if deactivate {
            pos.active = false;
        }
        if pos.status == 1 {
            pos.status = 2;
        }
        Ok(())
    }

    pub fn close(ctx: Context<CloseBandPosition>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cfg = &mut ctx.accounts.band_config;
        let pos = &ctx.accounts.position;
        let caller_key = ctx.accounts.caller.key();
        let owner_key = ctx.accounts.owner.key();

        let is_keeper_close = caller_key != owner_key;
        if is_keeper_close {
            require_keys_eq!(caller_key, cfg.keeper, BandError::Unauthorized);
            require!(now >= pos.expires_at, BandError::PositionNotExpired);
        }

        let pos_key = pos.key();
        let auth_seeds: &[&[&[u8]]] = &[&[b"auth", pos_key.as_ref(), &[pos.auth_bump]]];

        // Return any remaining base, quote, and LP tokens to owner
        let base_rem = ctx.accounts.base_escrow.amount;
        if base_rem > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.base_escrow.to_account_info(),
                        to: ctx.accounts.owner_base_token.to_account_info(),
                        authority: ctx.accounts.auth.to_account_info(),
                    },
                    auth_seeds,
                ),
                base_rem,
            )?;
        }

        let quote_rem = ctx.accounts.quote_escrow.amount;
        if quote_rem > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.quote_escrow.to_account_info(),
                        to: ctx.accounts.owner_quote_token.to_account_info(),
                        authority: ctx.accounts.auth.to_account_info(),
                    },
                    auth_seeds,
                ),
                quote_rem,
            )?;
        }

        let lp_rem = ctx.accounts.lp_escrow.amount;
        if lp_rem > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.lp_escrow.to_account_info(),
                        to: ctx.accounts.owner_lp_token.to_account_info(),
                        authority: ctx.accounts.auth.to_account_info(),
                    },
                    auth_seeds,
                ),
                lp_rem,
            )?;
        }

        // Close all 3 escrow token accounts back to owner
        for escrow_info in [
            ctx.accounts.base_escrow.to_account_info(),
            ctx.accounts.quote_escrow.to_account_info(),
            ctx.accounts.lp_escrow.to_account_info(),
        ] {
            token::close_account(CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                CloseAccount {
                    account: escrow_info,
                    destination: ctx.accounts.owner.to_account_info(),
                    authority: ctx.accounts.auth.to_account_info(),
                },
                auth_seeds,
            ))?;
        }

        // Pay close reward to keeper if closed by keeper post-expiry
        if is_keeper_close && cfg.close_reward_lamports > 0 {
            let reward = cfg.close_reward_lamports.min(ctx.accounts.auth.lamports());
            if reward > 0 {
                system_program::transfer(
                    CpiContext::new_with_signer(
                        ctx.accounts.system_program.to_account_info(),
                        system_program::Transfer {
                            from: ctx.accounts.auth.to_account_info(),
                            to: ctx.accounts.keeper.to_account_info(),
                        },
                        auth_seeds,
                    ),
                    reward,
                )?;
            }
        }

        // Drain all remaining auth lamports back to owner
        let auth_rem = ctx.accounts.auth.lamports();
        if auth_rem > 0 {
            system_program::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.auth.to_account_info(),
                        to: ctx.accounts.owner.to_account_info(),
                    },
                    auth_seeds,
                ),
                auth_rem,
            )?;
        }

        cfg.total_open_lamports = cfg
            .total_open_lamports
            .checked_sub(pos.deposit_lamports)
            .ok_or(BandError::AccountingUnderflow)?;
        ctx.accounts.owner_stats.open_lamports = ctx
            .accounts
            .owner_stats
            .open_lamports
            .checked_sub(pos.deposit_lamports)
            .ok_or(BandError::AccountingUnderflow)?;

        emit!(Closed {
            position: pos_key,
            owner: owner_key,
            base_returned: base_rem,
            quote_returned: quote_rem,
            lp_returned: lp_rem,
            timestamp: now,
        });

        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BreachSide {
    Below,
    Above,
}

#[allow(clippy::too_many_arguments)]
fn validate_band_params(
    cfg: &BandConfig,
    pool_fee_bps: u16,
    lower_bps: u16,
    upper_bps: u16,
    hysteresis_bps: u16,
    withdraw_bps: u16,
    wait_mode: u8,
    min_gap_secs: i64,
    max_reentries_per_day: u8,
    max_cost_bps: u16,
) -> Result<()> {
    require!((500..=5_000).contains(&lower_bps), BandError::InvalidBandWidth);
    require!((500..=5_000).contains(&upper_bps), BandError::InvalidBandWidth);
    let min_side = lower_bps.min(upper_bps);
    require!(
        (100..=1_000).contains(&hysteresis_bps) && hysteresis_bps.saturating_mul(2) <= min_side,
        BandError::InvalidHysteresis
    );
    require!((5_000..=10_000).contains(&withdraw_bps), BandError::InvalidWithdrawBps);
    require!(wait_mode <= 1, BandError::InvalidWaitMode);

    let gap_floor = if cfg.min_gap_secs < 1_800 {
        cfg.min_gap_secs
    } else {
        1_800
    };
    require!(
        min_gap_secs >= gap_floor && min_gap_secs <= 604_800,
        BandError::InvalidMinGap
    );
    require!((1..=6).contains(&max_reentries_per_day), BandError::InvalidMaxReentries);

    let min_cost_bps = pool_fee_bps
        .checked_add(cfg.protocol_fee_bps)
        .and_then(|v| v.checked_add(30))
        .ok_or(BandError::MathOverflow)?;
    require!(
        (50..=300).contains(&max_cost_bps) && max_cost_bps >= min_cost_bps,
        BandError::InvalidMaxCost
    );
    Ok(())
}

fn check_exit_breach(
    s_b: u64,
    s_q: u64,
    c_b: u64,
    c_q: u64,
    lower_bps: u16,
    upper_bps: u16,
    hysteresis_bps: u16,
) -> Result<Option<BreachSide>> {
    let lhs = (s_q as u128)
        .checked_mul(c_b as u128)
        .and_then(|v| v.checked_mul(BPS_DENOMINATOR))
        .ok_or(BandError::MathOverflow)?;
    let rhs_base = (c_q as u128)
        .checked_mul(s_b as u128)
        .ok_or(BandError::MathOverflow)?;

    let low_factor = BPS_DENOMINATOR
        .checked_sub((lower_bps + hysteresis_bps) as u128)
        .ok_or(BandError::MathOverflow)?;
    let high_factor = BPS_DENOMINATOR
        .checked_add((upper_bps + hysteresis_bps) as u128)
        .ok_or(BandError::MathOverflow)?;

    let low_thresh = rhs_base.checked_mul(low_factor).ok_or(BandError::MathOverflow)?;
    let high_thresh = rhs_base.checked_mul(high_factor).ok_or(BandError::MathOverflow)?;

    if lhs < low_thresh {
        Ok(Some(BreachSide::Below))
    } else if lhs > high_thresh {
        Ok(Some(BreachSide::Above))
    } else {
        Ok(None)
    }
}

fn is_in_reentry_zone(
    s_b: u64,
    s_q: u64,
    c_b: u64,
    c_q: u64,
    lower_bps: u16,
    upper_bps: u16,
    hysteresis_bps: u16,
) -> Result<bool> {
    let lhs = (s_q as u128)
        .checked_mul(c_b as u128)
        .and_then(|v| v.checked_mul(BPS_DENOMINATOR))
        .ok_or(BandError::MathOverflow)?;
    let rhs_base = (c_q as u128)
        .checked_mul(s_b as u128)
        .ok_or(BandError::MathOverflow)?;

    let low_factor = BPS_DENOMINATOR
        .checked_sub(lower_bps as u128)
        .and_then(|v| v.checked_add(hysteresis_bps as u128))
        .ok_or(BandError::MathOverflow)?;
    let high_factor = BPS_DENOMINATOR
        .checked_add(upper_bps as u128)
        .and_then(|v| v.checked_sub(hysteresis_bps as u128))
        .ok_or(BandError::MathOverflow)?;

    let low_thresh = rhs_base.checked_mul(low_factor).ok_or(BandError::MathOverflow)?;
    let high_thresh = rhs_base.checked_mul(high_factor).ok_or(BandError::MathOverflow)?;

    Ok(lhs >= low_thresh && lhs <= high_thresh)
}

fn ceil_div(num: u128, den: u128) -> Result<u128> {
    require!(den > 0, BandError::MathOverflow);
    let adj = num.checked_add(den - 1).ok_or(BandError::MathOverflow)?;
    Ok(adj / den)
}

fn compute_buy_quote(
    base_out: u64,
    b_pool: u128,
    q_pool: u128,
    lp_bps: u16,
    prot_bps: u16,
    cre_bps: u16,
) -> Result<(u128, u128)> {
    let bo = base_out as u128;
    let den = b_pool.checked_sub(bo).ok_or(BandError::MathOverflow)?;
    let q_net = ceil_div(q_pool.checked_mul(bo).ok_or(BandError::MathOverflow)?, den)?;
    let lp_f = ceil_div(
        q_net
            .checked_mul(lp_bps as u128)
            .ok_or(BandError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    let prot_f = ceil_div(
        q_net
            .checked_mul(prot_bps as u128)
            .ok_or(BandError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    let cre_f = ceil_div(
        q_net
            .checked_mul(cre_bps as u128)
            .ok_or(BandError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    let total_in = q_net
        .checked_add(lp_f)
        .and_then(|v| v.checked_add(prot_f))
        .and_then(|v| v.checked_add(cre_f))
        .ok_or(BandError::MathOverflow)?;
    let pool_in = q_net.checked_add(lp_f).ok_or(BandError::MathOverflow)?;
    Ok((total_in, pool_in))
}

fn compute_sell_out(
    base_in: u64,
    b_pool: u128,
    q_pool: u128,
    lp_bps: u16,
    prot_bps: u16,
    cre_bps: u16,
) -> Result<(u64, u128)> {
    let bi = base_in as u128;
    let den = b_pool.checked_add(bi).ok_or(BandError::MathOverflow)?;
    let q_gross = q_pool.checked_mul(bi).ok_or(BandError::MathOverflow)? / den;
    let lp_f = ceil_div(
        q_gross
            .checked_mul(lp_bps as u128)
            .ok_or(BandError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    let prot_f = ceil_div(
        q_gross
            .checked_mul(prot_bps as u128)
            .ok_or(BandError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    let cre_f = ceil_div(
        q_gross
            .checked_mul(cre_bps as u128)
            .ok_or(BandError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    let total_fees = lp_f
        .checked_add(prot_f)
        .and_then(|v| v.checked_add(cre_f))
        .ok_or(BandError::MathOverflow)?;
    if q_gross <= total_fees {
        return Ok((0, 0));
    }
    let user_out = u64::try_from(q_gross - total_fees).map_err(|_| BandError::MathOverflow)?;
    let pool_out = q_gross - lp_f;
    Ok((user_out, pool_out))
}

fn find_rebalance_buy(
    b_0: u128,
    q_0: u128,
    b_pool: u128,
    q_pool: u128,
    lp_bps: u16,
    prot_bps: u16,
    cre_bps: u16,
) -> Result<(u64, u64)> {
    let mut lo: u128 = 0;
    let mut hi: u128 = q_0;
    for _ in 0..64 {
        if hi - lo <= 1 {
            break;
        }
        let mid = lo + (hi - lo) / 2;
        let Some(base_num) = b_pool.checked_mul(mid) else {
            hi = mid;
            continue;
        };
        let Some(base_den) = q_pool.checked_add(mid) else {
            hi = mid;
            continue;
        };
        let base_out = base_num / base_den;
        if base_out == 0 {
            lo = mid;
            continue;
        }
        if base_out >= b_pool {
            hi = mid;
            continue;
        }
        let Ok((total_in, pool_in)) =
            compute_buy_quote(base_out as u64, b_pool, q_pool, lp_bps, prot_bps, cre_bps)
        else {
            hi = mid;
            continue;
        };
        if total_in > q_0 {
            hi = mid;
            continue;
        }
        let rhs = q_0
            .checked_sub(total_in)
            .and_then(|q_after| {
                b_pool
                    .checked_sub(base_out)
                    .and_then(|b_after| q_after.checked_mul(b_after))
            })
            .ok_or(BandError::MathOverflow)?;
        let Some(lhs) = b_0.checked_add(base_out).and_then(|b_after| {
            q_pool
                .checked_add(pool_in)
                .and_then(|q_after| b_after.checked_mul(q_after))
        }) else {
            hi = mid;
            continue;
        };
        if lhs <= rhs {
            lo = mid;
        } else {
            hi = mid;
        }
    }

    let mut best_base: u64 = 0;
    let mut best_in: u64 = 0;
    let mut best_diff: u128 = u128::MAX;
    for q_swap in [lo, hi] {
        let Some(base_num) = b_pool.checked_mul(q_swap) else {
            continue;
        };
        let Some(base_den) = q_pool.checked_add(q_swap) else {
            continue;
        };
        let base_out = base_num / base_den;
        if base_out == 0 || base_out >= b_pool {
            continue;
        }
        let Ok((total_in, pool_in)) =
            compute_buy_quote(base_out as u64, b_pool, q_pool, lp_bps, prot_bps, cre_bps)
        else {
            continue;
        };
        if total_in <= q_0 {
            let Some(lhs) = b_0.checked_add(base_out).and_then(|b_after| {
                q_pool
                    .checked_add(pool_in)
                    .and_then(|q_after| b_after.checked_mul(q_after))
            }) else {
                continue;
            };
            let Some(rhs) = q_0.checked_sub(total_in).and_then(|q_after| {
                b_pool
                    .checked_sub(base_out)
                    .and_then(|b_after| q_after.checked_mul(b_after))
            }) else {
                continue;
            };
            let diff = lhs.abs_diff(rhs);
            if diff < best_diff {
                best_diff = diff;
                best_base = base_out as u64;
                best_in = u64::try_from(total_in).map_err(|_| BandError::MathOverflow)?;
            }
        }
    }
    Ok((best_base, best_in))
}

fn find_rebalance_sell(
    b_0: u128,
    q_0: u128,
    b_pool: u128,
    q_pool: u128,
    lp_bps: u16,
    prot_bps: u16,
    cre_bps: u16,
) -> Result<(u64, u64)> {
    let mut lo: u128 = 0;
    let mut hi: u128 = b_0;
    for _ in 0..64 {
        if hi - lo <= 1 {
            break;
        }
        let mid = lo + (hi - lo) / 2;
        if mid == 0 {
            lo = mid;
            continue;
        }
        let Ok((user_out, pool_out)) =
            compute_sell_out(mid as u64, b_pool, q_pool, lp_bps, prot_bps, cre_bps)
        else {
            hi = mid;
            continue;
        };
        if pool_out >= q_pool {
            hi = mid;
            continue;
        }
        let lhs = b_0
            .checked_sub(mid)
            .and_then(|b_after| {
                q_pool
                    .checked_sub(pool_out)
                    .and_then(|q_after| b_after.checked_mul(q_after))
            })
            .ok_or(BandError::MathOverflow)?;
        let Some(rhs) = q_0.checked_add(user_out as u128).and_then(|q_after| {
            b_pool
                .checked_add(mid)
                .and_then(|b_after| q_after.checked_mul(b_after))
        }) else {
            hi = mid;
            continue;
        };
        if lhs >= rhs {
            lo = mid;
        } else {
            hi = mid;
        }
    }

    let mut best_base: u64 = 0;
    let mut best_out: u64 = 0;
    let mut best_diff: u128 = u128::MAX;
    for base_in in [lo, hi] {
        if base_in == 0 {
            continue;
        }
        let Ok((user_out, pool_out)) =
            compute_sell_out(base_in as u64, b_pool, q_pool, lp_bps, prot_bps, cre_bps)
        else {
            continue;
        };
        if user_out > 0 && pool_out < q_pool {
            let Some(lhs) = b_0.checked_sub(base_in).and_then(|b_after| {
                q_pool
                    .checked_sub(pool_out)
                    .and_then(|q_after| b_after.checked_mul(q_after))
            }) else {
                continue;
            };
            let Some(rhs) = q_0.checked_add(user_out as u128).and_then(|q_after| {
                b_pool
                    .checked_add(base_in)
                    .and_then(|b_after| q_after.checked_mul(b_after))
            }) else {
                continue;
            };
            let diff = lhs.abs_diff(rhs);
            if diff < best_diff {
                best_diff = diff;
                best_base = base_in as u64;
                best_out = user_out;
            }
        }
    }
    Ok((best_base, best_out))
}

fn find_max_buy_within_quote(
    q_avail: u64,
    b_pool: u128,
    q_pool: u128,
    lp_bps: u16,
    prot_bps: u16,
    cre_bps: u16,
) -> Result<(u64, u64)> {
    let mut lo: u128 = 0;
    let mut hi: u128 = b_pool.saturating_sub(1);
    let mut best_base: u64 = 0;
    let mut best_in: u64 = 0;
    for _ in 0..64 {
        if lo > hi {
            break;
        }
        let mid = lo + (hi - lo) / 2;
        if mid == 0 {
            lo = 1;
            continue;
        }
        match compute_buy_quote(mid as u64, b_pool, q_pool, lp_bps, prot_bps, cre_bps) {
            Ok((total_in, _)) if total_in <= q_avail as u128 => {
                best_base = mid as u64;
                best_in = total_in as u64;
                lo = mid + 1;
            }
            _ => {
                hi = mid.saturating_sub(1);
            }
        }
    }
    Ok((best_base, best_in))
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
        system_program::allocate(
            CpiContext::new_with_signer(
                system_program.clone(),
                system_program::Allocate {
                    account_to_allocate: account.clone(),
                },
                &[seeds],
            ),
            TokenAccount::LEN as u64,
        )?;
        system_program::assign(
            CpiContext::new_with_signer(
                system_program.clone(),
                system_program::Assign {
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
pub struct InitBandConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init_if_needed,
        payer = admin,
        space = 8 + BandConfig::INIT_SPACE,
        seeds = [b"band_config"],
        bump
    )]
    pub band_config: Box<Account<'info, BandConfig>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RecordObservation<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub pool: Box<Account<'info, juice_amm::Pool>>,
    #[account(
        init_if_needed,
        payer = payer,
        space = 8 + BandObs::INIT_SPACE,
        seeds = [b"obs", pool.key().as_ref()],
        bump
    )]
    pub band_obs: Box<Account<'info, BandObs>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct CreatePosition<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [b"band_config"], bump = band_config.bump)]
    pub band_config: Box<Account<'info, BandConfig>>,
    #[account(seeds = [b"global_config"], bump = amm_config.bump, seeds::program = juice_amm::ID)]
    pub amm_config: Box<Account<'info, juice_amm::GlobalConfig>>,
    pub pool: Box<Account<'info, juice_amm::Pool>>,
    #[account(address = pool.base_mint)]
    pub base_mint: Box<Account<'info, Mint>>,
    #[account(address = pool.quote_mint)]
    pub quote_mint: Box<Account<'info, Mint>>,
    #[account(address = pool.lp_mint)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(
        init,
        payer = owner,
        space = 8 + Position::INIT_SPACE,
        seeds = [b"band".as_ref(), owner.key().as_ref(), &nonce.to_le_bytes()[..]],
        bump
    )]
    pub position: Box<Account<'info, Position>>,
    /// CHECK: 0-byte system PDA serving as escrow authority & CPI signer
    #[account(
        mut,
        seeds = [b"auth", position.key().as_ref()],
        bump
    )]
    pub auth: UncheckedAccount<'info>,
    /// CHECK: initialized as SPL TokenAccount via init_pda_token_account
    #[account(
        mut,
        seeds = [b"base", position.key().as_ref()],
        bump,
    )]
    pub base_escrow: UncheckedAccount<'info>,
    /// CHECK: initialized as SPL TokenAccount via init_pda_token_account
    #[account(
        mut,
        seeds = [b"quote", position.key().as_ref()],
        bump,
    )]
    pub quote_escrow: UncheckedAccount<'info>,
    /// CHECK: initialized as SPL TokenAccount via init_pda_token_account
    #[account(
        mut,
        seeds = [b"lp", position.key().as_ref()],
        bump,
    )]
    pub lp_escrow: UncheckedAccount<'info>,
    #[account(mut, token::mint = quote_mint, token::authority = owner)]
    pub owner_quote_token: Box<Account<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = owner,
        space = 8 + OwnerStats::INIT_SPACE,
        seeds = [b"owner", owner.key().as_ref()],
        bump
    )]
    pub owner_stats: Box<Account<'info, OwnerStats>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetBandParams<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"band_config"], bump = band_config.bump)]
    pub band_config: Box<Account<'info, BandConfig>>,
    #[account(seeds = [b"global_config"], bump = amm_config.bump, seeds::program = juice_amm::ID)]
    pub amm_config: Box<Account<'info, juice_amm::GlobalConfig>>,
    #[account(
        mut,
        has_one = owner,
        seeds = [b"band".as_ref(), owner.key().as_ref(), &position.nonce.to_le_bytes()[..]],
        bump = position.bump
    )]
    pub position: Box<Account<'info, Position>>,
}

#[derive(Accounts)]
pub struct TopUpBand<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        mut,
        has_one = owner,
        seeds = [b"band".as_ref(), owner.key().as_ref(), &position.nonce.to_le_bytes()[..]],
        bump = position.bump
    )]
    pub position: Box<Account<'info, Position>>,
    /// CHECK: 0-byte auth PDA
    #[account(mut, seeds = [b"auth", position.key().as_ref()], bump = position.auth_bump)]
    pub auth: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RenewBand<'info> {
    pub owner: Signer<'info>,
    #[account(seeds = [b"band_config"], bump = band_config.bump)]
    pub band_config: Box<Account<'info, BandConfig>>,
    #[account(
        mut,
        has_one = owner,
        seeds = [b"band".as_ref(), owner.key().as_ref(), &position.nonce.to_le_bytes()[..]],
        bump = position.bump
    )]
    pub position: Box<Account<'info, Position>>,
}

#[derive(Accounts)]
pub struct KeeperBandOp<'info> {
    #[account(mut, address = band_config.keeper)]
    pub keeper: Signer<'info>,
    #[account(seeds = [b"band_config"], bump = band_config.bump)]
    pub band_config: Box<Account<'info, BandConfig>>,
    #[account(seeds = [b"global_config"], bump = amm_config.bump, seeds::program = juice_amm::ID)]
    pub amm_config: Box<Account<'info, juice_amm::GlobalConfig>>,
    #[account(
        mut,
        seeds = [b"band".as_ref(), position.owner.as_ref(), &position.nonce.to_le_bytes()[..]],
        bump = position.bump
    )]
    pub position: Box<Account<'info, Position>>,
    /// CHECK: 0-byte auth PDA
    #[account(mut, seeds = [b"auth", position.key().as_ref()], bump = position.auth_bump)]
    pub auth: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"base", position.key().as_ref()], bump)]
    pub base_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"quote", position.key().as_ref()], bump)]
    pub quote_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"lp", position.key().as_ref()], bump)]
    pub lp_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = position.pool)]
    pub pool: Box<Account<'info, juice_amm::Pool>>,
    #[account(mut, address = pool.lp_mint)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = pool.pool_base_token_account)]
    pub pool_base_token_account: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.pool_quote_token_account)]
    pub pool_quote_token_account: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = pool.quote_mint, token::authority = amm_config.protocol_fee_recipient)]
    pub protocol_fee_token_account: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = pool.quote_mint, token::authority = pool.creator)]
    pub creator_fee_token_account: Box<Account<'info, TokenAccount>>,
    pub amm_program: Program<'info, JuiceAmm>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OwnerWithdrawBand<'info> {
    pub owner: Signer<'info>,
    #[account(
        mut,
        has_one = owner,
        seeds = [b"band".as_ref(), owner.key().as_ref(), &position.nonce.to_le_bytes()[..]],
        bump = position.bump
    )]
    pub position: Box<Account<'info, Position>>,
    /// CHECK: 0-byte auth PDA
    #[account(mut, seeds = [b"auth", position.key().as_ref()], bump = position.auth_bump)]
    pub auth: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"base", position.key().as_ref()], bump)]
    pub base_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"quote", position.key().as_ref()], bump)]
    pub quote_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"lp", position.key().as_ref()], bump)]
    pub lp_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = position.pool)]
    pub pool: Box<Account<'info, juice_amm::Pool>>,
    #[account(mut, address = pool.lp_mint)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = pool.pool_base_token_account)]
    pub pool_base_token_account: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.pool_quote_token_account)]
    pub pool_quote_token_account: Box<Account<'info, TokenAccount>>,
    pub amm_program: Program<'info, JuiceAmm>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct CloseBandPosition<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    /// CHECK: verified against position.owner
    #[account(mut, address = position.owner)]
    pub owner: UncheckedAccount<'info>,
    /// CHECK: verified against band_config.keeper
    #[account(mut, address = band_config.keeper)]
    pub keeper: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"band_config"], bump = band_config.bump)]
    pub band_config: Box<Account<'info, BandConfig>>,
    #[account(
        mut,
        close = owner,
        has_one = owner,
        seeds = [b"band".as_ref(), owner.key().as_ref(), &position.nonce.to_le_bytes()[..]],
        bump = position.bump
    )]
    pub position: Box<Account<'info, Position>>,
    /// CHECK: 0-byte auth PDA
    #[account(mut, seeds = [b"auth", position.key().as_ref()], bump = position.auth_bump)]
    pub auth: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"base", position.key().as_ref()], bump)]
    pub base_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"quote", position.key().as_ref()], bump)]
    pub quote_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"lp", position.key().as_ref()], bump)]
    pub lp_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = position.base_mint, token::authority = owner)]
    pub owner_base_token: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = position.quote_mint, token::authority = owner)]
    pub owner_quote_token: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = position.lp_mint, token::authority = owner)]
    pub owner_lp_token: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"owner", owner.key().as_ref()], bump = owner_stats.bump)]
    pub owner_stats: Box<Account<'info, OwnerStats>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct BandConfig {
    pub admin: Pubkey,
    pub keeper: Pubkey,
    pub treasury: Pubkey,
    pub paused: bool,
    pub min_position_lamports: u64,
    pub max_position_lamports: u64,
    pub max_owner_lamports: u64,
    pub max_total_lamports: u64,
    pub total_open_lamports: u64,
    pub min_real_quote: u64,
    pub min_gap_secs: i64,
    pub max_lifetime_secs: i64,
    pub fee_entry_lamports: u64,
    pub fee_exit_lamports: u64,
    pub close_reward_lamports: u64,
    pub protocol_fee_bps: u16,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Position {
    pub owner: Pubkey,
    pub pool: Pubkey,
    pub base_mint: Pubkey,
    pub quote_mint: Pubkey,
    pub lp_mint: Pubkey,
    pub nonce: u64,
    pub status: u8,
    pub active: bool,
    pub deposit_lamports: u64,
    pub lower_bps: u16,
    pub upper_bps: u16,
    pub hysteresis_bps: u16,
    pub trailing: bool,
    pub withdraw_bps: u16,
    pub wait_mode: u8,
    pub min_gap_secs: i64,
    pub max_reentries_per_day: u8,
    pub max_cost_bps: u16,
    pub centre_base: u64,
    pub centre_quote: u64,
    pub fee_budget: u64,
    pub fee_paid: u64,
    pub reentries: u32,
    pub exits: u32,
    pub last_action_at: i64,
    pub reentry_times: [i64; 6],
    pub created_at: i64,
    pub expires_at: i64,
    pub bump: u8,
    pub auth_bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace)]
pub struct ObsEntry {
    pub ts: i64,
    pub base_reserve: u64,
    pub quote_reserve: u64,
}

#[account]
#[derive(InitSpace)]
pub struct BandObs {
    pub pool: Pubkey,
    pub count: u8,
    pub head: u8,
    pub bump: u8,
    pub entries: [ObsEntry; 16],
}

#[account]
#[derive(InitSpace)]
pub struct OwnerStats {
    pub owner: Pubkey,
    pub open_lamports: u64,
    pub position_count: u32,
    pub bump: u8,
}

#[event]
pub struct ConfigChanged {
    pub admin: Pubkey,
    pub keeper: Pubkey,
    pub paused: bool,
    pub min_position_lamports: u64,
    pub max_position_lamports: u64,
    pub min_real_quote: u64,
}

#[event]
pub struct PositionCreated {
    pub position: Pubkey,
    pub owner: Pubkey,
    pub pool: Pubkey,
    pub nonce: u64,
    pub deposit_lamports: u64,
    pub fee_budget: u64,
    pub expires_at: i64,
}

#[event]
pub struct ParamsChanged {
    pub position: Pubkey,
    pub owner: Pubkey,
    pub lower_bps: u16,
    pub upper_bps: u16,
    pub hysteresis_bps: u16,
    pub active: bool,
}

#[event]
pub struct ToppedUp {
    pub position: Pubkey,
    pub owner: Pubkey,
    pub lamports: u64,
    pub fee_budget: u64,
}

#[event]
pub struct Renewed {
    pub position: Pubkey,
    pub owner: Pubkey,
    pub expires_at: i64,
}

#[event]
pub struct Observed {
    pub pool: Pubkey,
    pub ts: i64,
    pub base_reserve: u64,
    pub quote_reserve: u64,
}

#[event]
pub struct Entered {
    pub position: Pubkey,
    pub pool: Pubkey,
    pub lp_out: u64,
    pub centre_base: u64,
    pub centre_quote: u64,
    pub timestamp: i64,
}

#[event]
pub struct Exited {
    pub position: Pubkey,
    pub pool: Pubkey,
    pub lp_withdrawn: u64,
    pub timestamp: i64,
}

#[event]
pub struct Closed {
    pub position: Pubkey,
    pub owner: Pubkey,
    pub base_returned: u64,
    pub quote_returned: u64,
    pub lp_returned: u64,
    pub timestamp: i64,
}

#[error_code]
pub enum BandError {
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("Band program is paused")]
    Paused,
    #[msg("Invalid configuration")]
    InvalidConfig,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Pool liquidity is below min_real_quote")]
    PoolLiquidityTooLow,
    #[msg("Band lower/upper bps must be 500..=5000")]
    InvalidBandWidth,
    #[msg("Hysteresis must be 100..=1000 and <= half of narrower band side")]
    InvalidHysteresis,
    #[msg("Withdraw bps must be 5000..=10000")]
    InvalidWithdrawBps,
    #[msg("Wait mode must be 0 or 1")]
    InvalidWaitMode,
    #[msg("Min gap seconds out of range")]
    InvalidMinGap,
    #[msg("Max reentries per day must be 1..=6")]
    InvalidMaxReentries,
    #[msg("Max cost bps out of allowed range")]
    InvalidMaxCost,
    #[msg("Cycles must be 1..=100")]
    InvalidCycles,
    #[msg("Lifetime out of allowed range")]
    InvalidLifetime,
    #[msg("Deposit below min_position_lamports")]
    DepositTooSmall,
    #[msg("Deposit above max_position_lamports")]
    DepositTooLarge,
    #[msg("Owner open lamports cap exceeded")]
    OwnerCapExceeded,
    #[msg("Global open lamports cap exceeded")]
    GlobalCapExceeded,
    #[msg("Position is paused")]
    PositionPaused,
    #[msg("Position has expired")]
    PositionExpired,
    #[msg("Position has not expired yet")]
    PositionNotExpired,
    #[msg("Invalid position status for this operation")]
    InvalidStatus,
    #[msg("Minimum gap between actions not met")]
    MinGapNotMet,
    #[msg("Daily reentry limit reached")]
    DailyReentryCapReached,
    #[msg("Band entry/exit condition not met")]
    BandConditionNotMet,
    #[msg("Insufficient fee budget")]
    InsufficientFeeBudget,
    #[msg("Swap cost exceeds max_cost_bps")]
    CostTooHigh,
    #[msg("Slippage limit exceeded")]
    SlippageExceeded,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Accounting underflow")]
    AccountingUnderflow,
    #[msg("Fee parameters cannot change while positions are open")]
    PositionsOpenCannotChangeFee,
}
