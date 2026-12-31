/** Public mode: the two steps that open a hosted site, and what an open one still refuses. */
import { createServer, request as httpRequest, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppOptions } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { isLoopback } from '../src/domain/address.js';
import { hostedHandler, vercelHandler } from '../src/hosted.js';
import { databaseFor, openTestDatabase } from './driver.js';
import { config, cookieFrom, EXAM, many, PASSWORD, removeTempDirs, tempDir, writeContent, writeJson } from './helpers.js';

// The hosted entry point runs as it is; only the database it would reach over the network is a local one.
const hostedFiles = vi.hoisted(() => ({ dbPath: '', opened: [] as { close(): Promise<void> }[] }));
vi.mock('../src/db/hosted.js', async (original) => ({
  ...(await original<typeof import('../src/db/hosted.js')>()),
  openHostedDatabase: async () => {
    const db = await (await import('./driver.js')).openTestDatabase(hostedFiles.dbPath);
    hostedFiles.opened.push(db);
    return db;
  },
}));

const SITE = 'https://practice.example';
const HOST = 'practice.example';
const SHARED = 'correct horse: battery';
const basic = `Basic ${Buffer.from(`me:${SHARED}`).toString('base64')}`;
const env = { TURSO_DATABASE_URL: 'libsql://example.turso.io', TURSO_AUTH_TOKEN: 'token' };
const open = { PUBLIC_MODE: 'on', PUBLIC_URL: SITE };

const apps: FastifyInstance[] = [];
const servers: Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  for (const app of apps.splice(0)) await app.close();
  // The hosted entry point keeps its app for as long as the function lives.
  for (const db of hostedFiles.opened.splice(0)) await db.close();
});
afterAll(removeTempDirs);

async function listen(server: Server): Promise<number> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** A request with exactly this path and Host, neither of which `fetch` would leave alone. */
const ask = (port: number, target: string, headers: Record<string, string> = { host: HOST }, method = 'GET') =>
  new Promise<Answer>((resolve, reject) => {
    const sent = httpRequest({ host: '127.0.0.1', port, path: target, method, headers }, (response) => {
      let body = '';
      response.on('data', (chunk) => (body += String(chunk)));
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body }));
    });
    sent.on('error', reject);
    sent.end();
  });

async function start(extra: Partial<AppOptions> = {}) {
  const contentDir = writeContent({ questions: many(1, 10), samples: { [EXAM]: ['ai-200-g001'] } });
  writeJson(contentDir, 'web/index.html', '<!--meta--><title>Default</title><!--/meta--><h1>shell</h1>');
  writeJson(contentDir, 'web/asset.js', 'const a = 1;');
  const dbPath = path.join(tempDir(), 'public.db');
  const app = await buildApp({
    publicMode: true,
    ...databaseFor(dbPath),
    ...extra,
    config: { contentDir, dbPath, webDist: path.join(contentDir, 'web'), publicUrl: SITE, ...extra.config },
  });
  apps.push(app);
  return app;
}

const signup = (app: FastifyInstance, headers: Record<string, string>, email = 'first@example.com') =>
  app.inject({ method: 'POST', url: '/api/auth/signup', headers, payload: { name: 'A', email, password: PASSWORD } });
const sameOrigin = { host: HOST, origin: SITE };

