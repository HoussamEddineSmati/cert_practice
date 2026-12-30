/** Which account the data in this browser belongs to, and what happens to it when that changes. */
import { nextSession } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { resetUnanswered } from '../../lib/useStartAttempt.ts';
import {
  existingQueue,
  forgetAttempt,
  queueFor,
  releaseAllQueues,
  releaseQueue,
  retryAllQueues,
  storedAttemptIds,
} from '../exam/saveQueue.ts';

/** The last account this browser was used with. Stored attempt data is that account's. */
export const USER_KEY = 'azp:user';
/** Written on signing in and out, for the other tabs: `in:<time>` or `out:<time>`. */
export const AUTH_KEY = 'azp:auth';

/** The account this tab's queues and caches belong to. */
let current: string | null = null;
export const currentUserId = () => current;

export function storedUserId(): string | null {
  try {
    return localStorage.getItem(USER_KEY);
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked: there is nothing stored to protect either */
  }
}

export const announce = (kind: 'in' | 'out') => store(AUTH_KEY, `${kind}:${Date.now()}`);

/** Drop what this tab holds in memory, leaving storage to whoever owns it now. */
export function dropTabState() {
  releaseAllQueues();
  resetUnanswered();
}

/** Every attempt's unsaved answers, position and queue. The theme is not attempt data. */
export function clearAttemptData() {
  for (const attemptId of storedAttemptIds()) {
    // Released first, so that requests already out are stopped.
    releaseQueue(attemptId);
    forgetAttempt(attemptId);
  }
  resetUnanswered();
}

/** `userId` is signed in: the same account keeps its data, another one finds none of it. */
export function adoptUser(userId: string) {
  const last = storedUserId();
  if (last !== null && last !== userId) clearAttemptData();
  // Another tab has already dealt with storage.
  else if (current !== null && current !== userId) dropTabState();
  current = userId;
  store(USER_KEY, userId);
  nextSession();
  retryAllQueues();
}

/** Tries to send every unsaved answer this browser holds. Resolves to how many could not be sent. */
export async function sendUnsent(): Promise<number> {
  const left = await Promise.all(
    storedAttemptIds().map(async (attemptId) => {
      const made = !existingQueue(attemptId);
      const queue = queueFor(attemptId, (questionId, value, signal, keepalive) =>
        api.saveItem(attemptId, questionId, value, { signal, keepalive }),
      );
      await queue.flush(5000);
      const count = Object.keys(queue.pendingValues()).length;
      if (made) releaseQueue(attemptId);
      return count;
    }),
  );
  return left.reduce((sum, count) => sum + count, 0);
}

export function resetAccount() {
  current = null;
}
