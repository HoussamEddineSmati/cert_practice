/** Account emails: forgot and reset password, verifying an address, the account page and the banner. */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AuthUser } from '../../../shared/contract.ts';
import { scrubPath } from '../monitoring/analytics.tsx';
import { scrubBreadcrumb, scrubUrl } from '../monitoring/sentry.ts';
import { AUTH_KEY, USER_KEY } from '../features/auth/account.ts';
import { captureLinkToken } from '../features/auth/linkToken.ts';
import { session } from './fixtures.ts';
import { deferred, emptyDashboard, examReady, fail, offline, renderApp, router } from './helpers.tsx';
import { mockApi, signedInUser, type Call } from './mockApi.ts';

const ada = signedInUser;
const unverified: AuthUser = { ...ada, emailVerified: false };
const googleOnly: AuthUser = { ...ada, hasPassword: false, hasGoogle: true };
const TOKEN = 'tok_en-123';

type Routes = Parameters<typeof mockApi>[0];

function server(user: AuthUser | null, routes: Routes = {}, { emailEnabled = true } = {}) {
  const state = { user, googleEnabled: false, emailEnabled, remindersEnabled: false };
  const calls = mockApi({
    'GET /auth/session': () => ({ body: { ...state } }),
    'GET /dashboard': () => ({ body: emptyDashboard }),
    'GET /attempts': () => ({ body: [] }),
    'GET /certifications': () => ({ body: [] }),
    ...routes,
  });
  return { calls, state };
}

const box = (name: string) => screen.getByLabelText(name, { selector: 'input' });
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const button = (name: string) => screen.getByRole('button', { name });
const link = (name: string) => screen.queryByRole('link', { name });
const posts = (calls: Call[], path: string) => calls.filter((c) => c.method === 'POST' && c.path === path);
const nav = () => within(screen.getByRole('navigation', { name: 'Main' }));
const banner = () => screen.queryByRole('complementary', { name: 'Email not verified' });
const status = (text: RegExp) =>
  waitFor(() => {
    const found = screen.getAllByRole('status').find((region) => text.test(region.textContent ?? ''));
    expect(found).toBeDefined();
    return found!;
  });
const tooMany = () => ({
  status: 429,
  body: { error: { code: 'TOO_MANY_REQUESTS', message: 'No', details: { retryAfterSeconds: 600 } } },
});

const noMail = (retryAfterSeconds?: number) => () => ({
  status: 503,
  body: { error: { code: 'MAIL_UNAVAILABLE', message: 'No', details: { retryAfterSeconds } } },
});

describe('the sign-in page', () => {
  it.each([true, false])('offers a forgotten password only when emails are on (%s)', async (emailEnabled) => {
    server(null, {}, { emailEnabled });
    renderApp('/login');
    await heading('Sign in');
    expect(link('Forgot your password?') !== null).toBe(emailEnabled);
  });

  it('explains a Google sign-in that lost its cookie', async () => {
    server(null);
    renderApp('/login?error=google_cookies');
    await heading('Sign in');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Google sign-in could not be completed. Your browser may be blocking cookies, or it took more than 10 minutes. Allow cookies for this site, then try again.',
    );
  });
});

