/** Checking answers in a study session. An exam has nothing to check and nothing here runs for it. */
import { useEffect, useRef, useState } from 'react';
import type { Answer, AttemptSession, QuestionFeedback, SessionQuestion } from '../../../../shared/contract.ts';
import { isApiError } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { errorMessage } from '../../components/States.tsx';
import { plural } from '../../lib/format.ts';
import { isPartial, type ItemValue } from './reducer.ts';
import { forgetAttempt, type SaveQueue, type SaveStatus } from './saveQueue.ts';

function incomplete(question: SessionQuestion): string {
  if (question.type === 'matching') return 'Choose a value for every item first.';
  if (question.type === 'ordering') {
    return `Place ${plural(question.selectCount ?? question.options.length, 'item')} in your answer first.`;
  }
  const count = question.type === 'multiple' ? (question.selectCount ?? 1) : 1;
  return count > 1 ? `Choose ${plural(count, 'answer')} first.` : 'Choose an answer first.';
}

export const CHECKED_EARLIER = 'This question was already checked with your earlier answer.';

/** Choices are a set: the order in which they were picked is no difference. */
function sameAnswer(a: Answer, b: Answer): boolean {
  const spelled = (answer: Answer) => {
    if (answer.type === 'choice') return JSON.stringify([...answer.optionIds].sort());
    return JSON.stringify(answer.type === 'ordering' ? answer.order : Object.entries(answer.pairs).sort());
  };
  return spelled(a) === spelled(b);
}

export function useStudy(
  session: AttemptSession,
  queue: SaveQueue,
  saveStatus: SaveStatus,
  restore: (questionId: string, answer: Answer | null) => ItemValue | undefined,
) {
  const [checked, setChecked] = useState<Record<string, QuestionFeedback>>(session.checked);
  const [busy, setBusy] = useState<string[]>([]);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [gone, setGone] = useState(false);
  /** Locked with an answer other than the one this page was about to send. */
  const [earlier, setEarlier] = useState<string[]>([]);
  const inFlight = useRef(new Set<string>());
  const locked = useRef(new Set(Object.keys(session.checked)));
  /** Checked a moment ago: their verdict is still to be read out. */
  const news = useRef(new Set<string>());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /**
   * A reply that arrives now is not this screen's to act on: the queue may be shared with a newer
   * screen, whose answer it would overwrite. That one hears of the lock from the server itself.
   */
  const stale = () => queue.takenOver || !mounted.current;

  const say = (questionId: string, problem: string) =>
    setProblems((current) => ({ ...current, [questionId]: problem }));

  /**
   * The server's locked answer takes the place of what is here; a mark made here is still wanted.
   * `flagged` is the server's mark, where it is known.
   */
  const lock = (questionId: string, feedback: QuestionFeedback, differs: boolean, flagged?: boolean) => {
    if (!locked.current.has(questionId)) {
      locked.current.add(questionId);
      news.current.add(questionId);
      if (differs) setEarlier((current) => [...current, questionId]);
    }
    const mine = restore(questionId, feedback.answer);
    // An unconfirmed change carries what the server may refuse: it is replaced, never sent as it was.
    const unsent = questionId in queue.pendingValues();
    // Refused changes are over with. One that may be on its way is followed by the new value instead.
    if (flagged !== undefined) queue.discard([questionId]);
    if (mine && (flagged === undefined ? unsent : mine.flagged !== flagged)) queue.enqueue(questionId, mine);
    setChecked((current) => ({ ...current, [questionId]: feedback }));
  };

  // A refused change may mean the question was locked without this page hearing of it.
  const refused = saveStatus.rejected.join(' ');
  /** Takes over what the server holds for whichever refused questions it has locked. */
  const catchUp = () => {
    if (!session.config.study || !refused) return;
    api.attempt(session.id).then(
      (fresh) => {
        if (stale()) return;
        for (const id of refused.split(' ')) {
          const feedback = fresh.checked?.[id];
          if (feedback) lock(id, feedback, true, fresh.items.find((item) => item.questionId === id)?.flagged);
        }
      },
      // Tried again by "Retry now".
      () => {},
    );
  };
  useEffect(catchUp, [refused]);

  const check = async (question: SessionQuestion, answer: Answer | null) => {
    const { id } = question;
    if (inFlight.current.has(id)) return;
    if (!answer || isPartial(question, answer)) return say(id, incomplete(question));
    inFlight.current.add(id);
    setBusy((current) => [...current, id]);
    say(id, '');
    try {
      const feedback = await api.checkAnswer(session.id, id, answer);
      if (stale()) return;
      // An earlier try, or another device, may have been the one that counted.
      lock(id, feedback, !sameAnswer(answer, feedback.answer));
    } catch (failure) {
      if (stale()) return;
      if (isApiError(failure, 'ATTEMPT_FINISHED')) return queue.finish();
      if (isApiError(failure, 'NOT_FOUND') && failure.status === 404) {
        forgetAttempt(session.id);
        return setGone(true);
      }
      const unanswered = !isApiError(failure) || failure.status === 0 || failure.status >= 500;
      say(
        id,
        unanswered
          ? 'Your answer could not be checked. Check the connection and try again.'
          : `Your answer was not checked. ${errorMessage(failure)}`,
      );
    } finally {
      inFlight.current.delete(id);
      setBusy((current) => current.filter((other) => other !== id));
    }
  };

  return {
    checked,
    busy,
    problems,
    gone,
    earlier,
    check,
    catchUp,
    dismiss: (questionId: string) => {
      if (problems[questionId]) say(questionId, '');
    },
    /** True once, for a verdict that has just arrived. */
    takeNews: (questionId: string) => news.current.delete(questionId),
  };
}
