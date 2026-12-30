import { useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api/index.ts';
import { isApiError } from '../../api/client.ts';
import { Icon } from '../../components/Icon.tsx';
import { EmptyState, ErrorState, Skeleton } from '../../components/States.tsx';
import { attemptsChanged } from '../../lib/attemptEvents.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { useTitle } from '../../lib/useTitle.ts';
import { clockOffset } from './countdown.ts';
import { ExamRunner } from './ExamRunner.tsx';
import { AttemptGone } from './AttemptGone.tsx';
import { fitsQuestion, forgetAttempt, queueFor, type SaveQueueOptions } from './saveQueue.ts';
import { useTabLock } from './tabLock.ts';

export function ExamPage() {
  const { id = '' } = useParams();
  return <Exam key={id} attemptId={id} />;
}

/** Only the tab that holds the attempt loads it, saves to it or keeps its clock. */
function Exam({ attemptId }: { attemptId: string }) {
  useTitle('Exam');
  const { state, generation, takeOver } = useTabLock(attemptId);

  if (state === 'blocked') {
    return (
      <main className="exam-loading">
        <EmptyState
          title="This exam is open in another tab"
          action={
            <div className="actions">
              <button type="button" className="button button-primary" onClick={takeOver}>
                <Icon name="check" />
                Use this tab
              </button>
              <Link to="/dashboard" className="button">
                Go to the dashboard
              </Link>
            </div>
          }
        >
          Only one tab can work on an exam at a time, so that answers are not overwritten. Using this tab makes the other
          one inactive.
        </EmptyState>
      </main>
    );
  }
  if (state === 'checking') {
    return (
      <main className="exam-loading">
        <Skeleton rows={4} label="Loading your exam" />
      </main>
    );
  }
  return <Session key={generation} attemptId={attemptId} />;
}

function Session({ attemptId }: { attemptId: string }) {
  const navigate = useNavigate();
  const send: SaveQueueOptions['send'] = (questionId, value, signal, keepalive) =>
    api.saveItem(attemptId, questionId, value, { signal, keepalive });

  const { data, error, loading, reload } = useAsync(async (signal) => {
    const queue = queueFor(attemptId, send);
    // Taken before the request: a save that lands while it is in flight must not be lost.
    const before = queue.pendingValues();
    const session = await api.attempt(attemptId, signal);
    queue.prune(session.questions);
    const pending = queue.pendingValues();
    const byId = new Map(session.questions.map((question) => [question.id, question]));
    // A dropped value must not hide what the server holds.
    const fits = Object.entries({ ...before, ...pending }).filter(([id, value]) => {
      const question = byId.get(id);
      return question !== undefined && fitsQuestion(value, question);
    });
    return {
      session,
      queue,
      unsaved: Object.fromEntries(fits),
      offset: clockOffset(session.serverNow, Date.now()),
    };
  }, attemptId);

  const finished = isApiError(error, 'ATTEMPT_FINISHED');
  const gone = isApiError(error, 'NOT_FOUND') && error.status === 404;

  useEffect(() => {
    if (!finished) return;
    const queue = queueFor(attemptId, send);
    const unsent = { ...queue.unsent, ...queue.pendingValues() };
    forgetAttempt(attemptId);
    attemptsChanged();
    navigate(`/exam/${encodeURIComponent(attemptId)}/result`, { replace: true, state: { unsent } });
  }, [finished, attemptId, navigate]);

  useEffect(() => {
    if (!gone) return;
    forgetAttempt(attemptId);
    attemptsChanged();
  }, [gone, attemptId]);

  if (data) return <ExamRunner {...data} />;
  if (gone) return <AttemptGone />;

  return (
    <main className="exam-loading">
      {loading || finished ? (
        <Skeleton rows={4} label="Loading your exam" />
      ) : (
        <>
          <ErrorState error={error} onRetry={reload} title="The exam could not be opened" />
          <p>
            <Link to="/dashboard">Go to the dashboard</Link>
          </p>
        </>
      )}
    </main>
  );
}
