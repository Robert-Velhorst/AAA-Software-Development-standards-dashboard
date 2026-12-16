export function TrendSparkline(props: {
  points: Array<{ capturedAt: string; overallScore: number }>;
  label?: string;
}) {
  const { points, label = '180-day compliance score trend' } = props;
  if (points.length === 0) {
    return <span className="kpi-sub">No historical snapshots yet</span>;
  }

  const width = 420;
  const height = 84;
  const pad = 8;
  const maxX = Math.max(1, points.length - 1);

  const coords = points.map((pt, idx) => {
    const x = pad + (idx / maxX) * (width - pad * 2);
    const y = height - pad - (pt.overallScore / 100) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const latestScore = points.at(-1)?.overallScore ?? 0;

  return (
    <figure style={{ margin: 0 }}>
      <svg
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${label}: latest ${latestScore}%`}
      >
        <line x1={pad} y1={pad} x2={width - pad} y2={pad} stroke="#d4dce6" strokeDasharray="3 3" />
        <line
          x1={pad}
          y1={height / 2}
          x2={width - pad}
          y2={height / 2}
          stroke="#d4dce6"
          strokeDasharray="3 3"
        />
        <polyline
          fill="none"
          stroke="#0b4db3"
          strokeWidth="2.5"
          points={coords.join(' ')}
        />
      </svg>
    </figure>
  );
}
