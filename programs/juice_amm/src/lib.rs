use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::{self, get_associated_token_address, AssociatedToken},
    token::{self, Burn, Mint, MintTo, Token, TokenAccount, Transfer},
};

declare_id!("Ckh8C5uJmWSKBBVz2Udpku2g1zfwzV9BFen9brEKuxTP");

pub const BPS_DENOMINATOR: u128 = 10_000;
pub const MINIMUM_LIQUIDITY: u64 = 100;

#[program]
pub mod juice_amm {
    use super::*;

    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        lp_fee_bps: u16,
        protocol_fee_bps: u16,
        creator_fee_bps: u16,
    ) -> Result<()> {
        let total_bps = (lp_fee_bps as u32) + (protocol_fee_bps as u32) + (creator_fee_bps as u32);
        require!(total_bps <= 1_000, AmmError::FeeTooHigh);

        let config = &mut ctx.accounts.global_config;
        config.admin = ctx.accounts.admin.key();
        config.protocol_fee_recipient = ctx.accounts.protocol_fee_recipient.key();
        config.lp_fee_bps = lp_fee_bps;
        config.protocol_fee_bps = protocol_fee_bps;
        config.creator_fee_bps = creator_fee_bps;
        config.bump = ctx.bumps.global_config;
        Ok(())
    }

    pub fn create_pool(
        ctx: Context<CreatePool>,
        index: u16,
        base_amount_in: u64,
        quote_amount_in: u64,
    ) -> Result<()> {
        require!(base_amount_in > 0 && quote_amount_in > 0, AmmError::ZeroAmount);
        require!(
            ctx.accounts.base_mint.key() != ctx.accounts.quote_mint.key(),
            AmmError::IdenticalMints
        );

        let initial_lp = integer_sqrt(
            (base_amount_in as u128)
                .checked_mul(quote_amount_in as u128)
                .ok_or(AmmError::MathOverflow)?,
        );
        require!(initial_lp > MINIMUM_LIQUIDITY as u128, AmmError::InsufficientInitialLiquidity);
        let initial_lp_u64 = u64::try_from(initial_lp).map_err(|_| AmmError::MathOverflow)?;
        let creator_lp = initial_lp_u64
            .checked_sub(MINIMUM_LIQUIDITY)
            .ok_or(AmmError::MathOverflow)?;

        init_ata_if_needed(
            &ctx.accounts.creator.to_account_info(),
            &ctx.accounts.pool_base_token_account.to_account_info(),
            &ctx.accounts.pool.to_account_info(),
            &ctx.accounts.base_mint.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.associated_token_program.to_account_info(),
        )?;
        init_ata_if_needed(
            &ctx.accounts.creator.to_account_info(),
            &ctx.accounts.pool_quote_token_account.to_account_info(),
            &ctx.accounts.pool.to_account_info(),
            &ctx.accounts.quote_mint.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.associated_token_program.to_account_info(),
        )?;
        init_ata_if_needed(
            &ctx.accounts.creator.to_account_info(),
            &ctx.accounts.pool_lp_token_account.to_account_info(),
            &ctx.accounts.pool.to_account_info(),
            &ctx.accounts.lp_mint.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.associated_token_program.to_account_info(),
        )?;
        init_ata_if_needed(
            &ctx.accounts.creator.to_account_info(),
            &ctx.accounts.user_lp_token_account.to_account_info(),
            &ctx.accounts.creator.to_account_info(),
            &ctx.accounts.lp_mint.to_account_info(),
            &ctx.accounts.system_program.to_account_info(),
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.associated_token_program.to_account_info(),
        )?;

        // Transfer base & quote reserves from creator to pool vaults
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_base_token_account.to_account_info(),
                    to: ctx.accounts.pool_base_token_account.to_account_info(),
                    authority: ctx.accounts.creator.to_account_info(),
                },
            ),
            base_amount_in,
        )?;

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_quote_token_account.to_account_info(),
                    to: ctx.accounts.pool_quote_token_account.to_account_info(),
                    authority: ctx.accounts.creator.to_account_info(),
                },
            ),
            quote_amount_in,
        )?;

        let pool_key = ctx.accounts.pool.key();
        let index_bytes = index.to_le_bytes();
        let creator_key = ctx.accounts.creator.key();
        let base_mint_key = ctx.accounts.base_mint.key();
        let quote_mint_key = ctx.accounts.quote_mint.key();
        let pool_bump = ctx.bumps.pool;

        let signer_seeds: &[&[&[u8]]] = &[&[
            b"pool",
            &index_bytes,
            creator_key.as_ref(),
            base_mint_key.as_ref(),
            quote_mint_key.as_ref(),
            &[pool_bump],
        ]];

        // Lock MINIMUM_LIQUIDITY in pool's own LP ATA
        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                MintTo {
                    mint: ctx.accounts.lp_mint.to_account_info(),
                    to: ctx.accounts.pool_lp_token_account.to_account_info(),
                    authority: ctx.accounts.pool.to_account_info(),
                },
                signer_seeds,
            ),
            MINIMUM_LIQUIDITY,
        )?;

        // Mint remaining LP tokens to creator
        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                MintTo {
                    mint: ctx.accounts.lp_mint.to_account_info(),
                    to: ctx.accounts.user_lp_token_account.to_account_info(),
                    authority: ctx.accounts.pool.to_account_info(),
                },
                signer_seeds,
            ),
            creator_lp,
        )?;

        let now = Clock::get()?.unix_timestamp;
        let pool = &mut ctx.accounts.pool;
        pool.index = index;
        pool.creator = creator_key;
        pool.base_mint = base_mint_key;
        pool.quote_mint = quote_mint_key;
        pool.lp_mint = ctx.accounts.lp_mint.key();
        pool.pool_base_token_account = ctx.accounts.pool_base_token_account.key();
        pool.pool_quote_token_account = ctx.accounts.pool_quote_token_account.key();
        pool.base_reserve = base_amount_in;
        pool.quote_reserve = quote_amount_in;
        pool.lp_supply = initial_lp_u64;
        pool.created_at = now;
        pool.bump = pool_bump;
        pool.lp_mint_bump = ctx.bumps.lp_mint;

        emit!(CreatePoolEvent {
            pool: pool_key,
            creator: creator_key,
            base_mint: base_mint_key,
            quote_mint: quote_mint_key,
            lp_mint: pool.lp_mint,
            base_amount: base_amount_in,
            quote_amount: quote_amount_in,
            lp_supply: pool.lp_supply,
            timestamp: now,
        });

        Ok(())
    }

    pub fn deposit(
        ctx: Context<LiquidityOp>,
        lp_amount_out: u64,
        max_base_in: u64,
        max_quote_in: u64,
    ) -> Result<()> {
        require!(lp_amount_out > 0, AmmError::ZeroAmount);
        let pool = &ctx.accounts.pool;
        require!(pool.lp_supply > 0, AmmError::EmptyPool);

        let base_in_u128 = ceil_div(
            (lp_amount_out as u128)
                .checked_mul(pool.base_reserve as u128)
                .ok_or(AmmError::MathOverflow)?,
            pool.lp_supply as u128,
        )?;
        let base_in = u64::try_from(base_in_u128).map_err(|_| AmmError::MathOverflow)?;
        let quote_in_u128 = ceil_div(
            (lp_amount_out as u128)
                .checked_mul(pool.quote_reserve as u128)
                .ok_or(AmmError::MathOverflow)?,
            pool.lp_supply as u128,
        )?;
        let quote_in = u64::try_from(quote_in_u128).map_err(|_| AmmError::MathOverflow)?;

        require!(base_in <= max_base_in && quote_in <= max_quote_in, AmmError::SlippageExceeded);

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_base_token_account.to_account_info(),
                    to: ctx.accounts.pool_base_token_account.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            base_in,
        )?;

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_quote_token_account.to_account_info(),
                    to: ctx.accounts.pool_quote_token_account.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            quote_in,
        )?;

        let index_bytes = pool.index.to_le_bytes();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"pool",
            &index_bytes,
            pool.creator.as_ref(),
            pool.base_mint.as_ref(),
            pool.quote_mint.as_ref(),
            &[pool.bump],
        ]];

        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                MintTo {
                    mint: ctx.accounts.lp_mint.to_account_info(),
                    to: ctx.accounts.user_lp_token_account.to_account_info(),
                    authority: ctx.accounts.pool.to_account_info(),
                },
                signer_seeds,
            ),
            lp_amount_out,
        )?;

        let pool = &mut ctx.accounts.pool;
        pool.base_reserve = pool.base_reserve.checked_add(base_in).ok_or(AmmError::MathOverflow)?;
        pool.quote_reserve = pool.quote_reserve.checked_add(quote_in).ok_or(AmmError::MathOverflow)?;
        pool.lp_supply = pool.lp_supply.checked_add(lp_amount_out).ok_or(AmmError::MathOverflow)?;

        emit!(DepositEvent {
            pool: pool.key(),
            user: ctx.accounts.user.key(),
            base_in,
            quote_in,
            lp_out: lp_amount_out,
            base_reserve: pool.base_reserve,
            quote_reserve: pool.quote_reserve,
            timestamp: Clock::get()?.unix_timestamp,
        });

        Ok(())
    }

    pub fn withdraw(
        ctx: Context<LiquidityOp>,
        lp_amount_in: u64,
        min_base_out: u64,
        min_quote_out: u64,
    ) -> Result<()> {
        require!(lp_amount_in > 0, AmmError::ZeroAmount);
        let pool = &ctx.accounts.pool;
        require!(pool.lp_supply > lp_amount_in, AmmError::InsufficientLiquidity);

        let base_out_u128 = (lp_amount_in as u128)
            .checked_mul(pool.base_reserve as u128)
            .ok_or(AmmError::MathOverflow)?
            / (pool.lp_supply as u128);
        let quote_out_u128 = (lp_amount_in as u128)
            .checked_mul(pool.quote_reserve as u128)
            .ok_or(AmmError::MathOverflow)?
            / (pool.lp_supply as u128);
        let base_out = u64::try_from(base_out_u128).map_err(|_| AmmError::MathOverflow)?;
        let quote_out = u64::try_from(quote_out_u128).map_err(|_| AmmError::MathOverflow)?;

        require!(base_out > 0 || quote_out > 0, AmmError::ZeroAmount);
        require!(
            base_out >= min_base_out && quote_out >= min_quote_out,
            AmmError::SlippageExceeded
        );

        token::burn(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Burn {
                    mint: ctx.accounts.lp_mint.to_account_info(),
                    from: ctx.accounts.user_lp_token_account.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            lp_amount_in,
        )?;

        let index_bytes = pool.index.to_le_bytes();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"pool",
            &index_bytes,
            pool.creator.as_ref(),
            pool.base_mint.as_ref(),
            pool.quote_mint.as_ref(),
            &[pool.bump],
        ]];

        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.pool_base_token_account.to_account_info(),
                    to: ctx.accounts.user_base_token_account.to_account_info(),
                    authority: ctx.accounts.pool.to_account_info(),
                },
                signer_seeds,
            ),
            base_out,
        )?;

        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.pool_quote_token_account.to_account_info(),
                    to: ctx.accounts.user_quote_token_account.to_account_info(),
                    authority: ctx.accounts.pool.to_account_info(),
                },
                signer_seeds,
            ),
            quote_out,
        )?;

        let pool = &mut ctx.accounts.pool;
        pool.base_reserve = pool.base_reserve.checked_sub(base_out).ok_or(AmmError::MathOverflow)?;
        pool.quote_reserve = pool.quote_reserve.checked_sub(quote_out).ok_or(AmmError::MathOverflow)?;
        pool.lp_supply = pool.lp_supply.checked_sub(lp_amount_in).ok_or(AmmError::MathOverflow)?;

        emit!(WithdrawEvent {
            pool: pool.key(),
            user: ctx.accounts.user.key(),
            lp_in: lp_amount_in,
            base_out,
            quote_out,
            base_reserve: pool.base_reserve,
            quote_reserve: pool.quote_reserve,
            timestamp: Clock::get()?.unix_timestamp,
        });

        Ok(())
    }

    pub fn buy(
        ctx: Context<SwapOp>,
        base_amount_out: u64,
        max_quote_in: u64,
    ) -> Result<()> {
        require!(base_amount_out > 0, AmmError::ZeroAmount);
        let pool = &ctx.accounts.pool;
        let cfg = &ctx.accounts.global_config;
        require!(base_amount_out < pool.base_reserve, AmmError::InsufficientLiquidity);

        let quote_in_net = ceil_div(
            (pool.quote_reserve as u128)
                .checked_mul(base_amount_out as u128)
                .ok_or(AmmError::MathOverflow)?,
            (pool.base_reserve - base_amount_out) as u128,
        )?;
        let lp_fee_u128 = ceil_div(
            quote_in_net
                .checked_mul(cfg.lp_fee_bps as u128)
                .ok_or(AmmError::MathOverflow)?,
            BPS_DENOMINATOR,
        )?;
        let protocol_fee_u128 = ceil_div(
            quote_in_net
                .checked_mul(cfg.protocol_fee_bps as u128)
                .ok_or(AmmError::MathOverflow)?,
            BPS_DENOMINATOR,
        )?;
        let creator_fee_u128 = ceil_div(
            quote_in_net
                .checked_mul(cfg.creator_fee_bps as u128)
                .ok_or(AmmError::MathOverflow)?,
            BPS_DENOMINATOR,
        )?;

        let total_quote_in_u128 = quote_in_net
            .checked_add(lp_fee_u128)
            .and_then(|v| v.checked_add(protocol_fee_u128))
            .and_then(|v| v.checked_add(creator_fee_u128))
            .ok_or(AmmError::MathOverflow)?;
        let total_quote_in = u64::try_from(total_quote_in_u128).map_err(|_| AmmError::MathOverflow)?;
        require!(total_quote_in <= max_quote_in, AmmError::SlippageExceeded);

        let pool_quote_in_u128 = quote_in_net
            .checked_add(lp_fee_u128)
            .ok_or(AmmError::MathOverflow)?;
        let pool_quote_in = u64::try_from(pool_quote_in_u128).map_err(|_| AmmError::MathOverflow)?;
        let lp_fee = u64::try_from(lp_fee_u128).map_err(|_| AmmError::MathOverflow)?;
        let protocol_fee = u64::try_from(protocol_fee_u128).map_err(|_| AmmError::MathOverflow)?;
        let creator_fee = u64::try_from(creator_fee_u128).map_err(|_| AmmError::MathOverflow)?;

        // Transfer quote (net + lp_fee) into pool
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_quote_token_account.to_account_info(),
                    to: ctx.accounts.pool_quote_token_account.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            pool_quote_in,
        )?;

        if protocol_fee > 0 {
            token::transfer(
                CpiContext::new(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.user_quote_token_account.to_account_info(),
                        to: ctx.accounts.protocol_fee_token_account.to_account_info(),
                        authority: ctx.accounts.user.to_account_info(),
                    },
                ),
                protocol_fee,
            )?;
        }

        if creator_fee > 0 {
            token::transfer(
                CpiContext::new(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.user_quote_token_account.to_account_info(),
                        to: ctx.accounts.creator_fee_token_account.to_account_info(),
                        authority: ctx.accounts.user.to_account_info(),
                    },
                ),
                creator_fee,
            )?;
        }

        let index_bytes = pool.index.to_le_bytes();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"pool",
            &index_bytes,
            pool.creator.as_ref(),
            pool.base_mint.as_ref(),
            pool.quote_mint.as_ref(),
            &[pool.bump],
        ]];

        // Transfer base_amount_out from pool to user
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.pool_base_token_account.to_account_info(),
                    to: ctx.accounts.user_base_token_account.to_account_info(),
                    authority: ctx.accounts.pool.to_account_info(),
                },
                signer_seeds,
            ),
            base_amount_out,
        )?;

        let pool = &mut ctx.accounts.pool;
        pool.base_reserve = pool.base_reserve.checked_sub(base_amount_out).ok_or(AmmError::MathOverflow)?;
        pool.quote_reserve = pool.quote_reserve.checked_add(pool_quote_in).ok_or(AmmError::MathOverflow)?;

        emit!(TradeEvent {
            pool: pool.key(),
            trader: ctx.accounts.user.key(),
            is_buy: true,
            base_amount: base_amount_out,
            quote_amount: total_quote_in,
            lp_fee,
            protocol_fee,
            creator_fee,
            base_reserve: pool.base_reserve,
            quote_reserve: pool.quote_reserve,
            timestamp: Clock::get()?.unix_timestamp,
        });

        Ok(())
    }

    pub fn sell(
        ctx: Context<SwapOp>,
        base_amount_in: u64,
        min_quote_out: u64,
    ) -> Result<()> {
        require!(base_amount_in > 0, AmmError::ZeroAmount);
        let pool = &ctx.accounts.pool;
        let cfg = &ctx.accounts.global_config;

        let quote_out_gross = (pool.quote_reserve as u128)
            .checked_mul(base_amount_in as u128)
            .ok_or(AmmError::MathOverflow)?
            / ((pool.base_reserve as u128)
                .checked_add(base_amount_in as u128)
                .ok_or(AmmError::MathOverflow)?);
        let lp_fee_u128 = ceil_div(
            quote_out_gross
                .checked_mul(cfg.lp_fee_bps as u128)
                .ok_or(AmmError::MathOverflow)?,
            BPS_DENOMINATOR,
        )?;
        let protocol_fee_u128 = ceil_div(
            quote_out_gross
                .checked_mul(cfg.protocol_fee_bps as u128)
                .ok_or(AmmError::MathOverflow)?,
            BPS_DENOMINATOR,
        )?;
        let creator_fee_u128 = ceil_div(
            quote_out_gross
                .checked_mul(cfg.creator_fee_bps as u128)
                .ok_or(AmmError::MathOverflow)?,
            BPS_DENOMINATOR,
        )?;

        let total_fees = lp_fee_u128
            .checked_add(protocol_fee_u128)
            .and_then(|v| v.checked_add(creator_fee_u128))
            .ok_or(AmmError::MathOverflow)?;
        require!(quote_out_gross > total_fees, AmmError::ZeroAmount);
        let user_quote_out = u64::try_from(quote_out_gross - total_fees).map_err(|_| AmmError::MathOverflow)?;
        require!(user_quote_out >= min_quote_out, AmmError::SlippageExceeded);
        let lp_fee = u64::try_from(lp_fee_u128).map_err(|_| AmmError::MathOverflow)?;
        let protocol_fee = u64::try_from(protocol_fee_u128).map_err(|_| AmmError::MathOverflow)?;
        let creator_fee = u64::try_from(creator_fee_u128).map_err(|_| AmmError::MathOverflow)?;

        // User sends base tokens into pool
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_base_token_account.to_account_info(),
                    to: ctx.accounts.pool_base_token_account.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            ),
            base_amount_in,
        )?;

        let index_bytes = pool.index.to_le_bytes();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"pool",
            &index_bytes,
            pool.creator.as_ref(),
            pool.base_mint.as_ref(),
            pool.quote_mint.as_ref(),
            &[pool.bump],
        ]];

        // Pool sends net quote out to user
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.pool_quote_token_account.to_account_info(),
                    to: ctx.accounts.user_quote_token_account.to_account_info(),
                    authority: ctx.accounts.pool.to_account_info(),
                },
                signer_seeds,
            ),
            user_quote_out,
        )?;

        if protocol_fee > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.pool_quote_token_account.to_account_info(),
                        to: ctx.accounts.protocol_fee_token_account.to_account_info(),
                        authority: ctx.accounts.pool.to_account_info(),
                    },
                    signer_seeds,
                ),
                protocol_fee,
            )?;
        }

        if creator_fee > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.pool_quote_token_account.to_account_info(),
                        to: ctx.accounts.creator_fee_token_account.to_account_info(),
                        authority: ctx.accounts.pool.to_account_info(),
                    },
                    signer_seeds,
                ),
                creator_fee,
            )?;
        }

        let pool_quote_out = user_quote_out
            .checked_add(protocol_fee)
            .and_then(|v| v.checked_add(creator_fee))
            .ok_or(AmmError::MathOverflow)?;
        let pool = &mut ctx.accounts.pool;
        pool.base_reserve = pool.base_reserve.checked_add(base_amount_in).ok_or(AmmError::MathOverflow)?;
        pool.quote_reserve = pool.quote_reserve.checked_sub(pool_quote_out).ok_or(AmmError::MathOverflow)?;

        emit!(TradeEvent {
            pool: pool.key(),
            trader: ctx.accounts.user.key(),
            is_buy: false,
            base_amount: base_amount_in,
            quote_amount: user_quote_out,
            lp_fee,
            protocol_fee,
            creator_fee,
            base_reserve: pool.base_reserve,
            quote_reserve: pool.quote_reserve,
            timestamp: Clock::get()?.unix_timestamp,
        });

        Ok(())
    }
}

