/** Abuse limits: sign-in, sign-up, password hashing and exams, plus the table that counts them. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AttemptSession, ExamLimitDetails } from '../../shared/contract.js';
import { buildApp, type AppOptions } from '../src/app.js';
import { MIGRATIONS, type Database } from '../src/db/database.js';
import { networkOf } from '../src/domain/address.js';
import { DEFAULT_LIMITS, EXAM_CAPS, type Limits } from '../src/domain/limits.js';
import { hashPassword, MAX_HASHING, MAX_WAITING } from '../src/domain/password.js';
import { LimitRepository, rule } from '../src/repo/limits.js';
import { connect, hosted, openTestDatabase, query } from './driver.js';
import {
  client,
  config,
  FakeClock,
  many,
  OWNER,
  PASSWORD,
  removeTempDirs,
  signUp,
  tempDir,
  writeContent,
} from './helpers.js';

const SHARED = 'correct horse: battery';
const MINUTES = 60;
const HOUR = 60 * MINUTES;
const DAY = 24 * HOUR;
const A = '203.0.113.1';
const B = '198.51.100.2';

/** The headers of a request to a hosted server, as Vercel passes it on. */
const from = (address?: string, extra: Record<string, string> = {}): Record<string, string> => ({
  host: 'trial.example',
  authorization: `Basic ${Buffer.from(`me:${SHARED}`).toString('base64')}`,
  ...(address === undefined ? {} : { 'x-vercel-forwarded-for': address }),
  ...extra,
});

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const resource of open.splice(0)) await resource.close();
});
afterAll(removeTempDirs);

interface Setup extends Omit<Partial<AppOptions>, 'clock'> {
  dbPath?: string;
  clock?: FakeClock;
}

async function start({ dbPath = path.join(tempDir(), 'limits.db'), clock = new FakeClock(), ...extra }: Setup = {}) {
  const contentDir = writeContent({ questions: many(1, 10) });
  let db: Database | undefined;
  const app = await buildApp({
    ...extra,
    // Opened here so that a test can reach the very database the app uses.
    database: async () => (db = await openTestDatabase(dbPath)),
    config: { contentDir, dbPath, webDist: path.join(contentDir, 'no-web') },
    clock: clock.now,
  });
  open.push(app);
  return { app, clock, dbPath, db: db! };
}
const startHosted = (setup: Setup = {}) => start({ password: SHARED, ...setup });

const post = (app: FastifyInstance, url: string, payload: object, headers: Record<string, string>) =>
  app.inject({ method: 'POST', url: `/api/auth${url}`, payload, headers });
const login = (app: FastifyInstance, headers: Record<string, string>, email = OWNER, password = 'wrong password') =>
  post(app, '/login', { email, password }, headers);
const rightLogin = (app: FastifyInstance, headers: Record<string, string>, email = OWNER) => login(app, headers, email, PASSWORD);
const signup = (app: FastifyInstance, headers: Record<string, string>, email: string) =>
  post(app, '/signup', { name: 'A', email, password: PASSWORD }, headers);
const statuses = async (requests: Promise<{ statusCode: number }>[]) => (await Promise.all(requests)).map((r) => r.statusCode).sort();

function expectWait(
  response: { statusCode: number; headers: Record<string, unknown>; json(): any },
  code: string,
  seconds: number,
  reason?: ExamLimitDetails['reason'],
) {
  expect([response.statusCode, response.json().error.code]).toEqual([code === 'BUSY' ? 503 : 429, code]);
  expect(response.json().error.details).toEqual({ retryAfterSeconds: seconds, ...(reason && { reason }) });
  expect(response.headers['retry-after']).toBe(String(seconds));
  expect(response.json().error.message.length).toBeGreaterThan(10);
}

/** Small numbers, so that reaching a limit does not take dozens of password hashes. */
const small = (extra: Partial<Limits> = {}): Partial<Limits> => ({
  loginPerEmail: { limit: 3, seconds: 15 * MINUTES },
  loginPerAddress: { limit: 5, seconds: 15 * MINUTES },
  ...extra,
});

