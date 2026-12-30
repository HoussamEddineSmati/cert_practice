/** Submitting and leaving: waiting for saves, cancelling, and running out of time. */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mirrorKey, positionKey } from '../features/exam/saveQueue.ts';
import { session } from './fixtures.ts';
import {
  ATTEMPT,
  choice,
  deferred,
  emptyDashboard,
  examReady,
  fail,
  fakeClock,
  inMs,
  ok,
  puts,
  renderApp,
  resultFor,
  router,
  saves,
  sleep,
  submits,
} from './helpers.tsx';
import { mockApi } from './mockApi.ts';

afterEach(() => vi.useRealTimers());

const submitted = () => ({ body: resultFor() });
const base = {
  [`GET /attempts/${ATTEMPT}`]: () => ({ body: session() }),
  [`POST /attempts/${ATTEMPT}/submit`]: submitted,
  'GET /dashboard': () => ({ body: emptyDashboard }),
};

const ways: [string, () => void | Promise<void>][] = [
  ['Keep working', () => userEvent.click(screen.getByRole('button', { name: 'Keep working' }))],
  ['the X', () => userEvent.click(screen.getByRole('button', { name: 'Close dialog' }))],
  ['Escape', () => void fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))],
  ['a backdrop click', () => void fireEvent.click(screen.getByRole('dialog'))],
];

describe('cancelling a submission', () => {
  it.each(ways)('%s while answers are saving means the exam is never submitted', async (_name, dismiss) => {
    const save = deferred();
    const calls = mockApi({ ...base, ...saves(() => save.promise) });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    expect(screen.getByRole('button', { name: 'Saving answers' })).toBeDisabled();

    await dismiss();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => {
      save.resolve({ body: {} });
      await sleep(30);
    });
    expect(submits(calls)).toHaveLength(0);
    expect(screen.getByRole('radio', { name: 'Alpha' })).toBeChecked();
    // And it can be submitted afterwards.
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    expect(screen.getByRole('button', { name: 'Submit exam' })).toBeEnabled();
  });

  it('going to a question from the dialog cancels too', async () => {
    const save = deferred();
    const calls = mockApi({ ...base, ...saves(() => save.promise) });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    await user.click(screen.getByRole('button', { name: 'Go to question 2' }));
    await act(async () => {
      save.resolve({ body: {} });
      await sleep(30);
    });
    expect(submits(calls)).toHaveLength(0);
    expect(screen.getByRole('heading', { level: 1, name: 'Question 2 of 3' })).toBeInTheDocument();
  });

  it('leaving the page while answers are saving does not submit', async () => {
    const save = deferred();
    const calls = mockApi({ ...base, ...saves(() => save.promise) });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    await act(async () => void router.navigate('/dashboard'));
    await act(async () => {
      save.resolve({ body: {} });
      await sleep(30);
    });
    expect(submits(calls)).toHaveLength(0);
  });

  it('cannot close the dialog once the submit request has been sent', async () => {
    const reply = deferred();
    const calls = mockApi({ ...base, [`POST /attempts/${ATTEMPT}/submit`]: () => reply.promise, ...saves() });
    const user = userEvent.setup();
    renderApp();
    await examReady();
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    const dialog = screen.getByRole('dialog');
    expect(screen.getByRole('button', { name: 'Submitting' })).toBeDisabled();
    for (const name of ['Keep working', 'Close dialog', 'Go to question 2']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    fireEvent.click(dialog);
    expect(dialog).toHaveAttribute('open');
    expect(dialog).toHaveAttribute('closedby', 'none');
    // A browser that closes it anyway (a repeated Escape) gets it reopened.
    act(() => (dialog as HTMLDialogElement).close());
    expect(dialog).toHaveAttribute('open');
    expect(submits(calls)).toHaveLength(1);
    await act(async () => reply.resolve({ body: resultFor() }));
    expect(await screen.findByRole('heading', { name: 'Your score' })).toBeInTheDocument();
  });
});

describe('manual submission', () => {
  it('does not submit while an answer is unsaved', async () => {
    const calls = mockApi({ ...base, ...saves(fail(500, 'INTERNAL')) });
    const user = fakeClock();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    await act(() => vi.advanceTimersByTimeAsync(8100));
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent('not saved yet');
    expect(submits(calls)).toHaveLength(0);
  });
});

