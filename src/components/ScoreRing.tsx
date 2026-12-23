interface ScoreRingProps {
  score: number;
  isWin?: boolean;
  size?: number;
}

export function ScoreRing({ score, isWin = true, size = 40 }: ScoreRingProps) {
  const clamped = Math.min(10, Math.max(0, score));
  const strokeWidth = 2.75;
  const radius = (size - strokeWidth * 2) / 2;
  const circumference = 2 * Math.PI * radius;
  const progress = (clamped / 10) * circumference;

  const arcColor =
    clamped >= 8.5
      ? 'var(--color-secondary)'
      : isWin
        ? 'var(--color-win)'
        : 'var(--color-loss)';

  return (
    <div
      className="relative inline-flex items-center justify-center shrink-0 select-none"
      style={{ width: size, height: size }}
      aria-label={`Performance score ${score.toFixed(1)} out of 10`}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--color-surface-container-highest)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={arcColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={`${progress} ${circumference}`}
        />
      </svg>
      <span className="absolute font-mono text-[11px] font-bold text-on-surface tabular-nums">
        {score.toFixed(1)}
      </span>
    </div>
  );
}
