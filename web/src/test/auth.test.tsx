/** Accounts: the two pages, guards, a session that ends, and one browser shared by two people. */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AuthErrorCode, AuthUser } from '../../../shared/contract.ts';
import { nextSession, onUnauthenticated, request } from '../api/client.ts';
import { AUTH_KEY, USER_KEY } from '../features/auth/account.ts';
import { safeNext } from '../features/auth/paths.ts';
import { mirrorKey, positionKey } from '../features/exam/saveQueue.ts';
import { THEME_KEY } from '../lib/theme.ts';
import { session } from './fixtures.ts';
import {
  ATTEMPT,
  choice,
  deferred,
  emptyDashboard,
  examReady,
  fail,
  offline,
  puts,
  renderApp,
  resultFor,
  router,
  saves,
  sleep,
} from './helpers.tsx';
import { mockApi, signedInUser, type Call } from './mockApi.ts';

const ada = signedInUser;
const bo: AuthUser = { ...ada, id: 'user-2', email: 'bo@example.com', name: 'Bo Diaz', isAdmin: false };
const unauthenticated = fail(401, 'UNAUTHENTICATED', 'Sign in to continue');

type Routes = Parameters<typeof mockApi>[0];

/** A server that knows who is signed in. */
function server(user: AuthUser | null, routes: Routes = {}) {
  const state = { user, googleEnabled: false };
  const reply = () => ({ body: { ...state } });
  const calls = mockApi({
    'GET /auth/session': reply,
    'POST /auth/login': ({ body }: Call) => {
      state.user = (body as { email: string }).email === bo.email ? bo : ada;
      return reply();
    },
    'POST /auth/signup': () => {
      state.user = ada;
      return { status: 201, ...reply() };
    },
    'POST /auth/logout': () => {
      state.user = null;
      return { status: 204 };
    },
    'GET /certifications': () => ({ body: [] }),
    'GET /dashboard': () => ({ body: emptyDashboard }),
    'GET /attempts': () => ({ body: [] }),
    ...routes,
  });
  return { calls, state };
}

const box = (name: string) => screen.getByLabelText(name, { selector: 'input' });
const heading = (name: string | RegExp) => screen.findByRole('heading', { level: 1, name });
const posts = (calls: Call[], path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);
const nav = () => within(screen.getByRole('navigation', { name: 'Main' }));
const mirror = () => localStorage.getItem(mirrorKey(ATTEMPT));
const leave = (optionId: string) =>
  localStorage.setItem(mirrorKey(ATTEMPT), JSON.stringify({ 'q-single': { answer: choice(optionId), flagged: false } }));
const storageEvent = (key: string, newValue: string) =>
  act(async () => void window.dispatchEvent(new StorageEvent('storage', { key, newValue })));