describe('time running out', () => {
  it('waits for a pending save before submitting', async () => {
    localStorage.setItem(mirrorKey(ATTEMPT), JSON.stringify({ 'q-single': { answer: choice('b'), flagged: false } }));
    const save = deferred();
    const calls = mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: () => ({ body: session({ deadlineAt: inMs(-500) }) }),
      ...saves(() => save.promise),
    });
    renderApp();
    await waitFor(() => expect(puts(calls).length).toBeGreaterThan(0));
    await act(() => sleep(100));
    expect(submits(calls)).toHaveLength(0);
    await act(async () => save.resolve({ body: {} }));
    await waitFor(() => expect(submits(calls)).toHaveLength(1));
  });

  it('submits anyway when the save does not finish in time', async () => {
    localStorage.setItem(mirrorKey(ATTEMPT), JSON.stringify({ 'q-single': { answer: choice('b'), flagged: false } }));
    const calls = mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: () => ({ body: session({ deadlineAt: inMs(-500) }) }),
      ...saves(() => new Promise(() => {})),
    });
    fakeClock();
    renderApp();
    await waitFor(() => expect(puts(calls).length).toBeGreaterThan(0));
    await act(() => vi.advanceTimersByTimeAsync(2100));
    await waitFor(() => expect(submits(calls)).toHaveLength(1));
  });

  it('retries a failed automatic submission until it is accepted', async () => {
    let attempts = 0;
    const calls = mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: () => ({ body: session({ deadlineAt: inMs(-500) }) }),
      [`POST /attempts/${ATTEMPT}/submit`]: () =>
        ++attempts < 3 ? fail(500, 'INTERNAL', 'The server failed.')() : submitted(),
    });
    fakeClock();
    renderApp();
    await waitFor(() => expect(submits(calls)).toHaveLength(1));
    const banner = await screen.findByText(/Trying again/);
    let changes = 0;
    new MutationObserver((records) => (changes += records.length)).observe(banner, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    await act(() => vi.advanceTimersByTimeAsync(3000));
    // One stable alert: a retry that fails the same way says nothing new.
    expect(submits(calls)).toHaveLength(2);
    expect(changes).toBe(0);
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(await screen.findByRole('heading', { name: 'Your score' })).toBeInTheDocument();
  });

  it('takes over from a manual submit that is still waiting', async () => {
    const calls = mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: () => ({ body: session({ deadlineAt: inMs(5000) }) }),
      ...saves(() => new Promise(() => {})),
    });
    const user = fakeClock();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    await act(() => vi.advanceTimersByTimeAsync(5100));
    expect(submits(calls)).toHaveLength(0);
    // Two seconds after the deadline, not eight after the click.
    await act(() => vi.advanceTimersByTimeAsync(2100));
    await waitFor(() => expect(submits(calls)).toHaveLength(1));
  });

  it('ignores a cancel', async () => {
    const calls = mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: () => ({ body: session({ deadlineAt: inMs(3000) }) }),
      ...saves(() => new Promise(() => {})),
    });
    const user = fakeClock();
    renderApp();
    await user.click(await examReady());
    await act(() => vi.advanceTimersByTimeAsync(3200));
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: 'Keep working' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(2100));
    await waitFor(() => expect(submits(calls)).toHaveLength(1));
  });

  it('closes an open dialog and locks every input', async () => {
    mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: () => ({ body: session({ deadlineAt: inMs(2000) }) }),
      [`POST /attempts/${ATTEMPT}/submit`]: () => new Promise(() => {}),
      ...saves(),
    });
    const user = fakeClock();
    renderApp();
    await user.click(await examReady());
    expect(screen.getByRole('button', { name: 'Clear answer' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Question list' }));
    await act(() => vi.advanceTimersByTimeAsync(2500));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    for (const radio of screen.getAllByRole('radio')) expect(radio.closest('fieldset')).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Bravo' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Mark for Review' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Clear answer' })).not.toBeInTheDocument();
  });

  it('corrects for a device clock that disagrees with the server', async () => {
    const skew = 3_600_000;
    mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: () => ({ body: session({ serverNow: inMs(skew), deadlineAt: inMs(skew + 600_000) }) }),
    });
    renderApp();
    await examReady();
    expect(screen.getByRole('timer')).toHaveTextContent(/^(10:00|09:5\d)/);
  });
});

