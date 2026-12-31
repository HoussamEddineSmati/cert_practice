/** Two-step sign-in for administrators, and the log of what they did. */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { AdminLogEntry, AuthState, Page, RecoveryCodes, TwoFactorSetup } from '../../shared/contract.js';
import { loadConfig } from '../src/config.js';
import { base32, codeAt, decryptSecret, encryptSecret, matchingStep, recoveryHash, stepAt } from '../src/domain/totp.js';
import { AdminLogRepository } from '../src/repo/admin-log.js';
import { cookieFrom, generated, many, PASSWORD } from './helpers.js';
import { KEY, setup, useRound2, type Server } from './round2.js';

useRound2();

const ADA = 'ada@example.com';
const HOUR = 60 * 60;

const ADMIN_ROUTES = [
  ['GET', '/admin/summary'],
  ['GET', '/admin/log'],
  ['GET', '/admin/questions'],
  ['GET', '/admin/questions/ai-200-g001'],
  ['POST', '/admin/questions/ai-200-g001/review'],
  ['POST', '/admin/import'],
] as const;

/** The secret behind a base32 text, as an authenticator app reads it. */
function decode(text: string): Buffer {
  const bits = [...text].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
}
/** What the app shows now. */
const codeNow = (s: Server, secret: string) => codeAt(decode(secret), stepAt(s.clock.now()));
/** A code the server has not seen: the next time step. */
const freshCode = (s: Server, secret: string) => {
  s.clock.advance(30);
  return codeNow(s, secret);
};
const wrongCode = (s: Server, secret: string) => {
  const near = [-1, 0, 1].map((d) => codeAt(decode(secret), stepAt(s.clock.now()) + d));
  return ['000000', '111111', '222222', '333333'].find((c) => !near.includes(c))!;
};

const post = <T = any>(s: Server, cookie: string, action: string, body: object = {}) =>
  s.request<T & { error: { code: string } }>({ method: 'POST', url: `/account/two-factor/${action}`, cookie, body });
const who = async (s: Server, cookie: string) => (await s.request<AuthState>({ url: '/auth/session', cookie })).body.user;
const admin = async (s: Server, cookie: string) => {
  const response = await s.request<any>({ url: '/admin/summary', cookie });
  return response.status === 200 ? 200 : response.body.error.code;
};
const code = (response: { status: number; body: any }) => [response.status, response.body?.error?.code];

/** An administrator with two-step sign-in on. */
async function enrolled(s: Server) {
  const cookie = await s.join(ADA);
  const started = await post<TwoFactorSetup>(s, cookie, 'setup', { password: PASSWORD });
  expect(started.status, started.text).toBe(200);
  const { secret } = started.body;
  const done = await post<RecoveryCodes>(s, cookie, 'enable', { code: codeNow(s, secret) });
  expect(done.status, done.text).toBe(200);
  return { cookie, secret, recovery: done.body.recoveryCodes };
}

const fixture = { questions: many(1, 2) };

