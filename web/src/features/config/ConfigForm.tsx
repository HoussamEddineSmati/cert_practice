import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { AttemptMode, CertificationDetail, Domain } from '../../../../shared/contract.ts';
import { StartFailure } from '../../components/StartFailure.tsx';
import { Notice } from '../../components/States.tsx';
import { Switch } from '../../components/Switch.tsx';
import { capitalize, MODE_LABELS, plural } from '../../lib/format.ts';
import { useStartAttempt } from '../../lib/useStartAttempt.ts';
import { UnfinishedSessions } from './UnfinishedSessions.tsx';
import { checkConfig, DIFFICULTIES, initialDraft, MAX_MINUTES, MAX_QUESTIONS, poolCount, withModeDefaults } from './configModel.ts';

export function ConfigForm({ detail }: { detail: CertificationDetail }) {
  const [params] = useSearchParams();
  const [draft, setDraft] = useState(() => initialDraft(detail, params));
  const { start, busy, failure } = useStartAttempt();
  const check = checkConfig(draft, detail);
  const empty = detail.eligibleQuestions === 0;
  const emptyReason = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const startPanel = useRef<HTMLDivElement>(null);
  useStartPanel(heading, startPanel);

  const modes: AttemptMode[] = [
    'full',
    'custom',
    ...(detail.incorrectCount > 0 ? (['incorrect'] as const) : []),
    ...(detail.flaggedCount > 0 ? (['flagged'] as const) : []),
  ];

  const modeHint: Record<AttemptMode, string> = {
    full: 'Questions spread across domains by Microsoft’s weights, with a case study when the exam has one that fits the length.',
    custom: 'Choose objectives, difficulty and length.',
    incorrect: `${plural(detail.incorrectCount, 'question')} you last answered wrong or skipped.`,
    flagged: `${plural(detail.flaggedCount, 'question')} you marked in your latest attempts.`,
  };

  const setObjectives = (ids: string[], on: boolean) =>
    setDraft((current) => {
      const next = new Set(current.objectiveIds);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return { ...current, objectiveIds: [...next] };
    });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const { config } = check;
    if (config) void start({ config });
  };

  if (empty) {
    return (
      <div className="config-form card">
        <h2>Your practice session</h2>
        <UnfinishedSessions examCode={detail.examCode} />
        <div id={emptyReason}>
          <Notice>There are no practice questions for this exam yet, so it cannot be started.</Notice>
        </div>
        <button type="button" className="button" disabled aria-describedby={emptyReason}>
          Coming soon
        </button>
      </div>
    );
  }

  return (
    <form className="config-form card" onSubmit={submit} noValidate>
      <h2 ref={heading}>Your practice session</h2>
      <p className="fine">These are your settings for practice. They are not Microsoft’s exam rules.</p>

      <UnfinishedSessions examCode={detail.examCode} />

      <fieldset>
        <legend>Exam or study</legend>
        <div className="kinds">
          {[false, true].map((study) => (
            <label key={String(study)} className="choice">
              <input
                type="radio"
                name="practice"
                checked={draft.study === study}
                onChange={() => setDraft((current) => ({ ...current, study }))}
              />
              <span>
                <strong>{study ? 'Study' : 'Exam'}</strong>
                <span className="fine">
                  {study
                    ? 'Explanation after each question. No time limit, and no score in your averages.'
                    : 'Score and explanations after you submit. Can be timed.'}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="modes">
        <legend>Kind of session</legend>
        {modes.map((mode) => (
          <label key={mode} className="choice">
            <input
              type="radio"
              name="mode"
              checked={draft.mode === mode}
              onChange={() => setDraft((current) => withModeDefaults(current, mode, detail))}
            />
            <span>
              <strong>{MODE_LABELS[mode]}</strong>
              <span className="fine">{modeHint[mode]}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {draft.mode === 'custom' && (
        <>
          <fieldset>
            <legend>Domains and objectives</legend>
            <p className="fine">Nothing ticked means all of them. Counts are questions in the bank.</p>
            {detail.domains.map((domain) => (
              <DomainPicker
                key={domain.id}
                domain={domain}
                detail={detail}
                selected={draft.objectiveIds}
                onChange={setObjectives}
              />
            ))}
          </fieldset>
          <fieldset>
            <legend>Difficulty</legend>
            <p className="fine">Nothing ticked means any.</p>
            <div className="choice-row">
              {DIFFICULTIES.map((level) => (
                <label key={level} className="choice">
                  <input
                    type="checkbox"
                    checked={draft.difficulties.includes(level)}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        difficulties: event.target.checked
                          ? [...current.difficulties, level]
                          : current.difficulties.filter((d) => d !== level),
                      }))
                    }
                  />
                  <span>{capitalize(level)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </>
      )}

      <div className="field-row">
        <label className="field">
          <span>Questions</span>
          <input
            type="number"
            inputMode="numeric"
            name="count"
            min={1}
            max={MAX_QUESTIONS}
            value={draft.count}
            aria-invalid={Boolean(check.errors.count)}
            aria-describedby="count-help"
            onChange={(event) => setDraft((current) => ({ ...current, count: event.target.value }))}
          />
          <span id="count-help" className={`helper${check.errors.count ? ' is-error' : ''}`}>
            {check.errors.count ?? ''}
          </span>
        </label>
        {!draft.study && (
          <div className="field">
            <label htmlFor="minutes">Time limit in minutes</label>
            <input
              id="minutes"
              type="number"
              inputMode="numeric"
              name="minutes"
              min={1}
              max={MAX_MINUTES}
              value={draft.timed ? draft.minutes : ''}
              disabled={!draft.timed}
              aria-invalid={Boolean(check.errors.minutes)}
              aria-describedby="minutes-help"
              onChange={(event) => setDraft((current) => ({ ...current, minutes: event.target.value }))}
            />
            <Switch
              checked={!draft.timed}
              onChange={(event) => setDraft((current) => ({ ...current, timed: !event.target.checked }))}
            >
              Untimed
            </Switch>
            <span id="minutes-help" className={`helper${check.errors.minutes ? ' is-error' : ''}`}>
              {check.errors.minutes ?? ''}
            </span>
          </div>
        )}
      </div>

      <fieldset className="shuffles">
        <legend>Shuffling</legend>
        <div className="choice-row">
          <Switch
            checked={draft.shuffleQuestions}
            onChange={(event) => setDraft((current) => ({ ...current, shuffleQuestions: event.target.checked }))}
          >
            Shuffle questions
          </Switch>
          <Switch
            checked={draft.shuffleOptions}
            onChange={(event) => setDraft((current) => ({ ...current, shuffleOptions: event.target.checked }))}
          >
            Shuffle options
          </Switch>
        </div>
      </fieldset>

      {check.errors.filters && <Notice tone="error">{check.errors.filters}</Notice>}
      {check.notice && <Notice>{check.notice}</Notice>}
      <div className="config-start" ref={startPanel}>
        <p className="matching-count" role="status">
          <strong>{check.available}</strong> matching {check.available === 1 ? 'question' : 'questions'}
        </p>
        {draft.timed && !draft.study && (
          <p className="fine">The clock starts now and keeps running if you close the page, as it would in a real exam.</p>
        )}
        <StartFailure failure={failure} />
        <button type="submit" className="button button-primary button-large" disabled={busy || !check.config} aria-busy={busy}>
          {busy ? 'Starting' : draft.study ? 'Start studying' : 'Start exam'}
        </button>
      </div>
    </form>
  );
}

/**
 * The start panel against the form it floats over. It is marked once the form's heading is clear above
 * the place where it would pin, which is what a narrow screen waits for, so that it never lies over the
 * top of its own form. And the control with the keyboard's focus is scrolled out from under it: a
 * browser leaves one that is only partly hidden where it is.
 */
function useStartPanel(heading: RefObject<HTMLElement | null>, panel: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const [title, bar] = [heading.current, panel.current];
    const form = bar?.parentElement;
    if (!title || !bar || !form) return;
    const update = () =>
      bar.classList.toggle('can-pin', title.getBoundingClientRect().bottom <= window.innerHeight - bar.offsetHeight);
    const uncover = () => {
      const focused = document.activeElement;
      if (!focused || !form.contains(focused) || bar.contains(focused) || !focused.matches(':focus-visible')) return;
      if (getComputedStyle(bar).position !== 'sticky') return;
      // The words of a choice or a switch are part of it; the focus ring takes a little more.
      const box = (focused.closest('label') ?? focused).getBoundingClientRect();
      const under = box.bottom + 8 - bar.getBoundingClientRect().top;
      if (under > 0) window.scrollBy(0, under);
    };
    let frame = 0;
    // After the browser's own scrolling to what was focused.
    const settle = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        update();
        uncover();
      });
    };
    update();
    form.addEventListener('focusin', settle);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const observes = typeof ResizeObserver === 'function';
    // The panel growing can cover what has the focus; the page above it arriving only moves the point.
    const panelSize = observes ? new ResizeObserver(settle) : null;
    const pageSize = observes ? new ResizeObserver(update) : null;
    panelSize?.observe(bar);
    pageSize?.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      form.removeEventListener('focusin', settle);
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      panelSize?.disconnect();
      pageSize?.disconnect();
    };
  }, [heading, panel]);
}

