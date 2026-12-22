# Ripsi has risks you should know before you use it

Ripsi is new software, and you should use it only with amounts you can afford to lose. The risks below apply after launch on mainnet. During the devnet beta, test tokens have no value, so no real money is at risk.

## The code has not had an external audit

The Ripsi programs pass the team's own tests, including tests that try known attacks. No outside security firm has reviewed them. A bug in the code could cause a loss of funds.

## The code can still be changed

The programs can be upgraded. The key that allows upgrades is held by the Ripsi team. The team plans to move this key to a multisig, a wallet that needs several people to approve each change. See the [developer security page](../../developers/security.md) for the current status.

## Prices can move fast

Token prices, especially for new tokens, can fall to almost zero. Liquidity providers can lose value through impermanent loss. Band reduces this loss but does not remove it.

## Anyone can create a pool or a staking pool

Ripsi does not check tokens. A pool can hold a token that copies the name of a real project. Check the token's mint address before you trade.

## Automation depends on the keeper

Band and DCA act only while the keeper runs. If it stops, positions stay where they are until you act.
