# A lock keeps LP tokens out of reach until a set time

A **lock** holds LP tokens in a vault that nobody can open before a set time. This includes the owner and the Ripsi team. While the LP tokens are locked, the liquidity behind them cannot leave the pool.

## Locks show traders that liquidity stays

A common scam on new tokens is the rug pull. The creator adds liquidity, waits for people to buy, then removes the liquidity so that buyers cannot sell. A public lock shows that the creator cannot do this until the lock ends. Ripsi shows every lock on the pool page and on the Locks page, with its amount and end time.

## Ripsi has six lock durations

| Option | Duration after launch | Duration in the devnet beta |
|---|---|---|
| 0 | 7 days | 7 minutes |
| 1 | 30 days | 30 minutes |
| 2 | 90 days | 90 minutes |
| 3 | 180 days | 3 hours |
| 4 | 365 days | about 6 hours |
| 5 | Forever | Forever |

The beta uses short durations so that testers can lock and unlock in one session.

## A lock can get longer but never shorter

You can move a lock to a longer duration. The new duration counts from the moment you change it. Ripsi refuses any change that would end the lock earlier.

## A Forever lock never ends

A **Forever lock** keeps LP tokens locked permanently. Nobody can unlock it, and nobody can change it. It costs twice the normal lock fee. Ripsi asks you to confirm before it creates one.
