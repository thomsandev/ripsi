import type { ReactNode } from 'react';

export type EmptyKind = 'no-pools' | 'no-locks' | 'not-connected' | 'no-trades' | 'no-positions';

export function EmptyState({
  kind = 'no-pools',
  title,
  description,
  action,
}: {
  kind?: EmptyKind;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="surface-card px-6 py-8 flex flex-col items-center justify-center text-center">
      <div className="mb-3 h-10 w-10 rounded-md border border-[var(--line-strong)] bg-[var(--ink-2)] grid place-items-center text-[var(--text-3)]">
        {kind === 'no-locks' && (
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
            <rect x="4" y="11" width="16" height="9" rx="2" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </svg>
        )}
        {kind === 'not-connected' && (
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
            <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2" />
            <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" />
          </svg>
        )}
        {(kind === 'no-pools' || kind === 'no-trades' || kind === 'no-positions') && (
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
            <path d="M3 3v18h18" />
            <path d="M7 15l4-4 4 3 5-6" />
          </svg>
        )}
      </div>
      <div className="text-sm font-semibold text-[var(--text-1)]">{title}</div>
      {description && (
        <p className="mt-1 max-w-md text-xs text-[var(--text-3)]">{description}</p>
      )}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
