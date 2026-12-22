# Error codes

Anchor numbers each program's custom errors from 6000 in the order of its error enum. A failed transaction log shows the code and the name. The IDL files in `packages/sdk/src/idl` hold the same list.

## juice\_amm

| Code | Name | Cause |
|---|---|---|
| 6000 | `ZeroAmount` | An amount is zero. |
| 6001 | `IdenticalMints` | Base and quote mints are the same. |
| 6002 | `InsufficientInitialLiquidity` | `isqrt(base × quote)` is 100 or less. |
| 6003 | `EmptyPool` | The pool has no LP supply. |
| 6004 | `InsufficientLiquidity` | The output is not less than the reserve, or the LP burn is not less than the supply. |
| 6005 | `SlippageExceeded` | A `max_*_in` or `min_*_out` bound failed. |
| 6006 | `FeeTooHigh` | The fees sum to more than 1,000 bps. |
| 6007 | `MathOverflow` | Arithmetic overflow. |
| 6008 | `InvalidTokenAccount` | A token account does not match the pool. |

## juice\_lock

| Code | Name | Cause |
|---|---|---|
| 6000 | `InvalidTier` | The tier is greater than 5. |
| 6001 | `ZeroAmount` | The amount is zero. |
| 6002 | `FeeOutOfRange` | The fee is greater than `max_fee_lamports` or the program cap. |
| 6003 | `AlreadyUnlocked` | The lock was already unlocked. |
| 6004 | `AlreadyForever` | A tier 5 lock cannot be extended. |
| 6005 | `CannotShortenLock` | The new unlock time is not later than the current one. |
| 6006 | `LockedForever` | A tier 5 lock cannot be unlocked. |
| 6007 | `StillLocked` | The unlock time has not passed. |
| 6008 | `MathOverflow` | Arithmetic overflow. |
| 6009 | `InvalidPool` | The pool does not match the LP mint. |
| 6010 | `ForeverNotConfirmed` | Tier 5 was requested without `confirmed_forever`. |

## juice\_staking

| Code | Name | Cause |
|---|---|---|
| 6000 | `Unauthorized` | The signer is not the owner or an admin. |
| 6001 | `Paused` | The config or pool is paused. |
| 6002 | `ZeroAmount` | The amount is zero. |
| 6003 | `InvalidDuration` | `duration_secs` is zero or less. |
| 6004 | `InvalidPool` | The user stake belongs to another pool. |
| 6005 | `InsufficientStake` | The unstake amount is greater than the stake. |
| 6006 | `NothingToClaim` | No reward is owed, or the reward vault is empty. |
| 6007 | `MathOverflow` | Arithmetic overflow. |

## juice\_band

