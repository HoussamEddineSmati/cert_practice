import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AttemptConfig } from '../../../shared/contract.ts';
import { api } from '../api/index.ts';
import { ApiRequestError, isApiError } from '../api/client.ts';
import { attemptsChanged } from './attemptEvents.ts';

/** What a start asks for. A retake takes its source's settings, so `config` is that attempt's. */
export interface StartRequest {
  config: AttemptConfig;
  retake?: { of: string; sameQuestions: boolean };
}

/** A creation request that got no answer: the server may have created the attempt anyway. */
interface Unanswered {
  since: number;
  /** `requestKey` of what was asked for. */
  key: string;
  /** Unfinished attempts that were there before the request, so are not its doing. */
  known: Set<string>;
}

const unanswered = new Map<string, Unanswered>();

/** `startedAt` is the server's clock and `since` the browser's, which may run a little ahead. */
const CLOCK_SKEW_MS = 2000;

/** Settings in a comparable form: the order of the filters means nothing. */
const settings = (c: AttemptConfig) =>
  JSON.stringify([
    c.examCode,
    c.mode,
    [...c.domainIds].sort(),
    [...c.objectiveIds].sort(),
    [...c.difficulties].sort(),
    c.questionCount,
    c.timeLimitMinutes,
    c.shuffleQuestions,
    c.shuffleOptions,
    Boolean(c.study),
  ]);

const requestKey = ({ config, retake }: StartRequest) =>
  JSON.stringify([settings(config), retake?.of, retake?.sameQuestions]);

/** A refusal such as 429 is a reply: nothing was made, and there is nothing to look up. */
const mayHaveArrived = (failure: unknown) =>
  isApiError(failure) &&
  (failure.status === 0 ||
    (failure.status >= 502 && failure.status <= 504) ||
    // Accepted, but the reply was cut off or garbled.
    (failure.code === 'BAD_RESPONSE' && failure.status >= 200 && failure.status < 300));

const openAttempts = (examCode: string) => api.attempts({ examCode, status: 'in-progress' });

/** The attempt a lost reply belonged to; null when there is none, undefined when unknown. */
async function findCreated(lost: Unanswered, config: AttemptConfig): Promise<string | null | undefined> {
  try {
    for (const { id, startedAt } of await openAttempts(config.examCode)) {
      if (lost.known.has(id) || Date.parse(startedAt) < lost.since - CLOCK_SKEW_MS) continue;
      try {
        if (settings((await api.attempt(id)).config) === settings(config)) return id;
      } catch (failure) {
        // Closed or discarded since it was listed.
        if (!isApiError(failure, 'ATTEMPT_FINISHED') && !isApiError(failure, 'NOT_FOUND')) throw failure;
      }
    }
    return null;
  } catch {
    return undefined;
  }
}

export function resetUnanswered() {
  unanswered.clear();
}

/**
 * Start an attempt once: a second click while the request is in flight does nothing, and a
 * request that got no answer is looked up before another one is sent.
 */
export function useStartAttempt() {
  const navigate = useNavigate();
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(undefined);

  useEffect(() => {
    mounted.current = true;
    return () => {
      // The learner has gone elsewhere; a late reply must not pull them into the exam.
      mounted.current = false;
    };
  }, []);

  const start = useCallback(
    async (wanted: StartRequest) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      setFailure(undefined);

      const { config, retake } = wanted;
      const { examCode } = config;
      const key = requestKey(wanted);
      const open = (attemptId: string) => {
        unanswered.delete(examCode);
        attemptsChanged();
        if (mounted.current) navigate(`/exam/${encodeURIComponent(attemptId)}`);
      };
      const fail = (reason: unknown) => {
        setFailure(reason);
        inFlight.current = false;
        setBusy(false);
      };

      // Something else is wanted now: whatever the lost request made stays among the unfinished.
      const lost = unanswered.get(examCode);
      if (lost?.key === key) {
        const found = await findCreated(lost, config);
        if (found) return open(found);
        if (found === undefined) {
          return fail(new ApiRequestError(0, 'NETWORK', 'The practice server could not be reached. Try again shortly.'));
        }
      }
      unanswered.delete(examCode);

      // Without the list, the start time alone tells old attempts from new.
      const known = new Set(await openAttempts(examCode).then((list) => list.map((a) => a.id), () => []));
      const since = Date.now();
      try {
        const session = await (retake ? api.retake(retake.of, retake.sameQuestions) : api.createAttempt(config));
        open(session.id);
      } catch (failure) {
        if (mayHaveArrived(failure)) {
          const marker = { since, key, known };
          unanswered.set(examCode, marker);
          const found = await findCreated(marker, config);
          if (found) return open(found);
          if (found === null) unanswered.delete(examCode);
        }
        fail(failure);
      }
    },
    [navigate],
  );

  return { start, busy, failure };
}
