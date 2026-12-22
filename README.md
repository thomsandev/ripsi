# Ripsi

Ripsi is a liquidity platform on Solana. It has a constant-product AMM, LP token locks, staking, automated range liquidity called Band, and DCA and limit orders. The beta runs on Solana devnet at [ripsi.vercel.app](https://ripsi.vercel.app).

The programs have not had an external audit.

## Documentation

The documentation has two separate books:

* The [user guide](docs/user-guide/README.md) is for people who use the app.
* The [developer documentation](docs/developers/README.md) is for people who integrate with, run or deploy Ripsi.

Each book has its own `.gitbook.yaml`, so each can be synced to its own GitBook space.

## Repository layout

| Path | Contents |
|---|---|
| `programs/` | The five Anchor programs |
| `packages/sdk` | `@ripsi/sdk`, the shared TypeScript library |
| `services/api` | `@ripsi/api`, the indexer and REST API |
| `services/keeper` | `@ripsi/keeper`, the automation bot |
| `apps/web` | `@ripsi/web`, the web app |
| `scripts/` | Deploy, config and seed scripts |
| `tests/` | Program integration and LiteSVM tests |

To run Ripsi on your machine, follow [Run Ripsi locally](docs/developers/how-to/local-setup.md).
