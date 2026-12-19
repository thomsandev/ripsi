const GRADIENT_PAIRS: Array<[string, string]> = [
  ['#4de8ac', '#1e6b52'],
  ['#8fb8ff', '#2c4a8a'],
  ['#ffb547', '#8a5216'],
  ['#ff5c7a', '#7c2136'],
  ['#b692f6', '#4a2e82'],
  ['#56d4dd', '#1d5e66'],
  ['#f97316', '#7c2d12'],
  ['#a3e635', '#3f6212'],
];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function addressGradient(seed: string): { from: string; to: string; angle: number } {
  const h1 = hashString(seed);
  const h2 = hashString(`${seed}:2`);
  const pair = GRADIENT_PAIRS[h1 % GRADIENT_PAIRS.length]!;
  const angle = (h2 % 8) * 45;
  return { from: pair[0], to: pair[1], angle };
}

export function TokenIcon({
  symbol,
  mint,
  size = 28,
}: {
  symbol: string;
  mint?: string;
  size?: number;
}) {
  const seed = mint || symbol || 'RIPSI';
  const { from, to, angle } = addressGradient(seed);
  const label = (symbol || '?').replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || '??';

  return (
    <span
      className="inline-grid place-items-center rounded-md font-bold select-none shrink-0 text-[#0f0a0d]"
      style={{
        width: size,
        height: size,
        background: `linear-gradient(${angle}deg, ${from} 0%, ${to} 100%)`,
        fontSize: Math.max(9, Math.round(size * 0.36)),
        boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / 0.14)',
      }}
      aria-hidden="true"
    >
      {label}
    </span>
  );
}

export function SolBadgeIcon({ size = 22 }: { size?: number }) {
  return (
    <span
      className="inline-grid place-items-center rounded-md bg-[#161015] border border-[var(--line-strong)] shrink-0"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg width={size * 0.62} height={size * 0.62} viewBox="0 0 16 16" fill="none">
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
  quoteMint,
  size = 24,
  sideBySide = true,
}: {
  baseSymbol: string;
  baseMint?: string;
  quoteSymbol?: string;
  quoteMint?: string;
  size?: number;
  sideBySide?: boolean;
}) {
  const isSol = quoteSymbol === 'SOL' || quoteSymbol === 'WSOL';

  if (sideBySide) {
    return (
      <span className="inline-flex items-center gap-1 shrink-0">
        <TokenIcon symbol={baseSymbol} mint={baseMint} size={size} />
        {isSol ? (
          <SolBadgeIcon size={size} />
        ) : (
          <TokenIcon symbol={quoteSymbol} mint={quoteMint} size={size} />
        )}
      </span>
    );
  }

  const badgeSize = Math.max(14, Math.round(size * 0.48));
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <TokenIcon symbol={baseSymbol} mint={baseMint} size={size} />
      <span className="absolute -bottom-0.5 -right-1">
        {isSol ? (
          <SolBadgeIcon size={badgeSize} />
        ) : (
          <TokenIcon symbol={quoteSymbol} mint={quoteMint} size={badgeSize} />
        )}
      </span>
    </span>
  );
}
