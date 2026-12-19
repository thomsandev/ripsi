export const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:8787').replace(/\/+$/, '');
export const SOLANA_RPC_URL =
  import.meta.env.VITE_SOLANA_RPC_URL || 'https://api.devnet.solana.com';
export const SOLANA_CLUSTER = 'devnet' as const;

export function explorerAddressUrl(address: string): string {
  return `https://solscan.io/account/${address}?cluster=devnet`;
}

export function explorerTokenUrl(mint: string): string {
  return `https://solscan.io/token/${mint}?cluster=devnet`;
}

export function explorerTxUrl(signature: string): string {
  return `https://solscan.io/tx/${signature}?cluster=devnet`;
}
