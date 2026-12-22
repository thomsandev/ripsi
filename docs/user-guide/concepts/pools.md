# A pool sets its price from the two amounts it holds

A **pool** is a shared store of two tokens that anyone can trade against. In Ripsi, one token is the one being traded and the other is SOL. The pool sets the price from the two amounts it holds. If a pool holds 1,000,000 tokens and 10 SOL, the price is 10 ÷ 1,000,000, which is 0.00001 SOL for each token.

## A trade moves the price

When you buy tokens, you add SOL to the pool and take tokens out. The pool then holds more SOL and fewer tokens, so the price of the token goes up. When you sell, the opposite happens. A large trade in a small pool moves the price a lot. The app shows this movement as price impact before you trade.

The pool keeps one rule. The two amounts multiplied together must not go down after a trade. Because of this rule, a pool can never run out of either token.

## Liquidity providers own the pool

The tokens in a pool come from **liquidity providers**, people who deposit both tokens. In return they get LP tokens, which record their share of the pool. When they return the LP tokens, they get their share of both tokens back.

Liquidity providers earn part of every trading fee. The fee stays in the pool, so each LP token is worth a little more after each trade.

## A price change changes what you get back

When the price moves, the pool holds more of the token that fell in price and less of the token that rose. A liquidity provider's share follows the pool. After a large price move, a liquidity provider can have less value than a person who held the same tokens in a wallet. This difference is called **impermanent loss**. Trading fees make up for part of it. [Band](band.md) is designed to reduce it.
