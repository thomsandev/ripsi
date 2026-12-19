import { Connection, type Commitment, type PublicKey } from '@solana/web3.js';

export interface RpcProgramAccount {
  pubkey: PublicKey;
  account: {
    data: Buffer | Uint8Array;
    executable?: boolean;
    lamports?: number;
    owner?: PublicKey;
  };
}

export interface RpcConfirmedSignatureInfo {
  signature: string;
  slot: number;
  err: unknown | null;
  blockTime?: number | null;
}

export interface RpcTransactionInfo {
  slot: number;
  blockTime?: number | null;
  meta?: {
    err?: unknown | null;
    logMessages?: string[] | null;
  } | null;
}

export interface RpcAccountInfo {
  data: Buffer | Uint8Array;
}

export interface RpcClient {
  getSlot(commitment?: Commitment): Promise<number>;
  getProgramAccounts(
    programId: PublicKey,
    config?: { commitment?: Commitment; encoding?: string },
  ): Promise<readonly RpcProgramAccount[]>;
  getSignaturesForAddress(
    address: PublicKey,
    options?: { limit?: number; until?: string; before?: string },
    commitment?: Commitment,
  ): Promise<readonly RpcConfirmedSignatureInfo[]>;
  getTransaction?(
    signature: string,
    config?: { commitment?: 'confirmed' | 'finalized'; maxSupportedTransactionVersion?: number },
  ): Promise<RpcTransactionInfo | null>;
  getParsedTransaction?(
    signature: string,
    config?: { commitment?: 'confirmed' | 'finalized'; maxSupportedTransactionVersion?: number },
  ): Promise<RpcTransactionInfo | null>;
  getAccountInfo?(publicKey: PublicKey, commitment?: Commitment): Promise<RpcAccountInfo | null>;
}

export function createConnectionRpcClient(
  rpcUrl: string,
  commitment: Commitment = 'confirmed',
): RpcClient {
  const connection = new Connection(rpcUrl, commitment);
  return {
    getSlot: (c = commitment) => connection.getSlot(c),
    getProgramAccounts: (programId, config) =>
      connection.getProgramAccounts(programId, {
        commitment: config?.commitment ?? commitment,
      }),
    getSignaturesForAddress: (address, options, c = commitment) =>
      connection.getSignaturesForAddress(
        address,
        options,
        c === 'finalized' ? 'finalized' : 'confirmed',
      ),
    getTransaction: (signature, config) =>
      connection.getTransaction(signature, {
        commitment: config?.commitment ?? 'confirmed',
        maxSupportedTransactionVersion: config?.maxSupportedTransactionVersion ?? 0,
      }),
    getParsedTransaction: (signature, config) =>
      connection.getParsedTransaction(signature, {
        commitment: config?.commitment ?? 'confirmed',
        maxSupportedTransactionVersion: config?.maxSupportedTransactionVersion ?? 0,
      }),
    getAccountInfo: (publicKey, c = commitment) => connection.getAccountInfo(publicKey, c),
  };
}
