# Every trade pays 0.30% in fees

Each swap pays a fee of 0.30% of the SOL side of the trade. The fee is split three ways:

| Share | Receiver | What it is for |
|---|---|---|
| 0.20% | Liquidity providers | It stays in the pool and raises the value of LP tokens. |
| 0.05% | Ripsi | It pays for running the protocol. |
| 0.05% | Pool creator | It rewards the person who started the pool. |

When you buy, the fee is added to the SOL you pay. When you sell, the fee is taken from the SOL you receive.

## Other fees

Some features charge a flat fee in SOL. The fees on the devnet beta are:

| Action | Fee |
|---|---|
| Lock or extend a lock | 0.01 SOL |
| Forever lock | 0.02 SOL |
| Each Band entry or exit | 0.001 SOL |
| Each DCA part | 0.0005 SOL |

The Band and DCA fees pay the keeper. You pay them in advance when you create the position or plan. Ripsi returns the part you do not use.

Every Solana transaction also pays a small network fee. That fee goes to the Solana network, not to Ripsi.

## Limits on fees

The Ripsi programs set the highest fees allowed. The total trading fee cannot go above 10%. No flat fee can go above 0.05 SOL. The trading fee split cannot be changed after it is set. Band and DCA fees can be changed only when no positions or plans are open.
