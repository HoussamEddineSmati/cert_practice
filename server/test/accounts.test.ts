/** Accounts: sign-up, sign-in, who may call what, and that users see only their own data. */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AuthState, CertificationDetail, Dashboard } from '../../shared/contract.js';
import { buildApp, type AppOptions } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { MIGRATIONS } from '../src/db/database.js';
import { hashPassword, verifyPassword } from '../src/domain/password.js';
import { LimitRepository, rule } from '../src/repo/limits.js';
import {
  choose,
  client,
  config,
  cookieFrom,
  EXAM,
  FakeClock,
  harness,
  many,
  OWNER,
  PASSWORD,
  removeTempDirs,
  signUp,
  tempDir,
  writeContent,
  type Fixture,
  type Harness,
} from './helpers.js';
import { databaseFor, hosted, openTestDatabase, query } from './driver.js';

const plain: Fixture = { questions: many(1, 10) };
const DAY = 24 * 60 * 60;
const basicPassword = 'correct horse: battery';
const hostedHeaders = { host: 'trial.example', authorization: `Basic ${Buffer.from(`me:${basicPassword}`).toString('base64')}` };

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  for (const app of open.splice(0)) await app.close();
});
afterAll(removeTempDirs);

const start = async (fixture: Fixture = plain): Promise<Harness> => {
  const h = await harness(fixture);
  open.push(h.app);
  return h;
};

/** An app with no account yet. */
async function bare(extra: Partial<AppOptions> = {}, dbPath = path.join(tempDir(), 'test.db')) {
  const contentDir = writeContent(plain);
  const clock = new FakeClock();
  const app = await buildApp({
    ...databaseFor(dbPath),
    ...extra,
    config: { contentDir, dbPath, webDist: path.join(contentDir, 'no-web'), ...extra.config },
    clock: clock.now,
  });
  open.push(app);
  return { app, clock, dbPath };
}

const post = (app: FastifyInstance, url: string, payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: `/api${url}`, payload, headers });
const login = (app: FastifyInstance, email: string, password = PASSWORD, headers: Record<string, string> = {}) =>
  post(app, '/auth/login', { email, password }, headers);
const whoami = async (app: FastifyInstance, cookie = '') => (await client(app, cookie)<AuthState>('GET', '/auth/session')).body;

