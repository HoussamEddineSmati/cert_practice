/** Study mode: the choice on the setup page, checking answers in the runner, and how its results are shown. */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AttemptSession, QuestionFeedback, SessionQuestion } from '../../../shared/contract.ts';
import { checkConfig, initialDraft, withModeDefaults } from '../features/config/configModel.ts';
import { mirrorKey } from '../features/exam/saveQueue.ts';
import { detail, ids, matching, multiple, ordering, result, session, single } from './fixtures.ts';
import { ATTEMPT, choice, deferred, emptyDashboard, fail, offline, puts, renderApp, resultFor, router, saves, sleep } from './helpers.tsx';
import { mockApi, type Call } from './mockApi.ts';

const feedback = (over: Partial<QuestionFeedback> = {}): QuestionFeedback => ({
  outcome: 'correct',
  key: choice('a'),
  answer: choice('a'),
  explanation: 'Alpha is the one.',
  optionNotes: { b: 'Bravo lists nothing.' },
  references: [{ title: 'Groups', url: 'https://learn.microsoft.com/groups' }],
  corrections: [],
  ...over,
});

function studySession(over: Partial<AttemptSession> = {}): AttemptSession {
  const made = session(over);
  return { ...made, config: { ...made.config, study: true } };
}

type Routes = Parameters<typeof mockApi>[0];
const checkPath = (id: string) => `POST /attempts/${ATTEMPT}/items/${id}/check`;
const get = (make: () => AttemptSession) => ({ [`GET /attempts/${ATTEMPT}`]: () => ({ body: make() }) });
const checks = (calls: Call[]) => calls.filter((c) => c.path.endsWith('/check'));
const loads = (calls: Call[]) => calls.filter((c) => c.method === 'GET' && c.path === `/attempts/${ATTEMPT}`).length;
const EARLIER = 'This question was already checked with your earlier answer.';

async function open(routes: Routes = {}, over: Partial<AttemptSession> = {}) {
  const calls = mockApi({ ...get(() => studySession(over)), ...saves(), ...routes });
  const user = userEvent.setup();
  renderApp();
  await screen.findByRole('heading', { level: 1, name: /^Question 1 of/ });
  return { calls, user };
}

const checkButton = () => screen.getByRole('button', { name: 'Check answer' });
const verdict = (name: 'Correct' | 'Incorrect') => screen.findByRole('heading', { level: 2, name });

