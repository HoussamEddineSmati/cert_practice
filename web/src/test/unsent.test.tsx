/** Changes that never reach the server: the deadline, refusals, and an attempt that is gone. */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../api/client.ts';
import type { ItemValue } from '../features/exam/reducer.ts';
import { mirrorKey, positionKey, readMirror, SaveQueue } from '../features/exam/saveQueue.ts';
import { countLost } from '../features/result/useLostChanges.ts';
import { session } from './fixtures.ts';
import {
  ATTEMPT,
  choice,
  emptyDashboard,
  examReady,
  fail,
  fakeClock,
  inMs,
  offline,
  puts,
  renderApp,
  resultFor,
  saves,
  sleep,
  submits,
} from './helpers.tsx';
import { mockApi } from './mockApi.ts';

afterEach(() => vi.useRealTimers());

const value = (optionId: string, flagged = false): ItemValue => ({ answer: choice(optionId), flagged });
const leave = (values: Record<string, ItemValue>) => localStorage.setItem(mirrorKey(ATTEMPT), JSON.stringify(values));
const finished = fail(409, 'ATTEMPT_FINISHED', 'This attempt has already been submitted');
const result = (overrides = {}) => resultFor({}, { autoSubmitted: true, ...overrides });
const base = {
  [`GET /attempts/${ATTEMPT}`]: () => ({ body: session() }),
  [`GET /attempts/${ATTEMPT}/result`]: () => ({ body: result() }),
  [`POST /attempts/${ATTEMPT}/submit`]: () => ({ body: result() }),
  'GET /dashboard': () => ({ body: emptyDashboard }),
};
const notice = () => screen.findByText(/reach the server in time/);

describe('changes that miss the deadline', () => {
  it('are counted when the time-up submission goes through without them', async () => {
    mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: () => ({ body: session({ deadlineAt: inMs(2000) }) }),
      ...saves(offline),
    });
    const user = fakeClock();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('checkbox', { name: 'One' }));
    expect(screen.getByText(/sent again automatically/)).toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(2200));
    // The banner no longer promises that they will be sent.
    expect(screen.queryByText(/sent again automatically/)).not.toBeInTheDocument();
    expect(screen.getByText(/2 changes had not reached the server when time ran out/)).toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(await notice()).toHaveTextContent('2 changes did not reach the server in time and were not scored.');
    expect(localStorage.getItem(mirrorKey(ATTEMPT))).toBeNull();
  });

  it('are counted when a save is told that the attempt is already closed', async () => {
    let closed = false;
    mockApi({ ...base, ...saves(() => (closed ? finished() : offline())) });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    await screen.findByRole('button', { name: 'Retry now' });
    closed = true;
    await user.click(screen.getByRole('button', { name: 'Retry now' }));
    expect(await notice()).toHaveTextContent('1 change did not reach the server in time and was not scored.');
  });

  it('are counted when an expired attempt is reopened', async () => {
    leave({ 'q-single': value('b'), 'q-multiple': value('a') });
    mockApi({ ...base, [`GET /attempts/${ATTEMPT}`]: finished });
    renderApp();
    expect(await notice()).toHaveTextContent('2 changes did not reach the server in time and were not scored.');
    expect(localStorage.getItem(mirrorKey(ATTEMPT))).toBeNull();
  });

  it('are counted when the result is opened directly', async () => {
    leave({ 'q-single': value('b') });
    localStorage.setItem(positionKey(ATTEMPT), '2');
    mockApi(base);
    renderApp(`/exam/${ATTEMPT}/result`);
    expect(await notice()).toHaveTextContent('1 change did not reach');
    // Storage is cleared by an effect, which can run after the notice is on the page.
    await waitFor(() => expect(localStorage.getItem(mirrorKey(ATTEMPT))).toBeNull());
    expect(localStorage.getItem(positionKey(ATTEMPT))).toBeNull();
  });

  it('are not claimed for values the server does hold', async () => {
    leave({ 'q-single': value('b') });
    mockApi({ ...base, [`GET /attempts/${ATTEMPT}/result`]: () => ({ body: resultFor({ 'q-single': choice('b') }) }) });
    renderApp(`/exam/${ATTEMPT}/result`);
    await screen.findByRole('heading', { name: 'Your score' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(countLost({ 'q-multiple': { answer: choice('b', 'a'), flagged: false } }, resultFor({ 'q-multiple': choice('a', 'b') }))).toBe(0);
    expect(countLost({ 'q-multiple': { answer: null, flagged: true } }, resultFor())).toBe(1);
  });
});

