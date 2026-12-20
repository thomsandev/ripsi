# Ripsi Deployment & Infrastructure Guide

## 1. Program Inventory (`Anchor.toml`)
| Program | Program ID | Purpose |
|---|---|---|
| `juice_amm` | `Ckh8C5uJmWSKBBVz2Udpku2g1zfwzV9BFen9brEKuxTP` | Constant-product AMM (`x * y = k`) |
| `juice_lock` | `EZusC8hSyH6Hvf7jaLVpHsN6hnwHm4xpZzDuCds7ZrXt` | 6-tier LP token time-locks |
| `juice_staking` | `JD1o1bMo1LqzRoLXiu4V6qkvFBZA3RiRadCXs81SkVvp` | Streaming LP/token staking rewards |
| `juice_band` | `sxkZZiVbkvX92BeANWR1Awng3WQG1wbSuJtgiVS4Zhb` | Automated range-LP position manager |
| `juice_dca` | `8P3uvBSZssRzUzwpZzKiPkSgVT5iZRaFZeb1mHhQmm3c` | Scheduled / limit-bounded DCA |

## 2. Devnet Deployment
Devnet no longer accepts sBPF v0 binaries (`anchor build` default), and solana-cli 1.18 can't parse sBPF v3.
Build with the Agave toolchain for v3 and deploy with the bundled loader script:
1. Build each program: `cargo-build-sbf --manifest-path programs/<name>/Cargo.toml --arch v3 --sbf-out-dir target/deploy`
2. Deploy (resumable, throttled for the public RPC; set `BUFFER=<addr>` to resume an upload, `RPC=` for a private RPC):
   ```bash
   pnpm exec tsx scripts/deploy-sbf.mts target/deploy/<name>-keypair.json target/deploy/<name>.so send
   ```
3. Immediately initialize admin configs (configs are claimable by the first caller):
   ```bash
   pnpm exec tsx scripts/init-configs.mts          # all deployed programs; ONLY=juice_amm,... to filter
   ```
4. Seed small test pools:
   ```bash
   SOLANA_RPC_URL=https://api.devnet.solana.com WRAP_SOL=1.2 SEED_SCALE=0.01 pnpm exec tsx scripts/seed-localnet.ts
   ```

Test hosting (free tier): web on Vercel (`vercel.json`, env `VITE_API_URL`), API on Render (`render.yaml`).

## 3. Production Hosting
- **Frontend (`@ripsi/web`)**:
  - Build: `VITE_API_URL=https://api.<domain> VITE_SOLANA_RPC_URL=https://<helius-or-triton-rpc> pnpm --filter @ripsi/web build`
  - Host `apps/web/dist/` on Cloudflare Pages or Vercel.
  - Enforce strict CSP (`frame-ancestors 'none'`, `object-src 'none'`) and HTTPS-only.
- **API & Keeper (`@ripsi/api`, `@ripsi/keeper`)**:
  - Run via `docker compose up -d --build` on a dedicated VPS / Fly.io / Railway instance.
  - Use a dedicated RPC provider (Helius / Triton) with WebSocket support; back up `api_data` (`/app/data/ripsi.db`) hourly.

## 4. Mainnet Readiness Checklist
- [ ] Build `juice_lock` with `--features mainnet-durations` (`[7d, 30d, 90d, 180d, 365d]`).
- [ ] Generate fresh Mainnet program keypairs if separating Devnet/Mainnet IDs.
- [ ] Complete external security audit & public bug bounty.
- [ ] Transfer all 5 program upgrade authorities and `admin` roles to a **Squads v4 Multisig** (2-of-3 or 3-of-5 hardware signers).
