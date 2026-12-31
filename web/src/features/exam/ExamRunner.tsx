import { useEffect, useRef, useState } from 'react';
import { useNavigationType } from 'react-router-dom';
import type { AttemptSession } from '../../../../shared/contract.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { RichText } from '../../components/RichText.tsx';
import { Notice } from '../../components/States.tsx';
import { ThemeToggle } from '../../components/Layout.tsx';
import { formatClock } from '../../lib/format.ts';
import { QuestionView } from '../questions/registry.tsx';
import { AttemptGone } from './AttemptGone.tsx';
import { CaseStudyPanel, ScenarioContext } from './CaseStudy.tsx';
import { CheckAnswer, StudyFeedback } from './StudyFeedback.tsx';
import { useCountdown } from './countdown.ts';
import { ExamBanners, saveFailureText } from './ExamBanners.tsx';
import { QuestionMap } from './QuestionMap.tsx';
import { progressOf, type ItemValue } from './reducer.ts';
import type { SaveQueue } from './saveQueue.ts';
import { SubmitDialog } from './SubmitDialog.tsx';
import { useBarHeight } from './useBarHeight.ts';
import { useExam } from './useExam.ts';
import { useExit } from './useExit.ts';
import { useSaveNews } from './useSaveNews.ts';
import { CHECKED_EARLIER, useStudy } from './useStudy.ts';
import { useSubmit } from './useSubmit.ts';

interface Props {
  session: AttemptSession;
  queue: SaveQueue;
  unsaved: Record<string, ItemValue>;
  /** Server clock minus device clock, in ms. */
  offset: number;
}

type Panel = 'map' | 'submit' | 'exit' | null;

/** The layout in which a case study sits above its question, as in exam.css. */
const STACKED = '(max-width: 64rem)';