describe('the limits in force', () => {
  it('are the agreed numbers', () => {
    expect(DEFAULT_LIMITS).toEqual({
      loginPerEmail: { limit: 10, seconds: 900 },
      loginPerAddress: { limit: 50, seconds: 900 },
      signups: [
        { limit: 10, seconds: HOUR },
        { limit: 30, seconds: DAY },
      ],
      forgotPerEmail: { limit: 3, seconds: HOUR },
      forgotPerAddress: [
        { limit: 10, seconds: HOUR },
        { limit: 20, seconds: DAY },
      ],
      resendPerUser: [
        { limit: 3, seconds: HOUR },
        { limit: 5, seconds: DAY },
      ],
      verifyPerAddress: [
        { limit: 5, seconds: HOUR },
        { limit: 15, seconds: DAY },
      ],
      noticePerUser: { limit: 3, seconds: DAY },
      twoFactorPerUser: [
        { limit: 5, seconds: 900 },
        { limit: 20, seconds: DAY },
      ],
      mail: {
        shared: [
          { limit: 10, seconds: HOUR },
          { limit: 50, seconds: DAY },
        ],
        reset: [
          { limit: 5, seconds: HOUR },
          { limit: 30, seconds: DAY },
        ],
        notice: [
          { limit: 5, seconds: HOUR },
          { limit: 20, seconds: DAY },
        ],
        reminder: [{ limit: 30, seconds: DAY }],
      },
      exams: null,
    });
    // 20 an hour and 100 a day for what somebody is waiting for; the reminders' one run stays apart, and
    // the two together within 50 an hour.
    const { reminder, ...waited } = DEFAULT_LIMITS.mail;
    const caps = Object.values(waited);
    expect([0, 1].map((i) => caps.reduce((sum, pool) => sum + pool[i]!.limit, 0))).toEqual([20, 100]);
    expect(reminder[0]!.limit + 20).toBeLessThanOrEqual(50);
    expect(EXAM_CAPS).toEqual({ perDay: { limit: 30, seconds: DAY }, inProgress: 20 });
  });
});

