import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/index.ts';
import { StudyTag } from '../../components/StudyTag.tsx';
import { onAttemptsChanged } from '../../lib/attemptEvents.ts';
import { formatDateTime, MODE_LABELS } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';

/** Sessions of this exam that were started and not submitted. Starting another stays possible. */
export function UnfinishedSessions({ examCode }: { examCode: string }) {
  const { data, error, loading, reload } = useAsync(
    (signal) => api.attempts({ examCode, status: 'in-progress' }, signal),
    examCode,
  );
  useEffect(() => onAttemptsChanged(reload), [reload]);

  if (error !== undefined && !loading) {
    return (
      <p className="fine" role="status">
        Unfinished sessions could not be checked.{' '}
        <button type="button" className="text-button" onClick={reload}>
          Check again
        </button>
      </p>
    );
  }
  if (!data?.length) return null;

  return (
    <section className="unfinished" aria-labelledby="unfinished-title">
      <h3 id="unfinished-title">Unfinished {data.length === 1 ? 'session' : 'sessions'}</h3>
      <ul>
        {data.map((attempt) => (
          <li key={attempt.id}>
            <span>
              {attempt.study && <StudyTag />} {MODE_LABELS[attempt.mode]}, {attempt.answered} of {attempt.total} answered.{' '}
              {attempt.deadlineAt
                ? `Clock running, ends ${formatDateTime(attempt.deadlineAt)}.`
                : `Untimed, started ${formatDateTime(attempt.startedAt)}.`}
            </span>
            <Link to={`/exam/${encodeURIComponent(attempt.id)}`} className="button button-small">
              Resume
              <span className="sr-only"> session started {formatDateTime(attempt.startedAt)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