describe('one-time codes', () => {
  const secret = Buffer.from('12345678901234567890');

  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('match the RFC 6238 test vector at %i', (time, expected) => {
    expect(codeAt(secret, Math.floor(time / 30), 8)).toBe(expected);
  });

  it('are written in base32 as RFC 4648 does', () => {
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32(Buffer.from('fooba'))).toBe('MZXW6YTB');
    expect(base32(secret)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  });

  it('are accepted one step either side, and only after the last one used', () => {
    const now = new Date(3_000_000_000);
    const step = stepAt(now);
    for (const d of [-1, 0, 1]) expect(matchingStep(secret, codeAt(secret, step + d), now, null)).toBe(step + d);
    for (const d of [-2, 2]) expect(matchingStep(secret, codeAt(secret, step + d), now, null)).toBeNull();
    expect(matchingStep(secret, codeAt(secret, step), now, step)).toBeNull();
    expect(matchingStep(secret, codeAt(secret, step - 1), now, step)).toBeNull();
    for (const text of ['12345', '1234567', 'abcdef', '']) expect(matchingStep(secret, text, now, null)).toBeNull();
  });

  it('keep their secret encrypted for one account', () => {
    const stored = encryptSecret(KEY, 'u1', secret);
    expect(stored).toMatch(/^v1\./);
    expect(stored).not.toContain(base32(secret));
    expect(decryptSecret(KEY, 'u1', stored)).toEqual(secret);
    expect(decryptSecret(KEY, 'u2', stored)).toBeNull();
    expect(decryptSecret(Buffer.alloc(32, 8), 'u1', stored)).toBeNull();
    const [v, iv, tag, data] = stored.split('.');
    expect(decryptSecret(KEY, 'u1', [v, iv, tag!.slice(0, 6), data].join('.'))).toBeNull();
    expect(decryptSecret(KEY, 'u1', 'nonsense')).toBeNull();
    expect(encryptSecret(KEY, 'u1', secret)).not.toBe(stored);
  });

  it('take a key of 32 bytes in base64 and nothing else', () => {
    const env = (value: string) => loadConfig({ TWO_FACTOR_KEY: value });
    expect(env(KEY.toString('base64')).twoFactorKey).toEqual(KEY);
    for (const bad of ['short', Buffer.alloc(16).toString('base64'), Buffer.alloc(33).toString('base64'), 'x y'.repeat(20)]) {
      const config = env(bad);
      expect(config.twoFactorKey).toBeNull();
      expect(config.secretProblems.join()).toContain('TWO_FACTOR_KEY');
      expect(config.secretProblems.join()).not.toContain(bad);
    }
    expect(env('').secretProblems).toEqual([]);
    expect(loadConfig({ CRON_SECRET: 'too-short' }).cronSecret).toBeNull();
    expect(loadConfig({ CRON_SECRET: 'long-enough-secret' }).cronSecret).toBe('long-enough-secret');
  });
});

describe('without TWO_FACTOR_KEY', () => {
  it('is off, and administrators work as before', async () => {
    const s = await setup({ fixture, config: { twoFactorKey: null } });
    const cookie = await s.join(ADA);
    for (const action of ['setup', 'enable', 'confirm', 'disable', 'recovery-codes']) {
      expect(code(await post(s, cookie, action, { code: '123456', password: PASSWORD })), action).toEqual([404, 'NOT_FOUND']);
    }
    expect((await who(s, cookie))!.twoFactor).toEqual({ available: false, enabled: false, confirmed: false });
    expect(await admin(s, cookie)).toBe(200);
  });
});

