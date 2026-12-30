/** Blocked site data, lost replies, leaving part way, takeovers and incomplete answers. */
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AttemptConfig, AttemptSummary } from '../../../shared/contract.ts';
import { initExamState, progressOf } from '../features/exam/reducer.ts';
import { mirrorKey } from '../features/exam/saveQueue.ts';
import { SubmitDialog } from '../features/exam/SubmitDialog.tsx';
import { useStartAttempt, type StartRequest } from '../lib/useStartAttempt.ts';
import { multiple, result, session } from './fixtures.ts';
import {
  ATTEMPT,
  choice,
  deferred,
  emptyDashboard,
  examReady,
  inMs,
  offline,
  puts,
  renderApp,
  resultFor,
  router,
  saves,
  sleep,
  submits,
} from './helpers.tsx';
import type { fakeLocks } from './locks.ts';
import { mockApi } from './mockApi.ts';

afterEach(() => vi.useRealTimers());

const NAME = `azp:exam:${ATTEMPT}`;
const locks = () => navigator.locks as unknown as ReturnType<typeof fakeLocks>;
const steal = () =>
  act(async () => {
    await locks().request(NAME, { steal: true }, () => undefined);
  });
const goTo = (path: string) => act(async () => void router.navigate(path));
const base = {
  [`GET /attempts/${ATTEMPT}`]: () => ({ body: session() }),
  'GET /dashboard': () => ({ body: emptyDashboard }),
  ...saves(),
};
const mirror = () => localStorage.getItem(mirrorKey(ATTEMPT));
const store = (questionId: string, optionId: string) =>
  localStorage.setItem(mirrorKey(ATTEMPT), JSON.stringify({ [questionId]: { answer: choice(optionId), flagged: false } }));

describe('M1: site data blocked', () => {
  it('opens the exam without a lock, instead of saying another tab has it', async () => {
    const request = vi.fn(() => Promise.reject(new DOMException('Access is denied', 'SecurityError')));
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } });
    mockApi(base);
    renderApp();
    expect(await examReady()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use this tab' })).not.toBeInTheDocument();
  });
});

describe('M2: recovering a lost create reply', () => {
  const config = session().config;
  const other: AttemptConfig = { ...config, questionCount: 5 };
  const listed = (id: string): AttemptSummary => ({
    ...result.summary,
    id,
    status: 'in-progress',
    submittedAt: null,
    startedAt: inMs(1000),
  });
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;
  const hook = () => renderHook(() => ({ ...useStartAttempt(), path: useLocation().pathname }), { wrapper });
  const posts = (calls: { method: string }[]) => calls.filter((c) => c.method === 'POST').length;

  interface Server {
    reply: boolean;
    list: boolean;
    /** The connection drops entirely with the lost reply, so the lookup after it fails too. */
    cut?: boolean;
    attempts: Record<string, AttemptConfig>;
  }

  /** A server whose list and stored settings the test decides. */
  function server(state: Server) {
    const create = () => {
      if (state.reply) return { status: 201, body: session({ id: 'new' }) };
      if (state.cut) state.list = false;
      return offline();
    };
    return mockApi({
      'POST /attempts': create,
      'POST /attempts/done/retake': create,
      'GET /attempts': () => (state.list ? { body: Object.keys(state.attempts).map(listed) } : offline()),
      ...Object.fromEntries(
        ['lost', 'elsewhere'].map((id) => [
          `GET /attempts/${id}`,
          () => ({ body: session({ id, config: state.attempts[id]! }) }),
        ]),
      ),
    });
  }

  async function startTwice(
    first: StartRequest,
    second: StartRequest,
    made: Record<string, AttemptConfig>,
    before: Record<string, AttemptConfig> = {},
  ) {
    const state: Server = { reply: false, list: true, cut: true, attempts: before };
    const calls = server(state);
    const view = hook();
    await act(() => view.result.current.start(first));
    Object.assign(state, { reply: true, list: true, attempts: { ...before, ...made } });
    await act(() => view.result.current.start(second));
    return { calls, path: view.result.current.path };
  }

  it('opens the lost attempt when it has the settings asked for', async () => {
    const { calls, path } = await startTwice({ config }, { config }, { lost: config });
    expect(path).toBe('/exam/lost');
    expect(posts(calls)).toBe(1);
  });

  it('starts what is asked for now when the settings have changed', async () => {
    const { calls, path } = await startTwice({ config }, { config: other }, { lost: config });
    expect(path).toBe('/exam/new');
    expect(posts(calls)).toBe(2);
  });

  it('does not open an attempt with other settings', async () => {
    const { calls, path } = await startTwice({ config }, { config }, { elsewhere: other });
    expect(path).toBe('/exam/new');
    expect(posts(calls)).toBe(2);
  });

  it('does not open an attempt that was there before the request', async () => {
    const { calls, path } = await startTwice({ config }, { config }, {}, { elsewhere: config });
    expect(path).toBe('/exam/new');
    expect(posts(calls)).toBe(2);
  });

  it.each([
    ['opens', 1, '/exam/lost'],
    ['opens', 1500, '/exam/lost'],
    ['does not open', 5000, '/'],
  ])('%s an attempt stamped %i ms before the request, when the earlier list is unknown', async (_name, early, path) => {
    // Frozen, so the request is sent at exactly the time the stamp is measured from.
    vi.useFakeTimers({ toFake: ['Date'] });
    let posted = false;
    const calls = mockApi({
      'POST /attempts': () => {
        posted = true;
        return offline();
      },
      'GET /attempts': () => (posted ? { body: [{ ...listed('lost'), startedAt: inMs(-early) }] } : offline()),
      'GET /attempts/lost': () => ({ body: session({ id: 'lost', config }) }),
    });
    const view = hook();
    await act(() => view.result.current.start({ config }));
    expect(view.result.current.path).toBe(path);
    expect(posts(calls)).toBe(1);
  });

  it('tells a retake of the same questions from one with new questions', async () => {
    const retake = (sameQuestions: boolean) => ({ config, retake: { of: 'done', sameQuestions } });
    const state: Server = { reply: false, list: true, cut: true, attempts: {} };
    const calls = server(state);
    const view = hook();
    await act(() => view.result.current.start(retake(true)));
    Object.assign(state, { reply: true, list: true, attempts: { lost: config } });
    await act(() => view.result.current.start(retake(false)));
    expect(view.result.current.path).toBe('/exam/new');
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { sameQuestions: true },
      { sameQuestions: false },
    ]);
  });

  it('forgets the lost request once the server has shown there is nothing to recover', async () => {
    const state: Server = { reply: false, list: true, attempts: {} };
    const calls = server(state);
    const view = hook();
    await act(() => view.result.current.start({ config }));
    // Something with the same settings is started in another tab; the next click is a new start.
    Object.assign(state, { reply: true, attempts: { elsewhere: config } });
    await act(() => view.result.current.start({ config }));
    expect(view.result.current.path).toBe('/exam/new');
    expect(posts(calls)).toBe(2);
  });
});

