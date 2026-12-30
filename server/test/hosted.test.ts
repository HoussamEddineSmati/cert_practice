/** Starting on Vercel: what is required, and that the database token stays out of answers and logs. */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LibsqlError, type Client, type ResultSet } from '@libsql/client/http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIGRATIONS } from '../src/db/database.js';
import { loadConfig } from '../src/config.js';
import { libsqlDatabase, openHostedDatabase, tursoSettings } from '../src/db/hosted.js';
import { hostedHandler, vercelHandler } from '../src/hosted.js';

const TOKEN = 'secret-turso-token-value';
const env = {
  APP_PASSWORD: 'correct horse: battery',
  TURSO_DATABASE_URL: 'libsql://example.turso.io',
  TURSO_AUTH_TOKEN: TOKEN,
};

const servers: Server[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) server.close();
});

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A database server that refuses everything and repeats the credentials it was sent. */
const refusing = () =>
  listen(
    createServer((request, response) => {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: `bad credentials: ${request.headers.authorization}` }));
    }),
  );

describe('hosted settings', () => {
  it('refuses to start without the password or the database', () => {
    expect(() => hostedHandler({ ...env, APP_PASSWORD: undefined })).toThrow('APP_PASSWORD');
    expect(() => hostedHandler({ ...env, APP_PASSWORD: 'short' })).toThrow('APP_PASSWORD');
    for (const missing of ['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN']) {
      for (const value of [undefined, '', '  ']) {
        expect(() => hostedHandler({ ...env, [missing]: value }), missing).toThrow('TURSO_DATABASE_URL and TURSO_AUTH_TOKEN');
      }
    }
    expect(tursoSettings(env)).toEqual({ url: env.TURSO_DATABASE_URL, authToken: TOKEN });
  });

  it('answers 503 instead of crashing when the Vercel function is missing a setting', async () => {
    const logged: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => void logged.push(args.join(' ')));
    const address = await listen(createServer(vercelHandler({ ...env, APP_PASSWORD: undefined })));
    const response = await fetch(`${address}/api/certifications`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: 'INTERNAL', message: 'The server is temporarily unavailable' } });
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(await (await fetch(`${address}/api/health`)).json()).toEqual({ ok: false });
    expect(logged.join()).toContain('APP_PASSWORD');
  });

  it('leaves the local server on its own file', () => {
    const local = loadConfig(env);
    expect(local.dbPath).toMatch(/data[\\/]app\.db$/);
    expect(JSON.stringify(local)).not.toContain('turso');
  });
});

describe('a database that cannot be reached', () => {
  it('never puts the token in an error', async () => {
    const url = await refusing();
    const error = await openHostedDatabase({ url, authToken: TOKEN }).then(
      () => null,
      (thrown: Error) => thrown,
    );
    expect(error?.message).toContain('Database: ');
    expect(`${error?.message}\n${error?.stack}\n${JSON.stringify(error)}`).not.toContain(TOKEN);
    expect(error?.cause).toBeUndefined();
  });

  it('says why the connection failed', async () => {
    const closed = createServer();
    const url = await listen(closed);
    await new Promise((resolve) => closed.close(resolve));
    const error = await openHostedDatabase({ url, authToken: TOKEN }).then(
      () => null,
      (thrown: Error) => thrown,
    );
    expect(error?.message).toBe('Database: fetch failed (ECONNREFUSED)');
    expect(error?.cause).toBeUndefined();
  });

  it('keeps the token and the credentials of the address out of that reason', async () => {
    const cause = Object.assign(new Error('refused'), { code: `ENOTFOUND ${TOKEN}` });
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(
      new TypeError(`fetch failed for libsql://someone:pa55word@example.turso.io?authToken=${TOKEN}`, { cause }),
    );
    await expect(openHostedDatabase({ url: env.TURSO_DATABASE_URL, authToken: TOKEN })).rejects.toThrow(
      'Database: fetch failed for libsql://[redacted]@example.turso.io?authToken=[redacted] (ENOTFOUND [redacted])',
    );

    // An address the client itself refuses, quoting it in full.
    const url = (await refusing()).replace('//', '//someone:pa55word@');
    const error = await openHostedDatabase({ url, authToken: TOKEN }).then(
      () => null,
      (thrown: Error) => thrown,
    );
    expect(error?.message).toContain('includes credentials: http://[redacted]@127.0.0.1');
    expect(`${error?.message}\n${error?.stack}`).not.toMatch(new RegExp(`pa55word|someone|${TOKEN}`));
  });

  it('answers 503 without details, logs without the token, and tries again', async () => {
    let requests = 0;
    const url = await refusing();
    servers.at(-1)!.on('request', () => (requests += 1));
    const logged: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => void logged.push(args.join(' ')));
    const address = await listen(createServer(hostedHandler({ ...env, TURSO_DATABASE_URL: url })));

    for (let attempt = 1; attempt <= 2; attempt++) {
      const response = await fetch(`${address}/api/dashboard`);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: { code: 'INTERNAL', message: 'The server is temporarily unavailable' } });
      expect(response.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(response.headers.get('strict-transport-security')).toBe('max-age=15552000');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(requests).toBe(attempt);
    }
    // The health check says only that it is not well.
    const health = await fetch(`${address}/api/health`);
    expect([health.status, await health.json()]).toEqual([503, { ok: false }]);
    expect(logged).toHaveLength(3);
    expect(logged.join('\n')).toContain('could not start: Database: ');
    expect(logged.join('\n')).not.toContain(TOKEN);
  });
});

