# Deploy the programs and services

This guide deploys the five programs to a Solana cluster, claims their configs, and hosts the web app, API and keeper. The commands use devnet. For mainnet, follow the same steps with the mainnet changes in the last section.

## Build the programs for sBPF v3

Devnet and mainnet run current Agave validators, which reject sBPF v0 binaries. `anchor build` with the Solana 1.18 toolchain produces v0, so build each program with the Agave `cargo-build-sbf`:

```bash
for p in juice_amm juice_lock juice_staking juice_band juice_dca; do
  cargo-build-sbf --manifest-path programs/$p/Cargo.toml --arch v3 --sbf-out-dir target/deploy
done
```

For mainnet, build `juice_lock` with `--features mainnet-durations`.

## Upload each program

Solana CLI 1.18 cannot parse sBPF v3 files. `scripts/deploy-sbf.mts` uploads through the upgradeable loader directly. It writes the buffer in rounds that stay under public RPC rate limits, checks the buffer, simulates the deploy, and sends it only if the simulation succeeds.

```bash
pnpm exec tsx scripts/deploy-sbf.mts target/deploy/juice_amm-keypair.json target/deploy/juice_amm.so sim
pnpm exec tsx scripts/deploy-sbf.mts target/deploy/juice_amm-keypair.json target/deploy/juice_amm.so send
```

The script pays from `~/.config/solana/id.json`. That wallet becomes the upgrade authority. Set `RPC` to use a private RPC. If an upload stops, run the command again with `BUFFER` set to the buffer address it printed. Each program needs about 1.5 times its file size in rent, plus fees.

## Claim the configs in the same session

Each config belongs to the first wallet that initializes it, and no instruction can change that admin later. Run the initializer as soon as the programs are deployed:

```bash
pnpm exec tsx scripts/init-configs.mts
```

The script skips configs that already exist. Set `ONLY=juice_amm,juice_lock` to limit it to some programs, and set `KEEPER` to the keeper's public key. The default keeper is the paying wallet. The values it sets are listed in [Current parameters](../parameters.md).

## Seed test pools on devnet

```bash
SOLANA_RPC_URL=https://api.devnet.solana.com WRAP_SOL=1.2 SEED_SCALE=0.01 \
  pnpm exec tsx scripts/seed-localnet.ts
```

## Host the web app on Vercel

`vercel.json` in the repository root holds the install command, build command and output directory. Import the repository in Vercel and set these environment variables:

* `VITE_API_URL`: the API URL.
* `VITE_SOLANA_RPC_URL`: the RPC URL. The default is the public devnet RPC.

## Host the API on Render

`render.yaml` defines a Docker web service built from `Dockerfile.api` with the health check `/v1/health`. Create a Render blueprint from the repository. The free plan sleeps after 15 minutes and has no persistent disk, so the API rebuilds its database from the chain after each restart.

## Host the keeper

The keeper needs a process that runs all the time and a keypair file. Free web hosts do not fit, because they sleep. Run it on a small VPS with `docker compose up -d keeper`, with the keypair at `.keys/keeper.json`. See [Keeper](../keeper.md).

## Mainnet changes

Make these changes before a mainnet deploy:

1. Build `juice_lock` with `--features mainnet-durations`.
2. Generate new program keypairs if mainnet must have different addresses from devnet, and update `declare_id!`, `Anchor.toml` and `PROGRAM_IDS` in the SDK.
3. Initialize the configs from the multisig vault, not from a personal wallet. See [Move upgrade authority to a multisig](multisig.md).
4. Set mainnet values in `scripts/init-configs.mts`, with low Band and DCA caps.
5. Use a paid RPC such as Helius or Triton for the web app, API and keeper.
6. Host the API on a plan with a persistent disk, and back up `/app/data/ripsi.db` every hour.