fn integer_sqrt(n: u128) -> u128 {
    if n < 2 {
        return n;
    }
    let mut x = n;
    let mut y = (x + 1) / 2;
    while y < x {
        x = y;
        y = (x + n / x) / 2;
    }
    x
}

fn ceil_div(num: u128, den: u128) -> Result<u128> {
    require!(den > 0, AmmError::MathOverflow);
    let adjusted = num.checked_add(den - 1).ok_or(AmmError::MathOverflow)?;
    Ok(adjusted / den)
}

#[inline(never)]
fn init_ata_if_needed<'info>(
    payer: &AccountInfo<'info>,
    ata: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    token_program: &AccountInfo<'info>,
    associated_token_program: &AccountInfo<'info>,
) -> Result<()> {
    let expected = get_associated_token_address(authority.key, mint.key);
    require_keys_eq!(*ata.key, expected, AmmError::InvalidTokenAccount);
    if ata.data_is_empty() {
        associated_token::create(CpiContext::new(
            associated_token_program.clone(),
            associated_token::Create {
                payer: payer.clone(),
                associated_token: ata.clone(),
                authority: authority.clone(),
                mint: mint.clone(),
                system_program: system_program.clone(),
                token_program: token_program.clone(),
            },
        ))?;
    }
    Ok(())
}

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    /// CHECK: protocol fee recipient pubkey
    pub protocol_fee_recipient: UncheckedAccount<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + GlobalConfig::INIT_SPACE,
        seeds = [b"global_config"],
        bump
    )]
    pub global_config: Account<'info, GlobalConfig>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(index: u16)]
