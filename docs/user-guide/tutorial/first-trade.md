# Make your first trade on devnet

In this tutorial you buy a test token, add it to a pool, and lock the pool tokens you get back. At the end you will have used the three main parts of Ripsi. You need a computer with the Chrome, Brave or Firefox browser. Everything in this tutorial uses free test tokens.

## Step 1: Get a wallet with test SOL

1. Follow [Set up a devnet wallet](../how-to/set-up-a-wallet.md).
2. Check that your wallet shows at least 1 SOL on devnet.

## Step 2: Connect to Ripsi

1. Open [ripsi.vercel.app](https://ripsi.vercel.app).
2. Click Connect Wallet in the top right corner.
3. Choose your wallet and approve the connection.

The Pools page shows a list of pools. If the list is empty, wait one minute and refresh the page. The data server sleeps when nobody uses it and needs about one minute to start.

## Step 3: Buy a test token

1. Click the RIPSI/SOL pool.
2. In the panel on the right, open the Swap tab.
3. Choose Buy.
4. Enter 0.05 SOL.
5. Read the estimated amount you will receive.
6. Click the buy button and approve the transaction in your wallet.

When the transaction is confirmed, your wallet shows a new token balance.

## Step 4: Add liquidity

1. Open the LP tab in the same panel.
2. Choose Deposit.
3. Turn on Auto-swap half.
4. Enter 0.05 SOL.
5. Click the deposit button and approve the transaction.

Ripsi swaps half of the SOL for the token and adds both to the pool. You receive LP tokens. An **LP token** is a token that records your share of a pool.

## Step 5: Lock your LP tokens

1. Open the Lock tab.
2. Enter half of your LP tokens.
3. Choose the 7 minute duration.
4. Click the lock button and approve the transaction. The lock fee is 0.01 SOL.

Your lock now appears at the bottom of the pool page and on the Locks page.

## Step 6: Unlock after 7 minutes

1. Wait until the countdown on your lock reaches zero.
2. Click Unlock and approve the transaction.

The LP tokens return to your wallet.

## Exercise

Do this exercise to check what you learned. Open History in the header and find the four actions you took. For each action, say which tab you used and whether you paid a fee. The answers are on the [fees page](../concepts/fees.md) and the [locks page](../concepts/locks.md).

## Next steps

* Read [A pool sets its price from the two amounts it holds](../concepts/pools.md) to understand why the price moved when you bought.
* Try [Set up a DCA plan](../how-to/dca.md) to buy in small steps.
