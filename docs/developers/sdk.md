# TypeScript SDK

`@ripsi/sdk` is the shared library that the web app, API and keeper use. It is a workspace package in `packages/sdk` and is not published to npm. It is built with `pnpm --filter @ripsi/sdk build` and depends on `@solana/web3.js` 1.x and `@coral-xyz/anchor` 0.30.

## Modules

| Module | Contents |
|---|---|
| `constants` | `PROGRAM_IDS`, `IDLS`, `BPS_DENOMINATOR`, `MINIMUM_LIQUIDITY`, `STAKING_PRECISION`, `LOCK_TIERS`, `DEVNET_LOCK_DURATIONS`, `MAINNET_LOCK_DURATIONS`, `FOREVER_TIMESTAMP`, `MAX_FEE_LAMPORTS`, `NATIVE_MINT` |
| `pda` | One `derive*Pda` function for every program account, for example `derivePoolPda`, `deriveLockRecordPda`, `deriveBandPositionPda`, `deriveDcaPlanPda` |
| `math` | Quotes that match the on-chain arithmetic exactly: `quoteBuy`, `quoteSell`, `quoteBuyExactQuoteIn`, `quoteDeposit`, `quoteDepositFromSide`, `quoteWithdraw`, `quoteZapSingleSide`, `computePendingStakingRewards`, `computeBandFeeBudget`, `computeDcaSliceAmount`, `validateBandDraft`, `validateDcaDraft`, `normalizeLimitFraction`, `buildLadderPreset` |
| `tx` | For each instruction, a `build*Ix` function that returns one instruction and a `build*Tx` function that returns a transaction with the token account setup it needs. Also `INSTRUCTION_CODERS`, `ACCOUNT_CODERS` and `EVENT_CODERS`. |
| `types` | Shared DTO types for the API |

## Buy example

`buildBuyTx` creates any missing token accounts, wraps SOL when the quote mint is `NATIVE_MINT`, and adds the `buy` instruction.

```ts
import { Connection, PublicKey } from '@solana/web3.js';
import { quoteBuy, buildBuyTx, NATIVE_MINT } from '@ripsi/sdk';

const quote = quoteBuy(
  { baseReserve, quoteReserve },
  { lpFeeBps: 20, protocolFeeBps: 5, creatorFeeBps: 5 },
  1_000_000n, // base units out
  100,        // slippage in bps
);

const tx = buildBuyTx({
  user: wallet.publicKey,
  pool,
  baseMint,
  quoteMint: NATIVE_MINT,
  poolCreator,
  protocolFeeRecipient,
  baseAmountOut: quote.baseAmountOut,
  maxQuoteIn: quote.maxQuoteIn,
});
```

Read `baseReserve`, `quoteReserve` and `poolCreator` from the pool account, or from `/v1/pools/:id`. Read `protocolFeeRecipient` and the fee rates from the AMM `global_config`.

## Rules for integrators

Every amount is a `bigint` in the token's smallest unit. Every builder takes an optional `programId`, which defaults to `PROGRAM_IDS`. Use the `math` quote functions to set slippage bounds, because they round the same way the programs do.
