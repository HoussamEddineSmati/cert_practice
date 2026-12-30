/** One active tab per attempt. */
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mirrorKey } from '../features/exam/saveQueue.ts';
import { channelLock } from '../features/exam/tabLock.ts';
import { session } from './fixtures.ts';
import {
  ATTEMPT,
  choice,
  emptyDashboard,
  examReady,
  offline,
  ok,
  puts,
  renderApp,
  router,
  saves,
  sleep,
} from './helpers.tsx';
import type { fakeLocks } from './locks.ts';
import { mockApi } from './mockApi.ts';

const locks = () => navigator.locks as unknown as ReturnType<typeof fakeLocks>;
const NAME = `azp:exam:${ATTEMPT}`;
const blocked = () => screen.findByRole('heading', { name: 'This exam is open in another tab' });
const base = {
  [`GET /attempts/${ATTEMPT}`]: () => ({ body: session() }),
  'GET /dashboard': () => ({ body: emptyDashboard }),
  ...saves(),
};
const loads = (calls: { method: string; path: string }[]) =>
  calls.filter((c) => c.method === 'GET' && c.path === `/attempts/${ATTEMPT}`).length;

describe('one tab per attempt', () => {
  it('does not lock itself out under StrictMode', async () => {
    mockApi(base);
    renderApp();
    await examReady();
    await act(() => sleep(400));
    expect(screen.queryByRole('heading', { name: 'This exam is open in another tab' })).not.toBeInTheDocument();
    expect(locks().holds(NAME)).toBe(true);
  });

  it('loads and saves nothing while another tab has it, until asked to take over', async () => {
    const other = locks().holdElsewhere(NAME);
    localStorage.setItem(mirrorKey(ATTEMPT), JSON.stringify({ 'q-multiple': { answer: choice('a'), flagged: false } }));
    const calls = mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: () => ({
        body: session({ items: [{ questionId: 'q-single', answer: choice('c'), flagged: false }] }),
      }),
    });
    const user = userEvent.setup();
    renderApp();
    await blocked();
    expect(calls).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Use this tab' }));
    // The state comes fresh from the server, plus what the other tab had not managed to send.
    expect(await screen.findByRole('radio', { name: 'Charlie' })).toBeChecked();
    expect(other.isHeld()).toBe(false);
    await waitFor(() => expect(puts(calls).map((c) => c.path)).toEqual([`/attempts/${ATTEMPT}/items/q-multiple`]));
  });

  it('becomes inactive when another tab takes over, and can take it back', async () => {
    let server = choice('a');
    const calls = mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: () => ({
        body: session({ items: [{ questionId: 'q-single', answer: server, flagged: false }] }),
      }),
      ...saves(offline),
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('radio', { name: 'Bravo' }));
    await screen.findByRole('button', { name: 'Retry now' });

    await act(async () => {
      await locks().request(NAME, { steal: true }, () => undefined);
    });
    await blocked();
    const sent = puts(calls).length;
    await act(() => sleep(1300));
    act(() => void window.dispatchEvent(new Event('online')));
    expect(puts(calls)).toHaveLength(sent);
    // What it had not sent stays for whoever holds the exam.
    expect(localStorage.getItem(mirrorKey(ATTEMPT))).toContain('"b"');

    localStorage.removeItem(mirrorKey(ATTEMPT));
    server = choice('c');
    await user.click(screen.getByRole('button', { name: 'Use this tab' }));
    expect(await screen.findByRole('radio', { name: 'Charlie' })).toBeChecked();
    expect(loads(calls)).toBeGreaterThan(1);
  });

  it('lets go when the learner leaves', async () => {
    mockApi(base);
    renderApp();
    await examReady();
    await act(async () => void router.navigate('/dashboard'));
    await waitFor(() => expect(locks().holds(NAME)).toBe(false));
    await act(async () => void router.navigate(`/exam/${ATTEMPT}`));
    expect(await examReady()).toBeInTheDocument();
    expect(locks().holds(NAME)).toBe(true);
  });

  it('keeps hold after leaving while changes are still being sent', async () => {
    let online = false;
    mockApi({ ...base, ...saves(() => (online ? ok() : offline())) });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    await screen.findByRole('button', { name: 'Retry now' });
    await act(async () => void router.navigate('/dashboard'));
    await act(() => sleep(50));
    expect(locks().holds(NAME)).toBe(true);
    online = true;
    await waitFor(() => expect(locks().holds(NAME)).toBe(false), { timeout: 4000 });
    expect(localStorage.getItem(mirrorKey(ATTEMPT))).toBeNull();
  });
});

describe('without Web Locks', () => {
  function tab() {
    const seen: string[] = [];
    const callbacks = { onHeld: () => seen.push('held'), onBlocked: () => seen.push('blocked') };
    return { seen, callbacks };
  }

  it('gives the attempt to one tab, lets another take it, and leaves nothing behind', async () => {
    const first = tab();
    const releaseFirst = channelLock('test-lock', false, first.callbacks);
    await waitFor(() => expect(first.seen).toEqual(['held']));

    const second = tab();
    const releaseSecond = channelLock('test-lock', false, second.callbacks);
    await waitFor(() => expect(second.seen).toEqual(['blocked']));
    await releaseSecond();

    const third = tab();
    const releaseThird = channelLock('test-lock', true, third.callbacks);
    await waitFor(() => expect(third.seen).toEqual(['held']));
    await waitFor(() => expect(first.seen).toEqual(['held', 'blocked']));

    await releaseFirst();
    await releaseThird();
    // A tab that is closed or refreshed does not answer.
    const fourth = tab();
    const releaseFourth = channelLock('test-lock', false, fourth.callbacks);
    await waitFor(() => expect(fourth.seen).toEqual(['held']));
    await releaseFourth();
    expect(localStorage).toHaveLength(0);
  });
});
