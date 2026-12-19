export function shortenAddress(addr: string, head = 4, tail = 4): string {
  if (!addr) return '';
  if (addr.length <= head + tail + 3) return addr;
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

export function parseUnits(input: string, decimals: number): bigint | null {
  const trimmed = input.trim().replace(/,/g, '');
  if (!trimmed || !/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const [intPart, fracPart = ''] = trimmed.split('.');
  if (decimals === 0 && fracPart.length > 0) return null;
  const paddedFrac = fracPart.slice(0, decimals).padEnd(decimals, '0');
  const combined = `${intPart}${paddedFrac}`.replace(/^0+/, '') || '0';
  try {
    return BigInt(combined);
  } catch {
    return null;
  }
}

export function formatUnits(
  raw: bigint | string | number,
  decimals: number,
  maxFractionDigits = 4,
): string {
  let value: bigint;
  try {
    value = typeof raw === 'bigint' ? raw : BigInt(raw);
  } catch {
    return '–';
  }
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const d = Math.max(0, Math.min(18, decimals));
  const base = 10n ** BigInt(d);
  const whole = abs / base;
  const rem = abs % base;
  const wholeStr = whole.toLocaleString('en-US');
  if (d === 0 || maxFractionDigits <= 0) {
    return `${neg ? '-' : ''}${wholeStr}`;
  }
  const fracRaw = rem.toString().padStart(d, '0').slice(0, maxFractionDigits);
  const fracTrimmed = fracRaw.replace(/0+$/, '');
  return `${neg ? '-' : ''}${wholeStr}${fracTrimmed ? `.${fracTrimmed}` : ''}`;
}

export function formatCompactNumber(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return '–';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(digits)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(digits)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(digits)}K`;
  if (abs >= 1) return value.toLocaleString('en-US', { maximumFractionDigits: digits });
  if (abs === 0) return '0';
  return value.toPrecision(Math.max(2, digits + 1));
}

export function formatUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '–';
  const abs = Math.abs(value);
  if (abs >= 1_000) return `$${formatCompactNumber(value, 2)}`;
  if (abs >= 1) return `$${value.toFixed(2)}`;
  if (abs === 0) return '$0.00';
  if (abs < 0.0001) return `$${value.toExponential(2)}`;
  return `$${value.toPrecision(4)}`;
}

export function formatSol(value: number | null | undefined, digits = 4): string {
  if (value == null || !Number.isFinite(value)) return '–';
  if (value === 0) return '0 SOL';
  if (Math.abs(value) < 0.0001) return `${value.toExponential(2)} SOL`;
  return `${value.toLocaleString('en-US', { maximumFractionDigits: digits })} SOL`;
}

export function formatPrice(value: number | null | undefined, prefix = ''): string {
  if (value == null || !Number.isFinite(value)) return '–';
  if (value === 0) return `${prefix}0`;
  const abs = Math.abs(value);
  if (abs >= 1000) return `${prefix}${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  if (abs >= 1) return `${prefix}${value.toFixed(4)}`;
  if (abs >= 0.0001) return `${prefix}${value.toPrecision(4)}`;
  return `${prefix}${value.toExponential(3)}`;
}

export function formatPct(value: number | null | undefined, signed = true): string {
  if (value == null || !Number.isFinite(value)) return '–';
  const sign = signed && value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

export function formatAgeHours(hours: number | null | undefined): string {
  if (hours == null || !Number.isFinite(hours) || hours < 0) return '–';
  if (hours < 1) {
    const mins = Math.max(1, Math.round(hours * 60));
    return `${mins}m`;
  }
  if (hours < 48) return `${Math.round(hours)}h`;
  return `${Math.floor(hours / 24)}d`;
}

export function formatDurationSecs(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return '0s';
  if (secs < 60) return `${Math.round(secs)}s`;
  if (secs < 3600) {
    const m = Math.floor(secs / 60);
    const s = Math.round(secs % 60);
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  if (secs < 86_400) {
    const h = Math.floor(secs / 3600);
    const m = Math.round((secs % 3600) / 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(secs / 86_400);
  const h = Math.round((secs % 86_400) / 3600);
  return h > 0 ? `${d}d ${h}h` : `${d}d`;
}

export function formatRelativeTime(unixSec: number, nowSec = Math.floor(Date.now() / 1000)): string {
  const diff = nowSec - unixSec;
  if (diff < 0) return `in ${formatDurationSecs(-diff)}`;
  if (diff < 60) return `${Math.max(0, Math.floor(diff))}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86_400)}d ago`;
}
