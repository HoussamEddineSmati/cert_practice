import { Link } from 'react-router-dom';
import type { AttemptResult } from '../../../../shared/contract.ts';
import { CertName } from '../../components/CertName.tsx';
import { Icon } from '../../components/Icon.tsx';
import { StartFailure } from '../../components/StartFailure.tsx';
import { StudyTag } from '../../components/StudyTag.tsx';
import { ErrorState, Notice, Skeleton } from '../../components/States.tsx';
import { formatDateTime, formatDuration, formatPercent, MODE_LABELS, plural } from '../../lib/format.ts';
import { useStartAttempt } from '../../lib/useStartAttempt.ts';
import { useTitle } from '../../lib/useTitle.ts';
import { AreaTable } from './AreaTable.tsx';
import { useLostChanges } from './useLostChanges.ts';
import { useResult } from './useResult.ts';

export function ResultPage() {
  const { data, error, loading, reload } = useResult();
  useTitle(data?.summary.study ? 'Study result' : 'Exam result');

  return (
    <div className="page result">
      {data ? <Result result={data} /> : loading ? <Skeleton label="Loading your result" /> : <ErrorState error={error} onRetry={reload} />}
    </div>
  );
}

/** The score round its ring, as on the landing page, with the line to reach marked on it. */
function ScoreRing({ percent, line }: { percent: number; line: number | null }) {
  return (
    <div className={line === null ? 'score-ring' : 'score-ring has-line'}>
      <svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">
        <circle className="ring-track" cx="50" cy="50" r="45" />
        {percent > 0 && (
          <circle className="ring-value" cx="50" cy="50" r="45" pathLength="100" strokeDasharray={`${percent} 100`} />
        )}
        {line !== null && <line className="ring-mark" x1="89" y1="50" x2="103" y2="50" transform={`rotate(${line * 3.6} 50 50)`} />}
      </svg>
      <h2 id="score-title">Your score</h2>
      <p className="score-value">{formatPercent(percent)}</p>
      {line !== null && (
        <span className="ring-label" aria-hidden="true">
          {line}% line
        </span>
      )}
    </div>
  );
}

function Result({ result }: { result: AttemptResult }) {
  const { summary } = result;
  const { start, busy, failure } = useStartAttempt();
  const lost = useLostChanges(result);
  const review = `/exam/${encodeURIComponent(summary.id)}/review`;
  const missed = result.incorrect + result.unanswered;
  const needsReview = result.items
    .map((item, index) => ({ item, number: index + 1 }))
    .filter(({ item }) => item.outcome !== 'correct' || item.flagged);

  const retake = (sameQuestions: boolean) => start({ config: result.config, retake: { of: summary.id, sameQuestions } });

  const practiseIncorrect = () =>
    start({
      config: {
        examCode: summary.examCode,
        mode: 'incorrect',
        domainIds: [],
        objectiveIds: [],
        difficulties: [],
        // The server caps this at what is available.
        questionCount: 150,
        timeLimitMinutes: null,
        shuffleQuestions: true,
        shuffleOptions: result.config.shuffleOptions,
        study: summary.study,
      },
    });

  return (
    <>
      <header className="page-head">
        <h1>
          <CertName title={summary.certificationTitle} />
        </h1>
        <p>
          <span className="code">{summary.examCode}</span> {summary.study && <StudyTag />} {MODE_LABELS[summary.mode]}
          {summary.submittedAt ? `, submitted ${formatDateTime(summary.submittedAt)}` : ''}
        </p>
      </header>

      {result.autoSubmitted && (
        <Notice tone="warning">Time ran out, so this exam was submitted automatically with the answers saved at that moment.</Notice>
      )}
      {lost > 0 && (
        <div role="alert">
          <Notice tone="error">
            {plural(lost, 'change')}{' '}
            {result.autoSubmitted
              ? `did not reach the server in time and ${lost === 1 ? 'was' : 'were'} not scored.`
              : `${lost === 1 ? 'was' : 'were'} not saved on the server and ${lost === 1 ? 'was' : 'were'} not scored.`}
          </Notice>
        </div>
      )}

      <section className="score-card card" aria-labelledby="score-title">
        <ScoreRing
          percent={result.scorePercent}
          // A study session has no line to reach.
          line={summary.study || result.passedBenchmark === null ? null : result.benchmarkPercent}
        />
        <div className="score">
          {summary.study ? (
            <p className="fine">
              A study session: the answers were shown as you went, so it does not count toward your averages, best score,
              score history or weak areas.
            </p>
          ) : result.passedBenchmark === null ? null : (
            <>
              <p className={`verdict ${result.passedBenchmark ? 'is-pass' : 'is-fail'}`}>
                <Icon name={result.passedBenchmark ? 'check' : 'cross'} />
                {result.passedBenchmark ? 'Passed' : 'Not passed'}: {result.passedBenchmark ? 'met' : 'below'} the{' '}
                {result.benchmarkPercent}% practice benchmark
              </p>
              <p className="fine">
                This is the share of questions you answered correctly. It is not Microsoft’s score: real exams pass at 700
                on a scaled range up to 1000, and this benchmark does not predict a real result.
              </p>
            </>
          )}
        </div>
        <dl className="score-stats">
          <div>
            <dt>Correct</dt>
            <dd>{result.correct}</dd>
          </div>
          <div>
            <dt>Incorrect</dt>
            <dd>{result.incorrect}</dd>
          </div>
          <div>
            <dt>Unanswered</dt>
            <dd>{result.unanswered}</dd>
          </div>
          <div>
            <dt>Total</dt>
            <dd>{result.total}</dd>
          </div>
          <div>
            <dt>Time taken</dt>
            <dd>{formatDuration(result.timeSpentSeconds)}</dd>
          </div>
        </dl>
      </section>

      <div className="actions">
        <Link to={review} className="button button-primary">
          Review every question
        </Link>
        <button type="button" className="button" disabled={busy} onClick={() => void retake(true)}>
          Retake same questions
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => void retake(false)}>
          Retake with new questions
        </button>
        {missed > 0 && (
          <button type="button" className="button" disabled={busy} onClick={() => void practiseIncorrect()}>
            Practice incorrect
          </button>
        )}
      </div>
      <StartFailure failure={failure} />

      <section aria-label="Breakdown" className="breakdown">
        <AreaTable caption="Score by domain" areas={result.byDomain} />
        <AreaTable caption="Score by objective" areas={result.byObjective} />
      </section>

      <section className="needs-review" aria-labelledby="needs-review-title">
        <h2 id="needs-review-title">Questions to review</h2>
        {needsReview.length ? (
          <>
            <p>{plural(needsReview.length, 'question')} answered incorrectly, left unanswered or marked for review.</p>
            <ul>
              {needsReview.map(({ item, number }) => (
                <li key={item.question.id}>
                  <Link to={`${review}#q-${number}`}>
                    <span className="needs-number">Question {number}</span>
                    <span>{item.question.topic}</span>
                  </Link>
                  <span className={`tag tag-${item.outcome}`}>
                    <Icon name={item.outcome === 'correct' ? 'check' : item.outcome === 'incorrect' ? 'cross' : 'dash'} size={14} />
                    {item.outcome === 'correct' ? 'Correct' : item.outcome === 'incorrect' ? 'Incorrect' : 'Unanswered'}
                  </span>
                  {item.flagged && (
                    <span className="tag">
                      <Icon name="flag" size={14} />
                      Marked
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>Every question was answered correctly and none was marked for review.</p>
        )}
      </section>
    </>
  );
}