describe('save and exit', () => {
  it('stays on the exam when an answer cannot be saved', async () => {
    mockApi({ ...base, ...saves(fail(500, 'INTERNAL')) });
    const user = fakeClock();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Exit' }));
    await user.click(screen.getByRole('button', { name: 'Save and exit' }));
    await act(() => vi.advanceTimersByTimeAsync(5100));
    expect(screen.getByRole('dialog')).toHaveTextContent('have not reached the server');
    expect(screen.queryByRole('heading', { name: 'Dashboard' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Leave anyway' }));
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    // The answer is kept for later.
    expect(localStorage.getItem(mirrorKey(ATTEMPT))).toContain('q-single');
  });

  it('leaves once everything is saved', async () => {
    const save = deferred();
    mockApi({ ...base, ...saves(() => save.promise) });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Exit' }));
    await user.click(screen.getByRole('button', { name: 'Save and exit' }));
    await act(() => sleep(30));
    expect(screen.queryByRole('heading', { name: 'Dashboard' })).not.toBeInTheDocument();
    await act(async () => save.resolve({ body: {} }));
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
  });

  it.each(ways)('%s while saving keeps the learner on the exam', async (_name, dismiss) => {
    const save = deferred();
    mockApi({ ...base, ...saves(() => save.promise) });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Exit' }));
    await user.click(screen.getByRole('button', { name: 'Save and exit' }));
    await dismiss();
    await act(async () => {
      save.resolve({ body: {} });
      await sleep(30);
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Alpha' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Dashboard' })).not.toBeInTheDocument();
  });
});

describe('after submission', () => {
  const stored = () => [localStorage.getItem(mirrorKey(ATTEMPT)), localStorage.getItem(positionKey(ATTEMPT))];

  it('keeps nothing about the attempt in storage', async () => {
    mockApi({ ...base, ...saves() });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(localStorage.getItem(positionKey(ATTEMPT))).toBe('1');
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    await screen.findByRole('heading', { name: 'Your score' });
    expect(stored()).toEqual([null, null]);
  });

  it('clears storage and refreshes the dashboard when the learner left during the submit', async () => {
    const reply = deferred();
    let done = false;
    mockApi({
      ...base,
      [`POST /attempts/${ATTEMPT}/submit`]: () => reply.promise,
      'GET /dashboard': () => ({
        body: done
          ? { ...emptyDashboard, totals: { examsCompleted: 1, questionsAnswered: 1, averageScore: 0, timeSpentSeconds: 9 } }
          : emptyDashboard,
      }),
      ...saves(),
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    await act(async () => void router.navigate('/dashboard'));
    expect(await screen.findByText('No attempts yet')).toBeInTheDocument();

    done = true;
    await act(async () => reply.resolve({ body: resultFor() }));
    expect(await screen.findByText('Exams completed')).toBeInTheDocument();
    expect(stored()).toEqual([null, null]);
    // The late reply does not pull the learner back.
    expect(screen.queryByRole('heading', { name: 'Your score' })).not.toBeInTheDocument();
  });
});

describe('saving', () => {
  it('sends again as soon as the browser is back online', async () => {
    const calls = mockApi({
      ...base,
      ...saves(() => {
        throw new TypeError('offline');
      }),
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    await screen.findByRole('button', { name: 'Retry now' });
    const before = puts(calls).length;
    act(() => void window.dispatchEvent(new Event('online')));
    expect(puts(calls)).toHaveLength(before + 1);
  });

  it('warns before closing only while a change is unsaved', async () => {
    const save = deferred();
    mockApi({ ...base, ...saves(() => save.promise) });
    const user = userEvent.setup();
    renderApp();
    const closing = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const alpha = await examReady();
    expect(closing()).toBe(false);
    await user.click(alpha);
    expect(closing()).toBe(true);
    await act(async () => save.resolve(ok()));
    expect(closing()).toBe(false);
  });
});
