import * as anchor from "@coral-xyz/anchor";
import { BN, BorshAccountsCoder, BorshInstructionCoder } from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  ACCOUNT_SIZE,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMintInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  unpackAccount,
} from "@solana/spl-token";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { expect } from "chai";
import fs from "fs";
import path from "path";
import { Clock, FailedTransactionMetadata, LiteSVM } from "./litesvm-compat";

const AMM_PROGRAM_ID = new PublicKey("Ckh8C5uJmWSKBBVz2Udpku2g1zfwzV9BFen9brEKuxTP");
const LOCK_PROGRAM_ID = new PublicKey("EZusC8hSyH6Hvf7jaLVpHsN6hnwHm4xpZzDuCds7ZrXt");
const STAKING_PROGRAM_ID = new PublicKey("JD1o1bMo1LqzRoLXiu4V6qkvFBZA3RiRadCXs81SkVvp");
const BAND_PROGRAM_ID = new PublicKey("sxkZZiVbkvX92BeANWR1Awng3WQG1wbSuJtgiVS4Zhb");
const DCA_PROGRAM_ID = new PublicKey("8P3uvBSZssRzUzwpZzKiPkSgVT5iZRaFZeb1mHhQmm3c");

function loadIdl(name: string): anchor.Idl {
  const idlPath = path.resolve(__dirname, `../target/idl/${name}.json`);
  return JSON.parse(fs.readFileSync(idlPath, "utf8")) as anchor.Idl;
}

const ammIdl = loadIdl("juice_amm");
const lockIdl = loadIdl("juice_lock");
const stakingIdl = loadIdl("juice_staking");
const bandIdl = loadIdl("juice_band");
const dcaIdl = loadIdl("juice_dca");

const ammIxCoder = new BorshInstructionCoder(ammIdl);
const ammAccCoder = new BorshAccountsCoder(ammIdl);
const lockIxCoder = new BorshInstructionCoder(lockIdl);
const lockAccCoder = new BorshAccountsCoder(lockIdl);
const stakingIxCoder = new BorshInstructionCoder(stakingIdl);
const stakingAccCoder = new BorshAccountsCoder(stakingIdl);
const bandIxCoder = new BorshInstructionCoder(bandIdl);
const bandAccCoder = new BorshAccountsCoder(bandIdl);
const dcaIxCoder = new BorshInstructionCoder(dcaIdl);
const dcaAccCoder = new BorshAccountsCoder(dcaIdl);

function u16Le(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n, 0);
  return b;
}

function u64Le(n: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n, 0);
  return b;
}

function pda(seeds: (Buffer | Uint8Array)[], programId: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(seeds, programId)[0];
}

function ceilDiv(num: bigint, den: bigint): bigint {
  if (num === 0n) return 0n;
  return (num + den - 1n) / den;
}

function setupSvm(programs: Array<[PublicKey, string]>, unixTs = 1_750_000_000n): LiteSVM {
  const svm = new LiteSVM();
  for (const [id, soName] of programs) {
    svm.addProgramFromFile(id, path.resolve(__dirname, `../target/deploy/${soName}.so`));
  }
  const c = svm.getClock();
  svm.setClock(new Clock(c.slot + 10n, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, unixTs));
  return svm;
}

function warpClock(svm: LiteSVM, newUnixTs: bigint, slotDelta = 100n): void {
  svm.expireBlockhash();
  const c = svm.getClock();
  svm.setClock(
    new Clock(c.slot + slotDelta, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, newUnixTs)
  );
}

function sendTx(svm: LiteSVM, ixs: TransactionInstruction[], signers: Keypair[]) {
  svm.expireBlockhash();
  const tx = new Transaction();
  tx.recentBlockhash = svm.latestBlockhash();
  tx.feePayer = signers[0].publicKey;
  tx.add(...ixs);
  tx.sign(...signers);
  return svm.sendTransaction(tx);
}

function assertTxOk(res: ReturnType<LiteSVM["sendTransaction"]>, label: string): void {
  if (res instanceof FailedTransactionMetadata) {
    throw new Error(`${label} failed unexpectedly: ${res.toString()}`);
  }
}

function assertTxFail(
  res: ReturnType<LiteSVM["sendTransaction"]>,
  label: string,
  pattern?: RegExp
): void {
  expect(res instanceof FailedTransactionMetadata, `${label} should have failed`).to.be.true;
  if (pattern && res instanceof FailedTransactionMetadata) {
    expect(res.toString()).to.match(pattern);
  }
}

function tokenBalance(svm: LiteSVM, account: PublicKey): bigint {
  const info = svm.getAccount(account);
  if (!info) throw new Error(`Missing token account ${account.toBase58()}`);
  return unpackAccount(account, { ...info, data: Buffer.from(info.data) }).amount;
}

function createMintInSvm(svm: LiteSVM, payer: Keypair, authority: PublicKey, decimals: number): PublicKey {
  const mint = Keypair.generate();
  const rent = svm.minimumBalanceForRentExemption(BigInt(MINT_SIZE));
  const res = sendTx(
    svm,
    [
      SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: mint.publicKey,
        lamports: Number(rent),
        space: MINT_SIZE,
        programId: TOKEN_PROGRAM_ID,
      }),
      createInitializeMintInstruction(mint.publicKey, decimals, authority, null),
    ],
    [payer, mint]
  );
  assertTxOk(res, "createMint");
  return mint.publicKey;
}

function createAtaAndMint(
  svm: LiteSVM,
  payer: Keypair,
  mint: PublicKey,
  owner: PublicKey,
  mintAuthority: Keypair,
  amount: bigint
): PublicKey {
  const ata = getAssociatedTokenAddressSync(mint, owner, true);
  const ixs: TransactionInstruction[] = [
    createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, ata, owner, mint),
  ];
  if (amount > 0n) {
    ixs.push(createMintToInstruction(mint, ata, mintAuthority.publicKey, amount));
  }
  const signers = amount > 0n && !mintAuthority.publicKey.equals(payer.publicKey)
    ? [payer, mintAuthority]
    : [payer];
  assertTxOk(sendTx(svm, ixs, signers), "createAtaAndMint");
  return ata;
}

function decodeAcc<T = any>(coder: BorshAccountsCoder, name: string, svm: LiteSVM, pubkey: PublicKey): T {
  const info = svm.getAccount(pubkey);
  if (!info) throw new Error(`Account ${pubkey.toBase58()} not found`);
  return coder.decode<T>(name, Buffer.from(info.data));
}

