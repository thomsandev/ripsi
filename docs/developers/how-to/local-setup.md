# Run Ripsi locally

This guide starts a local validator with the five programs, seeds test pools, and runs the API and the web app against it.

## Prerequisites

Install these tools first:

* Node.js 22 and pnpm 10.33. Run `corepack enable` to get the pinned pnpm version.
* Rust and the Solana CLI.
* Anchor 0.30.1.

## Install and build

```bash
git clone https://github.com/thomsandev/ripsi.git
cd ripsi
pnpm install
pnpm --filter @ripsi/sdk build
anchor build
```

## Start a validator with the programs

```bash
anchor localnet
```

`anchor localnet` starts `solana-test-validator` on port 8899 and deploys the programs at the addresses in `Anchor.toml`. Leave it running in its own terminal.

## Initialize configs and seed pools

```bash
RPC=http://127.0.0.1:8899 pnpm exec tsx scripts/init-configs.mts
pnpm exec tsx scripts/seed-localnet.ts
```

`init-configs.mts` makes your default Solana wallet the admin and keeper. `seed-localnet.ts` creates test mints and the RIPSI, PUMP and PEPE pools, and locks part of the RIPSI LP.

## Run the API, keeper and web app

Run each command in its own terminal:

```bash
SOLANA_RPC_URL=http://127.0.0.1:8899 SOL_USD=150 pnpm dev:api
KEEPER_KEYPAIR_PATH=~/.config/solana/id.json SOLANA_RPC_URL=http://127.0.0.1:8899 pnpm dev:keeper
VITE_API_URL=http://localhost:8787 VITE_SOLANA_RPC_URL=http://127.0.0.1:8899 pnpm dev:web
```

Open the URL that Vite prints. Set your wallet to a custom RPC at `http://127.0.0.1:8899`.

## Run the tests

```bash
pnpm test        # SDK and API unit tests
anchor test      # program integration tests on a fresh validator
pnpm ts-mocha -p ./tsconfig.anchor.json -t 1000000 tests/06_adversarial_litesvm.ts   # LiteSVM suite only
```