describe('forgot password', () => {
  async function open(routes: Routes = {}) {
    const made = server(null, routes);
    const user = userEvent.setup();
    renderApp('/login');
    await heading('Sign in');
    await user.click(screen.getByRole('link', { name: 'Forgot your password?' }));
    await heading('Forgot your password?');
    return { ...made, user };
  }

  it('checks the address before sending it', async () => {
    const { calls, user } = await open();
    await user.click(button('Send the link'));
    expect(box('Email')).toHaveFocus();
    expect(box('Email')).toHaveAccessibleDescription('Enter your email address.');
    expect(posts(calls, '/auth/forgot')).toHaveLength(0);
  });

  it('says the same whatever the address, and moves focus to it', async () => {
    const { calls, user } = await open({ 'POST /auth/forgot': () => ({ status: 202, body: {} }) });
    await user.type(box('Email'), '  nobody@example.com ');
    await user.click(button('Send the link'));
    const said = await status(/If there is an account for that address/);
    expect(said).toHaveFocus();
    expect(said).not.toHaveTextContent('nobody@example.com');
    expect(posts(calls, '/auth/forgot')[0]?.body).toEqual({ email: 'nobody@example.com' });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it.each([
    ['too many', tooMany, 'Too many emails asked for. Try again in about 10 minutes.'],
    ['unreachable', offline, 'could not be reached'],
  ])('keeps the form when the server is %s', async (_name, reply, message) => {
    const { user } = await open({ 'POST /auth/forgot': reply });
    await user.type(box('Email'), ada.email);
    await user.click(button('Send the link'));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(button('Send the link')).toBeEnabled();
  });

  it('says so when the site sends no emails', async () => {
    server(null, {}, { emailEnabled: false });
    renderApp('/forgot-password');
    await heading('Forgot your password?');
    expect(screen.getByText(/does not send emails/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('reset password', () => {
  const address = `/reset-password#token=${TOKEN}`;

  async function send(password = 'a new passphrase') {
    const user = userEvent.setup();
    await heading('Set a new password');
    await user.type(box('New password'), password);
    await user.click(button('Set new password'));
    return user;
  }

  it('takes the token off the address bar at once and stores it nowhere', async () => {
    server(null);
    renderApp(address);
    await heading('Set a new password');
    await waitFor(() => expect(router.hash).toBe(''));
    expect(router.path).toBe('/reset-password');
    expect(JSON.stringify(router.state)).not.toContain(TOKEN);
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(TOKEN);
    expect(box('New password')).toHaveAttribute('autocomplete', 'new-password');
  });

  it('keeps the form when the page is moved within, as by Skip to content', async () => {
    server(null);
    renderApp(address);
    await heading('Set a new password');
    await waitFor(() => expect(router.hash).toBe(''));
    await act(async () => void router.navigate('/reset-password#main'));
    expect(box('New password')).toBeInTheDocument();
  });

  it('leaves no token in what analytics or error reports are given', () => {
    const full = `https://example.com${address}`;
    expect(scrubPath(address)).toBe('/reset-password');
    expect(scrubUrl(full)).toBe('https://example.com/reset-password');
    expect(JSON.stringify(scrubBreadcrumb({ category: 'navigation', data: { from: address, to: '/reset-password' } }))).not.toContain(TOKEN);
  });

  it('sets the password and goes to sign in, saying so', async () => {
    const { calls } = server(null, { 'POST /auth/reset': () => ({ status: 204 }) });
    renderApp(address);
    await send();
    await heading('Sign in');
    expect(router.path).toBe('/login');
    await status(/Your password was changed/);
    expect(posts(calls, '/auth/reset')[0]?.body).toEqual({ token: TOKEN, password: 'a new passphrase' });
  });

  it('also goes to sign in when the reset ended the session of this tab', async () => {
    const made = server(ada, {
      'POST /auth/reset': () => {
        made.state.user = null;
        return { status: 204 };
      },
    });
    localStorage.setItem(USER_KEY, ada.id);
    renderApp(address);
    await send();
    await heading('Sign in');
    await status(/Your password was changed/);
    expect(nav().getByRole('link', { name: 'Sign In' })).toBeInTheDocument();
  });

  it('stays, and says so, when another account is signed in here', async () => {
    server(ada, { 'POST /auth/reset': () => ({ status: 204 }) });
    renderApp(address);
    await send();
    expect(await status(/sign out before you use the new password/)).toHaveFocus();
    expect(router.path).toBe('/reset-password');
  });

  it('checks the password before sending it', async () => {
    const { calls } = server(null);
    renderApp(address);
    await send('short');
    expect(box('New password')).toHaveFocus();
    expect(box('New password')).toHaveAccessibleDescription('Use at least 10 characters.');
    expect(posts(calls, '/auth/reset')).toHaveLength(0);
  });

  it.each([
    [
      'refused by a field rule',
      () => ({
        status: 400,
        body: { error: { code: 'VALIDATION', message: 'Not valid', details: [{ path: 'password', message: 'Too common.' }] } },
      }),
      'Too common.',
    ],
    ['busy', fail(503, 'BUSY'), 'The server is busy just now.'],
  ])('keeps the form when %s', async (_name, reply, message) => {
    server(null, { 'POST /auth/reset': reply });
    renderApp(address);
    await send();
    expect(await screen.findByText(message, { exact: false })).toBeInTheDocument();
    expect(button('Set new password')).toBeEnabled();
  });

  it('says a used link does not work and offers a new one', async () => {
    server(null, { 'POST /auth/reset': fail(400, 'LINK_INVALID') });
    renderApp(address);
    const user = await send();
    expect(await heading('This link does not work')).toHaveFocus();
    await user.click(screen.getByRole('link', { name: 'Send a new link' }));
    await heading('Forgot your password?');
  });

  it.each(['/reset-password', '/reset-password#token=', '/reset-password#other=1'])('says so for %s', async (path) => {
    server(null);
    renderApp(path);
    await heading('This link does not work');
    expect(link('Send a new link')).toBeInTheDocument();
    expect(screen.queryByLabelText('New password')).not.toBeInTheDocument();
  });

  it('offers no new link when the site sends no emails', async () => {
    server(null, {}, { emailEnabled: false });
    renderApp(address);
    await heading('This link does not work');
    expect(link('Send a new link')).not.toBeInTheDocument();
    expect(link('Back to sign in')).toBeInTheDocument();
  });

  it('starts afresh when a new link is pasted into the tab after a refused one', async () => {
    let refused = true;
    const { calls } = server(null, {
      'POST /auth/reset': () => (refused ? fail(400, 'LINK_INVALID')() : { status: 204 }),
    });
    renderApp(address);
    await send();
    await heading('This link does not work');
    refused = false;
    await act(async () => void router.navigate('/reset-password#token=new'));
    await heading('Set a new password');
    expect(box('New password')).toHaveValue('');
    expect(button('Set new password')).toBeEnabled();
    await send();
    await heading('Sign in');
    expect(posts(calls, '/auth/reset')[1]?.body).toEqual({ token: 'new', password: 'a new passphrase' });
  });

  it('does not offer a refused link again on the way back', async () => {
    server(null, { 'POST /auth/reset': fail(400, 'LINK_INVALID') });
    renderApp(address);
    const user = await send();
    await user.click(await screen.findByRole('link', { name: 'Send a new link' }));
    await heading('Forgot your password?');
    await act(async () => void router.navigate(-1));
    await heading('This link does not work');
    expect(screen.queryByLabelText('New password')).not.toBeInTheDocument();
  });

  it('claims nothing about this browser when the session cannot be checked', async () => {
    let down = false;
    server(ada, {
      'GET /auth/session': () => (down ? offline() : { body: { user: ada, googleEnabled: false, emailEnabled: true, remindersEnabled: false } }),
      'POST /auth/reset': () => {
        down = true;
        return { status: 204 };
      },
    });
    renderApp(address);
    await send();
    expect(await status(/Your password was changed/)).toHaveFocus();
    expect(screen.queryByText(/signed in here/)).not.toBeInTheDocument();
    expect(screen.getByRole('main')).toContainElement(link('Sign in'));
    expect(link('Sign in')).toHaveAttribute('href', '/login');
  });

  it('has the address cleaned before the session is known, and still uses the token', async () => {
    const reply = deferred();
    const { calls } = server(null, {
      'GET /auth/session': () => reply.promise,
      'POST /auth/reset': () => ({ status: 204 }),
    });
    window.history.replaceState(null, '', address);
    captureLinkToken();
    expect(window.location.pathname).toBe('/reset-password');
    expect(window.location.hash).toBe('');
    window.history.replaceState(null, '', '/');
    renderApp('/reset-password');
    await act(async () => reply.resolve({ body: { user: null, googleEnabled: false, emailEnabled: true, remindersEnabled: false } }));
    await send();
    await waitFor(() => expect(posts(calls, '/auth/reset')[0]?.body).toMatchObject({ token: TOKEN }));
  });

  it('keeps the link while the page is drawn again for another account', async () => {
    const made = server(null);
    renderApp(address);
    await heading('Set a new password');
    made.state.user = ada;
    localStorage.setItem(USER_KEY, ada.id);
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key: AUTH_KEY, newValue: 'in:1' })));
    await waitFor(() => expect(nav().getByText(ada.name)).toBeInTheDocument());
    expect(box('New password')).toBeInTheDocument();
  });
});

describe('verify email', () => {
  const address = `/verify-email#token=${TOKEN}`;

  it('verifies only when the button is pressed', async () => {
    const made = server(unverified, {
      'POST /auth/verify': () => {
        made.state.user = ada;
        return { status: 204 };
      },
    });
    const user = userEvent.setup();
    renderApp(address);
    await heading('Verify your email');
    await waitFor(() => expect(router.hash).toBe(''));
    expect(posts(made.calls, '/auth/verify')).toHaveLength(0);
    await user.click(button('Verify email'));
    expect(await status(/Your email is verified/)).toHaveFocus();
    expect(posts(made.calls, '/auth/verify')[0]?.body).toEqual({ token: TOKEN });
    // The session is asked for again, so that no banner is left on the next page.
    await user.click(screen.getByRole('link', { name: 'Go to the dashboard' }));
    await heading('Dashboard');
    expect(banner()).not.toBeInTheDocument();
  });

  it('offers a signed-in person another email when the link is used', async () => {
    const { calls } = server(unverified, {
      'POST /auth/verify': fail(400, 'LINK_INVALID'),
      'POST /auth/verify/resend': () => ({ status: 202, body: {} }),
    });
    const user = userEvent.setup();
    renderApp(address);
    await heading('Verify your email');
    await user.click(button('Verify email'));
    expect(await heading('This link does not work')).toHaveFocus();
    await user.click(button('Send the email again'));
    await status(/Email sent/);
    expect(posts(calls, '/auth/verify/resend')).toHaveLength(1);
  });

  it('starts afresh when a new link is pasted into the tab after a refused one', async () => {
    let refused = true;
    const { calls } = server(null, {
      'POST /auth/verify': () => (refused ? fail(400, 'LINK_INVALID')() : { status: 204 }),
    });
    const user = userEvent.setup();
    renderApp(address);
    await heading('Verify your email');
    await user.click(button('Verify email'));
    await heading('This link does not work');
    refused = false;
    await act(async () => void router.navigate('/verify-email#token=new'));
    await heading('Verify your email');
    expect(button('Verify email')).toBeEnabled();
    await user.click(button('Verify email'));
    await status(/Your email is verified/);
    expect(posts(calls, '/auth/verify')[1]?.body).toEqual({ token: 'new' });
  });

  it('shows the verified state, not the used link, on the way back', async () => {
    const made = server(unverified, {
      'POST /auth/verify': () => {
        made.state.user = ada;
        return { status: 204 };
      },
    });
    const user = userEvent.setup();
    renderApp(address);
    await heading('Verify your email');
    await user.click(button('Verify email'));
    await user.click(await screen.findByRole('link', { name: 'Go to the dashboard' }));
    await heading('Dashboard');
    await act(async () => void router.navigate(-1));
    await heading('Verify your email');
    expect(screen.getByRole('main')).toHaveTextContent(`Your email ${ada.email} is already verified.`);
    expect(screen.queryByRole('button', { name: 'Verify email' })).not.toBeInTheDocument();
  });

  it('says the address is verified when a signed-in person opens a used link', async () => {
    server(ada, { 'POST /auth/verify': fail(400, 'LINK_INVALID') });
    const user = userEvent.setup();
    renderApp(address);
    await heading('Verify your email');
    await user.click(button('Verify email'));
    await waitFor(() => expect(screen.getByRole('main')).toHaveTextContent('is already verified.'));
    expect(screen.getByRole('heading', { level: 1, name: 'Verify your email' })).toHaveFocus();
  });

  it('asks a signed-out visitor to sign in for a new link', async () => {
    server(null);
    renderApp('/verify-email');
    await heading('This link does not work');
    expect(link('Sign in to get a new link')).toHaveAttribute('href', '/login?next=%2Faccount');
  });

  it('says when there is nothing left to verify', async () => {
    server(ada);
    renderApp('/verify-email');
    await heading('Verify your email');
    expect(screen.getByRole('main')).toHaveTextContent(`Your email ${ada.email} is already verified.`);
    expect(screen.queryByRole('button', { name: 'Verify email' })).not.toBeInTheDocument();
  });

  it('can try again after a failure', async () => {
    let up = false;
    server(null, { 'POST /auth/verify': () => (up ? { status: 204 } : offline()) });
    const user = userEvent.setup();
    renderApp(address);
    await heading('Verify your email');
    await user.click(button('Verify email'));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be reached');
    up = true;
    await user.click(button('Verify email'));
    await status(/Your email is verified/);
  });
});

describe('account page', () => {
  async function open(as: AuthUser = ada, routes: Routes = {}, options = {}) {
    const made = server(as, routes, options);
    const user = userEvent.setup();
    renderApp('/account');
    await heading('Account');
    return { ...made, user };
  }

  async function change(user: ReturnType<typeof userEvent.setup>, current = 'the old passphrase', next = 'a new passphrase') {
    await user.type(box('Current password'), current);
    await user.type(box('New password'), next);
    await user.click(button('Change password'));
  }

  it('is for someone signed in', async () => {
    server(null);
    renderApp('/account');
    await heading('Sign in');
    expect(router.path).toBe('/login?next=%2Faccount');
  });

  it('is reached from the header and shows who is signed in', async () => {
    server(ada);
    const user = userEvent.setup();
    renderApp('/dashboard');
    await heading('Dashboard');
    await user.click(nav().getByRole('link', { name: 'Account' }));
    await heading('Account');
    const details = within(screen.getByRole('region', { name: 'Your details' }));
    expect(details.getByRole('textbox', { name: 'Name' })).toHaveValue(ada.name);
    expect(details.getByText(ada.email)).toBeInTheDocument();
    expect(details.getByText('Verified')).toBeInTheDocument();
    expect(document.title).toBe('Account | ChampionCert');
  });

  it('says nothing about verifying when the site sends no emails', async () => {
    await open(unverified, {}, { emailEnabled: false });
    expect(screen.queryByText('Not verified')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send the email again' })).not.toBeInTheDocument();
    expect(link('Forgot your current password?')).not.toBeInTheDocument();
    expect(box('Current password')).toBeInTheDocument();
  });

  it.each([
    ['sent', () => ({ status: 202, body: {} }), /Email sent/],
    ['too many', tooMany, /Too many emails asked for\. Try again in about 10 minutes\./],
    ['no mail, short wait', noMail(600), /^We can't send email right now\. Try again in about 10 minutes\.$/],
    ['no mail, long wait', noMail(72_000), /^We can't send email right now\. Try again in about 20 hours\.$/],
    ['no mail, no wait given', noMail(), /^We can't send email right now\. Please try again later\.$/],
  ])('sends the verification email again: %s', async (_name, reply, message) => {
    const { user } = await open(unverified, { 'POST /auth/verify/resend': reply });
    expect(screen.getByText('Not verified')).toBeInTheDocument();
    await user.click(button('Send the email again'));
    await status(message);
  });

  it('catches up when the address was verified elsewhere', async () => {
    const made = await open(unverified, {
      'POST /auth/verify/resend': () => {
        made.state.user = ada;
        return fail(409, 'ALREADY_VERIFIED')();
      },
    });
    await made.user.click(button('Send the email again'));
    expect(await screen.findByText('Verified')).toBeInTheDocument();
  });

  it('labels both passwords for password managers and shows each on its own', async () => {
    const { user } = await open();
    expect(box('Current password')).toHaveAttribute('autocomplete', 'current-password');
    expect(box('New password')).toHaveAttribute('autocomplete', 'new-password');
    await user.click(button('Show new password'));
    expect(box('New password')).toHaveAttribute('type', 'text');
    expect(box('Current password')).toHaveAttribute('type', 'password');
  });

  it('checks both fields and sends nothing', async () => {
    const { calls, user } = await open();
    await user.click(button('Change password'));
    expect(box('Current password')).toHaveFocus();
    expect(box('Current password')).toHaveAccessibleDescription('Enter your current password.');
    expect(box('New password')).toHaveAccessibleDescription('Use at least 10 characters.');
    expect(posts(calls, '/auth/password')).toHaveLength(0);
  });

  it('changes the password, empties the form and stays signed in', async () => {
    const reply = deferred();
    const { calls, user } = await open(ada, { 'POST /auth/password': () => reply.promise });
    await change(user);
    expect(button('Changing password')).toBeDisabled();
    await act(async () => reply.resolve({ body: { user: ada, googleEnabled: false, emailEnabled: true, remindersEnabled: false } }));
    expect(await status(/Your password was changed/)).toHaveFocus();
    expect(posts(calls, '/auth/password')[0]?.body).toEqual({
      currentPassword: 'the old passphrase',
      newPassword: 'a new passphrase',
    });
    expect(box('Current password')).toHaveValue('');
    expect(box('New password')).toHaveValue('');
    expect(button('Change password')).toBeEnabled();
    expect(nav().getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    // The message goes once the next change is being typed.
    await user.type(box('New password'), 'x');
    expect(screen.queryByText(/Your password was changed/)).not.toBeInTheDocument();
  });

  it('puts a wrong current password on its field without signing out', async () => {
    const { user } = await open(ada, { 'POST /auth/password': fail(401, 'INVALID_CREDENTIALS') });
    await change(user);
    await waitFor(() => expect(box('Current password')).toHaveFocus());
    expect(box('Current password')).toHaveAccessibleDescription('That is not your current password.');
    expect(router.path).toBe('/account');
    expect(button('Change password')).toBeEnabled();
  });

  it('words the limit on wrong passwords', async () => {
    const { user } = await open(ada, { 'POST /auth/password': fail(429, 'TOO_MANY_ATTEMPTS') });
    await change(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many wrong passwords. Try again in a few minutes.');
  });

  it('emails a Google-only account a link to set a password', async () => {
    const { calls, user } = await open(googleOnly, { 'POST /auth/forgot': () => ({ status: 202, body: {} }) });
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument();
    await user.click(button('Email me a link to set a password'));
    expect(await status(/A link is on its way to ada@example\.com\. If it does not arrive, try again later\./)).toHaveFocus();
    expect(posts(calls, '/auth/forgot')[0]?.body).toEqual({ email: ada.email });
  });

  it.each([
    ['ada@example.com', true],
    ['ada@gmail.com', false],
  ])('warns that setting a password disconnects Google, except for Gmail (%s)', async (email, warned) => {
    await open({ ...googleOnly, email });
    expect(screen.queryByText(/This disconnects Google sign-in/) !== null).toBe(warned);
  });

  it('offers no link to a Google-only account when the site sends no emails', async () => {
    await open(googleOnly, {}, { emailEnabled: false });
    expect(screen.queryByRole('button', { name: 'Email me a link to set a password' })).not.toBeInTheDocument();
    expect(screen.getByText(/password cannot be added/)).toBeInTheDocument();
  });
});

describe('the banner for an unverified email', () => {
  it('is on signed-in pages and sends the email again', async () => {
    const { calls } = server(unverified, { 'POST /auth/verify/resend': () => ({ status: 202, body: {} }) });
    const user = userEvent.setup();
    renderApp('/dashboard');
    await heading('Dashboard');
    expect(banner()).toHaveTextContent(ada.email);
    await user.click(within(banner()!).getByRole('button', { name: 'Send the email again' }));
    await status(/Email sent/);
    expect(posts(calls, '/auth/verify/resend')).toHaveLength(1);
  });

  it.each([
    ['verified', ada, true, '/dashboard', 'Dashboard'],
    ['emails are off', unverified, false, '/dashboard', 'Dashboard'],
    ['on the account page', unverified, true, '/account', 'Account'],
  ])('is absent when %s', async (_name, user, emailEnabled, path, title) => {
    server(user, {}, { emailEnabled });
    renderApp(path);
    await heading(title);
    expect(banner()).not.toBeInTheDocument();
  });

  it('is absent from an exam', async () => {
    server(unverified, { 'GET /attempts/attempt-1': () => ({ body: session() }) });
    renderApp();
    await examReady();
    expect(banner()).not.toBeInTheDocument();
  });
});
