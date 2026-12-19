import { useMemo, useState } from 'react';
import type { OhlcCandleDto } from '@juice-clone/sdk';
import { formatPrice, formatSol } from '../lib/format';

export type Timeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';

const TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1h', '4h', '1d'];

interface OhlcChartProps {
  candles: OhlcCandleDto[];
  tf: Timeframe;
  onTfChange: (tf: Timeframe) => void;
  loading: boolean;
  syncing?: boolean;
  quoteSymbol?: string;
}

export function OhlcChart({
  candles,
  tf,
  onTfChange,
  loading,
  syncing = false,
  quoteSymbol = 'SOL',
}: OhlcChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 760;
  const height = 310;
  const padL = 12;
  const padR = 76;
  const padT = 16;
  const padB = 26;
  const volH = 52;
  const priceH = height - padT - padB - volH - 12;

  const stats = useMemo(() => {
    if (!candles.length) return null;
    let minP = Infinity;
    let maxP = -Infinity;
    let maxV = 0;
    for (const c of candles) {
      if (c.l < minP) minP = c.l;
      if (c.h > maxP) maxP = c.h;
      if (c.v > maxV) maxV = c.v;
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP)) return null;
    if (minP === maxP) {
      const d = minP === 0 ? 1 : minP * 0.05;
      minP -= d;
      maxP += d;
    } else {
      const pad = (maxP - minP) * 0.08;
      minP = Math.max(0, minP - pad);
      maxP += pad;
    }
    return { minP, maxP, maxV: maxV > 0 ? maxV : 1 };
  }, [candles]);

  const activeCandle =
    hoverIdx != null && candles[hoverIdx] ? candles[hoverIdx] : candles[candles.length - 1] ?? null;

  const chartW = width - padL - padR;

  return (
    <section className="surface-panel p-4" aria-label="Price chart">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--line)]">
        <div className="flex items-center gap-3 text-xs">
          {activeCandle ? (
            <div className="flex flex-wrap items-center gap-3 num text-[var(--text-2)]">
              <span className="text-[var(--text-3)]">
                {new Date(activeCandle.t * 1000).toLocaleString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              <span>
                O <strong className="text-[var(--text-1)]">{formatPrice(activeCandle.o)}</strong>
              </span>
              <span>
                H <strong className="text-[var(--text-1)]">{formatPrice(activeCandle.h)}</strong>
              </span>
              <span>
                L <strong className="text-[var(--text-1)]">{formatPrice(activeCandle.l)}</strong>
              </span>
              <span>
                C{' '}
                <strong
                  className={
                    activeCandle.c >= activeCandle.o
                      ? 'text-[var(--up)]'
                      : 'text-[var(--down)]'
                  }
                >
                  {formatPrice(activeCandle.c)}
                </strong>
              </span>
              <span>
                Vol <strong className="text-[var(--text-1)]">{formatSol(activeCandle.v, 3)}</strong>
              </span>
            </div>
          ) : (
            <span className="text-[var(--text-3)]">
              {syncing ? 'Indexing OHLC candles…' : `OHLC (${quoteSymbol})`}
            </span>
          )}
        </div>

        <div
          className="inline-flex rounded-full border border-[var(--line)] bg-[var(--ink-2)] p-0.5"
          role="group"
          aria-label="Chart timeframe"
        >
          {TIMEFRAMES.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => onTfChange(item)}
              className={`rounded-full px-2.5 py-1 text-xs font-semibold transition-colors ${
                tf === item
                  ? 'bg-[var(--ink-4)] text-[var(--text-1)]'
                  : 'text-[var(--text-3)] hover:text-[var(--text-2)]'
              }`}
            >
              {item}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-3 relative">
        {loading && candles.length === 0 ? (
          <div className="grid h-[310px] place-items-center text-sm text-[var(--text-3)]">
            Loading candlestick data…
          </div>
        ) : candles.length === 0 || !stats ? (
          <div className="grid h-[310px] place-items-center text-center text-sm text-[var(--text-3)] px-6">
            <div>
              <p className="font-medium text-[var(--text-2)]">No trades indexed for this timeframe yet</p>
              <p className="mt-1 text-xs">
                Execute a Buy or Sell swap in the trade panel to generate live Devnet candles.
              </p>
            </div>
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-[310px] select-none overflow-visible"
            onMouseLeave={() => setHoverIdx(null)}
          >
            {/* Horizontal price grid lines */}
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
              const y = padT + priceH * frac;
              const val = stats.maxP - (stats.maxP - stats.minP) * frac;
              return (
                <g key={frac}>
                  <line
                    x1={padL}
                    x2={width - padR}
                    y1={y}
                    y2={y}
                    stroke="#2c2228"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={width - padR + 8}
                    y={y + 4}
                    fill="#9d8d97"
                    fontSize="10"
                    className="num"
                  >
                    {formatPrice(val)}
                  </text>
                </g>
              );
            })}

            {/* Candles and volume bars */}
            {candles.map((c, idx) => {
              const slotW = chartW / candles.length;
              const cx = padL + slotW * (idx + 0.5);
              const bodyW = Math.max(2, Math.min(12, slotW * 0.64));
              const isUp = c.c >= c.o;
              const color = isUp ? '#4de8ac' : '#ff5c7a';

              const yForPrice = (p: number) =>
                padT + ((stats.maxP - p) / (stats.maxP - stats.minP)) * priceH;

              const yHigh = yForPrice(c.h);
              const yLow = yForPrice(c.l);
              const yOpen = yForPrice(c.o);
              const yClose = yForPrice(c.c);
              const bodyTop = Math.min(yOpen, yClose);
              const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));

              const volTopBase = height - padB;
              const barH = (c.v / stats.maxV) * volH;

              return (
                <g key={`${c.t}-${idx}`}>
                  {hoverIdx === idx && (
                    <line
                      x1={cx}
                      x2={cx}
                      y1={padT}
                      y2={height - padB}
                      stroke="#3e3139"
                      strokeWidth={1}
                    />
                  )}
                  <line x1={cx} x2={cx} y1={yHigh} y2={yLow} stroke={color} strokeWidth={1.3} />
                  <rect
                    x={cx - bodyW / 2}
                    y={bodyTop}
                    width={bodyW}
                    height={bodyH}
                    rx={1}
                    fill={color}
                  />
                  <rect
                    x={cx - bodyW / 2}
                    y={volTopBase - barH}
                    width={bodyW}
                    height={Math.max(1, barH)}
                    fill={color}
                    fillOpacity={0.28}
                  />
                  <rect
                    x={padL + slotW * idx}
                    y={padT}
                    width={slotW}
                    height={height - padT - padB}
                    fill="transparent"
                    onMouseEnter={() => setHoverIdx(idx)}
                  />
                </g>
              );
            })}

            {/* X-axis timestamps */}
            {[0, Math.floor(candles.length / 2), candles.length - 1]
              .filter((v, i, arr) => v >= 0 && v < candles.length && arr.indexOf(v) === i)
              .map((idx) => {
                const slotW = chartW / candles.length;
                const cx = padL + slotW * (idx + 0.5);
                const label = new Date(candles[idx].t * 1000).toLocaleTimeString(undefined, {
                  hour: '2-digit',
                  minute: '2-digit',
                });
                return (
                  <text
                    key={idx}
                    x={cx}
                    y={height - 6}
                    textAnchor="middle"
                    fill="#9d8d97"
                    fontSize="10"
                    className="num"
                  >
                    {label}
                  </text>
                );
              })}
          </svg>
        )}
      </div>
    </section>
  );
}
