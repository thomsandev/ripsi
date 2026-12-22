# Keeper

`@ripsi/keeper` sends the instructions that only the configured keeper may sign. Source: `services/keeper/src`.

## Cycle

The keeper runs one cycle every `KEEPER_INTERVAL_MS`. Each cycle does these steps in order:

1. Loads open Band positions and DCA plans from the chain.
2. Calls `record_observation` for each Band pool whose newest observation is older than `OBS_STALE_SECS`.
3. Calls `enter_band` or `exit_band` for each Band position whose condition is met. An expired position that is in the pool is exited.
4. Calls `execute_slice` for each DCA plan that is due and inside its limit price.

Errors are collected in the cycle result and do not stop the cycle.

The keeper does not call `close` or `close_plan`. The programs allow the keeper to close expired positions and plans, and the Band close reward pays for it, but the current keeper leaves closing to the owner.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `KEEPER_KEYPAIR_PATH` | required | Keypair file. Its public key must equal `keeper` in the Band and DCA configs. |
| `SOLANA_RPC_URL` | required | RPC endpoint |
| `KEEPER_INTERVAL_MS` | `5000` | Cycle interval |
| `OBS_STALE_SECS` | `300` | Observation age that triggers `record_observation` |
| `DRY_RUN` | off | Logs the planned actions without sending them |
| `DEBUG` | off | Verbose logging |

## Run

```bash
pnpm --filter @ripsi/keeper build
KEEPER_KEYPAIR_PATH=~/.config/solana/keeper.json \
SOLANA_RPC_URL=https://api.devnet.solana.com \
pnpm --filter @ripsi/keeper start
```

With Docker, put the keypair at `.keys/keeper.json` and run `docker compose up -d keeper`. The compose file mounts it read-only.

## Funding

The keeper wallet pays transaction fees and receives the per-action fees from users. Keep 1 to 2 SOL in it. Alert when the balance falls below 0.5 SOL.
