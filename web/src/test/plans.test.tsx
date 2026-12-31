/** Study plans: the editor, the dashboard card and the unsubscribe page. */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, StudyPlanRequest, StudyPlanView } from '../../../shared/contract.ts';
import { captureLinkToken } from '../features/auth/linkToken.ts';
import { dateIn, dayText, daysLeftText, reminderTime, todayText, yearAfter } from '../features/plans/planModel.ts';
import { detail } from './fixtures.ts';
import { deferred, emptyDashboard, fail, offline, renderApp, router } from './helpers.tsx';
import { mockApi, signedInUser, type Call } from './mockApi.ts';

type Routes = Parameters<typeof mockApi>[0];

// A clock that stands still, at noon mid-week, so that neither midnight nor a change of the clocks matters.
const NOW = new Date('2026-03-11T12:00:00Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const today = dateIn(zone, NOW);
const later = '2026-04-10';

function plan(over: Partial<StudyPlanView> = {}): StudyPlanView {
  return {
    examCode: 'AI-200',
    title: 'Azure AI Engineer',
    targetDate: later,
    days: [1, 3],
    questionsPerDay: 15,
    reminders: false,
    timeZone: zone,
    createdAt: '2026-03-01T10:00:00.000Z',
    today: { due: true, done: 5, goal: 15 },
    daysLeft: 30,
    // Sunday to Saturday around NOW, which is in this week in every time zone.
    week: Array.from({ length: 7 }, (_, day) => ({
      date: `2026-03-${String(8 + day).padStart(2, '0')}`,
      planned: day === 1 || day === 3,
      done: day === 1 ? 15 : 0,
    })),
    questionsSeen: 4,
    eligibleQuestions: 12,
    onTrack: true,
    ...over,
  };
}

function server(routes: Routes = {}, { user = signedInUser as AuthUser | null, remindersEnabled = true } = {}) {
  return mockApi({
    'GET /auth/session': () => ({ body: { user, googleEnabled: false, emailEnabled: true, remindersEnabled } }),
    'GET /certifications/AI-200': () => ({ body: detail }),
    'GET /dashboard': () => ({ body: emptyDashboard }),
    'GET /attempts': () => ({ body: [] }),
    ...routes,
  });
}

const box = (name: string) => screen.getByLabelText(name, { selector: 'input' });
const button = (name: string) => screen.getByRole('button', { name });
const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT');
const statusText = (text: string) =>
  waitFor(() => {
    const found = screen.getAllByRole('status').find((region) => region.textContent?.includes(text));
    expect(found).toBeDefined();
    return found!;
  });

async function editor(routes: Routes = {}, options?: Parameters<typeof server>[1]) {
  const calls = server(routes, options);
  const user = userEvent.setup();
  renderApp('/plans/AI-200');
  await screen.findByRole('button', { name: /^Save (plan|changes)$/ });
  return { calls, user };
}

/** A date input takes its value whole. */
async function chooseDate(user: ReturnType<typeof userEvent.setup>, value: string) {
  await user.clear(box('Exam date'));
  await user.type(box('Exam date'), value);
}

describe('plan words', () => {
  it('counts days and says where today stands', () => {
    expect(daysLeftText(-1)).toBe('The exam date has passed.');
    expect(daysLeftText(0)).toBe('The exam is today.');
    expect(daysLeftText(1)).toBe('1 day to go.');
    expect(todayText(plan())).toBe('Today: 5 of 15 questions.');
    expect(todayText(plan({ today: { due: false, done: 15, goal: 15 } }))).toMatch(/goal of 15 is reached/);
    expect(todayText(plan({ today: { due: false, done: 0, goal: 15 } }))).toBe('No study is planned today.');
    expect(dayText({ date: today, planned: true, done: 20 }, 15)).toBe('planned, goal reached, 20 questions answered');
    expect(dayText({ date: today, planned: false, done: 1 }, 15)).toBe('not planned, 1 question answered');
  });

  it('knows the date in a time zone and a year on', () => {
    const late = new Date('2026-03-01T23:30:00Z');
    expect(dateIn('UTC', late)).toBe('2026-03-01');
    expect(dateIn('Asia/Tokyo', late)).toBe('2026-03-02');
    expect(yearAfter('2026-03-01')).toBe('2027-03-01');
    // A zone this browser does not know: its own is used.
    expect(dateIn('Mars/Olympus', late)).toBe(dateIn(undefined, late));
  });

  it('says when reminders are sent, in local time first', () => {
    const local = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(
      new Date('2026-03-11T06:00:00Z'),
    );
    expect(reminderTime(NOW)).toBe(`around ${local} your time (06:00 UTC)`);
  });
});

describe('the plan editor', () => {
  it('starts with working days and twenty questions, and saves what was chosen', async () => {
    let held: StudyPlanRequest | undefined;
    const { calls, user } = await editor({
      'PUT /plans/AI-200': (call) => {
        held = call.body as StudyPlanRequest;
        return { body: plan(held) };
      },
    });
    expect(screen.getByRole('checkbox', { name: 'Monday' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Sunday' })).not.toBeChecked();
    expect(box('Questions per day')).toHaveValue(20);
    expect(screen.queryByRole('button', { name: 'Delete plan' })).not.toBeInTheDocument();

    await chooseDate(user, later);
    await user.click(screen.getByRole('checkbox', { name: 'Sunday' }));
    await user.click(screen.getByRole('checkbox', { name: 'Friday' }));
    await user.clear(box('Questions per day'));
    await user.type(box('Questions per day'), '30');
    await user.click(screen.getByRole('switch', { name: 'Email me a reminder' }));
    await user.click(button('Save plan'));

    expect(await statusText('Plan saved.')).toHaveFocus();
    expect(held).toEqual({ targetDate: later, days: [0, 1, 2, 3, 4], questionsPerDay: 30, reminders: true, timeZone: zone });
    expect(puts(calls)).toHaveLength(1);
    expect(box('Exam date')).toHaveValue(later);
    expect(box('Questions per day')).toHaveValue(30);
    expect(button('Save changes')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Friday' }));
    expect(screen.queryByText('Plan saved.')).not.toBeInTheDocument();
  });

  it('asks for a date, a day and a sensible goal before saving', async () => {
    const { calls, user } = await editor();
    for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) {
      await user.click(screen.getByRole('checkbox', { name: day }));
    }
    await user.clear(box('Questions per day'));
    await user.type(box('Questions per day'), '4');
    await user.click(button('Save plan'));
    expect(screen.getByText('Choose the date of your exam.')).toBeInTheDocument();
    expect(screen.getByText('Choose at least one day.')).toBeInTheDocument();
    expect(screen.getByText('Enter a whole number from 5 to 100.')).toBeInTheDocument();
    await chooseDate(user, '2020-01-01');
    await user.click(button('Save plan'));
    expect(screen.getByText(/^Choose a date from .* to /)).toBeInTheDocument();
    expect(puts(calls)).toHaveLength(0);
  });

  it.each([signedInUser, { ...signedInUser, emailVerified: false }])(
    'offers no reminder where the site sends none, whatever the address (%#)',
    async (user) => {
      await editor({}, { user, remindersEnabled: false });
      expect(screen.getByText('Reminders are not available on this site yet.')).toBeInTheDocument();
      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /Verify your email/ })).not.toBeInTheDocument();
    },
  );

  it('wants a verified address before a reminder', async () => {
    await editor({}, { user: { ...signedInUser, emailVerified: false } });
    const toggle = screen.getByRole('switch', { name: 'Email me a reminder' });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAccessibleDescription('Reminders need a verified email address.');
    expect(screen.getByRole('link', { name: 'Verify your email on the account page' })).toBeInTheDocument();
  });

  it('lets a reminder that is on be turned off where none are sent any more', async () => {
    const { user } = await editor({ 'GET /plans': () => ({ body: [plan({ reminders: true })] }) }, { remindersEnabled: false });
    const toggle = screen.getByRole('switch', { name: 'Email me a reminder' });
    expect(toggle).toBeEnabled();
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
  });

  it('opens with the plan there is, and asks for a new date when the old one has passed', async () => {
    await editor({ 'GET /plans': () => ({ body: [plan({ targetDate: '2026-01-10', daysLeft: -20 })] }) });
    expect(screen.getByText(/has passed\. Choose a new date\./)).toBeInTheDocument();
    expect(box('Exam date')).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: 'Wednesday' })).toBeChecked();
    expect(box('Questions per day')).toHaveValue(15);
  });

  it('deletes a plan after asking, also one already gone', async () => {
    const { calls, user } = await editor({
      'GET /plans': () => ({ body: [plan()] }),
      'DELETE /plans/AI-200': fail(404, 'NOT_FOUND'),
    });
    await user.click(button('Delete plan'));
    const dialog = screen.getByRole('dialog', { name: 'Delete this plan?' });
    await user.click(within(dialog).getByRole('button', { name: 'Keep it' }));
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
    await user.click(button('Delete plan'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete plan' }));
    expect(await statusText('Plan deleted.')).toHaveFocus();
    expect(box('Exam date')).toHaveValue('');
    expect(button('Save plan')).toBeInTheDocument();
  });

  it('keeps what was typed when saving fails, and says why', async () => {
    let answer: Routes[string] = offline;
    const { user } = await editor({ 'PUT /plans/AI-200': (call) => answer(call) });
    await chooseDate(user, later);
    await user.click(button('Save plan'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/connection|reach/i));
    expect(box('Exam date')).toHaveValue(later);
    answer = fail(422, 'NO_QUESTIONS');
    await user.click(button('Save plan'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('This exam has no practice questions yet.'));
  });

  it('says it is loading, and offers to try again', async () => {
    const held = deferred();
    let up = false;
    server({ 'GET /plans': () => (up ? { body: [] } : held.promise) });
    const user = userEvent.setup();
    renderApp('/plans/AI-200');
    expect(await screen.findByText('Loading your plan')).toBeInTheDocument();
    held.resolve({ status: 500, body: {} });
    await screen.findByRole('button', { name: 'Try again' });
    up = true;
    await user.click(button('Try again'));
    expect(await screen.findByRole('button', { name: 'Save plan' })).toBeInTheDocument();
  });

  it('says when there is no such exam, or nothing to practise', async () => {
    server({
      'GET /certifications/NOPE-1': fail(404, 'NOT_FOUND'),
      'GET /certifications/AI-200': () => ({ body: { ...detail, eligibleQuestions: 0 } }),
    });
    renderApp('/plans/nope-1');
    expect(await screen.findByRole('heading', { name: 'No such certification' })).toBeInTheDocument();
    router.navigate('/plans/AI-200');
    expect(await screen.findByRole('heading', { name: 'No practice questions yet' })).toBeInTheDocument();
  });

  it.each([
    ['an exam that has left the catalog', plan({ examCode: 'OLD-1', title: 'A retired exam' })],
    ['a plan made in a zone this browser does not know', plan({ examCode: 'OLD-1', title: 'A retired exam', timeZone: 'Mars/Olympus' })],
  ])('can still delete the plan of %s', async (_name, held) => {
    const calls = server({
      'GET /certifications/OLD-1': fail(404, 'NOT_FOUND'),
      'GET /plans': () => ({ body: [held] }),
      'DELETE /plans/OLD-1': () => ({ status: 204 }),
    });
    const user = userEvent.setup();
    renderApp('/plans/OLD-1');
    expect(await screen.findByText('A retired exam')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Save/ })).not.toBeInTheDocument();
    await user.click(button('Delete plan'));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete plan' }));
    expect(await statusText('Plan deleted.')).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Delete plan' })).not.toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it('asks a visitor to sign in', async () => {
    server({}, { user: null });
    renderApp('/plans/AI-200');
    await waitFor(() => expect(router.path).toMatch(/^\/login/));
  });
});

