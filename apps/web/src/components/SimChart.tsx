import { useMemo, useState } from 'react';

export interface SimPoint {
  t: number;
  price: number;
  strategySol: number;
  lpSol: number;
  hold5050Sol: number;
  holdSol: number;
  inBand: boolean;
}

export function SimChart({ points }: { points: SimPoint[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 760;
  const height = 280;
  const padL = 14;
  const padR = 64;
  const padT = 16;
  const padB = 26;

  const bounds = useMemo(() => {
    if (!points.length) return null;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of points) {
      for (const v of [p.strategySol, p.lpSol, p.hold5050Sol, p.holdSol]) {
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
    }
    const pad = Math.max(0.05, (maxV - minV) * 0.12);
    return { minV: Math.max(0, minV - pad), maxV: maxV + pad };
  }, [points]);

  if (!points.length || !bounds) {
    return (
      <div className="grid h-[280px] place-items-center text-sm text-[var(--text-3)]">
        No simulation points to render.
      </div>
    );
  }

  const chartW = width - padL - padR;
  const chartH = height - padT - padB;
  const xFor = (i: number) =>
    points.length === 1 ? padL + chartW / 2 : padL + (i / (points.length - 1)) * chartW;
  const yFor = (v: number) =>
    padT + ((bounds.maxV - v) / Math.max(1e-9, bounds.maxV - bounds.minV)) * chartH;

  const buildPath = (pick: (p: SimPoint) => number) =>
    points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)} ${yFor(pick(p)).toFixed(1)}`).join(' ');

  const active = hoverIdx != null && points[hoverIdx] ? points[hoverIdx] : points[points.length - 1];

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5 text-[var(--text-1)] font-medium">
            <span className="h-2.5 w-2.5 rounded-full bg-[#4de8ac]" /> Strategy{' '}
            <strong className="num">{active.strategySol.toFixed(3)} SOL</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-[var(--text-2)]">
            <span className="h-2.5 w-2.5 rounded-full bg-[#8fb8ff]" /> Plain LP{' '}
            <strong className="num">{active.lpSol.toFixed(3)} SOL</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-[var(--text-2)]">
            <span className="h-2.5 w-2.5 rounded-full bg-[#ffb547]" /> 50/50 HODL{' '}
            <strong className="num">{active.hold5050Sol.toFixed(3)} SOL</strong>
          </span>
          <span className="inline-flex items-center gap-1.5 text-[var(--text-3)]">
            <span className="h-0.5 w-3 bg-[#9d8d97]" /> SOL Kept{' '}
            <strong className="num">{active.holdSol.toFixed(3)} SOL</strong>
          </span>
        </div>
        <span className="num text-[var(--text-3)]">
          {new Date(active.t * 1000).toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[280px] select-none overflow-visible"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const y = padT + chartH * f;
          const val = bounds.maxV - (bounds.maxV - bounds.minV) * f;
          return (
            <g key={f}>
              <line x1={padL} x2={width - padR} y1={y} y2={y} stroke="#2c2228" strokeDasharray="3 3" />
              <text x={width - padR + 8} y={y + 4} fill="#9d8d97" fontSize="10" className="num">
                {val.toFixed(2)} SOL
              </text>
            </g>
          );
        })}

        {/* Out-of-band shading */}
        {points.map((p, i) => {
          if (p.inBand || i === points.length - 1) return null;
          const x1 = xFor(i);
          const x2 = xFor(i + 1);
          return (
            <rect
              key={`out-${i}`}
              x={x1}
              y={padT}
              width={Math.max(1, x2 - x1)}
              height={chartH}
              fill="#ffb547"
              fillOpacity={0.07}
            />
          );
        })}

        <path
          d={buildPath((p) => p.holdSol)}
          fill="none"
          stroke="#9d8d97"
          strokeWidth={1.3}
          strokeDasharray="4 4"
        />
        <path d={buildPath((p) => p.hold5050Sol)} fill="none" stroke="#ffb547" strokeWidth={1.7} />
        <path d={buildPath((p) => p.lpSol)} fill="none" stroke="#8fb8ff" strokeWidth={1.8} />
        <path d={buildPath((p) => p.strategySol)} fill="none" stroke="#4de8ac" strokeWidth={2.4} />

        {hoverIdx != null && points[hoverIdx] && (
          <g>
            <line
              x1={xFor(hoverIdx)}
              x2={xFor(hoverIdx)}
              y1={padT}
              y2={height - padB}
              stroke="#3e3139"
            />
            <circle
              cx={xFor(hoverIdx)}
              cy={yFor(points[hoverIdx].strategySol)}
              r={4}
              fill="#4de8ac"
              stroke="#0f0a0d"
              strokeWidth={1.5}
            />
          </g>
        )}

        {/* Invisible hover columns */}
        {points.map((_, i) => {
          const w = chartW / Math.max(1, points.length);
          return (
            <rect
              key={`hit-${i}`}
              x={xFor(i) - w / 2}
              y={padT}
              width={w}
              height={chartH}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(i)}
            />
          );
        })}
      </svg>
    </div>
  );
}
