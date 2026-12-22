# Ripsi Business Development & Ecosystem Partnerships

## 1. Aggregator & Data Indexer Integrations
1. **Jupiter (`jup.ag`):**
   - Implement the `Amm` Rust trait adapter for `juice_amm` (`Ckh8C5uJmWSKBBVz2Udpku2g1zfwzV9BFen9brEKuxTP`) so Jupiter routes swaps through Ripsi pools automatically.
2. **DexScreener / Birdeye / GeckoTerminal:**
   - Expose standard `/v1/pools`, `/v1/pools/:id/ohlc`, and `/v1/pools/:id/trades` endpoints from `@ripsi/api` and submit indexer adapter PRs.
3. **RugCheck / Token Security Scanners:**
   - Provide `/v1/locks/pool/:id` (`lockedPctOfCirculating`, `forever`, `unlockAt`) so external scanners display Ripsi LP lock badges.

## 2. Token Creator & Launchpad Onboarding
- **Target Partner Profile:** Solana token creators and launchpads needing instant post-launch liquidity + credible LP lock proof.
- **Value Proposition:**
  - `5 bps` creator fee paid directly in `quote_mint` (SOL/USDC) on every buy & sell.
  - Built-in LP Lock UI (`/locks`) with shareable lock verification cards.
  - Automated Band LP and DCA tools for treasury/market-making management.

## 3. Infrastructure & Audit Partners
- **RPC:** Apply for Helius / Triton developer/startup credits for Mainnet `@ripsi/api` & `@ripsi/keeper`.
- **Security:** Solicit quotes from 2 Solana/Anchor audit firms + list scope (`programs/juice_amm`, `juice_lock`, `juice_staking`, `juice_band`, `juice_dca`, ~5,000 LOC total) on Immunefi / Sherlock.
