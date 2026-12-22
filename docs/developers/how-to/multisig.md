# Move upgrade authority to a multisig

This guide moves control of the Ripsi programs from one wallet to a Squads v4 multisig. After the move, a program upgrade needs approval from several members. The guide also explains how to set the config admins on mainnet, because the programs cannot transfer an admin.

## Create the multisig

1. Open the [Squads app](https://app.squads.so) and connect a member wallet.
2. Create a multisig with 3 members and a threshold of 2. Use hardware wallets for the members where possible.
3. Copy the address of vault 0. The vault is the account that holds authority. Do not use the multisig account address.

## Transfer the upgrade authority

Run this command once for each of the five programs. The current upgrade authority must sign.

```bash
solana program set-upgrade-authority <PROGRAM_ID> \
  --new-upgrade-authority <SQUADS_VAULT_ADDRESS> \
  --skip-new-upgrade-authority-signer-check \
  --url <RPC_URL>
```

Then check the result:

```bash
solana program show <PROGRAM_ID> --url <RPC_URL>
```

The `Authority` line must show the vault address.

{% hint style="danger" %}
Check the vault address character by character before you run the command. If the address is wrong, the programs can never be upgraded again.
{% endhint %}

## Upgrade a program after the transfer

1. Write the new binary to a buffer, and set the buffer authority to the vault.
2. In the Squads app, create a program upgrade proposal that uses the buffer.
3. Members approve the proposal until the threshold is reached.
4. A member executes the proposal.

The Squads TypeScript SDK `@sqds/multisig` and the Squads CLI can do the same steps with `vaultTransactionCreate`, `proposalCreate`, `proposalApprove` and `vaultTransactionExecute`.

## Set config admins on mainnet

No Ripsi program has an instruction that changes a config admin. The admin is the wallet that first calls the initialize instruction. On devnet that wallet is a personal key, and it stays that way.

On mainnet, initialize each config from the vault:

1. Deploy the programs.
2. Build the five initialize instructions with the vault as `admin` and payer. `scripts/init-configs.mts` shows the arguments.
3. Submit them as one Squads vault transaction, approve it, and execute it before anyone else can call them.

The admin matters most for `juice_band`, `juice_dca` and `juice_staking`. The `juice_amm` and `juice_lock` admins have no instructions after initialization.

## Make a program immutable

When a program should never change again, remove its upgrade authority through a multisig proposal with `solana program set-upgrade-authority <PROGRAM_ID> --final`. This cannot be undone.