describe('a database that does not answer', () => {
  it('lets the health check hear of it in about 3 seconds, and goes on starting', async () => {
    const held: ServerResponse[] = [];
    const url = await listen(createServer((_request, response) => void held.push(response)));
    const logged: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => void logged.push(args.join(' ')));
    const address = await listen(createServer(hostedHandler({ ...env, TURSO_DATABASE_URL: url })));

    const before = performance.now();
    const health = await fetch(`${address}/api/health`);
    const took = performance.now() - before;
    expect([health.status, await health.json()]).toEqual([503, { ok: false }]);
    expect(took).toBeGreaterThan(2500);
    expect(took).toBeLessThan(10_000);

    // Anything else waits for the very same start, which the health check did not give up.
    let answered = false;
    const other = fetch(`${address}/api/dashboard`).finally(() => (answered = true));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect([held.length, held[0]!.destroyed, answered, logged.length]).toEqual([1, false, false, 0]);

    held[0]!.writeHead(401).end();
    expect((await other).status).toBe(503);
    // Once for the request that waited and once for the health check that did not.
    expect(logged).toHaveLength(2);
    expect(logged.join('\n')).toContain('could not start: Database: ');
  });
});

describe('a database busy with another writer', () => {
  const result = (rows: object[] = [], columns: string[] = []) => ({ columns, rows, rowsAffected: 1 }) as unknown as ResultSet;
  const busy = () => new Error('SQLITE_BUSY: database is locked');

  /** Time that only passes while somebody waits. */
  function fakeTime() {
    let now = 0;
    const waits: number[] = [];
    return { waits, now: () => now, sleep: async (ms: number) => void (waits.push(ms), (now += ms)) };
  }

  /** A client that is up to date, refuses writes while `refused` says so and notes what it is asked. */
  function client(refused: number | (() => boolean), error = busy) {
    const asked: string[] = [];
    let left = typeof refused === 'number' ? refused : 0;
    const refuse = (what: string) => {
      asked.push(what);
      if (typeof refused === 'number' ? left-- > 0 : refused()) throw error();
    };
    const transaction = () => ({
      execute: async () => (refuse('statement'), result()),
      commit: async () => void asked.push('commit'),
      rollback: async () => void asked.push('rollback'),
      close: () => {},
    });
    const stub = {
      execute: async (statement: unknown) => {
        if (typeof statement === 'string') return result([{ version: MIGRATIONS.length }], ['version']);
        refuse('statement');
        return result();
      },
      transaction: async () => transaction(),
      close: () => {},
    };
    return { asked, client: stub as unknown as Client };
  }

  it('is asked again, and a transaction is run again from the start', async () => {
    const single = client(2);
    expect(await (await libsqlDatabase(single.client)).run('DELETE FROM users')).toBe(1);
    expect(single.asked).toEqual(['statement', 'statement', 'statement']);

    const inside = client(1);
    let runs = 0;
    const db = await libsqlDatabase(inside.client);
    await db.transaction(async () => {
      runs += 1;
      await db.run('DELETE FROM users');
    });
    expect(runs).toBe(2);
    expect(inside.asked).toEqual(['statement', 'rollback', 'statement', 'commit']);
  });

  it.each(['TRANSACTION_TIMEOUT', 'TRANSACTION_BUSY'])('is asked again after %s', async (code) => {
    const once = client(1, () => new LibsqlError('refused by the server', code));
    const db = await libsqlDatabase(once.client, undefined, fakeTime());
    expect(await db.run('DELETE FROM users')).toBe(1);
    expect(once.asked).toEqual(['statement', 'statement']);
  });

  it('is waited for longer than a transaction may hold the write lock', async () => {
    const time = fakeTime();
    const held = client(() => time.now() < 5_000);
    const db = await libsqlDatabase(held.client, undefined, time);
    expect(await db.run('DELETE FROM users')).toBe(1);
    expect(time.now()).toBeGreaterThanOrEqual(5_000);
    expect(time.now()).toBeLessThan(7_000);
  });

  it('is given up on in the end, and no other error is retried', async () => {
    const time = fakeTime();
    const always = client(Infinity);
    await expect((await libsqlDatabase(always.client, undefined, time)).run('DELETE FROM users')).rejects.toThrow('SQLITE_BUSY');
    // Until the deadline and no further, never waiting long between two attempts.
    expect(time.now()).toBeCloseTo(7_000);
    expect(Math.max(...time.waits)).toBeLessThanOrEqual(960);
    expect(always.asked).toHaveLength(time.waits.length + 1);
    expect(time.waits.length).toBeLessThan(30);

    const broken = client(0);
    broken.client.execute = (async (statement: unknown) => {
      if (typeof statement === 'string') return result([{ version: MIGRATIONS.length }], ['version']);
      broken.asked.push('statement');
      throw new Error('network gone');
    }) as Client['execute'];
    await expect((await libsqlDatabase(broken.client)).run('DELETE FROM users')).rejects.toThrow('Database: network gone');
    expect(broken.asked).toHaveLength(1);
  });
});
