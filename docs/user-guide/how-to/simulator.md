# Test Band settings in the simulator

This guide shows you how to try Band settings on past prices before you use real funds.

## Run a simulation

1. Click Simulator in the header.
2. Choose a pool and a Lookback Window. The lookback window is the period of past prices to replay.
3. Enter the deposit in SOL.
4. Set Lower Bound, Upper Bound and Hysteresis Buffer.
5. Choose a Strategy Mode. Keep both or Hold out-of-range, and Exit 50%, 75% or 100%.

## Read the result

The simulator shows four results:

* Ending Value is what the deposit would be worth at the end.
* vs 50/50 HODL compares Band with holding half SOL and half token.
* vs Plain LP compares Band with leaving the liquidity in the pool all the time.
* Exits / Re-entries counts how often the liquidity would have moved.

If a pool has no price history, the simulator uses a made-up SOL pair. It labels this as Synthetic SOL Pair.

Past prices do not predict future prices. Use the simulator to compare settings, not to forecast returns.