describe('the plan on the dashboard', () => {
  async function dashboard(routes: Routes) {
    server(routes);
    const user = userEvent.setup();
    renderApp('/dashboard');
    await screen.findByRole('heading', { level: 1 });
    return user;
  }
  const card = () => screen.findByRole('list', { name: 'AI-200: this week' });

  it('draws a plan made in a zone this browser does not know', async () => {
    await dashboard({ 'GET /plans': () => ({ body: [plan({ timeZone: 'Mars/Olympus' })] }) });
    expect(within(await card()).getAllByRole('listitem')).toHaveLength(7);
  });

  it('shows today, the week and the way into studying', async () => {
    await dashboard({ 'GET /plans': () => ({ body: [plan()] }) });
    const week = within(await card()).getAllByRole('listitem');
    expect(week).toHaveLength(7);
    expect(week[1]).toHaveTextContent('Monday: planned, goal reached, 15 questions answered');
    expect(week.filter((day) => day.getAttribute('aria-current') === 'date')).toHaveLength(1);
    expect(screen.getByText('Today: 5 of 15 questions.')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'AI-200: today’s goal' })).toHaveAttribute('value', '5');
    expect(screen.getByText(/30 days to go\. 4 of 12 questions seen\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Study now ?AI-200$/ })).toHaveAttribute(
      'href',
      '/certifications/AI-200?study=1&count=15',
    );
    expect(screen.getByRole('link', { name: /^Edit plan ?for AI-200$/ })).toHaveAttribute('href', '/plans/AI-200');
  });

  it('asks for a new date once the exam date has passed', async () => {
    await dashboard({ 'GET /plans': () => ({ body: [plan({ daysLeft: -2 })] }) });
    expect(await screen.findByRole('link', { name: /^Choose a new date ?for AI-200$/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Study now/ })).not.toBeInTheDocument();
  });

  it('offers to try again when the plans cannot be loaded, without losing the rest', async () => {
    let up = false;
    const user = await dashboard({
      'GET /dashboard': () => ({ body: { ...emptyDashboard, inProgress: [] , totals: { ...emptyDashboard.totals, examsCompleted: 1 } } }),
      'GET /plans': () => (up ? { body: [plan()] } : { status: 500, body: {} }),
    });
    await screen.findByRole('heading', { name: 'Your study plan could not be loaded' });
    expect(screen.getByText('Exams completed')).toBeInTheDocument();
    up = true;
    await user.click(button('Try again'));
    expect(await card()).toBeInTheDocument();
  });

  it('says how to make a plan when there is none', async () => {
    await dashboard({
      'GET /dashboard': () => ({ body: { ...emptyDashboard, totals: { ...emptyDashboard.totals, examsCompleted: 1 } } }),
    });
    expect(await screen.findByText(/No study plan yet/)).toBeInTheDocument();
  });

  it('is linked from the certification page', async () => {
    server();
    renderApp('/certifications/AI-200');
    expect(await screen.findByRole('link', { name: /Plan your study/ })).toHaveAttribute('href', '/plans/AI-200');
  });
});

