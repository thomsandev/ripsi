// Adapter exposing the litesvm 0.x (web3.js PublicKey/Transaction) API on top of litesvm 1.x,
// which takes @solana/kit addresses/transactions. litesvm 1.x is needed to load sBPF v3 programs.
import path from "path";
import { LiteSVM as KitLiteSVM, FailedTransactionMetadata, TransactionMetadata, Clock } from "litesvm";
import { PublicKey, Transaction } from "@solana/web3.js";

// @solana/kit is a litesvm dependency, not a direct one; resolve it from litesvm's location.
const kitPath = require.resolve("@solana/kit", { paths: [path.dirname(require.resolve("litesvm"))] });
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { getTransactionDecoder } = require(kitPath);

export { FailedTransactionMetadata, TransactionMetadata, Clock };

export interface AccountInfoBytes {
  data: Uint8Array;
  owner: PublicKey;
  lamports: number;
  executable: boolean;
  rentEpoch: number;
}

export class LiteSVM {
  readonly inner = new KitLiteSVM();

  addProgramFromFile(programId: PublicKey, file: string): void {
    this.inner.addProgramFromFile(programId.toBase58() as any, file);
  }
  airdrop(address: PublicKey, lamports: bigint) {
    return this.inner.airdrop(address.toBase58() as any, lamports as any);
  }
  getAccount(address: PublicKey): AccountInfoBytes | null {
    const acc: any = this.inner.getAccount(address.toBase58() as any);
    if (!acc.exists) return null;
    return {
      data: Uint8Array.from(acc.data),
      owner: new PublicKey(acc.programAddress),
      lamports: Number(acc.lamports),
      executable: acc.executable,
      rentEpoch: 0,
    };
  }
  getBalance(address: PublicKey): bigint | null {
    const b = this.inner.getBalance(address.toBase58() as any);
    return b === null ? null : BigInt(b);
  }
  minimumBalanceForRentExemption(dataLen: bigint): bigint {
    return BigInt(this.inner.minimumBalanceForRentExemption(dataLen) as any);
  }
  latestBlockhash(): string {
    return this.inner.latestBlockhash();
  }
  expireBlockhash(): void {
    this.inner.expireBlockhash();
  }
  getClock(): Clock {
    return this.inner.getClock();
  }
  setClock(clock: Clock): void {
    this.inner.setClock(clock);
  }
  sendTransaction(tx: Transaction): TransactionMetadata | FailedTransactionMetadata {
    const kitTx = getTransactionDecoder().decode(tx.serialize());
    return this.inner.sendTransaction(kitTx);
  }
}