describe('refused changes', () => {
  const refuse = () => fail(400, 'VALIDATION', 'The answer does not fit this question')();

  it('names the question and submits without the change when asked', async () => {
    const calls = mockApi({
      ...base,
      [`POST /attempts/${ATTEMPT}/submit`]: () => ({ body: resultFor() }),
      ...saves(),
      [`PUT /attempts/${ATTEMPT}/items/q-single`]: refuse,
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    expect(await screen.findByText('The server did not accept the change to question 1.', { selector: '[role="alert"]' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    // At once: there is nothing to wait for.
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeEnabled());
    expect(submits(calls)).toHaveLength(0);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('did not accept the change to question 1');
    expect(within(dialog).queryByText(/Check the connection/)).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Submit without that change' }));
    expect(await screen.findByText(/was not saved on the server and was not scored/)).toHaveTextContent('1 change');
    expect(submits(calls)).toHaveLength(1);
    expect(localStorage.getItem(mirrorKey(ATTEMPT))).toBeNull();
  });

  it('does not let a refused change skip one that is only waiting', async () => {
    const calls = mockApi({
      ...base,
      ...saves(offline),
      [`PUT /attempts/${ATTEMPT}/items/q-single`]: refuse,
    });
    const user = fakeClock();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('checkbox', { name: 'One' }));
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: /Try again|Submit exam/ }));
    await user.click(screen.getByRole('button', { name: 'Submit without that change' }));
    await act(() => vi.advanceTimersByTimeAsync(8100));
    expect(submits(calls)).toHaveLength(0);
    expect(screen.getByRole('dialog')).toHaveTextContent('not saved yet');
  });

  it.each([
    ['a save', `PUT /attempts/${ATTEMPT}/items/q-single`],
    ['the submission', `POST /attempts/${ATTEMPT}/submit`],
  ])('says the attempt is gone when %s answers 404, and stops', async (_name, route) => {
    const calls = mockApi({ ...base, ...saves(), [route]: fail(404, 'NOT_FOUND', 'Attempt not found') });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    if (route.startsWith('POST')) {
      await user.click(screen.getByRole('button', { name: 'Finish exam' }));
      await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    }
    expect(await screen.findByRole('heading', { name: 'This exam no longer exists' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the dashboard' })).toHaveAttribute('href', '/dashboard');
    const sent = calls.length;
    await act(() => sleep(1200));
    expect(calls).toHaveLength(sent);
    expect(localStorage.getItem(mirrorKey(ATTEMPT))).toBeNull();
  });

  it('says the attempt is gone when it cannot even be loaded', async () => {
    leave({ 'q-single': value('b') });
    mockApi({ [`GET /attempts/${ATTEMPT}`]: fail(404, 'NOT_FOUND', 'Attempt not found') });
    renderApp();
    expect(await screen.findByRole('heading', { name: 'This exam no longer exists' })).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem(mirrorKey(ATTEMPT))).toBeNull());
  });

  it('keeps retrying a request the server only asked to wait with', async () => {
    const send = vi.fn().mockRejectedValue(new ApiRequestError(429, 'TOO_MANY', 'wait'));
    const queue = new SaveQueue({ storageKey: 'k', send, delays: [5] });
    queue.enqueue('q', value('a'));
    await waitFor(() => expect(send.mock.calls.length).toBeGreaterThan(2));
    expect(queue.status.rejected).toEqual([]);
    queue.clear();
  });
});

describe('stored changes', () => {
  it('ignores anything that is not a well-formed change', () => {
    localStorage.setItem(
      'k',
      JSON.stringify({
        good: value('a'),
        none: { answer: null, flagged: true },
        text: 'x',
        noFlag: { answer: null },
        noIds: { answer: { type: 'choice' }, flagged: false },
        badPairs: { answer: { type: 'matching', pairs: { a: 1 } }, flagged: false },
        badOrder: { answer: { type: 'ordering', order: 'ab' }, flagged: false },
        unknown: { answer: { type: 'essay' }, flagged: false },
      }),
    );
    expect(Object.keys(readMirror('k'))).toEqual(['good', 'none']);
    for (const text of ['not json', '[1,2]', 'null', '"text"']) {
      localStorage.setItem('k', text);
      expect(readMirror('k')).toEqual({});
    }
  });

  it('never replays a value that cannot belong to the question', async () => {
    localStorage.setItem(
      mirrorKey(ATTEMPT),
      JSON.stringify({
        'q-single': value('zz'),
        'q-multiple': { answer: { type: 'ordering', order: ['a'] }, flagged: false },
        'q-elsewhere': value('a'),
        'q-ordering': 'broken',
      }),
    );
    const calls = mockApi({ ...base, ...saves() });
    renderApp();
    await examReady();
    await act(() => sleep(50));
    expect(puts(calls)).toHaveLength(0);
    expect(localStorage.getItem(mirrorKey(ATTEMPT))).toBeNull();
    expect(screen.getByRole('button', { name: 'Finish exam' })).toBeEnabled();
  });
});
