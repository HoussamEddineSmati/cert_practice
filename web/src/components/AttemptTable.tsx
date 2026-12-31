import { Link } from 'react-router-dom';
import type { AttemptSummary } from '../../../shared/contract.ts';
import { formatDateTime, formatPercent, MODE_LABELS } from '../lib/format.ts';
import { Icon } from './Icon.tsx';
import { StudyTag } from './StudyTag.tsx';

export function AttemptTable({ attempts, caption }: { attempts: AttemptSummary[]; caption: string }) {
  return (
    <>
      <table className="table stack">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Exam</th>
            <th scope="col">Session</th>
            <th scope="col">Date</th>
            <th scope="col" className="num">
              Answered
            </th>
            <th scope="col" className="num">
              Score
            </th>
            <th scope="col">
              <span className="sr-only">Open</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {attempts.map((a) => {
            const done = a.status === 'submitted';
            return (
              <tr key={a.id}>
                <th scope="row">
                  <span className="code">{a.examCode}</span>
                </th>
                <td data-label="Session">
                  <span>
                    {a.study && <StudyTag />} {MODE_LABELS[a.mode]}
                  </span>
                </td>
                <td data-label="Date">{formatDateTime(a.submittedAt ?? a.startedAt)}</td>
                <td data-label="Answered" className="num">
                  {a.answered} of {a.total}
                </td>
                <td data-label="Score" className="num">
                  {done && a.scorePercent !== null && (a.study || a.passedBenchmark === null) ? (
                    formatPercent(a.scorePercent)
                  ) : done && a.scorePercent !== null ? (
                    <span className={`score-inline ${a.passedBenchmark ? 'is-pass' : 'is-fail'}`}>
                      <Icon name={a.passedBenchmark ? 'check' : 'cross'} size={14} />
                      {formatPercent(a.scorePercent)}
                      <span className="sr-only">{a.passedBenchmark ? ' passed' : ' not passed'}</span>
                    </span>
                  ) : (
                    'In progress'
                  )}
                </td>
                <td>
                  <Link to={`/exam/${encodeURIComponent(a.id)}${done ? '/result' : ''}`}>
                    {done ? 'View result' : 'Resume'}
                    <span className="sr-only"> of {a.examCode}</span>
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {attempts.some((a) => a.study) && <p className="fine">Study sessions do not count toward your averages.</p>}
    </>
  );
}
