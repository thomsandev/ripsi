# juice\_staking

`juice_staking` streams a reward token to stakers of a stake token, pro rata to stake, at a constant rate over a funded period. Source: `programs/juice_staking/src/lib.rs`.

## Instructions

| Instruction | Signer | Arguments |
|---|---|---|
| `initialize_config` | First caller, who becomes config admin | none |
| `initialize_pool` | Anyone, who becomes pool admin | `index: u16` |
| `fund_rewards` | Pool admin or config admin | `amount: u64`, `duration_secs: i64` |
| `stake` | Staker | `amount: u64` |
| `unstake` | Staker | `amount: u64` |
| `claim_rewards` | Staker | none |

## Reward formulas

`PRECISION` is 10¹².

```
fund_rewards(amount, duration):
  leftover          = (period_finish_ts − now) × reward_rate_scaled   if now < period_finish_ts, else 0
  reward_rate_scaled = (amount × PRECISION + leftover) ÷ duration
  period_finish_ts   = now + duration

update, on every instruction:
  reward_per_token_stored += (min(now, period_finish_ts) − last_update_ts) × reward_rate_scaled ÷ total_staked
  user.rewards_owed       += user.amount × (reward_per_token_stored − user.reward_per_token_paid) ÷ PRECISION
```

No reward accrues while `total_staked` is zero.

## Rules

* `claim_rewards` pays `min(rewards_owed, reward_vault.amount)` and keeps the remainder owed. It emits `RewardsPartialEvent` when it pays less than owed.
* `stake` and `initialize_pool` check the `paused` flags. `unstake` and `claim_rewards` do not.
* The config and pool accounts have a `paused` field, but no instruction sets it to true. Staking cannot be paused in the current build.

## Accounts

| Account | Seeds |
|---|---|
| `StakeConfig` | `"stake_config"` |
| `StakePool` | `"stake_pool"`, stake mint, reward mint, index as u16 LE |
| Stake vault | `"stake_vault"`, stake pool |
| Reward vault | `"reward_vault"`, stake pool |
| `UserStake` | see `deriveUserStakePda` in the SDK |

## Events

`StakePoolCreatedEvent`, `RewardsFundedEvent`, `StakedEvent`, `UnstakedEvent`, `RewardsClaimedEvent`, `RewardsPartialEvent`.