async function signIn(user = userEvent.setup(), email = ada.email) {
  await user.type(box('Email'), email);
  await user.type(box('Password'), 'correct horse');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

async function signUp(user = userEvent.setup()) {
  await user.type(box('Name'), '  Ada Lovelace ');
  await user.type(box('Email'), ada.email);
  await user.type(box('Password'), '  spaced pass  ');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
}

describe('sign-in and sign-up forms', () => {
  it('labels its fields for password managers and can show the password', async () => {
    server(null);
    const user = userEvent.setup();
    renderApp('/signup');
    await heading('Create an account');
    expect(box('Name')).toHaveAttribute('autocomplete', 'name');
    expect(box('Email')).toHaveAttribute('autocomplete', 'email');
    expect(box('Password')).toHaveAttribute('autocomplete', 'new-password');
    expect(box('Password')).toHaveAccessibleDescription('At least 10 characters.');
    expect(box('Password')).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(box('Password')).toHaveAttribute('type', 'text');
    await user.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(box('Password')).toHaveAttribute('type', 'password');
  });

  it('asks a password manager for the saved login', async () => {
    server(null);
    renderApp('/login');
    await heading('Sign in');
    expect(box('Email')).toHaveAttribute('autocomplete', 'username');
    expect(box('Password')).toHaveAttribute('autocomplete', 'current-password');
  });

  it('describes each invalid field, focuses the first and sends nothing', async () => {
    const { calls } = server(null);
    const user = userEvent.setup();
    renderApp('/signup');
    await heading('Create an account');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(box('Name')).toHaveFocus();
    expect(box('Name')).toHaveAccessibleDescription('Enter your name.');
    expect(box('Email')).toHaveAccessibleDescription('Enter your email address.');
    expect(box('Password')).toHaveAccessibleDescription('Use at least 10 characters.');

    // Pasted: typing this much a key at a time takes seconds.
    for (const [field, value] of [['Name', 'x'.repeat(81)], ['Email', 'ada@nowhere'], ['Password', 'x'.repeat(201)]] as const) {
      await user.click(box(field));
      await user.paste(value);
    }
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(box('Name')).toHaveAccessibleDescription('Use 80 characters or fewer.');
    expect(box('Email')).toHaveAccessibleDescription('Enter a valid email address.');
    expect(box('Password')).toHaveAccessibleDescription('Use 200 characters or fewer.');
    expect(posts(calls, '/auth/signup')).toHaveLength(0);
  });

  it('trims the name but never the password, then confirms the session', async () => {
    const { calls } = server(null);
    renderApp('/signup');
    await heading('Create an account');
    await signUp();
    await heading('Dashboard');
    expect(posts(calls, '/auth/signup')[0]?.body).toEqual({ name: 'Ada Lovelace', email: ada.email, password: '  spaced pass  ' });
    const paths = calls.map((c) => c.path);
    expect(paths.slice(paths.indexOf('/auth/signup'), paths.indexOf('/dashboard'))).toEqual(['/auth/signup', '/auth/session']);
    expect(nav().getByText(ada.name)).toBeInTheDocument();
  });

  it('sends one request however often it is pressed', async () => {
    const reply = deferred();
    const { calls } = server(null, { 'POST /auth/login': () => reply.promise });
    const user = userEvent.setup();
    renderApp('/login');
    await heading('Sign in');
    await signIn(user);
    const button = screen.getByRole('button', { name: 'Signing in' });
    expect(button).toBeDisabled();
    await user.type(box('Password'), '{Enter}');
    expect(posts(calls, '/auth/login')).toHaveLength(1);
    await act(async () => reply.resolve(fail(500, 'INTERNAL', 'Try later')()));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try later');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it.each([
    [401, 'INVALID_CREDENTIALS', 'That email and password do not match.'],
    [429, 'TOO_MANY_ATTEMPTS', 'Too many sign-in attempts. Try again in a few minutes.'],
  ])('explains a %s %s and stays on the page', async (status, code, message) => {
    server(null, { 'POST /auth/login': fail(status, code) });
    renderApp('/login');
    await heading('Sign in');
    await signIn();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(alert).toHaveFocus();
    expect(router.path).toBe('/login');
  });

  it('puts a taken email on the email field', async () => {
    server(null, { 'POST /auth/signup': fail(409, 'EMAIL_TAKEN') });
    renderApp('/signup');
    await heading('Create an account');
    await signUp();
    await waitFor(() => expect(box('Email')).toHaveFocus());
    expect(box('Email')).toHaveAccessibleDescription('An account with this email already exists. Sign in instead.');
  });

  it("puts the server's validation messages on their fields", async () => {
    server(null, {
      'POST /auth/signup': () => ({
        status: 400,
        body: { error: { code: 'VALIDATION', message: 'Not valid', details: [{ path: 'password', message: 'Too common.' }] } },
      }),
    });
    renderApp('/signup');
    await heading('Create an account');
    await signUp();
    await waitFor(() => expect(box('Password')).toHaveFocus());
    expect(box('Password')).toHaveAccessibleDescription('Too common.');
  });

  it('says that cookies are blocked when the session does not take', async () => {
    const { state } = server(null, { 'POST /auth/login': () => ({ body: { user: ada, googleEnabled: false } }) });
    renderApp('/login?next=%2Fhistory');
    await heading('Sign in');
    await signIn();
    expect(await screen.findByRole('alert')).toHaveTextContent('Your browser is blocking cookies');
    expect(state.user).toBeNull();
    expect(router.path).toBe('/login?next=%2Fhistory');
  });

  it('keeps where the person was heading between the two pages and after signing in', async () => {
    server(null, { 'GET /attempts': () => ({ body: [] }) });
    const user = userEvent.setup();
    renderApp('/login?next=%2Fhistory');
    await heading('Sign in');
    await user.click(screen.getByRole('link', { name: 'Create an account' }));
    expect(router.path).toBe('/signup?next=%2Fhistory');
    expect(nav().getByRole('link', { name: 'Sign In' })).toHaveAttribute('href', '/login?next=%2Fhistory');
    await user.click(within(screen.getByRole('main')).getByRole('link', { name: 'Sign in' }));
    expect(router.path).toBe('/login?next=%2Fhistory');
    await signIn(user);
    await waitFor(() => expect(router.path).toBe('/history'));
  });
});

describe('Google', () => {
  it('is not offered unless the server has it', async () => {
    server(null);
    renderApp('/login');
    await heading('Sign in');
    expect(screen.queryByRole('link', { name: 'Continue with Google' })).not.toBeInTheDocument();
  });

  it.each(['/login', '/signup'])('is a full-page link that carries next, on %s', async (page) => {
    const { state } = server(null);
    state.googleEnabled = true;
    renderApp(`${page}?next=%2Fhistory%3Fx%3D1`);
    expect(await screen.findByRole('link', { name: 'Continue with Google' })).toHaveAttribute(
      'href',
      '/api/auth/google/start?next=%2Fhistory%3Fx%3D1',
    );
  });

  it.each<[AuthErrorCode, RegExp]>([
    ['google_failed', /did not work/],
    ['google_cancelled', /was cancelled/],
    ['google_unverified', /has not verified that email address/],
    ['google_link_required', /Sign in with your password once to connect Google/],
    [
      'google_too_many',
      /Too many sign-ups from your network\. Try again later\. If you already have an account, you can still sign in\./,
    ],
  ])('explains %s', async (code, message) => {
    server(null);
    renderApp(`/login?error=${code}`);
    await heading('Sign in');
    expect(screen.getByRole('alert')).toHaveTextContent(message);
  });

  it('shows nothing for an unknown error code', async () => {
    server(null);
    renderApp('/login?error=toString');
    await heading('Sign in');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('guards', () => {
  it.each(['/dashboard', '/history?exam=AI-200', '/admin', `/exam/${ATTEMPT}`, `/exam/${ATTEMPT}/result`, `/exam/${ATTEMPT}/review`])(
    'sends a signed-out visitor from %s to sign in, and asks for nothing else',
    async (path) => {
      const { calls } = server(null);
      renderApp(path);
      await heading('Sign in');
      expect(router.path).toBe(`/login?next=${encodeURIComponent(path)}`);
      expect(calls.filter((c) => c.path !== '/auth/session')).toHaveLength(0);
    },
  );

  it.each(['/', '/certifications', '/certifications/AI-200?mode=custom', '/sample', '/login', '/signup', '/nothing-here'])('leaves %s open to anyone', async (path) => {
    server(null);
    renderApp(path);
    await screen.findByRole('navigation', { name: 'Main' });
    expect(router.path).toBe(path);
    expect(nav().getByRole('link', { name: 'Sign In' })).toBeInTheDocument();
    expect(nav().getByRole('link', { name: 'Start Free Practice' })).toBeInTheDocument();
    for (const name of ['Dashboard', 'History', 'Question bank']) {
      expect(nav().queryByRole('link', { name })).not.toBeInTheDocument();
    }
  });

  it.each(['/login', '/signup'])('sends a signed-in visitor from %s to next', async (page) => {
    server(ada);
    renderApp(`${page}?next=%2Fhistory`);
    await heading('History');
    expect(router.path).toBe('/history');
  });

  it.each([
    '//evil.example',
    '/\\evil.example',
    'https://evil.example/x',
    'javascript:alert(1)',
    'dashboard',
    '/a\nb',
    '/\t/evil.example',
    '/..//evil.example',
    '/%2e%2e//evil.example',
    '',
    null,
  ])('does not follow the next %j', (next) => {
    expect(safeNext(next)).toBe('/dashboard');
  });

  it('follows a path on this site, and lands on the dashboard for an unsafe one', async () => {
    expect(safeNext('/exam/a/review?show=incorrect')).toBe('/exam/a/review?show=incorrect');
    server(ada);
    renderApp('/login?next=%2F%2Fevil.example');
    await heading('Dashboard');
    expect(router.path).toBe('/dashboard');
  });

  it('shows neither page nor sign-in form until the session is known', async () => {
    const reply = deferred();
    mockApi({ 'GET /auth/session': () => reply.promise, 'GET /dashboard': () => ({ body: emptyDashboard }) });
    renderApp('/dashboard');
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    await act(async () => reply.resolve({ body: { user: ada, googleEnabled: false } }));
    await heading('Dashboard');
  });

  it('can ask for the session again after a failure', async () => {
    let up = false;
    mockApi({
      'GET /auth/session': () => (up ? { body: { user: null, googleEnabled: false } } : offline()),
    });
    const user = userEvent.setup();
    renderApp('/login');
    expect(await screen.findByRole('alert')).toHaveTextContent('The app could not start');
    up = true;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await heading('Sign in');
  });

  it('offers the question bank to an administrator', async () => {
    server(ada);
    renderApp('/dashboard');
    await heading('Dashboard');
    expect(nav().getByRole('link', { name: 'Question bank' })).toBeInTheDocument();
    expect(nav().getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(nav().queryByRole('link', { name: 'Sign In' })).not.toBeInTheDocument();
  });

  it('tells anyone else that they have no access', async () => {
    const { calls } = server(bo);
    renderApp('/admin');
    await heading('No access');
    expect(nav().queryByRole('link', { name: 'Question bank' })).not.toBeInTheDocument();
    expect(calls.some((c) => c.path.startsWith('/admin'))).toBe(false);
  });
});

describe('a session that ends during an exam', () => {
  /** Saves are refused until someone signs in again. */
  function exam() {
    const stored = new Map<string, unknown>();
    const made = server(ada, {
      [`GET /attempts/${ATTEMPT}`]: () =>
        made.state.user?.id === ada.id
          ? { body: session({ items: [...stored].map(([questionId, v]) => ({ questionId, ...(v as object) })) as never }) }
          : fail(404, 'NOT_FOUND')(),
      ...saves(({ path, body }) => {
        if (!made.state.user) return unauthenticated();
        stored.set(path.split('/').pop()!, body);
        return { body: {} };
      }),
    });
    return { ...made, stored };
  }

  async function expire() {
    const made = exam();
    const user = userEvent.setup();
    renderApp();
    await examReady();
    made.state.user = null;
    await user.click(screen.getByRole('radio', { name: 'Bravo' }));
    await heading('Sign in');
    expect(router.path).toBe(`/login?next=${encodeURIComponent(`/exam/${ATTEMPT}`)}`);
    expect(screen.getByRole('status')).toHaveTextContent('Your session ended');
    return { ...made, user };
  }

  it.each(['with', 'without'])('keeps the answer and sends it when the same person returns, %s storage', async (storage) => {
    if (storage === 'without') {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('denied', 'QuotaExceededError');
      });
    }
    const { calls, stored, user } = await expire();
    if (storage === 'with') expect(mirror()).toContain('"b"');
    await act(() => sleep(1200));
    expect(puts(calls)).toHaveLength(1);

    await signIn(user);
    expect(await screen.findByRole('radio', { name: 'Bravo' })).toBeChecked();
    await waitFor(() => expect(stored.get('q-single')).toEqual({ answer: choice('b'), flagged: false }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mirror()).toBeNull();
  });

  it('drops the answer, without sending it, when someone else signs in', async () => {
    const { calls, user } = await expire();
    localStorage.setItem(THEME_KEY, 'dark');
    await signIn(user, bo.email);
    expect(await screen.findByRole('heading', { name: 'This exam no longer exists' })).toBeInTheDocument();
    expect(puts(calls)).toHaveLength(1);
    expect(mirror()).toBeNull();
    expect(localStorage.getItem(positionKey(ATTEMPT))).toBeNull();
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(localStorage.getItem(USER_KEY)).toBe(bo.id);
  });

  /** Google's sign-in ends in a page load in the other tab, which announces itself this way. */
  const announced = 'in:another-tab';
  const hearOtherTab = async () => {
    localStorage.setItem(AUTH_KEY, announced);
    await storageEvent(AUTH_KEY, announced);
  };

  it('resumes, and sends the answer, when the same person signs in by a page load elsewhere', async () => {
    const { calls, state, stored } = await expire();
    const asked = () => calls.filter((c) => c.path === '/auth/session').length;
    const before = asked();
    state.user = ada;
    await hearOtherTab();
    expect(await screen.findByRole('radio', { name: 'Bravo' })).toBeChecked();
    await waitFor(() => expect(stored.get('q-single')).toEqual({ answer: choice('b'), flagged: false }));
    expect(mirror()).toBeNull();
    // Asked once, and not announced back.
    expect(asked()).toBe(before + 1);
    expect(localStorage.getItem(AUTH_KEY)).toBe(announced);
  });

  it('drops the answer when someone else signs in by a page load elsewhere', async () => {
    const { calls, state } = await expire();
    // What the other tab's page load has done to the storage by the time it announces.
    localStorage.removeItem(mirrorKey(ATTEMPT));
    localStorage.setItem(USER_KEY, bo.id);
    state.user = bo;
    await hearOtherTab();
    expect(await screen.findByRole('heading', { name: 'This exam no longer exists' })).toBeInTheDocument();
    await act(() => sleep(1200));
    expect(puts(calls)).toHaveLength(1);
    expect(mirror()).toBeNull();
    expect(localStorage.getItem(AUTH_KEY)).toBe(announced);
  });

  it('is not what the hosted password prompt means', async () => {
    let locked = true;
    const made = server(ada, {
      [`GET /attempts/${ATTEMPT}`]: () => ({ body: session() }),
      ...saves(() => (locked ? fail(401, 'UNAUTHORIZED', 'A password is required')() : { body: {} })),
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('radio', { name: 'Bravo' }));
    await screen.findByRole('alert');
    expect(router.path).toBe(`/exam/${ATTEMPT}`);
    // Unsent rather than refused: it goes again by itself.
    locked = false;
    await waitFor(() => expect(mirror()).toBeNull(), { timeout: 3000 });
    expect(puts(made.calls)).toHaveLength(2);
  });

  const asked = (calls: Call[]) => calls.filter((c) => c.path === '/auth/session').length;

  it('is ended by any other request too', async () => {
    const made = server(ada, {
      'GET /dashboard': () => {
        made.state.user = null;
        return unauthenticated();
      },
    });
    renderApp('/dashboard');
    await heading('Sign in');
    expect(router.path).toBe('/login?next=%2Fdashboard');
  });

  it('is not ended when the cookie is still good: what could not be saved is sent again', async () => {
    let stale = true;
    const made = server(ada, {
      [`GET /attempts/${ATTEMPT}`]: () => ({ body: session() }),
      // As after a password change in another tab: the request carried the old cookie.
      ...saves(() => (stale ? ((stale = false), unauthenticated()) : { body: {} })),
    });
    const user = userEvent.setup();
    renderApp();
    await examReady();
    const before = asked(made.calls);
    await user.click(screen.getByRole('radio', { name: 'Bravo' }));
    await waitFor(() => expect(puts(made.calls)).toHaveLength(2));
    await waitFor(() => expect(mirror()).toBeNull());
    expect(router.path).toBe(`/exam/${ATTEMPT}`);
    expect(screen.getByRole('radio', { name: 'Bravo' })).toBeChecked();
    expect(asked(made.calls)).toBe(before + 1);
  });

  it('is believed, without asking over and over, when refusals go on', async () => {
    const made = server(ada, {
      [`GET /attempts/${ATTEMPT}`]: () => ({ body: session() }),
      ...saves(unauthenticated),
    });
    const user = userEvent.setup();
    renderApp();
    await examReady();
    const before = asked(made.calls);
    await user.click(screen.getByRole('radio', { name: 'Bravo' }));
    await heading('Sign in');
    await act(() => sleep(300));
    expect(puts(made.calls)).toHaveLength(2);
    expect(asked(made.calls)).toBe(before + 1);
    expect(mirror()).toContain('"b"');
  });

  it('asks once for refusals that arrive together', async () => {
    const reply = deferred();
    let held = false;
    const made = server(ada, {
      'GET /auth/session': () => (held ? reply.promise : { body: { user: ada, googleEnabled: false } }),
      'GET /refused': unauthenticated,
    });
    renderApp('/certifications');
    await heading('Exams Library');
    held = true;
    const before = asked(made.calls);
    const refused = () => expect(request('/refused')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await act(async () => void (await Promise.all([refused(), refused()])));
    expect(asked(made.calls)).toBe(before + 1);
    await act(async () => reply.resolve({ body: { user: null, googleEnabled: false } }));
    expect(nav().getByRole('link', { name: 'Sign In' })).toBeInTheDocument();
  });

  it('follows the change of account when the cookie turns out to be another one', async () => {
    const made = server(ada, {
      'GET /dashboard': () => {
        if (made.state.user?.id === bo.id) return { body: emptyDashboard };
        made.state.user = bo;
        return unauthenticated();
      },
    });
    leave('b');
    localStorage.setItem(USER_KEY, ada.id);
    renderApp('/dashboard');
    await waitFor(() => expect(nav().getByText(bo.name)).toBeInTheDocument());
    await heading('Dashboard');
    expect(router.path).toBe('/dashboard');
    expect(mirror()).toBeNull();
    expect(screen.queryByText(/Your session ended/)).not.toBeInTheDocument();
  });

  it('is not ended by a late reply to a request from before the last sign-in', async () => {
    const reply = deferred();
    mockApi({ 'GET /dashboard': () => reply.promise });
    const listener = vi.fn();
    const stop = onUnauthenticated(listener);
    const late = expect(request('/dashboard')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    nextSession();
    reply.resolve(unauthenticated());
    await late;
    expect(listener).not.toHaveBeenCalled();
    stop();
  });
});

describe('a shared browser', () => {
  it.each([
    ['someone', ada, /^in:/],
    ['no one', null, null],
  ])('tells the other tabs when a page load finds %s signed in', async (_name, user, written) => {
    server(user);
    renderApp('/certifications');
    await screen.findByRole('navigation', { name: 'Main' });
    if (written) expect(localStorage.getItem(AUTH_KEY)).toMatch(written);
    else expect(localStorage.getItem(AUTH_KEY)).toBeNull();
  });

  it.each([
    [ada.id, true],
    [bo.id, false],
  ])('keeps stored answers only for the account that left them (%s)', async (last, kept) => {
    localStorage.setItem(USER_KEY, last);
    localStorage.setItem(THEME_KEY, 'dark');
    localStorage.setItem(positionKey('other'), '2');
    leave('b');
    server(ada);
    renderApp('/dashboard');
    await heading('Dashboard');
    expect(mirror() !== null).toBe(kept);
    expect(localStorage.getItem(positionKey('other')) !== null).toBe(kept);
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
  });

  it('does not show a result left in the history by another account', async () => {
    const { calls } = server(ada, { [`GET /attempts/${ATTEMPT}/result`]: fail(404, 'NOT_FOUND', 'Attempt not found') });
    renderApp(`/exam/${ATTEMPT}/result`, { result: resultFor(), owner: bo.id });
    expect(await screen.findByRole('alert')).toHaveTextContent('Attempt not found');
    expect(calls.map((c) => c.path)).toContain(`/attempts/${ATTEMPT}/result`);
    expect(screen.queryByRole('heading', { name: 'Your score' })).not.toBeInTheDocument();
  });

  async function signOut(routes: Routes = {}) {
    leave('b');
    localStorage.setItem(THEME_KEY, 'dark');
    localStorage.setItem(positionKey(ATTEMPT), '1');
    const made = server(ada, { ...saves(), ...routes });
    const user = userEvent.setup();
    renderApp('/dashboard');
    await heading('Dashboard');
    await user.click(nav().getByRole('button', { name: 'Sign out' }));
    return { ...made, user };
  }

  it('sends what is unsaved, signs out and forgets the attempts', async () => {
    const { calls } = await signOut();
    await heading('Sign in');
    expect(router.path).toBe('/login');
    const sent = calls.map((c) => `${c.method} ${c.path}`);
    expect(sent.indexOf(`PUT /attempts/${ATTEMPT}/items/q-single`)).toBeLessThan(sent.indexOf('POST /auth/logout'));
    expect(mirror()).toBeNull();
    expect(localStorage.getItem(positionKey(ATTEMPT))).toBeNull();
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(localStorage.getItem(AUTH_KEY)).toMatch(/^out:/);
    expect(nav().getByRole('link', { name: 'Sign In' })).toBeInTheDocument();
  });

  it.each([
    ['refused', fail(400, 'VALIDATION')],
    ['without a session', unauthenticated],
  ])('warns before deleting answers that were %s, and can stay', async (_name, reply) => {
    const { calls, user } = await signOut(saves(reply));
    const dialog = await screen.findByRole('dialog', { name: 'Unsaved answers' });
    expect(dialog).toHaveTextContent('1 change to your answers could not be sent');
    await user.click(within(dialog).getByRole('button', { name: 'Stay signed in' }));
    expect(router.path).toBe('/dashboard');
    expect(mirror()).toContain('"b"');
    expect(posts(calls, '/auth/logout')).toHaveLength(0);

    await user.click(nav().getByRole('button', { name: 'Sign out' }));
    await user.click(await screen.findByRole('button', { name: 'Sign out and delete' }));
    await heading('Sign in');
    expect(mirror()).toBeNull();
    expect(posts(calls, '/auth/logout')).toHaveLength(1);
  });

  it('stays signed in, and keeps the data, when the server cannot be told', async () => {
    await signOut({ 'POST /auth/logout': offline });
    const dialog = await screen.findByRole('dialog', { name: 'Could not sign out' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('could not be reached');
    expect(router.path).toBe('/dashboard');
    expect(localStorage.getItem(positionKey(ATTEMPT))).toBe('1');
  });

  it('follows a sign-out made in another tab', async () => {
    leave('b');
    server(ada);
    renderApp('/dashboard');
    await heading('Dashboard');
    await storageEvent(AUTH_KEY, 'out:1');
    await heading('Sign in');
    expect(router.path).toBe('/login');
    expect(mirror()).toBeNull();
  });

  it("follows another account signed in elsewhere, sending nothing of the first's and keeping the second's", async () => {
    const { calls, state } = server(ada, {
      [`GET /attempts/${ATTEMPT}`]: () => (state.user?.id === ada.id ? { body: session() } : fail(404, 'NOT_FOUND')()),
      ...saves(offline),
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('radio', { name: 'Bravo' }));
    await screen.findByRole('alert');

    // The other tab clears what was stored, stores its own and names its account.
    localStorage.clear();
    localStorage.setItem(mirrorKey('theirs'), '{}');
    localStorage.setItem(USER_KEY, bo.id);
    state.user = bo;
    await storageEvent(USER_KEY, bo.id);
    expect(await screen.findByRole('heading', { name: 'This exam no longer exists' })).toBeInTheDocument();
    await act(() => sleep(1200));
    expect(puts(calls)).toHaveLength(1);
    expect(mirror()).toBeNull();
    expect(localStorage.getItem(mirrorKey('theirs'))).toBe('{}');
  });

  it('adds nothing to the signed-out state for a sign-out heard twice', async () => {
    server(null);
    renderApp('/certifications');
    await screen.findByRole('navigation', { name: 'Main' });
    await storageEvent(AUTH_KEY, 'out:2');
    expect(router.path).toBe('/certifications');
  });
});
