/** "Sign in with Google", against a stand-in for Google's token endpoint. */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AuthState } from '../../shared/contract.js';
import { buildApp, type AppOptions } from '../src/app.js';
import { safeNext } from '../src/domain/account.js';
import { cookieFrom, FakeClock, PASSWORD, removeTempDirs, signUp, tempDir, writeContent } from './helpers.js';

const CLIENT_ID = 'client-id.apps.googleusercontent.com';
const CLIENT_SECRET = 'the-client-secret';
const LOCAL = { host: '127.0.0.1:4310' };

const open: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of open.splice(0)) await app.close();
});
afterAll(removeTempDirs);

interface Person {
  sub: string;
  email: string;
  name?: string;
  email_verified?: unknown;
}
const ada: Person = { sub: '1001', email: 'Ada@Example.com', name: 'Ada Lovelace', email_verified: true };

interface Flow {
  cookie: string;
  state: string;
  nonce: string;
  challenge: string;
  location: URL;
}

async function setup(extra: Partial<AppOptions> = {}) {
  const contentDir = writeContent({});
  const dbPath = path.join(tempDir(), 'google.db');
  const clock = new FakeClock();
  const log: string[] = [];
  const exchanges: { url: string; body: URLSearchParams; signal: unknown }[] = [];
  /** What the next token request answers. */
  let reply: () => Promise<Response> = async () => new Response('{}', { status: 400 });

  const app = await buildApp({
    ...extra,
    config: {
      contentDir,
      dbPath,
      webDist: path.join(contentDir, 'no-web'),
      googleClientId: CLIENT_ID,
      googleClientSecret: CLIENT_SECRET,
      ...extra.config,
    },
    clock: clock.now,
    logger: { write: (line) => void log.push(line) },
    fetch: (async (url: string, init: RequestInit) => {
      exchanges.push({ url, body: new URLSearchParams(String(init.body)), signal: init.signal });
      return reply();
    }) as unknown as typeof fetch,
  });
  open.push(app);

  const get = (url: string, cookie = '', headers: Record<string, string> = LOCAL) =>
    app.inject({ url: `/api${url}`, headers: { ...headers, ...(cookie && { cookie }) } });

  async function begin(next?: string): Promise<Flow> {
    const response = await get(`/auth/google/start${next === undefined ? '' : `?next=${encodeURIComponent(next)}`}`);
    expect(response.statusCode).toBe(302);
    const location = new URL(response.headers.location as string);
    return {
      cookie: cookieFrom(response, 'azp_oauth'),
      state: location.searchParams.get('state')!,
      nonce: location.searchParams.get('nonce')!,
      challenge: location.searchParams.get('code_challenge')!,
      location,
    };
  }

  /** Makes the token endpoint vouch for `person` in the flow. */
  function google(flow: Flow, person: Person, claims: Record<string, unknown> = {}): void {
    const payload = {
      iss: 'https://accounts.google.com',
      aud: CLIENT_ID,
      exp: clock.now().getTime() / 1000 + 3600,
      nonce: flow.nonce,
      ...person,
      ...claims,
    };
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    reply = async () => Response.json({ id_token: `${encode({ alg: 'RS256' })}.${encode(payload)}.signature` });
  }

  const callback = (flow: Flow, query = `code=the-secret-code&state=${flow.state}`, cookie = flow.cookie) =>
    get(`/auth/google/callback?${query}`, cookie);

  /** The whole round trip. */
  async function signIn(person: Person, next?: string) {
    const flow = await begin(next);
    google(flow, person);
    return callback(flow);
  }

  const user = async (cookie: string) => ((await get('/auth/session', cookie)).json() as AuthState).user;
  const rows = (sql: string) => {
    const db = new DatabaseSync(dbPath);
    try {
      return db.prepare(sql).all() as Record<string, unknown>[];
    } finally {
      db.close();
    }
  };
  const fail = (error: () => Promise<Response>) => {
    reply = error;
  };

  return { app, clock, dbPath, log, exchanges, get, begin, google, callback, signIn, user, rows, fail };
}

const failure = (error: string, next = '/dashboard') => `/login?${new URLSearchParams({ error, next })}`;
const login = (app: FastifyInstance, email: string, cookie = '', password = PASSWORD) =>
  app.inject({ method: 'POST', url: '/api/auth/login', headers: { ...(cookie && { cookie }) }, payload: { email, password } });

