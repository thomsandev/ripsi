import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SolanaWalletProvider } from './context/WalletContext';
import { ToastProvider } from './context/ToastContext';
import { Header } from './components/Header';
import { subscribeStream } from './lib/api';
import { PoolExplorerPage } from './pages/PoolExplorerPage';
import { PoolDetailPage } from './pages/PoolDetailPage';
import { CreatePoolPage } from './pages/CreatePoolPage';
import { LocksPage } from './pages/LocksPage';
import { StakingPage } from './pages/StakingPage';
import { SimulatorPage } from './pages/SimulatorPage';
import { BoostsPage } from './pages/BoostsPage';
import { WalletHistoryPage } from './pages/WalletHistoryPage';
import { DocsPage } from './pages/DocsPage';

function AppShell() {
  const [streamLive, setStreamLive] = useState(false);
  const [lastStreamTick, setLastStreamTick] = useState(0);

  useEffect(() => {
    return subscribeStream({
      onStatus: setStreamLive,
      onEvent: (ev) => {
        if (ev === 'stats' || ev === 'pool.new' || ev === 'metrics' || ev === 'trade') {
          setLastStreamTick((t) => t + 1);
        }
      },
    });
  }, []);

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--ink-0)] text-[var(--text-1)]">
      <Header streamLive={streamLive} />
      <main className="flex-1">
        <Routes>
          <Route path="/" element={<PoolExplorerPage lastStreamTick={lastStreamTick} />} />
          <Route path="/pool/:id" element={<PoolDetailPage lastStreamTick={lastStreamTick} />} />
          <Route path="/create" element={<CreatePoolPage />} />
          <Route path="/locks" element={<LocksPage lastStreamTick={lastStreamTick} />} />
          <Route path="/staking" element={<StakingPage lastStreamTick={lastStreamTick} />} />
          <Route path="/boosts" element={<BoostsPage lastStreamTick={lastStreamTick} />} />
          <Route path="/history" element={<WalletHistoryPage lastStreamTick={lastStreamTick} />} />
          <Route path="/docs" element={<DocsPage />} />
          <Route path="/simulator" element={<SimulatorPage />} />
          <Route path="/simulator/:id" element={<SimulatorPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}

export function App() {
  return (
    <SolanaWalletProvider>
      <ToastProvider>
        <BrowserRouter>
          <AppShell />
        </BrowserRouter>
      </ToastProvider>
    </SolanaWalletProvider>
  );
}

export default App;
