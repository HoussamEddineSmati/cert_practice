/** The headers on every response, and the health check. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppOptions } from '../src/app.js';
import type { Database } from '../src/db/database.js';
import { ingestOrigin, inlineScriptHashes } from '../src/security.js';
import { healthCheck } from '../src/services/health.js';
import { openTestDatabase } from './driver.js';
import { FakeClock, removeTempDirs, signUp, tempDir, writeContent, writeJson } from './helpers.js';

const SHARED = 'correct horse: battery';
const hostedHeaders = { host: 'trial.example', authorization: `Basic ${Buffer.from(`me:${SHARED}`).toString('base64')}` };
const SCRIPT = `\n  document.documentElement.setAttribute('data-theme', 'dark');\n`;
const hashOf = (code: string) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`;
/** Written with Windows line ends, which a browser turns into LF before hashing. */
const PAGE = `<!doctype html>\n<head><script>${SCRIPT}</script><script type="module" src="/assets/a.js"></script></head>`.replaceAll(
  '\n',
  '\r\n',
);

const open: FastifyInstance[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const app of open.splice(0)) await app.close();
});
afterAll(removeTempDirs);

async function start(extra: Partial<AppOptions> = {}, settings: Partial<AppOptions['config']> = {}) {
  const contentDir = writeContent({});
  writeJson(contentDir, 'web/index.html', PAGE);
  writeJson(contentDir, 'web/favicon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const dbPath = path.join(tempDir(), 'security.db');
  const clock = new FakeClock();
  let db: Database | undefined;
  const app = await buildApp({
    ...extra,
    database: async () => (db = await openTestDatabase(dbPath)),
    config: { contentDir, dbPath, webDist: path.join(contentDir, 'web'), ...settings },
    clock: clock.now,
  });
  open.push(app);
  return { app, clock, db: db! };
}

const policy = (connectSrc = "'self'") =>
  [
    "default-src 'self'",
    `script-src 'self' ${hashOf(SCRIPT)}`,
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connectSrc}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join('; ');

function expectSecure(headers: Record<string, unknown>, label: string) {
  expect(headers['content-security-policy'], label).toBe(policy());
  expect(headers['referrer-policy'], label).toBe('strict-origin-when-cross-origin');
  expect(headers['permissions-policy'], label).toContain('camera=()');
  expect(headers['x-content-type-options'], label).toBe('nosniff');
  expect(headers['x-frame-options'], label).toBe('DENY');
}

describe('security headers', () => {
  it('come with pages, files, API answers and errors', async () => {
    const { app, db } = await start();
    const cookie = await signUp(app);
    const huge = { method: 'POST' as const, url: '/api/auth/login', payload: { email: 'x'.repeat(70_000) } };
    const requests = [
      { url: '/', status: 200 },
      { url: '/some/route', status: 200 },
      { url: '/favicon.svg', status: 200 },
      { url: '/missing.js', status: 404 },
      { url: '/api/certifications', status: 200 },
      { url: '/api/health', status: 200 },
      { url: '/api/dashboard', status: 401 },
      { url: '/api/nope', status: 401 },
      { url: '/api/auth/google/start', status: 404 },
      { url: '/%', status: 400 },
      { url: '/', headers: { host: 'evil.example' }, status: 403 },
      { ...huge, status: 413 },
    ];
    for (const { status, ...request } of requests) {
      const response = await app.inject(request);
      expect(response.statusCode, request.url).toBe(status);
      expectSecure(response.headers, `${request.url} ${status}`);
      expect(response.headers['strict-transport-security']).toBeUndefined();
    }
    vi.spyOn(db, 'all').mockRejectedValue(new Error('Database: gone'));
    const broken = await app.inject({ url: '/api/dashboard', headers: { cookie } });
    expect(broken.statusCode).toBe(500);
    expectSecure(broken.headers, '500');
    expect(broken.headers['cache-control']).toBe('no-store');
  });

  it('include HSTS when hosted only, also before the password', async () => {
    const { app } = await start({ password: SHARED });
    for (const headers of [hostedHeaders, { host: 'trial.example' }]) {
      const response = await app.inject({ url: '/', headers });
      expectSecure(response.headers, String(response.statusCode));
      expect(response.headers['strict-transport-security']).toBe('max-age=15552000');
    }
  });

  it('come with the answer to a request too broken to parse', async () => {
    const { app } = await start();
    await app.listen({ host: '127.0.0.1', port: 0 });
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = connect((app.server.address() as AddressInfo).port, '127.0.0.1', () => socket.write('nonsense\r\n\r\n'));
      let text = '';
      socket.on('data', (chunk) => (text += String(chunk)));
      socket.on('end', () => resolve(text));
      socket.on('error', reject);
    });
    expect(reply).toMatch(/^HTTP\/1\.1 400 /);
    expect(reply).toContain(`content-security-policy: ${policy()}\r\n`);
  });

  it('allow the Sentry ingest origin, and nothing else of the DSN', async () => {
    const dsn = 'https://publickey@o1.ingest.example.io/42';
    const { app } = await start({}, { sentryDsn: dsn });
    const response = await app.inject({ url: '/' });
    expect(response.headers['content-security-policy']).toBe(policy("'self' https://o1.ingest.example.io"));
    for (const bad of [null, '', 'not a dsn', 'javascript:alert(1)']) expect(ingestOrigin(bad), String(bad)).toBeNull();
  });

  it('allow exactly the inline theme script of the real page', () => {
    const html = readFileSync(fileURLToPath(new URL('../../web/index.html', import.meta.url)), 'utf8');
    const inline = [...html.replaceAll('\r\n', '\n').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => hashOf(m[1]!));
    expect(inline).toHaveLength(1);
    expect(inlineScriptHashes(html)).toEqual(inline);
    expect(inlineScriptHashes(html.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'))).toEqual(inline);
  });
});

describe('the health check', () => {
  const health = async (app: FastifyInstance, cookie = '') => {
    const response = await app.inject({ url: '/api/health', headers: cookie ? { cookie } : {} });
    return [response.statusCode, response.json()];
  };

  it('answers 503 and nothing more when the database does not', async () => {
    const { app, clock, db } = await start();
    const cookie = await signUp(app);
    expect(await health(app)).toEqual([200, { ok: true }]);
    const fails = () => Promise.reject(new Error('Database: secret detail'));
    const all = vi.spyOn(db, 'all').mockImplementation(fails);
    clock.advance(5);
    // Also with a session cookie, which would otherwise be looked up first.
    expect(await health(app, cookie)).toEqual([503, { ok: false }]);
    all.mockRestore();
    expect(await health(app)).toEqual([503, { ok: false }]);
    clock.advance(5);
    expect(await health(app)).toEqual([200, { ok: true }]);
  });

  it('asks the database once, however many callers, until the answer is stale', async () => {
    const { app, clock, db } = await start();
    const get = vi.spyOn(db, 'get');
    const many = () => Promise.all(Array.from({ length: 20 }, () => health(app)));
    expect(new Set((await many()).map(([status]) => status))).toEqual(new Set([200]));
    clock.advance(4);
    await many();
    expect(get).toHaveBeenCalledTimes(1);
    clock.advance(1);
    await many();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('gives up on a query that does not come back, and does not send another after it', async () => {
    const clock = new FakeClock();
    let answer!: () => void;
    const probe = vi.fn(() => new Promise<void>((resolve) => (answer = resolve)));
    const healthy = healthCheck(probe, clock.now, { timeoutMs: 20 });
    expect(await Promise.all([healthy(), healthy()])).toEqual([false, false]);
    clock.advance(5);
    expect(await healthy()).toBe(false);
    expect(probe).toHaveBeenCalledTimes(1);
    clock.advance(5);
    const late = healthy();
    setTimeout(() => answer(), 1);
    expect(await late).toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('waits about three seconds by default', async () => {
    vi.useFakeTimers();
    try {
      let result: boolean | undefined;
      void healthCheck(() => new Promise(() => {}), new FakeClock().now)().then((ok) => (result = ok));
      await vi.advanceTimersByTimeAsync(2999);
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(result).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
