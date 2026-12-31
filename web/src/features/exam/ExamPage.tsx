import { useEffect, useRef } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { AttemptSession } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { isApiError } from '../../api/client.ts';
import { Icon } from '../../components/Icon.tsx';
import { EmptyState, ErrorState, Skeleton } from '../../components/States.tsx';
import { attemptsChanged } from '../../lib/attemptEvents.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { useTitle } from '../../lib/useTitle.ts';
import { clockOffset } from './countdown.ts';
import { ExamRunner } from './ExamRunner.tsx';
import type { ItemValue } from './reducer.ts';
import { AttemptGone } from './AttemptGone.tsx';
import {
  fitsQuestion,
  forgetAttempt,
  isStudy,
  queueFor,
  rememberStudy,
  type SaveQueue,
  type SaveQueueOptions,
} from './saveQueue.ts';
import { useTabLock } from './tabLock.ts';

/**
 * A checked answer is the server's, whatever this browser still holds: only a mark can be newer.
 * Exams have no checked questions, so nothing happens to them.
 */
function keepCheckedAnswers(session: AttemptSession, queue: SaveQueue, before: Record<string, ItemValue>) {
  for (const item of session.items) {
    if (!session.checked[item.questionId]) continue;
    const held = queue.pendingValues()[item.questionId] ?? before[item.questionId];
    delete before[item.questionId];
    if (!held) continue;
    queue.discard([item.questionId]);
    if (held.flagged !== item.flagged) queue.enqueue(item.questionId, { answer: item.answer, flagged: held.flagged });
  }
}

export function ExamPage() {
  const { id = '' } = useParams();
  return <Exam key={id} attemptId={id} />;
}

/** Stays true once seen: what is stored goes when the attempt does. */
function useStudyKind(attemptId: string): boolean {
  const study = useRef(false);
  study.current ||= isStudy(attemptId);
  return study.current;
}

/** Only the tab that holds the attempt loads it, saves to it or keeps its clock. */
function Exam({ attemptId }: { attemptId: string }) {
  const { state, generation, takeOver } = useTabLock(attemptId);
  const study = useStudyKind(attemptId);
  useTitle(study ? 'Study session' : 'Exam');

  if (state === 'blocked') {
    return (
      <main className="exam-loading">
        <EmptyState
          title={`This ${study ? 'study session' : 'exam'} is open in another tab`}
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
          Only one tab can work on {study ? 'a study session' : 'an exam'} at a time, so that answers are not overwritten.
          Using this tab makes the other one inactive.
        </EmptyState>
      </main>
    );
  }
  if (state === 'checking') {
    return (
      <main className="exam-loading">
        <Skeleton rows={4} label={study ? 'Loading your study session' : 'Loading your exam'} />
      </main>
    );
  }
  return <Session key={generation} attemptId={attemptId} />;
}

function Session({ attemptId }: { attemptId: string }) {
  const navigate = useNavigate();
  const study = useStudyKind(attemptId);
  const send: SaveQueueOptions['send'] = (questionId, value, signal, keepalive) =>
    api.saveItem(attemptId, questionId, value, { signal, keepalive });

  const { data, error, loading, reload } = useAsync(async (signal) => {
    const queue = queueFor(attemptId, send);
    // Taken before the request: a save that lands while it is in flight must not be lost.
    const before = queue.pendingValues();
    const loaded = await api.attempt(attemptId, signal);
    // A server without study mode sends no checked questions at all.
    const session: AttemptSession = { ...loaded, checked: loaded.checked ?? {} };
    if (session.config.study) rememberStudy(attemptId);
    queue.prune(session.questions);
    keepCheckedAnswers(session, queue, before);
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
  if (gone) return <AttemptGone study={study} />;

  return (
    <main className="exam-loading">
      {loading || finished ? (
        <Skeleton rows={4} label={study ? 'Loading your study session' : 'Loading your exam'} />
      ) : (
        <>
          <ErrorState error={error} onRetry={reload} title={study ? 'The study session could not be opened' : 'The exam could not be opened'} />
          <p>
            <Link to="/dashboard">Go to the dashboard</Link>
          </p>
        </>
      )}
    </main>
  );
}
