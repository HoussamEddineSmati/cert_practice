/** An app with everything round 2 can use set up: mail, both secrets and Google, all faked or local. */
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { SendMailOptions } from 'nodemailer';
import { afterAll, afterEach, expect, vi } from 'vitest';
import { buildApp, type AppOptions } from '../src/app.js';
import type { Database, Row } from '../src/db/database.js';
import type { ErrorContext } from '../src/monitoring.js';
import { openTestDatabase } from './driver.js';
import { cookieFrom, FakeClock, PASSWORD, removeTempDirs, tempDir, writeContent, type Fixture } from './helpers.js';

export const SITE = 'https://practice.example';
export const CRON = 'cron-secret-for-tests-0123456789';
export const KEY = Buffer.alloc(32, 7);
export const MAIL = {
  host: 'smtp.example.com',
  port: 465,
  user: 'sender@example.com',
  password: 'smtp-secret-password',
  from: 'sender@example.com',
};

const CONTEXT = Symbol.for('@vercel/request-context');
const background: Promise<unknown>[] = [];
const open: FastifyInstance[] = [];

export const settle = async (): Promise<void> => {
  while (background.length > 0) await Promise.all(background.splice(0));
};

/** Call once at the top of a test file. */
export function useRound2(): void {
  afterEach(async () => {
    vi.restoreAllMocks();
    await settle();
    Reflect.deleteProperty(globalThis, CONTEXT);
    for (const app of open.splice(0)) await app.close();
  });
  afterAll(removeTempDirs);
}

export interface Setup extends Omit<Partial<AppOptions>, 'config' | 'clock'> {
  /** `local` (the default), `public`, or behind the shared password. */
  mode?: 'local' | 'public' | 'password';
  config?: Partial<AppOptions['config']>;
  fixture?: Fixture;
  dbPath?: string;
  contentDir?: string;
  clock?: FakeClock;
  /** Runs for every message before it counts as sent. */
  send?: (message: SendMailOptions) => void | Promise<void>;
}

export const SHARED = 'correct horse: battery';

export interface Request {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  url: string;
  cookie?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export async function setup({ mode = 'local', config, fixture = {}, send, ...extra }: Setup = {}) {
  Reflect.set(globalThis, CONTEXT, { get: () => ({ waitUntil: (task: Promise<unknown>) => void background.push(task) }) });
  const contentDir = extra.contentDir ?? writeContent(fixture);
  const dbPath = extra.dbPath ?? path.join(tempDir(), 'round2.db');
  const clock = extra.clock ?? new FakeClock();
  const sent: SendMailOptions[] = [];
  const log: string[] = [];
  const reports: { error: Error; context: ErrorContext }[] = [];
  let db!: Database;
  let googleSays: object = {};
  const { contentDir: _content, dbPath: _db, clock: _clock, ...options } = extra;
  const app = await buildApp({
    ...options,
    ...(mode === 'public' ? { publicMode: true } : {}),
    ...(mode === 'password' ? { password: SHARED } : {}),
    database: async () => (db = await openTestDatabase(dbPath)),
    config: {
      contentDir,
      dbPath,
      webDist: path.join(contentDir, 'no-web'),
      publicUrl: mode === 'local' ? null : SITE,
      mail: MAIL,
      twoFactorKey: KEY,
      cronSecret: CRON,
      googleClientId: 'client',
      googleClientSecret: 'secret',
      ...config,
    },
    clock: clock.now,
    logger: { write: (line) => void log.push(line) },
    monitor: { report: async (error, context) => void reports.push({ error: error as Error, context }) },
    mailTransport: {
      sendMail: async (message) => {
        await send?.(message);
        sent.push(message);
      },
    },
    fetch: (async () => Response.json(googleSays)) as unknown as typeof fetch,
  });
  open.push(app);

  const base: Record<string, string> =
    mode === 'local'
      ? { host: '127.0.0.1:4310' }
      : {
          host: 'practice.example',
          origin: SITE,
          ...(mode === 'password' ? { authorization: `Basic ${Buffer.from(`me:${SHARED}`).toString('base64')}` } : {}),
        };

  async function request<T = any>({ method = 'GET', url, cookie, body, headers }: Request) {
    const response = await app.inject({
      method,
      url: `/api${url}`,
      headers: { ...base, ...(cookie ? { cookie } : {}), ...headers },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    const json = response.body !== '' && String(response.headers['content-type']).includes('json');
    return {
      status: response.statusCode,
      body: (json ? response.json() : undefined) as T,
      text: response.body,
      headers: response.headers,
      raw: response,
    };
  }

  /** A signed-up user. The first one of a local server is its administrator. */
  async function join(email: string, userAgent?: string): Promise<string> {
    const response = await request({
      method: 'POST',
      url: '/auth/signup',
      body: { name: email.split('@')[0]!, email, password: PASSWORD },
      headers: userAgent ? { 'user-agent': userAgent } : {},
    });
    expect(response.status, response.text).toBe(201);
    await settle();
    return cookieFrom(response.raw);
  }

  async function login(email: string, userAgent?: string): Promise<string> {
    const response = await request({
      method: 'POST',
      url: '/auth/login',
      body: { email, password: PASSWORD },
      headers: userAgent ? { 'user-agent': userAgent } : {},
    });
    expect(response.status, response.text).toBe(200);
    return cookieFrom(response.raw);
  }

  /** The whole Google round trip; the session cookie it ends with. */
  async function google(person: { sub: string; email: string; hd?: string }): Promise<string> {
    const start = await request({ url: '/auth/google/start' });
    const location = new URL(start.headers.location as string);
    const claims = {
      iss: 'https://accounts.google.com',
      aud: 'client',
      exp: clock.now().getTime() / 1000 + 3600,
      nonce: location.searchParams.get('nonce'),
      email_verified: true,
      name: 'Google Person',
      ...person,
    };
    googleSays = { id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x` };
    const done = await request({
      url: `/auth/google/callback?code=c&state=${location.searchParams.get('state')}`,
      cookie: cookieFrom(start.raw, 'azp_oauth'),
    });
    await settle();
    return cookieFrom(done.raw);
  }

  return {
    app,
    clock,
    contentDir,
    dbPath,
    sent,
    log,
    reports,
    request,
    join,
    login,
    google,
    db: () => db,
    rows: <T = Row>(text: string) => db.all(text) as Promise<T[]>,
    /** Closes this server and starts another on the same data. */
    async restart(changes: Setup = {}) {
      await app.close();
      open.splice(open.indexOf(app), 1);
      return setup({ mode, config, fixture, send, ...extra, contentDir, dbPath, clock, ...changes });
    },
  };
}

export type Server = Awaited<ReturnType<typeof setup>>;
