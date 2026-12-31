/** Account emails: verification, password reset and change, and what they mean for Google sign-in. */
import path from 'node:path';
import { createTransport, type SendMailOptions } from 'nodemailer';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthState } from '../../shared/contract.js';
import { buildApp, type AppOptions } from '../src/app.js';
import type { MailSettings } from '../src/config.js';
import type { Database } from '../src/db/database.js';
import { resetMail } from '../src/domain/mail.js';
import { DEFAULT_LIMITS, type Limits } from '../src/domain/limits.js';
import { hashPassword, MAX_HASHING, MAX_WAITING } from '../src/domain/password.js';
import type { ErrorContext } from '../src/monitoring.js';
import { AccountRepository } from '../src/repo/accounts.js';
import { openTestDatabase } from './driver.js';
import { cookieFrom, FakeClock, many, PASSWORD, removeTempDirs, tempDir, writeContent } from './helpers.js';

const SITE = 'https://practice.example';
const ADA = 'ada@example.com';
const NEW_PASSWORD = 'another long password';
const HOUR = 60 * 60;
const MAIL: MailSettings = {
  host: 'smtp.example.com',
  port: 465,
  user: 'sender@example.com',
  password: 'smtp-secret-password',
  from: 'sender@example.com',
};
const CONTEXT = Symbol.for('@vercel/request-context');

/** What was handed to Vercel to finish after answering. */
const background: Promise<unknown>[] = [];
beforeEach(() => {
  Reflect.set(globalThis, CONTEXT, { get: () => ({ waitUntil: (task: Promise<unknown>) => void background.push(task) }) });
});
const settle = async () => {
  while (background.length > 0) await Promise.all(background.splice(0));
};

const open: FastifyInstance[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await settle();
  Reflect.deleteProperty(globalThis, CONTEXT);
  for (const app of open.splice(0)) await app.close();
});
afterAll(removeTempDirs);

interface Setup extends Partial<AppOptions> {
  /** A public server, or the local one. */
  hosted?: boolean;
  mail?: MailSettings | null;
  /** Runs for every message before it counts as sent. */
  send?: (message: SendMailOptions) => Promise<void>;
}

