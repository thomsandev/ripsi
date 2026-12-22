# Current parameters

This page lists the config values on devnet and the limits compiled into the programs. Devnet values were set by `scripts/init-configs.mts`. Mainnet values will be added before launch.

## Devnet config values

| Program | Parameter | Value |
|---|---|---|
| `juice_amm` | `lp_fee_bps`, `protocol_fee_bps`, `creator_fee_bps` | 20, 5, 5 |
| `juice_lock` | `fee_lamports` | 10,000,000 |
| `juice_band` | `min_position_lamports`, `max_position_lamports` | 100,000,000, 100,000,000,000 |
| `juice_band` | `max_owner_lamports`, `max_total_lamports` | 500,000,000,000, 1,000,000,000,000 |
| `juice_band` | `min_real_quote` | 1,000,000,000 |
| `juice_band` | `min_gap_secs`, `max_lifetime_secs` | 1, 604,800 |
| `juice_band` | `fee_entry_lamports`, `fee_exit_lamports`, `close_reward_lamports` | 1,000,000, 1,000,000, 500,000 |
| `juice_band` | `protocol_fee_bps` | 5 |
| `juice_dca` | `min_interval_secs`, `max_duration_secs` | 2, 3,600 |
| `juice_dca` | `keeper_fee_lamports`, `protocol_fee_bps` | 500,000, 5 |
| `juice_dca` | `min_fill_lamports`, `max_fill_lamports` | 10,000,000, 50,000,000,000 |
| `juice_dca` | `max_plan_lamports`, `max_owner_lamports`, `max_total_lamports` | 100,000,000,000, 200,000,000,000, 1,000,000,000,000 |

Band and DCA store `protocol_fee_bps` but do not charge it. Their swaps pay the normal AMM fees.

The lock tier durations on devnet are the default build values: 420, 1,800, 5,400, 10,800 and 21,900 seconds.

## Limits compiled into the programs

| Limit | Value |
|---|---|
| AMM total fee | 1,000 bps |
| Lock fee, including the tier 5 multiplier | 50,000,000 lamports |
| Band entry fee, exit fee and close reward, each | 50,000,000 lamports |
| DCA keeper fee | 50,000,000 lamports |
| Band and DCA `protocol_fee_bps` | 500 |
| Band `max_lifetime_secs` | 86,400 to 7,776,000 |

## Which values can change

| Value | Can change after initialization |
|---|---|
| AMM fees and fee recipient | No |
| Lock fee and treasury | No |
| Band and DCA keeper, treasury, pause, caps and intervals | Yes, by the admin |
| Band and DCA fees | Yes, by the admin, only when no positions or plans are open |
| Any admin address | No |