function DomainPicker({ domain, detail, selected, onChange }: {
  domain: Domain;
  detail: CertificationDetail;
  selected: string[];
  onChange: (ids: string[], on: boolean) => void;
}) {
  const ids = domain.objectives.map((o) => o.id);
  const chosen = ids.filter((id) => selected.includes(id)).length;
  const all = ids.length > 0 && chosen === ids.length;
  return (
    <div className="domain-picker">
      <label className="choice">
        <input
          type="checkbox"
          checked={all}
          ref={(node) => {
            if (node) node.indeterminate = chosen > 0 && !all;
          }}
          onChange={(event) => onChange(ids, event.target.checked)}
        />
        <span>
          <strong>{domain.name}</strong>
        </span>
        <span className="num fine">{poolCount(detail.pool, ids, [])}</span>
      </label>
      <details open={chosen > 0 && !all}>
        <summary>
          {plural(ids.length, 'objective')}
          <span className="sr-only"> in {domain.name}</span>
        </summary>
        {domain.objectives.map((objective) => (
          <label key={objective.id} className="choice">
            <input
              type="checkbox"
              checked={selected.includes(objective.id)}
              onChange={(event) => onChange([objective.id], event.target.checked)}
            />
            <span>{objective.name}</span>
            <span className="num fine">{poolCount(detail.pool, [objective.id], [])}</span>
          </label>
        ))}
      </details>
    </div>
  );
}
