/** Error reports: off without a DSN, free of personal data, and never in a request's way. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Database } from '../src/db/database.js';
import { hostedHandler } from '../src/hosted.js';
import { createMonitor, scrub, type ErrorContext } from '../src/monitoring.js';
import { openTestDatabase } from './driver.js';
import { removeTempDirs, signUp, tempDir, writeContent } from './helpers.js';

const servers: Server[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, Symbol.for('@vercel/request-context'));
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});
afterAll(removeTempDirs);

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Stands in for Sentry's ingest, keeping what arrives. */
async function sentry(respond = true) {
  const received: string[] = [];
  const address = await listen(
    createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += String(chunk)));
      request.on('end', () => {
        received.push(body);
        if (respond) response.end('{}');
      });
    }),
  );
  /** The events in the envelopes: the last line of each. */
  const events = () => received.map((body) => JSON.parse(body.trim().split('\n').at(-1)!));
  return { dsn: `http://publickey@${address}/1`, received, events };
}

const context: ErrorContext = { kind: 'request', method: 'GET', route: '/api/attempts/:id' };

const PRIVATE = [
  'ada@example.com',
  '203.0.113.7',
  '2001:db8::1',
  'libsql://db.turso.io',
  'https://someone:pw@host/path',
  'oauth-code-123',
  'oauth-state-456',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
  'sess1on-t0ken-abcdefghijklmnopqrstuvwxyz',
  'Ada Lovelace',
];
const leaky = () =>
  new TypeError(
    `for ada@example.com from 203.0.113.7 and 2001:db8::1 at libsql://db.turso.io via https://someone:pw@host/path
     on /api/auth/google/callback?code=oauth-code-123&state=oauth-state-456
     with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl
     token sess1on-t0ken-abcdefghijklmnopqrstuvwxyz named "Ada Lovelace"`,
  );

