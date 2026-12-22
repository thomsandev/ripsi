# Ripsi Go-To-Market, Marketing & Community Playbook

## 1. Identity & Pre-Launch Setup (Zero-to-One)
Since only `https://github.com/thomsandev/ripsi` exists today:
1. **Domain:** Register `ripsi.app` or `ripsi.xyz` via privacy-protected registrar (Cloudflare Registrar / Njalla).
2. **Socials (under `thomsandev@proton.me`):**
   - X (`@ripsidex` / `@ripsipools`), Discord Server, Telegram Announcement Channel + Community Chat.
3. **Docs:** Publish `docs/` via GitHub Pages / Mintlify at `docs.<domain>`.

## 2. Positioning & Messaging
- **Tagline:** *Solana liquidity, verifiable LP locks, and automated range-LP/DCA — in one terminal.*
- **Core Differentiators:**
  1. Creator fee split (`5 bps`) + auto-compounding LP yield (`20 bps`) on constant-product pools.
  2. Verifiable on-chain LP locks with 6 tiers and public countdown cards (`/locks`).
  3. Built-in automated Band (range-LP) and DCA execution without leaving the pool view.

## 3. Launch Phases
1. **Phase 1 — Devnet Public Beta (Weeks 1–2):**
   - Open Devnet app + faucet guide; run "Create a Pool, Lock LP, Run Band/DCA" bug-hunt.
   - Publish technical walkthroughs on X & GitHub Discussions.
2. **Phase 2 — Incentivized Testnet / Audit Window (Weeks 3–4):**
   - Track active Devnet testers via indexed `/v1/pools`, `/v1/locks`, and `/v1/band` addresses.
   - Publish security audit report & open bug bounty.
3. **Phase 3 — Mainnet Launch (Week 5+):**
   - Mainnet announcement thread (requires explicit founder sign-off before posting).
   - Live liquidity & lock telemetry dashboard.

## 4. Discord & Telegram Community Structure
- **Discord Channels:** `#announcements` (read-only), `#verify`, `#general`, `#pool-support`, `#bug-reports`, `#dev-sdk`, `#mod-logs` (private).
- **Anti-Scam Rules:** Auto-delete links from new accounts, disable DM-first bots, pin official domain + program IDs in `#announcements`.
