/** Smaller behaviour of the exam, configuration, dashboard and admin screens. */
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AttemptSummary, BankQuestion, QuestionGroup } from '../../../shared/contract.ts';
import { request, REQUEST_TIMEOUT_MS } from '../api/client.ts';
import { SectionBody } from '../components/RichText.tsx';
import { mirrorKey, positionKey } from '../features/exam/saveQueue.ts';
import { useStartAttempt } from '../lib/useStartAttempt.ts';
import { detail, matching, multiple, result, session, single } from './fixtures.ts';
import {
  ATTEMPT,
  emptyDashboard,
  examReady,
  fail,
  fakeClock,
  inMs,
  offline,
  renderApp,
  router,
  saves,
  sleep,
} from './helpers.tsx';
import { mockApi } from './mockApi.ts';

afterEach(() => vi.useRealTimers());

const base = {
  [`GET /attempts/${ATTEMPT}`]: () => ({ body: session() }),
  'GET /dashboard': () => ({ body: emptyDashboard }),
  'GET /attempts': () => ({ body: [] }),
  ...saves(),
};

const summary = (overrides: Partial<AttemptSummary> = {}): AttemptSummary => ({
  ...result.summary,
  id: 'open-1',
  status: 'in-progress',
  submittedAt: null,
  scorePercent: null,
  passedBenchmark: null,
  total: 10,
  answered: 3,
  startedAt: new Date().toISOString(),
  ...overrides,
});

