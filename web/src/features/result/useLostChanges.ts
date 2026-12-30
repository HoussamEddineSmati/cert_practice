import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { Answer, AttemptResult } from '../../../../shared/contract.ts';
import type { ItemValue } from '../exam/reducer.ts';
import { forgetAttempt, mirrorKey, readMirror, validValues } from '../exam/saveQueue.ts';

/** The same selection, whatever order it was recorded in. Sequence matters only for ordering. */
function canonical(answer: Answer | null): string {
  if (!answer) return '';
  if (answer.type === 'choice') return JSON.stringify([...answer.optionIds].sort());
  if (answer.type === 'matching') return JSON.stringify(Object.entries(answer.pairs).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify(answer.order);
}

/** Changes made here that the submitted attempt does not hold. */
export function countLost(unsent: Record<string, ItemValue>, result: AttemptResult): number {
  return result.items.filter(({ question, answer, flagged }) => {
    const value = unsent[question.id];
    return value !== undefined && (value.flagged !== flagged || canonical(value.answer) !== canonical(answer));
  }).length;
}

/**
 * Compares whatever this browser still holds for a finished attempt with what was scored, then
 * clears it. The values travel on in the history entry, so a refresh keeps the message.
 */
export function useLostChanges(result: AttemptResult): number {
  const location = useLocation();
  const navigate = useNavigate();
  const attemptId = result.summary.id;
  const carried = (location.state as { unsent?: unknown } | null)?.unsent;
  const [unsent] = useState(() => (carried ? validValues(carried) : readMirror(mirrorKey(attemptId))));

  useEffect(() => {
    forgetAttempt(attemptId);
    if (!carried && Object.keys(unsent).length) {
      navigate(location, { replace: true, state: { ...(location.state as object | null), unsent } });
    }
  }, [attemptId]);

  return countLost(unsent, result);
}
