import { Suspense, lazy, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SolanaWalletProvider } from './context/WalletContext';
import { ToastProvider } from './context/ToastContext';
import { Header } from './components/Header';
import { subscribeStream } from './lib/api';
import { PoolExplorerPage } from './pages/PoolExplorerPage';

// Landing page stays in the main bundle; everything else loads on first visit.
const PoolDetailPage = lazy(() => import('./pages/PoolDetailPage').then((m) => ({ default: m.PoolDetailPage })));
const CreatePoolPage = lazy(() => import('./pages/CreatePoolPage').then((m) => ({ default: m.CreatePoolPage })));
const LocksPage = lazy(() => import('./pages/LocksPage').then((m) => ({ default: m.LocksPage })));
const StakingPage = lazy(() => import('./pages/StakingPage').then((m) => ({ default: m.StakingPage })));
const SimulatorPage = lazy(() => import('./pages/SimulatorPage').then((m) => ({ default: m.SimulatorPage })));
const BoostsPage = lazy(() => import('./pages/BoostsPage').then((m) => ({ default: m.BoostsPage })));
const WalletHistoryPage = lazy(() => import('./pages/WalletHistoryPage').then((m) => ({ default: m.WalletHistoryPage })));
const DocsPage = lazy(() => import('./pages/DocsPage').then((m) => ({ default: m.DocsPage })));

function PageFallback() {
  return <div className="p-8 text-center text-sm text-[var(--text-2)]">Loading…</div>;
}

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
        <Suspense fallback={<PageFallback />}>
        <Routes>
          <Route path="/" element={<PoolExplorerPage lastStreamTick={lastStreamTick} />} />
          <Route path="/pool/:id" element={<PoolDetailPage lastStreamTick={lastStreamTick} />} />
          <Route path="/create" element={<CreatePoolPage />} />
          <Route path="/locks" element={<LocksPage lastStreamTick={lastStreamTick} />} />
          <Route path="/staking" element={<StakingPage lastStreamTick={lastStreamTick} />} />
          <Route path="/boosts" element={<BoostsPage lastStreamTick={lastStreamTick} />} />
          <Route path="/history" element={<WalletHistoryPage lastStreamTick={lastStreamTick} />} />
          <Route path="/docs/*" element={<DocsPage />} />
          <Route path="/simulator" element={<SimulatorPage />} />
          <Route path="/simulator/:id" element={<SimulatorPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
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
