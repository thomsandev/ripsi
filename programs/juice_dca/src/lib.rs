use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token::{self, CloseAccount, Mint, Token, TokenAccount, Transfer};
use juice_amm::program::JuiceAmm;

declare_id!("8P3uvBSZssRzUzwpZzKiPkSgVT5iZRaFZeb1mHhQmm3c");

pub const BPS_DENOMINATOR: u128 = 10_000;
pub const MAX_KEEPER_FEE_LAMPORTS: u64 = 50_000_000;

#[program]
pub mod juice_dca {
    use super::*;

    #[allow(clippy::too_many_arguments)]
    pub fn init_config(
        ctx: Context<InitDcaConfig>,
        keeper: Pubkey,
        treasury: Pubkey,
        paused: bool,
        min_interval_secs: i64,
        max_duration_secs: i64,
        keeper_fee_lamports: u64,
        protocol_fee_bps: u16,
        min_fill_lamports: u64,
        max_fill_lamports: u64,
        max_plan_lamports: u64,
        max_owner_lamports: u64,
        max_total_lamports: u64,
    ) -> Result<()> {
        require!(min_interval_secs > 0, DcaError::InvalidConfig);
        require!(max_duration_secs >= min_interval_secs * 2, DcaError::InvalidConfig);
        require!(min_fill_lamports <= max_fill_lamports, DcaError::InvalidConfig);
        require!(protocol_fee_bps <= 500, DcaError::InvalidConfig);
        require!(keeper_fee_lamports <= MAX_KEEPER_FEE_LAMPORTS, DcaError::InvalidConfig);

        let cfg = &mut ctx.accounts.dca_config;
        if cfg.admin != Pubkey::default() {
            require_keys_eq!(cfg.admin, ctx.accounts.admin.key(), DcaError::Unauthorized);
            let fees_changed = keeper_fee_lamports != cfg.keeper_fee_lamports
                || protocol_fee_bps != cfg.protocol_fee_bps;
            require!(
                !fees_changed || cfg.total_open_lamports == 0,
                DcaError::PositionsOpenCannotChangeFee
            );
        } else {
            cfg.admin = ctx.accounts.admin.key();
            cfg.total_open_lamports = 0;
            cfg.bump = ctx.bumps.dca_config;
        }

        cfg.keeper = keeper;
        cfg.treasury = treasury;
        cfg.paused = paused;
        cfg.min_interval_secs = min_interval_secs;
        cfg.max_duration_secs = max_duration_secs;
        cfg.keeper_fee_lamports = keeper_fee_lamports;
        cfg.protocol_fee_bps = protocol_fee_bps;
        cfg.min_fill_lamports = min_fill_lamports;
        cfg.max_fill_lamports = max_fill_lamports;
        cfg.max_plan_lamports = max_plan_lamports;
        cfg.max_owner_lamports = max_owner_lamports;
        cfg.max_total_lamports = max_total_lamports;

        emit!(DcaConfigChanged {
            admin: cfg.admin,
            keeper: cfg.keeper,
            paused: cfg.paused,
            min_interval_secs: cfg.min_interval_secs,
            max_duration_secs: cfg.max_duration_secs,
            keeper_fee_lamports: cfg.keeper_fee_lamports,
        });

        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_plan(
        ctx: Context<CreateDcaPlan>,
        nonce: u64,
        side: u8,
        total_in: u64,
        fills_total: u16,
        interval_secs: i64,
        start_at: i64,
        max_cost_bps: u16,
        limit_num: u64,
        limit_den: u64,
    ) -> Result<()> {
        let cfg = &mut ctx.accounts.dca_config;
        require!(!cfg.paused, DcaError::Paused);
        require!(side <= 1, DcaError::InvalidSide);
        require!(total_in > 0, DcaError::ZeroAmount);
        require!(fills_total >= 2, DcaError::InvalidFillsTotal);
        require!(interval_secs >= cfg.min_interval_secs, DcaError::InvalidInterval);

        let total_duration = (fills_total as i64)
            .checked_mul(interval_secs)
            .ok_or(DcaError::MathOverflow)?;
        require!(total_duration <= cfg.max_duration_secs, DcaError::DurationTooLong);
        require!((50..=500).contains(&max_cost_bps), DcaError::InvalidMaxCost);

        let pool = &ctx.accounts.pool;
        require!(
            pool.base_reserve > 0 && pool.quote_reserve > 0,
            DcaError::EmptyPool
        );

        let expected_in_mint = if side == 0 {
            pool.quote_mint
        } else {
            pool.base_mint
        };
        let expected_out_mint = if side == 0 {
            pool.base_mint
        } else {
            pool.quote_mint
        };
        require_keys_eq!(ctx.accounts.input_mint.key(), expected_in_mint, DcaError::InvalidMint);
        require_keys_eq!(ctx.accounts.output_mint.key(), expected_out_mint, DcaError::InvalidMint);

        // Note: For base-side plans (side == 1), notional_lamports is snapshotted at creation
        // using current spot reserves for cap/per-fill validation. If base price drops
        // significantly later, actual quote output per fill will be lower; configure
        // min_fill_lamports low enough to remain valid across expected price ranges.
        let notional_lamports = if side == 0 {
            total_in
        } else {
            let val = (total_in as u128)
                .checked_mul(pool.quote_reserve as u128)
                .ok_or(DcaError::MathOverflow)?
                / (pool.base_reserve as u128);
            u64::try_from(val).map_err(|_| DcaError::MathOverflow)?
        };

        let per_fill = notional_lamports / (fills_total as u64);
        require!(per_fill >= cfg.min_fill_lamports, DcaError::FillTooSmall);
        require!(per_fill <= cfg.max_fill_lamports, DcaError::FillTooLarge);
        require!(notional_lamports <= cfg.max_plan_lamports, DcaError::PlanTooLarge);

        let stats = &mut ctx.accounts.owner_stats;
        if stats.owner == Pubkey::default() {
            stats.owner = ctx.accounts.owner.key();
            stats.open_lamports = 0;
            stats.bump = ctx.bumps.owner_stats;
        }

        let new_owner_open = stats
            .open_lamports
            .checked_add(notional_lamports)
            .ok_or(DcaError::MathOverflow)?;
        require!(new_owner_open <= cfg.max_owner_lamports, DcaError::OwnerCapExceeded);

        let new_total_open = cfg
            .total_open_lamports
            .checked_add(notional_lamports)
            .ok_or(DcaError::MathOverflow)?;
        require!(new_total_open <= cfg.max_total_lamports, DcaError::GlobalCapExceeded);

        let now = Clock::get()?.unix_timestamp;
        let effective_start = if start_at == 0 {
            now
        } else {
            require!(
                start_at >= now - 60 && start_at <= now + 7 * 86_400,
                DcaError::InvalidStartAt
            );
            start_at
        };

        let expires_at = effective_start
            .checked_add(
                total_duration
                    .checked_mul(2)
                    .ok_or(DcaError::MathOverflow)?,
            )
            .ok_or(DcaError::MathOverflow)?;

        let plan_key = ctx.accounts.plan.key();
        init_pda_token_account(
            &ctx.accounts.owner.to_account_info(),
            &ctx.accounts.input_escrow.to_account_info(),
            &ctx.accounts.input_mint.to_account_info(),
            &ctx.accounts.auth.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &[b"dca_in", plan_key.as_ref(), &[ctx.bumps.input_escrow]],
        )?;
        init_pda_token_account(
            &ctx.accounts.owner.to_account_info(),
            &ctx.accounts.out_escrow.to_account_info(),
            &ctx.accounts.output_mint.to_account_info(),
            &ctx.accounts.auth.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &[b"dca_out", plan_key.as_ref(), &[ctx.bumps.out_escrow]],
        )?;

        // Transfer input tokens to input_escrow
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.owner_in_token.to_account_info(),
                    to: ctx.accounts.input_escrow.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            total_in,
        )?;

        // Fund dca_auth PDA with rent-exempt minimum (0 bytes) + keeper_fee_budget
        let keeper_fee_budget = (fills_total as u64)
            .checked_mul(cfg.keeper_fee_lamports)
            .ok_or(DcaError::MathOverflow)?;
        let rent_min = Rent::get()?.minimum_balance(0);
        let auth_funding = rent_min
            .checked_add(keeper_fee_budget)
            .ok_or(DcaError::MathOverflow)?;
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

        let plan = &mut ctx.accounts.plan;
        plan.owner = ctx.accounts.owner.key();
        plan.pool = pool.key();
        plan.base_mint = pool.base_mint;
        plan.quote_mint = pool.quote_mint;
        plan.nonce = nonce;
        plan.side = side;
        plan.total_in = total_in;
        plan.spent_in = 0;
        plan.received_out = 0;
        plan.notional_lamports = notional_lamports;
        plan.fills_total = fills_total;
        plan.fills_done = 0;
        plan.interval_secs = interval_secs;
        plan.start_at = effective_start;
        plan.next_fill_at = effective_start;
        plan.expires_at = expires_at;
        plan.max_cost_bps = max_cost_bps;
        plan.limit_num = limit_num;
        plan.limit_den = limit_den;
        plan.keeper_fee_budget = keeper_fee_budget;
        plan.keeper_fee_paid = 0;
        plan.status = 0;
        plan.created_at = now;
        plan.closed_at = 0;
        plan.bump = ctx.bumps.plan;
        plan.auth_bump = ctx.bumps.auth;

        cfg.total_open_lamports = new_total_open;
        stats.open_lamports = new_owner_open;

        emit!(DcaPlanCreated {
            plan: plan.key(),
            owner: plan.owner,
            pool: plan.pool,
            nonce,
            side,
            total_in,
            fills_total,
            interval_secs,
            expires_at,
        });

        Ok(())
    }

