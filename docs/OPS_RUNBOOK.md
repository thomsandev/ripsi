# Ripsi Operations & Incident Response Runbook

## 1. Service Health & Monitoring
- **API (`/v1/health`, `/v1/stats`):** Alert if `lastIndexedSlot` lags chain slot by `> 100` slots or HTTP 5xx rate `> 1%`.
- **Keeper (`@ripsi/keeper`):** Monitor `errors[]` array per cycle and keeper SOL balance (alert `< 0.5 SOL`).
- **Database Backups:** Snapshot `/app/data/ripsi.db` hourly to encrypted off-host storage.

## 2. RPC Failover Procedure
1. Update `SOLANA_RPC_URL` in `.env` / `docker-compose.yml` to secondary Helius/Triton endpoint.
2. Restart `@ripsi/api` and `@ripsi/keeper`: `docker compose up -d api keeper`.
3. Verify `/v1/stats` advances `lastIndexedSlot` within 10 seconds.

## 3. Emergency Circuit-Breaker SOP
- **`juice_staking`:** Admin sets `stake_config.paused = true` (Note: `unstake` and `claim_rewards` remain callable so user principal is never trapped).
- **`juice_band`:** Admin sets `band_config.paused = true` via `init_config` (Note: `exit_band` and `owner_withdraw` remain callable anytime).
- **`juice_dca`:** Admin sets `dca_config.paused = true` via `init_config` (Note: `close_plan` remains callable by owners anytime to withdraw escrowed funds).
- **`juice_amm` & `juice_lock`:** Fully immutable/non-custodial (no admin pause switch; user LP & unlock paths remain open).

## 4. Key Management & Multisig
- Never store Mainnet upgrade authority or treasury keys on hot servers.
- Use a **Squads v4 Multisig** (hardware wallets) for all program upgrade authorities and `admin` config accounts.
- Keep keeper hot wallet (`KEEPER_KEYPAIR_PATH`) funded only with minimal operational gas (`1–2 SOL`).