describe('enrolment', () => {
  it('is for administrators', async () => {
    const s = await setup({ fixture });
    await s.join(ADA);
    const bob = await s.join('bob@example.com');
    for (const action of ['setup', 'enable', 'confirm', 'disable', 'recovery-codes']) {
      expect(code(await post(s, bob, action, { code: '123456', password: PASSWORD })), action).toEqual([403, 'FORBIDDEN']);
    }
    expect((await who(s, bob))!.twoFactor).toEqual({ available: false, enabled: false, confirmed: false });
    expect(code(await post(s, '', 'setup'))).toEqual([401, 'UNAUTHENTICATED']);
  });

  it('asks for the password first, and changes nothing until a code is entered', async () => {
    const s = await setup({ fixture });
    const cookie = await s.join(ADA);
    expect((await who(s, cookie))!.twoFactor).toEqual({ available: true, enabled: false, confirmed: false });
    expect(code(await post(s, cookie, 'setup'))).toEqual([400, 'VALIDATION']);
    expect(code(await post(s, cookie, 'setup', { password: 'not the password' }))).toEqual([401, 'INVALID_CREDENTIALS']);
    expect(code(await post(s, cookie, 'enable', { code: '123456' }))).toEqual([409, 'TWO_FACTOR_NOT_SET_UP']);
    expect(code(await post(s, cookie, 'confirm', { code: '123456' }))).toEqual([409, 'TWO_FACTOR_NOT_ENABLED']);

    const started = await post<TwoFactorSetup>(s, cookie, 'setup', { password: PASSWORD });
    expect(started.status).toBe(200);
    expect(started.body.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(started.body.otpauthUrl).toBe(
      `otpauth://totp/ChampionCert:ada%40example.com?secret=${started.body.secret}&issuer=ChampionCert&algorithm=SHA1&digits=6&period=30`,
    );
    expect(await admin(s, cookie)).toBe(200);
    expect(code(await post(s, cookie, 'enable', { code: wrongCode(s, started.body.secret) }))).toEqual([401, 'INVALID_CODE']);
    expect((await who(s, cookie))!.twoFactor.enabled).toBe(false);
  });

  it('ends every other session and confirms this one', async () => {
    const s = await setup({ fixture });
    await s.join(ADA);
    const other = await s.login(ADA);
    const { cookie, secret, recovery } = await enrolled({ ...s, join: async () => s.login(ADA) });
    expect(await who(s, other)).toBeNull();
    expect((await who(s, cookie))!.twoFactor).toEqual({ available: true, enabled: true, confirmed: true });
    expect(await admin(s, cookie)).toBe(200);
    expect(recovery).toHaveLength(10);
    expect(new Set(recovery).size).toBe(10);
    expect(code(await post(s, cookie, 'setup', { password: PASSWORD }))).toEqual([409, 'TWO_FACTOR_ENABLED']);
    expect(code(await post(s, cookie, 'enable', { code: freshCode(s, secret) }))).toEqual([409, 'TWO_FACTOR_ENABLED']);
  });

  it('of an account without a password needs a sign-in of the last 15 minutes', async () => {
    const s = await setup({ fixture, config: { adminEmails: ['boss@gmail.com'] } });
    await s.join(ADA);
    let cookie = await s.google({ sub: 'b', email: 'boss@gmail.com' });
    expect((await who(s, cookie))!.isAdmin).toBe(true);
    s.clock.advance(16 * 60);
    expect(code(await post(s, cookie, 'setup'))).toEqual([403, 'REAUTH_REQUIRED']);
    cookie = await s.google({ sub: 'b', email: 'boss@gmail.com' });
    expect((await post(s, cookie, 'setup')).status).toBe(200);
  });
});

describe('the admin routes of an enrolled administrator', () => {
  it('want a code from every session, for 12 hours', async () => {
    const s = await setup({ fixture });
    const { cookie, secret } = await enrolled(s);
    const signIn = await s.request({ method: 'POST', url: '/auth/login', body: { email: ADA, password: PASSWORD } });
    // Sign-in itself is one step, and everything but /admin works.
    expect(signIn.body.user.twoFactor).toEqual({ available: true, enabled: true, confirmed: false });
    const second = cookieFrom(signIn.raw);
    expect((await s.request({ url: '/dashboard', cookie: second })).status).toBe(200);
    for (const [method, url] of ADMIN_ROUTES) {
      const response = await s.request<any>({ method, url, cookie: second, ...(method === 'POST' ? { body: {} } : {}) });
      expect(code(response), url).toEqual([403, 'TWO_FACTOR_REQUIRED']);
    }

    const confirmed = await post<AuthState>(s, second, 'confirm', { code: freshCode(s, secret) });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.user!.twoFactor.confirmed).toBe(true);
    expect(await admin(s, second)).toBe(200);

    s.clock.advance(12 * HOUR - 60);
    expect(await admin(s, second)).toBe(200);
    s.clock.advance(61);
    expect(await admin(s, second)).toBe('TWO_FACTOR_REQUIRED');
    expect((await who(s, second))!.twoFactor.confirmed).toBe(false);
    expect((await who(s, cookie))!.twoFactor.confirmed).toBe(false);
  });

  it('are closed also when a new route says it is public', async () => {
    const s = await setup({ fixture });
    s.app.get('/api/admin/anything', { config: { public: true } }, async () => ({ secret: true }));
    expect((await s.request({ url: '/admin/anything' })).status).toBe(401);
    const { cookie } = await enrolled(s);
    expect((await s.request({ url: '/admin/anything', cookie })).status).toBe(200);
    const second = await s.login(ADA);
    expect((await s.request({ url: '/admin/anything', cookie: second })).status).toBe(403);
    expect((await s.request({ url: '/admin/anything', cookie: await s.join('bob@example.com') })).status).toBe(403);
    // Escaped spellings reach the same route, and the same gate.
    expect((await s.app.inject({ url: '/api/%61dmin/summary', headers: { host: '127.0.0.1:4310', cookie: second } })).statusCode).toBe(403);
  });

  it('accept a code once', async () => {
    const s = await setup({ fixture });
    const { secret } = await enrolled(s);
    const second = await s.login(ADA);
    const third = await s.login(ADA);
    const used = freshCode(s, secret);
    const together = await Promise.all([post(s, second, 'confirm', { code: used }), post(s, third, 'confirm', { code: used })]);
    expect(together.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(code(await post(s, second, 'confirm', { code: used }))).toEqual([401, 'INVALID_CODE']);
    expect((await post(s, second, 'confirm', { code: freshCode(s, secret) })).status).toBe(200);
  });

  it('allow five wrong codes in 15 minutes', async () => {
    const s = await setup({ fixture });
    const { secret } = await enrolled(s);
    const second = await s.login(ADA);
    // Right codes use none of the five.
    for (let i = 0; i < 7; i++) expect((await post(s, second, 'confirm', { code: freshCode(s, secret) })).status).toBe(200);
    const actions = ['confirm', 'disable', 'recovery-codes', 'confirm', 'confirm'];
    for (const action of actions) expect(code(await post(s, second, action, { code: wrongCode(s, secret) }))).toEqual([401, 'INVALID_CODE']);
    const locked = await post(s, second, 'confirm', { code: freshCode(s, secret) });
    expect(code(locked)).toEqual([429, 'TOO_MANY_ATTEMPTS']);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    s.clock.advance(15 * 60);
    expect((await post(s, second, 'confirm', { code: freshCode(s, secret) })).status).toBe(200);
  });

  it('allow twenty wrong codes in 24 hours, and log reaching them without the address', async () => {
    const s = await setup({ fixture });
    const { secret } = await enrolled(s);
    const second = await s.login(ADA);
    const warned = () => s.log.filter((line) => line.includes('daily limit of wrong two-step codes'));
    const wrong = async () => code(await post(s, second, 'confirm', { code: wrongCode(s, secret) }));
    for (let quarter = 0; quarter < 4; quarter++) {
      for (let i = 0; i < 5; i++) {
        expect(warned()).toHaveLength(0);
        expect(await wrong()).toEqual([401, 'INVALID_CODE']);
      }
      s.clock.advance(15 * 60);
    }
    expect(warned()).toHaveLength(1);
    expect(warned()[0]).not.toContain('@');

    // A new quarter of an hour, and a right code: the day is used up all the same.
    const locked = await post(s, second, 'confirm', { code: freshCode(s, secret) });
    expect(code(locked)).toEqual([429, 'TOO_MANY_ATTEMPTS']);
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(22 * HOUR);
    expect(warned()).toHaveLength(1);
    s.clock.advance(23 * HOUR);
    expect((await post(s, second, 'confirm', { code: freshCode(s, secret) })).status).toBe(200);
  });

  it('count guesses that arrive together', async () => {
    const s = await setup({ fixture });
    const { secret } = await enrolled(s);
    const second = await s.login(ADA);
    const guess = wrongCode(s, secret);
    const responses = await Promise.all(Array.from({ length: 12 }, () => post(s, second, 'confirm', { code: guess })));
    expect(responses.filter((r) => r.status === 401)).toHaveLength(5);
    expect(responses.filter((r) => r.status === 429)).toHaveLength(7);
  });
});

describe('a typed code', () => {
  it('may have spaces in it, as apps show the digits', async () => {
    const s = await setup({ fixture });
    const cookie = await s.join(ADA);
    const { secret } = (await post<TwoFactorSetup>(s, cookie, 'setup', { password: PASSWORD })).body;
    const spaced = (digits: string) => ` ${digits.slice(0, 3)} ${digits.slice(3, 5)}\t${digits.slice(5)} `;
    expect((await post(s, cookie, 'enable', { code: spaced(codeNow(s, secret)) })).status).toBe(200);
    const second = await s.login(ADA);
    const used = freshCode(s, secret);
    expect((await post(s, second, 'confirm', { code: spaced(used) })).status).toBe(200);
    // Still the same code, however it is written.
    expect(code(await post(s, second, 'confirm', { code: used }))).toEqual([401, 'INVALID_CODE']);
  });
});

describe('recovery codes', () => {
  it('hold 80 bits each, written in groups of four', async () => {
    const s = await setup({ fixture });
    const { recovery } = await enrolled(s);
    for (const text of recovery) expect(text).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
    const plain = recovery[0]!.replaceAll('-', '');
    expect(recoveryHash(plain)).toBe(recoveryHash(recovery[0]!));
    expect(recoveryHash(plain.slice(0, 10))).toBeNull();
    expect(recoveryHash(`${plain}A`)).toBeNull();
  });

  it('work once each, however they are typed', async () => {
    const s = await setup({ fixture });
    const { recovery } = await enrolled(s);
    const second = await s.login(ADA);
    const typed = ` ${recovery[0]!.toLowerCase().replaceAll('-', ' ')} `;
    expect((await post(s, second, 'confirm', { code: typed })).status).toBe(200);
    expect(code(await post(s, second, 'confirm', { code: recovery[0]! }))).toEqual([401, 'INVALID_CODE']);
    expect((await post(s, second, 'confirm', { code: recovery[1]! })).status).toBe(200);
    expect(recoveryHash('123456')).toBeNull();
  });

  it('can be replaced, which ends the old ones', async () => {
    const s = await setup({ fixture });
    const { cookie, secret, recovery } = await enrolled(s);
    const replaced = await post<RecoveryCodes>(s, cookie, 'recovery-codes', { code: freshCode(s, secret) });
    expect(replaced.body.recoveryCodes).toHaveLength(10);
    expect(code(await post(s, cookie, 'confirm', { code: recovery[0]! }))).toEqual([401, 'INVALID_CODE']);
    expect((await post(s, cookie, 'confirm', { code: replaced.body.recoveryCodes[0]! })).status).toBe(200);
  });

  it('turn it off too, after which a code is asked for nowhere', async () => {
    const s = await setup({ fixture });
    const { recovery } = await enrolled(s);
    const second = await s.login(ADA);
    const off = await post<AuthState>(s, second, 'disable', { code: recovery[0]! });
    expect(off.status).toBe(200);
    expect(off.body.user!.twoFactor).toEqual({ available: true, enabled: false, confirmed: false });
    expect(await admin(s, second)).toBe(200);
    expect(await s.rows('SELECT * FROM recovery_codes')).toEqual([]);
    expect(await s.rows('SELECT two_factor_secret, two_factor_enabled_at FROM users')).toEqual([
      { two_factor_secret: null, two_factor_enabled_at: null },
    ]);
  });
});

describe('a key that is lost or changed', () => {
  it('leaves enrolled administrators shut out until the documented statements are run', async () => {
    const s = await setup({ fixture });
    const { cookie, recovery } = await enrolled(s);
    const lost = await s.restart({ config: { twoFactorKey: null } });
    expect(await admin(lost, cookie)).toBe('TWO_FACTOR_REQUIRED');
    expect((await who(lost, cookie))!.twoFactor).toEqual({ available: false, enabled: true, confirmed: false });
    for (const action of ['confirm', 'disable']) {
      expect((await post(lost, cookie, action, { code: recovery[0]! })).status).toBe(404);
    }

    const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
    const statements = [
      `DELETE FROM recovery_codes WHERE user_id = (SELECT id FROM users WHERE email = 'you@example.com');`,
      `UPDATE users SET two_factor_secret = NULL, two_factor_enabled_at = NULL, two_factor_step = NULL WHERE email = 'you@example.com';`,
    ];
    for (const statement of statements) {
      expect(readme).toContain(statement);
      await lost.db().run(statement.replace('you@example.com', ADA).replace(/;$/, ''));
    }
    expect(await admin(lost, cookie)).toBe(200);
  });

  it('still takes a recovery code under another key, and says why a code cannot be read', async () => {
    const s = await setup({ fixture });
    const { cookie, secret, recovery } = await enrolled(s);
    const changed = await s.restart({ config: { twoFactorKey: Buffer.alloc(32, 9) } });
    const second = await changed.login(ADA);
    expect(code(await post(changed, second, 'confirm', { code: freshCode(changed, secret) }))).toEqual([503, 'TWO_FACTOR_UNAVAILABLE']);
    expect(changed.log.join('')).toContain('TWO_FACTOR_KEY');
    expect(await admin(changed, second)).toBe('TWO_FACTOR_REQUIRED');
    expect((await post(changed, second, 'disable', { code: recovery[0]! })).status).toBe(200);
    expect(await admin(changed, cookie)).toBe(200);
  });
});

describe('secrets', () => {
  it('are stored unreadable and appear in no log, report or admin log', async () => {
    const s = await setup({ fixture });
    const { cookie, secret, recovery } = await enrolled(s);
    const used = freshCode(s, secret);
    await post(s, cookie, 'confirm', { code: used });
    await post(s, cookie, 'confirm', { code: recovery[0]! });
    const stored = JSON.stringify([await s.rows('SELECT * FROM users'), await s.rows('SELECT * FROM recovery_codes')]);
    const told = JSON.stringify([s.log, s.reports, await s.rows('SELECT * FROM admin_log')]);
    for (const text of [secret, ...recovery, recovery[0]!.replaceAll('-', '')]) {
      expect(stored).not.toContain(text);
      expect(told).not.toContain(text);
    }
    expect(told).not.toContain(KEY.toString('base64'));
    expect(told).not.toContain(PASSWORD);
    expect(JSON.stringify(await s.rows('SELECT * FROM admin_log'))).not.toContain(used);
  });
});

describe('the admin log', () => {
  const log = async (s: Server, cookie: string, query = '') =>
    (await s.request<Page<AdminLogEntry>>({ url: `/admin/log${query}`, cookie })).body;
  const bundle = (stem: string) => ({ examCode: 'AI-200', groups: [], questions: [generated(50, { stem })] });

  it('records reviews and imports, newest first, and nothing for a dry run or a refusal', async () => {
    const s = await setup({ fixture });
    const cookie = await s.join(ADA);
    const review = (status: string, note: string) =>
      s.request({ method: 'POST', url: '/admin/questions/ai-200-g001/review', cookie, body: { status, note } });
    const load = (body: object, query = '') => s.request({ method: 'POST', url: `/admin/import${query}`, cookie, body });

    expect((await review('outdated', 'The service was renamed')).status).toBe(200);
    expect((await load(bundle('A new question'), '?dryRun=true')).status).toBe(200);
    expect((await load({ examCode: 'AI-200', groups: [], questions: [{ id: 'x' }] })).status).toBe(422);
    s.clock.advance(1);
    expect((await load(bundle('A new question'))).status).toBe(200);
    expect((await s.request({ method: 'POST', url: '/admin/questions/none/review', cookie, body: { status: 'outdated', note: 'n' } })).status).toBe(404);

    const page = await log(s, cookie);
    expect(page).toMatchObject({ page: 1, pageSize: 25, total: 2 });
    expect(page.items).toEqual([
      {
        id: 2,
        at: s.clock.now().toISOString(),
        actor: ADA,
        action: 'import',
        target: 'AI-200',
        summary: 'Imported a bundle: 1 added, 0 updated, 0 unchanged',
      },
      expect.objectContaining({
        id: 1,
        actor: ADA,
        action: 'question-review',
        target: 'ai-200-g001',
        summary: 'Status from verified to outdated. Note: The service was renamed',
      }),
    ]);
    expect((await log(s, cookie, '?pageSize=1&page=2')).items.map((e) => e.id)).toEqual([1]);
    expect((await s.request({ url: '/admin/log?pageSize=500', cookie })).status).toBe(400);
    expect((await s.request({ url: '/admin/log', cookie: await s.join('bob@example.com') })).status).toBe(403);
  });

  it('is written with the action or not at all', async () => {
    const s = await setup({ fixture });
    const cookie = await s.join(ADA);
    vi.spyOn(AdminLogRepository.prototype, 'add').mockRejectedValue(new Error('no room'));
    const review = await s.request({
      method: 'POST',
      url: '/admin/questions/ai-200-g001/review',
      cookie,
      body: { status: 'outdated', note: 'n' },
    });
    expect(review.status).toBe(500);
    expect(await s.rows('SELECT * FROM reviews')).toEqual([]);
    const load = await s.request({ method: 'POST', url: '/admin/import', cookie, body: bundle('A new question') });
    expect(load.status).toBe(500);
    expect(await s.rows('SELECT * FROM admin_questions')).toEqual([]);
    const started = await post<TwoFactorSetup>(s, cookie, 'setup', { password: PASSWORD });
    const enable = await post(s, cookie, 'enable', { code: codeNow(s, started.body.secret) });
    expect(enable.status).toBe(500);
    expect((await who(s, cookie))!.twoFactor.enabled).toBe(false);
  });

  it('records two-step changes and a role granted through ADMIN_EMAILS, once', async () => {
    const s = await setup({ fixture, config: { adminEmails: ['boss@gmail.com', 'late@gmail.com'] } });
    const { cookie, secret, recovery } = await enrolled(s);
    await post(s, cookie, 'confirm', { code: recovery[0]! });
    await post(s, cookie, 'recovery-codes', { code: freshCode(s, secret) });
    await post(s, cookie, 'disable', { code: freshCode(s, secret) });
    await s.google({ sub: 'b', email: 'boss@gmail.com' });
    await s.google({ sub: 'b', email: 'boss@gmail.com' });
    // An account that was there before its address was listed.
    await s.google({ sub: 'l', email: 'late@gmail.com' });
    await s.db().run(`UPDATE users SET is_admin = 0 WHERE email = 'late@gmail.com'`);
    await s.google({ sub: 'l', email: 'late@gmail.com' });

    const entries = (await log(s, cookie)).items.reverse().map((e) => [e.action, e.actor, e.target]);
    expect(entries).toEqual([
      ['two-factor-enabled', ADA, ADA],
      ['two-factor-recovery-used', ADA, ADA],
      ['two-factor-codes-replaced', ADA, ADA],
      ['two-factor-disabled', ADA, ADA],
      ['admin-granted', 'boss@gmail.com', 'boss@gmail.com'],
      ['admin-granted', 'late@gmail.com', 'late@gmail.com'],
      ['admin-granted', 'late@gmail.com', 'late@gmail.com'],
    ]);
  });
});
