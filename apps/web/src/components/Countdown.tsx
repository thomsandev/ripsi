import { useEffect, useState } from 'react';

function formatHms(remainingSecs: number): string {
  if (remainingSecs <= 0) return '00:00:00';
  const days = Math.floor(remainingSecs / 86400);
  const hrs = Math.floor((remainingSecs % 86400) / 3600);
  const mins = Math.floor((remainingSecs % 3600) / 60);
  const secs = Math.floor(remainingSecs % 60);
  const hh = String(hrs).padStart(2, '0');
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return days > 0 ? `${days}d ${hh}:${mm}:${ss}` : `${hh}:${mm}:${ss}`;
}

export function Countdown({
  to,
  isForever = false,
}: {
  to: number;
  isForever?: boolean;
}) {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    if (isForever) return;
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [isForever]);

  if (isForever) {
    return <span className="num text-xs font-semibold text-[#ffb547]">PERMANENT</span>;
  }

  const remaining = Math.max(0, to - nowSec);
  const expired = remaining === 0;

  return (
    <span
      className={`num text-xs font-semibold ${
        expired ? 'text-[var(--brand)]' : 'text-[var(--text-1)]'
      }`}
    >
      {expired ? '00:00:00 (Unlockable)' : formatHms(remaining)}
    </span>
  );
}
