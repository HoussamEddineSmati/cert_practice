/** The account page's name, sessions and two-step sign-in; the confirm screen and the admin log. */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AdminLogEntry, AuthUser, SessionInfo } from '../../../shared/contract.ts';
import { deferred, fail, offline, renderApp, router } from './helpers.tsx';
import { mockApi, signedInUser, type Call } from './mockApi.ts';

type Routes = Parameters<typeof mockApi>[0];

const admin = (twoFactor: Partial<AuthUser['twoFactor']> = {}, over: Partial<AuthUser> = {}): AuthUser => ({
  ...signedInUser,
  isAdmin: true,
  twoFactor: { available: true, enabled: false, confirmed: false, ...twoFactor },
  ...over,
});

function server(user: AuthUser, routes: Routes = {}) {
  const state = { user: user as AuthUser | null, googleEnabled: false, emailEnabled: true, remindersEnabled: false };
  const calls = mockApi({ 'GET /auth/session': () => ({ body: structuredClone(state) }), ...routes });
  return { calls, state, answer: () => ({ body: structuredClone(state) }) };
}

const box = (name: string) => screen.getByLabelText(name, { selector: 'input' });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const sent = (calls: Call[], method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);
const statusText = (text: string) =>
  waitFor(() => {
    const found = screen.getAllByRole('status').find((region) => region.textContent?.includes(text));
    expect(found).toBeDefined();
    return found!;
  });
const tooMany = () => ({
  status: 429,
  body: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'No', details: { retryAfterSeconds: 600 } } },
});

async function account(user: AuthUser = signedInUser, routes: Routes = {}) {
  const made = server(user, routes);
  const actor = userEvent.setup();
  renderApp('/account');
  await heading('Account');
  return { ...made, user: actor };
}

