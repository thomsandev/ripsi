import type { ReactNode } from 'react';

export type BadgeVariant =
  | 'verified'
  | 'canonical'
  | 'tier-0'
  | 'tier-1'
  | 'tier-2'
  | 'tier-3'
  | 'tier-4'
  | 'tier-5'
  | 'live'
  | 'offline'
  | 'neutral';

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  verified: 'border-[var(--brand-line)] bg-[var(--brand-wash)] text-[var(--brand)]',
  canonical: 'border-[#8fb8ff]/35 bg-[#8fb8ff]/10 text-[#8fb8ff]',
  'tier-0': 'border-[var(--line-strong)] bg-[var(--ink-2)] text-[var(--text-2)]',
  'tier-1': 'border-[#8fb8ff]/35 bg-[#8fb8ff]/10 text-[#8fb8ff]',
  'tier-2': 'border-[#56d4dd]/35 bg-[#56d4dd]/10 text-[#56d4dd]',
  'tier-3': 'border-[#b692f6]/35 bg-[#b692f6]/10 text-[#b692f6]',
  'tier-4': 'border-[var(--brand-line)] bg-[var(--brand-wash)] text-[var(--brand)]',
  'tier-5': 'border-[#ffb547]/45 bg-[#ffb547]/15 text-[#ffb547]',
  live: 'border-[var(--brand-line)] bg-[var(--brand-wash)] text-[var(--brand)]',
  offline: 'border-[var(--line-strong)] bg-[var(--ink-2)] text-[var(--text-3)]',
  neutral: 'border-[var(--line)] bg-[var(--ink-2)] text-[var(--text-2)]',
};

export function Badge({
  variant = 'neutral',
  children,
  className = '',
}: {
  variant?: BadgeVariant;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider leading-none ${VARIANT_CLASSES[variant]} ${className}`}
    >
      {children}
    </span>
  );
}