describe('L1: a stored value that cannot belong to the question', () => {
  it('does not hide the answer the server holds', async () => {
    store('q-single', 'zz');
    mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: () => ({
        body: session({ items: [{ questionId: 'q-single', answer: choice('c'), flagged: false }] }),
      }),
    });
    renderApp();
    await examReady();
    expect(screen.getByRole('radio', { name: 'Charlie' })).toBeChecked();
  });
});

describe('L2: leaving while the exam loads', () => {
  it('lets go of the exam and keeps the stored change', async () => {
    store('q-single', 'b');
    const load = deferred();
    const calls = mockApi({ ...base, [`GET /attempts/${ATTEMPT}`]: () => load.promise });
    renderApp();
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await goTo('/dashboard');
    await waitFor(() => expect(locks().holds(NAME)).toBe(false));
    expect(puts(calls)).toHaveLength(0);
    expect(mirror()).toContain('"b"');
  });
});

describe('L3: a save in flight when the exam is taken over', () => {
  it('is aborted, and stays stored as unsent', async () => {
    mockApi({ ...base, ...saves(() => new Promise(() => {})) });
    const respond = globalThis.fetch;
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (init.method === 'PUT') signals.push(init.signal!);
      return respond(url, init);
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('radio', { name: 'Bravo' }));
    expect(signals.map((s) => s.aborted)).toEqual([false]);
    await steal();
    expect(signals.map((s) => s.aborted)).toEqual([true]);
    expect(mirror()).toContain('"b"');
  });
});

describe('L3: saves and the page going away', () => {
  it('sends saves that can be aborted, and repeats the unconfirmed ones so that they outlive the page', async () => {
    mockApi({ ...base, ...saves(() => new Promise(() => {})) });
    const respond = globalThis.fetch;
    const sent: [boolean, string][] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (init.method === 'PUT') sent.push([Boolean(init.keepalive), String(init.body)]);
      return respond(url, init);
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('radio', { name: 'Bravo' }));
    await user.click(screen.getByRole('radio', { name: 'Charlie' }));
    expect(sent.map(([keepalive]) => keepalive)).toEqual([false]);
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(sent.map(([keepalive]) => keepalive)).toEqual([false, true]);
    // The newest value, including what was still waiting its turn.
    expect(sent[1]![1]).toContain('["c"]');
    expect(mirror()).toContain('"c"');
  });
});