describe('starting a hosted server', () => {
  const start503 = async (variables: NodeJS.ProcessEnv) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const port = await listen(createServer(vercelHandler({ ...env, ...variables })));
    return (await ask(port, '/api/certifications')).status;
  };

  it('needs a password, or PUBLIC_MODE=on with no password', async () => {
    for (const variables of [
      {},
      { APP_PASSWORD: '' },
      { PUBLIC_URL: SITE },
      { PUBLIC_URL: SITE, PUBLIC_MODE: 'off' },
      { PUBLIC_URL: SITE, PUBLIC_MODE: 'true' },
      { PUBLIC_URL: SITE, PUBLIC_MODE: '1' },
    ]) {
      expect(() => hostedHandler({ ...env, ...variables }), JSON.stringify(variables)).toThrow('APP_PASSWORD');
      expect(await start503(variables), JSON.stringify(variables)).toBe(503);
    }
  });

  it('keeps a password that is set in force, so that it still has to be long enough', () => {
    for (const APP_PASSWORD of ['short', ' ', 'elevenchars']) {
      expect(() => hostedHandler({ ...env, ...open, APP_PASSWORD }), APP_PASSWORD).toThrow('APP_PASSWORD');
    }
    // With a password, public mode asks for nothing.
    expect(() => hostedHandler({ ...env, PUBLIC_MODE: 'on', APP_PASSWORD: SHARED })).not.toThrow();
  });

  it('opens only for an https PUBLIC_URL that is not this computer', async () => {
    const refused = [
      undefined,
      '',
      'http://practice.example',
      'https://localhost',
      'https://localhost.',
      'https://app.localhost:3000',
      'https://127.0.0.1',
      'https://127.1',
      'https://[::1]',
      'https://0.0.0.0',
    ];
    for (const PUBLIC_URL of refused) {
      expect(() => hostedHandler({ ...env, PUBLIC_MODE: 'on', PUBLIC_URL }), String(PUBLIC_URL)).toThrow('PUBLIC_URL');
    }
    expect(await start503({ PUBLIC_MODE: 'on', PUBLIC_URL: 'http://practice.example' })).toBe(503);
    expect(() => hostedHandler({ ...env, PUBLIC_MODE: ' ON ', PUBLIC_URL: SITE })).not.toThrow();
    expect(['practice.example', 'localhost.example', '128.0.0.1'].some(isLoopback)).toBe(false);
  });

  it('is open or closed accordingly, all the way through', async () => {
    const contentDir = writeContent({ questions: many(1, 3) });
    const run = async (variables: NodeJS.ProcessEnv) => {
      hostedFiles.dbPath = path.join(tempDir(), 'hosted.db');
      // The hosted entry point logs to standard output.
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      return listen(createServer(hostedHandler({ ...env, ...variables, CONTENT_DIR: contentDir })));
    };

    const opened = await run({ PUBLIC_MODE: 'on', PUBLIC_URL: SITE });
    expect((await ask(opened, '/api/certifications')).status).toBe(200);
    expect((await ask(opened, '/api/certifications', { host: 'evil.example' })).status).toBe(403);

    // The password wins over PUBLIC_MODE: any host again, and nothing without it.
    const closed = await run({ PUBLIC_MODE: 'on', PUBLIC_URL: SITE, APP_PASSWORD: SHARED });
    expect((await ask(closed, '/api/certifications')).status).toBe(401);
    expect((await ask(closed, '/api/certifications', { host: 'other.example', authorization: basic })).status).toBe(200);
    expect((await ask(closed, '/', { host: 'other.example' })).status).toBe(401);
  });

  it('leaves the local server as it is, whatever PUBLIC_MODE says', async () => {
    const local = loadConfig({ PUBLIC_MODE: 'on', PUBLIC_URL: SITE });
    expect(local).not.toHaveProperty('publicMode');
    const app = await start({ publicMode: false, config: { publicUrl: local.publicUrl } as AppOptions['config'] });
    expect((await app.inject({ url: '/api/certifications', headers: { host: HOST } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/certifications', headers: { host: 'localhost' } })).statusCode).toBe(200);
  });

  it('cannot be built public without its address, and prefers a password given with it', async () => {
    await expect(start({ config: { publicUrl: null } as AppOptions['config'] })).rejects.toThrow('PUBLIC_URL');
    const app = await start({ password: SHARED });
    expect((await app.inject({ url: '/api/certifications', headers: { host: HOST } })).statusCode).toBe(401);
    const elsewhere = { host: 'other.example', authorization: basic };
    expect((await app.inject({ url: '/api/certifications', headers: elsewhere })).statusCode).toBe(200);
  });
});

describe('a public server', () => {
  async function listening() {
    const app = await start();
    await app.ready();
    const port = await listen(createServer((request, response) => app.server.emit('request', request, response)));
    return { app, port };
  }

  it('serves its own host, however that is spelled', async () => {
    const { port } = await listening();
    for (const host of [HOST, 'PRACTICE.example', `${HOST}:443`]) {
      expect((await ask(port, '/', { host })).status, host).toBe(200);
      expect((await ask(port, '/api/certifications', { host })).status, host).toBe(200);
    }
  });

  it('sends a page asked for elsewhere to the same path on PUBLIC_URL', async () => {
    const { port } = await listening();
    const others = ['evil.example', `${HOST}.`, `${HOST}:8443`, `www.${HOST}`, `evil@${HOST}`, `${HOST}/x`, 'localhost'];
    for (const host of others) {
      for (const method of ['GET', 'HEAD']) {
        const response = await ask(port, '/certifications/AI-200?x=1&y=%2F', { host }, method);
        expect([response.status, response.headers.location], host).toEqual([308, `${SITE}/certifications/AI-200?x=1&y=%2F`]);
        // Kept by no browser, so that a change of address can be taken back.
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.headers['content-security-policy']).toContain("default-src 'self'");
      }
    }
    for (const target of ['/', '/asset.js', '/robots.txt', '/sample', '/nope']) {
      expect((await ask(port, target, { host: 'evil.example' })).headers.location, target).toBe(`${SITE}${target}`);
    }
  });

  it('never redirects anywhere else', async () => {
    const { port } = await listening();
    const targets = [
      '//evil.example',
      '//evil.example/x',
      '///evil.example',
      '/\\evil.example',
      '/\\/evil.example',
      '/%2F%2Fevil.example',
      '/%5Cevil.example',
      '/..//evil.example',
      '/%2e%2e//evil.example',
      '/@evil.example',
      '/?next=https://evil.example',
    ];
    for (const target of targets) {
      const response = await ask(port, target, { host: 'evil.example' });
      if (response.status === 308) expect(new URL(response.headers.location as string).origin, target).toBe(SITE);
      else expect(response.headers.location, target).toBeUndefined();
    }
    // An absolute address as the request target, which `http.request` would not send.
    const raw = await new Promise<string>((resolve) => {
      const socket = connect(port, '127.0.0.1', () =>
        socket.write('GET http://evil.example/x HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n'),
      );
      let received = '';
      socket.on('data', (chunk) => (received += String(chunk)));
      socket.on('close', () => resolve(received));
    });
    expect(raw).not.toMatch(/^location:/im);
    expect(raw).toMatch(/^HTTP\/1\.1 403/);
  });

  it('refuses the API, and changes, on every other host', async () => {
    const { port } = await listening();
    for (const target of ['/api/certifications', '/API/certifications', '/%61pi/certifications', '/api/auth/session', '/api/nope']) {
      const response = await ask(port, target, { host: 'evil.example' });
      expect([response.status, JSON.parse(response.body || '{}').error?.code], target).toEqual([403, 'FORBIDDEN']);
    }
    expect((await ask(port, '/', { host: 'evil.example' }, 'POST')).status).toBe(403);
    expect((await ask(port, '/api/auth/signup', { host: 'evil.example', origin: SITE }, 'POST')).status).toBe(403);
  });

  it('answers the health check on any host', async () => {
    const { port } = await listening();
    for (const host of [HOST, 'evil.example', '10.0.0.1:3000']) {
      for (const method of ['GET', 'HEAD']) {
        expect((await ask(port, '/api/health', { host }, method)).status, host).toBe(200);
      }
    }
    expect(JSON.parse((await ask(port, '/api/health', { host: 'evil.example' })).body)).toEqual({ ok: true });
  });

  it('accepts a change only from the origin of PUBLIC_URL', async () => {
    const app = await start();
    const others = [undefined, 'null', 'https://evil.example', 'http://practice.example', `${SITE}.evil.example`, `${SITE}:8443`];
    for (const origin of others) {
      const response = await signup(app, { host: HOST, ...(origin === undefined ? {} : { origin }) });
      expect([response.statusCode, response.json().error.code], String(origin)).toEqual([403, 'FORBIDDEN']);
    }
    expect((await signup(app, sameOrigin)).statusCode).toBe(201);
    // Reading needs no such header.
    expect((await app.inject({ url: '/api/certifications', headers: { host: HOST } })).statusCode).toBe(200);
  });

  it('makes nobody an administrator for being first, and only sets Secure cookies', async () => {
    const app = await start({ config: { publicUrl: SITE, adminEmails: ['first@example.com'] } as AppOptions['config'] });
    const response = await signup(app, sameOrigin);
    expect(response.json().user.isAdmin).toBe(false);
    expect(String(response.headers['set-cookie'])).toContain('; HttpOnly; SameSite=Lax; Secure');
    const headers = { host: HOST, cookie: cookieFrom(response) };
    expect((await app.inject({ url: '/api/admin/summary', headers })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/attempts', headers: { host: HOST } })).statusCode).toBe(401);
  });

  it('has the limits of a hosted server, counted by the address Vercel gives', async () => {
    const app = await start({
      limits: { signups: [{ limit: 1, seconds: 60 }], exams: { perDay: { limit: 1, seconds: 60 }, inProgress: 5 } },
    });
    const from = (address: string) => ({ ...sameOrigin, 'x-vercel-forwarded-for': address });
    const first = await signup(app, from('203.0.113.1'), 'a@example.com');
    expect((await signup(app, from('203.0.113.1'), 'b@example.com')).statusCode).toBe(429);
    expect((await signup(app, from('198.51.100.2'), 'b@example.com')).statusCode).toBe(201);
    const begin = () =>
      app.inject({ method: 'POST', url: '/api/attempts', headers: { ...sameOrigin, cookie: cookieFrom(first) }, payload: config() });
    expect((await begin()).statusCode).toBe(201);
    expect((await begin()).json().error.code).toBe('EXAM_LIMIT');
  });

  it('lets search engines in only with the switch', async () => {
    const robots = async (searchIndexing: boolean) => {
      const app = await start({ config: { publicUrl: SITE, searchIndexing } as AppOptions['config'] });
      return app.inject({ url: '/robots.txt', headers: { host: HOST } });
    };
    expect((await robots(false)).body).toBe('User-agent: *\nDisallow: /\n');
    const on = await robots(true);
    expect(on.body).toContain(`Sitemap: ${SITE}/sitemap.xml`);
    expect(on.headers['x-robots-tag']).toBeUndefined();
  });

  it('titles the account pages and lists none of them', async () => {
    const app = await start({ config: { publicUrl: SITE, searchIndexing: true } as AppOptions['config'] });
    for (const [url, title] of [
      ['/forgot-password', 'Forgot password'],
      ['/reset-password', 'Reset password'],
      ['/verify-email/', 'Verify email'],
      ['/account', 'Account'],
    ] as const) {
      const response = await app.inject({ url, headers: { host: HOST } });
      expect(response.statusCode, url).toBe(200);
      expect(response.body, url).toContain(`<title>${title} | ChampionCert</title>`);
      expect(response.body, url).not.toContain('rel="canonical"');
      expect(response.headers['x-robots-tag'], url).toBe('noindex');
    }
  });

  it('keeps working on a database it opened before', async () => {
    const dbPath = path.join(tempDir(), 'again.db');
    const first = await start({ database: () => openTestDatabase(dbPath) });
    expect((await signup(first, sameOrigin)).statusCode).toBe(201);
    const second = await start({ database: () => openTestDatabase(dbPath) });
    expect((await signup(second, sameOrigin)).statusCode).toBe(409);
  });
});