describe('sign-up, sign-in and sign-out', () => {
  it('signs a new account in, and out again', async () => {
    const { app } = await bare();
    expect(await whoami(app)).toEqual({ user: null, googleEnabled: false, emailEnabled: false, remindersEnabled: false });

    const created = await post(app, '/auth/signup', { name: '  Ada  ', email: '  Ada@Example.COM ', password: PASSWORD });
    expect(created.statusCode).toBe(201);
    const user = {
      id: expect.any(String),
      email: 'ada@example.com',
      name: 'Ada',
      isAdmin: true,
      hasPassword: true,
      hasGoogle: false,
      emailVerified: false,
      twoFactor: { available: false, enabled: false, confirmed: false },
    };
    expect(created.json()).toEqual({ user, googleEnabled: false, emailEnabled: false, remindersEnabled: false });
    const cookie = cookieFrom(created);
    expect((await whoami(app, cookie)).user).toEqual(user);

    const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect(out.statusCode).toBe(204);
    expect(out.headers['set-cookie']).toEqual(expect.arrayContaining([expect.stringMatching(/^azp_session=; Max-Age=0; Path=\/;/)]));
    expect((await whoami(app, cookie)).user).toBeNull();
    expect((await client(app, cookie)('GET', '/dashboard')).status).toBe(401);
    // Signed out already, or never signed in: still fine.
    for (const headers of [{ cookie }, {}]) {
      expect((await app.inject({ method: 'POST', url: '/api/auth/logout', headers })).statusCode).toBe(204);
    }

    const back = await login(app, 'ADA@example.com');
    expect(back.statusCode).toBe(200);
    expect(back.json().user).toEqual(user);
    expect(cookieFrom(back)).not.toBe(cookie);
  });

  it('stores hashes only and replaces the token at every login', async () => {
    const h = await start();
    const second = cookieFrom(await login(h.app, OWNER, PASSWORD, { cookie: h.cookie }));
    expect((await whoami(h.app, h.cookie)).user).toBeNull();
    expect((await whoami(h.app, second)).user).not.toBeNull();

    const sessions = await query<{ token_hash: string }>(h.dbPath, 'SELECT token_hash FROM user_sessions');
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(second).not.toContain(sessions[0]!.token_hash);
    const [{ password_hash: hash }] = (await query<{ password_hash: string }>(h.dbPath, 'SELECT password_hash FROM users')) as [
      { password_hash: string },
    ];
    expect(hash).toMatch(/^scrypt\$131072\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
    expect(hash).not.toContain(PASSWORD);
  });

  it('expires a session 30 days after sign-in, however much it is used', async () => {
    const h = await start();
    h.clock.advance(30 * DAY - 1);
    expect((await h.request('GET', '/dashboard')).status).toBe(200);
    h.clock.advance(1);
    expect((await h.request('GET', '/dashboard')).status).toBe(401);
    expect((await whoami(h.app, h.cookie)).user).toBeNull();
    // The dead row goes the next time someone signs in.
    await login(h.app, OWNER);
    expect(await query(h.dbPath, 'SELECT * FROM user_sessions')).toHaveLength(1);
  });

  it('checks the fields', async () => {
    const { app } = await bare();
    const good = { name: 'Ada', email: 'ada@example.com', password: PASSWORD };
    const bad: [string, unknown][] = [
      ['name', '   '],
      ['name', 'x'.repeat(81)],
      ['name', undefined],
      ['email', 'not-an-address'],
      ['email', `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.com`],
      ['password', 'x'.repeat(9)],
      ['password', 'x'.repeat(201)],
      ['password', 12345678901],
    ];
    for (const [field, value] of bad) {
      const response = await post(app, '/auth/signup', { ...good, [field]: value });
      expect(response.statusCode, `${field} ${String(value)}`).toBe(400);
      expect(response.json().error).toMatchObject({ code: 'VALIDATION', details: [{ path: field, message: expect.any(String) }] });
    }
    expect((await post(app, '/auth/login', { email: 'ada@example.com' })).statusCode).toBe(400);
    expect((await post(app, '/auth/login', {})).statusCode).toBe(400);
  });

  it('does not trim passwords', async () => {
    const { app } = await bare();
    const password = '  spaced out  ';
    await post(app, '/auth/signup', { name: 'Ada', email: 'ada@example.com', password });
    expect((await login(app, 'ada@example.com', password.trim())).statusCode).toBe(401);
    expect((await login(app, 'ada@example.com', password)).statusCode).toBe(200);
  });

  it('allows one account per address, also when two sign up at once', async () => {
    const { app, dbPath } = await bare();
    const signup = (email: string) => post(app, '/auth/signup', { name: 'Ada', email, password: PASSWORD });
    const both = await Promise.all([signup('ada@example.com'), signup('ADA@example.com')]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.statusCode === 409)!.json().error.code).toBe('EMAIL_TAKEN');
    expect((await signup('ada@example.com')).statusCode).toBe(409);
    expect(await query(dbPath, 'SELECT * FROM users')).toHaveLength(1);
  });

  it('says the same about an unknown address and a wrong password', async () => {
    const h = await start();
    const wrong = await login(h.app, OWNER, 'not the password');
    const unknown = await login(h.app, 'nobody@example.com');
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error.code).toBe('INVALID_CREDENTIALS');
    expect([unknown.statusCode, unknown.body]).toEqual([401, wrong.body]);
    expect(wrong.headers['set-cookie']).toBeUndefined();
  });

  it('throttles an address after 10 failures within 15 minutes', async () => {
    const h = await start();
    await signUp(h.app, 'other@example.com');
    for (let i = 0; i < 9; i++) expect((await login(h.app, OWNER, 'wrong password')).statusCode).toBe(401);
    // A right password is not a failure.
    expect((await login(h.app, OWNER)).statusCode).toBe(200);
    expect((await login(h.app, OWNER, 'wrong password')).statusCode).toBe(401);
    const blocked = await login(h.app, OWNER.toUpperCase());
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('TOO_MANY_ATTEMPTS');
    expect((await login(h.app, 'other@example.com')).statusCode).toBe(200);
    h.clock.advance(15 * 60 - 1);
    expect((await login(h.app, OWNER)).statusCode).toBe(429);
    h.clock.advance(1);
    expect((await login(h.app, OWNER)).statusCode).toBe(200);
  });

  it('takes back every right password among logins that overlap', async () => {
    const h = await start();
    for (let round = 0; round < 3; round++) {
      const all = await Promise.all(Array.from({ length: 6 }, () => login(h.app, OWNER)));
      expect(all.map((r) => r.statusCode)).toEqual(Array(6).fill(200));
    }
    for (let i = 0; i < 10; i++) expect((await login(h.app, OWNER, 'wrong password')).statusCode).toBe(401);
    expect((await login(h.app, OWNER)).statusCode).toBe(429);
  });

  it('keeps the failures when overlapping attempts succeed, in any order', async () => {
    const clock = new FakeClock();
    const db = await openTestDatabase(path.join(tempDir(), 'limits.db'));
    open.push(db);
    const limits = new LimitRepository(db, clock.now);
    const take = async () => {
      const taken = await limits.take([rule({ limit: 10, seconds: 900 }, OWNER)]);
      return 'held' in taken ? taken.held : null;
    };
    const first = (await take())!;
    await take(); // a failure, at the same instant as the first success
    clock.advance(1);
    const second = (await take())!;
    await take(); // another failure
    await limits.giveBack(first);
    await limits.giveBack(second);
    for (let i = 0; i < 8; i++) expect(await take()).not.toBeNull();
    expect(await take()).toBeNull();
  });

  it('counts guesses that arrive together, for unknown addresses too', async () => {
    const { app } = await bare();
    const all = await Promise.all(Array.from({ length: 14 }, () => login(app, 'nobody@example.com')));
    expect(all.filter((r) => r.statusCode === 401)).toHaveLength(10);
    expect(all.filter((r) => r.statusCode === 429)).toHaveLength(4);
  });

  it('refuses a stored hash that is missing', async () => {
    expect(await verifyPassword(PASSWORD, null)).toBe(false);
    const hash = await hashPassword(PASSWORD);
    expect(await hashPassword(PASSWORD)).not.toBe(hash);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
    expect(await verifyPassword(`${PASSWORD} `, hash)).toBe(false);
  });
});