async function setup({ hosted = true, mail = MAIL, send, config, ...extra }: Setup = {}) {
  const contentDir = writeContent({ questions: many(1, 3) });
  const dbPath = path.join(tempDir(), 'mail.db');
  const clock = new FakeClock();
  const sent: SendMailOptions[] = [];
  const log: string[] = [];
  const reports: { error: Error; context: ErrorContext }[] = [];
  let db!: Database;
  let googleSays: object = {};
  const app = await buildApp({
    ...(hosted ? { publicMode: true } : {}),
    ...extra,
    database: async () => (db = await openTestDatabase(dbPath)),
    config: {
      contentDir,
      dbPath,
      webDist: path.join(contentDir, 'no-web'),
      publicUrl: hosted ? SITE : null,
      googleClientId: 'client',
      googleClientSecret: 'secret',
      mail,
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

  const headers: Record<string, string> = hosted ? { host: 'practice.example', origin: SITE } : { host: '127.0.0.1:4310' };
  const post = (url: string, payload: object = {}, cookie = '', more: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: `/api/auth${url}`, payload, headers: { ...headers, ...(cookie && { cookie }), ...more } });
  const session = async (cookie = '') =>
    (await app.inject({ url: '/api/auth/session', headers: { ...headers, ...(cookie && { cookie }) } })).json() as AuthState;

  const join = async (email = ADA, name = 'Ada') => {
    const response = await post('/signup', { name, email, password: PASSWORD });
    expect(response.statusCode, response.body).toBe(201);
    await settle();
    return cookieFrom(response);
  };
  const login = (email = ADA, password = PASSWORD, cookie = '') => post('/login', { email, password }, cookie);

  /** The whole Google round trip, ending with the callback's answer. */
  const google = async (person: { sub: string; email: string; name?: string; hd?: string }) => {
    const start = await app.inject({ url: '/api/auth/google/start', headers });
    const location = new URL(start.headers.location as string);
    const claims = {
      iss: 'https://accounts.google.com',
      aud: 'client',
      exp: clock.now().getTime() / 1000 + 3600,
      nonce: location.searchParams.get('nonce'),
      email_verified: true,
      name: 'Ada Google',
      ...person,
    };
    googleSays = { id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x` };
    const done = await app.inject({
      url: `/api/auth/google/callback?code=c&state=${location.searchParams.get('state')}`,
      headers: { ...headers, cookie: cookieFrom(start, 'azp_oauth') },
    });
    await settle();
    return done;
  };

  return { app, clock, sent, log, reports, db: () => db, post, session, join, login, google };
}

/** The page and token of the link in a message. */
function linkIn(message: SendMailOptions | undefined): { page: string; token: string } {
  const [, page, token] = /^(https?:\S+?)(?:#token=([\w-]+))?$/m.exec(String(message?.text)) ?? [];
  return { page: page!, token: token! };
}
const recipient = (message: SendMailOptions) => (message.to as { address: string }).address;
const VERIFY = 'Confirm your ChampionCert email address';
const RESET = 'Set a new ChampionCert password';
const CHANGED = 'Your ChampionCert password was changed';
const UNLINKED = 'Google sign-in was also removed';
/** Mail caps of so many an hour in each pool. */
const caps = (shared: number, reset = 5, notice = 5): Limits['mail'] => ({
  shared: [{ limit: shared, seconds: HOUR }],
  reset: [{ limit: reset, seconds: HOUR }],
  notice: [{ limit: notice, seconds: HOUR }],
  reminder: [{ limit: 30, seconds: HOUR }],
});
const code = (response: { statusCode: number; json(): any }) => [response.statusCode, response.json().error.code];

type Setting = Awaited<ReturnType<typeof setup>>;
/** A reset link for an account that exists. */
async function resetLink(s: Setting, email = ADA): Promise<string> {
  expect((await s.post('/forgot', { email })).statusCode).toBe(202);
  await settle();
  return linkIn(s.sent.at(-1)).token;
}

/** Uses the verification link that was sent last. */
async function confirm(s: Setting): Promise<void> {
  expect((await s.post('/verify', { token: linkIn(s.sent.at(-1)).token })).statusCode).toBe(204);
}

describe('with account emails off', () => {
  it('has no routes for them, and still changes passwords', async () => {
    const s = await setup({ mail: null });
    const cookie = await s.join();
    expect((await s.session(cookie)).emailEnabled).toBe(false);
    for (const [url, payload] of [
      ['/forgot', { email: ADA }],
      ['/reset', { token: 't', password: NEW_PASSWORD }],
      ['/verify', { token: 't' }],
      ['/forgot', {}],
    ] as const) {
      expect(code(await s.post(url, payload)), url).toEqual([404, 'NOT_FOUND']);
    }
    expect(code(await s.post('/verify/resend', {}, cookie))).toEqual([404, 'NOT_FOUND']);
    expect(code(await s.post('/verify/resend'))).toEqual([401, 'UNAUTHENTICATED']);
    const changed = await s.post('/password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, cookie);
    expect(changed.statusCode).toBe(200);
    await settle();
    expect(s.sent).toEqual([]);
    expect(s.log.join('')).not.toContain('Account emails are off');
  });

  it('starts all the same when only part is set, and says why', async () => {
    const half = await setup({
      mail: null,
      config: { mailProblem: 'MAIL_USER and MAIL_PASSWORD have to be set together' } as AppOptions['config'],
    });
    expect((await half.session()).emailEnabled).toBe(false);
    expect(half.log.join('')).toContain('Account emails are off: MAIL_USER and MAIL_PASSWORD have to be set together');

    // Hosted, the links need PUBLIC_URL; the local server has its own address.
    const password = 'correct horse: battery';
    const unaddressed = await setup({ hosted: false, password, config: { publicUrl: null } as AppOptions['config'] });
    expect(unaddressed.log.join('')).toContain('Account emails are off: PUBLIC_URL has to be set');
    expect(unaddressed.log.join('')).not.toContain(MAIL.password);
  });
});

describe('a new account', () => {
  it('is sent a link to confirm its address, which works once', async () => {
    const s = await setup();
    const cookie = await s.join();
    expect((await s.session(cookie)).user).toMatchObject({ emailVerified: false });
    expect((await s.session(cookie)).emailEnabled).toBe(true);
    const [message] = s.sent;
    expect(message).toMatchObject({
      from: { name: 'ChampionCert', address: 'sender@example.com' },
      to: { name: '', address: ADA },
      subject: 'Confirm your ChampionCert email address',
    });
    const { page, token } = linkIn(message);
    expect(page).toBe(`${SITE}/verify-email`);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(message!.html).toContain(`<a href="${page}#token=${token}">`);
    const [stored] = await s.db().all('SELECT * FROM email_tokens');
    expect(stored).toMatchObject({ email: ADA, purpose: 'verify', expires_at: '2026-12-30T10:00:00.000Z' });
    expect(stored!.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(s.log.join('')).not.toContain(token);

    // A verification link is not a reset link.
    expect(code(await s.post('/reset', { token, password: NEW_PASSWORD }))).toEqual([400, 'LINK_INVALID']);
    const done = await s.post('/verify', { token });
    expect([done.statusCode, done.body]).toEqual([204, '']);
    expect((await s.session(cookie)).user).toMatchObject({ emailVerified: true });
    expect(code(await s.post('/verify', { token }))).toEqual([400, 'LINK_INVALID']);
    expect(code(await s.post('/verify', { token: 'unknown' }))).toEqual([400, 'LINK_INVALID']);
    expect(code(await s.post('/verify', {}))).toEqual([400, 'VALIDATION']);
  });

  it('can confirm it for 24 hours, once even when asked twice at the same time', async () => {
    const s = await setup();
    await s.join();
    await s.join('bob@example.com');
    const [first, second] = s.sent.map((m) => linkIn(m).token);
    const at = await Promise.all(Array.from({ length: 4 }, () => s.post('/verify', { token: first })));
    expect(at.map((r) => r.statusCode).sort()).toEqual([204, 400, 400, 400]);
    s.clock.advance(24 * HOUR);
    expect(code(await s.post('/verify', { token: second }))).toEqual([400, 'LINK_INVALID']);
  });

  it('is made even when the message cannot be sent, and no secret is told about that', async () => {
    const s = await setup({
      send: async (message) => {
        // What an SMTP error really carries: the address, the server's answer, and here the rest too.
        const text = `550 <${recipient(message)}> ${MAIL.password} ${String(message.text)}`;
        throw Object.assign(new Error(text), { code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550, response: text });
      },
    });
    const cookie = await s.join();
    expect((await s.session(cookie)).user).not.toBeNull();
    const [token] = await s.db().all('SELECT token_hash FROM email_tokens');
    expect(token).toBeDefined();
    expect(s.reports.map((r) => [r.error.name, r.error.message, r.context])).toEqual([
      ['MailError', 'Mail could not be sent (EENVELOPE RCPT TO 550)', { kind: 'mail' }],
    ]);
    const told = `${s.log.join('')}${s.reports[0]!.error.stack}${JSON.stringify(s.reports[0]!.error)}`;
    expect(told).toContain('Mail could not be sent (EENVELOPE RCPT TO 550)');
    for (const secret of [ADA, MAIL.password, MAIL.user, '#token=']) expect(told, secret).not.toContain(secret);
  });

  it('is answered before its message has been sent', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const s = await setup({ send: () => held });
    const response = await s.post('/signup', { name: 'Ada', email: ADA, password: PASSWORD });
    expect(response.statusCode).toBe(201);
    expect((await s.post('/forgot', { email: ADA })).statusCode).toBe(202);
    expect(s.sent).toEqual([]);
    // Both are with Vercel, which would otherwise pause the function.
    expect(background).toHaveLength(2);
    release();
    await settle();
    expect(s.sent).toHaveLength(2);
  });

  it('never carries what was typed as a name', async () => {
    const s = await setup();
    const name = 'Eve\r\nBcc: victim@example.net\r\n\r\nClick https://evil.example <script>';
    await s.join(ADA, name);
    const [message] = s.sent;
    for (const part of [message!.subject, message!.text, message!.html]) expect(String(part)).not.toMatch(/Eve|evil|victim|<script/);
    // As nodemailer writes it out: these headers and no other.
    const wire = await createTransport({ streamTransport: true, buffer: true }).sendMail(message!);
    const head = String(wire.message).split(/\r?\n\r?\n/)[0]!;
    expect(head).toContain('From: ChampionCert <sender@example.com>');
    expect(head).toContain(`To: ${ADA}`);
    expect(head).not.toMatch(/^Bcc:|victim/im);
    expect(wire.envelope.to).toEqual([ADA]);
  });

  it('gets a message with every inserted value escaped', () => {
    const { html, text } = resetMail('https://a.example/?q="<b>&');
    expect(html).toContain('<a href="https://a.example/?q=&quot;&lt;b&gt;&amp;">https://a.example/?q=&quot;&lt;b&gt;&amp;</a>');
    expect(html).not.toContain('<b>');
    expect(text).toContain('https://a.example/?q="<b>&');
  });
});

describe('asking for the verification mail again', () => {
  it('sends another, three times an hour, until the address is confirmed', async () => {
    const s = await setup();
    const cookie = await s.join();
    for (let i = 0; i < 3; i++) {
      const response = await s.post('/verify/resend', {}, cookie);
      expect([response.statusCode, response.json()]).toEqual([202, {}]);
    }
    const refused = await s.post('/verify/resend', {}, cookie);
    expect(code(refused)).toEqual([429, 'TOO_MANY_REQUESTS']);
    expect(refused.headers['retry-after']).toBe(String(HOUR));
    await settle();
    expect(s.sent).toHaveLength(4);
    s.clock.advance(HOUR);
    expect((await s.post('/verify/resend', {}, cookie)).statusCode).toBe(202);
    await settle();

    expect((await s.post('/verify', { token: linkIn(s.sent.at(-1)).token })).statusCode).toBe(204);
    expect(code(await s.post('/verify/resend', {}, cookie))).toEqual([409, 'ALREADY_VERIFIED']);
    expect(code(await s.post('/verify/resend'))).toEqual([401, 'UNAUTHENTICATED']);
  });
});

describe('asking for the verification mail when no more may be sent', () => {
  it('says so, and does not use up the three an hour', async () => {
    const s = await setup({ limits: { mail: { ...DEFAULT_LIMITS.mail, shared: [{ limit: 1, seconds: 60 }] } } });
    const cookie = await s.join();
    for (let i = 0; i < 5; i++) {
      const response = await s.post('/verify/resend', {}, cookie);
      expect(response.json().error).toEqual({
        code: 'MAIL_UNAVAILABLE',
        message: 'Email cannot be sent at the moment. Try again later',
        details: { retryAfterSeconds: 60 },
      });
      expect([response.statusCode, response.headers['retry-after']]).toEqual([503, '60']);
    }
    await settle();
    expect(s.sent).toHaveLength(1);
    expect(await s.db().all('SELECT * FROM email_tokens')).toHaveLength(1);
    expect(s.reports.map((r) => r.error.name)).toEqual(Array(5).fill('MailCapReached'));

    // Once there is room again all three are still to be had.
    for (let i = 0; i < 3; i++) {
      s.clock.advance(60);
      expect((await s.post('/verify/resend', {}, cookie)).statusCode).toBe(202);
      await settle();
    }
    expect(s.sent).toHaveLength(4);
    s.clock.advance(60);
    expect(code(await s.post('/verify/resend', {}, cookie))).toEqual([429, 'TOO_MANY_REQUESTS']);
  });
});

describe('the share of each kind of mail', () => {
  const subjects = (s: Setting) => s.sent.map((m) => m.subject);

  it('leaves reset mail and notices their room when verification has used all of its own', async () => {
    const s = await setup();
    // No client address is known here, so only the cap on verification mail holds these back.
    for (let i = 0; i < 11; i++) await s.join(`p${i}@example.com`);
    expect(s.sent).toHaveLength(10);
    expect(s.reports.map((r) => r.error.name)).toEqual(['MailCapReached']);
    const token = await resetLink(s, 'p0@example.com');
    expect((await s.post('/reset', { token, password: NEW_PASSWORD })).statusCode).toBe(204);
    await settle();
    expect(subjects(s).slice(10)).toEqual([RESET, CHANGED]);
  });

  it('keeps room for password notices however many reset links are asked for', async () => {
    const s = await setup({ limits: { mail: caps(2, 1, 1) } });
    await s.join();
    const token = await resetLink(s);
    // The second takes what verification had left; the third finds no room at all.
    await resetLink(s);
    expect((await s.post('/forgot', { email: ADA })).statusCode).toBe(202);
    await settle();
    expect(subjects(s)).toEqual([VERIFY, RESET, RESET]);
    expect((await s.post('/reset', { token, password: NEW_PASSWORD })).statusCode).toBe(204);
    await settle();
    expect(subjects(s).at(-1)).toBe(CHANGED);
  });

  it('lets one account use only its own part of the room for notices', async () => {
    const s = await setup();
    let cookie = await s.join();
    await confirm(s);
    const other = await s.join('bob@example.com');
    await confirm(s);
    const change = async (session: string) => {
      const response = await s.post('/password', { currentPassword: PASSWORD, newPassword: PASSWORD }, session);
      expect(response.statusCode).toBe(200);
      await settle();
      return cookieFrom(response);
    };
    for (let i = 0; i < 4; i++) cookie = await change(cookie);
    await change(other);
    expect(s.sent.filter((m) => m.subject === CHANGED).map(recipient)).toEqual([ADA, ADA, ADA, 'bob@example.com']);
  });
});

describe('verification mail per user and per network', () => {
  const at = (address: string) => ({ 'x-vercel-forwarded-for': address });
  const signUpFrom = async (s: Setting, email: string, address: string) => {
    const response = await s.post('/signup', { name: 'A', email, password: PASSWORD }, '', at(address));
    expect(response.statusCode, response.body).toBe(201);
    await settle();
    return cookieFrom(response);
  };
  const resend = async (s: Setting, cookie: string, address = '203.0.113.1') => {
    const response = await s.post('/verify/resend', {}, cookie, at(address));
    await settle();
    return response;
  };

  it('is sent again at most 5 times in 24 hours for one user', async () => {
    const s = await setup();
    const cookie = await s.join();
    for (let i = 0; i < 3; i++) expect((await s.post('/verify/resend', {}, cookie)).statusCode).toBe(202);
    s.clock.advance(HOUR);
    for (let i = 0; i < 2; i++) expect((await s.post('/verify/resend', {}, cookie)).statusCode).toBe(202);
    const refused = await s.post('/verify/resend', {}, cookie);
    expect(code(refused)).toEqual([429, 'TOO_MANY_REQUESTS']);
    expect(refused.headers['retry-after']).toBe(String(23 * HOUR));
    s.clock.advance(23 * HOUR);
    expect((await s.post('/verify/resend', {}, cookie)).statusCode).toBe(202);
  });

  it('is limited per client network, sign-ups and resends together', async () => {
    const s = await setup();
    const A = '203.0.113.1';
    const ada = await signUpFrom(s, ADA, A);
    for (let i = 0; i < 3; i++) expect((await resend(s, ada)).statusCode).toBe(202);
    await signUpFrom(s, 'bob@example.com', A);
    expect(s.sent).toHaveLength(5);
    // The account is made all the same, without its message.
    const carol = await signUpFrom(s, 'carol@example.com', A);
    expect(s.sent).toHaveLength(5);
    expect(code(await resend(s, carol))).toEqual([429, 'TOO_MANY_REQUESTS']);
    expect((await resend(s, carol, '198.51.100.2')).statusCode).toBe(202);
    expect(s.sent).toHaveLength(6);
  });

  it('gives back what was counted for a message that found no room', async () => {
    const s = await setup({
      limits: {
        mail: { ...DEFAULT_LIMITS.mail, shared: [{ limit: 1, seconds: 60 }] },
        verifyPerAddress: [{ limit: 2, seconds: HOUR }],
        resendPerUser: [{ limit: 1, seconds: HOUR }],
      },
    });
    const A = '203.0.113.1';
    const ada = await signUpFrom(s, ADA, A);
    expect((await resend(s, ada)).statusCode).toBe(503);
    await signUpFrom(s, 'bob@example.com', A);
    expect(s.sent).toHaveLength(1);
    s.clock.advance(60);
    // Neither the refused resend nor bob's unsent message counts against the user or the network.
    expect((await resend(s, ada)).statusCode).toBe(202);
    expect(s.sent).toHaveLength(2);
  });
});

describe('asking for a password reset', () => {
  it('answers the same whether or not the address has an account', async () => {
    const s = await setup();
    await s.join();
    s.sent.length = 0;
    const seen = (r: Awaited<ReturnType<typeof s.post>>) => {
      const { date: _date, ...headers } = r.headers;
      return [r.statusCode, r.body, headers];
    };
    const known = await s.post('/forgot', { email: '  ADA@Example.com ' });
    const unknown = await s.post('/forgot', { email: 'nobody@example.com' });
    expect([known.statusCode, known.json()]).toEqual([202, {}]);
    expect(seen(unknown)).toEqual(seen(known));
    await settle();
    expect(s.sent.map(recipient)).toEqual([ADA]);
    expect(linkIn(s.sent[0]).page).toBe(`${SITE}/reset-password`);
    expect(s.reports).toEqual([]);
  });

  it('looks nobody up before it has answered', async () => {
    const s = await setup();
    const order: string[] = [];
    vi.spyOn(AccountRepository.prototype, 'findByEmail').mockImplementation(async () => {
      order.push('looked up');
      return null;
    });
    await s.post('/forgot', { email: ADA }).then(() => order.push('answered'));
    await settle();
    expect(order).toEqual(['answered', 'looked up']);
  });

  it('is limited to 3 an hour per address asked about, known or not', async () => {
    const s = await setup();
    await s.join();
    for (const email of [ADA, 'nobody@example.com']) {
      for (let i = 0; i < 3; i++) expect((await s.post('/forgot', { email })).statusCode, email).toBe(202);
      const refused = await s.post('/forgot', { email });
      expect(refused.json().error).toEqual({
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many requests. Try again later',
        details: { retryAfterSeconds: HOUR },
      });
      expect(refused.headers['retry-after']).toBe(String(HOUR));
    }
    s.clock.advance(HOUR);
    expect((await s.post('/forgot', { email: ADA })).statusCode).toBe(202);
  });

  it('is limited to 10 an hour per client address when hosted', async () => {
    const s = await setup();
    const from = (address: string, n: number) =>
      s.post('/forgot', { email: `p${n}@example.com` }, '', { 'x-vercel-forwarded-for': address });
    for (let i = 0; i < 10; i++) expect((await from('203.0.113.1', i)).statusCode).toBe(202);
    expect(code(await from('203.0.113.1', 10))).toEqual([429, 'TOO_MANY_REQUESTS']);
    expect((await from('198.51.100.2', 10)).statusCode).toBe(202);
  });

  it('stops sending at the cap over all mail, and still answers 202', async () => {
    const s = await setup({ limits: { mail: caps(1, 1) } });
    await s.join();
    await s.join('bob@example.com');
    s.reports.length = 0;
    await resetLink(s);
    const response = await s.post('/forgot', { email: 'bob@example.com' });
    expect([response.statusCode, response.json()]).toEqual([202, {}]);
    await settle();
    expect(s.sent).toHaveLength(2);
    // No link was made for the message that did not go.
    expect(await s.db().all(`SELECT * FROM email_tokens WHERE purpose = 'reset'`)).toHaveLength(1);
    expect(s.reports.map((r) => [r.error.name, r.context.kind])).toEqual([['MailCapReached', 'mail']]);
    expect(s.log.join('')).toContain('cap on outgoing mail');
    expect(`${s.reports[0]!.error.message}`).not.toContain('@');
    s.clock.advance(HOUR);
    await resetLink(s, 'bob@example.com');
    expect(s.sent).toHaveLength(3);
  });

  it('asks for an email address', async () => {
    const s = await setup();
    for (const body of [{}, { email: 'ada' }, { email: 'a@example.com\r\nBcc: b@example.com' }]) {
      expect(code(await s.post('/forgot', body)), JSON.stringify(body)).toEqual([400, 'VALIDATION']);
    }
  });
});

describe('resetting a password', () => {
  it('sets it, confirms the address, ends every session and every link, and signs nobody in', async () => {
    const s = await setup();
    const first = await s.join();
    const second = cookieFrom(await s.login());
    const older = await resetLink(s);
    const token = await resetLink(s);
    s.sent.length = 0;

    const done = await s.post('/reset', { token, password: NEW_PASSWORD });
    expect([done.statusCode, done.body, done.headers['set-cookie']]).toEqual([204, '', undefined]);
    await settle();
    for (const cookie of [first, second]) expect((await s.session(cookie)).user).toBeNull();
    expect(await s.db().all('SELECT * FROM user_sessions')).toEqual([]);
    expect((await s.login()).statusCode).toBe(401);
    const back = await s.login(ADA, NEW_PASSWORD);
    expect(back.json().user).toMatchObject({ emailVerified: true, hasPassword: true });
    for (const spent of [token, older]) {
      expect(code(await s.post('/reset', { token: spent, password: PASSWORD }))).toEqual([400, 'LINK_INVALID']);
    }
    // A notice, with a way back for whoever did not do it, and no token in it.
    expect(s.sent.map((m) => [recipient(m), m.subject])).toEqual([[ADA, 'Your ChampionCert password was changed']]);
    expect(String(s.sent[0]!.text)).not.toContain(UNLINKED);
    expect(linkIn(s.sent[0])).toEqual({ page: `${SITE}/forgot-password`, token: undefined });
  });

  it('works once, also when used several times at once', async () => {
    const s = await setup();
    await s.join();
    const token = await resetLink(s);
    const passwords = Array.from({ length: 5 }, (_, i) => `concurrent password ${i}`);
    const answers = await Promise.all(passwords.map((password) => s.post('/reset', { token, password })));
    expect(answers.map((r) => r.statusCode).sort()).toEqual([204, 400, 400, 400, 400]);
    const winner = passwords[answers.findIndex((r) => r.statusCode === 204)]!;
    expect((await s.login(ADA, winner)).statusCode).toBe(200);
  });

  it('works for an hour', async () => {
    const s = await setup();
    await s.join();
    const early = await resetLink(s);
    s.clock.advance(HOUR - 1);
    const late = await resetLink(s);
    expect((await s.post('/reset', { token: early, password: NEW_PASSWORD })).statusCode).toBe(204);
    const stale = await resetLink(s);
    s.clock.advance(HOUR);
    for (const token of [late, stale, 'unknown']) {
      expect(code(await s.post('/reset', { token, password: NEW_PASSWORD }))).toEqual([400, 'LINK_INVALID']);
    }
  });

  it('works only for the address it was sent to', async () => {
    const s = await setup();
    await s.join();
    const token = await resetLink(s);
    await s.db().run('UPDATE users SET email = ?', 'moved@example.com');
    expect(code(await s.post('/reset', { token, password: NEW_PASSWORD }))).toEqual([400, 'LINK_INVALID']);
  });

  it('keeps the link when the password will not do or the server is too busy', async () => {
    const s = await setup();
    await s.join();
    const token = await resetLink(s);
    expect(code(await s.post('/reset', { token, password: 'short' }))).toEqual([400, 'VALIDATION']);
    expect(code(await s.post('/reset', { password: NEW_PASSWORD }))).toEqual([400, 'VALIDATION']);
    const queue = Array.from({ length: MAX_HASHING + MAX_WAITING }, () => hashPassword('somebody else waiting'));
    expect(code(await s.post('/reset', { token, password: NEW_PASSWORD }))).toEqual([503, 'BUSY']);
    await Promise.all(queue);
    expect((await s.post('/reset', { token, password: NEW_PASSWORD })).statusCode).toBe(204);
  });

  it('leaves no session to a sign-in with the old password that was under way', async () => {
    const s = await setup();
    await s.join();
    const insert = AccountRepository.prototype.insertSession;
    vi.spyOn(AccountRepository.prototype, 'insertSession').mockImplementationOnce(async function (this: AccountRepository, ...args) {
      // The password changes between the check and the session.
      await s.db().run('UPDATE users SET password_hash = ?', await hashPassword(NEW_PASSWORD));
      await s.db().run('DELETE FROM user_sessions');
      return insert.apply(this, args);
    });
    const response = await s.login();
    expect(code(response)).toEqual([401, 'INVALID_CREDENTIALS']);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(await s.db().all('SELECT * FROM user_sessions')).toEqual([]);
  });

  it('leaves no session to a Google sign-in that was under way when it removed the link', async () => {
    const s = await setup();
    const person = { sub: '1', email: ADA };
    await s.google(person);
    const token = await resetLink(s);
    const insert = AccountRepository.prototype.insertSession;
    vi.spyOn(AccountRepository.prototype, 'insertSession').mockImplementationOnce(async function (this: AccountRepository, ...args) {
      // The reset lands between Google's answer and the session.
      expect((await s.post('/reset', { token, password: NEW_PASSWORD })).statusCode).toBe(204);
      return insert.apply(this, args);
    });
    const response = await s.google(person);
    expect(response.headers.location).toBe('/login?error=google_failed&next=%2Fdashboard');
    expect(String(response.headers['set-cookie'])).not.toContain('azp_session=');
    expect(await s.db().all('SELECT * FROM user_sessions')).toEqual([]);
  });

  it('gives a Google account a password, and keeps the link of a Gmail address', async () => {
    const s = await setup();
    const email = 'ada_example@gmail.com';
    const cookie = cookieFrom(await s.google({ sub: '1', email }));
    expect((await s.session(cookie)).user).toMatchObject({ hasPassword: false, emailVerified: true });
    const token = await resetLink(s, email);
    expect((await s.post('/reset', { token, password: NEW_PASSWORD })).statusCode).toBe(204);
    await settle();
    expect(String(s.sent.at(-1)!.text)).not.toContain(UNLINKED);
    expect((await s.login(email, NEW_PASSWORD)).json().user).toMatchObject({ hasPassword: true, hasGoogle: true });
  });

  // A Google account on an address Google does not host may be a former holder's.
  it.each([{}, { hd: 'example.com' }])('removes the Google link of any other address: %o', async (workspace) => {
    const s = await setup();
    const person = { sub: '1', email: ADA, ...workspace };
    const before = cookieFrom(await s.google(person));
    const token = await resetLink(s);
    expect((await s.post('/reset', { token, password: NEW_PASSWORD })).statusCode).toBe(204);
    await settle();
    expect(String(s.sent.at(-1)!.text)).toContain(UNLINKED);
    expect(String(s.sent.at(-1)!.html)).toContain(UNLINKED);
    expect((await s.session(before)).user).toBeNull();
    const again = await s.google(person);
    expect(again.headers.location).toBe('/login?error=google_link_required&next=%2Fdashboard');
    expect((await s.login(ADA, NEW_PASSWORD)).json().user).toMatchObject({ hasGoogle: false });
    // Linking again takes the password, as for anyone else.
    const linked = await s.login(ADA, NEW_PASSWORD, cookieFrom(again, 'azp_link'));
    expect(linked.json().user).toMatchObject({ hasGoogle: true, hasPassword: true });
  });
});

describe('changing a password', () => {
  const change = (s: Setting, cookie: string, currentPassword = PASSWORD, newPassword = NEW_PASSWORD) =>
    s.post('/password', { currentPassword, newPassword }, cookie);

  it('sends no notice to an address that was never confirmed', async () => {
    const s = await setup();
    const cookie = await s.join();
    s.sent.length = 0;
    expect((await change(s, cookie)).statusCode).toBe(200);
    await settle();
    expect(s.sent).toEqual([]);
  });

  it('keeps the one who asked signed in, with a new session, and nobody else', async () => {
    const s = await setup();
    const mine = await s.join();
    await confirm(s);
    const other = cookieFrom(await s.login());
    const token = await resetLink(s);
    s.sent.length = 0;

    const response = await change(s, mine);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ user: { email: ADA, hasPassword: true }, emailEnabled: true, googleEnabled: true });
    const fresh = cookieFrom(response);
    expect(fresh).not.toBe(mine);
    expect(String(response.headers['set-cookie'])).toContain('; HttpOnly; SameSite=Lax; Secure');
    expect((await s.session(fresh)).user).not.toBeNull();
    for (const cookie of [mine, other]) expect((await s.session(cookie)).user).toBeNull();
    expect(await s.db().all('SELECT * FROM user_sessions')).toHaveLength(1);
    expect(code(await s.post('/reset', { token, password: PASSWORD }))).toEqual([400, 'LINK_INVALID']);
    expect((await s.login()).statusCode).toBe(401);
    expect((await s.login(ADA, NEW_PASSWORD)).statusCode).toBe(200);
    await settle();
    expect(s.sent.map((m) => m.subject)).toEqual(['Your ChampionCert password was changed']);
  });

  it('needs the current password, which may be got wrong 10 times in 15 minutes', async () => {
    const s = await setup({ mail: null });
    let cookie = await s.join();
    // Right ones are not counted.
    cookie = cookieFrom(await change(s, cookie, PASSWORD, PASSWORD));
    for (let i = 0; i < 10; i++) {
      expect(code(await change(s, cookie, 'wrong password'))).toEqual([401, 'INVALID_CREDENTIALS']);
    }
    const refused = await change(s, cookie);
    expect(code(refused)).toEqual([429, 'TOO_MANY_ATTEMPTS']);
    expect(refused.headers['retry-after']).toBe('900');
    expect((await s.session(cookie)).user).not.toBeNull();
    s.clock.advance(900);
    expect((await change(s, cookie)).statusCode).toBe(200);
  });

  it('refuses what it has to', async () => {
    const s = await setup();
    const cookie = await s.join();
    expect(code(await change(s, ''))).toEqual([401, 'UNAUTHENTICATED']);
    expect(code(await change(s, cookie, PASSWORD, 'short'))).toEqual([400, 'VALIDATION']);
    const googleOnly = cookieFrom(await s.google({ sub: '9', email: 'g@example.com' }));
    expect(code(await change(s, googleOnly))).toEqual([409, 'NO_PASSWORD']);
    const queue = Array.from({ length: MAX_HASHING + MAX_WAITING }, () => hashPassword('somebody else waiting'));
    expect(code(await change(s, cookie))).toEqual([503, 'BUSY']);
    await Promise.all(queue);
    // Nothing was counted or changed.
    expect((await s.login()).statusCode).toBe(200);
  });

  it('lets only one of two changes at once through', async () => {
    const s = await setup();
    const one = await s.join();
    const two = cookieFrom(await s.login());
    const answers = await Promise.all([change(s, one, PASSWORD, 'first new password'), change(s, two, PASSWORD, 'second new password')]);
    expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 401]);
    expect(await s.db().all('SELECT * FROM user_sessions')).toHaveLength(1);
  });
});

describe('Google sign-in on an address that has a password account', () => {
  /** Of a Google Workspace domain, so that Google speaks for who owns the address. */
  const owner = { sub: '1001', email: ADA, hd: 'example.com' };
  const users = (s: Setting) => s.db().all('SELECT name, google_sub, is_admin, password_hash, email_verified_at FROM users');
  const linkRequired = '/login?error=google_link_required&next=%2Fdashboard';

  it('takes over an account whose address was never confirmed', async () => {
    const s = await setup();
    const squatter = await s.join(ADA, 'Squatter');
    const verify = linkIn(s.sent[0]).token;
    const reset = await resetLink(s);
    // Whatever made the squatter an administrator does not come along.
    await s.db().run('UPDATE users SET is_admin = 1');
    await s.db().run(`INSERT INTO pending_links (token_hash, email, google_sub, expires_at) VALUES ('h', ?, 'x', '2099')`, ADA);
    const [{ id }] = (await s.db().all('SELECT id FROM users')) as [{ id: string }];

    const response = await s.google(owner);
    expect(response.headers.location).toBe('/dashboard');
    expect((await s.session(cookieFrom(response))).user).toEqual({
      id,
      email: ADA,
      name: 'Ada Google',
      isAdmin: false,
      hasPassword: false,
      hasGoogle: true,
      emailVerified: true,
      twoFactor: { available: false, enabled: false, confirmed: false },
    });
    expect((await s.session(squatter)).user).toBeNull();
    expect((await s.login()).statusCode).toBe(401);
    expect(code(await s.post('/verify', { token: verify }))).toEqual([400, 'LINK_INVALID']);
    expect(code(await s.post('/reset', { token: reset, password: NEW_PASSWORD }))).toEqual([400, 'LINK_INVALID']);
    expect(await s.db().all('SELECT * FROM email_tokens')).toEqual([]);
    expect(await s.db().all('SELECT * FROM pending_links')).toEqual([]);
    expect(await s.db().all('SELECT * FROM user_sessions')).toHaveLength(1);
  });

  // Gmail takes no underscore, so this stands for nobody's mailbox.
  it.each(['ada_example@gmail.com', 'Ada_Example@GMail.com'])('takes over an unconfirmed Gmail address: %s', async (email) => {
    const s = await setup();
    const squatter = await s.join(email, 'Squatter');
    const response = await s.google({ sub: '1001', email });
    expect(response.headers.location).toBe('/dashboard');
    expect((await s.session(cookieFrom(response))).user).toMatchObject({ hasGoogle: true, hasPassword: false, emailVerified: true });
    expect((await s.session(squatter)).user).toBeNull();
  });

  it.each([
    { email: ADA },
    { email: ADA, hd: '' },
    { email: 'ada_example@gmail.com.example.com' },
    { email: 'ada_example@sub.gmail.com' },
  ])('asks for the password where Google does not host the address: %o', async (person) => {
    const s = await setup();
    const cookie = await s.join(person.email);
    const before = await users(s);
    const response = await s.google({ sub: '1001', ...person });
    expect(response.headers.location).toBe(linkRequired);
    expect(String(response.headers['set-cookie'])).not.toContain('azp_session');
    expect(await users(s)).toEqual(before);
    expect((await s.session(cookie)).user).toMatchObject({ hasGoogle: false, hasPassword: true });
    // The one who does know the password links the two, as before.
    const linked = await s.login(person.email, PASSWORD, cookieFrom(response, 'azp_link'));
    expect(linked.json().user).toMatchObject({ hasGoogle: true, hasPassword: true });
  });

  it('makes the owner an administrator only through ADMIN_EMAILS', async () => {
    const s = await setup({ config: { adminEmails: [ADA] } as AppOptions['config'] });
    await s.join();
    const response = await s.google(owner);
    expect((await s.session(cookieFrom(response))).user).toMatchObject({ isAdmin: true, hasPassword: false });
  });

  it('asks for the password of a confirmed address', async () => {
    const s = await setup();
    const cookie = await s.join();
    await s.post('/verify', { token: linkIn(s.sent[0]).token });
    const response = await s.google(owner);
    expect(response.headers.location).toBe(linkRequired);
    expect((await s.session(cookie)).user).toMatchObject({ hasGoogle: false, hasPassword: true });
  });

  it('asks for the password when account emails are off', async () => {
    const s = await setup({ mail: null });
    const cookie = await s.join();
    const response = await s.google(owner);
    expect(response.headers.location).toBe(linkRequired);
    expect((await s.session(cookie)).user).toMatchObject({ hasGoogle: false, emailVerified: false });
    // Linking with the password then confirms the address.
    const linked = await s.login(ADA, PASSWORD, cookieFrom(response, 'azp_link'));
    expect(linked.json().user).toMatchObject({ hasGoogle: true, hasPassword: true, emailVerified: true });
  });

  it('never takes the account of a local server’s owner', async () => {
    const s = await setup({ hosted: false });
    const cookie = await s.join();
    expect(linkIn(s.sent[0]).page).toBe('http://127.0.0.1:4310/verify-email');
    const before = await users(s);
    const response = await s.google(owner);
    expect(response.headers.location).toBe(linkRequired);
    expect(await users(s)).toEqual(before);
    expect((await s.session(cookie)).user).toMatchObject({ isAdmin: true, hasPassword: true, hasGoogle: false });
    expect((await s.login()).statusCode).toBe(200);
  });

  it('never takes an account linked to another Google id', async () => {
    const s = await setup();
    await s.google(owner);
    await s.db().run('UPDATE users SET email_verified_at = NULL');
    const response = await s.google({ sub: '2002', email: ADA });
    expect(response.headers.location).toBe('/login?error=google_failed&next=%2Fdashboard');
    expect((await users(s))[0]).toMatchObject({ google_sub: '1001' });
  });
});
