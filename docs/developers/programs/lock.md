# juice\_lock

`juice_lock` holds tokens in a per-lock vault until an unlock time. It is used for AMM LP tokens. Source: `programs/juice_lock/src/lib.rs`.

## Instructions

| Instruction | Signer | Arguments |
|---|---|---|
| `initialize_config` | First caller, who becomes admin | `fee_lamports: u64` |
| `lock` | Owner | `tier: u8`, `amount: u64`, `nonce: u64`, `max_fee_lamports: u64`, `confirmed_forever: bool` |
| `extend` | Owner | `new_tier: u8` |
| `unlock` | Owner | none |

`initialize_config` requires `2 × fee_lamports ≤ MAX_FEE_LAMPORTS`, where `MAX_FEE_LAMPORTS` is 50,000,000 lamports. The program has no instruction that changes the config.

## Tiers

Tiers 0 to 4 are timed. Tier 5 sets `unlock_at` to `i64::MAX` and is permanent. The durations depend on the build feature.

| Tier | Default build, in seconds | Build with `mainnet-durations` |
|---|---|---|
| 0 | 420 | 7 days |
| 1 | 1,800 | 30 days |
| 2 | 5,400 | 90 days |
| 3 | 10,800 | 180 days |
| 4 | 21,900 | 365 days |
| 5 | permanent | permanent |

## Rules

* `lock` and `extend` transfer the fee in lamports to the treasury. Tier 5 costs twice `fee_lamports`.
* `lock` fails with `FeeOutOfRange` if the fee is greater than `max_fee_lamports`. `extend` has no such argument.
* `lock` with tier 5 fails with `ForeverNotConfirmed` unless `confirmed_forever` is true.
* `extend` sets `unlock_at = now + duration(new_tier)`. It fails with `CannotShortenLock` unless the new time is later than the current one. A tier 5 lock cannot be extended.
* `unlock` fails with `StillLocked` before `unlock_at` and with `LockedForever` for tier 5. On success it transfers the full amount to the destination and sets `unlocked`.

## Accounts

| Account | Seeds | Fields |
|---|---|---|
| `LockConfig` | `"lock_config"` | `admin`, `treasury`, `fee_lamports`, `bump` |
| `LockRecord` | `"lock"`, owner, LP mint, nonce | `owner`, `pool`, `lp_mint`, `vault`, `amount`, `nonce`, `tier`, `locked_at`, `unlock_at`, `unlocked`, `bump`, `vault_bump` |

## Events

`LockedEvent`, `ExtendedEvent`, `UnlockedEvent`.
