import { useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api/index.ts';
import { AttemptTable } from '../../components/AttemptTable.tsx';
import { EmptyState, ErrorState, Skeleton } from '../../components/States.tsx';
import { MODE_LABELS, plural } from '../../lib/format.ts';
import { onAttemptsChanged } from '../../lib/attemptEvents.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { useTitle } from '../../lib/useTitle.ts';

export function HistoryPage() {
  useTitle('History');
  const [params, setParams] = useSearchParams();
  const examCode = params.get('examCode') ?? '';
  const status = params.get('status') ?? '';
  const mode = params.get('mode') ?? '';
  const { data, error, loading, reload } = useAsync((signal) => api.attempts({ examCode, status }, signal), `${examCode}|${status}`);
  const certifications = useAsync(api.certifications, 'certifications');
  useEffect(() => onAttemptsChanged(reload), [reload]);

  const update = (key: string, value: string) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );

  const shown = data?.filter((a) => !mode || a.mode === mode) ?? [];
  const filtered = Boolean(examCode || status || mode);

  return (
    <div className="page history">
      <header className="page-head">
        <h1>History</h1>
        <p>Every session, newest first.</p>
      </header>
      <form className="filters" onSubmit={(event) => event.preventDefault()}>
        <label className="field">
          <span>Exam</span>
          <select value={examCode} onChange={(event) => update('examCode', event.target.value)}>
            <option value="">All exams</option>
            {certifications.data?.map((c) => (
              <option key={c.examCode} value={c.examCode}>
                {c.examCode}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Status</span>
          <select value={status} onChange={(event) => update('status', event.target.value)}>
            <option value="">Any status</option>
            <option value="submitted">Submitted</option>
            <option value="in-progress">In progress</option>
          </select>
        </label>
        <label className="field">
          <span>Session</span>
          <select value={mode} onChange={(event) => update('mode', event.target.value)}>
            <option value="">Any kind</option>
            {Object.entries(MODE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </form>

      {!data && loading && <Skeleton label="Loading your history" />}
      {!loading && error !== undefined && <ErrorState error={error} onRetry={reload} />}
      {data && error === undefined && (
        <>
          <p className="fine" role="status">
            {plural(shown.length, 'attempt')}
          </p>
          {shown.length ? (
            <AttemptTable attempts={shown} caption="All attempts" />
          ) : filtered ? (
            <EmptyState
              title="No attempt matches"
              action={
                <button type="button" className="button" onClick={() => setParams({}, { replace: true })}>
                  Clear filters
                </button>
              }
            />
          ) : (
            <EmptyState
              title="No attempts yet"
              action={
                <Link to="/certifications" className="button button-primary">
                  Choose a certification
                </Link>
              }
            >
              Your sessions and scores are listed here.
            </EmptyState>
          )}
        </>
      )}
    </div>
  );
}
