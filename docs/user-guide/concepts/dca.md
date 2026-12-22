# DCA splits one trade into many smaller trades

**DCA**, short for dollar-cost averaging, is a way to buy or sell over time instead of all at once. You put the full amount into a plan, and the keeper trades one equal part at each interval. Your average price is then the average over the period, and one bad moment has less effect.

## A plan can wait for a price

A plan can have a limit price. A buy plan then trades only when the price is at or below the limit. A sell plan trades only when the price is at or above the limit. A limit order in Ripsi is a plan of this kind that waits for one target price.

## Tokens stay in a vault you control

Your tokens wait in a vault that belongs to your plan. Each traded part goes straight to your wallet. You can cancel the plan at any time, even if DCA is paused. Ripsi then returns everything left in the vault and the unused keeper fees.

## A plan expires if it cannot finish

If a plan cannot finish, for example because the price never reaches the limit, it expires. A plan expires after twice its planned duration. After it expires, the plan stops trading. Cancel it to get your tokens back.
