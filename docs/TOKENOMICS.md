# Ripsi Tokenomics & Treasury Specification

## 1. Protocol-First Fee Architecture (Verified On-Chain)

### `juice_amm` (Constant-Product $x \cdot y = k$)
- **Default Fee Split (30 bps / 0.30% total, hard cap 1,000 bps):**
  - **20 bps LP Fee:** Retained directly in `pool_quote_token_account`, compounding LP token value automatically.
  - **5 bps Protocol Fee:** Sent in `quote_mint` (WSOL/USDC) to `global_config.protocol_fee_recipient`.
  - **5 bps Creator Fee:** Sent in `quote_mint` to `pool.creator` to incentivize pool deployment and initial liquidity.
- **Solvency Invariants:** `MINIMUM_LIQUIDITY = 100` permanently locked on `create_pool`; `ceil_div` on inflows and `floor` on outflows guarantee $k_{\text{after}} \ge k_{\text{before}}$.

### `juice_lock` (LP Time-Locks)
- **Tiers:** `0..4` (`[7d, 30d, 90d, 180d, 365d]` under `mainnet-durations`; `[420s, 1800s, 5400s, 10800s, 21900s]` in dev/test) + Tier `5` (`Forever`, `i64::MAX`).
- **Fee:** Flat `fee_lamports` (capped at `50_000_000` lamports = `0.05 SOL`), charged on both `lock` and `extend`, with a **2x fee premium on Tier 5** irreversible locks.

### `juice_band` & `juice_dca` (Automated Vaults)
- **Protocol Fee Cap:** `<= 500 bps` (5% max) enforced on-chain.
- **Keeper Fee Caps:** `<= 0.05 SOL` (`50_000_000` lamports) hard cap per instruction on `fee_entry_lamports`, `fee_exit_lamports`, `close_reward_lamports`, and `keeper_fee_lamports`.
- **Exposure Caps:** Per-position (`max_position_lamports` / `max_plan_lamports`), per-owner (`max_owner_lamports`), and global (`max_total_lamports`) caps limit blast radius during early Mainnet rollout.

---

## 2. Treasury & Optional `$RIPSI` Fee-to-Staking Pipeline (Phase 2)
Currently, protocol fees accrue in WSOL/USDC to `protocol_fee_recipient` / `treasury`, while `juice_staking` is funded via `fund_rewards`.

When/if `$RIPSI` is launched:
1. **Fee Allocation Policy (Draft):**
   - `50%` Protocol Treasury (ops, RPC, audits, keeper gas).
   - `50%` Staking Rewards (converted to `$RIPSI` via AMM/Jupiter TWAP and distributed via `juice_staking::fund_rewards` on weekly epochs).
2. **Initial Liquidity & Lock Commitment:**
   - Pair initial `$RIPSI / SOL` liquidity and lock `>= 80%` of protocol-owned LP tokens in `juice_lock` Tier 4 (1 year) or Tier 5 (Forever) so lock verification is publicly visible on `/locks`.