describe('error reporting', () => {
  it('is off without a DSN', () => {
    for (const dsn of [undefined, null, '']) expect(createMonitor(dsn)).toBeUndefined();
    expect(loadConfig({}).sentryDsn).toBeNull();
    expect(loadConfig({ SENTRY_DSN: '  ' }).sentryDsn).toBeNull();
  });

  it('removes what a message can quote, and keeps what it says', () => {
    const text = scrub(leaky().message);
    for (const secret of PRIVATE) expect(text, secret).not.toContain(secret);
    expect(text).toContain('for [email] from [ip]');
    expect(scrub('SQLITE_CONSTRAINT: UNIQUE constraint failed: users.email')).toBe(
      'SQLITE_CONSTRAINT: UNIQUE constraint failed: users.email',
    );
  });

  it('is not led astray by apostrophes', () => {
    expect(scrub(`Can't reach 'secretname'`)).toBe(`Can't reach [quoted]`);
    expect(scrub(`the user's "Ada Lovelace" isn't 'here', nor 'there'.`)).toBe(
      `the user's [quoted] isn't [quoted], nor [quoted].`,
    );
    expect(scrub(`Zoé's 'secretname' and 'O'Brien'`)).not.toMatch(/secretname|Brien/);
    expect(scrub(`table 'users'x`)).toBe('table [quoted]x');
  });

  it('cuts a long message first, leaving no half of anything at the edge', () => {
    // A long quoted value in front shrinks to little, which brings the edge into what is kept.
    const upToEdge = (secret: string, before: number) => `"${'x'.repeat(2000 - before - 3)}" ${secret} and more`;
    for (const secret of ['ada.lovelace@example.com', 'sess1on-t0ken-abcdefghijklmnopqrstuvwxyz']) {
      for (let before = 1; before < secret.length; before++) {
        expect(scrub(upToEdge(secret, before)), `${before} of ${secret}`).toBe('[quoted] [cut]');
      }
    }
    // A quoted value the cut leaves open goes too.
    expect(scrub(upToEdge(`named 'Ada Lovelace'`, 12))).toBe('[quoted] named [quoted]');

    const before = performance.now();
    for (const long of ['a'.repeat(200_000), '1'.repeat(200_000), 'x@'.repeat(100_000)]) {
      expect(scrub(long).length).toBeLessThanOrEqual(500);
    }
    expect(performance.now() - before).toBeLessThan(1000);
  });

  it('sends the error, where it was and nothing else', async () => {
    const ingest = await sentry();
    const monitor = createMonitor(ingest.dsn, { VERCEL_GIT_COMMIT_SHA: 'abc123' })!;
    await monitor.report(leaky(), context);
    expect(ingest.received).toHaveLength(1);
    for (const secret of PRIVATE) expect(ingest.received[0], secret).not.toContain(secret);

    const [event] = ingest.events();
    expect(Object.keys(event).sort()).toEqual(
      ['environment', 'event_id', 'exception', 'level', 'platform', 'release', 'sdk', 'tags', 'timestamp'].sort(),
    );
    expect(event).toMatchObject({ environment: 'production', release: 'abc123', tags: context });
    const [thrown] = event.exception.values;
    expect(thrown.type).toBe('TypeError');
    expect(thrown.stacktrace.frames.length).toBeGreaterThan(0);
    for (const frame of thrown.stacktrace.frames) expect(frame).not.toHaveProperty('vars');
  });

  it('sends only so many a minute', async () => {
    const ingest = await sentry();
    const monitor = createMonitor(ingest.dsn)!;
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    for (let i = 0; i < 15; i++) await monitor.report(new Error('again'), context);
    expect(ingest.received).toHaveLength(10);
  });

  it('never fails or stalls a request when Sentry is down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const silent = await sentry(false);
    for (const dsn of [silent.dsn, 'http://publickey@127.0.0.1:1/1', 'not a dsn']) {
      const before = performance.now();
      await expect(createMonitor(dsn)!.report(new Error('x'), context)).resolves.toBeUndefined();
      expect(performance.now() - before, dsn).toBeLessThan(1900);
    }
  });

  it('answers at once where Vercel can finish the sending afterwards', async () => {
    const ingest = await sentry();
    const tasks: Promise<unknown>[] = [];
    Reflect.set(globalThis, Symbol.for('@vercel/request-context'), {
      get: () => ({ waitUntil: (task: Promise<unknown>) => void tasks.push(task) }),
    });
    await createMonitor(ingest.dsn)!.report(new Error('later'), context);
    expect(ingest.received).toHaveLength(0);
    await Promise.all(tasks);
    expect(ingest.received).toHaveLength(1);
  });

  it('is told of unexpected errors only, with the route pattern', async () => {
    const report = vi.fn(async () => {});
    const contentDir = writeContent({});
    const dbPath = path.join(tempDir(), 'monitored.db');
    let db: Database | undefined;
    const app = await buildApp({
      database: async () => (db = await openTestDatabase(dbPath)),
      config: { contentDir, dbPath, webDist: path.join(contentDir, 'no-web') },
      monitor: { report },
      limits: { exams: { perDay: { limit: 0, seconds: 60 }, inProgress: 0 } },
    });
    try {
      const cookie = await signUp(app);
      for (const [url, status] of [['/api/attempts/nope', 404], ['/api/nope', 404], ['/api/dashboard?x=1', 200]] as const) {
        expect((await app.inject({ url, headers: { cookie } })).statusCode, url).toBe(status);
      }
      expect((await app.inject({ url: '/api/dashboard' })).statusCode).toBe(401);
      expect(report).not.toHaveBeenCalled();

      const error = new Error('Database: gone');
      vi.spyOn(db!, 'batch').mockRejectedValue(error);
      const response = await app.inject({ url: '/api/attempts/secret-id?code=abc', headers: { cookie } });
      expect(response.statusCode).toBe(500);
      expect(report.mock.calls).toEqual([[error, { kind: 'request', method: 'GET', route: '/api/attempts/:id' }]]);
    } finally {
      await app.close();
    }
  });

  it('is told when the hosted server cannot start, without the token', async () => {
    const ingest = await sentry();
    const token = 'secret-turso-token-value';
    const refusing = await listen(
      createServer((request, response) => {
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: `bad credentials: ${request.headers.authorization}` }));
      }),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = hostedHandler({
      APP_PASSWORD: 'correct horse: battery',
      TURSO_DATABASE_URL: `http://${refusing}`,
      TURSO_AUTH_TOKEN: token,
      SENTRY_DSN: ingest.dsn,
    });
    const address = await listen(createServer(handler));
    expect((await fetch(`http://${address}/api/certifications?code=abc`)).status).toBe(503);
    expect(ingest.received).toHaveLength(1);
    expect(ingest.received[0]).not.toContain(token);
    expect(ingest.received[0]).not.toContain('code=abc');
    expect(ingest.events()[0].tags).toEqual({ kind: 'startup' });
  });
});
