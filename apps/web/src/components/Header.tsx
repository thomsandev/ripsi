import { NavLink } from 'react-router-dom';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import { useWalletModal } from '@solana/wallet-adapter-react-ui';
import { LAMPORTS_PER_SOL } from '@solana/web3.js';
import { ChevronDown, Copy, LogOut, Menu, RefreshCw, Wallet, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getStats } from '../lib/api';
import { shortenAddress } from '../lib/format';

const NAV_ITEMS = [
  { to: '/', label: 'Pools', end: true },
  { to: '/create', label: 'Create' },
  { to: '/locks', label: 'Locks' },
  { to: '/staking', label: 'Staking' },
  { to: '/boosts', label: 'Boosts' },
  { to: '/simulator', label: 'Simulator' },
  { to: '/history', label: 'History' },
  { to: '/docs', label: 'Docs' },
];

export function Header({ streamLive }: { streamLive: boolean }) {
  const { connection } = useConnection();
  const { publicKey, connected, disconnect } = useWallet();
  const { setVisible } = useWalletModal();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [solPrice, setSolPrice] = useState<number | null>(null);
  const [prevSolPrice, setPrevSolPrice] = useState<number | null>(null);
  const [solBalance, setSolBalance] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    const loadPrice = async () => {
      try {
        const s = await getStats();
        if (!active) return;
        setSolPrice((prev) => {
          if (prev != null && s.solUsd !== prev) setPrevSolPrice(prev);
          return s.solUsd;
        });
      } catch {
        // ignore transient API failure
      }
    };
    loadPrice();
    const id = window.setInterval(loadPrice, 15000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!connected || !publicKey) {
      setSolBalance(null);
      return;
    }
    const fetchBal = async () => {
      try {
        const lamports = await connection.getBalance(publicKey, 'confirmed');
        if (active) setSolBalance(lamports / LAMPORTS_PER_SOL);
      } catch {
        // ignore
      }
    };
    fetchBal();
    const id = window.setInterval(fetchBal, 15000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [connection, connected, publicKey]);

  useEffect(() => {
    if (!walletMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setWalletMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [walletMenuOpen]);

  const priceUp = prevSolPrice == null || solPrice == null ? true : solPrice >= prevSolPrice;

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--line)] bg-[var(--ink-0)]">
      <div className="mx-auto flex h-12 max-w-[1600px] items-center gap-4 px-4">
        <div className="flex items-center gap-3">
          <NavLink to="/" className="flex items-center gap-2 text-[var(--text-1)] no-underline">
            <svg
              width="22"
              height="22"
              viewBox="0 0 32 32"
              fill="none"
              aria-hidden="true"
              className="shrink-0"
            >
              <rect width="32" height="32" rx="6" fill="#161015" stroke="#2c2228" />
              <path
                d="M16 5.5c4.3 5.7 7.2 9.8 7.2 13.7a7.2 7.2 0 1 1-14.4 0c0-3.9 2.9-8 7.2-13.7Z"
                fill="#4de8ac"
              />
              <path
                d="M13.5 19.5c.3 1.9 1.7 3.1 3.5 3.3"
                stroke="#06231a"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
            <span className="text-sm font-extrabold tracking-tight">RIPSI</span>
          </NavLink>

          <div className="hidden sm:flex items-center gap-1.5 border-l border-[var(--line)] pl-3 text-xs">
            <span className="uppercase tracking-widest text-[10px] font-semibold text-[var(--text-3)]">
              SOL
            </span>
            <span
              className={`font-num font-semibold ${
                priceUp ? 'text-[var(--up)]' : 'text-[var(--down)]'
              }`}
            >
              {solPrice != null ? `$${solPrice.toFixed(2)}` : '—'}
            </span>
          </div>
        </div>

        <nav className="hidden md:flex items-center gap-1 ml-2 h-full" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `h-full inline-flex items-center px-3 text-xs font-semibold uppercase tracking-wider border-b-2 transition-colors ${
                  isActive
                    ? 'border-[var(--brand)] text-[var(--text-1)]'
                    : 'border-transparent text-[var(--text-3)] hover:text-[var(--text-2)]'
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <div
            className="hidden sm:inline-flex items-center gap-1.5 rounded border border-[var(--line)] bg-[var(--ink-1)] px-2 py-1 text-[11px] font-semibold text-[var(--text-2)]"
            title={streamLive ? 'Live SSE stream connected' : 'Stream offline'}
          >
            <span
              className={
                streamLive
                  ? 'live-dot'
                  : 'h-[7px] w-[7px] rounded-full bg-[var(--text-3)] inline-block'
              }
              aria-hidden="true"
            />
            <span className="font-num">{streamLive ? 'LIVE' : 'OFFLINE'}</span>
          </div>

          {!connected || !publicKey ? (
            <button
              type="button"
              onClick={() => setVisible(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded bg-[var(--brand)] px-3 text-xs font-bold text-[var(--on-brand)] hover:bg-[var(--brand-hi)] transition-colors cursor-pointer"
            >
              <Wallet className="h-3.5 w-3.5" />
              <span>Connect Wallet</span>
            </button>
          ) : (
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setWalletMenuOpen((v) => !v)}
                className="inline-flex h-8 items-center gap-2 rounded border border-[var(--line-strong)] bg-[var(--ink-1)] px-2.5 text-xs font-semibold text-[var(--text-1)] hover:border-[var(--brand-line)] transition-colors cursor-pointer"
              >
                <span className="h-2 w-2 rounded-full bg-[var(--brand)]" aria-hidden="true" />
                <span className="font-num">{shortenAddress(publicKey.toBase58(), 4, 4)}</span>
                {solBalance != null && (
                  <span className="hidden sm:inline font-num text-[var(--text-2)] border-l border-[var(--line)] pl-2">
                    {solBalance.toFixed(2)} SOL
                  </span>
                )}
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-3)]" />
              </button>

              {walletMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-48 rounded-md border border-[var(--line-strong)] bg-[var(--ink-1)] py-1 shadow-xl z-40">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(publicKey.toBase58()).catch(() => {});
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1200);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-[var(--text-2)] hover:bg-[var(--ink-2)] hover:text-[var(--text-1)] cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>{copied ? 'Copied' : 'Copy Address'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setWalletMenuOpen(false);
                      setVisible(true);
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-[var(--text-2)] hover:bg-[var(--ink-2)] hover:text-[var(--text-1)] cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Switch Wallet</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setWalletMenuOpen(false);
                      void disconnect();
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-[var(--down)] hover:bg-[var(--ink-2)] cursor-pointer"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Disconnect</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            aria-label="Toggle navigation menu"
            className="md:hidden inline-flex h-8 w-8 items-center justify-center rounded border border-[var(--line)] bg-[var(--ink-1)] text-[var(--text-2)] hover:text-[var(--text-1)]"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <nav
          className="md:hidden border-t border-[var(--line)] bg-[var(--ink-1)] px-4 py-2 flex flex-col gap-1"
          aria-label="Mobile navigation"
        >
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) =>
                `px-3 py-1.5 text-xs font-semibold uppercase tracking-wider border-l-2 ${
                  isActive
                    ? 'border-[var(--brand)] text-[var(--text-1)]'
                    : 'border-transparent text-[var(--text-3)]'
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      )}
    </header>
  );
}
