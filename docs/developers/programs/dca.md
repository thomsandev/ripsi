# juice\_dca

`juice_dca` escrows an input token and lets the keeper swap it into the output token in equal slices through `juice_amm`, with an optional limit price. Limit orders in the app are DCA plans. Source: `programs/juice_dca/src/lib.rs`.

## Instructions

| Instruction | Signer | Arguments |
|---|---|---|
| `init_config` | Admin. The first caller becomes admin. | `keeper`, `treasury`, `paused`, `min_interval_secs`, `max_duration_secs`, `keeper_fee_lamports`, `protocol_fee_bps`, `min_fill_lamports`, `max_fill_lamports`, `max_plan_lamports`, `max_owner_lamports`, `max_total_lamports` |
| `create_plan` | Owner | `nonce`, `side`, `total_in`, `fills_total`, `interval_secs`, `start_at`, `max_cost_bps`, `limit_num`, `limit_den` |
| `execute_slice` | Keeper | `min_out_guard: u64` |
| `close_plan` | Owner at any time, keeper after expiry | none |

The admin cannot be changed. `keeper_fee_lamports` and `protocol_fee_bps` can change only while `total_open_lamports` is zero.

`protocol_fee_bps` is stored but never charged in the current build.

## `create_plan` rules

* `side` 0 buys base with quote. `side` 1 sells base for quote.
* `fills_total` is at least 2.
* `interval_secs` is at least `min_interval_secs`, and `fills_total × interval_secs` is at most `max_duration_secs`.
* `max_cost_bps` is 50 to 500.
* `start_at` 0 means now. Any other value must be between 60 seconds ago and 7 days ahead.
* `expires_at` is the start plus twice the scheduled duration.
* The plan notional is checked against the fill, plan, owner and global caps. For `side` 1 the notional is estimated from spot reserves at creation.
* The program moves `fills_total × keeper_fee_lamports` into the auth PDA as the keeper budget.

## `execute_slice` rules

1. The config is not paused, the plan status is 0, `now ≥ next_fill_at`, and `now ≤ expires_at`.
2. If `limit_num` and `limit_den` are both non-zero, the price check uses `quote_reserve × limit_den` against `limit_num × base_reserve`. A buy requires the left side to be at most the right side. A sell requires it to be at least the right side.
3. The slice is `input_escrow ÷ remaining_fills`. The last fill takes the whole remainder.
4. The swap output must be at least `min_out_guard`, and the cost must be at most `max_cost_bps`.
5. The output goes to the owner's token account, and the keeper is paid `keeper_fee_lamports`.

## Plan status

| Status | Meaning |
|---|---|
| 0 | Active |
| 1 | Complete |
| 2 | Expired |
| 3 | Cancelled |

`close_plan` by the owner does not check `paused`. It returns the remaining input, any output, the unused keeper budget and the rent.