describe('the session cookie', () => {
  const header = async (extra: Partial<AppOptions>, headers: Record<string, string> = {}) => {
    const { app } = await bare(extra);
    const response = await post(app, '/auth/signup', { name: 'A', email: OWNER, password: PASSWORD }, headers);
    expect(response.statusCode).toBe(201);
    return String(response.headers['set-cookie']);
  };
  const flags = /^azp_session=[\w-]{43}; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax/;

  it('is not Secure on a plain local server', async () => {
    const cookie = await header({});
    expect(cookie).toMatch(flags);
    expect(cookie).not.toContain('Secure');
  });

  it('is Secure when hosted, or reached over https', async () => {
    for (const cookie of [
      await header({ password: basicPassword }, hostedHeaders),
      await header({ config: { publicUrl: 'https://practice.example' } as AppOptions['config'] }),
    ]) {
      expect(cookie).toMatch(flags);
      expect(cookie).toMatch(/; Secure$/);
    }
  });
});

describe('who may call what', () => {
  type Route = [NonNullable<InjectOptions['method']>, string, object?];
  const user: Route[] = [
    ['POST', '/attempts', config()],
    ['GET', '/attempts'],
    ['HEAD', '/attempts'],
    ['GET', '/attempts/x'],
    ['PUT', '/attempts/x/items/y', { answer: null, flagged: false }],
    ['POST', '/attempts/x/submit', {}],
    ['GET', '/attempts/x/result'],
    ['POST', '/attempts/x/retake', { sameQuestions: true }],
    ['DELETE', '/attempts/x'],
    ['GET', '/dashboard'],
    ['POST', '/progress/reset', { examCode: null, confirm: 'RESET' }],
  ];
  const admin: Route[] = [
    ['GET', '/admin/summary'],
    ['GET', '/admin/questions'],
    ['GET', '/admin/questions/ai-200-g001'],
    ['POST', '/admin/questions/ai-200-g001/review', { status: 'outdated', note: 'x' }],
    ['POST', '/admin/import', {}],
  ];
  const call = (app: FastifyInstance, [method, url, payload]: Route, cookie?: string) =>
    app.inject({ method, url: `/api${url}`, ...(payload && { payload }), ...(cookie && { headers: { cookie } }) });

  it('needs a session for everything that is not public', async () => {
    const h = await start();
    for (const route of [...user, ...admin, ['GET', '/nope'] as Route]) {
      for (const cookie of [undefined, 'azp_session=forged', 'azp_session=']) {
        const response = await call(h.app, route, cookie);
        expect(response.statusCode, `${route[0]} ${route[1]} ${cookie}`).toBe(401);
        if (route[0] !== 'HEAD') expect(response.json().error.code).toBe('UNAUTHENTICATED');
        expect(response.headers['cache-control']).toBe('no-store');
      }
    }
    for (const url of ['/health', '/certifications', `/certifications/${EXAM}`, '/auth/session']) {
      expect((await h.app.inject({ url: `/api${url}` })).statusCode, url).toBe(200);
    }
  });

  it('is not fooled by an escaped address', async () => {
    const h = await start();
    for (const url of ['/%61pi/dashboard', '/api/%64ashboard', '/%61pi/admin/summary']) {
      expect((await h.app.inject({ url })).statusCode, url).toBe(401);
    }
  });

  it('keeps the admin screens for administrators', async () => {
    const h = await start();
    const cookie = await signUp(h.app, 'learner@example.com');
    expect((await whoami(h.app, cookie)).user!.isAdmin).toBe(false);
    for (const route of admin) {
      const response = await call(h.app, route, cookie);
      expect(response.statusCode, route[1]).toBe(403);
      expect(response.json().error.code).toBe('FORBIDDEN');
    }
    expect((await h.app.inject({ url: '/%61pi/admin/summary', headers: { cookie } })).statusCode).toBe(403);
    expect((await h.request('GET', '/admin/questions/ai-200-g001')).body.question.validation.status).toBe('verified');
    for (const route of admin.slice(0, 3)) expect((await call(h.app, route, h.cookie)).statusCode, route[1]).toBe(200);
  });
});

