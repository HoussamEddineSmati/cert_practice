/** The account page: name, sessions and the devices they are on. */
import { describe, expect, it, vi } from 'vitest';
import type { AuthState, SessionInfo } from '../../shared/contract.js';
import { deviceLabel } from '../src/domain/account.js';
import { AccountRepository } from '../src/repo/accounts.js';
import { cookieFrom, PASSWORD } from './helpers.js';
import { setup, useRound2, type Server } from './round2.js';

useRound2();

const ADA = 'ada@example.com';
const BOB = 'bob@example.com';
const WINDOWS_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1';

const list = async (s: Server, cookie: string) => (await s.request<SessionInfo[]>({ url: '/account/sessions', cookie })).body;
const who = async (s: Server, cookie: string) => (await s.request<AuthState>({ url: '/auth/session', cookie })).body.user;

describe('device labels', () => {
  it.each([
    [WINDOWS_CHROME, 'Chrome on Windows'],
    [IPHONE, 'Safari on iOS'],
    [`${WINDOWS_CHROME} Edg/140.0.0.0`, 'Edge on Windows'],
    [`${WINDOWS_CHROME} OPR/120.0`, 'Opera on Windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 15.1; rv:141.0) Gecko/20100101 Firefox/141.0', 'Firefox on macOS'],
    ['Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 SamsungBrowser/28.0 Chrome/140 Mobile Safari/537.36', 'Samsung Internet on Android'],
    ['Mozilla/5.0 (X11; CrOS x86_64) AppleWebKit/537.36 Chrome/140 Safari/537.36', 'Chrome on ChromeOS'],
    ['SomethingElse (Linux)', 'Unknown browser on Linux'],
    ['curl/8.0', 'Unknown device'],
    ['<script>alert(1)</script>', 'Unknown device'],
    [undefined, 'Unknown device'],
  ])('reads %s', (agent, label) => {
    expect(deviceLabel(agent)).toBe(label);
    expect(label.length).toBeLessThanOrEqual(60);
  });
});

describe('the name', () => {
  it('can be changed, and is checked like at sign-up', async () => {
    const s = await setup();
    const cookie = await s.join(ADA);
    const changed = await s.request<AuthState>({ method: 'PATCH', url: '/account', cookie, body: { name: '  Ada L  ' } });
    expect(changed.status).toBe(200);
    expect(changed.body.user).toMatchObject({ name: 'Ada L', email: ADA });
    expect((await who(s, cookie))!.name).toBe('Ada L');
    for (const name of ['', '   ', 'x'.repeat(81), 7]) {
      expect((await s.request({ method: 'PATCH', url: '/account', cookie, body: { name } })).status).toBe(400);
    }
    expect((await s.request({ method: 'PATCH', url: '/account', body: { name: 'N' } })).status).toBe(401);
    const elsewhere = { origin: 'https://evil.example' };
    expect((await s.request({ method: 'PATCH', url: '/account', cookie, body: { name: 'N' }, headers: elsewhere })).status).toBe(403);
    expect((await who(s, cookie))!.name).toBe('Ada L');
  });
});

