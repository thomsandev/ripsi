# Set up a Band position

This guide shows you how to create a Band position and manage it. To learn what Band does, read [Band keeps your liquidity near the price you entered at](../concepts/band.md).

## Before you start

You need between 0.1 and 100 SOL in the beta. Band only works while the [keeper](../concepts/keeper.md) is running.

## Create a position

1. Open the pool page and open the Band tab.
2. Enter the amount of SOL.
3. Set Lower band and Upper band. Each is how far the price can move down or up before your liquidity leaves the pool. Each can be from 5% to 50%.
4. Set Hysteresis buffer. This is a small extra distance past the band edge, from 1% to 10%. It stops small price movements from moving your liquidity in and out.
5. Choose Out-of-range mode. Keep both tokens keeps the two tokens you got back. Hold out-of-range swaps everything into one token.
6. Set Withdraw %. This is how much of your liquidity leaves the pool when the price leaves the band, from 50% to 100%.
7. Turn on Trailing centre if you want the band to move to the current price each time your liquidity goes back in.
8. Set Min gap, Max reentries per day, Max cost and Lifetime. The panel shows the limits for each value.
9. Check Prepaid keeper budget, then click the create button and approve the transaction.

## Close a position

Your open positions are listed under the Band tab. To end a position, click Withdraw & Close and approve the transaction. Ripsi takes your liquidity out of the pool and returns all your tokens and the unused keeper budget to your wallet. This button works even when Band is paused.

The app does not yet let you add to the keeper budget or extend a position's lifetime. To change those, close the position and create a new one.

Active positions in all pools appear on the Boosts page.