describe('users are kept apart', () => {
  /** The owner has one finished attempt, with mistakes and flags, and one still running. */
  async function two() {
    const h = await start();
    const finished = await h.start();
    for (const q of finished.questions) await h.answer(finished.id, q.id, choose('a'), true);
    await h.request('POST', `/attempts/${finished.id}/submit`, {});
    h.clock.advance(60);
    const running = await h.start({ timeLimitMinutes: 1 });
    const cookie = await signUp(h.app, 'other@example.com');
    return { h, finished, running, other: client(h.app, cookie) };
  }

  it('treats another user’s attempt as if it did not exist, on every route', async () => {
    const { h, finished, running, other } = await two();
    const question = running.questions[0]!.id;
    const attempts = (id: string) =>
      [
        ['GET', `/attempts/${id}`],
        ['PUT', `/attempts/${id}/items/${question}`, { answer: choose('b'), flagged: true }],
        ['POST', `/attempts/${id}/submit`, {}],
        ['GET', `/attempts/${id}/result`],
        ['POST', `/attempts/${id}/retake`, { sameQuestions: true }],
        ['POST', `/attempts/${id}/retake`, { sameQuestions: false }],
        ['DELETE', `/attempts/${id}`],
      ] as const;
    const missing = { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Attempt not found' } } };
    for (const id of [running.id, finished.id, 'no-such-attempt']) {
      for (const [method, url, body] of attempts(id)) expect(await other(method, url, body), `${method} ${url}`).toEqual(missing);
    }
    const mine = await h.request('GET', `/attempts/${running.id}`);
    expect(mine.status).toBe(200);
    expect(mine.body.items.every((i: { answer: unknown; flagged: boolean }) => i.answer === null && !i.flagged)).toBe(true);
    expect((await h.request('GET', '/attempts')).body).toHaveLength(2);
  });

  it('keeps lists, dashboard, practice pools and reset to their owner', async () => {
    const { h, other } = await two();
    for (const url of ['/attempts', `/attempts?examCode=${EXAM}`, '/attempts?status=submitted']) {
      expect((await other('GET', url)).body, url).toEqual([]);
    }
    expect((await other<Dashboard>('GET', '/dashboard')).body).toEqual({
      totals: { examsCompleted: 0, questionsAnswered: 0, averageScore: null, timeSpentSeconds: 0 },
      inProgress: [],
      recent: [],
      byCertification: [],
      weakAreas: [],
    });
    expect((await other<CertificationDetail>('GET', `/certifications/${EXAM}`)).body).toMatchObject({
      incorrectCount: 0,
      flaggedCount: 0,
    });
    for (const mode of ['incorrect', 'flagged'] as const) {
      expect((await other('POST', '/attempts', config({ mode }))).body.error.code, mode).toBe('NO_QUESTIONS');
    }
    expect((await h.request<CertificationDetail>('GET', `/certifications/${EXAM}`)).body).toMatchObject({
      incorrectCount: 10,
      flaggedCount: 10,
    });

    await other('POST', '/attempts', config());
    for (const examCode of [EXAM, null]) {
      await other('POST', '/progress/reset', { examCode, confirm: 'RESET' });
      expect((await h.request('GET', '/attempts')).body).toHaveLength(2);
    }
    expect((await other('GET', '/attempts')).body).toEqual([]);
  });
});

// A hosted database never existed before accounts, so there is nothing to upgrade there.
describe.skipIf(hosted)('accounts and data from before them', () => {
  /** A database as the previous release left it, with one finished and one running attempt. */
  function versionTwo(): string {
    const dbPath = path.join(tempDir(), 'v2.db');
    const db = new DatabaseSync(dbPath);
    db.exec(MIGRATIONS[0] as string);
    (MIGRATIONS[1] as (db: DatabaseSync) => void)(db);
    db.exec('PRAGMA user_version = 2');
    const insert = db.prepare(
      `INSERT INTO attempts (id, exam_code, certification_title, mode, config, status, started_at, submitted_at, total,
         score_percent, groups)
       VALUES (?, ?, 'T', 'custom', ?, ?, '2026-12-28T09:00:00.000Z', ?, 1, ?, '[]')`,
    );
    insert.run('done', EXAM, JSON.stringify(config()), 'submitted', '2026-12-28T09:05:00.000Z', 100);
    insert.run('running', EXAM, JSON.stringify(config()), 'in-progress', null, null);
    db.prepare(
      `INSERT INTO attempt_items (attempt_id, position, question_id, domain_id, domain_name, objective_id, objective_name,
         snapshot, outcome)
       VALUES ('done', 0, 'ai-200-g001', 'ai-200-d1', 'D', 'ai-200-d1-o1', 'O', ?, 'correct')`,
    ).run(JSON.stringify(many(1, 1)[0]));
    db.close();
    return dbPath;
  }
  const owners = (dbPath: string) => query<{ id: string; user_id: string | null }>(dbPath, 'SELECT id, user_id FROM attempts ORDER BY id');

  it('gives the existing attempts to the first local account, and to no later one', async () => {
    const { app, dbPath } = await bare({}, versionTwo());
    expect(await query(dbPath, 'PRAGMA user_version')).toEqual([{ user_version: MIGRATIONS.length }]);
    expect(await owners(dbPath)).toEqual([
      { id: 'done', user_id: null },
      { id: 'running', user_id: null },
    ]);

    const first = client(app, await signUp(app, 'first@example.com'));
    expect((await first('GET', '/attempts')).body).toHaveLength(2);
    expect((await first<Dashboard>('GET', '/dashboard')).body.totals.examsCompleted).toBe(1);
    expect((await first('GET', '/attempts/done/result')).status).toBe(200);
    expect((await first<AuthState>('GET', '/auth/session')).body.user!.isAdmin).toBe(true);

    const second = client(app, await signUp(app, 'second@example.com'));
    expect((await second('GET', '/attempts')).body).toEqual([]);
    expect((await second('GET', '/attempts/done/result')).status).toBe(404);
    expect((await second<AuthState>('GET', '/auth/session')).body.user!.isAdmin).toBe(false);
  });

  it('never makes the first account of a hosted server an administrator or an owner', async () => {
    const { app, dbPath } = await bare(
      { password: basicPassword, config: { adminEmails: ['first@example.com'] } as AppOptions['config'] },
      versionTwo(),
    );
    // A password sign-up proves nothing about the address, so ADMIN_EMAILS does not apply either.
    const cookie = await signUp(app, 'first@example.com', hostedHeaders);
    const headers = { ...hostedHeaders, cookie };
    expect((await app.inject({ url: '/api/auth/session', headers })).json().user.isAdmin).toBe(false);
    expect((await app.inject({ url: '/api/admin/summary', headers })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/attempts', headers })).json()).toEqual([]);
    expect((await owners(dbPath)).map((a) => a.user_id)).toEqual([null, null]);
  });

  it('does not grant ADMIN_EMAILS for a password sign-up on a local server', async () => {
    const { app } = await bare({ config: { adminEmails: ['boss@example.com'] } as AppOptions['config'] });
    await signUp(app, 'first@example.com');
    const cookie = await signUp(app, 'boss@example.com');
    expect((await whoami(app, cookie)).user!.isAdmin).toBe(false);
  });

  it('asks for the hosted password before anything about accounts', async () => {
    const { app } = await bare({ password: basicPassword });
    const response = await app.inject({ url: '/api/auth/session', headers: { host: 'trial.example' } });
    expect(response.json().error.code).toBe('UNAUTHORIZED');
  });
});

describe('account settings', () => {
  it('reads and checks them', () => {
    expect(loadConfig({})).toMatchObject({ publicUrl: null, googleClientId: null, googleClientSecret: null, adminEmails: [] });
    expect(loadConfig({ PUBLIC_URL: 'https://a.example/', ADMIN_EMAILS: ' A@x.com, ,b@x.com ' })).toMatchObject({
      publicUrl: 'https://a.example',
      adminEmails: ['a@x.com', 'b@x.com'],
    });
    for (const PUBLIC_URL of ['a.example', 'ftp://a.example', 'https://a.example/app', 'https://a.example/?x=1']) {
      expect(() => loadConfig({ PUBLIC_URL }), PUBLIC_URL).toThrow('PUBLIC_URL');
    }
  });
});
