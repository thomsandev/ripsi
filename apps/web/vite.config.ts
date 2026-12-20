import path from 'node:path';
import { createRequire } from 'node:module';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const require = createRequire(import.meta.url);
const web3PkgDir = require.resolve('@solana/web3.js');
const web3Require = createRequire(web3PkgDir);
const bufferDir = path.dirname(web3Require.resolve('buffer/package.json'));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    global: 'globalThis',
  },
  resolve: {
    alias: {
      buffer: bufferDir,
      'node:buffer': bufferDir,
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        // Split heavy, rarely-changing vendor code so it caches across deploys.
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          solana: ['@solana/web3.js', '@solana/spl-token'],
          wallet: [
            '@solana/wallet-adapter-base',
            '@solana/wallet-adapter-react',
            '@solana/wallet-adapter-react-ui',
          ],
        },
      },
    },
  },
});
