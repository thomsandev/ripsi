import { NavLink } from 'react-router-dom';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { Menu, X } from 'lucide-react';
import { useState } from 'react';

const NAV_ITEMS = [
  { to: '/', label: 'Pools', end: true },
  { to: '/create', label: 'Create' },
  { to: '/locks', label: 'Locks' },
  { to: '/staking', label: 'Staking' },
  { to: '/simulator', label: 'Simulator' },
];

export function Header({ streamLive }: { streamLive: boolean }) {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--line)] bg-[var(--ink-0)]/95 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-4 px-4 sm:px-6">
        <NavLink to="/" className="flex items-center gap-2.5 text-[var(--text-1)] no-underline">
          <svg
            width="24"
            height="24"
            viewBox="0 0 32 32"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
          >
            <rect width="32" height="32" rx="8" fill="#161015" stroke="#2c2228" />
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
          <span className="text-base font-extrabold tracking-tight">Juice</span>
        </NavLink>

        <nav className="hidden md:flex items-center gap-1 ml-2" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `relative px-3 py-2 text-sm font-semibold transition-colors rounded-md ${
                  isActive
                    ? 'text-[var(--text-1)] bg-[var(--ink-2)]'
                    : 'text-[var(--text-3)] hover:text-[var(--text-2)]'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  {item.label}
                  {isActive && (
                    <span className="absolute inset-x-2 -bottom-[9px] h-[2px] rounded-t bg-[var(--brand)]" />
                  )}
                </>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2.5">
          <div
            className="hidden sm:inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--ink-1)] px-2.5 py-1 text-xs font-semibold text-[var(--text-2)]"
            title={streamLive ? 'Live SSE stream connected' : 'API polling / standby'}
          >
            <span
              className={
                streamLive
                  ? 'live-dot'
                  : 'h-[7px] w-[7px] rounded-full bg-[var(--warn)] inline-block'
              }
              aria-hidden="true"
            />
            <span>Devnet</span>
          </div>

          <WalletMultiButton />

          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            aria-label="Toggle navigation menu"
            className="md:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--ink-1)] text-[var(--text-2)] hover:text-[var(--text-1)]"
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
                `px-3 py-2 rounded-md text-sm font-semibold ${
                  isActive
                    ? 'bg-[var(--brand-wash)] text-[var(--brand)]'
                    : 'text-[var(--text-2)] hover:bg-[var(--ink-2)]'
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
