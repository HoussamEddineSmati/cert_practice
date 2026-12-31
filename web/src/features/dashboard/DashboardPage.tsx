import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AttemptSummary, Dashboard, StudyPlanView } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { isApiError } from '../../api/client.ts';
import { AttemptTable } from '../../components/AttemptTable.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { EmptyState, errorMessage, ErrorState, Notice, Skeleton } from '../../components/States.tsx';
import { ScoreChart } from '../../components/ScoreChart.tsx';
import { StudyTag } from '../../components/StudyTag.tsx';
import { formatDateTime, formatDuration, formatPercent, MODE_LABELS, plural } from '../../lib/format.ts';
import { onAttemptsChanged } from '../../lib/attemptEvents.ts';
import { useAsync, type AsyncState } from '../../lib/useAsync.ts';
import { useTitle } from '../../lib/useTitle.ts';
import { forgetAttempt } from '../exam/saveQueue.ts';
import { PlanCards } from '../plans/PlanCards.tsx';
import { ResetProgress } from './ResetProgress.tsx';

export function DashboardPage() {
  useTitle('Dashboard');
  const { data, error, loading, reload } = useAsync(api.dashboard, 'dashboard');
  const plans = useAsync(api.plans, 'plans');
  useEffect(() => onAttemptsChanged(reload), [reload]);
  useEffect(() => onAttemptsChanged(plans.reload), [plans.reload]);

  return (
    <div className="page dashboard">
      <header className="page-head">
        <h1>Dashboard</h1>
      </header>
      {data ? <Content data={data} plans={plans} reload={reload} /> : loading ? <Skeleton label="Loading your progress" /> : <ErrorState error={error} onRetry={reload} />}
    </div>
  );
}

const score = (value: number | null) => (value === null ? 'None yet' : formatPercent(value));

