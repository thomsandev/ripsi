# Five programs hold all funds and two services read and drive them

All user funds sit in accounts owned by the five on-chain programs. The off-chain services never hold user funds. The API reads chain state for fast queries, and the keeper sends the time-based and price-based transactions that the programs allow it to send.

```
Browser ── web app ── wallet signs ──────────────▶ juice_amm, juice_lock, juice_staking,
             │                                    juice_band, juice_dca
             └── REST and SSE ── API and indexer ◀── reads program accounts and events
                                  keeper ──────── signs keeper-only instructions ─▶
```

## The AMM is the base layer

`juice_amm` holds every pool. `juice_band` and `juice_dca` swap and add liquidity by cross-program invocation into `juice_amm`. They pay the same pool fees as any trader. `juice_lock` holds AMM LP tokens, and `juice_staking` accepts any SPL token as stake.

| Program | Role | Admin powers after initialization |
|---|---|---|
| `juice_amm` | Constant-product pools, swaps, LP mint and burn | None. Fees and fee recipient are fixed. |
| `juice_lock` | Time-locked token vaults in six tiers | None. Fee and treasury are fixed. |
| `juice_staking` | Reward streaming to stakers | The config admin may fund any stake pool. |
| `juice_band` | Automated range liquidity positions | Keeper, treasury, pause, caps. Fees only when no positions are open. |
| `juice_dca` | Scheduled and limit-bounded swaps | Keeper, treasury, pause, caps. Fees only when no plans are open. |

## Every config is claimed by its first caller

Each program has one config account at a fixed PDA. The first wallet to call the initialize instruction becomes the admin. No program has an instruction that transfers the admin role. The deployer must therefore initialize every config in the same session as the deploy, from the wallet or multisig that should hold the role permanently. See [Move upgrade authority to a multisig](how-to/multisig.md).

## The API is a cache that can be rebuilt

`@ripsi/api` polls the chain every 4 seconds by default, decodes program events and accounts into SQLite, and serves REST endpoints and a Server-Sent Events stream. It also polls the SOL to USD price from CoinGecko, with Coinbase as the fallback. The API holds no state that the chain does not hold. If its database is lost, it rebuilds from chain history.

## The keeper is the only automation key

`@ripsi/keeper` runs a cycle every 5 seconds. It records Band price observations, enters and exits Band positions, executes DCA slices, and closes expired positions and plans. The keeper address is stored in the Band and DCA configs. `enter_band`, `exit_band` and `execute_slice` reject any other signer.

## Account seeds

| Account | Seeds |
|---|---|
| AMM config | `"global_config"` |
| Pool | `"pool"`, index as u16 LE, creator, base mint, quote mint |
| LP mint | `"pool_lp_mint"`, pool |
| Lock config | `"lock_config"` |
| Lock record | `"lock"`, owner, LP mint, nonce as u64 LE |
| Stake config | `"stake_config"` |
| Stake pool | `"stake_pool"`, stake mint, reward mint, index as u16 LE |
| Stake vault | `"stake_vault"`, stake pool |
| Reward vault | `"reward_vault"`, stake pool |
| Band and DCA escrow authority | `"auth"`, position or plan |

The SDK exports a `derive*Pda` function for every account. Use those functions instead of rebuilding seeds by hand.
