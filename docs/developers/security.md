# Security model

This page explains what each party can and cannot do with user funds, which parts have been tested, and what remains before a mainnet launch.

## Users keep the only path to their funds

Every user asset sits in a PDA-owned account. The AMM pool vaults release tokens only through `withdraw`, `buy` and `sell`, and each of those enforces the constant-product rule and a slippage bound. Lock vaults release tokens only to the lock owner after `unlock_at`. Band and DCA escrows release tokens only to the owner or into the owner's position.

Owner exits do not depend on the admin or the keeper. `unstake`, `claim_rewards`, Band `owner_withdraw`, Band `close` by the owner, and DCA `close_plan` by the owner all skip the pause check.

## The admin can tune automation but cannot move funds

The admin of `juice_band` and `juice_dca` can change the keeper, treasury, pause flag, caps and intervals. Fee changes are rejected while any position or plan is open, so an open position always runs on the fees it was created with. The admins of `juice_amm` and `juice_lock` have no instruction available after initialization. The staking admin can only add rewards.

No program has an instruction that changes the admin. See [Move upgrade authority to a multisig](how-to/multisig.md) for what this means for a mainnet deploy.

## The keeper can only act within the owner's bounds

The keeper can enter, exit and execute only when the on-chain condition is true. Each keeper swap is bounded by the owner's `max_cost_bps` and a slippage guard, and each pays a fixed fee from the owner's prepaid budget. A compromised keeper key can make positions trade at the worst price the owner allowed, or stop acting. It cannot send funds to itself beyond the fixed fees.

## The upgrade authority is the largest risk

A program upgrade replaces all of the rules above. During the beta, one wallet holds the upgrade authority of all five programs. Before mainnet, the authority must move to a multisig, or the programs must be made immutable.

## Testing so far

The repository has these test suites:

* Anchor integration tests for each program in `tests/01_juice_amm.ts` to `tests/05_juice_dca.ts`.
* Adversarial tests in `tests/06_adversarial_litesvm.ts`, run against the deployed sBPF v3 binaries in LiteSVM. They cover minimum liquidity, dust swaps, slippage and fee-recipient guards, lock expiry edges, staking precision, Band timing guards, DCA limits and refunds, and fee changes with open positions.
* SDK math tests, which check that the TypeScript quotes match the on-chain arithmetic.
* API tests for the indexer and endpoints.

No external audit has been done. With no audit budget, the following steps reduce the risk at low cost:

1. Move the upgrade authority to a multisig before any real funds are deposited.
2. Keep the Band and DCA caps low for the first weeks of mainnet.
3. Publish a bug bounty with a reward paid from protocol fees.
4. Ask for a community review in Solana security channels.
5. Run a free automated scanner such as `cargo audit` and a Solana static analyzer.

## Known limitations

* The `paused` flag in `juice_staking` cannot be set, so staking cannot be paused.
* `extend` in `juice_lock` has no maximum-fee argument. The fee is fixed after initialization, so this does not let a user be overcharged today.
* Anyone can create a pool or a stake pool for any mint. The `canonical` and `verified` fields in the API are always true during the beta.
