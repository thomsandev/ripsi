# Ripsi sustainability and token plan

*Internal draft. Not legal or financial advice. Counsel must review the token sections before any token is created.*

Ripsi must pay for itself from trading fees before it has a token. This plan sets out where the revenue comes from, what it must cover, the milestones that come before a token, and the rules a token must follow if one is launched. Its purpose is to keep Ripsi from becoming a project whose token is worth nothing.

## Most DeFi tokens fail for four reasons that this plan avoids

Four patterns account for most DeFi tokens that lost their value:

1. Yield paid in new tokens. A protocol prints its token to pay high APRs, farmers sell the new tokens, and the price falls until the yield is worthless.
2. No revenue behind the token. The token only grants votes, so its price rests on speculation alone.
3. Large unlocks. Team and investor tokens unlock on a schedule and are sold into thin liquidity.
4. A token before a product. The token launches with the protocol, the launch attention fades, and nothing supports the price.

Each rule in this plan answers one of these patterns. Ripsi launches with no token, pays no yield in printed tokens, ties any future token to fees earned in SOL, and locks team allocations where anyone can check them.

## The protocol earns its revenue from swap and lock fees

All protocol revenue is paid in SOL or in the quote token of a pool, never in a Ripsi token. The table lists the fees set on devnet by `scripts/init-configs.mts`. Mainnet values are not yet set.

| Source | Protocol share | Paid to |
|---|---|---|
| Swaps in `juice_amm` | 0.05% of the SOL side of each trade | `protocol_fee_recipient` |
| Locks in `juice_lock` | 0.01 SOL for each lock or extension, 0.02 SOL for a Forever lock | `treasury` |

Swap fees will be most of the revenue, because every Band move and DCA fill is also a swap and pays the 0.05% protocol share. The Band and DCA configs also store a `protocol_fee_bps` of 0.05%, but the current programs never charge it. Charging it would need a program upgrade. The AMM fee split can never change after initialization, so the mainnet values must be chosen before the mainnet configs are created.

## The protocol breaks even at about $300,000 of monthly volume

Running costs are estimated at $50 to $150 a month. The estimate covers a paid Solana RPC plan, hosting for the API and keeper, and keeper transaction fees. It does not include salaries, audits or marketing.

| Monthly swap volume | Protocol swap revenue per month |
|---|---|
| $300,000 | $150 |
| $1,000,000 | $500 |
| $10,000,000 | $5,000 |
| $100,000,000 | $50,000 |

At the 0.05% protocol share, $300,000 of monthly volume covers the upper cost estimate. Revenue grows with volume, while running costs grow far more slowly. Getting volume is therefore the main task. A token cannot replace it.

## Revenue is spent in a fixed order

The treasury spends protocol revenue in this order:

1. Running costs for the RPC, hosting and keeper gas.
2. An insurance fund, until it holds 10% of the total value locked in Ripsi. The fund repays users after a bug or exploit. It partly makes up for the missing audit.
3. A bug bounty, paid from the insurance fund, with a published reward schedule.
4. An external audit, when the reserve can pay for one.
5. Growth spending, such as integrations and creator support.

The treasury and the insurance fund are held by the Squads multisig, not by a personal wallet. Their balances are published every month.

## Phase 1 launches Ripsi on mainnet with no token

Phase 1 runs from the mainnet launch until the Phase 2 milestones are met. During Phase 1:

* Ripsi charges fees in SOL only.
* No points program, airdrop promise or token is announced.
* Ripsi publishes its volume, fees earned, active pools, repeat users and treasury balance every month.
* Band and DCA caps stay low, and the upgrade authority sits in a multisig with a delay on upgrades.

Growth in Phase 1 comes from the features that competitors do not combine:

* Creators earn 0.05% of every trade in their pool.
* Every lock is public and verifiable.
* Band and DCA are built in.
* Ripsi pools are reachable through Jupiter. This integration matters most, because it brings outside trades and arbitrage into Ripsi pools.

## Phase 2 starts only after six months of steady fee income

The team considers a token only when all of these milestones hold for six months in a row:

1. Protocol revenue covers running costs every month.
2. Monthly swap volume stays above $1,000,000.
3. At least 50 pools have trades every week.
4. The insurance fund has reached its target.
5. No unresolved security incident is open.

Meeting the milestones does not require a token. If the protocol is healthy without one, it can stay without one.

## A Ripsi token must follow eight rules

If the team decides to launch a token, the design must follow all of these rules:

1. Token holders receive a share of real protocol fees, paid in SOL or through buybacks funded by fees. No yield comes from newly minted tokens.
2. The supply is fixed at launch. Any later emission needs a public vote and a waiting period.
3. Team allocations vest over four years with a one-year cliff. They are held in Ripsi locks so that anyone can check them on the Locks page.
4. No single wallet holds more than 5% of the supply at launch, apart from vesting locks and the treasury.
5. At least 80% of the protocol-owned RIPSI/SOL liquidity sits in a Forever lock.
6. Marketing states fees earned, not projected APRs.
7. The fee share starts at 50% of protocol revenue. The rest stays with the treasury for costs and the insurance fund.
8. Governance controls only parameters within the limits compiled into the programs. It cannot move user funds.

## A token that pays holders from fees may be a security

A token whose holders receive a share of protocol revenue can be treated as a security in the United States and as a regulated crypto-asset in the European Union. Before Phase 2, the team must get a written legal opinion on the token design and the issuing entity. The [legal checklist](LEGAL_COMPLIANCE_CHECKLIST.md) lists the questions for counsel. If the opinion rules out a fee-sharing token, the protocol continues in Phase 1 form.

## Competition decides whether Ripsi gets volume

Raydium, Meteora and pump.fun already serve the same users with far more volume. Ripsi will not win general trading against them. It can win token creators who want public locks and fee income from their pool. Ripsi should win this group first and measure its success by repeat creators and their pools' volume.

## Decisions still open

These decisions must be made before mainnet:

1. The mainnet AMM fee split. It cannot change after the config is created.
2. The mainnet lock fee.
3. The multisig members and the upgrade delay.
4. The insurance fund target. This plan proposes 10% of total value locked.
5. The legal entity that operates the web app and holds the treasury.