describe("Adversarial & Cryptoeconomic LiteSVM Suite (All 5 Programs)", () => {
  // =========================================================================
  // 1. juice_amm
  // =========================================================================
  describe("juice_amm adversarial boundaries", () => {
    it("enforces MINIMUM_LIQUIDITY, dust swap bounds, slippage/fee-recipient guards, zero-withdraw guard, and k invariant", () => {
      const svm = setupSvm([[AMM_PROGRAM_ID, "juice_amm"]]);
      const admin = Keypair.generate();
      const creator = Keypair.generate();
      const trader = Keypair.generate();
      const protocolRecipient = Keypair.generate();
      const attacker = Keypair.generate();

      for (const kp of [admin, creator, trader, attacker]) {
        svm.airdrop(kp.publicKey, 50_000_000_000n);
      }

      const ammCfg = pda([Buffer.from("global_config")], AMM_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: protocolRecipient.publicKey, isSigner: false, isWritable: false },
                { pubkey: ammCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("initialize_config", {
                lp_fee_bps: 20,
                protocol_fee_bps: 5,
                creator_fee_bps: 5,
              }),
            }),
          ],
          [admin]
        ),
        "init_amm_config"
      );

      const baseMint = createMintInSvm(svm, creator, creator.publicKey, 6);
      const quoteMint = createMintInSvm(svm, creator, creator.publicKey, 9);

      const creatorBase = createAtaAndMint(svm, creator, baseMint, creator.publicKey, creator, 100_000_000_000n);
      const creatorQuote = createAtaAndMint(svm, creator, quoteMint, creator.publicKey, creator, 100_000_000_000n);
      const traderBase = createAtaAndMint(svm, creator, baseMint, trader.publicKey, creator, 50_000_000_000n);
      const traderQuote = createAtaAndMint(svm, creator, quoteMint, trader.publicKey, creator, 50_000_000_000n);
      const protocolFeeAta = createAtaAndMint(svm, creator, quoteMint, protocolRecipient.publicKey, creator, 0n);
      const attackerFeeAta = createAtaAndMint(svm, attacker, quoteMint, attacker.publicKey, creator, 0n);

      const createPoolKeys = (index: number) => {
        const pool = pda(
          [Buffer.from("pool"), u16Le(index), creator.publicKey.toBuffer(), baseMint.toBuffer(), quoteMint.toBuffer()],
          AMM_PROGRAM_ID
        );
        const lpMint = pda([Buffer.from("pool_lp_mint"), pool.toBuffer()], AMM_PROGRAM_ID);
        return {
          pool,
          lpMint,
          poolBase: getAssociatedTokenAddressSync(baseMint, pool, true),
          poolQuote: getAssociatedTokenAddressSync(quoteMint, pool, true),
          poolLp: getAssociatedTokenAddressSync(lpMint, pool, true),
          creatorLp: getAssociatedTokenAddressSync(lpMint, creator.publicKey, false),
        };
      };

      // Reject create_pool when sqrt(100 * 100) == MINIMUM_LIQUIDITY (100)
      const p0 = createPoolKeys(0);
      assertTxFail(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: creator.publicKey, isSigner: true, isWritable: true },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: p0.pool, isSigner: false, isWritable: true },
                { pubkey: p0.lpMint, isSigner: false, isWritable: true },
                { pubkey: p0.poolBase, isSigner: false, isWritable: true },
                { pubkey: p0.poolQuote, isSigner: false, isWritable: true },
                { pubkey: p0.poolLp, isSigner: false, isWritable: true },
                { pubkey: creatorBase, isSigner: false, isWritable: true },
                { pubkey: creatorQuote, isSigner: false, isWritable: true },
                { pubkey: p0.creatorLp, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("create_pool", {
                index: 0,
                base_amount_in: new BN(100),
                quote_amount_in: new BN(100),
              }),
            }),
          ],
          [creator]
        ),
        "create_pool_min_liq_100"
      );

      // Valid pool (1_000_000_000 : 1_000_000_000)
      const p1 = createPoolKeys(1);
      const INIT_B = 1_000_000_000n;
      const INIT_Q = 1_000_000_000n;
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: creator.publicKey, isSigner: true, isWritable: true },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: p1.pool, isSigner: false, isWritable: true },
                { pubkey: p1.lpMint, isSigner: false, isWritable: true },
                { pubkey: p1.poolBase, isSigner: false, isWritable: true },
                { pubkey: p1.poolQuote, isSigner: false, isWritable: true },
                { pubkey: p1.poolLp, isSigner: false, isWritable: true },
                { pubkey: creatorBase, isSigner: false, isWritable: true },
                { pubkey: creatorQuote, isSigner: false, isWritable: true },
                { pubkey: p1.creatorLp, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("create_pool", {
                index: 1,
                base_amount_in: new BN(INIT_B.toString()),
                quote_amount_in: new BN(INIT_Q.toString()),
              }),
            }),
          ],
          [creator]
        ),
        "create_pool_valid"
      );

      const buyIx = (baseOut: bigint, maxQuoteIn: bigint, protoAta = protocolFeeAta, creAta = creatorQuote) =>
        new TransactionInstruction({
          programId: AMM_PROGRAM_ID,
          keys: [
            { pubkey: trader.publicKey, isSigner: true, isWritable: true },
            { pubkey: ammCfg, isSigner: false, isWritable: false },
            { pubkey: p1.pool, isSigner: false, isWritable: true },
            { pubkey: p1.poolBase, isSigner: false, isWritable: true },
            { pubkey: p1.poolQuote, isSigner: false, isWritable: true },
            { pubkey: traderBase, isSigner: false, isWritable: true },
            { pubkey: traderQuote, isSigner: false, isWritable: true },
            { pubkey: protoAta, isSigner: false, isWritable: true },
            { pubkey: creAta, isSigner: false, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          ],
          data: ammIxCoder.encode("buy", {
            base_amount_out: new BN(baseOut.toString()),
            max_quote_in: new BN(maxQuoteIn.toString()),
          }),
        });

      const sellIx = (baseIn: bigint, minQuoteOut: bigint, protoAta = protocolFeeAta, creAta = creatorQuote) =>
        new TransactionInstruction({
          programId: AMM_PROGRAM_ID,
          keys: [
            { pubkey: trader.publicKey, isSigner: true, isWritable: true },
            { pubkey: ammCfg, isSigner: false, isWritable: false },
            { pubkey: p1.pool, isSigner: false, isWritable: true },
            { pubkey: p1.poolBase, isSigner: false, isWritable: true },
            { pubkey: p1.poolQuote, isSigner: false, isWritable: true },
            { pubkey: traderBase, isSigner: false, isWritable: true },
            { pubkey: traderQuote, isSigner: false, isWritable: true },
            { pubkey: protoAta, isSigner: false, isWritable: true },
            { pubkey: creAta, isSigner: false, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          ],
          data: ammIxCoder.encode("sell", {
            base_amount_in: new BN(baseIn.toString()),
            min_quote_out: new BN(minQuoteOut.toString()),
          }),
        });

      // Dust buy: 1 base unit -> quoteInNet = 2, fees = 1+1+1 => total = 5.
      // Slippage guard: maxQuoteIn = 4 must fail!
      assertTxFail(sendTx(svm, [buyIx(1n, 4n)], [trader]), "dust_buy_slippage_fail");

      // Wrong protocol fee recipient ATA must fail!
      assertTxFail(
        sendTx(svm, [buyIx(1n, 10n, attackerFeeAta, creatorQuote)], [trader]),
        "wrong_protocol_fee_recipient"
      );
      // Wrong creator fee recipient ATA must fail!
      assertTxFail(
        sendTx(svm, [buyIx(1n, 10n, protocolFeeAta, attackerFeeAta)], [trader]),
        "wrong_creator_fee_recipient"
      );

      // Dust buy exact maxQuoteIn = 5 succeeds
      assertTxOk(sendTx(svm, [buyIx(1n, 5n)], [trader]), "dust_buy_exact_succeeds");

      // Dust sell: 1 and 3 base units -> quoteOutGross <= totalFees (3) -> rejected; 4 base units -> userOut = 1 -> succeeds
      assertTxFail(sendTx(svm, [sellIx(1n, 0n)], [trader]), "dust_sell_1_fail");
      assertTxFail(sendTx(svm, [sellIx(3n, 0n)], [trader]), "dust_sell_3_fail");
      assertTxOk(sendTx(svm, [sellIx(4n, 1n)], [trader]), "dust_sell_4_ok");

      // Alternating buys and sells: verify k_after >= k_before and vault balances match pool reserves
      let poolState = decodeAcc(ammAccCoder, "Pool", svm, p1.pool);
      let prevK = BigInt(poolState.base_reserve.toString()) * BigInt(poolState.quote_reserve.toString());

      for (let i = 0; i < 20; i++) {
        svm.expireBlockhash();
        const bRes = BigInt(poolState.base_reserve.toString());
        const qRes = BigInt(poolState.quote_reserve.toString());
        if (i % 2 === 0) {
          const baseOut = BigInt((i + 1) * 500_000);
          const qNet = ceilDiv(qRes * baseOut, bRes - baseOut);
          const lpF = ceilDiv(qNet * 20n, 10_000n);
          const pF = ceilDiv(qNet * 5n, 10_000n);
          const cF = ceilDiv(qNet * 5n, 10_000n);
          const tot = qNet + lpF + pF + cF;
          assertTxOk(sendTx(svm, [buyIx(baseOut, tot)], [trader]), `alt_buy_${i}`);
        } else {
          const baseIn = BigInt((i + 1) * 450_000);
          const qGross = (qRes * baseIn) / (bRes + baseIn);
          const lpF = ceilDiv(qGross * 20n, 10_000n);
          const pF = ceilDiv(qGross * 5n, 10_000n);
          const cF = ceilDiv(qGross * 5n, 10_000n);
          const uOut = qGross - (lpF + pF + cF);
          // Reject 1 lamport over userOut
          if (i === 1) {
            assertTxFail(sendTx(svm, [sellIx(baseIn, uOut + 1n)], [trader]), "sell_slippage_fail");
          }
          assertTxOk(sendTx(svm, [sellIx(baseIn, uOut)], [trader]), `alt_sell_${i}`);
        }
        poolState = decodeAcc(ammAccCoder, "Pool", svm, p1.pool);
        const newB = BigInt(poolState.base_reserve.toString());
        const newQ = BigInt(poolState.quote_reserve.toString());
        const newK = newB * newQ;
        expect(newK >= prevK).to.be.true;
        expect(tokenBalance(svm, p1.poolBase)).to.equal(newB);
        expect(tokenBalance(svm, p1.poolQuote)).to.equal(newQ);
        prevK = newK;
      }

      // Zero-amount withdraw rejection: deposit enough LP or test tiny withdraw on pool
      // Here lpSupply ~ 1e9, reserves ~ 1e9 -> lpAmountIn = 1 gives >= 1 output.
      // Create a second pool with huge LP supply relative to reserves? No, LP = sqrt(B * Q), so to get
      // base_out = 0 && quote_out = 0 we need 1 * B < sqrt(B * Q) AND 1 * Q < sqrt(B * Q), impossible unless B != Q?
      // Wait: if B < sqrt(B*Q) and Q < sqrt(B*Q) => B*Q < B*Q (impossible)!
      // HOWEVER, if lpSupply was inflated or if we check lp_amount_in = 0, withdraw(0) fails with ZeroAmount.
      // And withdrawing >= lpSupply fails with InsufficientLiquidity!
      const lpSupplyNow = BigInt(poolState.lp_supply.toString());
      const wdIx = (lpIn: bigint) =>
        new TransactionInstruction({
          programId: AMM_PROGRAM_ID,
          keys: [
            { pubkey: creator.publicKey, isSigner: true, isWritable: true },
            { pubkey: p1.pool, isSigner: false, isWritable: true },
            { pubkey: p1.lpMint, isSigner: false, isWritable: true },
            { pubkey: p1.poolBase, isSigner: false, isWritable: true },
            { pubkey: p1.poolQuote, isSigner: false, isWritable: true },
            { pubkey: creatorBase, isSigner: false, isWritable: true },
            { pubkey: creatorQuote, isSigner: false, isWritable: true },
            { pubkey: p1.creatorLp, isSigner: false, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          ],
          data: ammIxCoder.encode("withdraw", {
            lp_amount_in: new BN(lpIn.toString()),
            min_base_out: new BN(0),
            min_quote_out: new BN(0),
          }),
        });
      assertTxFail(sendTx(svm, [wdIx(0n)], [creator]), "withdraw_zero");
      assertTxFail(sendTx(svm, [wdIx(lpSupplyNow)], [creator]), "withdraw_all_supply");
    });
  });

  // =========================================================================
  // 2. juice_lock
  // =========================================================================
  describe("juice_lock adversarial boundaries", () => {
    it("enforces exact 1s pre-expiry rejection, exact-timestamp unlock, tier 5 forever rejection, wrong owner/mint, and extend shortening", () => {
      const t0 = 1_750_000_000n;
      const svm = setupSvm(
        [
          [AMM_PROGRAM_ID, "juice_amm"],
          [LOCK_PROGRAM_ID, "juice_lock"],
        ],
        t0
      );
      const admin = Keypair.generate();
      const owner = Keypair.generate();
      const attacker = Keypair.generate();
      const treasury = Keypair.generate();
      for (const kp of [admin, owner, attacker]) svm.airdrop(kp.publicKey, 20_000_000_000n);

      const baseMint = createMintInSvm(svm, admin, admin.publicKey, 6);
      const quoteMint = createMintInSvm(svm, admin, admin.publicKey, 9);
      const ownerBase = createAtaAndMint(svm, owner, baseMint, owner.publicKey, admin, 10_000_000_000n);
      const ownerQuote = createAtaAndMint(svm, owner, quoteMint, owner.publicKey, admin, 10_000_000_000n);
      const pool = pda(
        [Buffer.from("pool"), u16Le(0), owner.publicKey.toBuffer(), baseMint.toBuffer(), quoteMint.toBuffer()],
        AMM_PROGRAM_ID
      );
      const lpMint = pda([Buffer.from("pool_lp_mint"), pool.toBuffer()], AMM_PROGRAM_ID);
      const poolBase = getAssociatedTokenAddressSync(baseMint, pool, true);
      const poolQuote = getAssociatedTokenAddressSync(quoteMint, pool, true);
      const poolLp = getAssociatedTokenAddressSync(lpMint, pool, true);
      const ownerLp = getAssociatedTokenAddressSync(lpMint, owner.publicKey, false);

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: true },
                { pubkey: lpMint, isSigner: false, isWritable: true },
                { pubkey: poolBase, isSigner: false, isWritable: true },
                { pubkey: poolQuote, isSigner: false, isWritable: true },
                { pubkey: poolLp, isSigner: false, isWritable: true },
                { pubkey: ownerBase, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerLp, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("create_pool", {
                index: 0,
                base_amount_in: new BN("1000000000"),
                quote_amount_in: new BN("1000000000"),
              }),
            }),
          ],
          [owner]
        ),
        "amm_pool_for_lock"
      );
      const initialOwnerLp = tokenBalance(svm, ownerLp);

      const wrongMint = createMintInSvm(svm, admin, admin.publicKey, 9);
      const attackerLp = createAtaAndMint(svm, attacker, lpMint, attacker.publicKey, admin, 0n);
      const ownerWrongAta = createAtaAndMint(svm, owner, wrongMint, owner.publicKey, admin, 0n);

      const lockCfg = pda([Buffer.from("lock_config")], LOCK_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: LOCK_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: treasury.publicKey, isSigner: false, isWritable: false },
                { pubkey: lockCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: lockIxCoder.encode("initialize_config", { fee_lamports: new BN(5_000_000) }),
            }),
          ],
          [admin]
        ),
        "init_lock_cfg"
      );

      const dummyPool = Keypair.generate().publicKey;
      const rec0 = pda([Buffer.from("lock"), owner.publicKey.toBuffer(), lpMint.toBuffer(), u64Le(1n)], LOCK_PROGRAM_ID);
      const vault0 = pda([Buffer.from("vault"), rec0.toBuffer()], LOCK_PROGRAM_ID);

      // Mismatched / fake pool must be rejected
      assertTxFail(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: LOCK_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: lockCfg, isSigner: false, isWritable: false },
                { pubkey: treasury.publicKey, isSigner: false, isWritable: true },
                { pubkey: dummyPool, isSigner: false, isWritable: false },
                { pubkey: lpMint, isSigner: false, isWritable: false },
                { pubkey: ownerLp, isSigner: false, isWritable: true },
                { pubkey: rec0, isSigner: false, isWritable: true },
                { pubkey: vault0, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: lockIxCoder.encode("lock", {
                tier: 0,
                amount: new BN(400_000_000),
                nonce: new BN(1),
                max_fee_lamports: new BN(5_000_000),
                confirmed_forever: false,
              }),
            }),
          ],
          [owner]
        ),
        "lock_fake_pool_fails"
      );

      // Lock tier 0 (420s) with real pool
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: LOCK_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: lockCfg, isSigner: false, isWritable: false },
                { pubkey: treasury.publicKey, isSigner: false, isWritable: true },
                { pubkey: pool, isSigner: false, isWritable: false },
                { pubkey: lpMint, isSigner: false, isWritable: false },
                { pubkey: ownerLp, isSigner: false, isWritable: true },
                { pubkey: rec0, isSigner: false, isWritable: true },
                { pubkey: vault0, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: lockIxCoder.encode("lock", {
                tier: 0,
                amount: new BN(400_000_000),
                nonce: new BN(1),
                max_fee_lamports: new BN(5_000_000),
                confirmed_forever: false,
              }),
            }),
          ],
          [owner]
        ),
        "lock_tier_0"
      );

      // Extend shortening (tier 0 at t0 -> extend to tier 0 at t0) must fail with CannotShortenLock
      assertTxFail(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: LOCK_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: lockCfg, isSigner: false, isWritable: false },
                { pubkey: treasury.publicKey, isSigner: false, isWritable: true },
                { pubkey: rec0, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: lockIxCoder.encode("extend", { new_tier: 0 }),
            }),
          ],
          [owner]
        ),
        "extend_same_tier_fails"
      );

      // 1 second before unlock_at (t0 + 419s) -> must fail!
      warpClock(svm, t0 + 419n);
      const unlockIx = (signer: Keypair, rec: PublicKey, v: PublicKey, mint: PublicKey, dest: PublicKey) =>
        new TransactionInstruction({
          programId: LOCK_PROGRAM_ID,
          keys: [
            { pubkey: signer.publicKey, isSigner: true, isWritable: true },
            { pubkey: rec, isSigner: false, isWritable: true },
            { pubkey: v, isSigner: false, isWritable: true },
            { pubkey: mint, isSigner: false, isWritable: false },
            { pubkey: dest, isSigner: false, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          ],
          data: lockIxCoder.encode("unlock", {}),
        });

      assertTxFail(sendTx(svm, [unlockIx(owner, rec0, vault0, lpMint, ownerLp)], [owner]), "unlock_1s_early");

      // Exact unlock_at (t0 + 420s): wrong owner fails, wrong mint fails, right owner + mint succeeds!
      warpClock(svm, t0 + 420n);
      assertTxFail(sendTx(svm, [unlockIx(attacker, rec0, vault0, lpMint, attackerLp)], [attacker]), "unlock_wrong_owner");
      assertTxFail(sendTx(svm, [unlockIx(owner, rec0, vault0, wrongMint, ownerWrongAta)], [owner]), "unlock_wrong_mint");
      assertTxOk(sendTx(svm, [unlockIx(owner, rec0, vault0, lpMint, ownerLp)], [owner]), "unlock_exact_ts");
      expect(tokenBalance(svm, ownerLp)).to.equal(initialOwnerLp);

      // Double unlock rejected
      assertTxFail(sendTx(svm, [unlockIx(owner, rec0, vault0, lpMint, ownerLp)], [owner]), "double_unlock_fails");

      // Tier 5 forever lock: 1x max_fee_lamports fails (2x premium required), 2x succeeds
      const rec5 = pda([Buffer.from("lock"), owner.publicKey.toBuffer(), lpMint.toBuffer(), u64Le(2n)], LOCK_PROGRAM_ID);
      const vault5 = pda([Buffer.from("vault"), rec5.toBuffer()], LOCK_PROGRAM_ID);
      assertTxFail(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: LOCK_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: lockCfg, isSigner: false, isWritable: false },
                { pubkey: treasury.publicKey, isSigner: false, isWritable: true },
                { pubkey: pool, isSigner: false, isWritable: false },
                { pubkey: lpMint, isSigner: false, isWritable: false },
                { pubkey: ownerLp, isSigner: false, isWritable: true },
                { pubkey: rec5, isSigner: false, isWritable: true },
                { pubkey: vault5, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: lockIxCoder.encode("lock", {
                tier: 5,
                amount: new BN(100_000_000),
                nonce: new BN(2),
                max_fee_lamports: new BN(5_000_000),
                confirmed_forever: true,
              }),
            }),
          ],
          [owner]
        ),
        "lock_tier_5_requires_2x_fee"
      );

      // Tier 5 with confirmed_forever = false must fail with ForeverNotConfirmed (0x179a or similar)
      assertTxFail(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: LOCK_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: lockCfg, isSigner: false, isWritable: false },
                { pubkey: treasury.publicKey, isSigner: false, isWritable: true },
                { pubkey: pool, isSigner: false, isWritable: false },
                { pubkey: lpMint, isSigner: false, isWritable: false },
                { pubkey: ownerLp, isSigner: false, isWritable: true },
                { pubkey: rec5, isSigner: false, isWritable: true },
                { pubkey: vault5, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: lockIxCoder.encode("lock", {
                tier: 5,
                amount: new BN(100_000_000),
                nonce: new BN(2),
                max_fee_lamports: new BN(10_000_000),
                confirmed_forever: false,
              }),
            }),
          ],
          [owner]
        ),
        "lock_tier_5_forever_not_confirmed"
      );

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: LOCK_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: lockCfg, isSigner: false, isWritable: false },
                { pubkey: treasury.publicKey, isSigner: false, isWritable: true },
                { pubkey: pool, isSigner: false, isWritable: false },
                { pubkey: lpMint, isSigner: false, isWritable: false },
                { pubkey: ownerLp, isSigner: false, isWritable: true },
                { pubkey: rec5, isSigner: false, isWritable: true },
                { pubkey: vault5, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: lockIxCoder.encode("lock", {
                tier: 5,
                amount: new BN(100_000_000),
                nonce: new BN(2),
                max_fee_lamports: new BN(10_000_000),
                confirmed_forever: true,
              }),
            }),
          ],
          [owner]
        ),
        "lock_tier_5"
      );

      // Even 100 years later, tier 5 cannot be unlocked
      warpClock(svm, t0 + 100n * 365n * 86_400n);
      assertTxFail(sendTx(svm, [unlockIx(owner, rec5, vault5, lpMint, ownerLp)], [owner]), "unlock_forever_100y_fails");
    });
  });

  // =========================================================================
  // 3. juice_staking
  // =========================================================================
  describe("juice_staking adversarial boundaries", () => {
    it("handles zero-staker period advancement, tiny reward precision, unauthorized fund rejection, and multi-staker conservation", () => {
      const t0 = 1_750_000_000n;
      const svm = setupSvm([[STAKING_PROGRAM_ID, "juice_staking"]], t0);
      const admin = Keypair.generate();
      const stakerA = Keypair.generate();
      const stakerB = Keypair.generate();
      for (const kp of [admin, stakerA, stakerB]) svm.airdrop(kp.publicKey, 20_000_000_000n);

      const stakeMint = createMintInSvm(svm, admin, admin.publicKey, 9);
      const rewardMint = createMintInSvm(svm, admin, admin.publicKey, 6);
      const adminReward = createAtaAndMint(svm, admin, rewardMint, admin.publicKey, admin, 10_000_000_000n);
      const stakerAStake = createAtaAndMint(svm, admin, stakeMint, stakerA.publicKey, admin, 10_000_000n);
      const stakerAReward = createAtaAndMint(svm, admin, rewardMint, stakerA.publicKey, admin, 0n);
      const stakerBStake = createAtaAndMint(svm, admin, stakeMint, stakerB.publicKey, admin, 30_000_000n);
      const stakerBReward = createAtaAndMint(svm, admin, rewardMint, stakerB.publicKey, admin, 0n);

      const stakeCfg = pda([Buffer.from("stake_config")], STAKING_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: STAKING_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: stakeCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: stakingIxCoder.encode("initialize_config", {}),
            }),
          ],
          [admin]
        ),
        "init_stake_cfg"
      );

      const stakePool = pda([Buffer.from("stake_pool"), stakeMint.toBuffer(), rewardMint.toBuffer(), u16Le(0)], STAKING_PROGRAM_ID);
      const stakeVault = pda([Buffer.from("stake_vault"), stakePool.toBuffer()], STAKING_PROGRAM_ID);
      const rewardVault = pda([Buffer.from("reward_vault"), stakePool.toBuffer()], STAKING_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: STAKING_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: stakeCfg, isSigner: false, isWritable: false },
                { pubkey: stakeMint, isSigner: false, isWritable: false },
                { pubkey: rewardMint, isSigner: false, isWritable: false },
                { pubkey: stakePool, isSigner: false, isWritable: true },
                { pubkey: stakeVault, isSigner: false, isWritable: true },
                { pubkey: rewardVault, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: stakingIxCoder.encode("initialize_pool", { index: 0 }),
            }),
          ],
          [admin]
        ),
        "init_stake_pool"
      );

      // Unauthorized fund_rewards rejected
      assertTxFail(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: STAKING_PROGRAM_ID,
              keys: [
                { pubkey: stakerA.publicKey, isSigner: true, isWritable: true },
                { pubkey: stakeCfg, isSigner: false, isWritable: false },
                { pubkey: stakePool, isSigner: false, isWritable: true },
                { pubkey: rewardVault, isSigner: false, isWritable: true },
                { pubkey: stakerAReward, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
              ],
              data: stakingIxCoder.encode("fund_rewards", {
                amount: new BN(1_000),
                duration_secs: new BN(100),
              }),
            }),
          ],
          [stakerA]
        ),
        "unauthorized_fund_rewards"
      );

      // Fund tiny reward: amount = 10_000 < duration_secs = 86_400
      const tinyReward = 10_000n;
      const tinyDur = 86_400n;
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: STAKING_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: stakeCfg, isSigner: false, isWritable: false },
                { pubkey: stakePool, isSigner: false, isWritable: true },
                { pubkey: rewardVault, isSigner: false, isWritable: true },
                { pubkey: adminReward, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
              ],
              data: stakingIxCoder.encode("fund_rewards", {
                amount: new BN(tinyReward.toString()),
                duration_secs: new BN(tinyDur.toString()),
              }),
            }),
          ],
          [admin]
        ),
        "fund_tiny_rewards"
      );

      // Advance 50% of period with 0 stakers -> reward_per_token_stored stays 0
      warpClock(svm, t0 + 43_200n);

      const userStakeA = pda([Buffer.from("user_stake"), stakePool.toBuffer(), stakerA.publicKey.toBuffer()], STAKING_PROGRAM_ID);
      const userStakeB = pda([Buffer.from("user_stake"), stakePool.toBuffer(), stakerB.publicKey.toBuffer()], STAKING_PROGRAM_ID);

      const stakeIx = (kp: Keypair, userStake: PublicKey, ata: PublicKey, amt: bigint) =>
        new TransactionInstruction({
          programId: STAKING_PROGRAM_ID,
          keys: [
            { pubkey: kp.publicKey, isSigner: true, isWritable: true },
            { pubkey: stakeCfg, isSigner: false, isWritable: false },
            { pubkey: stakePool, isSigner: false, isWritable: true },
            { pubkey: stakeVault, isSigner: false, isWritable: true },
            { pubkey: userStake, isSigner: false, isWritable: true },
            { pubkey: ata, isSigner: false, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: stakingIxCoder.encode("stake", { amount: new BN(amt.toString()) }),
        });

      const claimIx = (kp: Keypair, userStake: PublicKey, rewardAta: PublicKey) =>
        new TransactionInstruction({
          programId: STAKING_PROGRAM_ID,
          keys: [
            { pubkey: kp.publicKey, isSigner: true, isWritable: true },
            { pubkey: stakePool, isSigner: false, isWritable: true },
            { pubkey: rewardVault, isSigner: false, isWritable: true },
            { pubkey: userStake, isSigner: false, isWritable: true },
            { pubkey: rewardAta, isSigner: false, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          ],
          data: stakingIxCoder.encode("claim_rewards", {}),
        });

      assertTxOk(sendTx(svm, [stakeIx(stakerA, userStakeA, stakerAStake, 1_000_000n)], [stakerA]), "stakerA_stakes_halfway");
      const poolMid = decodeAcc(stakingAccCoder, "StakePool", svm, stakePool);
      expect(BigInt(poolMid.reward_per_token_stored.toString())).to.equal(0n);

      // Warp past end -> A claims only the second half (~5_000) despite tiny rate (< 1/sec)
      warpClock(svm, t0 + tinyDur + 10n);
      assertTxOk(sendTx(svm, [claimIx(stakerA, userStakeA, stakerAReward)], [stakerA]), "stakerA_claims_tiny");
      const aTinyClaimed = tokenBalance(svm, stakerAReward);
      expect(aTinyClaimed >= 4_990n && aTinyClaimed <= 5_000n).to.be.true;

      // Now B stakes 3_000_000 (so A=1M, B=3M => 25%/75% split) and admin funds 1_000_000 over 1000s
      assertTxOk(sendTx(svm, [stakeIx(stakerB, userStakeB, stakerBStake, 3_000_000n)], [stakerB]), "stakerB_stakes");
      const round2Fund = 1_000_000n;
      const tFund = t0 + tinyDur + 10n;
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: STAKING_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: stakeCfg, isSigner: false, isWritable: false },
                { pubkey: stakePool, isSigner: false, isWritable: true },
                { pubkey: rewardVault, isSigner: false, isWritable: true },
                { pubkey: adminReward, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
              ],
              data: stakingIxCoder.encode("fund_rewards", {
                amount: new BN(round2Fund.toString()),
                duration_secs: new BN(1000),
              }),
            }),
          ],
          [admin]
        ),
        "fund_round_2"
      );

      warpClock(svm, tFund + 2000n);
      assertTxOk(sendTx(svm, [claimIx(stakerA, userStakeA, stakerAReward)], [stakerA]), "claimA_r2");
      assertTxOk(sendTx(svm, [claimIx(stakerB, userStakeB, stakerBReward)], [stakerB]), "claimB_r2");

      const aRound2 = tokenBalance(svm, stakerAReward) - aTinyClaimed;
      const bRound2 = tokenBalance(svm, stakerBReward);
      expect(aRound2).to.equal(250_000n);
      expect(bRound2).to.equal(750_000n);
      expect(aTinyClaimed + aRound2 + bRound2 <= tinyReward + round2Fund).to.be.true;
    });
  });

  // =========================================================================
  // 4. juice_band
  // =========================================================================
  describe("juice_band adversarial boundaries", () => {
    it("allows immediate exit_band before min_gap_secs, blocks enter_band during min_gap_secs or outside reentry zone, and closes cleanly", () => {
      const t0 = 1_750_000_000n;
      const svm = setupSvm(
        [
          [AMM_PROGRAM_ID, "juice_amm"],
          [BAND_PROGRAM_ID, "juice_band"],
        ],
        t0
      );

      const admin = Keypair.generate();
      const keeper = Keypair.generate();
      const treasury = Keypair.generate();
      const owner = Keypair.generate();
      const trader = Keypair.generate();
      for (const kp of [admin, keeper, owner, trader]) svm.airdrop(kp.publicKey, 50_000_000_000n);

      // Init AMM config & pool (50B base : 50B quote)
      const ammCfg = pda([Buffer.from("global_config")], AMM_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: treasury.publicKey, isSigner: false, isWritable: false },
                { pubkey: ammCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("initialize_config", { lp_fee_bps: 20, protocol_fee_bps: 5, creator_fee_bps: 5 }),
            }),
          ],
          [admin]
        ),
        "amm_cfg"
      );

      const baseMint = createMintInSvm(svm, owner, owner.publicKey, 6);
      const quoteMint = createMintInSvm(svm, owner, owner.publicKey, 9);
      const ownerBase = createAtaAndMint(svm, owner, baseMint, owner.publicKey, owner, 500_000_000_000n);
      const ownerQuote = createAtaAndMint(svm, owner, quoteMint, owner.publicKey, owner, 500_000_000_000n);
      const traderBase = createAtaAndMint(svm, owner, baseMint, trader.publicKey, owner, 500_000_000_000n);
      const traderQuote = createAtaAndMint(svm, owner, quoteMint, trader.publicKey, owner, 500_000_000_000n);
      const protocolFeeAta = createAtaAndMint(svm, owner, quoteMint, treasury.publicKey, owner, 0n);

      const pool = pda(
        [Buffer.from("pool"), u16Le(0), owner.publicKey.toBuffer(), baseMint.toBuffer(), quoteMint.toBuffer()],
        AMM_PROGRAM_ID
      );
      const lpMint = pda([Buffer.from("pool_lp_mint"), pool.toBuffer()], AMM_PROGRAM_ID);
      const poolBase = getAssociatedTokenAddressSync(baseMint, pool, true);
      const poolQuote = getAssociatedTokenAddressSync(quoteMint, pool, true);
      const poolLp = getAssociatedTokenAddressSync(lpMint, pool, true);
      const ownerLp = getAssociatedTokenAddressSync(lpMint, owner.publicKey, false);

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: true },
                { pubkey: lpMint, isSigner: false, isWritable: true },
                { pubkey: poolBase, isSigner: false, isWritable: true },
                { pubkey: poolQuote, isSigner: false, isWritable: true },
                { pubkey: poolLp, isSigner: false, isWritable: true },
                { pubkey: ownerBase, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerLp, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("create_pool", {
                index: 0,
                base_amount_in: new BN("50000000000"),
                quote_amount_in: new BN("50000000000"),
              }),
            }),
          ],
          [owner]
        ),
        "band_create_pool"
      );

      // Init band_config with min_gap_secs = 3600
      const bandCfg = pda([Buffer.from("band_config")], BAND_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: BAND_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: bandCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: bandIxCoder.encode("init_config", {
                keeper: keeper.publicKey,
                treasury: treasury.publicKey,
                paused: false,
                min_position_lamports: new BN(100_000_000),
                max_position_lamports: new BN("100000000000"),
                max_owner_lamports: new BN("500000000000"),
                max_total_lamports: new BN("1000000000000"),
                min_real_quote: new BN(1_000_000_000),
                min_gap_secs: new BN(3600),
                max_lifetime_secs: new BN(7 * 86_400),
                fee_entry_lamports: new BN(1_000_000),
                fee_exit_lamports: new BN(1_000_000),
                close_reward_lamports: new BN(500_000),
                protocol_fee_bps: 5,
              }),
            }),
          ],
          [admin]
        ),
        "init_band_cfg"
      );

      const nonce = 1n;
      const pos = pda([Buffer.from("band"), owner.publicKey.toBuffer(), u64Le(nonce)], BAND_PROGRAM_ID);
      const auth = pda([Buffer.from("auth"), pos.toBuffer()], BAND_PROGRAM_ID);
      const baseEsc = pda([Buffer.from("base"), pos.toBuffer()], BAND_PROGRAM_ID);
      const quoteEsc = pda([Buffer.from("quote"), pos.toBuffer()], BAND_PROGRAM_ID);
      const lpEsc = pda([Buffer.from("lp"), pos.toBuffer()], BAND_PROGRAM_ID);
      const ownerStats = pda([Buffer.from("owner"), owner.publicKey.toBuffer()], BAND_PROGRAM_ID);

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: BAND_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: bandCfg, isSigner: false, isWritable: true },
                { pubkey: ammCfg, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: false },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: lpMint, isSigner: false, isWritable: false },
                { pubkey: pos, isSigner: false, isWritable: true },
                { pubkey: auth, isSigner: false, isWritable: true },
                { pubkey: baseEsc, isSigner: false, isWritable: true },
                { pubkey: quoteEsc, isSigner: false, isWritable: true },
                { pubkey: lpEsc, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: bandIxCoder.encode("create_position", {
                nonce: new BN(nonce.toString()),
                deposit_lamports: new BN(500_000_000),
                cycles: 3,
                lower_bps: 1000,
                upper_bps: 1000,
                hysteresis_bps: 200, // exitBelow = -1200bps, reenterLow = -800bps
                trailing: false,
                withdraw_bps: 10_000,
                wait_mode: 1,
                min_gap_secs: new BN(3600),
                max_reentries_per_day: 3,
                max_cost_bps: 250,
                lifetime_secs: new BN(86_400),
                centre_base: new BN(0),
                centre_quote: new BN(0),
              }),
            }),
          ],
          [owner]
        ),
        "create_band_pos"
      );

      const enterIx = () =>
        new TransactionInstruction({
          programId: BAND_PROGRAM_ID,
          keys: [
            { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
            { pubkey: bandCfg, isSigner: false, isWritable: false },
            { pubkey: ammCfg, isSigner: false, isWritable: false },
            { pubkey: pos, isSigner: false, isWritable: true },
            { pubkey: auth, isSigner: false, isWritable: true },
            { pubkey: baseEsc, isSigner: false, isWritable: true },
            { pubkey: quoteEsc, isSigner: false, isWritable: true },
            { pubkey: lpEsc, isSigner: false, isWritable: true },
            { pubkey: pool, isSigner: false, isWritable: true },
            { pubkey: lpMint, isSigner: false, isWritable: true },
            { pubkey: poolBase, isSigner: false, isWritable: true },
            { pubkey: poolQuote, isSigner: false, isWritable: true },
            { pubkey: protocolFeeAta, isSigner: false, isWritable: true },
            { pubkey: ownerQuote, isSigner: false, isWritable: true },
            { pubkey: AMM_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: bandIxCoder.encode("enter_band", { min_lp_out: new BN(1) }),
        });

      const exitIx = () =>
        new TransactionInstruction({
          programId: BAND_PROGRAM_ID,
          keys: [
            { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
            { pubkey: bandCfg, isSigner: false, isWritable: false },
            { pubkey: ammCfg, isSigner: false, isWritable: false },
            { pubkey: pos, isSigner: false, isWritable: true },
            { pubkey: auth, isSigner: false, isWritable: true },
            { pubkey: baseEsc, isSigner: false, isWritable: true },
            { pubkey: quoteEsc, isSigner: false, isWritable: true },
            { pubkey: lpEsc, isSigner: false, isWritable: true },
            { pubkey: pool, isSigner: false, isWritable: true },
            { pubkey: lpMint, isSigner: false, isWritable: true },
            { pubkey: poolBase, isSigner: false, isWritable: true },
            { pubkey: poolQuote, isSigner: false, isWritable: true },
            { pubkey: protocolFeeAta, isSigner: false, isWritable: true },
            { pubkey: ownerQuote, isSigner: false, isWritable: true },
            { pubkey: AMM_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: bandIxCoder.encode("exit_band", { min_base_out: new BN(0), min_quote_out: new BN(0) }),
        });

      const ammSell = (baseIn: bigint) =>
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: trader.publicKey, isSigner: true, isWritable: true },
                { pubkey: ammCfg, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: true },
                { pubkey: poolBase, isSigner: false, isWritable: true },
                { pubkey: poolQuote, isSigner: false, isWritable: true },
                { pubkey: traderBase, isSigner: false, isWritable: true },
                { pubkey: traderQuote, isSigner: false, isWritable: true },
                { pubkey: protocolFeeAta, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("sell", { base_amount_in: new BN(baseIn.toString()), min_quote_out: new BN(0) }),
            }),
          ],
          [trader]
        );

      const ammBuy = (baseOut: bigint) =>
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: trader.publicKey, isSigner: true, isWritable: true },
                { pubkey: ammCfg, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: true },
                { pubkey: poolBase, isSigner: false, isWritable: true },
                { pubkey: poolQuote, isSigner: false, isWritable: true },
                { pubkey: traderBase, isSigner: false, isWritable: true },
                { pubkey: traderQuote, isSigner: false, isWritable: true },
                { pubkey: protocolFeeAta, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("buy", {
                base_amount_out: new BN(baseOut.toString()),
                max_quote_in: new BN("500000000000"),
              }),
            }),
          ],
          [trader]
        );

      // Enter band at t0
      assertTxOk(sendTx(svm, [enterIx()], [keeper]), "enter_band_initial");

      // Push price below exitBelow (-1200 bps => spot < 0.88; selling 4B base pushes spot ~ 0.85)
      assertTxOk(ammSell(4_000_000_000n), "push_price_below_band");

      // Warp ONLY +1s (min_gap_secs = 3600 has NOT elapsed!) -> exit_band MUST SUCCEED!
      warpClock(svm, t0 + 1n);
      assertTxOk(sendTx(svm, [exitIx()], [keeper]), "exit_band_before_min_gap");
      let posAcc = decodeAcc(bandAccCoder, "Position", svm, pos);
      expect(posAcc.status).to.equal(2);
      // wait_mode=1 on BreachSide::Below swaps quote -> base, so quote_escrow should be near 0
      expect(tokenBalance(svm, baseEsc) > 0n).to.be.true;

      // Push price back to centre (~1.0), still within min_gap_secs (t0 + 2s < t0 + 3601s) -> enter_band MUST FAIL
      warpClock(svm, t0 + 2n);
      assertTxOk(ammBuy(3_700_000_000n), "push_price_to_hysteresis_band");
      // Let's check: first verify MinGapNotMet
      assertTxFail(sendTx(svm, [enterIx()], [keeper]), "reenter_blocked_by_min_gap");

      // Now warp past min_gap_secs (t0 + 3602s), set price into hysteresis zone (-900 bps, outside [-800, +800] reentry)
      warpClock(svm, t0 + 3602n);
      let pState = decodeAcc(ammAccCoder, "Pool", svm, pool);
      // Target spot ~0.91 (between 0.88 exitBelow and 0.92 reenterLow). Sell until q/b ~ 0.91
      // Currently b ~ 50.5B, q ~ 49.5B; sell 2.4B base -> b ~ 52.9B, q ~ 47.25B => q/b ~ 0.893 (in hysteresis: 0.88 < 0.893 < 0.92)
      if (BigInt(pState.quote_reserve.toString()) * 100n > BigInt(pState.base_reserve.toString()) * 91n) {
        assertTxOk(ammSell(2_400_000_000n), "push_into_hysteresis");
      }
      pState = decodeAcc(ammAccCoder, "Pool", svm, pool);
      const qR = BigInt(pState.quote_reserve.toString());
      const bR = BigInt(pState.base_reserve.toString());
      // Confirm spot is in (0.88, 0.92)
      expect(qR * 100n > bR * 88n && qR * 100n < bR * 92n).to.be.true;

      // Re-entry blocked outside reentry zone (hysteresis band)
      assertTxFail(sendTx(svm, [enterIx()], [keeper]), "reenter_blocked_in_hysteresis");

      // Push back into reentry zone (~1.0) and re-enter successfully
      assertTxOk(ammBuy(2_700_000_000n), "push_back_to_reentry");
      assertTxOk(sendTx(svm, [enterIx()], [keeper]), "reenter_succeeds");

      // Warp past expiry -> keeper calls exit_band (inside band, triggered by expiry) and then owner calls close()
      warpClock(svm, t0 + 86_500n);
      assertTxOk(sendTx(svm, [exitIx()], [keeper]), "exit_on_expiry");

      const ownerBaseBefore = tokenBalance(svm, ownerBase);
      const ownerQuoteBefore = tokenBalance(svm, ownerQuote);
      const escBaseRem = tokenBalance(svm, baseEsc);
      const escQuoteRem = tokenBalance(svm, quoteEsc);
      const escLpRem = tokenBalance(svm, lpEsc);

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: BAND_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: owner.publicKey, isSigner: false, isWritable: true },
                { pubkey: keeper.publicKey, isSigner: false, isWritable: true },
                { pubkey: bandCfg, isSigner: false, isWritable: true },
                { pubkey: pos, isSigner: false, isWritable: true },
                { pubkey: auth, isSigner: false, isWritable: true },
                { pubkey: baseEsc, isSigner: false, isWritable: true },
                { pubkey: quoteEsc, isSigner: false, isWritable: true },
                { pubkey: lpEsc, isSigner: false, isWritable: true },
                { pubkey: ownerBase, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerLp, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: bandIxCoder.encode("close", {}),
            }),
          ],
          [owner]
        ),
        "close_band"
      );

      // Verify auth drained to 0, position & escrows closed, tokens returned, open_lamports zeroed
      expect(svm.getBalance(auth) ?? 0n).to.equal(0n);
      expect(svm.getAccount(pos)).to.be.null;
      expect(svm.getAccount(baseEsc)).to.be.null;
      expect(svm.getAccount(quoteEsc)).to.be.null;
      expect(svm.getAccount(lpEsc)).to.be.null;
      expect(tokenBalance(svm, ownerBase) - ownerBaseBefore).to.equal(escBaseRem);
      expect(tokenBalance(svm, ownerQuote) - ownerQuoteBefore).to.equal(escQuoteRem);
      expect(escLpRem).to.equal(0n);
      const cfgAfter = decodeAcc(bandAccCoder, "BandConfig", svm, bandCfg);
      const statsAfter = decodeAcc(bandAccCoder, "OwnerStats", svm, ownerStats);
      expect(BigInt(cfgAfter.total_open_lamports.toString())).to.equal(0n);
      expect(BigInt(statsAfter.open_lamports.toString())).to.equal(0n);
    });

    it("regression: allows enter_band on a fresh position when unix_timestamp < 86_400 (ignores zero sentinels)", () => {
      // Fresh LiteSVM with unix_timestamp = 1_000n (< 86_400s):
      // pos.reentry_times is initialized to [0; 6] and day_cutoff = 1000 - 86_400 = -85_400;
      // filtering `ts > 0 && ts > day_cutoff` must ignore unused zero sentinels.
      const tLow = 1_000n;
      const svm = setupSvm(
        [
          [AMM_PROGRAM_ID, "juice_amm"],
          [BAND_PROGRAM_ID, "juice_band"],
        ],
        tLow
      );
      const admin = Keypair.generate();
      const keeper = Keypair.generate();
      const treasury = Keypair.generate();
      const owner = Keypair.generate();
      for (const kp of [admin, keeper, owner]) svm.airdrop(kp.publicKey, 50_000_000_000n);

      const ammCfg = pda([Buffer.from("global_config")], AMM_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: treasury.publicKey, isSigner: false, isWritable: false },
                { pubkey: ammCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("initialize_config", { lp_fee_bps: 20, protocol_fee_bps: 5, creator_fee_bps: 5 }),
            }),
          ],
          [admin]
        ),
        "amm_cfg_low"
      );

      const baseMint = createMintInSvm(svm, owner, owner.publicKey, 6);
      const quoteMint = createMintInSvm(svm, owner, owner.publicKey, 9);
      const ownerBase = createAtaAndMint(svm, owner, baseMint, owner.publicKey, owner, 500_000_000_000n);
      const ownerQuote = createAtaAndMint(svm, owner, quoteMint, owner.publicKey, owner, 500_000_000_000n);
      const protocolFeeAta = createAtaAndMint(svm, owner, quoteMint, treasury.publicKey, owner, 0n);

      const pool = pda(
        [Buffer.from("pool"), u16Le(0), owner.publicKey.toBuffer(), baseMint.toBuffer(), quoteMint.toBuffer()],
        AMM_PROGRAM_ID
      );
      const lpMint = pda([Buffer.from("pool_lp_mint"), pool.toBuffer()], AMM_PROGRAM_ID);
      const poolBase = getAssociatedTokenAddressSync(baseMint, pool, true);
      const poolQuote = getAssociatedTokenAddressSync(quoteMint, pool, true);
      const poolLp = getAssociatedTokenAddressSync(lpMint, pool, true);
      const ownerLp = getAssociatedTokenAddressSync(lpMint, owner.publicKey, false);

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: true },
                { pubkey: lpMint, isSigner: false, isWritable: true },
                { pubkey: poolBase, isSigner: false, isWritable: true },
                { pubkey: poolQuote, isSigner: false, isWritable: true },
                { pubkey: poolLp, isSigner: false, isWritable: true },
                { pubkey: ownerBase, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerLp, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("create_pool", {
                index: 0,
                base_amount_in: new BN("50000000000"),
                quote_amount_in: new BN("50000000000"),
              }),
            }),
          ],
          [owner]
        ),
        "pool_low"
      );

      const bandCfg = pda([Buffer.from("band_config")], BAND_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: BAND_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: bandCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: bandIxCoder.encode("init_config", {
                keeper: keeper.publicKey,
                treasury: treasury.publicKey,
                paused: false,
                min_position_lamports: new BN(100_000_000),
                max_position_lamports: new BN("100000000000"),
                max_owner_lamports: new BN("500000000000"),
                max_total_lamports: new BN("1000000000000"),
                min_real_quote: new BN(1_000_000_000),
                min_gap_secs: new BN(1),
                max_lifetime_secs: new BN(7 * 86_400),
                fee_entry_lamports: new BN(1_000_000),
                fee_exit_lamports: new BN(1_000_000),
                close_reward_lamports: new BN(500_000),
                protocol_fee_bps: 5,
              }),
            }),
          ],
          [admin]
        ),
        "band_cfg_low"
      );

      const pos = pda([Buffer.from("band"), owner.publicKey.toBuffer(), u64Le(1n)], BAND_PROGRAM_ID);
      const auth = pda([Buffer.from("auth"), pos.toBuffer()], BAND_PROGRAM_ID);
      const baseEsc = pda([Buffer.from("base"), pos.toBuffer()], BAND_PROGRAM_ID);
      const quoteEsc = pda([Buffer.from("quote"), pos.toBuffer()], BAND_PROGRAM_ID);
      const lpEsc = pda([Buffer.from("lp"), pos.toBuffer()], BAND_PROGRAM_ID);
      const ownerStats = pda([Buffer.from("owner"), owner.publicKey.toBuffer()], BAND_PROGRAM_ID);

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: BAND_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: bandCfg, isSigner: false, isWritable: true },
                { pubkey: ammCfg, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: false },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: lpMint, isSigner: false, isWritable: false },
                { pubkey: pos, isSigner: false, isWritable: true },
                { pubkey: auth, isSigner: false, isWritable: true },
                { pubkey: baseEsc, isSigner: false, isWritable: true },
                { pubkey: quoteEsc, isSigner: false, isWritable: true },
                { pubkey: lpEsc, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: bandIxCoder.encode("create_position", {
                nonce: new BN(1),
                deposit_lamports: new BN(500_000_000),
                cycles: 2,
                lower_bps: 1000,
                upper_bps: 1000,
                hysteresis_bps: 200,
                trailing: false,
                withdraw_bps: 10_000,
                wait_mode: 0,
                min_gap_secs: new BN(1),
                max_reentries_per_day: 3,
                max_cost_bps: 250,
                lifetime_secs: new BN(86_400),
                centre_base: new BN(0),
                centre_quote: new BN(0),
              }),
            }),
          ],
          [owner]
        ),
        "create_pos_low_clock"
      );

      // First-ever enter_band on a brand-new position must succeed even when unix_timestamp < 86_400
      const enterRes = sendTx(
        svm,
        [
          new TransactionInstruction({
            programId: BAND_PROGRAM_ID,
            keys: [
              { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
              { pubkey: bandCfg, isSigner: false, isWritable: false },
              { pubkey: ammCfg, isSigner: false, isWritable: false },
              { pubkey: pos, isSigner: false, isWritable: true },
              { pubkey: auth, isSigner: false, isWritable: true },
              { pubkey: baseEsc, isSigner: false, isWritable: true },
              { pubkey: quoteEsc, isSigner: false, isWritable: true },
              { pubkey: lpEsc, isSigner: false, isWritable: true },
              { pubkey: pool, isSigner: false, isWritable: true },
              { pubkey: lpMint, isSigner: false, isWritable: true },
              { pubkey: poolBase, isSigner: false, isWritable: true },
              { pubkey: poolQuote, isSigner: false, isWritable: true },
              { pubkey: protocolFeeAta, isSigner: false, isWritable: true },
              { pubkey: ownerQuote, isSigner: false, isWritable: true },
              { pubkey: AMM_PROGRAM_ID, isSigner: false, isWritable: false },
              { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            ],
            data: bandIxCoder.encode("enter_band", { min_lp_out: new BN(1) }),
          }),
        ],
        [keeper]
      );
      assertTxOk(enterRes, "low_clock_enter_band_regression");
      const posAfter = decodeAcc(bandAccCoder, "Position", svm, pos);
      expect(posAfter.status).to.equal(1);
      expect(posAfter.reentries).to.equal(1);

      // Keeper close before expiry must fail (PositionNotExpired)
      const bandCloseKeys = [
        { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
        { pubkey: owner.publicKey, isSigner: false, isWritable: true },
        { pubkey: keeper.publicKey, isSigner: false, isWritable: true },
        { pubkey: bandCfg, isSigner: false, isWritable: true },
        { pubkey: pos, isSigner: false, isWritable: true },
        { pubkey: auth, isSigner: false, isWritable: true },
        { pubkey: baseEsc, isSigner: false, isWritable: true },
        { pubkey: quoteEsc, isSigner: false, isWritable: true },
        { pubkey: lpEsc, isSigner: false, isWritable: true },
        { pubkey: ownerBase, isSigner: false, isWritable: true },
        { pubkey: ownerQuote, isSigner: false, isWritable: true },
        { pubkey: ownerLp, isSigner: false, isWritable: true },
        { pubkey: ownerStats, isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ];
      assertTxFail(
        sendTx(
          svm,
          [new TransactionInstruction({ programId: BAND_PROGRAM_ID, keys: bandCloseKeys, data: bandIxCoder.encode("close", {}) })],
          [keeper]
        ),
        "keeper_close_before_expiry"
      );

      // Warp past expires_at -> keeper close succeeds, returns LP tokens, drains auth, zeroes caps
      const expiresAt = BigInt(posAfter.expires_at.toString());
      warpClock(svm, expiresAt + 1n);
      const ownerLpBeforeClose = tokenBalance(svm, ownerLp);
      const keeperLamportsBefore = svm.getBalance(keeper.publicKey) ?? 0n;
      assertTxOk(
        sendTx(
          svm,
          [new TransactionInstruction({ programId: BAND_PROGRAM_ID, keys: bandCloseKeys, data: bandIxCoder.encode("close", {}) })],
          [keeper]
        ),
        "keeper_close_post_expiry"
      );
      expect(tokenBalance(svm, ownerLp) > ownerLpBeforeClose).to.equal(true);
      expect((svm.getBalance(keeper.publicKey) ?? 0n) > keeperLamportsBefore - 10_000n).to.equal(true);
      expect(svm.getBalance(auth) ?? 0n).to.equal(0n);
      expect(BigInt(decodeAcc(bandAccCoder, "BandConfig", svm, bandCfg).total_open_lamports.toString())).to.equal(0n);
      expect(BigInt(decodeAcc(bandAccCoder, "OwnerStats", svm, ownerStats).open_lamports.toString())).to.equal(0n);
    });
  });

  // =========================================================================
  // 5. juice_dca
  // =========================================================================
  describe("juice_dca adversarial boundaries", () => {
    it("enforces price limit, TooEarly guard, remainder final slice, open_lamports zeroing, and clean close_plan refund", () => {
      const t0 = 1_750_000_000n;
      const svm = setupSvm(
        [
          [AMM_PROGRAM_ID, "juice_amm"],
          [DCA_PROGRAM_ID, "juice_dca"],
        ],
        t0
      );

      const admin = Keypair.generate();
      const keeper = Keypair.generate();
      const treasury = Keypair.generate();
      const owner = Keypair.generate();
      const trader = Keypair.generate();
      for (const kp of [admin, keeper, owner, trader]) svm.airdrop(kp.publicKey, 50_000_000_000n);

      const ammCfg = pda([Buffer.from("global_config")], AMM_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: treasury.publicKey, isSigner: false, isWritable: false },
                { pubkey: ammCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("initialize_config", { lp_fee_bps: 20, protocol_fee_bps: 5, creator_fee_bps: 5 }),
            }),
          ],
          [admin]
        ),
        "dca_amm_cfg"
      );

      const baseMint = createMintInSvm(svm, owner, owner.publicKey, 6);
      const quoteMint = createMintInSvm(svm, owner, owner.publicKey, 9);
      const ownerBase = createAtaAndMint(svm, owner, baseMint, owner.publicKey, owner, 500_000_000_000n);
      const ownerQuote = createAtaAndMint(svm, owner, quoteMint, owner.publicKey, owner, 500_000_000_000n);
      const traderBase = createAtaAndMint(svm, owner, baseMint, trader.publicKey, owner, 500_000_000_000n);
      const traderQuote = createAtaAndMint(svm, owner, quoteMint, trader.publicKey, owner, 500_000_000_000n);
      const protocolFeeAta = createAtaAndMint(svm, owner, quoteMint, treasury.publicKey, owner, 0n);

      const pool = pda(
        [Buffer.from("pool"), u16Le(0), owner.publicKey.toBuffer(), baseMint.toBuffer(), quoteMint.toBuffer()],
        AMM_PROGRAM_ID
      );
      const lpMint = pda([Buffer.from("pool_lp_mint"), pool.toBuffer()], AMM_PROGRAM_ID);
      const poolBase = getAssociatedTokenAddressSync(baseMint, pool, true);
      const poolQuote = getAssociatedTokenAddressSync(quoteMint, pool, true);
      const poolLp = getAssociatedTokenAddressSync(lpMint, pool, true);
      const ownerLp = getAssociatedTokenAddressSync(lpMint, owner.publicKey, false);

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: true },
                { pubkey: lpMint, isSigner: false, isWritable: true },
                { pubkey: poolBase, isSigner: false, isWritable: true },
                { pubkey: poolQuote, isSigner: false, isWritable: true },
                { pubkey: poolLp, isSigner: false, isWritable: true },
                { pubkey: ownerBase, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerLp, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("create_pool", {
                index: 0,
                base_amount_in: new BN("50000000000"),
                quote_amount_in: new BN("50000000000"),
              }),
            }),
          ],
          [owner]
        ),
        "dca_create_pool"
      );

      const dcaCfg = pda([Buffer.from("dca_config")], DCA_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("init_config", {
                keeper: keeper.publicKey,
                treasury: treasury.publicKey,
                paused: false,
                min_interval_secs: new BN(10),
                max_duration_secs: new BN(86_400),
                keeper_fee_lamports: new BN(500_000),
                protocol_fee_bps: 5,
                min_fill_lamports: new BN(10_000_000),
                max_fill_lamports: new BN("50000000000"),
                max_plan_lamports: new BN("100000000000"),
                max_owner_lamports: new BN("200000000000"),
                max_total_lamports: new BN("1000000000000"),
              }),
            }),
          ],
          [admin]
        ),
        "init_dca_cfg"
      );

      // Buy plan (side = 0) with indivisible total_in = 300_000_007 across 3 fills, limit price = 1.00 (1:1)
      const nonce = 1n;
      const totalIn = 300_000_007n;
      const plan = pda([Buffer.from("dca"), owner.publicKey.toBuffer(), u64Le(nonce)], DCA_PROGRAM_ID);
      const auth = pda([Buffer.from("dca_auth"), plan.toBuffer()], DCA_PROGRAM_ID);
      const inEsc = pda([Buffer.from("dca_in"), plan.toBuffer()], DCA_PROGRAM_ID);
      const outEsc = pda([Buffer.from("dca_out"), plan.toBuffer()], DCA_PROGRAM_ID);
      const ownerStats = pda([Buffer.from("dca_owner"), owner.publicKey.toBuffer()], DCA_PROGRAM_ID);

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: pool, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: plan, isSigner: false, isWritable: true },
                { pubkey: auth, isSigner: false, isWritable: true },
                { pubkey: inEsc, isSigner: false, isWritable: true },
                { pubkey: outEsc, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("create_plan", {
                nonce: new BN(nonce.toString()),
                side: 0,
                total_in: new BN(totalIn.toString()),
                fills_total: 3,
                interval_secs: new BN(60),
                start_at: new BN(0),
                max_cost_bps: 200,
                limit_num: new BN(1),
                limit_den: new BN(1),
              }),
            }),
          ],
          [owner]
        ),
        "create_dca_buy_plan"
      );

      const execSliceIx = () =>
        new TransactionInstruction({
          programId: DCA_PROGRAM_ID,
          keys: [
            { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
            { pubkey: dcaCfg, isSigner: false, isWritable: true },
            { pubkey: ammCfg, isSigner: false, isWritable: false },
            { pubkey: plan, isSigner: false, isWritable: true },
            { pubkey: auth, isSigner: false, isWritable: true },
            { pubkey: inEsc, isSigner: false, isWritable: true },
            { pubkey: outEsc, isSigner: false, isWritable: true },
            { pubkey: ownerBase, isSigner: false, isWritable: true },
            { pubkey: ownerStats, isSigner: false, isWritable: true },
            { pubkey: pool, isSigner: false, isWritable: true },
            { pubkey: poolBase, isSigner: false, isWritable: true },
            { pubkey: poolQuote, isSigner: false, isWritable: true },
            { pubkey: protocolFeeAta, isSigner: false, isWritable: true },
            { pubkey: ownerQuote, isSigner: false, isWritable: true },
            { pubkey: AMM_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: dcaIxCoder.encode("execute_slice", { min_out_guard: new BN(1) }),
        });

      // Push spot price ABOVE limit (1.0) -> buy 1B base => spot > 1.0 -> execute_slice MUST FAIL with PriceLimitNotMet
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: trader.publicKey, isSigner: true, isWritable: true },
                { pubkey: ammCfg, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: true },
                { pubkey: poolBase, isSigner: false, isWritable: true },
                { pubkey: poolQuote, isSigner: false, isWritable: true },
                { pubkey: traderBase, isSigner: false, isWritable: true },
                { pubkey: traderQuote, isSigner: false, isWritable: true },
                { pubkey: protocolFeeAta, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("buy", { base_amount_out: new BN(1_000_000_000), max_quote_in: new BN("50000000000") }),
            }),
          ],
          [trader]
        ),
        "push_spot_above_limit"
      );
      assertTxFail(sendTx(svm, [execSliceIx()], [keeper]), "price_limit_rejected");

      // Push spot price back <= 1.0 (sell 1.5B base) -> execute_slice 1 succeeds!
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: trader.publicKey, isSigner: true, isWritable: true },
                { pubkey: ammCfg, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: true },
                { pubkey: poolBase, isSigner: false, isWritable: true },
                { pubkey: poolQuote, isSigner: false, isWritable: true },
                { pubkey: traderBase, isSigner: false, isWritable: true },
                { pubkey: traderQuote, isSigner: false, isWritable: true },
                { pubkey: protocolFeeAta, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("sell", { base_amount_in: new BN(1_500_000_000), min_quote_out: new BN(0) }),
            }),
          ],
          [trader]
        ),
        "push_spot_below_limit"
      );

      assertTxOk(sendTx(svm, [execSliceIx()], [keeper]), "slice_1_succeeds");

      // 1s before next_fill_at (t0 + 59s) -> TooEarly!
      warpClock(svm, t0 + 59n);
      assertTxFail(sendTx(svm, [execSliceIx()], [keeper]), "slice_2_too_early");

      // Slice 2 at t0 + 60s
      warpClock(svm, t0 + 60n);
      assertTxOk(sendTx(svm, [execSliceIx()], [keeper]), "slice_2_succeeds");

      // Slice 3 (final) at t0 + 120s -> closes out open_lamports & marks status = 1
      warpClock(svm, t0 + 120n);
      assertTxOk(sendTx(svm, [execSliceIx()], [keeper]), "slice_3_final_succeeds");

      const planDone = decodeAcc(dcaAccCoder, "DcaPlan", svm, plan);
      expect(planDone.status).to.equal(1);
      expect(planDone.fills_done).to.equal(3);
      expect(BigInt(decodeAcc(dcaAccCoder, "DcaConfig", svm, dcaCfg).total_open_lamports.toString())).to.equal(0n);
      expect(BigInt(decodeAcc(dcaAccCoder, "DcaOwnerStats", svm, ownerStats).open_lamports.toString())).to.equal(0n);

      const remDust = tokenBalance(svm, inEsc);
      const ownerQuoteBeforeClose = tokenBalance(svm, ownerQuote);

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: owner.publicKey, isSigner: false, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: plan, isSigner: false, isWritable: true },
                { pubkey: auth, isSigner: false, isWritable: true },
                { pubkey: inEsc, isSigner: false, isWritable: true },
                { pubkey: outEsc, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerBase, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("close_plan", {}),
            }),
          ],
          [owner]
        ),
        "close_dca_plan"
      );

      expect(svm.getBalance(auth) ?? 0n).to.equal(0n);
      expect(svm.getAccount(plan)).to.be.null;
      expect(svm.getAccount(inEsc)).to.be.null;
      expect(svm.getAccount(outEsc)).to.be.null;
      expect(tokenBalance(svm, ownerQuote) - ownerQuoteBeforeClose).to.equal(remDust);

      // Sell plan (side = 1): test price limit >=, partial execution, and owner cancel/close_plan refund
      const poolNow = decodeAcc(ammAccCoder, "Pool", svm, pool);
      const bNow = BigInt(poolNow.base_reserve.toString());
      const qNow = BigInt(poolNow.quote_reserve.toString());
      const sellNonce = 2n;
      const sellTotalIn = 200_000_000n;
      const sellPlan = pda([Buffer.from("dca"), owner.publicKey.toBuffer(), u64Le(sellNonce)], DCA_PROGRAM_ID);
      const sellAuth = pda([Buffer.from("dca_auth"), sellPlan.toBuffer()], DCA_PROGRAM_ID);
      const sellInEsc = pda([Buffer.from("dca_in"), sellPlan.toBuffer()], DCA_PROGRAM_ID);
      const sellOutEsc = pda([Buffer.from("dca_out"), sellPlan.toBuffer()], DCA_PROGRAM_ID);

      // Limit price set to 2x current spot -> sell (requires spot >= limit) must fail until price rises, or set exact spot (qNow/bNow) -> succeeds!
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: pool, isSigner: false, isWritable: false },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: sellPlan, isSigner: false, isWritable: true },
                { pubkey: sellAuth, isSigner: false, isWritable: true },
                { pubkey: sellInEsc, isSigner: false, isWritable: true },
                { pubkey: sellOutEsc, isSigner: false, isWritable: true },
                { pubkey: ownerBase, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("create_plan", {
                nonce: new BN(sellNonce.toString()),
                side: 1,
                total_in: new BN(sellTotalIn.toString()),
                fills_total: 2,
                interval_secs: new BN(60),
                start_at: new BN(0),
                max_cost_bps: 200,
                limit_num: new BN(qNow.toString()),
                limit_den: new BN(bNow.toString()),
              }),
            }),
          ],
          [owner]
        ),
        "create_dca_sell_plan"
      );

      // Exact equality limit_num/limit_den == qNow/bNow -> slice 1 succeeds!
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: ammCfg, isSigner: false, isWritable: false },
                { pubkey: sellPlan, isSigner: false, isWritable: true },
                { pubkey: sellAuth, isSigner: false, isWritable: true },
                { pubkey: sellInEsc, isSigner: false, isWritable: true },
                { pubkey: sellOutEsc, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: pool, isSigner: false, isWritable: true },
                { pubkey: poolBase, isSigner: false, isWritable: true },
                { pubkey: poolQuote, isSigner: false, isWritable: true },
                { pubkey: protocolFeeAta, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: AMM_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("execute_slice", { min_out_guard: new BN(1) }),
            }),
          ],
          [keeper]
        ),
        "sell_slice_1_exact_limit"
      );

      // Cancel mid-plan via close_plan -> refunds remaining 100_000_000 base tokens & drains sellAuth lamports
      const ownerBaseBeforeCancel = tokenBalance(svm, ownerBase);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: owner.publicKey, isSigner: false, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: sellPlan, isSigner: false, isWritable: true },
                { pubkey: sellAuth, isSigner: false, isWritable: true },
                { pubkey: sellInEsc, isSigner: false, isWritable: true },
                { pubkey: sellOutEsc, isSigner: false, isWritable: true },
                { pubkey: ownerBase, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("close_plan", {}),
            }),
          ],
          [owner]
        ),
        "cancel_sell_plan"
      );
      expect(tokenBalance(svm, ownerBase) - ownerBaseBeforeCancel).to.equal(100_000_000n);
      expect(svm.getBalance(sellAuth) ?? 0n).to.equal(0n);
      expect(BigInt(decodeAcc(dcaAccCoder, "DcaConfig", svm, dcaCfg).total_open_lamports.toString())).to.equal(0n);
      expect(BigInt(decodeAcc(dcaAccCoder, "DcaOwnerStats", svm, ownerStats).open_lamports.toString())).to.equal(0n);

      // Keeper post-expiry close_plan test
      const expNonce = 3n;
      const expPlan = pda([Buffer.from("dca"), owner.publicKey.toBuffer(), u64Le(expNonce)], DCA_PROGRAM_ID);
      const expAuth = pda([Buffer.from("dca_auth"), expPlan.toBuffer()], DCA_PROGRAM_ID);
      const expInEsc = pda([Buffer.from("dca_in"), expPlan.toBuffer()], DCA_PROGRAM_ID);
      const expOutEsc = pda([Buffer.from("dca_out"), expPlan.toBuffer()], DCA_PROGRAM_ID);
      const expNow = svm.getClock().unixTimestamp;
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: pool, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: expPlan, isSigner: false, isWritable: true },
                { pubkey: expAuth, isSigner: false, isWritable: true },
                { pubkey: expInEsc, isSigner: false, isWritable: true },
                { pubkey: expOutEsc, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("create_plan", {
                nonce: new BN(expNonce.toString()),
                side: 0,
                total_in: new BN("200000000"),
                fills_total: 2,
                interval_secs: new BN(60),
                start_at: new BN(expNow.toString()),
                max_cost_bps: 300,
                limit_num: new BN(0),
                limit_den: new BN(0),
              }),
            }),
          ],
          [owner]
        ),
        "create_expiring_dca_plan"
      );

      const expCloseKeys = [
        { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
        { pubkey: owner.publicKey, isSigner: false, isWritable: true },
        { pubkey: dcaCfg, isSigner: false, isWritable: true },
        { pubkey: expPlan, isSigner: false, isWritable: true },
        { pubkey: expAuth, isSigner: false, isWritable: true },
        { pubkey: expInEsc, isSigner: false, isWritable: true },
        { pubkey: expOutEsc, isSigner: false, isWritable: true },
        { pubkey: ownerQuote, isSigner: false, isWritable: true },
        { pubkey: ownerBase, isSigner: false, isWritable: true },
        { pubkey: ownerStats, isSigner: false, isWritable: true },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ];
      assertTxFail(
        sendTx(
          svm,
          [new TransactionInstruction({ programId: DCA_PROGRAM_ID, keys: expCloseKeys, data: dcaIxCoder.encode("close_plan", {}) })],
          [keeper]
        ),
        "dca_keeper_close_before_expiry"
      );

      const expPlanAcc = decodeAcc(dcaAccCoder, "DcaPlan", svm, expPlan);
      warpClock(svm, BigInt(expPlanAcc.expires_at.toString()) + 1n);
      const ownerQuoteBeforeExpClose = tokenBalance(svm, ownerQuote);
      assertTxOk(
        sendTx(
          svm,
          [new TransactionInstruction({ programId: DCA_PROGRAM_ID, keys: expCloseKeys, data: dcaIxCoder.encode("close_plan", {}) })],
          [keeper]
        ),
        "dca_keeper_close_post_expiry"
      );
      expect(tokenBalance(svm, ownerQuote) - ownerQuoteBeforeExpClose).to.equal(200_000_000n);
      expect(svm.getBalance(expAuth) ?? 0n).to.equal(0n);
      expect(BigInt(decodeAcc(dcaAccCoder, "DcaConfig", svm, dcaCfg).total_open_lamports.toString())).to.equal(0n);
      expect(BigInt(decodeAcc(dcaAccCoder, "DcaOwnerStats", svm, ownerStats).open_lamports.toString())).to.equal(0n);

      // PositionsOpenCannotChangeFee: DCA open plan blocks fee change, closing unblocks it
      const feeNonce = 4n;
      const feePlan = pda([Buffer.from("dca"), owner.publicKey.toBuffer(), u64Le(feeNonce)], DCA_PROGRAM_ID);
      const feeAuth = pda([Buffer.from("dca_auth"), feePlan.toBuffer()], DCA_PROGRAM_ID);
      const feeInEsc = pda([Buffer.from("dca_in"), feePlan.toBuffer()], DCA_PROGRAM_ID);
      const feeOutEsc = pda([Buffer.from("dca_out"), feePlan.toBuffer()], DCA_PROGRAM_ID);
      const feeNow = svm.getClock().unixTimestamp;
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: pool, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: feePlan, isSigner: false, isWritable: true },
                { pubkey: feeAuth, isSigner: false, isWritable: true },
                { pubkey: feeInEsc, isSigner: false, isWritable: true },
                { pubkey: feeOutEsc, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("create_plan", {
                nonce: new BN(feeNonce.toString()),
                side: 0,
                total_in: new BN("200000000"),
                fills_total: 2,
                interval_secs: new BN(60),
                start_at: new BN(feeNow.toString()),
                max_cost_bps: 300,
                limit_num: new BN(0),
                limit_den: new BN(0),
              }),
            }),
          ],
          [owner]
        ),
        "dca_open_for_fee_lock"
      );

      assertTxFail(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("init_config", {
                keeper: keeper.publicKey,
                treasury: treasury.publicKey,
                paused: false,
                min_interval_secs: new BN(10),
                max_duration_secs: new BN(86_400),
                keeper_fee_lamports: new BN(600_000),
                protocol_fee_bps: 5,
                min_fill_lamports: new BN(10_000_000),
                max_fill_lamports: new BN("50000000000"),
                max_plan_lamports: new BN("100000000000"),
                max_owner_lamports: new BN("200000000000"),
                max_total_lamports: new BN("1000000000000"),
              }),
            }),
          ],
          [admin]
        ),
        "dca_fee_change_blocked_while_open",
        /PositionsOpenCannotChangeFee|6027|0x178b/i
      );

      // Non-fee param change with open plan still succeeds
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("init_config", {
                keeper: keeper.publicKey,
                treasury: treasury.publicKey,
                paused: true,
                min_interval_secs: new BN(10),
                max_duration_secs: new BN(86_400),
                keeper_fee_lamports: new BN(500_000),
                protocol_fee_bps: 5,
                min_fill_lamports: new BN(10_000_000),
                max_fill_lamports: new BN("50000000000"),
                max_plan_lamports: new BN("100000000000"),
                max_owner_lamports: new BN("200000000000"),
                max_total_lamports: new BN("1000000000000"),
              }),
            }),
          ],
          [admin]
        ),
        "dca_non_fee_param_change_allowed_while_open"
      );

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: owner.publicKey, isSigner: false, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: feePlan, isSigner: false, isWritable: true },
                { pubkey: feeAuth, isSigner: false, isWritable: true },
                { pubkey: feeInEsc, isSigner: false, isWritable: true },
                { pubkey: feeOutEsc, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerBase, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("close_plan", {}),
            }),
          ],
          [owner]
        ),
        "dca_close_unblocks_fee_change"
      );

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: DCA_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: dcaCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: dcaIxCoder.encode("init_config", {
                keeper: keeper.publicKey,
                treasury: treasury.publicKey,
                paused: false,
                min_interval_secs: new BN(10),
                max_duration_secs: new BN(86_400),
                keeper_fee_lamports: new BN(600_000),
                protocol_fee_bps: 5,
                min_fill_lamports: new BN(10_000_000),
                max_fill_lamports: new BN("50000000000"),
                max_plan_lamports: new BN("100000000000"),
                max_owner_lamports: new BN("200000000000"),
                max_total_lamports: new BN("1000000000000"),
              }),
            }),
          ],
          [admin]
        ),
        "dca_fee_change_succeeds_after_close"
      );
    });

    it("juice_band: PositionsOpenCannotChangeFee blocks fee change while open and allows after close", async () => {
      const svm = setupSvm([
        [AMM_PROGRAM_ID, "juice_amm"],
        [BAND_PROGRAM_ID, "juice_band"],
      ]);
      const admin = Keypair.generate();
      const treasury = Keypair.generate();
      const keeper = Keypair.generate();
      const owner = Keypair.generate();
      for (const kp of [admin, treasury, keeper, owner]) {
        svm.airdrop(kp.publicKey, 20_000_000_000n);
      }

      const baseMint = createMintInSvm(svm, admin, admin.publicKey, 6);
      const quoteMint = createMintInSvm(svm, admin, admin.publicKey, 9);
      const ammCfg = pda([Buffer.from("global_config")], AMM_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: treasury.publicKey, isSigner: false, isWritable: false },
                { pubkey: ammCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("initialize_config", {
                lp_fee_bps: 20,
                protocol_fee_bps: 5,
                creator_fee_bps: 5,
              }),
            }),
          ],
          [admin]
        ),
        "band_fee_amm_cfg"
      );

      const pool = pda(
        [Buffer.from("pool"), u16Le(0), admin.publicKey.toBuffer(), baseMint.toBuffer(), quoteMint.toBuffer()],
        AMM_PROGRAM_ID
      );
      const lpMint = pda([Buffer.from("pool_lp_mint"), pool.toBuffer()], AMM_PROGRAM_ID);
      const adminBase = createAtaAndMint(svm, admin, baseMint, admin.publicKey, admin, 10_000_000_000n);
      const adminQuote = createAtaAndMint(svm, admin, quoteMint, admin.publicKey, admin, 10_000_000_000n);
      const adminLp = getAssociatedTokenAddressSync(lpMint, admin.publicKey, false);
      const poolBase = getAssociatedTokenAddressSync(baseMint, pool, true);
      const poolQuote = getAssociatedTokenAddressSync(quoteMint, pool, true);
      const poolLp = getAssociatedTokenAddressSync(lpMint, pool, true);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: AMM_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: true },
                { pubkey: lpMint, isSigner: false, isWritable: true },
                { pubkey: poolBase, isSigner: false, isWritable: true },
                { pubkey: poolQuote, isSigner: false, isWritable: true },
                { pubkey: poolLp, isSigner: false, isWritable: true },
                { pubkey: adminBase, isSigner: false, isWritable: true },
                { pubkey: adminQuote, isSigner: false, isWritable: true },
                { pubkey: adminLp, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: ammIxCoder.encode("create_pool", {
                index: 0,
                base_amount_in: new BN("5000000000"),
                quote_amount_in: new BN("5000000000"),
              }),
            }),
          ],
          [admin]
        ),
        "band_fee_pool"
      );

      const bandCfg = pda([Buffer.from("band_config")], BAND_PROGRAM_ID);
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: BAND_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: bandCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: bandIxCoder.encode("init_config", {
                keeper: keeper.publicKey,
                treasury: treasury.publicKey,
                paused: false,
                min_position_lamports: new BN(100_000_000),
                max_position_lamports: new BN("100000000000"),
                max_owner_lamports: new BN("500000000000"),
                max_total_lamports: new BN("1000000000000"),
                min_real_quote: new BN(1_000_000_000),
                min_gap_secs: new BN(1),
                max_lifetime_secs: new BN(7 * 86_400),
                fee_entry_lamports: new BN(1_000_000),
                fee_exit_lamports: new BN(1_000_000),
                close_reward_lamports: new BN(500_000),
                protocol_fee_bps: 5,
              }),
            }),
          ],
          [admin]
        ),
        "band_fee_init_cfg"
      );

      const ownerQuote = createAtaAndMint(svm, admin, quoteMint, owner.publicKey, admin, 2_000_000_000n);
      const ownerBase = createAtaAndMint(svm, admin, baseMint, owner.publicKey, admin, 0n);
      const ownerLp = createAtaAndMint(svm, admin, lpMint, owner.publicKey, admin, 0n);
      const pos = pda([Buffer.from("band"), owner.publicKey.toBuffer(), u64Le(1n)], BAND_PROGRAM_ID);
      const auth = pda([Buffer.from("auth"), pos.toBuffer()], BAND_PROGRAM_ID);
      const baseEsc = pda([Buffer.from("base"), pos.toBuffer()], BAND_PROGRAM_ID);
      const quoteEsc = pda([Buffer.from("quote"), pos.toBuffer()], BAND_PROGRAM_ID);
      const lpEsc = pda([Buffer.from("lp"), pos.toBuffer()], BAND_PROGRAM_ID);
      const ownerStats = pda([Buffer.from("owner"), owner.publicKey.toBuffer()], BAND_PROGRAM_ID);

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: BAND_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: bandCfg, isSigner: false, isWritable: true },
                { pubkey: ammCfg, isSigner: false, isWritable: false },
                { pubkey: pool, isSigner: false, isWritable: false },
                { pubkey: baseMint, isSigner: false, isWritable: false },
                { pubkey: quoteMint, isSigner: false, isWritable: false },
                { pubkey: lpMint, isSigner: false, isWritable: false },
                { pubkey: pos, isSigner: false, isWritable: true },
                { pubkey: auth, isSigner: false, isWritable: true },
                { pubkey: baseEsc, isSigner: false, isWritable: true },
                { pubkey: quoteEsc, isSigner: false, isWritable: true },
                { pubkey: lpEsc, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: bandIxCoder.encode("create_position", {
                nonce: new BN(1),
                deposit_lamports: new BN(500_000_000),
                cycles: 2,
                lower_bps: 1000,
                upper_bps: 1000,
                hysteresis_bps: 200,
                trailing: false,
                withdraw_bps: 10_000,
                wait_mode: 0,
                min_gap_secs: new BN(1),
                max_reentries_per_day: 3,
                max_cost_bps: 250,
                lifetime_secs: new BN(86_400),
                centre_base: new BN(0),
                centre_quote: new BN(0),
              }),
            }),
          ],
          [owner]
        ),
        "band_open_for_fee_lock"
      );

      assertTxFail(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: BAND_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: bandCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: bandIxCoder.encode("init_config", {
                keeper: keeper.publicKey,
                treasury: treasury.publicKey,
                paused: false,
                min_position_lamports: new BN(100_000_000),
                max_position_lamports: new BN("100000000000"),
                max_owner_lamports: new BN("500000000000"),
                max_total_lamports: new BN("1000000000000"),
                min_real_quote: new BN(1_000_000_000),
                min_gap_secs: new BN(1),
                max_lifetime_secs: new BN(7 * 86_400),
                fee_entry_lamports: new BN(2_000_000),
                fee_exit_lamports: new BN(1_000_000),
                close_reward_lamports: new BN(500_000),
                protocol_fee_bps: 5,
              }),
            }),
          ],
          [admin]
        ),
        "band_fee_change_blocked_while_open",
        /PositionsOpenCannotChangeFee|6030|0x178e/i
      );

      // Non-fee param change with open position still succeeds
      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: BAND_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: bandCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: bandIxCoder.encode("init_config", {
                keeper: keeper.publicKey,
                treasury: treasury.publicKey,
                paused: true,
                min_position_lamports: new BN(100_000_000),
                max_position_lamports: new BN("100000000000"),
                max_owner_lamports: new BN("500000000000"),
                max_total_lamports: new BN("1000000000000"),
                min_real_quote: new BN(1_000_000_000),
                min_gap_secs: new BN(2),
                max_lifetime_secs: new BN(7 * 86_400),
                fee_entry_lamports: new BN(1_000_000),
                fee_exit_lamports: new BN(1_000_000),
                close_reward_lamports: new BN(500_000),
                protocol_fee_bps: 5,
              }),
            }),
          ],
          [admin]
        ),
        "band_non_fee_param_change_allowed_while_open"
      );

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: BAND_PROGRAM_ID,
              keys: [
                { pubkey: owner.publicKey, isSigner: true, isWritable: true },
                { pubkey: owner.publicKey, isSigner: false, isWritable: true },
                { pubkey: keeper.publicKey, isSigner: false, isWritable: true },
                { pubkey: bandCfg, isSigner: false, isWritable: true },
                { pubkey: pos, isSigner: false, isWritable: true },
                { pubkey: auth, isSigner: false, isWritable: true },
                { pubkey: baseEsc, isSigner: false, isWritable: true },
                { pubkey: quoteEsc, isSigner: false, isWritable: true },
                { pubkey: lpEsc, isSigner: false, isWritable: true },
                { pubkey: ownerBase, isSigner: false, isWritable: true },
                { pubkey: ownerQuote, isSigner: false, isWritable: true },
                { pubkey: ownerLp, isSigner: false, isWritable: true },
                { pubkey: ownerStats, isSigner: false, isWritable: true },
                { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: bandIxCoder.encode("close", {}),
            }),
          ],
          [owner]
        ),
        "band_close_unblocks_fee_change"
      );

      assertTxOk(
        sendTx(
          svm,
          [
            new TransactionInstruction({
              programId: BAND_PROGRAM_ID,
              keys: [
                { pubkey: admin.publicKey, isSigner: true, isWritable: true },
                { pubkey: bandCfg, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: bandIxCoder.encode("init_config", {
                keeper: keeper.publicKey,
                treasury: treasury.publicKey,
                paused: false,
                min_position_lamports: new BN(100_000_000),
                max_position_lamports: new BN("100000000000"),
                max_owner_lamports: new BN("500000000000"),
                max_total_lamports: new BN("1000000000000"),
                min_real_quote: new BN(1_000_000_000),
                min_gap_secs: new BN(1),
                max_lifetime_secs: new BN(7 * 86_400),
                fee_entry_lamports: new BN(2_000_000),
                fee_exit_lamports: new BN(1_000_000),
                close_reward_lamports: new BN(500_000),
                protocol_fee_bps: 5,
              }),
            }),
          ],
          [admin]
        ),
        "band_fee_change_succeeds_after_close"
      );
    });
  });
});