describe('signing in with Google', () => {
  it('runs the code flow with PKCE, state and nonce', async () => {
    const g = await setup();
    expect((await g.get('/auth/session')).json()).toEqual({ user: null, googleEnabled: true });
    const flow = await g.begin('/exam/abc?x=1');
    expect(flow.location.origin + flow.location.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(flow.location.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: 'http://127.0.0.1:4310/api/auth/google/callback',
      response_type: 'code',
      scope: 'openid email profile',
      code_challenge_method: 'S256',
    });
    expect(flow.location.href).not.toContain(CLIENT_SECRET);

    g.google(flow, ada);
    const response = await g.callback(flow);
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/exam/abc?x=1');
    expect(g.rows('SELECT * FROM oauth_flows')).toEqual([]);
    const cookies = response.headers['set-cookie'] as string[];
    expect(cookies).toContain('azp_oauth=; Max-Age=0; Path=/api/auth; HttpOnly; SameSite=Lax');

    const [exchange] = g.exchanges;
    expect(exchange!.url).toBe('https://oauth2.googleapis.com/token');
    expect(exchange!.signal).toBeInstanceOf(AbortSignal);
    expect(Object.fromEntries(exchange!.body)).toMatchObject({
      grant_type: 'authorization_code',
      code: 'the-secret-code',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      redirect_uri: 'http://127.0.0.1:4310/api/auth/google/callback',
    });
    expect(createHash('sha256').update(exchange!.body.get('code_verifier')!).digest('base64url')).toBe(flow.challenge);

    expect(await g.user(cookieFrom(response))).toEqual({
      id: expect.any(String),
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      isAdmin: true, // the first local account
      hasPassword: false,
      hasGoogle: true,
    });
    // Nothing secret reaches the log.
    const log = g.log.join('');
    expect(log).toContain('/api/auth/google/callback?code=[redacted]&state=[redacted]');
    for (const secret of ['the-secret-code', flow.state, flow.nonce, CLIENT_SECRET, cookieFrom(response).split('=')[1]!]) {
      expect(log).not.toContain(secret);
    }
  });

  it('finds a returning user by Google id, whatever the address now says', async () => {
    const g = await setup();
    const first = await g.user(cookieFrom(await g.signIn(ada)));
    const again = await g.user(cookieFrom(await g.signIn({ ...ada, email: 'new@example.com', name: 'Other' })));
    expect(again).toEqual(first);
    expect(g.rows('SELECT * FROM users')).toHaveLength(1);
  });

  it('cannot sign a Google-only account in with a password, and does not say why', async () => {
    const g = await setup();
    await g.signIn(ada);
    const response = await login(g.app, 'ada@example.com');
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual((await login(g.app, 'nobody@example.com')).json());
    const signup = await g.app.inject({
      method: 'POST',
      url: '/api/auth/signup',
      payload: { name: 'A', email: 'ada@example.com', password: PASSWORD },
    });
    expect(signup.statusCode).toBe(409);
  });

  it('gives a new account a name when Google sends none', async () => {
    const g = await setup();
    const response = await g.signIn({ sub: '7', email: 'quiet@example.com', email_verified: 'true' });
    expect((await g.user(cookieFrom(response)))!.name).toBe('quiet');
  });

  it('works once, in the browser that started it, within 10 minutes', async () => {
    const g = await setup();
    const flow = await g.begin('/admin');
    g.google(flow, ada);
    const rejected = async (response: Awaited<ReturnType<typeof g.callback>>) => {
      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe(failure('google_failed'));
      expect(String(response.headers['set-cookie'])).not.toContain('azp_session');
    };
    await rejected(await g.callback(flow, 'code=c&state=wrong'));
    await rejected(await g.callback(flow, 'code=c'));
    await rejected(await g.callback(flow, `code=c&state=${flow.state}`, ''));
    await rejected(await g.callback(flow, `code=c&state=${flow.state}`, (await g.begin()).cookie));
    expect(g.exchanges).toHaveLength(0);

    expect((await g.callback(flow)).headers.location).toBe('/admin');
    await rejected(await g.callback(flow)); // replay
    expect(g.exchanges).toHaveLength(1);

    const stale = await g.begin();
    g.clock.advance(10 * 60);
    g.google(stale, ada);
    await rejected(await g.callback(stale));
  });

  it('refuses claims that do not fit', async () => {
    const g = await setup();
    const bad: [string, Record<string, unknown>][] = [
      ['google_failed', { nonce: 'another' }],
      ['google_failed', { aud: 'another-client' }],
      ['google_failed', { iss: 'https://evil.example' }],
      ['google_failed', { exp: g.clock.now().getTime() / 1000 }],
      ['google_failed', { sub: '' }],
      ['google_unverified', { email_verified: false }],
      ['google_unverified', { email_verified: undefined }],
    ];
    for (const [error, claims] of bad) {
      const flow = await g.begin('/admin');
      g.google(flow, ada, claims);
      const response = await g.callback(flow);
      expect(response.headers.location, JSON.stringify(claims)).toBe(failure(error, '/admin'));
    }
    expect(g.rows('SELECT * FROM users')).toEqual([]);
    expect(g.rows('SELECT * FROM user_sessions')).toEqual([]);
  });

  it('comes back to the login page when cancelled or when Google fails', async () => {
    const g = await setup();
    const cancelled = await g.begin('/admin');
    const response = await g.callback(cancelled, `error=access_denied&state=${cancelled.state}`);
    expect(response.headers.location).toBe(failure('google_cancelled', '/admin'));

    const other = await g.begin();
    expect((await g.callback(other, `error=server_error&state=${other.state}`)).headers.location).toBe(failure('google_failed'));
    expect(g.exchanges).toHaveLength(0);

    for (const answer of [
      async () => new Response('{"error":"invalid_grant"}', { status: 400 }),
      async () => new Response('not json'),
      async () => Response.json({ id_token: 'garbage' }),
      async () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
    ]) {
      const flow = await g.begin();
      g.fail(answer);
      expect((await g.callback(flow)).headers.location).toBe(failure('google_failed'));
    }
    expect(g.log.join('')).toContain('token exchange failed (TimeoutError)');
  });

  it('only returns to a path on this site', async () => {
    const g = await setup();
    for (const next of ['//evil.example', '/\\evil.example', 'https://evil.example', 'evil', '/a\r\nSet-Cookie: x=1', '/\t/evil', '']) {
      expect((await g.signIn(ada, next)).headers.location, JSON.stringify(next)).toBe('/dashboard');
    }
    expect((await g.signIn(ada, '/exam/é x')).headers.location).toBe('/exam/%C3%A9%20x');
    expect(safeNext(['/a'])).toBe('/dashboard');
    expect(safeNext('/a/\ud800')).toBe('/dashboard');
    expect(safeNext('/results?id=1#top')).toBe('/results?id=1#top');

    // Dot segments that collapse into a path starting with two slashes.
    for (const next of ['/..//evil.example', '/.//evil.example', '/a/..//evil.example', '/%2e%2E//evil.example', '/a/%2e/../..//evil.example']) {
      expect(safeNext(next), next).toBe('/dashboard');
    }
    expect((await g.signIn(ada, '/..//evil.example')).headers.location).toBe('/dashboard');
    for (const next of ['/a/../results', '/results/.', '/results?from=/..//x', '/results#/..//x']) {
      expect(safeNext(next), next).toBe(next);
    }
  });

  it('moves to the public host before starting, so the cookie is on the right one', async () => {
    const g = await setup();
    const response = await g.get('/auth/google/start?next=/admin', '', { host: 'localhost:4310' });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('http://127.0.0.1:4310/api/auth/google/start?next=%2Fadmin');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(g.rows('SELECT * FROM oauth_flows')).toEqual([]);
  });

  it('uses PUBLIC_URL for the redirect address', async () => {
    const g = await setup({ config: { publicUrl: 'http://127.0.0.1:5310' } as AppOptions['config'] });
    const response = await g.get('/auth/google/start', '', { host: '127.0.0.1:5310' });
    const location = new URL(response.headers.location as string);
    expect(location.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:5310/api/auth/google/callback');
  });
});

describe('an address that already has a password account', () => {
  async function collision() {
    const g = await setup();
    await signUp(g.app, 'ada@example.com');
    const response = await g.signIn(ada, '/admin');
    expect(response.headers.location).toBe(failure('google_link_required', '/admin'));
    expect(String(response.headers['set-cookie'])).not.toContain('azp_session');
    const link = cookieFrom(response, 'azp_link');
    return { g, link };
  }
  const subs = (g: Awaited<ReturnType<typeof setup>>) => g.rows('SELECT google_sub FROM users ORDER BY created_at, email');

  it('is linked only after its password, in the same browser', async () => {
    const { g, link } = await collision();
    expect(subs(g)).toEqual([{ google_sub: null }]);

    // Another browser with the password, a wrong password, and another account do not link it.
    expect((await login(g.app, 'ada@example.com')).json().user.hasGoogle).toBe(false);
    expect((await login(g.app, 'ada@example.com', link, 'wrong password')).statusCode).toBe(401);
    await signUp(g.app, 'bob@example.com');
    expect((await login(g.app, 'bob@example.com', link)).json().user.hasGoogle).toBe(false);
    expect(subs(g)).toEqual([{ google_sub: null }, { google_sub: null }]);

    const linked = await login(g.app, 'ada@example.com', link);
    expect(linked.statusCode).toBe(200);
    expect(linked.json().user).toMatchObject({ hasGoogle: true, hasPassword: true });
    expect(linked.headers['set-cookie']).toEqual(
      expect.arrayContaining([expect.stringMatching(/^azp_link=; Max-Age=0; Path=\/api\/auth;/)]),
    );
    expect(g.rows('SELECT * FROM pending_links')).toEqual([]);

    const viaGoogle = await g.signIn(ada);
    expect((await g.user(cookieFrom(viaGoogle)))!.email).toBe('ada@example.com');
  });

  it('forgets the link after 10 minutes', async () => {
    const { g, link } = await collision();
    g.clock.advance(10 * 60);
    expect((await login(g.app, 'ada@example.com', link)).json().user.hasGoogle).toBe(false);
  });

  it('does not take over an account linked to another Google id', async () => {
    const g = await setup();
    await g.signIn(ada);
    const response = await g.signIn({ ...ada, sub: '2002' });
    expect(response.headers.location).toBe(failure('google_failed'));
    expect(subs(g)).toEqual([{ google_sub: '1001' }]);
  });
});

describe('administrators by address', () => {
  const adminEmails = ['ada@example.com'];

  it('grants admin when Google vouches for a listed address, hosted or not', async () => {
    const g = await setup({ config: { adminEmails } as AppOptions['config'] });
    await signUp(g.app, 'owner@example.com');
    expect((await g.user(cookieFrom(await g.signIn(ada))))!.isAdmin).toBe(true);
    expect((await g.user(cookieFrom(await g.signIn({ sub: '2', email: 'bob@example.com', email_verified: true }))))!.isAdmin).toBe(
      false,
    );
  });

  it('grants it on linking too, but not before', async () => {
    const g = await setup({ config: { adminEmails } as AppOptions['config'] });
    await signUp(g.app, 'owner@example.com');
    const cookie = await signUp(g.app, 'ada@example.com');
    const response = await g.signIn(ada);
    expect((await g.user(cookie))!.isAdmin).toBe(false);
    expect((await login(g.app, 'ada@example.com', cookieFrom(response, 'azp_link'))).json().user.isAdmin).toBe(true);
  });

  it('never makes the first hosted account an administrator', async () => {
    const password = 'correct horse: battery';
    const headers = { host: 'trial.example', authorization: `Basic ${Buffer.from(`me:${password}`).toString('base64')}` };
    const g = await setup({ password, config: { publicUrl: 'https://trial.example', adminEmails } as AppOptions['config'] });
    const run = async (person: Person) => {
      const start = await g.get('/auth/google/start', '', headers);
      const location = new URL(start.headers.location as string);
      expect(location.searchParams.get('redirect_uri')).toBe('https://trial.example/api/auth/google/callback');
      expect(String(start.headers['set-cookie'])).toContain('; Secure');
      const flow: Flow = {
        cookie: cookieFrom(start, 'azp_oauth'),
        state: location.searchParams.get('state')!,
        nonce: location.searchParams.get('nonce')!,
        challenge: '',
        location,
      };
      g.google(flow, person);
      const done = await g.get(`/auth/google/callback?code=c&state=${flow.state}`, flow.cookie, headers);
      const session = await g.get('/auth/session', cookieFrom(done), headers);
      return (session.json() as AuthState).user!;
    };
    expect((await run({ sub: '2', email: 'first@example.com', email_verified: true })).isAdmin).toBe(false);
    expect((await run(ada)).isAdmin).toBe(true);
  });
});

describe('without Google settings', () => {
  it('is off', async () => {
    for (const extra of [
      { config: { googleClientSecret: null } },
      { config: { googleClientId: null } },
      // Hosted, the address browsers use has to be given.
      { password: 'correct horse: battery' },
    ] as unknown as Partial<AppOptions>[]) {
      const g = await setup(extra);
      const headers = extra.password
        ? { host: 'trial.example', authorization: `Basic ${Buffer.from(`me:${extra.password}`).toString('base64')}` }
        : LOCAL;
      expect((await g.get('/auth/session', '', headers)).json()).toEqual({ user: null, googleEnabled: false });
      for (const route of ['start', 'callback?code=c&state=s']) {
        const response = await g.get(`/auth/google/${route}`, '', headers);
        expect(response.statusCode, route).toBe(404);
        expect(response.json().error.code).toBe('NOT_FOUND');
      }
    }
  });
});
