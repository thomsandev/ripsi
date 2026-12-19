export function PoolTableSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="surface-card overflow-hidden">
      <div className="grid grid-cols-10 gap-2 border-b border-[var(--line)] bg-[var(--ink-1)] px-3 py-2">
        {Array.from({ length: 10 }).map((_, i) => (
          <div key={i} className="h-3 rounded bg-[var(--ink-3)] animate-pulse" />
        ))}
      </div>
      <div className="divide-y divide-[var(--line)]">
        {Array.from({ length: rows }).map((_, r) => (
          <div key={r} className="grid grid-cols-10 items-center gap-2 px-3 h-9">
            <div className="col-span-2 flex items-center gap-2">
              <div className="h-6 w-6 rounded-md bg-[var(--ink-3)] animate-pulse" />
              <div className="h-6 w-6 rounded-md bg-[var(--ink-3)] animate-pulse" />
              <div className="h-3 w-20 rounded bg-[var(--ink-3)] animate-pulse" />
            </div>
            {Array.from({ length: 8 }).map((_, c) => (
              <div key={c} className="h-3 rounded bg-[var(--ink-2)] animate-pulse" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function PoolDetailSkeleton() {
  return (
    <div className="mx-auto max-w-[1600px] px-4 py-4 space-y-3">
      <div className="h-12 surface-card animate-pulse" />
      <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
        <div className="space-y-3">
          <div className="h-[340px] surface-card animate-pulse" />
          <div className="h-[220px] surface-card animate-pulse" />
        </div>
        <div className="h-[480px] surface-card animate-pulse" />
      </div>
    </div>
  );
}

export function LocksGridSkeleton({ cards = 6 }: { cards?: number }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: cards }).map((_, i) => (
        <div key={i} className="surface-card p-3.5 space-y-3 animate-pulse">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="h-6 w-6 rounded-md bg-[var(--ink-3)]" />
              <div className="h-6 w-6 rounded-md bg-[var(--ink-3)]" />
              <div className="h-4 w-24 rounded bg-[var(--ink-3)]" />
            </div>
            <div className="h-5 w-14 rounded bg-[var(--ink-3)]" />
          </div>
          <div className="h-6 w-32 rounded bg-[var(--ink-2)]" />
          <div className="h-4 w-full rounded bg-[var(--ink-2)]" />
        </div>
      ))}
    </div>
  );
}

export function StakingSkeleton() {
  return (
    <div className="mx-auto max-w-[1600px] px-4 py-4 space-y-3">
      <div className="h-24 surface-card animate-pulse" />
      <div className="h-56 surface-card animate-pulse" />
      <div className="h-44 surface-card animate-pulse" />
    </div>
  );
}