    pub fn execute_slice(ctx: Context<ExecuteDcaSlice>, min_out_guard: u64) -> Result<()> {
        let cfg = &mut ctx.accounts.dca_config;
        require!(!cfg.paused, DcaError::Paused);

        let now = Clock::get()?.unix_timestamp;
        let plan = &mut ctx.accounts.plan;
        require!(plan.status == 0, DcaError::PlanNotActive);
        require!(plan.fills_done < plan.fills_total, DcaError::PlanAlreadyComplete);
        require!(now >= plan.next_fill_at, DcaError::TooEarly);
        require!(now <= plan.expires_at, DcaError::PlanExpired);

        let pool = &ctx.accounts.pool;
        let b_pool = pool.base_reserve as u128;
        let q_pool = pool.quote_reserve as u128;
        require!(b_pool > 0 && q_pool > 0, DcaError::EmptyPool);

        // Optional price limit check
        if plan.limit_num > 0 && plan.limit_den > 0 {
            let lhs = q_pool
                .checked_mul(plan.limit_den as u128)
                .ok_or(DcaError::MathOverflow)?;
            let rhs = (plan.limit_num as u128)
                .checked_mul(b_pool)
                .ok_or(DcaError::MathOverflow)?;
            if plan.side == 0 {
                require!(lhs <= rhs, DcaError::PriceLimitNotMet);
            } else {
                require!(lhs >= rhs, DcaError::PriceLimitNotMet);
            }
        }

        let rem_fills = (plan.fills_total - plan.fills_done) as u64;
        let pre_in = ctx.accounts.input_escrow.amount;
        let slice_in = if rem_fills == 1 {
            pre_in
        } else {
            pre_in / rem_fills
        };
        require!(slice_in > 0, DcaError::ZeroAmount);

        let pre_out = ctx.accounts.owner_out_token_account.amount;
        let amm_cfg = &ctx.accounts.amm_config;
        let plan_key = plan.key();
        let auth_seeds: &[&[&[u8]]] = &[&[b"dca_auth", plan_key.as_ref(), &[plan.auth_bump]]];

        if plan.side == 0 {
            // Buy base with slice_in quote
            require!(b_pool > 1, DcaError::EmptyPool);
            let (base_out, total_quote_in) = find_max_buy_within_quote(
                slice_in,
                b_pool,
                q_pool,
                amm_cfg.lp_fee_bps,
                amm_cfg.protocol_fee_bps,
                amm_cfg.creator_fee_bps,
            )?;
            require!(base_out > 0 && base_out >= min_out_guard, DcaError::SlippageExceeded);

            let spot_quote = q_pool
                .checked_mul(base_out as u128)
                .ok_or(DcaError::MathOverflow)?
                / b_pool;
            if spot_quote > 0 {
                let overhead = (total_quote_in as u128).saturating_sub(spot_quote);
                let cost_bps = ceil_div(
                    overhead
                        .checked_mul(BPS_DENOMINATOR)
                        .ok_or(DcaError::MathOverflow)?,
                    spot_quote,
                )?;
                require!(cost_bps <= plan.max_cost_bps as u128, DcaError::CostTooHigh);
            }

            let cpi_accounts = juice_amm::cpi::accounts::SwapOp {
                user: ctx.accounts.auth.to_account_info(),
                global_config: ctx.accounts.amm_config.to_account_info(),
                pool: ctx.accounts.pool.to_account_info(),
                pool_base_token_account: ctx.accounts.pool_base_token_account.to_account_info(),
                pool_quote_token_account: ctx.accounts.pool_quote_token_account.to_account_info(),
                user_base_token_account: ctx.accounts.out_escrow.to_account_info(),
                user_quote_token_account: ctx.accounts.input_escrow.to_account_info(),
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
                slice_in,
            )?;
        } else {
            // Sell slice_in base for quote
            let user_quote_out = compute_sell_out(
                slice_in,
                b_pool,
                q_pool,
                amm_cfg.lp_fee_bps,
                amm_cfg.protocol_fee_bps,
                amm_cfg.creator_fee_bps,
            )?;
            require!(user_quote_out >= min_out_guard, DcaError::SlippageExceeded);

            let spot_quote = q_pool
                .checked_mul(slice_in as u128)
                .ok_or(DcaError::MathOverflow)?
                / b_pool;
            if spot_quote > 0 {
                let overhead = spot_quote.saturating_sub(user_quote_out as u128);
                let cost_bps = ceil_div(
                    overhead
                        .checked_mul(BPS_DENOMINATOR)
                        .ok_or(DcaError::MathOverflow)?,
                    spot_quote,
                )?;
                require!(cost_bps <= plan.max_cost_bps as u128, DcaError::CostTooHigh);
            }

            let min_cost_bound = u64::try_from(
                spot_quote.saturating_mul(BPS_DENOMINATOR - plan.max_cost_bps as u128)
                    / BPS_DENOMINATOR,
            )
            .map_err(|_| DcaError::MathOverflow)?;
            let effective_min_out = min_out_guard.max(min_cost_bound);

            let cpi_accounts = juice_amm::cpi::accounts::SwapOp {
                user: ctx.accounts.auth.to_account_info(),
                global_config: ctx.accounts.amm_config.to_account_info(),
                pool: ctx.accounts.pool.to_account_info(),
                pool_base_token_account: ctx.accounts.pool_base_token_account.to_account_info(),
                pool_quote_token_account: ctx.accounts.pool_quote_token_account.to_account_info(),
                user_base_token_account: ctx.accounts.input_escrow.to_account_info(),
                user_quote_token_account: ctx.accounts.out_escrow.to_account_info(),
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
                slice_in,
                effective_min_out,
            )?;
        }

        // Forward received output from out_escrow to owner_out_token_account
        ctx.accounts.out_escrow.reload()?;
        let out_amount = ctx.accounts.out_escrow.amount;
        if out_amount > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.out_escrow.to_account_info(),
                        to: ctx.accounts.owner_out_token_account.to_account_info(),
                        authority: ctx.accounts.auth.to_account_info(),
                    },
                    auth_seeds,
                ),
                out_amount,
            )?;
        }

        ctx.accounts.input_escrow.reload()?;
        ctx.accounts.owner_out_token_account.reload()?;

        let actual_spent = pre_in
            .checked_sub(ctx.accounts.input_escrow.amount)
            .ok_or(DcaError::MathOverflow)?;
        let actual_out = ctx
            .accounts
            .owner_out_token_account
            .amount
            .checked_sub(pre_out)
            .ok_or(DcaError::MathOverflow)?;

        plan.spent_in = plan
            .spent_in
            .checked_add(actual_spent)
            .ok_or(DcaError::MathOverflow)?;
        plan.received_out = plan
            .received_out
            .checked_add(actual_out)
            .ok_or(DcaError::MathOverflow)?;
        plan.fills_done = plan
            .fills_done
            .checked_add(1)
            .ok_or(DcaError::MathOverflow)?;
        plan.next_fill_at = now
            .checked_add(plan.interval_secs)
            .ok_or(DcaError::MathOverflow)?;

        if cfg.keeper_fee_lamports > 0 {
            let rent_min = Rent::get()?.minimum_balance(0);
            let auth_lamports = ctx.accounts.auth.lamports();
            let post_lamports = auth_lamports
                .checked_sub(cfg.keeper_fee_lamports)
                .ok_or(DcaError::InsufficientFeeBudget)?;
            require!(post_lamports >= rent_min, DcaError::InsufficientFeeBudget);

            system_program::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer {
                        from: ctx.accounts.auth.to_account_info(),
                        to: ctx.accounts.keeper.to_account_info(),
                    },
                    auth_seeds,
                ),
                cfg.keeper_fee_lamports,
            )?;
            plan.keeper_fee_paid = plan
                .keeper_fee_paid
                .checked_add(cfg.keeper_fee_lamports)
                .ok_or(DcaError::MathOverflow)?;
        }

        if plan.fills_done == plan.fills_total {
            plan.status = 1;
            cfg.total_open_lamports = cfg.total_open_lamports.saturating_sub(plan.notional_lamports);
            ctx.accounts.owner_stats.open_lamports = ctx
                .accounts
                .owner_stats
                .open_lamports
                .saturating_sub(plan.notional_lamports);
        }

        emit!(DcaSliceExecuted {
            plan: plan_key,
            pool: plan.pool,
            fills_done: plan.fills_done,
            fills_total: plan.fills_total,
            spent_in: actual_spent,
            received_out: actual_out,
            timestamp: now,
        });

        Ok(())
    }

    pub fn close_plan(ctx: Context<CloseDcaPlan>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let cfg = &mut ctx.accounts.dca_config;
        let plan = &mut ctx.accounts.plan;
        let caller_key = ctx.accounts.caller.key();
        let owner_key = ctx.accounts.owner.key();

        if caller_key != owner_key {
            require_keys_eq!(caller_key, cfg.keeper, DcaError::Unauthorized);
            require!(
                plan.status == 0 && now >= plan.expires_at,
                DcaError::PlanNotExpired
            );
            plan.status = 2; // expired
        } else if plan.status == 0 {
            plan.status = 3; // cancelled
        }

        let plan_key = plan.key();
        let auth_seeds: &[&[&[u8]]] = &[&[b"dca_auth", plan_key.as_ref(), &[plan.auth_bump]]];

        let in_rem = ctx.accounts.input_escrow.amount;
        if in_rem > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.input_escrow.to_account_info(),
                        to: ctx.accounts.owner_in_token_account.to_account_info(),
                        authority: ctx.accounts.auth.to_account_info(),
                    },
                    auth_seeds,
                ),
                in_rem,
            )?;
        }

        let out_rem = ctx.accounts.out_escrow.amount;
        if out_rem > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.out_escrow.to_account_info(),
                        to: ctx.accounts.owner_out_token_account.to_account_info(),
                        authority: ctx.accounts.auth.to_account_info(),
                    },
                    auth_seeds,
                ),
                out_rem,
            )?;
        }

        for escrow_info in [
            ctx.accounts.input_escrow.to_account_info(),
            ctx.accounts.out_escrow.to_account_info(),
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

        if plan.status != 1 {
            cfg.total_open_lamports = cfg.total_open_lamports.saturating_sub(plan.notional_lamports);
            ctx.accounts.owner_stats.open_lamports = ctx
                .accounts
                .owner_stats
                .open_lamports
                .saturating_sub(plan.notional_lamports);
        }

        plan.closed_at = now;

        emit!(DcaPlanCancelled {
            plan: plan_key,
            owner: owner_key,
            status: plan.status,
            refunded_in: in_rem,
            timestamp: now,
        });

        Ok(())
    }
}

