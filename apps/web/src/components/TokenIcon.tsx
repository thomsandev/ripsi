const PALETTE = [
  '#4de8ac',
  '#ffb547',
  '#8fb8ff',
  '#ff5c7a',
  '#b692f6',
  '#56d4dd',
  '#f97316',
  '#a3e635',
];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function TokenIcon({
  symbol,
  mint,
  size = 32,
}: {
  symbol: string;
  mint?: string;
  size?: number;
}) {
  const color = PALETTE[hashString(mint || symbol || 'J') % PALETTE.length];
  const label = (symbol || '?').replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || '??';

  return (
    <span
      className="inline-grid place-items-center rounded-lg font-bold select-none shrink-0 text-[#120c10]"
      style={{
        width: size,
        height: size,
        backgroundColor: color,
        fontSize: Math.max(10, Math.round(size * 0.36)),
        boxShadow: 'inset 0 0 0 1px rgb(0 0 0 / 0.2)',
      }}
      aria-hidden="true"
    >
      {label}
    </span>
  );
}

export function SolBadgeIcon({ size = 16 }: { size?: number }) {
  return (
    <span
      className="inline-grid place-items-center rounded bg-[#120e16] text-[var(--text-1)] shrink-0"
      style={{
        width: size,
        height: size,
        boxShadow: '0 0 0 2px var(--ink-1)',
      }}
      aria-hidden="true"
    >
      <svg width={size * 0.65} height={size * 0.65} viewBox="0 0 16 16" fill="none">
        <path d="M3 4.5h9l-1.5 1.8H1.5L3 4.5Z" fill="#4de8ac" />
        <path d="M1.5 7.2h9L12 9H3L1.5 7.2Z" fill="#8fb8ff" />
        <path d="M3 9.9h9l-1.5 1.8H1.5L3 9.9Z" fill="#c084fc" />
      </svg>
    </span>
  );
}

export function PairIcons({
  baseSymbol,
  baseMint,
  quoteSymbol = 'SOL',
  size = 34,
}: {
  baseSymbol: string;
  baseMint?: string;
  quoteSymbol?: string;
  size?: number;
}) {
  const badgeSize = Math.max(14, Math.round(size * 0.45));
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <TokenIcon symbol={baseSymbol} mint={baseMint} size={size} />
      {quoteSymbol === 'SOL' || quoteSymbol === 'WSOL' ? (
        <span className="absolute -bottom-0.5 -right-1">
          <SolBadgeIcon size={badgeSize} />
        </span>
      ) : (
        <span className="absolute -bottom-0.5 -right-1 rounded ring-2 ring-[var(--ink-1)]">
          <TokenIcon symbol={quoteSymbol} size={badgeSize} />
        </span>
      )}
    </span>
  );
}
