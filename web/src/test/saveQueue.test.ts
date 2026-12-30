import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../api/client.ts';
import type { ItemValue } from '../features/exam/reducer.ts';
import { SaveQueue } from '../features/exam/saveQueue.ts';

const value = (optionId: string): ItemValue => ({ answer: { type: 'choice', optionIds: [optionId] }, flagged: false });

/** A send function whose requests are settled by the test. */
function controlled() {
  const requests: { id: string; value: ItemValue; ok: () => void; fail: (error?: unknown) => void }[] = [];
  const send = vi.fn(
    (id: string, sent: ItemValue) =>
      new Promise<void>((resolve, reject) => {
        requests.push({
          id,
          value: sent,
          ok: () => resolve(),
          fail: (error = new ApiRequestError(0, 'NETWORK', 'offline')) => reject(error),
        });
      }),
  );
  return { requests, send };
}

const tick = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('save queue', () => {
  it('sends one request per question at a time and ends on the newest value', async () => {
    const { requests, send } = controlled();
    const queue = new SaveQueue({ storageKey: 'k', send });

    queue.enqueue('q1', value('a'));
    queue.enqueue('q1', value('b'));
    queue.enqueue('q1', value('c'));
    queue.enqueue('q2', value('a'));
    await tick();
    expect(requests.map((r) => r.id)).toEqual(['q1', 'q2']);

    requests[0]!.ok();
    await tick();
    // The intermediate value is skipped; the newest follows only after the first has finished.
    expect(requests[2]).toMatchObject({ id: 'q1', value: value('c') });
    requests[1]!.ok();
    requests[2]!.ok();
    await tick();
    expect(send).toHaveBeenCalledTimes(3);
    expect(queue.status).toMatchObject({ pending: 0, failed: false });
    expect(localStorage.getItem('k')).toBeNull();
  });

  it('retries with back-off and reports the failure meanwhile', async () => {
    const { requests, send } = controlled();
    const queue = new SaveQueue({ storageKey: 'k', send, delays: [1000, 5000] });

    queue.enqueue('q1', value('a'));
    requests[0]!.fail();
    await tick();
    expect(queue.status).toMatchObject({ pending: 1, failed: true, rejected: [] });
    expect(JSON.parse(localStorage.getItem('k')!)).toEqual({ q1: value('a') });

    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(2);
    requests[1]!.fail();
    await tick();
    await vi.advanceTimersByTimeAsync(4999);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    requests[2]!.ok();
    await tick();
    expect(queue.status).toMatchObject({ pending: 0, failed: false });
  });

  it('replays what was left in storage after a refresh', async () => {
    localStorage.setItem('k', JSON.stringify({ q1: value('b') }));
    const { requests, send } = controlled();
    const queue = new SaveQueue({ storageKey: 'k', send });
    expect(queue.pendingValues()).toEqual({ q1: value('b') });

    queue.retryNow();
    expect(requests[0]).toMatchObject({ id: 'q1', value: value('b') });
    requests[0]!.ok();
    await tick();
    expect(localStorage.getItem('k')).toBeNull();
  });

  it('does not repeat a rejected request on a timer', async () => {
    const { requests, send } = controlled();
    const queue = new SaveQueue({ storageKey: 'k', send });
    queue.enqueue('q1', value('a'));
    requests[0]!.fail(new ApiRequestError(400, 'VALIDATION', 'no'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(queue.status.failed).toBe(true);
  });

  it('flush waits for pending saves and gives up after the timeout', async () => {
    const { requests, send } = controlled();
    const queue = new SaveQueue({ storageKey: 'k', send });
    queue.enqueue('q1', value('a'));

    const done = vi.fn();
    void queue.flush(5000).then(done);
    await tick();
    expect(done).not.toHaveBeenCalled();
    requests[0]!.ok();
    await tick();
    expect(done).toHaveBeenCalledWith(true);

    queue.enqueue('q1', value('b'));
    const late = vi.fn();
    void queue.flush(5000).then(late);
    await vi.advanceTimersByTimeAsync(5000);
    expect(late).toHaveBeenCalledWith(false);
  });

  it('stops and announces it when the attempt is already finished', async () => {
    const { requests, send } = controlled();
    const queue = new SaveQueue({ storageKey: 'k', send });
    const finished = vi.fn();
    queue.onFinished(finished);
    queue.enqueue('q1', value('a'));
    requests[0]!.fail(new ApiRequestError(409, 'ATTEMPT_FINISHED', 'done'));
    await tick();
    expect(finished).toHaveBeenCalledOnce();
    expect(queue.status.pending).toBe(0);
    queue.enqueue('q1', value('b'));
    expect(send).toHaveBeenCalledTimes(1);
  });
});
