import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { BankQuestion, QuestionGroup, ValidationStatus } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { Icon } from '../../components/Icon.tsx';
import { RichText, SectionBody } from '../../components/RichText.tsx';
import { errorMessage, ErrorState, Notice, Skeleton } from '../../components/States.tsx';
import { capitalize, formatDate, formatDateTime, TYPE_LABELS } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { QuestionView } from '../questions/registry.tsx';
import { STATUSES, statusLabel } from './AdminPage.tsx';
import { useReloadAfterStepUp } from './useReloadAfterStepUp.ts';

export function QuestionDetail({ questionId, onBack, onReviewed }: {
  questionId: string;
  onBack: () => void;
  onReviewed: () => void;
}) {
  const question = useAsync((signal) => api.adminQuestion(questionId, signal), questionId);
  useReloadAfterStepUp(question);
  const { data, error, loading, reload } = question;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <>
      <header className="page-head">
        <p className="breadcrumb">
          <button type="button" className="text-button" onClick={onBack}>
            Back to the question bank
          </button>
        </p>
        <h1 ref={heading} tabIndex={-1}>
          {questionId}
        </h1>
      </header>
      {data ? (
        <Detail
          question={data.question}
          group={data.group}
          onReviewed={() => {
            reload();
            onReviewed();
          }}
        />
      ) : loading ? (
        <Skeleton label="Loading the question" />
      ) : (
        <ErrorState error={error} onRetry={reload} />
      )}
    </>
  );
}

function Detail({ question, group, onReviewed }: { question: BankQuestion; group: QuestionGroup | null; onReviewed: () => void }) {
  const { validation } = question;
  return (
    <div className="admin-detail">
      <article className="card review-card">
        <h2 className="sr-only">The question</h2>
        <p className="fine">
          <span className={`tag status-${validation.status}`}>{statusLabel(validation.status)}</span> {question.examCode},{' '}
          {TYPE_LABELS[question.type]}, {question.difficulty}, {question.topic}.{' '}
          {question.origin === 'generated'
            ? 'Original practice question.'
            : question.source
              ? `From ${question.source.file}, question ${question.source.number}.`
              : 'Imported.'}
        </p>
        {group && (
          <details className="review-group">
            <summary>{group.title}</summary>
            {group.sections.map((section, i) => (
              <div key={i}>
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
          answer={null}
          onChange={() => {}}
          review={{ key: question.key, optionNotes: question.optionNotes, keyOnly: true }}
        />
        <section className="explanation">
          <h2>Explanation</h2>
          {question.explanation ? <SectionBody body={question.explanation} /> : <p>No explanation is recorded.</p>}
        </section>
        {question.references.length > 0 && (
          <section className="references">
            <h2>Documentation</h2>
            <ul>
              {question.references.map((reference) => (
                <li key={reference.url}>
                  <a href={reference.url} target="_blank" rel="noreferrer">
                    {reference.title || reference.url}
                    <Icon name="external" size={14} />
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}
      </article>

      <aside className="admin-side">
        <ReviewForm question={question} onReviewed={onReviewed} />

        <section>
          <h2>Validation</h2>
          <p>{validation.note || 'No note recorded.'}</p>
          {validation.checkedAt && <p className="fine">Checked {formatDate(validation.checkedAt)}</p>}
        </section>

        <section>
          <h2>Corrections</h2>
          {validation.corrections.length ? (
            <ul className="plain">
              {validation.corrections.map((c, i) => (
                <li key={i}>
                  <p>
                    <strong>{capitalize(c.field)}</strong>: {c.reason}
                  </p>
                  <p className="fine">Source said:</p>
                  <p>
                    <RichText text={c.from} />
                  </p>
                  <p className="fine">Changed to:</p>
                  <p>
                    <RichText text={c.to} />
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="quiet">None.</p>
          )}
        </section>

        <section>
          <h2>Evidence</h2>
          {validation.evidence.length ? (
            <ul className="plain">
              {validation.evidence.map((e, i) => (
                <li key={i}>
                  <blockquote cite={e.url}>{e.quote}</blockquote>
                  <a href={e.url} target="_blank" rel="noreferrer">
                    {e.url}
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="quiet">No evidence recorded.</p>
          )}
        </section>

        <section>
          <h2>Review history</h2>
          {validation.history.length ? (
            <ol className="plain">
              {validation.history.map((h, i) => (
                <li key={i} className={h.superseded ? 'is-superseded' : undefined}>
                  <p>
                    <strong>{statusLabel(h.status)}</strong> <time dateTime={h.at}>{formatDateTime(h.at)}</time>
                  </p>
                  <p>{h.note}</p>
                  {h.superseded && (
                    <p>
                      <span className="tag tag-error">No longer applies</span> The content changed after this decision.
                    </p>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className="quiet">No review decision yet.</p>
          )}
        </section>
      </aside>
    </div>
  );
}

function ReviewForm({ question, onReviewed }: { question: BankQuestion; onReviewed: () => void }) {
  const [status, setStatus] = useState<ValidationStatus>(question.validation.status);
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const missing = touched && !note.trim();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!note.trim() || busy) return;
    setBusy(true);
    setResult(null);
    try {
      await api.reviewQuestion(question.id, status, note.trim());
      setNote('');
      setTouched(false);
      setResult({ tone: 'success', text: 'Decision saved.' });
      onReviewed();
    } catch (failure) {
      setResult({ tone: 'error', text: errorMessage(failure) });
    }
    setBusy(false);
  };

  return (
    <form className="card review-form" onSubmit={(event) => void submit(event)} noValidate>
      <h2>Record a decision</h2>
      <label className="field">
        <span>Status</span>
        <select value={status} onChange={(event) => setStatus(event.target.value as ValidationStatus)}>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {statusLabel(s)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Note (required)</span>
        <textarea
          name="note"
          rows={3}
          value={note}
          required
          aria-invalid={missing}
          aria-describedby="note-help"
          onChange={(event) => setNote(event.target.value)}
        />
        <span id="note-help" className={`helper${missing ? ' is-error' : ''}`}>
          {missing ? 'Write what you checked before saving.' : ''}
        </span>
      </label>
      <button type="submit" className="button button-primary" disabled={busy} aria-busy={busy}>
        {busy ? 'Saving' : 'Save decision'}
      </button>
      <div role="status">{result && <Notice tone={result.tone}>{result.text}</Notice>}</div>
    </form>
  );
}