pub struct CreatePool<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,
    pub base_mint: Box<Account<'info, Mint>>,
    pub quote_mint: Box<Account<'info, Mint>>,
    #[account(
        init,
        payer = creator,
        space = 8 + Pool::INIT_SPACE,
        seeds = [b"pool".as_ref(), &index.to_le_bytes()[..], creator.key().as_ref(), base_mint.key().as_ref(), quote_mint.key().as_ref()],
        bump
    )]
    pub pool: Box<Account<'info, Pool>>,
    #[account(
        init,
        payer = creator,
        seeds = [b"pool_lp_mint", pool.key().as_ref()],
        bump,
        mint::decimals = 9,
        mint::authority = pool,
    )]
    pub lp_mint: Box<Account<'info, Mint>>,
    /// CHECK: pool base ATA initialized via init_ata_if_needed
    #[account(mut)]
    pub pool_base_token_account: UncheckedAccount<'info>,
    /// CHECK: pool quote ATA initialized via init_ata_if_needed
    #[account(mut)]
    pub pool_quote_token_account: UncheckedAccount<'info>,
    /// CHECK: pool LP ATA initialized via init_ata_if_needed
    #[account(mut)]
    pub pool_lp_token_account: UncheckedAccount<'info>,
    #[account(
        mut,
        associated_token::mint = base_mint,
        associated_token::authority = creator,
    )]
    pub user_base_token_account: Box<Account<'info, TokenAccount>>,
    #[account(
        mut,
        associated_token::mint = quote_mint,
        associated_token::authority = creator,
    )]
    pub user_quote_token_account: Box<Account<'info, TokenAccount>>,
    /// CHECK: user LP ATA initialized via init_ata_if_needed
    #[account(mut)]
    pub user_lp_token_account: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct LiquidityOp<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(
        mut,
        seeds = [b"pool".as_ref(), &pool.index.to_le_bytes()[..], pool.creator.as_ref(), pool.base_mint.as_ref(), pool.quote_mint.as_ref()],
        bump = pool.bump
    )]
    pub pool: Account<'info, Pool>,
    #[account(mut, address = pool.lp_mint)]
    pub lp_mint: Account<'info, Mint>,
    #[account(mut, address = pool.pool_base_token_account)]
    pub pool_base_token_account: Account<'info, TokenAccount>,
    #[account(mut, address = pool.pool_quote_token_account)]
    pub pool_quote_token_account: Account<'info, TokenAccount>,
    #[account(mut, token::mint = pool.base_mint, token::authority = user)]
    pub user_base_token_account: Account<'info, TokenAccount>,
    #[account(mut, token::mint = pool.quote_mint, token::authority = user)]
    pub user_quote_token_account: Account<'info, TokenAccount>,
    #[account(mut, token::mint = pool.lp_mint, token::authority = user)]
    pub user_lp_token_account: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct SwapOp<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(seeds = [b"global_config"], bump = global_config.bump)]
    pub global_config: Account<'info, GlobalConfig>,
    #[account(
        mut,
        seeds = [b"pool".as_ref(), &pool.index.to_le_bytes()[..], pool.creator.as_ref(), pool.base_mint.as_ref(), pool.quote_mint.as_ref()],
        bump = pool.bump
    )]
    pub pool: Account<'info, Pool>,
    #[account(mut, address = pool.pool_base_token_account)]
    pub pool_base_token_account: Account<'info, TokenAccount>,
    #[account(mut, address = pool.pool_quote_token_account)]
    pub pool_quote_token_account: Account<'info, TokenAccount>,
    #[account(mut, token::mint = pool.base_mint, token::authority = user)]
    pub user_base_token_account: Account<'info, TokenAccount>,
    #[account(mut, token::mint = pool.quote_mint, token::authority = user)]
    pub user_quote_token_account: Account<'info, TokenAccount>,
    #[account(mut, token::mint = pool.quote_mint, token::authority = global_config.protocol_fee_recipient)]
    pub protocol_fee_token_account: Account<'info, TokenAccount>,
    #[account(mut, token::mint = pool.quote_mint, token::authority = pool.creator)]
    pub creator_fee_token_account: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[account]
