# juice\_amm

`juice_amm` is a constant-product market maker. Each pool holds a base token and a quote token and keeps `base_reserve × quote_reserve` from decreasing across any instruction. Source: `programs/juice_amm/src/lib.rs`.

## Instructions

| Instruction | Signer | Arguments |
|---|---|---|
| `initialize_config` | First caller, who becomes admin | `lp_fee_bps: u16`, `protocol_fee_bps: u16`, `creator_fee_bps: u16` |
| `create_pool` | Creator | `index: u16`, `base_amount_in: u64`, `quote_amount_in: u64` |
| `deposit` | User | `lp_amount_out: u64`, `max_base_in: u64`, `max_quote_in: u64` |
| `withdraw` | User | `lp_amount_in: u64`, `min_base_out: u64`, `min_quote_out: u64` |
| `buy` | User | `base_amount_out: u64`, `max_quote_in: u64` |
| `sell` | User | `base_amount_in: u64`, `min_quote_out: u64` |

`initialize_config` requires the three fees to sum to at most 1,000 bps. The program has no instruction that changes the config after it is created.

## Pool creation

The initial LP supply is `isqrt(base_amount_in × quote_amount_in)` and must be greater than `MINIMUM_LIQUIDITY`, which is 100. The program mints 100 LP units to the pool's own LP token account, where they stay permanently, and mints the rest to the creator. A creator can create several pools for one mint pair by using different `index` values.

## Swap formulas

All fees are charged on the quote side. Each fee is rounded up.

`buy` takes an exact base output:

```
quote_in_net = ceil(quote_reserve × base_amount_out ÷ (base_reserve − base_amount_out))
fee_x        = ceil(quote_in_net × fee_x_bps ÷ 10_000)     for lp, protocol, creator
user_pays    = quote_in_net + lp_fee + protocol_fee + creator_fee
```

`sell` takes an exact base input:

```
quote_out_gross = floor(quote_reserve × base_amount_in ÷ (base_reserve + base_amount_in))
user_receives   = quote_out_gross − lp_fee − protocol_fee − creator_fee
```

The LP fee stays in the pool and is added to `quote_reserve`. The protocol fee is transferred to the quote token account of `protocol_fee_recipient`. The creator fee is transferred to the quote token account of `pool.creator`.

## Liquidity formulas

```
deposit:  base_in  = ceil(lp_amount_out × base_reserve ÷ lp_supply)     same for quote
withdraw: base_out = floor(lp_amount_in × base_reserve ÷ lp_supply)     same for quote
```

Amounts into the pool round up and amounts out of the pool round down. `withdraw` requires `lp_amount_in < lp_supply`.

## Accounts

| Account | Fields |
|---|---|
| `GlobalConfig` | `admin`, `protocol_fee_recipient`, `lp_fee_bps`, `protocol_fee_bps`, `creator_fee_bps`, `bump` |
| `Pool` | `index`, `creator`, `base_mint`, `quote_mint`, `lp_mint`, `pool_base_token_account`, `pool_quote_token_account`, `base_reserve`, `quote_reserve`, `lp_supply`, `created_at`, `bump`, `lp_mint_bump` |

## Events

`CreatePoolEvent`, `DepositEvent`, `WithdrawEvent`, and one event for each swap. The indexer in `services/api` decodes all of them.