describe('client addresses', () => {
  it('keeps IPv4 whole and groups IPv6 by its /64', () => {
    expect(networkOf('203.0.113.7')).toBe('203.0.113.7');
    for (const address of ['2001:db8:1:2::1', '2001:0DB8:0001:0002:ffff:ffff:ffff:ffff', '2001:db8:1:2:3:4:192.0.2.1']) {
      expect(networkOf(address), address).toBe('2001:db8:1:2::/64');
    }
    expect(networkOf('2001:db8:1:3::1')).toBe('2001:db8:1:3::/64');
    expect(networkOf('::1')).toBe('0:0:0:0::/64');
    expect(networkOf('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    // An IPv4 client reached over IPv6 is still itself.
    expect(networkOf('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(networkOf('::ffff:cb00:7107')).toBe('203.0.113.7');
  });

  it('takes the last of a list, and nothing that is not an address', () => {
    expect(networkOf('10.0.0.1, 203.0.113.7')).toBe('203.0.113.7');
    expect(networkOf(['10.0.0.1', '203.0.113.7'])).toBe('203.0.113.7');
    for (const value of [undefined, '', ' ', 'unknown', '203.0.113', '203.0.113.7:80', '203.0.113.7, x', 'g::1']) {
      expect(networkOf(value), String(value)).toBeNull();
    }
  });
});

describe('failed logins when hosted', () => {
  it('blocks an email and address pair at its limit, until the window has passed', async () => {
    const { app, clock } = await startHosted();
    await signUp(app, OWNER, from(B));
    for (let i = 0; i < 10; i++) expect((await login(app, from(A))).statusCode).toBe(401);
    expectWait(await rightLogin(app, from(A)), 'TOO_MANY_ATTEMPTS', 900);
    clock.advance(899);
    expectWait(await rightLogin(app, from(A)), 'TOO_MANY_ATTEMPTS', 1);
    clock.advance(1);
    expect((await rightLogin(app, from(A))).statusCode).toBe(200);
  });

  it('does not let a stranger lock out the owner', async () => {
    const { app } = await startHosted({ limits: small() });
    await signUp(app, OWNER, from(B));
    for (let i = 0; i < 3; i++) await login(app, from(A));
    expect((await login(app, from(A))).statusCode).toBe(429);
    expect((await rightLogin(app, from(B))).statusCode).toBe(200);
  });

  it('counts an address across emails, and a blocked pair does not use it up', async () => {
    const { app, clock } = await startHosted({ limits: small() });
    for (let i = 0; i < 3; i++) await login(app, from(A), 'one@example.com');
    for (let i = 0; i < 5; i++) expect((await login(app, from(A), 'one@example.com')).statusCode).toBe(429);
    expect((await login(app, from(A), 'two@example.com')).statusCode).toBe(401);
    expect((await login(app, from(A), 'three@example.com')).statusCode).toBe(401);
    expectWait(await login(app, from(A), 'four@example.com'), 'TOO_MANY_ATTEMPTS', 900);
    expect((await login(app, from(B), 'four@example.com')).statusCode).toBe(401);
    clock.advance(15 * MINUTES);
    expect((await login(app, from(A), 'four@example.com')).statusCode).toBe(401);
  });

  it('lets no parallel guess past either limit', async () => {
    const { app } = await startHosted({ limits: small() });
    const pair = Array.from({ length: 7 }, () => login(app, from(A)));
    expect(await statuses(pair)).toEqual([401, 401, 401, 429, 429, 429, 429]);
    const address = Array.from({ length: 8 }, (_, i) => login(app, from(B), `p${i}@example.com`));
    expect(await statuses(address)).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);
  });

  it('does not count right passwords, and opens a window with the first wrong one', async () => {
    const { app, clock, dbPath } = await startHosted({ limits: small() });
    await signUp(app, OWNER, from(B));
    for (let i = 0; i < 6; i++) expect((await rightLogin(app, from(A))).statusCode).toBe(200);
    expect(await query(dbPath, 'SELECT * FROM rate_limits WHERE expires_at < 9999999999999 AND hits <= 0')).toEqual([]);
    clock.advance(14 * MINUTES);
    for (let i = 0; i < 3; i++) await login(app, from(A));
    // The earlier successes have not made this window end early.
    clock.advance(2 * MINUTES);
    expectWait(await rightLogin(app, from(A)), 'TOO_MANY_ATTEMPTS', 13 * MINUTES);
  });

  it('believes only the header Vercel sets', async () => {
    const { app } = await startHosted({ limits: small() });
    const spoofed = (i: number) => from(A, { 'x-forwarded-for': `10.0.0.${i}`, 'x-real-ip': `10.0.1.${i}`, forwarded: `for=10.0.2.${i}` });
    for (let i = 0; i < 3; i++) expect((await login(app, spoofed(i))).statusCode).toBe(401);
    expect((await login(app, spoofed(9))).statusCode).toBe(429);
  });

  it('counts the addresses of one IPv6 /64 together', async () => {
    const { app } = await startHosted({ limits: small() });
    for (let i = 1; i <= 3; i++) await login(app, from(`2001:db8:1:2::${i}`));
    expect((await login(app, from('2001:db8:1:2:9:9:9:9'))).statusCode).toBe(429);
    expect((await login(app, from('2001:db8:1:3::1'))).statusCode).toBe(401);
  });

  it('keeps going without a usable address, with no bucket for everyone', async () => {
    const { app } = await startHosted({ limits: small({ signups: [{ limit: 1, seconds: HOUR }] }) });
    for (const address of [undefined, 'nonsense']) {
      // More than the per-address limit of 5, and of sign-ups, over different emails.
      for (let i = 0; i < 4; i++) expect((await login(app, from(address), `${address}${i}@example.com`)).statusCode).toBe(401);
      expect((await signup(app, from(address), `new-${address}@example.com`)).statusCode).toBe(201);
    }
    // The email still has its own limit.
    for (let i = 0; i < 3; i++) await login(app, from(undefined));
    expect((await login(app, from(undefined))).statusCode).toBe(429);
    expect((await login(app, from(undefined), 'else@example.com')).statusCode).toBe(401);
    expect((await login(app, from(A))).statusCode).toBe(401);
  });

  it('is counted for all instances together', async () => {
    const clock = new FakeClock();
    const first = await startHosted({ limits: small(), clock });
    const second = await startHosted({ limits: small(), clock, dbPath: first.dbPath });
    await login(first.app, from(A));
    await login(second.app, from(A));
    await login(first.app, from(A));
    expect((await login(second.app, from(A))).statusCode).toBe(429);
    expect((await login(first.app, from(A))).statusCode).toBe(429);
  });

  it('still signs in when a right password cannot be given back its count', async () => {
    const { app, db } = await startHosted();
    await signUp(app, OWNER, from(B));
    const batch = db.batch.bind(db);
    let refused = 0;
    vi.spyOn(db, 'batch').mockImplementation(async (statements) => {
      if (statements[0]!.sql.startsWith('UPDATE rate_limits')) {
        refused += 1;
        throw new Error('Database: gone');
      }
      return batch(statements);
    });
    const response = await rightLogin(app, from(A));
    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toBeDefined();
    expect(refused).toBe(1);
  });

  it('fails the request when the counters cannot be written', async () => {
    const { app, db } = await startHosted();
    await signUp(app, OWNER, from(B));
    vi.spyOn(db, 'batch').mockRejectedValue(new Error('Database: gone'));
    for (const response of [await rightLogin(app, from(A)), await signup(app, from(A), 'x@example.com')]) {
      expect([response.statusCode, response.json().error.code]).toEqual([500, 'INTERNAL']);
      expect(response.headers['set-cookie']).toBeUndefined();
    }
  });
});

describe('failed logins on a local server', () => {
  it('are counted per email, whatever address a header claims', async () => {
    const { app } = await start({ limits: small({ loginPerAddress: { limit: 1, seconds: 900 } }) });
    const claiming = (i: number) => ({ 'x-vercel-forwarded-for': `10.0.0.${i}`, 'x-forwarded-for': `10.0.0.${i}` });
    for (let i = 0; i < 3; i++) expect((await login(app, claiming(i))).statusCode).toBe(401);
    expect((await login(app, claiming(4))).statusCode).toBe(429);
    expect((await login(app, claiming(4), 'other@example.com')).statusCode).toBe(401);
  });
});

describe('sign-ups', () => {
  const two = { signups: [{ limit: 2, seconds: HOUR }, { limit: 3, seconds: DAY }] };

  it('are limited per hour and per day from one address', async () => {
    const { app, clock } = await startHosted({ limits: two });
    const join = (n: number, address = A) => signup(app, from(address), `u${n}@example.com`);
    expect((await join(1)).statusCode).toBe(201);
    expect((await join(2)).statusCode).toBe(201);
    expectWait(await join(3), 'TOO_MANY_REQUESTS', HOUR);
    expect((await join(3, B)).statusCode).toBe(201);
    clock.advance(HOUR - 1);
    expect((await join(4)).statusCode).toBe(429);
    clock.advance(1);
    expect((await join(4)).statusCode).toBe(201);
    // The third of the day: now the day is full, and it says how long that lasts.
    expectWait(await join(5), 'TOO_MANY_REQUESTS', DAY - HOUR);
    clock.advance(DAY - HOUR);
    expect((await join(5)).statusCode).toBe(201);
  });

  it('count every attempt that would hash, and no invalid one', async () => {
    const { app } = await startHosted({ limits: two });
    const bad = await post(app, '/signup', { name: 'A', email: 'x', password: 'short' }, from(A));
    expect(bad.statusCode).toBe(400);
    expect((await signup(app, from(A), 'same@example.com')).statusCode).toBe(201);
    expect((await signup(app, from(A), 'same@example.com')).statusCode).toBe(409);
    expect((await signup(app, from(A), 'same@example.com')).statusCode).toBe(429);
  });

  it('let no parallel sign-up past the limit', async () => {
    const { app, dbPath } = await startHosted({ limits: two });
    const all = Array.from({ length: 6 }, (_, i) => signup(app, from(A), `u${i}@example.com`));
    expect(await statuses(all)).toEqual([201, 201, 429, 429, 429, 429]);
    expect(await query(dbPath, 'SELECT * FROM users')).toHaveLength(2);
  });

  it('are not limited on a local server', async () => {
    const { app, dbPath } = await start({ limits: two });
    for (let i = 0; i < 4; i++) expect((await signup(app, { 'x-vercel-forwarded-for': A }, `u${i}@example.com`)).statusCode).toBe(201);
    expect(await query(dbPath, 'SELECT * FROM rate_limits')).toEqual([]);
  });
});

describe('password hashing', () => {
  /** Takes every place, running and waiting. */
  const fill = () => Array.from({ length: MAX_HASHING + MAX_WAITING }, () => hashPassword(PASSWORD));

  it('runs a few at once, queues a few more and refuses the rest', async () => {
    const all = await Promise.allSettled([...fill(), hashPassword(PASSWORD), hashPassword(PASSWORD)]);
    expect(all.map((r) => r.status)).toEqual([...Array(MAX_HASHING + MAX_WAITING).fill('fulfilled'), 'rejected', 'rejected']);
    expect((all.at(-1) as PromiseRejectedResult).reason).toMatchObject({ statusCode: 503, code: 'BUSY', retryAfterSeconds: 2 });
    await expect(hashPassword(PASSWORD)).resolves.toMatch(/^scrypt\$/);
  });

  it('answers 503 BUSY, which counts against no limit', async () => {
    const { app, dbPath } = await startHosted({ limits: small({ signups: [{ limit: 1, seconds: HOUR }] }) });
    const running = fill();
    expectWait(await login(app, from(A)), 'BUSY', 2);
    expectWait(await signup(app, from(A), 'a@example.com'), 'BUSY', 2);
    await Promise.all(running);
    expect(await query(dbPath, 'SELECT * FROM rate_limits')).toEqual([]);
    expect((await signup(app, from(A), 'a@example.com')).statusCode).toBe(201);

    // A limit that is used up is found out before any hashing is asked for.
    const again = fill();
    expect((await signup(app, from(A), 'b@example.com')).statusCode).toBe(429);
    await Promise.all(again);
  });
});

describe('exams when hosted', () => {
  async function learner(limits?: Partial<Limits>) {
    const server = await startHosted(limits ? { limits } : {});
    const cookie = await signUp(server.app, OWNER, from(A));
    const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object, who = cookie) =>
      server.app.inject({ method, url: `/api${url}`, headers: from(A, { cookie: who }), ...(payload && { payload }) });
    const begin = (extra: Parameters<typeof config>[0] = {}, who = cookie) => call('POST', '/attempts', config(extra), who);
    return { ...server, call, begin };
  }
  const caps = (perDay: number, inProgress: number): Partial<Limits> => ({
    exams: { perDay: { limit: perDay, seconds: DAY }, inProgress },
  });

  it('allows 20 unfinished at once, however they are started', async () => {
    const { app, call, begin, dbPath } = await learner();
    const first = (await begin()).json() as AttemptSession;
    for (let i = 1; i < 20; i++) expect((await begin()).statusCode).toBe(201);
    const refused = await begin();
    expectWait(refused, 'EXAM_LIMIT', 60, 'unfinished');
    expect(refused.json().error.message).toContain('20 unfinished exams');
    // Only this user.
    const other = await signUp(app, 'other@example.com', from(B));
    expect((await begin({}, other)).statusCode).toBe(201);
    expect((await call('DELETE', `/attempts/${first.id}`)).statusCode).toBe(204);
    expect((await begin()).statusCode).toBe(201);
    expect(await query(dbPath, 'SELECT COUNT(*) AS items FROM attempt_items')).toEqual([{ items: 210 }]);
  });

  it('allows 30 starts in 24 hours, which discarding does not give back', async () => {
    const { clock, call, begin } = await learner();
    for (let i = 0; i < 30; i++) {
      const started = await begin();
      expect(started.statusCode, `start ${i + 1}`).toBe(201);
      await call('DELETE', `/attempts/${started.json().id}`);
    }
    const refused = await begin();
    expectWait(refused, 'EXAM_LIMIT', DAY, 'daily');
    expect(refused.json().error.message).toBe('You have started 30 exams in the last 24 hours');
    expect(refused.json().error.message).not.toMatch(/unfinished|discard|progress/i);
    await call('POST', '/progress/reset', { examCode: null, confirm: 'RESET' });
    clock.advance(DAY - 1);
    // The sign-in still holds: it lasts 30 days.
    expectWait(await begin(), 'EXAM_LIMIT', 1, 'daily');
    clock.advance(1);
    expect((await begin()).statusCode).toBe(201);
  });

  it('counts retakes, of the same questions or new ones', async () => {
    const { call, begin } = await learner(caps(3, 1));
    const first = (await begin()).json() as AttemptSession;
    await call('POST', `/attempts/${first.id}/submit`, {});
    const retake = (sameQuestions: boolean) => call('POST', `/attempts/${first.id}/retake`, { sameQuestions });
    const second = await retake(true);
    expect(second.statusCode).toBe(201);
    for (const sameQuestions of [true, false]) expect((await retake(sameQuestions)).json().error.code).toBe('EXAM_LIMIT');
    await call('POST', `/attempts/${second.json().id}/submit`, {});
    expect((await retake(false)).statusCode).toBe(201);
    for (const sameQuestions of [true, false]) expectWait(await retake(sameQuestions), 'EXAM_LIMIT', DAY, 'daily');
  });

  it('does not count an exam whose time is up as unfinished', async () => {
    const { clock, call, begin } = await learner(caps(10, 1));
    const first = (await begin()).json() as AttemptSession;
    await call('POST', `/attempts/${first.id}/submit`, {});
    expect((await begin({ timeLimitMinutes: 1 })).statusCode).toBe(201);
    clock.advance(64);
    expect((await call('POST', `/attempts/${first.id}/retake`, { sameQuestions: true })).statusCode).toBe(201);
  });

  it('lets no parallel start past either cap, and stores nothing of a refused one', async () => {
    for (const [perDay, inProgress] of [
      [10, 2],
      [2, 10],
    ] as const) {
      const { begin, dbPath } = await learner(caps(perDay, inProgress));
      expect(await statuses(Array.from({ length: 6 }, () => begin()))).toEqual([201, 201, 429, 429, 429, 429]);
      expect(await query(dbPath, 'SELECT COUNT(*) AS n FROM attempts')).toEqual([{ n: 2 }]);
      expect(await query(dbPath, 'SELECT COUNT(*) AS n FROM attempt_items')).toEqual([{ n: 20 }]);
    }
  });

  it('are not capped on a local server', async () => {
    const { app, dbPath } = await start();
    const call = client(app, await signUp(app));
    for (let i = 0; i < 31; i++) expect((await call('POST', '/attempts', config())).status).toBe(201);
    expect(await query(dbPath, 'SELECT * FROM rate_limits')).toEqual([]);
  });
});

describe('the table of counters', () => {
  async function counters() {
    const dbPath = path.join(tempDir(), 'counters.db');
    const clock = new FakeClock();
    const db = await openTestDatabase(dbPath);
    open.push(db);
    return { db, dbPath, clock, limits: new LimitRepository(db, clock.now) };
  }

  it('holds no address or email, and drops what has expired', async () => {
    const { app, clock, dbPath } = await startHosted();
    await login(app, from(A), 'someone@example.com');
    const rows = await query(dbPath, 'SELECT * FROM rate_limits');
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toMatch(/203\.0|someone/);
    clock.advance(15 * MINUTES);
    await login(app, from(B), 'other@example.com');
    const left = await query<{ key: string }>(dbPath, 'SELECT key FROM rate_limits');
    expect(left).toHaveLength(2);
    expect(left.map((r) => r.key)).not.toContain(rows[0]!.key);
  });

  it('is bounded: the oldest rows go', async () => {
    const { db, limits } = await counters();
    await db.run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50020)
       INSERT INTO rate_limits (key, hits, expires_at) SELECT 'k' || i, 1, 9999999999999 FROM n`,
    );
    await limits.take([rule({ limit: 1, seconds: 60 }, 'new')]);
    expect(await db.get('SELECT COUNT(*) AS n FROM rate_limits')).toEqual({ n: 50001 });
    expect(await db.get(`SELECT key FROM rate_limits WHERE key = 'k1'`)).toBeUndefined();
  });

  it('gives nothing back to a later window', async () => {
    const { clock, limits } = await counters();
    const one = [rule({ limit: 1, seconds: 60 }, 'x')];
    const early = (await limits.take(one)) as { held: { key: string; expiresAt: number; hits: number }[] };
    clock.advance(60);
    expect(await limits.take(one)).toHaveProperty('held');
    await limits.giveBack(early.held);
    expect(await limits.take(one)).toEqual({ retryAfterSeconds: 60 });
  });

  const version = hosted ? 'SELECT version FROM schema_version' : 'SELECT user_version AS version FROM pragma_user_version';

  /** A database as the version before the counters left it, with one user. */
  async function versionFour(): Promise<string> {
    const dbPath = path.join(tempDir(), 'v4.db');
    const insert = `INSERT INTO users (id, email, name, created_at) VALUES ('u1', 'kept@example.com', 'Kept', 'then')`;
    const schemas = MIGRATIONS.slice(0, 4).map((m) => (typeof m === 'string' ? m : m.schema));
    if (hosted) {
      const old = await connect(dbPath);
      await old.executeMultiple(
        `${schemas.join(';\n')};
         CREATE TABLE schema_version (version INTEGER NOT NULL);
         INSERT INTO schema_version (version) VALUES (4);
         ${insert};`,
      );
      old.close();
    } else {
      const old = new DatabaseSync(dbPath);
      for (const schema of schemas) old.exec(schema);
      old.exec(`PRAGMA user_version = 4; ${insert};`);
      old.close();
    }
    return dbPath;
  }

  it('is added to a version 4 database, which keeps its data', async () => {
    const db = await openTestDatabase(await versionFour());
    open.push(db);
    expect(await db.get(version)).toEqual({ version: MIGRATIONS.length });
    expect(await db.get('SELECT email FROM users')).toEqual({ email: 'kept@example.com' });
    expect(await db.all('SELECT * FROM rate_limits')).toEqual([]);
  });

  // Hosted only: the local driver keeps its version elsewhere, and nobody rolls a local server back this way.
  it.runIf(hosted)('can be taken out again by the documented statements, losing nothing else', async () => {
    const statements = [
      'BEGIN; DROP INDEX user_sessions_id; DROP INDEX user_sessions_expiry; DROP INDEX oauth_flows_expiry; DROP INDEX pending_links_expiry; DROP INDEX email_tokens_expiry; DROP TABLE unsubscribe_tokens; DROP TABLE study_plans; DROP TABLE admin_log; DROP TABLE recovery_codes; ALTER TABLE attempt_items DROP COLUMN checked_at; ALTER TABLE users DROP COLUMN two_factor_secret; ALTER TABLE users DROP COLUMN two_factor_enabled_at; ALTER TABLE users DROP COLUMN two_factor_step; ALTER TABLE users DROP COLUMN reminded_on; ALTER TABLE user_sessions DROP COLUMN id; ALTER TABLE user_sessions DROP COLUMN last_seen_at; ALTER TABLE user_sessions DROP COLUMN device; ALTER TABLE user_sessions DROP COLUMN two_factor_at; UPDATE schema_version SET version = 6; COMMIT;',
      'BEGIN; DROP TABLE email_tokens; ALTER TABLE users DROP COLUMN email_verified_at; UPDATE schema_version SET version = 5; COMMIT;',
      'BEGIN; DROP TABLE rate_limits; UPDATE schema_version SET version = 4; COMMIT;',
    ];
    const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
    for (const statement of statements) expect(readme).toContain(statement);

    const dbPath = await versionFour();
    const schema = `SELECT type, name, sql FROM sqlite_master ORDER BY name`;
    const users = 'SELECT * FROM users';
    const before = { schema: await raw(dbPath, schema), users: await raw(dbPath, users) };

    await (await openTestDatabase(dbPath)).close();
    const client = await connect(dbPath);
    for (const statement of statements) await client.executeMultiple(statement);
    client.close();

    expect(await raw(dbPath, version)).toEqual([{ version: 4 }]);
    expect(await raw(dbPath, schema)).toEqual(before.schema);
    expect(await raw(dbPath, users)).toEqual(before.users);

    const again = await openTestDatabase(dbPath);
    open.push(again);
    expect(await again.get(version)).toEqual({ version: MIGRATIONS.length });
    expect(await again.get('SELECT email FROM users')).toEqual({ email: 'kept@example.com' });
    expect(await again.all('SELECT * FROM rate_limits')).toEqual([]);
  });

  /** Reads without opening the database as the server would, which would upgrade it. */
  async function raw(dbPath: string, text: string) {
    const client = await connect(dbPath);
    const { columns, rows } = await client.execute(text);
    client.close();
    return rows.map((row) => Object.fromEntries(columns.map((column, i) => [column, row[i]])));
  }
});