describe('study setup', () => {
  const draft = (query = '') => initialDraft(detail, new URLSearchParams(query));

  it('sends study with no time limit, whatever the kind of session', () => {
    expect(checkConfig(draft(), detail).config).toMatchObject({ study: false, timeLimitMinutes: 100 });
    const study = draft('study=1');
    expect(checkConfig(study, detail).config).toMatchObject({ study: true, timeLimitMinutes: null });
    expect(checkConfig(withModeDefaults(study, 'full', detail), detail).config).toMatchObject({ study: true, timeLimitMinutes: null });
    // A bad time limit left behind does not stand in the way.
    expect(checkConfig({ ...study, timed: true, minutes: '999' }, detail).errors).toEqual({});
  });

  it('takes a number of questions from the link when it is a sensible one', () => {
    expect(draft('study=1&count=15').count).toBe('15');
    for (const bad of ['0', '151', 'many', '-3']) expect(draft(`count=${bad}`).count).toBe('50');
  });

  it('offers the choice in words, hides the time limit and starts studying', async () => {
    const calls = mockApi({
      'GET /certifications/AI-200': () => ({ body: detail }),
      'GET /attempts': () => ({ body: [] }),
      'POST /attempts': () => ({ status: 201, body: studySession() }),
      ...get(() => studySession()),
    });
    const user = userEvent.setup();
    renderApp('/certifications/AI-200');
    const study = await screen.findByRole('radio', { name: /^Study/ });
    expect(screen.getByRole('radio', { name: /^Exam/ })).toBeChecked();
    expect(study).toHaveAccessibleName(/Explanation after each question/);
    expect(screen.getByRole('spinbutton', { name: 'Time limit in minutes' })).toBeInTheDocument();

    await user.click(study);
    expect(screen.queryByRole('spinbutton', { name: 'Time limit in minutes' })).not.toBeInTheDocument();
    expect(screen.queryByText(/The clock starts now/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start studying' }));
    await waitFor(() => expect(router.path).toBe(`/exam/${ATTEMPT}`));
    expect(calls.find((c) => c.method === 'POST' && c.path === '/attempts')?.body).toMatchObject({ study: true, timeLimitMinutes: null });
  });

  it('is prefilled by the link from a study plan', async () => {
    mockApi({ 'GET /certifications/AI-200': () => ({ body: detail }), 'GET /attempts': () => ({ body: [] }) });
    renderApp('/certifications/AI-200?study=1&count=25');
    expect(await screen.findByRole('radio', { name: /^Study/ })).toBeChecked();
    expect(screen.getByRole('spinbutton', { name: 'Questions' })).toHaveValue(25);
  });
});

describe('checking an answer', () => {
  it('is not offered in an exam', async () => {
    mockApi({ ...get(() => session()), ...saves() });
    renderApp();
    await screen.findByRole('radio', { name: 'Alpha' });
    expect(screen.queryByRole('button', { name: 'Check answer' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Finish exam' })).toBeInTheDocument();
    expect(screen.getByText('Untimed')).toBeInTheDocument();
  });

  it('asks for a complete answer first, without calling the server', async () => {
    const { calls, user } = await open({}, { questions: [multiple] });
    await user.click(checkButton());
    expect(screen.getByRole('alert')).toHaveTextContent('Choose 2 answers first.');
    await user.click(screen.getByRole('checkbox', { name: 'One' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(checkButton());
    expect(screen.getByRole('alert')).toHaveTextContent('Choose 2 answers first.');
    expect(checks(calls)).toHaveLength(0);
  });

  it.each([
    [matching, 'Choose a value for every item first.'],
    [ordering, 'Place 3 items in your answer first.'],
    [single, 'Choose an answer first.'],
  ] as [SessionQuestion, string][])('words what is missing for %s', async (question, words) => {
    const { user } = await open({}, { questions: [question] });
    await user.click(checkButton());
    expect(screen.getByRole('alert')).toHaveTextContent(words);
  });

  it('locks the question, shows the feedback in place and moves focus to the verdict', async () => {
    const { calls, user } = await open({ [checkPath('q-single')]: () => ({ body: feedback() }) });
    await user.click(screen.getByRole('radio', { name: 'Alpha' }));
    await user.click(checkButton());
    expect(await verdict('Correct')).toHaveFocus();
    expect(checks(calls)[0]?.body).toEqual({ answer: choice('a') });
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Clear answer' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check answer' })).not.toBeInTheDocument();
    expect(screen.getByText('Answer locked')).toBeInTheDocument();
    const options = within(screen.getByRole('list', { name: 'Options' }));
    expect(options.getByText('Your answer')).toBeInTheDocument();
    expect(options.getByText('Correct answer')).toBeInTheDocument();
    expect(screen.getByText('Alpha is the one.')).toBeInTheDocument();
    expect(screen.getByText('Bravo lists nothing.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Groups/ })).toHaveAttribute('href', 'https://learn.microsoft.com/groups');
    expect(screen.getByText(/1 of 3 answered, 1 checked/)).toBeInTheDocument();
    // Next stays reachable, and coming back does not take the focus off the heading.
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Question 1 of 3' })).toHaveFocus();
    expect(screen.getByRole('heading', { level: 2, name: 'Correct' })).toBeInTheDocument();
  });

  it.each([
    [matching, { type: 'matching', pairs: { [ids.queue]: ids.serviceBus, [ids.files]: ids.blob } }],
    [ordering, { type: 'ordering', order: [ids.build, ids.push, ids.deploy] }],
    [multiple, choice('a', 'b')],
  ] as const)('shows a checked question of every type as it was answered: %s', async (question, answer) => {
    const key = answer.type === 'choice' ? choice('a', 'c') : answer;
    await open(
      {},
      {
        questions: [question],
        items: [{ questionId: question.id, answer: structuredClone(answer) as never, flagged: false }],
        checked: {
          [question.id]: feedback({ key: key as never, answer: structuredClone(answer) as never, outcome: 'incorrect', optionNotes: {} }),
        },
      },
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Incorrect' })).toBeInTheDocument();
    expect(screen.getByText('The point needs every part right.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Add to answer|Remove|Move)/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('says while it is checking and ignores a second press', async () => {
    const held = deferred();
    const { calls, user } = await open({ [checkPath('q-single')]: () => held.promise });
    await user.click(screen.getByRole('radio', { name: 'Alpha' }));
    await user.click(checkButton());
    const busy = screen.getByRole('button', { name: 'Checking' });
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('radio', { name: 'Bravo' })).toBeDisabled();
    await user.click(busy);
    expect(checks(calls)).toHaveLength(1);
    held.resolve({ body: feedback() });
    expect(await verdict('Correct')).toBeInTheDocument();
  });

  it('says when the check failed, keeps the answer and can be repeated', async () => {
    let up = false;
    const { user } = await open({ [checkPath('q-single')]: () => (up ? { body: feedback() } : offline()) });
    await user.click(screen.getByRole('radio', { name: 'Alpha' }));
    await user.click(checkButton());
    expect(await screen.findByText('Your answer could not be checked. Check the connection and try again.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Alpha' })).toBeChecked();
    up = true;
    await user.click(checkButton());
    expect(await verdict('Correct')).toHaveFocus();
  });

  it('shows the answer the server marked, whichever try or device it came from', async () => {
    let up = false;
    const { calls, user } = await open({ [checkPath('q-single')]: () => (up ? { body: feedback() } : offline()) });
    // Twice under StrictMode.
    const before = loads(calls);
    await user.click(screen.getByRole('radio', { name: 'Alpha' }));
    await user.click(checkButton());
    await screen.findByRole('alert');
    // Changed before trying again: the server still holds, and marked, the first.
    await user.click(screen.getByRole('radio', { name: 'Bravo' }));
    up = true;
    await user.click(checkButton());
    expect(await verdict('Correct')).toHaveFocus();
    const chosen = screen.getByText('Your answer').closest('li')!;
    expect(chosen).toHaveTextContent('Alpha');
    // Said on the page and to a screen reader, and known without asking for the session again.
    expect(screen.getAllByText(EARLIER)).toHaveLength(2);
    expect(loads(calls)).toBe(before);
  });

  it('keeps the mark, and sends it with the locked answer, when a save of the question is still on its way', async () => {
    const held = deferred();
    let first = true;
    const { calls, user } = await open({
      [`PUT /attempts/${ATTEMPT}/items/q-single`]: () => {
        if (!first) return { body: {} };
        first = false;
        return held.promise;
      },
      // Another device checked Alpha first.
      [checkPath('q-single')]: () => ({ body: feedback() }),
    });
    await user.click(screen.getByRole('radio', { name: 'Bravo' }));
    await user.click(screen.getByRole('button', { name: 'Mark for Review' }));
    await user.click(checkButton());
    await verdict('Correct');
    expect(screen.getByText('Your answer').closest('li')).toHaveTextContent('Alpha');
    held.resolve({ status: 409, body: { error: { code: 'ANSWER_LOCKED', message: 'Locked' } } });
    await waitFor(() => expect(puts(calls).at(-1)?.body).toEqual({ answer: choice('a'), flagged: true }));
    await waitFor(() => expect(localStorage.getItem(mirrorKey(ATTEMPT))).toBeNull());
    expect(puts(calls)).toHaveLength(2);
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(screen.queryByText(/did not accept/)).not.toBeInTheDocument();
  });

  it('drops the reply to a check when another tab has taken over', async () => {
    const held = deferred();
    let locked = false;
    const { calls, user } = await open({
      [checkPath('q-single')]: () => held.promise,
      ...get(() =>
        studySession(
          locked
            ? { items: [{ questionId: 'q-single', answer: choice('a'), flagged: false }], checked: { 'q-single': feedback() } }
            : {},
        ),
      ),
    });
    await user.click(screen.getByRole('radio', { name: 'Alpha' }));
    await user.click(checkButton());
    await act(async () => {
      await navigator.locks.request(`azp:exam:${ATTEMPT}`, { steal: true }, () => undefined);
    });
    // This tab has not been told what it is by the server's reply, but by what it loaded.
    await screen.findByRole('heading', { name: 'This study session is open in another tab' });
    const sent = puts(calls).length;
    locked = true;
    await act(async () => {
      held.resolve({ body: feedback() });
      await sleep(50);
    });
    expect(screen.queryByRole('heading', { level: 2, name: 'Correct' })).not.toBeInTheDocument();
    expect(puts(calls)).toHaveLength(sent);

    await user.click(screen.getByRole('button', { name: 'Use this tab' }));
    expect(await verdict('Correct')).not.toHaveFocus();
  });

  it('drops the reply to a check whose screen has closed, leaving the newer change alone', async () => {
    const reply = deferred();
    const save = deferred();
    const { user } = await open({
      // A save still on its way keeps the queue, which the reopened session then shares.
      [`PUT /attempts/${ATTEMPT}/items/q-single`]: () => save.promise,
      [checkPath('q-single')]: () => reply.promise,
      'GET /dashboard': () => ({ body: emptyDashboard }),
    });
    await user.click(screen.getByRole('radio', { name: 'Alpha' }));
    await user.click(checkButton());
    await act(async () => {
      await router.navigate('/dashboard');
      await sleep(20);
    });
    await act(async () => {
      await router.navigate(`/exam/${ATTEMPT}`);
    });
    await user.click(await screen.findByRole('button', { name: 'Mark for Review' }));
    await act(async () => {
      reply.resolve({ body: feedback() });
      await sleep(50);
    });
    expect(JSON.parse(localStorage.getItem(mirrorKey(ATTEMPT))!)).toEqual({
      'q-single': { answer: choice('a'), flagged: true },
    });
  });

  it('opens an exam from a server that sends no checked questions', async () => {
    const { checked: _, ...bare } = session();
    mockApi({ [`GET /attempts/${ATTEMPT}`]: () => ({ body: bare }), ...saves() });
    renderApp();
    expect(await screen.findByRole('radio', { name: 'Alpha' })).toBeInTheDocument();
  });

  it('adopts the lock when a save is refused because the question was checked', async () => {
    let locked = false;
    const routes = {
      [`PUT /attempts/${ATTEMPT}/items/q-single`]: () => {
        locked = true;
        return { status: 409, body: { error: { code: 'ANSWER_LOCKED', message: 'Locked' } } };
      },
      ...get(() =>
        studySession(
          locked
            ? { items: [{ questionId: 'q-single', answer: choice('a'), flagged: false }], checked: { 'q-single': feedback() } }
            : {},
        ),
      ),
    };
    const { user } = await open(routes);
    await user.click(screen.getByRole('radio', { name: 'Bravo' }));
    expect(await verdict('Correct')).toHaveFocus();
    expect(screen.getAllByText(EARLIER)).toHaveLength(2);
    await waitFor(() => expect(screen.queryByText(/did not accept/)).not.toBeInTheDocument());
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(localStorage.getItem(mirrorKey(ATTEMPT))).toBeNull();
  });

  it('asks again on "Retry now" when the server could not be asked what it holds', async () => {
    let reachable = false;
    let asked = 0;
    const { user } = await open({
      [`PUT /attempts/${ATTEMPT}/items/q-single`]: fail(409, 'ANSWER_LOCKED'),
      [`GET /attempts/${ATTEMPT}`]: () => {
        // The first load answers; the question about the lock does not until the connection is back.
        if (asked++ < 2) return { body: studySession() };
        if (!reachable) return offline();
        return {
          body: studySession({
            items: [{ questionId: 'q-single', answer: choice('a'), flagged: false }],
            checked: { 'q-single': feedback() },
          }),
        };
      },
    });
    await user.click(screen.getByRole('radio', { name: 'Bravo' }));
    const retry = await screen.findByRole('button', { name: 'Retry now' });
    reachable = true;
    await user.click(retry);
    expect(await verdict('Correct')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry now' })).not.toBeInTheDocument());
  });

  it('shows in the question list which questions were checked', async () => {
    const { user } = await open({}, {
      items: [{ questionId: 'q-single', answer: choice('a'), flagged: false }],
      checked: { 'q-single': feedback() },
    });
    await user.click(screen.getByRole('button', { name: 'Question list' }));
    const list = within(screen.getByRole('dialog', { name: 'Question list' }));
    expect(list.getByRole('button', { name: 'Question 1, checked' })).toBeInTheDocument();
    expect(list.getByRole('button', { name: 'Question 2, unanswered' })).toBeInTheDocument();
    expect(list.getByText('Checked')).toBeInTheDocument();
  });

  it('can still be marked for review once checked, keeping the checked answer', async () => {
    const { calls, user } = await open(
      {},
      {
        items: [{ questionId: 'q-single', answer: choice('a'), flagged: false }],
        checked: { 'q-single': feedback() },
      },
    );
    await user.click(screen.getByRole('button', { name: 'Mark for Review' }));
    await waitFor(() => expect(puts(calls).at(-1)?.body).toEqual({ answer: choice('a'), flagged: true }));
  });

  it('resumes a checked question after a reload, over anything this browser still held', async () => {
    localStorage.setItem(mirrorKey(ATTEMPT), JSON.stringify({ 'q-single': { answer: choice('b'), flagged: true } }));
    const { calls } = await open(
      {},
      { items: [{ questionId: 'q-single', answer: choice('a'), flagged: false }], checked: { 'q-single': feedback() } },
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Correct' })).toBeInTheDocument();
    // Not news: the focus is not pulled to it.
    expect(screen.getByRole('heading', { level: 2, name: 'Correct' })).not.toHaveFocus();
    expect(screen.getByText('Your answer').closest('li')).toHaveTextContent('Alpha');
    // Only the mark is sent on, with the server's answer (twice when StrictMode loads twice).
    await waitFor(() => expect(puts(calls).length).toBeGreaterThan(0));
    for (const put of puts(calls)) expect(put.body).toEqual({ answer: choice('a'), flagged: true });
  });

  it('goes to the result when the session has already been finished', async () => {
    const { user } = await open({
      [checkPath('q-single')]: fail(409, 'ATTEMPT_FINISHED'),
      [`GET /attempts/${ATTEMPT}/result`]: () => ({ body: resultFor() }),
    });
    await user.click(screen.getByRole('radio', { name: 'Alpha' }));
    await user.click(checkButton());
    await waitFor(() => expect(router.path).toBe(`/exam/${ATTEMPT}/result`));
  });

  it('says when the session is gone', async () => {
    const { user } = await open({ [checkPath('q-single')]: fail(404, 'NOT_FOUND') });
    await user.click(screen.getByRole('radio', { name: 'Alpha' }));
    await user.click(checkButton());
    expect(await screen.findByRole('heading', { name: 'This study session no longer exists' })).toBeInTheDocument();
  });

  it('words finishing and leaving for a study session', async () => {
    const { user } = await open();
    expect(screen.getByText('Study mode')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Finish studying' }));
    expect(screen.getByRole('dialog', { name: 'Finish studying?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Finish and see results' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep working' }));
    await user.click(screen.getByRole('button', { name: 'Exit' }));
    expect(screen.getByRole('dialog', { name: 'Leave this study session?' })).toBeInTheDocument();
  });
});

describe('study results', () => {
  const studied = { ...result.summary, study: true, scorePercent: 80, passedBenchmark: null };

  it('has a score but no pass or fail, and says it does not count', async () => {
    mockApi({
      [`GET /attempts/${ATTEMPT}/result`]: () => ({ body: resultFor({}, { summary: studied, scorePercent: 80 }) }),
    });
    renderApp(`/exam/${ATTEMPT}/result`);
    await screen.findByRole('heading', { name: 'Your score' });
    expect(screen.getByText('80%')).toBeInTheDocument();
    expect(screen.getByText('Study')).toBeInTheDocument();
    expect(screen.getByText(/does not count toward your averages/)).toBeInTheDocument();
    expect(screen.queryByText(/passed|benchmark/i, { selector: '.verdict' })).not.toBeInTheDocument();
    expect(screen.queryByText(/700 on a scaled range/)).not.toBeInTheDocument();
  });

  it('keeps the mode when practising what was missed', async () => {
    const calls = mockApi({
      [`GET /attempts/${ATTEMPT}/result`]: () => ({ body: resultFor({}, { summary: studied }) }),
      'GET /attempts': () => ({ body: [] }),
      'POST /attempts': fail(422, 'NO_QUESTIONS'),
    });
    const user = userEvent.setup();
    renderApp(`/exam/${ATTEMPT}/result`);
    await user.click(await screen.findByRole('button', { name: 'Practice incorrect' }));
    await screen.findByRole('alert');
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ study: true, mode: 'incorrect' });
  });

  it('is labelled in the history and on the dashboard, without pass or fail', async () => {
    mockApi({ 'GET /attempts': () => ({ body: [studied] }), 'GET /certifications': () => ({ body: [] }) });
    renderApp('/history');
    const row = (await screen.findByRole('table', { name: 'All attempts' })).querySelector('tbody tr')!;
    expect(row).toHaveTextContent('Study');
    expect(row).toHaveTextContent('80%');
    expect(row).not.toHaveTextContent(/passed/);
    expect(screen.getByText('Study sessions do not count toward your averages.')).toBeInTheDocument();
  });

  it('shows a certification that has only been studied without scores', async () => {
    mockApi({
      'GET /dashboard': () => ({
        body: {
          ...emptyDashboard,
          recent: [studied],
          byCertification: [
            {
              examCode: 'AI-200',
              title: 'Azure AI Engineer',
              attempts: 0,
              averageScore: null,
              bestScore: null,
              lastScore: null,
              questionsSeen: 3,
              eligibleQuestions: 12,
              incorrectCount: 0,
              flaggedCount: 0,
              scores: [],
            },
          ],
        },
      }),
    });
    renderApp('/dashboard');
    await screen.findByRole('heading', { name: 'Progress by certification' });
    expect(screen.getAllByText('None yet')).toHaveLength(4);
    expect(screen.queryByText('No attempts yet')).not.toBeInTheDocument();
  });
});