describe('the name on the account page', () => {
  it('saves a new name, says so and shows it in the header', async () => {
    const renamed = { ...signedInUser, name: 'Grace Hopper' };
    const { calls, user } = await account(signedInUser, {
      'PATCH /account': () => ({ body: { user: renamed, googleEnabled: false, emailEnabled: true, remindersEnabled: false } }),
    });
    await user.clear(box('Name'));
    await user.type(box('Name'), '  Grace Hopper  ');
    await user.click(button('Save name'));
    expect(await statusText('Your name was saved.')).toHaveFocus();
    expect(sent(calls, 'PATCH', '/account')[0]?.body).toEqual({ name: 'Grace Hopper' });
    expect(box('Name')).toHaveValue('Grace Hopper');
    await user.type(box('Name'), '!');
    expect(screen.queryByText('Your name was saved.')).not.toBeInTheDocument();
  });

  it('wants a name of a sensible length before asking the server', async () => {
    const { calls, user } = await account();
    await user.clear(box('Name'));
    await user.click(button('Save name'));
    expect(box('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(box('Name')).toHaveFocus();
    await user.type(box('Name'), 'x'.repeat(81));
    await user.click(button('Save name'));
    expect(box('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(sent(calls, 'PATCH', '/account')).toHaveLength(0);
  });

  it('says when it could not be saved and keeps what was typed', async () => {
    const { user } = await account(signedInUser, { 'PATCH /account': offline });
    await user.clear(box('Name'));
    await user.type(box('Name'), 'Grace');
    await user.click(button('Save name'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/connection|reach/i));
    expect(box('Name')).toHaveValue('Grace');
  });
});

describe('signed-in devices', () => {
  const at = '2026-03-01T10:00:00.000Z';
  const here: SessionInfo = { id: 's1', device: 'Firefox on Linux', createdAt: at, lastSeenAt: at, current: true };
  const phone: SessionInfo = { id: 's2', device: 'Safari on iOS', createdAt: at, lastSeenAt: at, current: false };
  const laptop: SessionInfo = { id: 's3', device: 'Chrome on Windows', createdAt: at, lastSeenAt: at, current: false };
  const list = () => within(screen.getByRole('region', { name: 'Signed-in devices' }));

  it('says it is loading, then marks this device', async () => {
    const held = deferred();
    await account(signedInUser, { 'GET /account/sessions': () => held.promise });
    expect(list().getByText('Loading your devices')).toBeInTheDocument();
    held.resolve({ body: [here, phone] });
    const rows = await list().findAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Firefox on Linux');
    expect(rows[0]).toHaveTextContent('This device');
    expect(within(rows[0]!).queryByRole('button')).not.toBeInTheDocument();
    expect(within(rows[1]!).getByRole('button', { name: /Safari on iOS, signed in/ })).toBeInTheDocument();
  });

  it('says when there is nothing else to end', async () => {
    await account(signedInUser, { 'GET /account/sessions': () => ({ body: [here] }) });
    expect(await screen.findByText('You are not signed in anywhere else.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out all other devices' })).not.toBeInTheDocument();
  });

  it('offers to try again when the list cannot be loaded', async () => {
    let up = false;
    const { user } = await account(signedInUser, {
      'GET /account/sessions': () => (up ? { body: [here] } : { status: 500, body: {} }),
    });
    await screen.findByRole('heading', { name: 'Your devices could not be loaded' });
    up = true;
    await user.click(list().getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Firefox on Linux')).toBeInTheDocument();
  });

  it('ends one after asking, and says so', async () => {
    let gone = false;
    const { calls, user } = await account(signedInUser, {
      'GET /account/sessions': () => ({ body: gone ? [here] : [here, phone] }),
      'DELETE /account/sessions/s2': () => {
        gone = true;
        return { status: 204 };
      },
    });
    await user.click(await screen.findByRole('button', { name: /Safari on iOS/ }));
    const dialog = screen.getByRole('dialog', { name: 'Sign out Safari on iOS?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(sent(calls, 'DELETE', '/account/sessions/s2')).toHaveLength(0);

    await user.click(button(/Safari on iOS/));
    await user.click(button('Sign it out'));
    expect(await statusText('Signed out Safari on iOS.')).toHaveFocus();
    expect(screen.getByText('You are not signed in anywhere else.')).toBeInTheDocument();
  });

  it('counts a session that is already over as ended', async () => {
    const { user } = await account(signedInUser, {
      'GET /account/sessions': () => ({ body: [here, phone] }),
      'DELETE /account/sessions/s2': fail(404, 'NOT_FOUND'),
    });
    await user.click(await screen.findByRole('button', { name: /Safari on iOS/ }));
    await user.click(button('Sign it out'));
    expect(await statusText('Signed out Safari on iOS.')).toBeInTheDocument();
  });

  it('keeps the dialog open when ending fails', async () => {
    const { user } = await account(signedInUser, {
      'GET /account/sessions': () => ({ body: [here, phone] }),
      'DELETE /account/sessions/s2': offline,
    });
    await user.click(await screen.findByRole('button', { name: /Safari on iOS/ }));
    await user.click(button('Sign it out'));
    const dialog = screen.getByRole('dialog', { name: 'Sign out Safari on iOS?' });
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(/connection|reach/i));
  });

  it('ends all the others at once', async () => {
    let gone = false;
    const { calls, user } = await account(signedInUser, {
      'GET /account/sessions': () => ({ body: gone ? [here] : [here, phone, laptop] }),
      'POST /account/sessions/end-others': () => {
        gone = true;
        return { body: { ended: 2 } };
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Sign out all other devices' }));
    expect(screen.getByRole('dialog', { name: 'Sign out all other devices?' })).toBeInTheDocument();
    await user.click(button('Sign them out'));
    expect(await statusText('Signed out 2 other devices.')).toBeInTheDocument();
    expect(sent(calls, 'POST', '/account/sessions/end-others')).toHaveLength(1);
  });
});

describe('two-step sign-in', () => {
  const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  const setup = { secret, otpauthUrl: `otpauth://totp/ChampionCert:ada%40example.com?secret=${secret}` };
  const codes = ['ABCD-EFGH-IJKL-MNOP', 'QRST-UVWX-YZ23-4567'];

  it('is not on the page of someone who cannot have it', async () => {
    await account();
    expect(screen.queryByRole('heading', { name: 'Two-step sign-in' })).not.toBeInTheDocument();
  });

  it('wants the password, and says when it is wrong', async () => {
    const { calls, user } = await account(admin(), {
      'POST /account/two-factor/setup': fail(401, 'INVALID_CREDENTIALS'),
    });
    await user.click(button('Set up two-step sign-in'));
    expect(screen.getByText('Enter your password.')).toBeInTheDocument();
    expect(sent(calls, 'POST', '/account/two-factor/setup')).toHaveLength(0);
    await user.type(box('Your password'), 'wrong password');
    await user.click(button('Set up two-step sign-in'));
    expect(await screen.findByText('That is not your password.')).toBeInTheDocument();
  });

  it('asks an account without a password that signed in long ago to sign in again', async () => {
    const { calls, user } = await account(admin({}, { hasPassword: false, hasGoogle: true }), {
      'POST /account/two-factor/setup': fail(403, 'REAUTH_REQUIRED', 'Sign in again, then set up two-step sign-in'),
    });
    expect(screen.queryByLabelText('Your password')).not.toBeInTheDocument();
    await user.click(button('Set up two-step sign-in'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/sign in again/i);
    expect(sent(calls, 'POST', '/account/two-factor/setup')[0]?.body).toEqual({});
  });

  it('shows the code and key, takes a code and shows the recovery codes once', async () => {
    const made = server(admin(), {
      'POST /account/two-factor/setup': () => ({ body: setup }),
      'POST /account/two-factor/enable': (call) => {
        if ((call.body as { code: string }).code !== '123456') {
          return { status: 401, body: { error: { code: 'INVALID_CODE', message: 'No' } } };
        }
        made.state.user = admin({ enabled: true, confirmed: true });
        return { body: { recoveryCodes: codes } };
      },
    });
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    const made_url = vi.fn(() => 'blob:codes');
    Object.assign(URL, { createObjectURL: made_url, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderApp('/account');
    await heading('Account');
    await user.type(box('Your password'), 'correct horse');
    await user.click(button('Set up two-step sign-in'));

    expect(await screen.findByRole('img', { name: /^QR code/ })).toBeInTheDocument();
    expect(screen.getByText(/^Scan this code/).closest('ol')).toHaveFocus();
    expect(screen.getByTestId('two-step-key')).toHaveTextContent(secret.replace(/(.{4})(?=.)/g, '$1 '));
    await user.click(button('Copy key'));
    expect(copy).toHaveBeenLastCalledWith(secret);
    expect(await statusText('Key copied.')).toBeInTheDocument();

    await user.click(button('Turn on'));
    expect(screen.getByText('Enter the code.')).toBeInTheDocument();
    await user.type(box('Code'), '000 000');
    await user.click(button('Turn on'));
    expect(await screen.findByText('That code is not right. Each code works only once.')).toBeInTheDocument();
    await user.clear(box('Code'));
    await user.type(box('Code'), '123 456');
    await user.click(button('Turn on'));

    expect(await screen.findByRole('heading', { name: 'Your recovery codes' })).toHaveFocus();
    const shown = within(screen.getByRole('list', { name: 'Recovery codes' })).getAllByRole('listitem');
    expect(shown.map((item) => item.textContent)).toEqual(codes);
    await user.click(button('Copy'));
    expect(copy).toHaveBeenLastCalledWith('ABCD-EFGH-IJKL-MNOP\nQRST-UVWX-YZ23-4567\n');
    await user.click(button('Download'));
    expect(made_url).toHaveBeenCalledOnce();
    expect(click.mock.instances[0]).toHaveProperty('download', 'championcert-recovery-codes.txt');
    // Nothing of it is kept in the browser.
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    expect(stored).not.toContain('ABCD');
    expect(stored).not.toContain(secret);

    await user.click(button('I have saved them'));
    expect(await statusText('Two-step sign-in is on.')).toBeInTheDocument();
    expect(screen.queryByText('ABCD-EFGH-IJKL-MNOP')).not.toBeInTheDocument();
    expect(button('Turn off')).toBeInTheDocument();
    click.mockRestore();
  });

  const NOT_SHOWN = 'Two-step sign-in is on, but your recovery codes were not shown. Make new ones now.';
  const NOT_KNOWN = /could not be checked whether two-step sign-in was turned on/;

  /** "Turn on" gets through but its reply does not; while `down`, neither does anything asked after it. */
  async function lostReply(reply: () => { status?: number; body?: unknown } = offline) {
    const net = { down: false };
    let tries = 0;
    const made = server(admin(), {
      'GET /auth/session': () => (net.down ? offline() : made.answer()),
      'POST /account/two-factor/setup': () => {
        if (made.state.user?.twoFactor.enabled) return fail(409, 'TWO_FACTOR_ENABLED')();
        return { body: setup };
      },
      'POST /account/two-factor/enable': () => {
        if (++tries > 1) return fail(409, 'TWO_FACTOR_ENABLED', 'Two-step sign-in is already on')();
        made.state.user = admin({ enabled: true, confirmed: true });
        return reply();
      },
    });
    const user = userEvent.setup();
    renderApp('/account');
    await user.type(await screen.findByLabelText('Your password'), 'correct horse');
    await user.click(button('Set up two-step sign-in'));
    await user.type(await screen.findByLabelText('Code'), '123456');
    return { user, net };
  }

  it.each([
    ['is lost', offline],
    ['is a server error', fail(502, 'HTTP_ERROR')],
  ])('asks what came of "Turn on" when the reply %s', async (_, reply) => {
    const { user } = await lostReply(reply);
    await user.click(button('Turn on'));
    const warning = await screen.findByText(NOT_SHOWN);
    expect(warning.closest('[role="alert"]')).toHaveFocus();
    expect(screen.queryByRole('img', { name: /^QR code/ })).not.toBeInTheDocument();
    expect(button('New recovery codes')).toBeInTheDocument();
  });

  it('asks again on Cancel when it could not ask at once', async () => {
    const { user, net } = await lostReply();
    net.down = true;
    await user.click(button('Turn on'));
    await screen.findByRole('alert');
    net.down = false;
    await user.click(button('Cancel'));
    expect(await screen.findByText(NOT_SHOWN)).toBeInTheDocument();
    expect(button('New recovery codes')).toBeInTheDocument();
  });

  it('says that it does not know after Cancel without a connection, and finds out on the next setup', async () => {
    const { user, net } = await lostReply();
    net.down = true;
    await user.click(button('Turn on'));
    await screen.findByRole('alert');
    await user.click(button('Cancel'));
    const warning = await screen.findByText(NOT_KNOWN);
    expect(warning.closest('[role="alert"]')).toHaveFocus();

    net.down = false;
    await user.type(box('Your password'), 'correct horse');
    await user.click(button('Set up two-step sign-in'));
    expect(await screen.findByText(NOT_SHOWN)).toBeInTheDocument();
    expect(screen.queryByText(NOT_KNOWN)).not.toBeInTheDocument();
  });

  it('says when it was turned on but the reply with the codes was lost', async () => {
    const { user, net } = await lostReply();
    net.down = true;
    await user.click(button('Turn on'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/connection|reach/i);
    net.down = false;
    await user.click(button('Turn on'));

    const warning = await screen.findByText(NOT_SHOWN);
    expect(warning.closest('[role="alert"]')).toHaveFocus();
    expect(screen.queryByRole('img', { name: /^QR code/ })).not.toBeInTheDocument();
    expect(button('New recovery codes')).toBeInTheDocument();
  });

  it('warns that the old recovery codes may be gone when the reply with new ones is lost', async () => {
    const { user } = await account(admin({ enabled: true, confirmed: true }), {
      'POST /account/two-factor/recovery-codes': offline,
    });
    await user.click(button('New recovery codes'));
    await user.type(box('Code'), '123456');
    await user.click(button('Make new codes'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/your old ones may no longer work/);
  });

  it('leaves the setup on Cancel', async () => {
    const { user } = await account(admin(), { 'POST /account/two-factor/setup': () => ({ body: setup }) });
    await user.type(box('Your password'), 'correct horse');
    await user.click(button('Set up two-step sign-in'));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('img', { name: /^QR code/ })).not.toBeInTheDocument();
    expect(button('Set up two-step sign-in')).toHaveFocus();
  });

  it('turns off with a recovery code typed with spaces', async () => {
    const made = server(admin({ enabled: true, confirmed: true }), {
      'POST /account/two-factor/disable': () => {
        made.state.user = admin();
        return made.answer();
      },
    });
    const user = userEvent.setup();
    renderApp('/account');
    await user.click(await screen.findByRole('button', { name: 'Turn off' }));
    const form = screen.getByRole('form', { name: 'Turn off two-step sign-in' });
    await user.type(within(form).getByLabelText('Code'), ' abcd efgh ijkl mnop ');
    await user.click(button('Turn off two-step sign-in'));
    expect(await statusText('Two-step sign-in is off.')).toBeInTheDocument();
    expect(sent(made.calls, 'POST', '/account/two-factor/disable')[0]?.body).toEqual({ code: 'abcdefghijklmnop' });
    expect(button('Set up two-step sign-in')).toBeInTheDocument();
  });

  it('takes "not on" for done when turning off', async () => {
    const made = server(admin({ enabled: true, confirmed: true }), {
      'POST /account/two-factor/disable': () => {
        made.state.user = admin();
        return fail(409, 'TWO_FACTOR_NOT_ENABLED', 'Two-step sign-in is not on')();
      },
    });
    const user = userEvent.setup();
    renderApp('/account');
    await user.click(await screen.findByRole('button', { name: 'Turn off' }));
    await user.type(box('Code'), '123456');
    await user.click(button('Turn off two-step sign-in'));
    expect(await statusText('Two-step sign-in is off.')).toBeInTheDocument();
    expect(button('Set up two-step sign-in')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('moves the focus into a code form and back to its button', async () => {
    const { user } = await account(admin({ enabled: true, confirmed: true }));
    for (const name of ['Turn off', 'New recovery codes']) {
      await user.click(button(name));
      expect(box('Code')).toHaveFocus();
      await user.click(button('Cancel'));
      expect(button(name)).toHaveFocus();
    }
  });

  it('makes new recovery codes, and says when there were too many wrong ones', async () => {
    let limited = true;
    const { user } = await account(admin({ enabled: true, confirmed: true }), {
      'POST /account/two-factor/recovery-codes': () => (limited ? tooMany() : { body: { recoveryCodes: codes } }),
    });
    await user.click(button('New recovery codes'));
    await user.type(box('Code'), '123456');
    await user.click(button('Make new codes'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Too many wrong codes\..*10 minutes/);
    limited = false;
    await user.click(button('Make new codes'));
    expect(await screen.findByRole('heading', { name: 'Your recovery codes' })).toBeInTheDocument();
    await user.click(button('I have saved them'));
    expect(await statusText('Your new recovery codes are in use.')).toHaveFocus();
  });

  it('words a lockout of a whole day', async () => {
    const { user } = await account(admin({ enabled: true, confirmed: true }), {
      'POST /account/two-factor/disable': () => ({
        status: 429,
        body: { error: { code: 'TOO_MANY_ATTEMPTS', message: 'No', details: { retryAfterSeconds: 86_400 } } },
      }),
    });
    await user.click(button('Turn off'));
    await user.type(box('Code'), '123456');
    await user.click(button('Turn off two-step sign-in'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many wrong codes. Try again in about 24 hours.');
  });

  it('says when the server cannot check codes', async () => {
    await account(admin({ available: false, enabled: true }));
    expect(screen.getByText(/this server cannot check codes/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn off' })).not.toBeInTheDocument();
  });
});

describe('the admin area', () => {
  const entry = (over: Partial<AdminLogEntry> = {}): AdminLogEntry => ({
    id: 1,
    at: '2026-03-01T10:00:00.000Z',
    actor: 'ada@example.com',
    action: 'import',
    target: null,
    summary: '3 added',
    ...over,
  });
  const bank = {
    'GET /admin/summary': () => ({ body: [] }),
    'GET /admin/questions': () => ({ body: { items: [], page: 1, pageSize: 25, total: 0 } }),
  };
  const log = (items: AdminLogEntry[], total = items.length) => () => ({
    body: { items, page: 1, pageSize: 25, total },
  });

  it('asks an enrolled admin for a code first, then shows what was asked for', async () => {
    const made = server(admin({ enabled: true }), {
      'GET /admin/log': log([entry()]),
      'POST /account/two-factor/confirm': (call) => {
        if ((call.body as { code: string }).code !== '123456') {
          return { status: 401, body: { error: { code: 'INVALID_CODE', message: 'No' } } };
        }
        made.state.user = admin({ enabled: true, confirmed: true });
        return made.answer();
      },
    });
    const user = userEvent.setup();
    renderApp('/admin?tab=log');
    await heading('Confirm it is you');
    expect(made.calls.filter((c) => c.path.startsWith('/admin/'))).toHaveLength(0);
    await user.type(box('Code'), '000000');
    await user.click(button('Confirm'));
    expect(await screen.findByText('That code is not right. Each code works only once.')).toBeInTheDocument();
    await user.clear(box('Code'));
    await user.type(box('Code'), '123456');
    await user.click(button('Confirm'));
    expect(await screen.findByRole('table', { name: 'Admin log' })).toBeInTheDocument();
    expect(router.path).toBe('/admin?tab=log');
    expect(document.getElementById('main')).toHaveFocus();
  });

  const confirmation = () => screen.findByRole('dialog', { name: 'Confirm it is you' });
  /** A server on which the code has run out whenever `expired` is set, until one is confirmed. */
  function lapsing(routes: Routes) {
    const session = { expired: false };
    const refused = () => ({ status: 403, body: { error: { code: 'TWO_FACTOR_REQUIRED', message: 'Enter a code first' } } });
    const made = server(admin({ enabled: true, confirmed: true }), {
      ...Object.fromEntries(
        Object.entries(routes).map(([key, handler]) => [key, (call: Call) => (session.expired ? refused() : handler(call))]),
      ),
      'POST /account/two-factor/confirm': () => {
        session.expired = false;
        return made.answer();
      },
    });
    return { ...made, session };
  }
  async function confirm(user: ReturnType<typeof userEvent.setup>) {
    const dialog = await confirmation();
    expect(within(dialog).getByLabelText('Code')).toHaveFocus();
    await user.type(within(dialog).getByLabelText('Code'), '123456');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Confirm it is you' })).not.toBeInTheDocument());
  }

  it('keeps the import text when the confirmation runs out, and the import can be repeated', async () => {
    const report = { ok: true, added: 1, updated: 0, unchanged: 0, errors: [] };
    const made = lapsing({ ...bank, 'POST /admin/import?dryRun=true': () => ({ body: report }), 'POST /admin/import': () => ({ body: report }) });
    const user = userEvent.setup();
    renderApp('/admin');
    await heading('Question bank');
    await user.type(screen.getByLabelText('Bundle'), '[[1]');
    await user.click(button('Check without saving'));
    await screen.findByText(/^Check passed/);

    made.session.expired = true;
    await user.click(button('Import'));
    await confirm(user);
    expect(screen.getByLabelText('Bundle')).toHaveValue('[1]');
    await user.click(button('Import'));
    expect(await screen.findByText(/^Imported\. Added 1/)).toBeInTheDocument();
  });

  it('loads what was refused once the code is in', async () => {
    const made = lapsing({ 'GET /admin/log': log([entry()]) });
    made.session.expired = true;
    const user = userEvent.setup();
    renderApp('/admin?tab=log');
    await confirm(user);
    expect(await screen.findByRole('table', { name: 'Admin log' })).toBeInTheDocument();
    expect(document.getElementById('main')).toHaveFocus();
  });

  it('can be closed without a code, and asks again at the next refusal', async () => {
    const made = lapsing({ 'GET /admin/log': log([entry()]) });
    made.session.expired = true;
    const user = userEvent.setup();
    renderApp('/admin?tab=log');
    await user.click(within(await confirmation()).getByRole('button', { name: 'Close dialog' }));
    expect(screen.queryByRole('dialog', { name: 'Confirm it is you' })).not.toBeInTheDocument();
    await user.click(button('Try again'));
    expect(await confirmation()).toBeInTheDocument();
  });

  it('keeps the bank closed when codes cannot be checked', async () => {
    server(admin({ available: false, enabled: true }));
    renderApp('/admin');
    await heading('Confirm it is you');
    expect(screen.getByText(/the question bank stays closed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument();
  });

  it.each([
    [{ available: true, enabled: false }, true],
    [{ available: false, enabled: false }, false],
    [{ available: true, enabled: true, confirmed: true }, false],
  ])('recommends two-step sign-in only when it can be turned on: %o', async (twoFactor, shown) => {
    server(admin(twoFactor), bank);
    renderApp('/admin');
    await heading('Question bank');
    expect(screen.queryByRole('link', { name: 'Set it up on your account page' }) !== null).toBe(shown);
  });

  it('lists what was done, in words, with pages', async () => {
    const made = server(admin(), {
      ...bank,
      'GET /admin/log': log([entry(), entry({ id: 2, action: 'question-review', target: 'q-1', summary: 'verified' })], 60),
    });
    const user = userEvent.setup();
    renderApp('/admin');
    await user.click(await screen.findByRole('link', { name: 'Admin log' }));
    const table = await screen.findByRole('table', { name: 'Admin log' });
    expect(table).toHaveTextContent('Import');
    expect(table).toHaveTextContent('Question reviewed');
    expect(table).toHaveTextContent('2026');
    expect(table).toHaveTextContent('q-1');
    expect(screen.getByRole('link', { name: 'Admin log' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('60 entries')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
    await user.click(button('Next page'));
    await waitFor(() => expect(router.path).toBe('/admin?tab=log&page=2'));
    expect(made.calls.map((c) => c.path)).toContainEqual(expect.stringMatching(/^\/admin\/log\?.*page=2/));
  });

  it('says when nothing has been logged', async () => {
    server(admin(), { 'GET /admin/log': log([]) });
    renderApp('/admin?tab=log');
    expect(await screen.findByRole('heading', { name: 'Nothing logged' })).toBeInTheDocument();
  });

  it('offers to try again when the log cannot be loaded', async () => {
    let up = false;
    server(admin(), { 'GET /admin/log': () => (up ? log([entry()])() : { status: 500, body: {} }) });
    const user = userEvent.setup();
    renderApp('/admin?tab=log');
    await screen.findByRole('heading', { name: 'The log could not be loaded' });
    up = true;
    await user.click(button('Try again'));
    expect(await screen.findByRole('table', { name: 'Admin log' })).toBeInTheDocument();
  });
});
