import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Answer, AttemptSession } from '../../../../shared/contract.ts';
import { examReducer, initExamState, type ExamAction, type ExamState, type ItemValue } from './reducer.ts';
import { positionKey, type SaveQueue, type SaveStatus } from './saveQueue.ts';

const readPosition = (attemptId: string): number => {
  try {
    return Number(localStorage.getItem(positionKey(attemptId)) ?? 0);
  } catch {
    return 0;
  }
};

/** Exam state and saving, with no knowledge of how it is drawn. */
export function useExam(session: AttemptSession, queue: SaveQueue, unsaved: Record<string, ItemValue>) {
  const [state, setState] = useState<ExamState>(() => initExamState(session, unsaved, readPosition(session.id)));
  const stateRef = useRef(state);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>(() => queue.status);

  useEffect(() => {
    const update = () => setSaveStatus(queue.status);
    const unsubscribe = queue.subscribe(update);
    update();
    // Replays anything left over from before a refresh.
    queue.retryNow();
    const online = () => queue.retryNow();
    window.addEventListener('online', online);
    return () => {
      unsubscribe();
      window.removeEventListener('online', online);
    };
  }, [queue]);

  useEffect(() => {
    if (!saveStatus.pending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saveStatus.pending]);

  useEffect(() => {
    try {
      localStorage.setItem(positionKey(session.id), String(state.index));
    } catch {
      /* the position is a convenience only */
    }
  }, [session.id, state.index]);

  const dispatch = useCallback(
    (action: ExamAction) => {
      const next = examReducer(stateRef.current, action);
      if (next === stateRef.current) return;
      stateRef.current = next;
      setState(next);
      if (action.type === 'answer' || action.type === 'flag') {
        const item = next.items[action.questionId];
        if (item) queue.enqueue(action.questionId, item);
      }
    },
    [queue],
  );

  const actions = useMemo(
    () => ({
      answer: (questionId: string, answer: Answer | null) => dispatch({ type: 'answer', questionId, answer }),
      toggleFlag: (questionId: string) => dispatch({ type: 'flag', questionId }),
      goto: (index: number) => dispatch({ type: 'goto', index }),
      step: (by: 1 | -1) => dispatch({ type: 'step', by }),
      setTab: (groupId: string, section: number) => dispatch({ type: 'tab', groupId, section }),
      /** Takes over the server's answer and returns the item as it then stands. */
      restore: (questionId: string, answer: Answer | null) => {
        dispatch({ type: 'restore', questionId, answer });
        return stateRef.current.items[questionId];
      },
    }),
    [dispatch],
  );

  return { state, saveStatus, ...actions };
}
