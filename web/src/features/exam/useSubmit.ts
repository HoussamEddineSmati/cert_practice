import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AttemptResult } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { isApiError } from '../../api/client.ts';
import { errorMessage } from '../../components/States.tsx';
import { currentUserId } from '../auth/account.ts';
import { attemptsChanged } from '../../lib/attemptEvents.ts';
import { existingQueue, forgetAttempt, releaseQueue, type SaveQueue } from './saveQueue.ts';

export type SubmitPhase = 'idle' | 'saving' | 'submitting';

interface Run {
  /** Started by the clock: the learner cannot cancel it. */
  auto: boolean;
  /** The submit request has left; there is no way back. */
  sent: boolean;
  controller: AbortController;
}

/**
 * Submission waits for pending saves, and can be cancelled until the submit request is sent.
 * At time-up it gives saves a short chance (the server allows a few seconds of grace), then
 * submits regardless and keeps trying until accepted.
 */
export function useSubmit(attemptId: string, queue: SaveQueue, timeUp: boolean, study?: boolean) {
  const navigate = useNavigate();
  const [phase, setPhase] = useState<SubmitPhase>('idle');
  const [error, setError] = useState('');
  const [gone, setGone] = useState(false);
  const run = useRef<Run | null>(null);
  const over = useRef(false);
  const left = useRef(false);

  const finish = useCallback(
    (result?: AttemptResult) => {
      if (over.current) return;
      over.current = true;
      const unsent = { ...queue.unsent, ...queue.pendingValues() };
      if (!left.current) {
        forgetAttempt(attemptId);
        attemptsChanged();
        navigate(`/exam/${encodeURIComponent(attemptId)}/result`, { replace: true, state: { result, unsent, owner: currentUserId() } });
        return;
      }
      // The learner navigated away; a late reply must not pull them back. If the exam has been opened
      // again since, closing its queue sends that screen to the result, with what it has not sent.
      const current = existingQueue(attemptId);
      current?.finish();
      // They are told what never arrived when they open the result, so that stays stored.
      if (Object.keys({ ...unsent, ...current?.unsent }).length) releaseQueue(attemptId);
      else forgetAttempt(attemptId);
      attemptsChanged();
    },
    [attemptId, queue, navigate],
  );

  const vanished = useCallback(() => {
    over.current = true;
    forgetAttempt(attemptId);
    attemptsChanged();
    setGone(true);
  }, [attemptId]);

  const submit = useCallback(
    async (auto: boolean, skipRejected = false) => {
      // The tab that took the exam over submits it.
      if (over.current || queue.takenOver) return;
      const active = run.current;
      if (active) {
        // Time ran out while a manual submit was still waiting for saves: the clock takes over.
        if (!auto || active.auto || active.sent) return;
        active.controller.abort();
      }
      const current: Run = { auto, sent: false, controller: new AbortController() };
      run.current = current;
      // Retries at time-up keep the last message, so it is not announced again and again.
      if (!auto) setError('');
      setPhase('saving');
      const saved = await queue.flush(auto ? 2000 : 8000, current.controller.signal, skipRejected);
      if (run.current !== current || queue.takenOver) return;
      if (queue.finished) return finish();
      if (queue.gone) return vanished();
      if (!auto && (left.current || !saved)) {
        run.current = null;
        setPhase('idle');
        const { pending, rejected } = queue.status;
        // Refused changes are explained on their own, by question number.
        if (pending > rejected.length) {
          const kept = study ? 'the session was not finished' : 'the exam was not submitted';
          setError(`Some answers are not saved yet, so ${kept}. Check the connection and try again.`);
        } else setError('');
        return;
      }
      current.sent = true;
      setPhase('submitting');
      try {
        finish(await api.submit(attemptId));
      } catch (failure) {
        if (isApiError(failure, 'ATTEMPT_FINISHED')) return finish();
        if (isApiError(failure, 'NOT_FOUND') && failure.status === 404) return vanished();
        run.current = null;
        setError(errorMessage(failure));
        setPhase('idle');
      }
    },
    [attemptId, queue, study, finish, vanished],
  );

  /** Stop a submission that has not been sent. False once it has: the dialog must stay. */
  const cancel = useCallback(() => {
    const active = run.current;
    if (!active) return true;
    if (active.sent) return false;
    if (!active.auto) {
      active.controller.abort();
      run.current = null;
      setPhase('idle');
    }
    return true;
  }, []);

  // A 409 on any save means the server has closed the attempt: show the result.
  useEffect(() => queue.onFinished(() => finish()), [queue, finish]);

  useEffect(() => {
    if (!timeUp) return;
    void submit(true);
    const retry = setInterval(() => void submit(true), 3000);
    return () => clearInterval(retry);
  }, [timeUp, submit]);

  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  return {
    phase,
    error,
    gone,
    cancel,
    submit: () => submit(timeUp),
    /** Submit with what the server saved before, leaving out the changes it refused. */
    submitWithoutRejected: () => submit(timeUp, true),
    clearError: () => {
      if (!timeUp) setError('');
    },
  };
}
