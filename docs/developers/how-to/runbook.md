# Operate the services

This runbook lists the checks and the response steps for the API, the keeper and the programs.

## Monitor

Watch these signals:

* API: alert when `lastIndexedSlot` in `/v1/health` is more than 100 slots behind the chain, or when more than 1% of requests return HTTP 5xx.
* Keeper: alert when a cycle reports errors several times in a row, or when the keeper balance falls below 0.5 SOL.
* Database: back up `/app/data/ripsi.db` every hour to storage outside the host. On the free Render plan there is no disk to back up, and the API rebuilds from the chain.

## Switch to another RPC

1. Set `SOLANA_RPC_URL` to the backup endpoint in the environment of the API and keeper.
2. Restart both. With Docker, run `docker compose up -d api keeper`.
3. Check that `lastIndexedSlot` in `/v1/stats` increases within 10 seconds.

## Pause automation in an incident

If a fault in Band or DCA is suspected, the admin pauses new activity:

* `juice_band`: call `init_config` with the current values and `paused` set to true.
* `juice_dca`: call `init_config` with the current values and `paused` set to true.

While paused, owners can still withdraw and close Band positions and cancel DCA plans.

`juice_staking` cannot be paused in the current build. Stakers can always unstake and claim. `juice_amm` and `juice_lock` have no pause switch. Swaps, withdrawals and unlocks stay open.

If a program bug is confirmed, prepare a fixed build and upgrade it through the multisig. See [Move upgrade authority to a multisig](multisig.md).

## Rotate the keeper key

1. Create a new keypair and fund it with 1 to 2 SOL.
2. Call `init_config` on `juice_band` and `juice_dca` with the new `keeper` and every other value unchanged.
3. Restart the keeper with the new `KEEPER_KEYPAIR_PATH`.
4. Move the remaining SOL out of the old key.

## Key storage

Do not store the upgrade authority or the config admin on a server. Keep only the keeper key on the keeper host, with 1 to 2 SOL in it.
