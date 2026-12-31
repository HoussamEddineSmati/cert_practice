/** Under a study question: the button that checks it, then what the check found. */
import { useLayoutEffect, useRef } from 'react';
import type { Answer, QuestionFeedback, SessionQuestion } from '../../../../shared/contract.ts';
import { Icon } from '../../components/Icon.tsx';
import { Notice } from '../../components/States.tsx';
import { QuestionView } from '../questions/registry.tsx';
import { Corrections } from '../result/Corrections.tsx';
import { Explanation } from '../result/Explanation.tsx';
import { OUTCOME } from '../result/outcome.ts';
import { CHECKED_EARLIER } from './useStudy.ts';

export function CheckAnswer({ busy, problem, onCheck }: { busy: boolean; problem: string | undefined; onCheck: () => void }) {
  return (
    <div className="study-check">
      {problem && (
        <div role="alert">
          <Notice tone="error">{problem}</Notice>
        </div>
      )}
      {/* Not disabled while busy, so that the focus stays on it if the check fails. */}
      <button type="button" className="button button-primary" aria-disabled={busy} onClick={() => !busy && onCheck()}>
        {busy ? 'Checking' : 'Check answer'}
      </button>
    </div>
  );
}

export function StudyFeedback({ question, answer, feedback, earlier, takeFocus }: {
  question: SessionQuestion;
  answer: Answer | null;
  feedback: QuestionFeedback;
  /** The answer shown is not the one this page was about to send. */
  earlier: boolean;
  /** True when the verdict is news, which the focus goes to and a screen reader reads. */
  takeFocus: () => boolean;
}) {
  const verdict = useRef<HTMLHeadingElement>(null);
  // A layout effect: the control that had the focus has just gone. An ordinary effect runs a moment
  // later, and takes the focus back from someone who has already moved on.
  useLayoutEffect(() => {
    if (!takeFocus()) return;
    verdict.current?.focus({ preventScroll: true });
    verdict.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const outcome = OUTCOME[feedback.outcome];
  const right = feedback.outcome === 'correct';

  return (
    <div className="study-feedback">
      {earlier && <Notice>{CHECKED_EARLIER}</Notice>}
      <h2 ref={verdict} tabIndex={-1} className={`verdict ${right ? 'is-pass' : 'is-fail'}`}>
        <Icon name={outcome.icon} />
        {outcome.word}
      </h2>
      {!right && question.type !== 'single' && question.type !== 'true-false' && question.type !== 'yes-no' && (
        <p className="fine">The point needs every part right.</p>
      )}
      <QuestionView
        question={question}
        answer={answer}
        onChange={() => {}}
        review={{ key: feedback.key, optionNotes: feedback.optionNotes }}
      />
      <Explanation explanation={feedback.explanation} references={feedback.references} />
      <Corrections corrections={feedback.corrections} />
    </div>
  );
}
