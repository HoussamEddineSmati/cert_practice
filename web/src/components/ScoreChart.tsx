import { formatDateTime, formatPercent } from '../lib/format.ts';

interface Point {
  attemptId: string;
  submittedAt: string;
  scorePercent: number;
}

const WIDTH = 320;
const HEIGHT = 120;
const LEFT = 34;
const RIGHT = 8;
/* keeps the first and last point, and their figures, clear of the edges */
const INSET = 20;
/* up to this many attempts each point carries its figure */
const LABELLED = 6;
const TOP = 8;
const BOTTOM = 8;

export function ScoreChart({ points, label }: { points: Point[]; label: string }) {
  if (!points.length) return null;
  const span = WIDTH - LEFT - RIGHT - 2 * INSET;
  const x = (i: number) => LEFT + INSET + (points.length === 1 ? span / 2 : (i * span) / (points.length - 1));
  const y = (score: number) => TOP + (1 - score / 100) * (HEIGHT - TOP - BOTTOM);
  const last = points[points.length - 1]!;
  const summary = `${label}: ${points.length} ${points.length === 1 ? 'score' : 'scores'}, latest ${formatPercent(last.scorePercent)}.`;

  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={`${summary} The dashed line is the 70% benchmark.`}>
        {[0, 70, 100].map((value) => (
          <g key={value}>
            <line x1={LEFT} x2={WIDTH - RIGHT} y1={y(value)} y2={y(value)} className={value === 70 ? 'chart-mark' : 'chart-grid'} />
            <text x={LEFT - 6} y={y(value) + 4} textAnchor="end" className="chart-axis">
              {value}
            </text>
          </g>
        ))}
        {points.length > 1 && (
          <polyline className="chart-line" points={points.map((p, i) => `${x(i)},${y(p.scorePercent)}`).join(' ')} />
        )}
        {points.map((p, i) => (
          <circle key={p.attemptId} cx={x(i)} cy={y(p.scorePercent)} r={3.5} className="chart-point">
            <title>{`${formatPercent(p.scorePercent)}, ${formatDateTime(p.submittedAt)}`}</title>
          </circle>
        ))}
        {points.length <= LABELLED &&
          points.map((p, i) => (
            // Above the point, or below it near the top.
            <text key={p.attemptId} x={x(i)} y={y(p.scorePercent) + (p.scorePercent > 85 ? 17 : -9)} textAnchor="middle" className="chart-value">
              {formatPercent(p.scorePercent)}
            </text>
          ))}
      </svg>
      <figcaption>Score by attempt, oldest first. Dashed line: 70% benchmark.</figcaption>
      <details>
        <summary>Scores as a table</summary>
        <table className="table">
          <caption className="sr-only">{label}</caption>
          <thead>
            <tr>
              <th scope="col">Submitted</th>
              <th scope="col" className="num">
                Score
              </th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.attemptId}>
                <td>{formatDateTime(p.submittedAt)}</td>
                <td className="num">{formatPercent(p.scorePercent)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
