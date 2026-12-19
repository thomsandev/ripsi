export function Stat({
  label,
  value,
  change,
  sub,
}: {
  label: string;
  value: string;
  change?: number | null;
  sub?: string;
}) {
  const hasChange = change != null && Number.isFinite(change);
  const up = (change ?? 0) >= 0;

  return (
    <div className="surface-card px-3.5 py-2.5 flex flex-col justify-between min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-widest text-[var(--text-3)] truncate">
          {label}
        </span>
        {hasChange && (
          <span
            className={`num text-[11px] font-semibold ${
              up ? 'text-[var(--up)]' : 'text-[var(--down)]'
            }`}
          >
            {up ? '+' : ''}
            {change!.toFixed(2)}%
          </span>
        )}
      </div>
      <div className="mt-1 flex items-baseline justify-between gap-2">
        <span className="num text-lg sm:text-xl font-bold text-[var(--text-1)] truncate">
          {value}
        </span>
        {sub && <span className="num text-[11px] text-[var(--text-3)] shrink-0">{sub}</span>}
      </div>
    </div>
  );
}
