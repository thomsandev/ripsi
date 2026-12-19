export function Sparkline({
  data,
  color = 'up',
  width = 60,
  height = 24,
}: {
  data: number[];
  color?: 'up' | 'down';
  width?: number;
  height?: number;
}) {
  const stroke = color === 'up' ? '#4de8ac' : '#ff5c7a';
  const pointsData = data.length >= 2 ? data : [0, 0];
  const min = Math.min(...pointsData);
  const max = Math.max(...pointsData);
  const span = max - min;
  const padY = 2;
  const usableH = height - padY * 2;

  const coords = pointsData.map((val, idx) => {
    const x = (idx / (pointsData.length - 1)) * width;
    const y = span === 0 ? height / 2 : padY + usableH - ((val - min) / span) * usableH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      className="inline-block shrink-0"
      aria-hidden="true"
    >
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords.join(' ')}
      />
    </svg>
  );
}