function Content({ data, plans, reload }: { data: Dashboard; plans: AsyncState<StudyPlanView[]>; reload: () => void }) {
  const { totals, inProgress, recent, byCertification, weakAreas } = data;
  const nothing = !totals.examsCompleted && !inProgress.length && !recent.length;

  if (nothing) {
    return (
      <>
        {!!plans.data?.length && <PlanCards plans={plans} />}
        <EmptyState
          title="No attempts yet"
          action={
            <Link to="/certifications" className="button button-primary">
              Choose a certification
            </Link>
          }
        >
          Scores, weak areas and unfinished exams appear here after your first session.
        </EmptyState>
      </>
    );
  }

  return (
    <>
      {/* What to do now comes first. */}
      <div className="now">
        {inProgress.length > 0 && <InProgress attempts={inProgress} reload={reload} />}
        <PlanCards plans={plans} primary={!inProgress.length} />
      </div>

      <dl className="totals" aria-label="Totals">
        <div>
          <dt>Exams completed</dt>
          <dd>{totals.examsCompleted}</dd>
        </div>
        <div>
          <dt>Questions answered</dt>
          <dd>{totals.questionsAnswered}</dd>
        </div>
        <div>
          <dt>Average score</dt>
          <dd>{totals.averageScore === null ? 'None yet' : formatPercent(totals.averageScore)}</dd>
        </div>
        <div>
          <dt>Time in timed exams</dt>
          <dd>{totals.timeSpentSeconds ? formatDuration(totals.timeSpentSeconds) : '0 min'}</dd>
        </div>
      </dl>

      {byCertification.length > 0 && (
        <section aria-labelledby="progress-title">
          <h2 id="progress-title">Progress by certification</h2>
          <ul className="progress-list">
            {byCertification.map((c) => (
              <li key={c.examCode} className="card progress-card">
                <div>
                  <p className="code">{c.examCode}</p>
                  <h3>
                    <Link to={`/certifications/${encodeURIComponent(c.examCode)}`}>{c.title}</Link>
                  </h3>
                  <dl className="stat-grid">
                    <div>
                      <dt>Attempts</dt>
                      <dd>{c.attempts}</dd>
                    </div>
                    <div>
                      <dt>Average</dt>
                      <dd>{score(c.averageScore)}</dd>
                    </div>
                    <div>
                      <dt>Best</dt>
                      <dd>{score(c.bestScore)}</dd>
                    </div>
                    <div>
                      <dt>Latest</dt>
                      <dd>{score(c.lastScore)}</dd>
                    </div>
                    <div>
                      <dt>Questions seen</dt>
                      <dd>
                        {c.questionsSeen} of {c.eligibleQuestions}
                      </dd>
                    </div>
                  </dl>
                  <p className="progress-links">
                    {c.incorrectCount > 0 && (
                      <Link to={`/certifications/${encodeURIComponent(c.examCode)}?mode=incorrect`}>
                        Practice {plural(c.incorrectCount, 'incorrect question')}
                      </Link>
                    )}
                    {c.flaggedCount > 0 && (
                      <Link to={`/certifications/${encodeURIComponent(c.examCode)}?mode=flagged`}>
                        Practice {plural(c.flaggedCount, 'flagged question')}
                      </Link>
                    )}
                  </p>
                </div>
                <ScoreChart points={c.scores} label={`${c.examCode} score history`} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="weak-title">
        <h2 id="weak-title">Weak areas</h2>
        {weakAreas.length ? (
          <ul className="weak-list">
            {weakAreas.map((area) => (
              <li key={`${area.examCode}-${area.id}`}>
                <span className="code">{area.examCode}</span>
                <span className="weak-name">
                  <strong>{area.name}</strong>
                  <span className="fine">{area.domainName}</span>
                </span>
                <span className="weak-score">
                  {formatPercent(area.percent)}
                  <span className="fine">
                    {area.correct} of {area.total}
                  </span>
                </span>
                <Link
                  className="button button-small"
                  to={`/certifications/${encodeURIComponent(area.examCode)}?mode=custom&objective=${encodeURIComponent(area.id)}`}
                >
                  Practice
                  <span className="sr-only"> {area.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="quiet">No objective with three or more answers is below 70%.</p>
        )}
      </section>

      <section aria-labelledby="recent-title">
        <h2 id="recent-title">Recent attempts</h2>
        {recent.length ? (
          <>
            <AttemptTable attempts={recent} caption="Recent attempts" />
            <p>
              <Link to="/history" className="link-alone">
                See all attempts
              </Link>
            </p>
          </>
        ) : (
          <p className="quiet">No submitted attempt yet.</p>
        )}
      </section>

      <ResetProgress certifications={byCertification} onDone={reload} />
    </>
  );
}

function InProgress({ attempts, reload }: { attempts: AttemptSummary[]; reload: () => void }) {
  const [discarding, setDiscarding] = useState<AttemptSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const discard = async () => {
    if (!discarding || busy) return;
    setBusy(true);
    setError('');
    try {
      await api.discard(discarding.id).catch((failure: unknown) => {
        // Already gone is what was asked for.
        if (!isApiError(failure, 'NOT_FOUND')) throw failure;
      });
      forgetAttempt(discarding.id);
      setDiscarding(null);
      reload();
    } catch (failure) {
      setError(errorMessage(failure));
    }
    setBusy(false);
  };

  return (
    <section aria-labelledby="resume-title">
      <h2 id="resume-title">{attempts.some((a) => a.study) ? 'Unfinished sessions' : 'Unfinished exams'}</h2>
      <ul className="resume-list">
        {attempts.map((a, index) => (
          <li key={a.id} className="card">
            <div>
              <p className="code">{a.examCode}</p>
              <p>
                {a.study && <StudyTag />} <strong>{MODE_LABELS[a.mode]}</strong>, {a.answered} of {a.total} answered
              </p>
              <p className="fine">
                {a.deadlineAt ? `Clock running, ends ${formatDateTime(a.deadlineAt)}` : `Untimed, started ${formatDateTime(a.startedAt)}`}
              </p>
            </div>
            <div className="actions">
              <Link to={`/exam/${encodeURIComponent(a.id)}`} className={`button${index ? '' : ' button-primary'}`}>
                Resume
                <span className="sr-only"> {a.examCode}</span>
              </Link>
              <button type="button" className="button" onClick={() => setDiscarding(a)}>
                Discard
                <span className="sr-only"> {a.examCode}</span>
              </button>
            </div>
          </li>
        ))}
      </ul>
      <Dialog
        open={discarding !== null}
        title={discarding?.study ? 'Discard this study session?' : 'Discard this exam?'}
        onClose={() => {
          setDiscarding(null);
          setError('');
        }}
        actions={
          <>
            <button type="button" className="button" onClick={() => setDiscarding(null)}>
              Keep it
            </button>
            <button type="button" className="button button-danger" disabled={busy} onClick={() => void discard()}>
              {busy ? 'Discarding' : discarding?.study ? 'Discard session' : 'Discard exam'}
            </button>
          </>
        }
      >
        {discarding && (
          <p>
            Your {discarding.examCode} session with {discarding.answered} of {discarding.total} answered will be deleted. It
            will not count toward your statistics.
          </p>
        )}
        {error && (
          <div role="alert">
            <Notice tone="error">{error}</Notice>
          </div>
        )}
      </Dialog>
    </section>
  );
}
