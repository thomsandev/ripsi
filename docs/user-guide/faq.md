# FAQ

## Is this real money?

No. The beta runs on Solana devnet, and devnet tokens have no value.

## Why is the pool list empty, or slow to load?

The data server sleeps when nobody uses it. The first visit wakes it, which takes about one minute. Refresh the page after one minute.

## Why does a token show an address instead of a name?

The test tokens have no name stored on the blockchain. The app shows a short form of the token's address instead.

## Why is my DCA plan or Band position not doing anything?

The keeper is probably offline. Your funds are safe. You can cancel the plan or withdraw from the position at any time. See [The keeper runs Band and DCA for you](concepts/keeper.md).

## Can I unlock a Forever lock?

No. Nobody can unlock a Forever lock, ever.

## Can the Ripsi team change the trading fee?

No. The trading fee split is set once and the programs have no way to change it. Band and DCA fees can change only when no positions or plans are open.

## Can the Ripsi team take my funds?

No program instruction lets the team move your funds. The team does hold the key that can upgrade the programs. See [Ripsi has risks you should know before you use it](concepts/risks.md).

## What does Squeeze mean in the pool list?

Squeeze is the pool's fees over the last 24 hours, divided by its liquidity and multiplied by 365. It is a rough yearly fee rate for liquidity providers, not a promise of returns.

## What do CAN and VER mean in the pool list?

They are labels for canonical and verified pools. In the beta, every pool shows both labels, so they do not yet tell you anything about a pool.