export function ExamRunner({ session, queue, unsaved, offset }: Props) {
  const { state, saveStatus, answer, toggleFlag, goto, setTab, restore } = useExam(session, queue, unsaved);
  const { study } = session.config;
  const studying = useStudy(session, queue, saveStatus, restore);
  const { remaining, announcement } = useCountdown(session.deadlineAt, offset);
  const timeUp = remaining !== null && remaining <= 0;
  const submission = useSubmit(session.id, queue, timeUp, study);
  const leave = useExit(queue);
  const [panel, setPanel] = useState<Panel>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const card = useRef<HTMLElement>(null);
  const commands = useRef<HTMLElement>(null);
  const shownIndex = useRef(state.index);
  const [focusRequest, setFocusRequest] = useState(0);
  const [cleared, setCleared] = useState(0);
  useBarHeight(commands);
  // Started or resumed from a page of the app, as opposed to a load of this address.
  const arrived = useNavigationType() !== 'POP';
  useEffect(() => {
    if (arrived) heading.current?.focus({ preventScroll: true });
  }, []);

  const question = session.questions[state.index];
  const group = session.groups.find((g) => g.id === question?.groupId) ?? null;
  const progress = progressOf(state, session.questions);
  const total = state.order.length;
  const last = state.index >= total - 1;
  const rejected = saveStatus.rejected.map((id) => state.order.indexOf(id) + 1).sort((a, b) => a - b);
  const saveNews = useSaveNews(saveStatus, rejected.length ? saveFailureText(rejected) : '');
  const spoken = [announcement, saveNews];

  // Move focus to the heading after navigating between questions.
  useEffect(() => {
    if (shownIndex.current === state.index && !focusRequest) return;
    shownIndex.current = state.index;
    heading.current?.focus({ preventScroll: true });
    // Above a question, a case study can fill a small screen: bring the question itself into view.
    if (group?.kind === 'case-study' && window.matchMedia?.(STACKED).matches) {
      card.current?.scrollIntoView?.({ block: 'start' });
    } else window.scrollTo?.(0, 0);
  }, [state.index, focusRequest]);

  // The button that cleared the answer is gone: carry on at the first answer control.
  useEffect(() => {
    if (cleared) card.current?.querySelector<HTMLElement>('fieldset :is(input, select, button):not(:disabled)')?.focus();
  }, [cleared]);

  // When time runs out the dialogs have nothing left to offer, unless a submission is on its way.
  useEffect(() => {
    if (!timeUp) return;
    leave.cancel();
    setPanel((current) => (current === 'submit' && submission.phase === 'submitting' ? current : null));
  }, [timeUp]);

  if (saveStatus.gone || submission.gone || studying.gone) return <AttemptGone study={study} />;
  if (!question) return null;
  const item = state.items[question.id] ?? { answer: null, flagged: false };
  const low = remaining !== null && remaining <= 5 * 60_000;
  const feedback = studying.checked[question.id];
  // While studying, checking the answer is the thing to do: until then nothing else is primary.
  const unchecked = study && !feedback;
  const checking = studying.busy.includes(question.id);
  const checkedCount = Object.keys(studying.checked).length;
  const finishLabel = study ? 'Finish studying' : 'Finish exam';

  /** False when a submission has already been sent and the dialog must stay. */
  const closeSubmit = () => {
    if (!submission.cancel()) return false;
    submission.clearError();
    setPanel(null);
    return true;
  };

  const closeExit = () => {
    leave.cancel();
    setPanel(null);
  };

  const jump = (index: number) => {
    if (panel === 'submit' && !closeSubmit()) return;
    setPanel(null);
    goto(index);
    setFocusRequest((n) => n + 1);
  };

  const clearAnswer = () => {
    answer(question.id, null);
    setCleared((n) => n + 1);
  };

  const saveLabel = saveStatus.failed ? 'Not saved' : saveStatus.pending ? 'Saving' : 'Saved';

  return (
    <div className="exam">
      <header className="topbar exam-head">
        <div className="exam-title">
          <span className="exam-code">{session.config.examCode}</span>
          <span className="exam-name">{session.certificationTitle}</span>
        </div>
        <div className={`exam-timer${low ? ' is-low' : ''}`}>
          <Icon name={low ? 'alert' : 'clock'} />
          {remaining === null ? (
            <span>{study ? 'Study mode' : 'Untimed'}</span>
          ) : (
            <span role="timer" aria-label={`Time remaining ${formatClock(remaining)}`}>
              <span className="exam-time">{formatClock(remaining)}</span>
              <span className="exam-time-note">{low ? ' time is short' : ' remaining'}</span>
            </span>
          )}
        </div>
        <div className="exam-head-actions">
          <ThemeToggle />
          <button type="button" className="button button-small" onClick={() => setPanel('exit')}>
            Exit
          </button>
        </div>
      </header>

      <section className="exam-progress" aria-label="Progress">
        <progress max={total} value={progress.answered} aria-label="Questions answered" />
        <p>
          <span>
            {progress.answered} of {total} answered
            {study && `, ${checkedCount} checked`}
          </span>
          <span className={`save-state${saveStatus.failed ? ' is-failed' : ''}`}>
            <Icon name={saveStatus.failed ? 'alert' : saveStatus.pending ? 'clock' : 'check'} size={14} />
            {saveLabel}
          </span>
        </p>
      </section>

      <p className="sr-only" aria-live="assertive">
        {announcement}
      </p>
      {/* A failure is announced by the banner; this says when it is over. */}
      <p className="sr-only" role="status">
        {saveStatus.failed ? '' : saveNews}
      </p>
      {study && (
        <p className="sr-only" aria-live="polite">
          {studying.earlier.includes(question.id) ? CHECKED_EARLIER : ''}
        </p>
      )}

      <ExamBanners
        timeUp={timeUp}
        submitError={submission.error}
        saveStatus={saveStatus}
        rejected={rejected}
        study={study}
        onRetry={() => {
          queue.retryNow();
          studying.catchUp();
        }}
        onGoto={jump}
      />

      <main className={`exam-main${group?.kind === 'case-study' ? ' has-case' : ''}`}>
        {group?.kind === 'case-study' && (
          <CaseStudyPanel
            key={group.id}
            group={group}
            active={state.tabs[group.id] ?? 0}
            onSelect={(index) => setTab(group.id, index)}
          />
        )}
        <article className="exam-question" ref={card}>
          {group?.kind === 'scenario' && <ScenarioContext group={group} />}
          <div className="question-head">
            <h1 ref={heading} tabIndex={-1}>
              Question {state.index + 1} <span className="question-total">of {total}</span>
            </h1>
            {feedback && (
              <span className="tag">
                <Icon name="lock" size={14} />
                Answer locked
              </span>
            )}
            {item.flagged && (
              <span className="tag tag-flag">
                <Icon name="flag" size={14} />
                Marked for review
              </span>
            )}
          </div>
          <p className="stem">
            <RichText text={question.stem} />
          </p>
          {feedback ? (
            <StudyFeedback
              key={question.id}
              question={question}
              answer={item.answer}
              feedback={feedback}
              earlier={studying.earlier.includes(question.id)}
              takeFocus={() => studying.takeNews(question.id)}
            />
          ) : (
            <>
              <QuestionView
                question={question}
                answer={item.answer}
                onChange={(value) => {
                  studying.dismiss(question.id);
                  answer(question.id, value);
                }}
                disabled={timeUp || checking}
              />
              {study && (
                <CheckAnswer
                  busy={checking}
                  problem={studying.problems[question.id]}
                  onCheck={() => void studying.check(question, item.answer)}
                />
              )}
              {item.answer && !timeUp && !checking && (
                <button type="button" className="text-button" onClick={clearAnswer}>
                  Clear answer
                </button>
              )}
            </>
          )}
        </article>
      </main>

      <nav className="exam-commands" aria-label={study ? 'Session commands' : 'Exam commands'} ref={commands}>
        <button type="button" className="command" onClick={() => jump(state.index - 1)} disabled={state.index === 0}>
          <Icon name="previous" />
          <span>Previous</span>
        </button>
        <button
          type="button"
          className="command command-flag"
          aria-pressed={item.flagged}
          aria-label="Mark for Review"
          disabled={timeUp}
          onClick={() => toggleFlag(question.id)}
        >
          <Icon name="flag" />
          <span className="command-long">Mark for Review</span>
          <span className="command-short">Mark</span>
        </button>
        <button type="button" className="command" onClick={() => setPanel('map')} aria-haspopup="dialog" aria-label="Question list">
          <Icon name="grid" />
          <span className="command-long">Question list</span>
          <span className="command-short">List</span>
        </button>
        <button
          type="button"
          className={`command command-finish${last && !unchecked ? ' is-primary' : ''}`}
          onClick={() => setPanel('submit')}
          aria-haspopup="dialog"
          aria-label={finishLabel}
        >
          <Icon name="check" />
          <span className="command-long">{finishLabel}</span>
          <span className="command-short">Finish</span>
        </button>
        <button type="button" className={`command${last || unchecked ? '' : ' is-primary'}`} onClick={() => jump(state.index + 1)} disabled={last}>
          <span>Next</span>
          <Icon name="next" />
        </button>
      </nav>

      <Dialog
        open={panel === 'map'}
        wide
        title="Question list"
        announcements={spoken}
        onClose={() => setPanel(null)}
        actions={
          <button type="button" className="button button-primary" onClick={() => setPanel('submit')}>
            {finishLabel}
          </button>
        }
      >
        <QuestionMap state={state} checked={study ? studying.checked : undefined} onSelect={jump} />
      </Dialog>

      <SubmitDialog
        study={study}
        open={panel === 'submit'}
        total={total}
        progress={progress}
        phase={submission.phase}
        error={submission.error}
        rejected={rejected}
        announcements={spoken}
        onClose={closeSubmit}
        onGoto={jump}
        onSubmit={() => void submission.submit()}
        onSubmitWithout={() => void submission.submitWithoutRejected()}
      />

      <Dialog
        open={panel === 'exit'}
        title={study ? 'Leave this study session?' : 'Leave this exam?'}
        announcements={spoken}
        onClose={closeExit}
        actions={
          <>
            <button type="button" className="button" onClick={closeExit}>
              Keep working
            </button>
            {leave.phase === 'unsaved' ? (
              <button type="button" className="button button-primary" onClick={leave.leaveAnyway}>
                Leave anyway
              </button>
            ) : (
              <button type="button" className="button button-primary" onClick={leave.exit} disabled={leave.phase === 'saving'}>
                {leave.phase === 'saving' ? 'Saving' : 'Save and exit'}
              </button>
            )}
          </>
        }
      >
        <p>You can resume this {study ? 'session' : 'exam'} from the dashboard.</p>
        {session.deadlineAt && (
          <p>
            <strong>The clock keeps running while you are away.</strong> When it reaches zero the exam is submitted with
            the answers saved at that moment.
          </p>
        )}
        {leave.phase === 'unsaved' && (
          <Notice tone="error">
            Some changes have not reached the server. They are kept on this device and sent when you open the{' '}
            {study ? 'session' : 'exam'} again
            {session.deadlineAt ? ', if there is still time.' : '.'}
          </Notice>
        )}
      </Dialog>
    </div>
  );
}