describe('unsubscribing', () => {
  const TOKEN = 'uns_en-123';
  const signedOut = { user: null };
  const open = (address = `/unsubscribe#token=${TOKEN}`, routes: Routes = {}) => {
    const calls = server({ 'POST /reminders/unsubscribe': () => ({ status: 204 }), ...routes }, signedOut);
    const user = userEvent.setup();
    renderApp(address);
    return { calls, user };
  };
  const posts = (calls: Call[]) => calls.filter((c) => c.path === '/reminders/unsubscribe');

  it('acts only after a click, takes the token off the address and keeps it nowhere', async () => {
    const { calls, user } = open();
    await screen.findByRole('button', { name: 'Stop reminder emails' });
    expect(posts(calls)).toHaveLength(0);
    await waitFor(() => expect(router.hash).toBe(''));
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toContain(TOKEN);

    await user.click(button('Stop reminder emails'));
    expect(await statusText('You will get no more reminder emails.')).toHaveFocus();
    expect(posts(calls)).toHaveLength(1);
    expect(posts(calls)[0]?.body).toEqual({ token: TOKEN });
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('still has the token that was taken off before the app started', async () => {
    window.history.replaceState(null, '', `/unsubscribe#token=${TOKEN}`);
    captureLinkToken();
    expect(window.location.pathname + window.location.hash).toBe('/unsubscribe');
    window.history.replaceState(null, '', '/');
    const { calls, user } = open('/unsubscribe');
    await user.click(await screen.findByRole('button', { name: 'Stop reminder emails' }));
    await waitFor(() => expect(posts(calls)[0]?.body).toEqual({ token: TOKEN }));
  });

  it('says so without a token', async () => {
    const { calls } = open('/unsubscribe');
    expect(await screen.findByRole('heading', { name: 'This link does not work' })).toBeInTheDocument();
    expect(posts(calls)).toHaveLength(0);
  });

  it('says so when the link is refused', async () => {
    const { user } = open(undefined, { 'POST /reminders/unsubscribe': fail(400, 'LINK_INVALID') });
    await user.click(await screen.findByRole('button', { name: 'Stop reminder emails' }));
    expect(await screen.findByRole('heading', { name: 'This link does not work' })).toHaveFocus();
  });

  it('can be tried again without a connection', async () => {
    let up = false;
    const { user } = open(undefined, { 'POST /reminders/unsubscribe': () => (up ? { status: 204 } : offline()) });
    await user.click(await screen.findByRole('button', { name: 'Stop reminder emails' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/connection|reach/i));
    up = true;
    await user.click(button('Stop reminder emails'));
    expect(await statusText('You will get no more reminder emails.')).toBeInTheDocument();
  });
});
