# Set up a DCA plan

This guide shows you how to buy or sell a token in equal parts over time. To learn what DCA does, read [DCA splits one trade into many smaller trades](../concepts/dca.md).

## Before you start

DCA only works while the [keeper](../concepts/keeper.md) is running.

## Create a plan

1. Open the pool page and open the DCA tab.
2. Choose Buy or Sell.
3. Enter the total amount.
4. Set Fills count. This is the number of parts, and it must be 2 or more.
5. Set Interval. This is the time between parts, in seconds.
6. Optionally set a Limit price. If you buy, a part runs only when the price is at or below the limit. If you sell, a part runs only when the price is at or above the limit.
7. Set Max slippage, from 0.5% to 5%.
8. Check Per slice, Total duration and Keeper fee budget.
9. Click the create button and approve the transaction.

For example, a plan to buy with 10 SOL in 10 fills every hour buys with about 1 SOL each hour.

## Cancel a plan

Your open plans are listed under the DCA tab. Click Cancel on the plan and approve the transaction. You get back the tokens that were not yet swapped, the tokens that were bought, and the unused keeper budget. You can cancel at any time.

## Beta limits

The beta has these limits:

* The interval must be at least 2 seconds.
* The whole plan must finish within 1 hour.
* Each part must be between 0.01 and 50 SOL.
* One plan can hold up to 100 SOL, and one wallet up to 200 SOL.