#[derive(InitSpace)]
pub struct GlobalConfig {
    pub admin: Pubkey,
    pub protocol_fee_recipient: Pubkey,
    pub lp_fee_bps: u16,
    pub protocol_fee_bps: u16,
    pub creator_fee_bps: u16,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Pool {
    pub index: u16,
    pub creator: Pubkey,
    pub base_mint: Pubkey,
    pub quote_mint: Pubkey,
    pub lp_mint: Pubkey,
    pub pool_base_token_account: Pubkey,
    pub pool_quote_token_account: Pubkey,
    pub base_reserve: u64,
    pub quote_reserve: u64,
    pub lp_supply: u64,
    pub created_at: i64,
    pub bump: u8,
    pub lp_mint_bump: u8,
}

#[event]
pub struct CreatePoolEvent {
    pub pool: Pubkey,
    pub creator: Pubkey,
    pub base_mint: Pubkey,
    pub quote_mint: Pubkey,
    pub lp_mint: Pubkey,
    pub base_amount: u64,
    pub quote_amount: u64,
    pub lp_supply: u64,
    pub timestamp: i64,
}

#[event]
pub struct DepositEvent {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub base_in: u64,
    pub quote_in: u64,
    pub lp_out: u64,
    pub base_reserve: u64,
    pub quote_reserve: u64,
    pub timestamp: i64,
}

#[event]
pub struct WithdrawEvent {
    pub pool: Pubkey,
    pub user: Pubkey,
    pub lp_in: u64,
    pub base_out: u64,
    pub quote_out: u64,
    pub base_reserve: u64,
    pub quote_reserve: u64,
    pub timestamp: i64,
}

#[event]
pub struct TradeEvent {
    pub pool: Pubkey,
    pub trader: Pubkey,
    pub is_buy: bool,
    pub base_amount: u64,
    pub quote_amount: u64,
    pub lp_fee: u64,
    pub protocol_fee: u64,
    pub creator_fee: u64,
    pub base_reserve: u64,
    pub quote_reserve: u64,
    pub timestamp: i64,
}

#[error_code]
pub enum AmmError {
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Base and quote mints must be different")]
    IdenticalMints,
    #[msg("Initial liquidity too low")]
    InsufficientInitialLiquidity,
    #[msg("Pool has no liquidity")]
    EmptyPool,
    #[msg("Insufficient pool liquidity")]
    InsufficientLiquidity,
    #[msg("Slippage limit exceeded")]
    SlippageExceeded,
    #[msg("Total fee exceeds 10%")]
    FeeTooHigh,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Invalid token account")]
    InvalidTokenAccount,
}
