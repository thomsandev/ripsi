# juice\_band

`juice_band` manages automated range liquidity positions on `juice_amm` pools. Each position has base, quote and LP escrow accounts owned by an `"auth"` PDA of the position. Source: `programs/juice_band/src/lib.rs`.

## Instructions

| Instruction | Signer | Purpose |
|---|---|---|
| `init_config` | Admin. The first caller becomes admin. | Sets keeper, treasury, pause, caps and fees. Later calls by the admin update them. |
| `record_observation` | Anyone | Writes the pool reserves into a 16-entry ring buffer for the pool. |
| `create_position` | Owner | Deposits quote lamports and sets the band parameters. |
| `set_params` | Owner | Changes band parameters and the `active` flag. |
| `top_up` | Owner | Adds lamports to the fee budget. |
| `renew` | Owner | Moves `expires_at` later by `extend_secs`. |
| `enter_band` | Keeper | Swaps to the pool ratio and adds liquidity. Takes `min_lp_out`. |
| `exit_band` | Keeper | Removes `withdraw_bps` of the LP. In wait mode 1, swaps to the single asset on the breached side. |
| `owner_withdraw` | Owner | Removes the LP to escrow. Takes `deactivate: bool`. |
| `close` | Owner at any time, keeper after expiry | Returns all tokens and lamports to the owner and closes the escrows. |

## `init_config` arguments

`keeper`, `treasury`, `paused`, `min_position_lamports`, `max_position_lamports`, `max_owner_lamports`, `max_total_lamports`, `min_real_quote`, `min_gap_secs`, `max_lifetime_secs`, `fee_entry_lamports`, `fee_exit_lamports`, `close_reward_lamports`, `protocol_fee_bps`.

The admin cannot be changed. The fee arguments can change only while `total_open_lamports` is zero.

`protocol_fee_bps` is stored but never charged. Its only effect is to raise the minimum allowed `max_cost_bps`.

## `create_position` arguments and bounds

| Argument | Bound |
|---|---|
| `nonce` | any u64, part of the position seed |
| `deposit_lamports` | `min_position_lamports` to `max_position_lamports`, within owner and global caps |
| `cycles` | 1 to 100 |
| `lower_bps`, `upper_bps` | 500 to 5,000 |
| `hysteresis_bps` | 100 to 1,000, and `2 × hysteresis_bps ≤ min(lower_bps, upper_bps)` |
| `trailing` | bool |
| `withdraw_bps` | 5,000 to 10,000 |
| `wait_mode` | 0 keeps both assets, 1 holds the out-of-range asset |
| `min_gap_secs` | `min(config.min_gap_secs, 1800)` to 604,800 |
| `max_reentries_per_day` | 1 to 6 |
| `max_cost_bps` | 50 to 300, and at least pool fee plus band protocol fee plus 30 |
| `lifetime_secs` | up to `max_lifetime_secs`, which is 1 to 90 days |
| `centre_base`, `centre_quote` | the reserves that define the band centre |

The fee budget is `(cycles + 1) × (fee_entry_lamports + fee_exit_lamports) + close_reward_lamports`. It is held as lamports on the auth PDA.

## Position status

| Status | Meaning |
|---|---|
| 0 | Created, never entered |
| 1 | Liquidity is in the pool |
| 2 | Liquidity is out of the pool |

## Entry and exit conditions

`enter_band` requires all of these: the config is not paused, the position is active and not expired, the status is 0 or 2, the minimum gap has passed, the daily re-entry cap is not reached, the price is inside the band, and the remaining budget covers the action. On the first entry, or when `trailing` is true, the centre is reset to the current reserves.

`exit_band` requires the status to be 1 and at least one of these: the price is outside the band by more than the hysteresis, the pool quote reserve is below `min_real_quote`, or the position has expired.

## Owner exits ignore the pause flag

`owner_withdraw` and an owner `close` do not check `paused`. Every keeper swap is bounded by `max_cost_bps` and a slippage guard.