fn ceil_div(num: u128, den: u128) -> Result<u128> {
    require!(den > 0, DcaError::MathOverflow);
    let adj = num.checked_add(den - 1).ok_or(DcaError::MathOverflow)?;
    Ok(adj / den)
}

fn compute_buy_quote(
    base_out: u64,
    b_pool: u128,
    q_pool: u128,
    lp_bps: u16,
    prot_bps: u16,
    cre_bps: u16,
) -> Result<u128> {
    let bo = base_out as u128;
    let den = b_pool.checked_sub(bo).ok_or(DcaError::MathOverflow)?;
    let q_net = ceil_div(q_pool.checked_mul(bo).ok_or(DcaError::MathOverflow)?, den)?;
    let lp_f = ceil_div(
        q_net
            .checked_mul(lp_bps as u128)
            .ok_or(DcaError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    let prot_f = ceil_div(
        q_net
            .checked_mul(prot_bps as u128)
            .ok_or(DcaError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    let cre_f = ceil_div(
        q_net
            .checked_mul(cre_bps as u128)
            .ok_or(DcaError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    q_net
        .checked_add(lp_f)
        .and_then(|v| v.checked_add(prot_f))
        .and_then(|v| v.checked_add(cre_f))
        .ok_or_else(|| error!(DcaError::MathOverflow))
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
            Ok(total_in) if total_in <= q_avail as u128 => {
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

fn compute_sell_out(
    base_in: u64,
    b_pool: u128,
    q_pool: u128,
    lp_bps: u16,
    prot_bps: u16,
    cre_bps: u16,
) -> Result<u64> {
    let bi = base_in as u128;
    let den = b_pool.checked_add(bi).ok_or(DcaError::MathOverflow)?;
    let q_gross = q_pool.checked_mul(bi).ok_or(DcaError::MathOverflow)? / den;
    let lp_f = ceil_div(
        q_gross
            .checked_mul(lp_bps as u128)
            .ok_or(DcaError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    let prot_f = ceil_div(
        q_gross
            .checked_mul(prot_bps as u128)
            .ok_or(DcaError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    let cre_f = ceil_div(
        q_gross
            .checked_mul(cre_bps as u128)
            .ok_or(DcaError::MathOverflow)?,
        BPS_DENOMINATOR,
    )?;
    let total_fees = lp_f
        .checked_add(prot_f)
        .and_then(|v| v.checked_add(cre_f))
        .ok_or(DcaError::MathOverflow)?;
    require!(q_gross > total_fees, DcaError::ZeroAmount);
    u64::try_from(q_gross - total_fees).map_err(|_| error!(DcaError::MathOverflow))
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
pub struct InitDcaConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init_if_needed,
        payer = admin,
        space = 8 + DcaConfig::INIT_SPACE,
        seeds = [b"dca_config"],
        bump
    )]
    pub dca_config: Box<Account<'info, DcaConfig>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct CreateDcaPlan<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(mut, seeds = [b"dca_config"], bump = dca_config.bump)]
    pub dca_config: Box<Account<'info, DcaConfig>>,
    pub pool: Box<Account<'info, juice_amm::Pool>>,
    pub input_mint: Box<Account<'info, Mint>>,
    pub output_mint: Box<Account<'info, Mint>>,
    #[account(
        init,
        payer = owner,
        space = 8 + DcaPlan::INIT_SPACE,
        seeds = [b"dca".as_ref(), owner.key().as_ref(), &nonce.to_le_bytes()[..]],
        bump
    )]
    pub plan: Box<Account<'info, DcaPlan>>,
    /// CHECK: 0-byte auth PDA
    #[account(mut, seeds = [b"dca_auth", plan.key().as_ref()], bump)]
    pub auth: UncheckedAccount<'info>,
    /// CHECK: initialized as SPL TokenAccount via init_pda_token_account
    #[account(
        mut,
        seeds = [b"dca_in", plan.key().as_ref()],
        bump,
    )]
    pub input_escrow: UncheckedAccount<'info>,
    /// CHECK: initialized as SPL TokenAccount via init_pda_token_account
    #[account(
        mut,
        seeds = [b"dca_out", plan.key().as_ref()],
        bump,
    )]
    pub out_escrow: UncheckedAccount<'info>,
    #[account(mut, token::mint = input_mint, token::authority = owner)]
    pub owner_in_token: Box<Account<'info, TokenAccount>>,
    #[account(
        init_if_needed,
        payer = owner,
        space = 8 + DcaOwnerStats::INIT_SPACE,
        seeds = [b"dca_owner", owner.key().as_ref()],
        bump
    )]
    pub owner_stats: Box<Account<'info, DcaOwnerStats>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ExecuteDcaSlice<'info> {
    #[account(mut, address = dca_config.keeper)]
    pub keeper: Signer<'info>,
    #[account(mut, seeds = [b"dca_config"], bump = dca_config.bump)]
    pub dca_config: Box<Account<'info, DcaConfig>>,
    #[account(seeds = [b"global_config"], bump = amm_config.bump, seeds::program = juice_amm::ID)]
    pub amm_config: Box<Account<'info, juice_amm::GlobalConfig>>,
    #[account(
        mut,
        seeds = [b"dca".as_ref(), plan.owner.as_ref(), &plan.nonce.to_le_bytes()[..]],
        bump = plan.bump
    )]
    pub plan: Box<Account<'info, DcaPlan>>,
    /// CHECK: 0-byte auth PDA
    #[account(mut, seeds = [b"dca_auth", plan.key().as_ref()], bump = plan.auth_bump)]
    pub auth: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"dca_in", plan.key().as_ref()], bump)]
    pub input_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"dca_out", plan.key().as_ref()], bump)]
    pub out_escrow: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        token::authority = plan.owner,
        constraint = owner_out_token_account.mint == if plan.side == 0 { plan.base_mint } else { plan.quote_mint } @ DcaError::InvalidMint
    )]
    pub owner_out_token_account: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"dca_owner", plan.owner.as_ref()], bump = owner_stats.bump)]
    pub owner_stats: Box<Account<'info, DcaOwnerStats>>,
    #[account(mut, address = plan.pool)]
    pub pool: Box<Account<'info, juice_amm::Pool>>,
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
pub struct CloseDcaPlan<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,
    /// CHECK: verified against plan.owner
    #[account(mut, address = plan.owner)]
    pub owner: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"dca_config"], bump = dca_config.bump)]
    pub dca_config: Box<Account<'info, DcaConfig>>,
    #[account(
        mut,
        close = owner,
        has_one = owner,
        seeds = [b"dca".as_ref(), owner.key().as_ref(), &plan.nonce.to_le_bytes()[..]],
        bump = plan.bump
    )]
    pub plan: Box<Account<'info, DcaPlan>>,
    /// CHECK: 0-byte auth PDA
    #[account(mut, seeds = [b"dca_auth", plan.key().as_ref()], bump = plan.auth_bump)]
    pub auth: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"dca_in", plan.key().as_ref()], bump)]
    pub input_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"dca_out", plan.key().as_ref()], bump)]
    pub out_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = input_escrow.mint, token::authority = owner)]
    pub owner_in_token_account: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = out_escrow.mint, token::authority = owner)]
    pub owner_out_token_account: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"dca_owner", owner.key().as_ref()], bump = owner_stats.bump)]
    pub owner_stats: Box<Account<'info, DcaOwnerStats>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct DcaConfig {
    pub admin: Pubkey,
    pub keeper: Pubkey,
    pub treasury: Pubkey,
    pub paused: bool,
    pub min_interval_secs: i64,
    pub max_duration_secs: i64,
    pub keeper_fee_lamports: u64,
    pub protocol_fee_bps: u16,
    pub min_fill_lamports: u64,
    pub max_fill_lamports: u64,
    pub max_plan_lamports: u64,
    pub max_owner_lamports: u64,
    pub max_total_lamports: u64,
    pub total_open_lamports: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct DcaPlan {
    pub owner: Pubkey,
    pub pool: Pubkey,
    pub base_mint: Pubkey,
    pub quote_mint: Pubkey,
    pub nonce: u64,
    pub side: u8,
    pub total_in: u64,
    pub spent_in: u64,
    pub received_out: u64,
    pub notional_lamports: u64,
    pub fills_total: u16,
    pub fills_done: u16,
    pub interval_secs: i64,
    pub start_at: i64,
    pub next_fill_at: i64,
    pub expires_at: i64,
    pub max_cost_bps: u16,
    pub limit_num: u64,
    pub limit_den: u64,
    pub keeper_fee_budget: u64,
    pub keeper_fee_paid: u64,
    pub status: u8,
    pub created_at: i64,
    pub closed_at: i64,
    pub bump: u8,
    pub auth_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct DcaOwnerStats {
    pub owner: Pubkey,
    pub open_lamports: u64,
    pub bump: u8,
}

#[event]
pub struct DcaConfigChanged {
    pub admin: Pubkey,
    pub keeper: Pubkey,
    pub paused: bool,
    pub min_interval_secs: i64,
    pub max_duration_secs: i64,
    pub keeper_fee_lamports: u64,
}

#[event]
pub struct DcaPlanCreated {
    pub plan: Pubkey,
    pub owner: Pubkey,
    pub pool: Pubkey,
    pub nonce: u64,
    pub side: u8,
    pub total_in: u64,
    pub fills_total: u16,
    pub interval_secs: i64,
    pub expires_at: i64,
}

#[event]
pub struct DcaSliceExecuted {
    pub plan: Pubkey,
    pub pool: Pubkey,
    pub fills_done: u16,
    pub fills_total: u16,
    pub spent_in: u64,
    pub received_out: u64,
    pub timestamp: i64,
}

#[event]
pub struct DcaPlanCancelled {
    pub plan: Pubkey,
    pub owner: Pubkey,
    pub status: u8,
    pub refunded_in: u64,
    pub timestamp: i64,
}

#[error_code]
pub enum DcaError {
    #[msg("Unauthorized")]
    Unauthorized,
    #[msg("DCA program is paused")]
    Paused,
    #[msg("Invalid configuration")]
    InvalidConfig,
    #[msg("Invalid side (must be 0 or 1)")]
    InvalidSide,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Fills total must be at least 2")]
    InvalidFillsTotal,
    #[msg("Interval below min_interval_secs")]
    InvalidInterval,
    #[msg("Plan duration exceeds max_duration_secs")]
    DurationTooLong,
    #[msg("Max cost bps must be 50..=500")]
    InvalidMaxCost,
    #[msg("Pool has no liquidity")]
    EmptyPool,
    #[msg("Invalid mint for plan side")]
    InvalidMint,
    #[msg("Per-fill notional below min_fill_lamports")]
    FillTooSmall,
    #[msg("Per-fill notional above max_fill_lamports")]
    FillTooLarge,
    #[msg("Plan notional exceeds max_plan_lamports")]
    PlanTooLarge,
    #[msg("Owner open lamports cap exceeded")]
    OwnerCapExceeded,
    #[msg("Global open lamports cap exceeded")]
    GlobalCapExceeded,
    #[msg("Invalid start timestamp")]
    InvalidStartAt,
    #[msg("Plan is not active")]
    PlanNotActive,
    #[msg("Plan is already complete")]
    PlanAlreadyComplete,
    #[msg("Too early for next fill")]
    TooEarly,
    #[msg("Plan has expired")]
    PlanExpired,
    #[msg("Plan has not expired yet")]
    PlanNotExpired,
    #[msg("Price limit condition not met")]
    PriceLimitNotMet,
    #[msg("Swap cost exceeds max_cost_bps")]
    CostTooHigh,
    #[msg("Slippage limit exceeded")]
    SlippageExceeded,
    #[msg("Insufficient keeper fee budget")]
    InsufficientFeeBudget,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Fee parameters cannot change while plans are open")]
    PositionsOpenCannotChangeFee,
}
