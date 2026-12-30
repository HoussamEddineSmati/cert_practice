import { useEffect } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import type { AttemptResult, QuestionGroup, ReviewItem } from '../../../../shared/contract.ts';
import { Icon } from '../../components/Icon.tsx';
import { RichText, SectionBody } from '../../components/RichText.tsx';
import { EmptyState, ErrorState, Skeleton } from '../../components/States.tsx';
import { capitalize, TYPE_LABELS } from '../../lib/format.ts';
import { useTitle } from '../../lib/useTitle.ts';
import { QuestionView } from '../questions/registry.tsx';
import { useResult } from './useResult.ts';

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'incorrect', label: 'Incorrect' },
  { value: 'unanswered', label: 'Unanswered' },
  { value: 'flagged', label: 'Flagged' },
] as const;

type Filter = (typeof FILTERS)[number]['value'];

const matches = (item: ReviewItem, filter: Filter) =>
  filter === 'all' || (filter === 'flagged' ? item.flagged : item.outcome === filter);

export function ReviewPage() {
  const { id, data, error, loading, reload } = useResult();
  useTitle('Review answers');

  return (
    <div className="page review">
      {data ? (
        <Review result={data} attemptId={id} />
      ) : loading ? (
        <Skeleton label="Loading your answers" />
      ) : (
        <ErrorState error={error} onRetry={reload} />
      )}
    </div>
  );
}

function Review({ result, attemptId }: { result: AttemptResult; attemptId: string }) {
  const [params, setParams] = useSearchParams();
  const { hash, state } = useLocation();
  const requested = params.get('show');
  const filter: Filter = FILTERS.some((f) => f.value === requested) ? (requested as Filter) : 'all';
  const items = result.items.map((item, index) => ({ item, number: index + 1 })).filter(({ item }) => matches(item, filter));
  const objectiveName = new Map(result.byObjective.map((area) => [area.id, area.name]));

  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView();
  }, [hash]);

  return (
    <>
      <header className="page-head">
        <h1>Review your answers</h1>
        <p>
          <span className="code">{result.summary.examCode}</span> {result.summary.certificationTitle}.{' '}
          <Link to={`/exam/${encodeURIComponent(attemptId)}/result`}>Back to the result</Link>
        </p>
      </header>

      <div className="segmented" role="group" aria-label="Show questions">
        {FILTERS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={filter === option.value}
            onClick={() => setParams(option.value === 'all' ? {} : { show: option.value }, { replace: true, state })}
          >
            {option.label} <span className="count">{result.items.filter((item) => matches(item, option.value)).length}</span>
          </button>
        ))}
      </div>

      {items.length ? (
        items.map(({ item, number }) => (
          <ReviewCard
            key={item.question.id}
            item={item}
            number={number}
            group={result.groups.find((g) => g.id === item.question.groupId) ?? null}
            objective={objectiveName.get(item.question.objectiveId)}
          />
        ))
      ) : (
        <EmptyState title="Nothing matches this filter">No question in this attempt is in this group.</EmptyState>
      )}
    </>
  );
}

const OUTCOME = {
  correct: { icon: 'check', word: 'Correct' },
  incorrect: { icon: 'cross', word: 'Incorrect' },
  unanswered: { icon: 'dash', word: 'Unanswered' },
} as const;

export function ReviewCard({ item, number, group, objective }: {
  item: ReviewItem;
  number: number;
  group: QuestionGroup | null;
  objective: string | undefined;
}) {
  const { question } = item;
  const outcome = OUTCOME[item.outcome];
  return (
    <article className="review-card card" id={`q-${number}`} aria-labelledby={`q-${number}-title`}>
      <header className="review-head">
        <h2 id={`q-${number}-title`}>Question {number}</h2>
        <span className={`tag tag-${item.outcome}`}>
          <Icon name={outcome.icon} size={14} />
          {outcome.word}
        </span>
        {item.flagged && (
          <span className="tag">
            <Icon name="flag" size={14} />
            Marked for review
          </span>
        )}
      </header>
      <p className="fine">
        {question.origin === 'generated'
          ? 'Original practice question, not a Microsoft exam question.'
          : `Imported from your practice file${question.source ? `, question ${question.source.number}` : ''}.`}{' '}
        {TYPE_LABELS[question.type]}, {question.difficulty} difficulty.
      </p>

      {group && (
        <details className="review-group">
          <summary>
            {group.kind === 'case-study' ? 'Case study' : 'Scenario'}: {group.title}
          </summary>
          {group.sections.map((section, index) => (
            <div key={index}>
              <h3>{section.title}</h3>
              <SectionBody body={section.body} />
            </div>
          ))}
        </details>
      )}

      <p className="stem">
        <RichText text={question.stem} />
      </p>
      <QuestionView
        question={question}
        answer={item.answer}
        onChange={() => {}}
        review={{ key: question.key, optionNotes: question.optionNotes }}
      />

      <section className="explanation">
        <h3>Explanation</h3>
        {question.explanation ? <SectionBody body={question.explanation} /> : <p>No explanation is recorded.</p>}
      </section>

      {question.references.length > 0 && (
        <section className="references">
          <h3>Documentation</h3>
          <ul>
            {question.references.map((reference) => (
              <li key={reference.url}>
                <a href={reference.url} target="_blank" rel="noreferrer">
                  {reference.title || reference.url}
                  <Icon name="external" size={14} />
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}

      {question.corrections.length > 0 && (
        <section className="corrections">
          <h3>Corrections to the supplied source</h3>
          <p className="fine">
            Option letters quoted here, such as a or b, are the letters in the source file. This review shows options
            without letters and may list them in another order.
          </p>
          <ul>
            {question.corrections.map((correction, index) => (
              <li key={index}>
                <p>
                  <strong>{capitalize(correction.field)}</strong>: {correction.reason}
                </p>
                <dl>
                  <div>
                    <dt>Source said</dt>
                    <dd>
                      <RichText text={correction.from} />
                    </dd>
                  </div>
                  <div>
                    <dt>Changed to</dt>
                    <dd>
                      <RichText text={correction.to} />
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </section>
      )}
      <dl className="review-meta">
        <div>
          <dt>Objective</dt>
          <dd>{objective ?? question.objectiveId}</dd>
        </div>
        <div>
          <dt>Validation</dt>
          <dd>{capitalize(question.validationStatus.replace('-', ' '))}</dd>
        </div>
      </dl>
    </article>
  );
}