describe('L4: a create reply that cannot be read', () => {
  it('is looked up before anything is sent again', async () => {
    const config = session().config;
    let posted = 0;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      if (init.method === 'POST') {
        posted += 1;
        return new Response('{"id":"cut', { status: 201 });
      }
      if (url.startsWith('/api/attempts?')) {
        const list = posted ? [{ ...result.summary, id: 'cut', status: 'in-progress', startedAt: inMs(1000) }] : [];
        return new Response(JSON.stringify(list));
      }
      return new Response(JSON.stringify(session({ id: 'cut', config })));
    });
    const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;
    const view = renderHook(() => ({ ...useStartAttempt(), path: useLocation().pathname }), { wrapper });
    await act(() => view.result.current.start({ config }));
    expect(view.result.current.path).toBe('/exam/cut');
    expect(posted).toBe(1);
  });
});

describe('L5: the exam reopened while its submission is on the way', () => {
  it('moves to the result and counts what was not sent', async () => {
    const reply = deferred();
    const calls = mockApi({
      ...base,
      ...saves(() => new Promise(() => {})),
      [`POST /attempts/${ATTEMPT}/submit`]: () => reply.promise,
      [`GET /attempts/${ATTEMPT}/result`]: () => ({ body: resultFor() }),
    });
    const user = userEvent.setup();
    renderApp();
    await examReady();
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    await waitFor(() => expect(submits(calls)).toHaveLength(1));
    await goTo('/dashboard');
    await goTo(`/exam/${ATTEMPT}`);
    await user.click(await examReady());
    expect(screen.getByText('Saving')).toBeInTheDocument();

    await act(async () => reply.resolve({ body: resultFor() }));
    expect(await screen.findByRole('heading', { name: 'Your score' })).toBeInTheDocument();
    expect(screen.getByText('1 change was not saved on the server and was not scored.')).toBeInTheDocument();
  });
});

describe('L6: after leaving or being taken over', () => {
  const timed = () => ({ body: session({ deadlineAt: inMs(1200), serverNow: inMs(0) }) });

  it('lets go once the submission lands, keeping what never arrived', async () => {
    const reply = deferred();
    const calls = mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: timed,
      ...saves(offline),
      [`POST /attempts/${ATTEMPT}/submit`]: () => reply.promise,
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    await waitFor(() => expect(submits(calls)).toHaveLength(1), { timeout: 6000 });
    await goTo('/dashboard');
    await act(() => sleep(50));
    expect(locks().holds(NAME)).toBe(true);
    await act(async () => reply.resolve({ body: resultFor() }));
    await waitFor(() => expect(locks().holds(NAME)).toBe(false));
    expect(mirror()).toContain('q-single');
  }, 15_000);

  it('does not send the time-up submission from the tab that was taken over', async () => {
    const calls = mockApi({
      ...base,
      [`GET /attempts/${ATTEMPT}`]: timed,
      ...saves(() => new Promise(() => {})),
      [`POST /attempts/${ATTEMPT}/submit`]: () => ({ body: resultFor() }),
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await examReady());
    // Time is up and the submission is waiting for the save.
    await screen.findByText(/Time is up/, {}, { timeout: 3000 });
    await steal();
    await act(() => sleep(2500));
    expect(submits(calls)).toHaveLength(0);
    expect(mirror()).toContain('q-single');
  }, 15_000);
});

describe('L7: a multiple-answer question with too few selections', () => {
  const progress = (...optionIds: string[]) =>
    progressOf(
      initExamState(session(), { 'q-multiple': { answer: choice(...optionIds), flagged: false } }),
      session().questions,
    );

  it('is incomplete until as many are selected as asked for', () => {
    expect(multiple.selectCount).toBe(2);
    expect(progress('a').incomplete).toEqual([2]);
    expect(progress('a', 'b').incomplete).toEqual([]);
  });

  it('is listed in the submit dialog with an explanation that covers it', () => {
    render(
      <SubmitDialog
        open
        total={3}
        progress={progress('a')}
        phase="idle"
        error=""
        onClose={() => {}}
        onGoto={() => {}}
        onSubmit={() => {}}
      />,
    );
    const section = screen.getByRole('heading', { name: 'Incomplete (1)' }).closest('section')!;
    expect(within(section).getByRole('button', { name: 'Go to question 2' })).toBeInTheDocument();
    expect(section).toHaveTextContent('Too few choices selected');
  });
});
