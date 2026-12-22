# Band keeps your liquidity near the price you entered at

A **Band position** is liquidity that Ripsi moves into and out of a pool for you. You deposit SOL and choose a price range around the current price. That range is the band. While the price stays inside the band, your liquidity is in the pool and earns fees. When the price leaves the band, the keeper takes your liquidity out.

## Band limits losses from large price moves

Plain liquidity loses value against holding when the price moves far in one direction. Band takes the liquidity out before the move goes further. If the price comes back into the band, the keeper puts the liquidity back in.

## Your settings decide when liquidity moves

Each setting changes one part of the behaviour:

* The lower and upper band set how far the price can move down and up.
* The hysteresis buffer adds a small extra distance, so that small price movements near the edge do not cause repeated exits.
* Withdraw % sets how much liquidity leaves the pool on an exit.
* Out-of-range mode decides what you hold while you are out. You can keep both tokens, or hold only the one token on the side the price moved to.
* Trailing centre moves the band to the current price each time the liquidity goes back in.
* Min gap and max re-entries per day limit how often the keeper acts.
* Max cost sets the most you accept to pay in fees and price impact for each move.

## The keeper also exits for safety

The keeper takes your liquidity out in two more cases. It exits when the pool has less than 1 SOL of liquidity, and it exits when your position reaches the end of its lifetime.

## You always keep control

You can withdraw and close your position at any time, even if Band is paused. The keeper can act only within the limits you set, and it can only send tokens back to your position or to you. Use the [simulator](../how-to/simulator.md) to compare settings on past prices.
