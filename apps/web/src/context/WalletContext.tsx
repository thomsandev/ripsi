import React, { useMemo } from 'react';
import type { Adapter } from '@solana/wallet-adapter-base';
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react';
import { WalletModalProvider } from '@solana/wallet-adapter-react-ui';
import { SOLANA_RPC_URL } from '../lib/config';

export function SolanaWalletProvider({ children }: { children: React.ReactNode }) {
  // Wallet Standard auto-detects Phantom, Solflare, Backpack, and other compliant wallets
  // without bundling legacy adapter packages or WalletConnect/Reown dependencies.
  const wallets = useMemo<Adapter[]>(() => [], []);

  return (
    <ConnectionProvider endpoint={SOLANA_RPC_URL} config={{ commitment: 'confirmed' }}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