describe('exam announcements', () => {
  it('speaks a minute warning inside the open dialog', async () => {
    mockApi({ ...base, [`GET /attempts/${ATTEMPT}`]: () => ({ body: session({ deadlineAt: inMs(61_000) }) }) });
    const user = fakeClock();
    renderApp();
    await examReady();
    await user.click(screen.getByRole('button', { name: 'Question list' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByText('1 minute remaining.')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(within(dialog).getByText('1 minute remaining.')).toHaveAttribute('aria-live', 'assertive');
  });

  it('says nothing on an ordinary save, and reports failure and recovery', async () => {
    let online = true;
    mockApi({
      ...base,
      ...saves(() => (online ? { body: {} } : offline())),
    });
    const user = userEvent.setup();
    renderApp();
    const spoken = () =>
      [...document.querySelectorAll('[role="status"], [aria-live], [role="alert"]')]
        .map((node) => node.textContent)
        .join('|');
    await user.click(await examReady());
    expect(spoken()).not.toMatch(/sav/i);

    online = false;
    await user.click(screen.getByRole('radio', { name: 'Bravo' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not all changes are saved on the server.');
    // The count is shown, but outside the alert, so more changes do not repeat it.
    expect(screen.getByRole('alert')).not.toHaveTextContent('One change');

    online = true;
    await user.click(screen.getByRole('button', { name: 'Retry now' }));
    expect(await screen.findByText('All changes are saved.')).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('exam focus and layout', () => {
  it('moves focus to the first answer control after clearing', async () => {
    mockApi(base);
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('radio', { name: 'Charlie' }));
    await user.click(screen.getByRole('button', { name: 'Clear answer' }));
    expect(screen.getByRole('radio', { name: 'Alpha' })).toHaveFocus();
  });

  it.each([
    [true, 1],
    [false, 0],
  ])('brings a case study question into view when the layout is stacked (%s)', async (stacked, calls) => {
    const group: QuestionGroup = { id: 'case-1', kind: 'case-study', title: 'Contoso', sections: [{ title: 'Overview', body: 'A shop.' }] };
    const questions = [single, multiple].map((q) => ({ ...q, groupId: 'case-1' }));
    mockApi({ ...base, [`GET /attempts/${ATTEMPT}`]: () => ({ body: session({ questions, groups: [group] }) }) });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: stacked && query.includes('max-width: 64rem'),
      addEventListener() {},
      removeEventListener() {},
    }));
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const user = userEvent.setup();
    renderApp();
    await examReady();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(scrolled).toHaveBeenCalledTimes(calls);
    if (calls) expect(scrolled.mock.contexts[0]).toHaveClass('exam-question');
    delete (Element.prototype as Partial<Element>).scrollIntoView;
    vi.unstubAllGlobals();
  });

  it('lists partly matched questions as incomplete, still counted as answered', async () => {
    mockApi({ ...base, [`GET /attempts/${ATTEMPT}`]: () => ({ body: session({ questions: [matching, single] }) }) });
    const user = userEvent.setup();
    renderApp();
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Queue messages' }), matching.options[0]!.id);
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/You answered 1 of 2 questions/)).toBeInTheDocument();
    const section = dialog.getByRole('heading', { name: 'Incomplete (1)' }).closest('section')!;
    expect(within(section).getByRole('button', { name: 'Go to question 1' })).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Keep working' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Store files' }), matching.options[1]!.id);
    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    expect(screen.queryByRole('heading', { name: /Incomplete/ })).not.toBeInTheDocument();
  });
});

describe('configuration', () => {
  const config = (path = '/certifications/AI-200', attempts: AttemptSummary[] = []) => {
    const calls = mockApi({
      'GET /certifications/AI-200': () => ({ body: detail }),
      'GET /attempts': () => ({ body: attempts }),
    });
    renderApp(path);
    return calls;
  };

  it('accepts a lower-case exam code in the address', async () => {
    const calls = config('/certifications/ai-200');
    expect(await screen.findByRole('heading', { level: 1, name: 'Azure AI Engineer' })).toBeInTheDocument();
    expect(calls.map((c) => c.path)).toContain('/certifications/AI-200');
  });

  it('leads back to the exams under the name the header gives them', async () => {
    config();
    await screen.findByRole('heading', { level: 1, name: 'Azure AI Engineer' });
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Exams Library' })).toHaveAttribute('href', '/certifications');
  });

  it('offers to resume unfinished sessions and still to start another', async () => {
    const calls = config(undefined, [summary()]);
    const resume = await screen.findByRole('link', { name: /^Resume/ });
    expect(resume).toHaveAttribute('href', '/exam/open-1');
    expect(screen.getByRole('button', { name: 'Start exam' })).toBeEnabled();
    expect(calls.map((c) => c.path)).toContain('/attempts?examCode=AI-200&status=in-progress');
  });

  it('keeps the time limit and its switch together, apart from shuffling', async () => {
    config();
    const untimed = await screen.findByRole('checkbox', { name: 'Untimed' });
    expect(untimed.closest('.field')).toContainElement(screen.getByRole('spinbutton', { name: 'Time limit in minutes' }));
    const shuffling = screen.getByRole('group', { name: 'Shuffling' });
    expect(within(shuffling).getAllByRole('checkbox')).toHaveLength(2);
    expect(shuffling).not.toContainElement(untimed);
    expect(screen.getByText(/with a case study when the exam has one that fits the length/)).toBeInTheDocument();
  });
});

describe('starting an attempt', () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;

  it('does not navigate once the screen is gone', async () => {
    let release = () => {};
    mockApi({ 'GET /certifications/AI-200': () => ({ body: detail }), ...base, 'POST /attempts': () => new Promise((r) => (release = () => r({ status: 201, body: session() }))) });
    const user = userEvent.setup();
    renderApp('/certifications/AI-200');
    await user.click(await screen.findByRole('button', { name: 'Start exam' }));
    await act(async () => void router.navigate('/dashboard'));
    await act(async () => {
      release();
      await sleep(30);
    });
    expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Alpha' })).not.toBeInTheDocument();
  });

  it('gives up on a silent server as a network error', async () => {
    mockApi({ 'GET /health': () => new Promise(() => {}) });
    vi.useFakeTimers();
    const failed = expect(request('/health')).rejects.toMatchObject({ status: 0, code: 'NETWORK' });
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await failed;
  });

  it('finds the attempt a lost reply created instead of making a second one', async () => {
    let created = false;
    const calls = mockApi({
      'POST /attempts': () => {
        created = true;
        return new Promise(() => {});
      },
      'GET /attempts': () => ({ body: created ? [summary({ startedAt: new Date(Date.now()).toISOString() })] : [] }),
      'GET /attempts/open-1': () => ({ body: session({ id: 'open-1' }) }),
    });
    vi.useFakeTimers();
    const { result: hook } = renderHook(() => useStartAttempt(), { wrapper });
    await act(async () => {
      void hook.current.start({ config: session().config });
      await vi.advanceTimersByTimeAsync(1);
      vi.setSystemTime(Date.now() + 1);
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(calls.at(-1)?.path).toBe('/attempts/open-1');
    expect(hook.current.failure).toBeUndefined();
  });

  it('looks for it before sending again when the server could not be asked', async () => {
    let up = false;
    const calls = mockApi({
      'POST /attempts': offline,
      'GET /attempts': () => (up ? { body: [summary({ startedAt: inMs(1000) })] } : offline()),
      'GET /attempts/open-1': () => ({ body: session({ id: 'open-1' }) }),
    });
    const { result: hook } = renderHook(() => useStartAttempt(), { wrapper });
    const create = () => hook.current.start({ config: session().config });
    await act(create);
    expect((hook.current.failure as Error).message).toContain('could not be reached');
    await act(create);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    up = true;
    await act(create);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });
});

describe('dashboard', () => {
  const dashboard = {
    ...emptyDashboard,
    totals: { examsCompleted: 1, questionsAnswered: 3, averageScore: 50, timeSpentSeconds: 90 },
    inProgress: [summary()],
    byCertification: [
      {
        examCode: 'AI-200', title: 'Azure AI Engineer', attempts: 1, averageScore: 50, bestScore: 50, lastScore: 50,
        questionsSeen: 3, eligibleQuestions: 12, incorrectCount: 1, flaggedCount: 0, scores: [],
      },
    ],
  };
  const store = (...ids: string[]) =>
    ids.forEach((id) => {
      localStorage.setItem(mirrorKey(id), '{}');
      localStorage.setItem(positionKey(id), '1');
    });
  const stored = (id: string) => [localStorage.getItem(mirrorKey(id)), localStorage.getItem(positionKey(id))];

  it('labels the time as time in timed exams', async () => {
    mockApi({ 'GET /dashboard': () => ({ body: dashboard }) });
    renderApp('/dashboard');
    expect(await screen.findByText('Time in timed exams')).toBeInTheDocument();
  });

  it.each([
    ['discarding', { status: 204 }],
    ['discarding an attempt already gone', { status: 404, body: { error: { code: 'NOT_FOUND', message: 'x' } } }],
  ])('%s clears its stored keys', async (_name, reply) => {
    store('open-1', 'other');
    mockApi({ 'GET /dashboard': () => ({ body: dashboard }), 'DELETE /attempts/open-1': () => reply });
    const user = userEvent.setup();
    renderApp('/dashboard');
    await user.click(await screen.findByRole('button', { name: /^Discard/ }));
    await user.click(screen.getByRole('button', { name: 'Discard exam' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(stored('open-1')).toEqual([null, null]);
    expect(stored('other')).not.toEqual([null, null]);
  });

  it.each([
    ['AI-200', [null, null], ['{}', '1']],
    ['', [null, null], [null, null]],
  ])('reset of "%s" clears the keys of what it deleted', async (exam, deleted, other) => {
    store('mine', 'other');
    mockApi({
      'GET /dashboard': () => ({ body: dashboard }),
      'GET /attempts': () => ({ body: [summary({ id: 'mine' })] }),
      'POST /progress/reset': () => ({ body: { deletedAttempts: 1 } }),
    });
    const user = userEvent.setup();
    renderApp('/dashboard');
    await user.click(await screen.findByRole('button', { name: 'Reset progress' }));
    const dialog = within(screen.getByRole('dialog'));
    if (exam) await user.selectOptions(dialog.getByRole('combobox'), exam);
    await user.type(dialog.getByRole('textbox'), 'RESET');
    await user.click(dialog.getByRole('button', { name: 'Delete attempts' }));
    expect(await screen.findByText('Deleted 1 attempt.')).toBeInTheDocument();
    expect(stored('mine')).toEqual(deleted);
    expect(stored('other')).toEqual(other);
  });
});

describe('text bodies', () => {
  it('keeps a code fence whole across blank lines and dashes', () => {
    const body = 'Before.\n\n```yaml\nsteps:\n\n- run: build\n- run: push\n```\n\n- A real bullet\n\nAfter ```az login``` here.';
    const { container } = render(<SectionBody body={body} />);
    const blocks = container.querySelectorAll('.code-block');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.textContent).toBe('steps:\n\n- run: build\n- run: push');
    expect(blocks[1]!.textContent).toBe('az login');
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.textContent).not.toContain('```');
  });
});

describe('admin question', () => {
  const question: BankQuestion = {
    ...single,
    examCode: 'AI-200',
    origin: 'generated',
    source: null,
    key: { type: 'choice', optionIds: ['a'] },
    explanation: 'Because.',
    optionNotes: {},
    references: [],
    validation: {
      status: 'verified',
      note: 'Checked.',
      checkedAt: null,
      corrections: [],
      evidence: [],
      history: [
        { at: '2026-12-01T10:00:00Z', status: 'corrected', note: 'Old decision', superseded: true },
        { at: '2026-12-20T10:00:00Z', status: 'verified', note: 'Current decision' },
      ],
    },
  };

  it('marks a superseded decision as no longer applying', async () => {
    mockApi({ 'GET /admin/questions/q-single': () => ({ body: { question, group: null } }) });
    renderApp('/admin?question=q-single');
    const old = (await screen.findByText('Old decision')).closest('li')!;
    expect(old).toHaveTextContent('No longer applies');
    expect(old).toHaveTextContent('content changed');
    expect(screen.getByText('Current decision').closest('li')).not.toHaveTextContent('No longer applies');
  });

  it('writes one question in the singular', async () => {
    mockApi({
      'GET /admin/summary': () => ({
        body: [{ examCode: 'AI-200', total: 1, byStatus: { verified: 1 }, byOrigin: { generated: 1 }, byType: {} }],
      }),
      'GET /admin/questions': fail(500, 'INTERNAL'),
    });
    renderApp('/admin');
    expect(await screen.findByRole('button', { name: 'Show 1 Verified question for AI-200' })).toBeInTheDocument();
  });
});