describe('sessions', () => {
  it('are listed with the current one first, without anything that opens them', async () => {
    const s = await setup();
    const first = await s.join(ADA, WINDOWS_CHROME);
    s.clock.advance(60);
    const second = await s.login(ADA, IPHONE);
    s.clock.advance(60);
    await s.login(ADA);

    const sessions = await list(s, first);
    expect(sessions.map((x) => [x.device, x.current])).toEqual([
      ['Chrome on Windows', true],
      ['Unknown device', false],
      ['Safari on iOS', false],
    ]);
    expect(Object.keys(sessions[0]!).sort()).toEqual(['createdAt', 'current', 'device', 'id', 'lastSeenAt']);
    expect(new Set(sessions.map((x) => x.id)).size).toBe(3);

    const stored = await s.rows<Record<string, string>>('SELECT * FROM user_sessions');
    const text = JSON.stringify(stored);
    expect(text).not.toContain('Mozilla');
    expect(text).not.toContain(second.split('=')[1]);
    for (const session of sessions) expect(stored.map((r) => r.token_hash)).not.toContain(session.id);
  });

  it('end one at a time, but not the current one', async () => {
    const s = await setup();
    const ada = await s.join(ADA);
    const other = await s.login(ADA, IPHONE);
    const bob = await s.join(BOB);
    const [current, phone] = await list(s, ada);
    const end = (id: string, cookie = ada) => s.request<any>({ method: 'DELETE', url: `/account/sessions/${id}`, cookie });

    const own = await end(current!.id);
    expect([own.status, own.body.error.code]).toEqual([409, 'CURRENT_SESSION']);
    expect((await end('no-such-session')).status).toBe(404);
    const bobs = (await list(s, bob))[0]!.id;
    expect((await end(bobs)).status).toBe(404);
    expect(await who(s, bob)).not.toBeNull();

    expect((await end(phone!.id)).status).toBe(204);
    expect(await who(s, other)).toBeNull();
    expect(await who(s, ada)).not.toBeNull();
    expect((await end(phone!.id)).status).toBe(404);
  });

  it('end all together except the current one', async () => {
    const s = await setup();
    const ada = await s.join(ADA);
    const others = [await s.login(ADA), await s.login(ADA)];
    const bob = await s.join(BOB);
    const ended = await s.request({ method: 'POST', url: '/account/sessions/end-others', cookie: ada, body: {} });
    expect([ended.status, ended.body]).toEqual([200, { ended: 2 }]);
    for (const cookie of others) expect(await who(s, cookie)).toBeNull();
    expect(await who(s, ada)).not.toBeNull();
    expect(await who(s, bob)).not.toBeNull();
    expect((await s.request({ method: 'POST', url: '/account/sessions/end-others', body: {} })).status).toBe(401);
  });

  it('record a visit at most every ten minutes', async () => {
    const s = await setup();
    const cookie = await s.join(ADA);
    const seen = async () => (await list(s, cookie))[0]!.lastSeenAt;
    const signedUp = await seen();
    const touch = vi.spyOn(AccountRepository.prototype, 'touchSession');
    s.clock.advance(9 * 60);
    expect(await seen()).toBe(signedUp);
    expect(touch).not.toHaveBeenCalled();
    s.clock.advance(2 * 60);
    expect(await seen()).toBe(s.clock.now().toISOString());
    await seen();
    expect(touch).toHaveBeenCalledTimes(1);
  });

  it('that the version before this one made are listed and can be ended', async () => {
    const s = await setup();
    const cookie = await s.join(ADA);
    // The statement that version runs.
    await s.db().run(
      `INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at)
       SELECT 'old', id, '2026-12-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z' FROM users`,
    );
    const [, old] = await list(s, cookie);
    expect(old).toMatchObject({ device: 'Unknown device', createdAt: '2026-12-01T00:00:00.000Z', lastSeenAt: '2026-12-01T00:00:00.000Z' });
    expect(old!.id).toMatch(/^[0-9a-f]{32}$/);
    expect((await list(s, cookie))[1]!.id).toBe(old!.id);
    expect((await s.request({ method: 'DELETE', url: `/account/sessions/${old!.id}`, cookie })).status).toBe(204);
  });

  it('get their device at a password change too', async () => {
    const s = await setup();
    const cookie = await s.join(ADA, WINDOWS_CHROME);
    await s.login(ADA);
    const changed = await s.request({
      method: 'POST',
      url: '/auth/password',
      cookie,
      body: { currentPassword: PASSWORD, newPassword: 'another long password' },
      headers: { 'user-agent': IPHONE },
    });
    expect(changed.status).toBe(200);
    expect((await list(s, cookieFrom(changed.raw))).map((x) => x.device)).toEqual(['Safari on iOS']);
  });
});

describe('a password reset between the check and a Google link', () => {
  it('wins: nothing is linked and nobody is signed in', async () => {
    // Where no address is taken over, so that the password is asked for.
    const s = await setup();
    await s.join(ADA);
    const started = await s.request({ url: '/auth/google/start' });
    const state = new URL(started.headers.location as string);
    expect(state.host).toBe('accounts.google.com');

    await s.db().run(
      `INSERT INTO pending_links (token_hash, email, google_sub, expires_at)
       VALUES ('ce11d5f2b1f7a3a0c9e1b0a5b5a9a7c0f1c1f0e0d0c0b0a09080706050403020', ?, 'sub-1', '2099')`,
      ADA,
    );
    const take = AccountRepository.prototype.takePendingLink;
    vi.spyOn(AccountRepository.prototype, 'takePendingLink').mockImplementation(async function (this: AccountRepository) {
      // As a reset that lands here does.
      await s.db().run(`UPDATE users SET password_hash = 'another'`);
      return take.call(this, 'ce11d5f2b1f7a3a0c9e1b0a5b5a9a7c0f1c1f0e0d0c0b0a09080706050403020', ADA, '2026');
    });
    const response = await s.request({ method: 'POST', url: '/auth/login', cookie: 'azp_link=x', body: { email: ADA, password: PASSWORD } });
    expect(response.status).toBe(401);
    expect(await s.rows('SELECT google_sub FROM users')).toEqual([{ google_sub: null }]);
  });
});