| Code | Name | Cause |
|---|---|---|
| 6000 | `Unauthorized` | The signer is not the admin, owner or keeper. |
| 6001 | `Paused` | The config is paused. |
| 6002 | `InvalidConfig` | An `init_config` argument is out of range. |
| 6003 | `ZeroAmount` | An amount is zero. |
| 6004 | `PoolLiquidityTooLow` | The pool quote reserve is below `min_real_quote`. |
| 6005 | `InvalidBandWidth` | `lower_bps` or `upper_bps` is outside 500 to 5,000. |
| 6006 | `InvalidHysteresis` | `hysteresis_bps` is outside 100 to 1,000 or more than half the narrower side. |
| 6007 | `InvalidWithdrawBps` | `withdraw_bps` is outside 5,000 to 10,000. |
| 6008 | `InvalidWaitMode` | `wait_mode` is not 0 or 1. |
| 6009 | `InvalidMinGap` | `min_gap_secs` is out of range. |
| 6010 | `InvalidMaxReentries` | `max_reentries_per_day` is outside 1 to 6. |
| 6011 | `InvalidMaxCost` | `max_cost_bps` is out of range. |
| 6012 | `InvalidCycles` | `cycles` is outside 1 to 100. |
| 6013 | `InvalidLifetime` | The lifetime or extension is out of range. |
| 6014 | `DepositTooSmall` | The deposit is below `min_position_lamports`. |
| 6015 | `DepositTooLarge` | The deposit is above `max_position_lamports`. |
| 6016 | `OwnerCapExceeded` | The owner's open total would exceed `max_owner_lamports`. |
| 6017 | `GlobalCapExceeded` | The global open total would exceed `max_total_lamports`. |
| 6018 | `PositionPaused` | The position is not active. |
| 6019 | `PositionExpired` | The position has expired. |
| 6020 | `PositionNotExpired` | The keeper tried to close before expiry. |
| 6021 | `InvalidStatus` | The position status does not allow the instruction. |
| 6022 | `MinGapNotMet` | The minimum gap since the last action has not passed. |
| 6023 | `DailyReentryCapReached` | The daily re-entry cap is reached. |
| 6024 | `BandConditionNotMet` | The entry or exit condition is false. |
| 6025 | `InsufficientFeeBudget` | The fee budget cannot pay the action. |
| 6026 | `CostTooHigh` | The swap cost exceeds `max_cost_bps`. |
| 6027 | `SlippageExceeded` | A slippage guard failed. |
| 6028 | `MathOverflow` | Arithmetic overflow. |
| 6029 | `AccountingUnderflow` | An open-total counter would go below zero. |
| 6030 | `PositionsOpenCannotChangeFee` | A fee change was attempted while positions are open. |

## juice\_dca

| Code | Name | Cause |
|---|---|---|
| 6000 | `Unauthorized` | The signer is not the admin, owner or keeper. |
| 6001 | `Paused` | The config is paused. |
| 6002 | `InvalidConfig` | An `init_config` argument is out of range. |
| 6003 | `InvalidSide` | `side` is not 0 or 1. |
| 6004 | `ZeroAmount` | An amount is zero. |
| 6005 | `InvalidFillsTotal` | `fills_total` is less than 2. |
| 6006 | `InvalidInterval` | `interval_secs` is below `min_interval_secs`. |
| 6007 | `DurationTooLong` | The plan duration exceeds `max_duration_secs`. |
| 6008 | `InvalidMaxCost` | `max_cost_bps` is outside 50 to 500. |
| 6009 | `EmptyPool` | The pool has no liquidity. |
| 6010 | `InvalidMint` | A mint does not match the plan side. |
| 6011 | `FillTooSmall` | The per-fill notional is below `min_fill_lamports`. |
| 6012 | `FillTooLarge` | The per-fill notional is above `max_fill_lamports`. |
| 6013 | `PlanTooLarge` | The plan notional exceeds `max_plan_lamports`. |
| 6014 | `OwnerCapExceeded` | The owner's open total would exceed `max_owner_lamports`. |
| 6015 | `GlobalCapExceeded` | The global open total would exceed `max_total_lamports`. |
| 6016 | `InvalidStartAt` | `start_at` is outside the allowed window. |
| 6017 | `PlanNotActive` | The plan status is not 0. |
| 6018 | `PlanAlreadyComplete` | All fills are done. |
| 6019 | `TooEarly` | `next_fill_at` has not passed. |
| 6020 | `PlanExpired` | The plan has expired. |
| 6021 | `PlanNotExpired` | The keeper tried to close before expiry. |
| 6022 | `PriceLimitNotMet` | The pool price is outside the limit. |
| 6023 | `CostTooHigh` | The swap cost exceeds `max_cost_bps`. |
| 6024 | `SlippageExceeded` | The output is below `min_out_guard`. |
| 6025 | `InsufficientFeeBudget` | The keeper budget cannot pay the fill. |
| 6026 | `MathOverflow` | Arithmetic overflow. |
| 6027 | `PositionsOpenCannotChangeFee` | A fee change was attempted while plans are open. |
