/** The mail settings, the SMTP connection and `npm run check:mail`, and the upgrade to database version 6. */
import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { loadConfig, type MailSettings } from '../src/config.js';
import { MIGRATIONS } from '../src/db/database.js';
import { checkMail, explainMailError, smtpOptions, smtpTransport } from '../src/services/mail.js';
import { connect, hosted, openTestDatabase } from './driver.js';
import { removeTempDirs, tempDir } from './helpers.js';

const set = { MAIL_USER: 'sender@example.com', MAIL_PASSWORD: 'smtp-secret-password' };
const settings: MailSettings = {
  host: '127.0.0.1',
  port: 587,
  user: set.MAIL_USER,
  password: set.MAIL_PASSWORD,
  from: set.MAIL_USER,
};

const servers: Server[] = [];
const sockets: Socket[] = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const server of servers.splice(0)) server.close();
});
afterAll(removeTempDirs);

describe('mail settings', () => {
  it('default to Zoho over TLS, from the address that signs in', () => {
    expect(loadConfig(set)).toMatchObject({
      mail: { host: 'smtp.zoho.com', port: 465, user: set.MAIL_USER, password: set.MAIL_PASSWORD, from: set.MAIL_USER },
      mailProblem: null,
    });
    const other = { ...set, MAIL_HOST: ' smtp.zoho.eu ', MAIL_PORT: '587', MAIL_FROM: 'alias@example.com' };
    expect(loadConfig(other).mail).toMatchObject({ host: 'smtp.zoho.eu', port: 587, from: 'alias@example.com' });
    expect(loadConfig({})).toMatchObject({ mail: null, mailProblem: null });
    expect(loadConfig({ MAIL_USER: '', MAIL_PASSWORD: ' ' })).toMatchObject({ mail: null, mailProblem: null });
  });

  it('turn mail off with a reason when they are half set or wrong, without stopping the server', () => {
    const problems: [NodeJS.ProcessEnv, string][] = [
      [{ MAIL_USER: set.MAIL_USER }, 'MAIL_USER and MAIL_PASSWORD have to be set together'],
      [{ MAIL_PASSWORD: set.MAIL_PASSWORD }, 'MAIL_USER and MAIL_PASSWORD have to be set together'],
      [{ MAIL_HOST: 'smtp.zoho.eu' }, 'MAIL_USER and MAIL_PASSWORD are not set'],
      [{ ...set, MAIL_PORT: 'ssl' }, 'MAIL_PORT'],
      [{ ...set, MAIL_PORT: '70000' }, 'MAIL_PORT'],
      [{ ...set, MAIL_FROM: 'ChampionCert <a@example.com>' }, 'MAIL_FROM'],
      [{ ...set, MAIL_USER: 'emailapikey' }, 'MAIL_FROM'],
    ];
    for (const [env, problem] of problems) {
      const config = loadConfig(env);
      expect(config.mail, JSON.stringify(env)).toBeNull();
      expect(config.mailProblem).toContain(problem);
      expect(config.mailProblem).not.toContain(set.MAIL_PASSWORD);
    }
  });
});

describe('the SMTP connection', () => {
  it('uses TLS from the start on 465, insists on STARTTLS elsewhere, and always checks the certificate', () => {
    expect(smtpOptions({ ...settings, port: 465 })).toMatchObject({ secure: true, requireTLS: false });
    expect(smtpOptions({ ...settings, port: 587 })).toMatchObject({ secure: false, requireTLS: true });
    for (const port of [25, 465, 587]) expect(smtpOptions({ ...settings, port }).tls).toEqual({ rejectUnauthorized: true });
    expect(smtpOptions(settings).socketTimeout).toBeGreaterThan(0);
  });

  it('sends no password to a server that offers no encryption', async () => {
    const heard: string[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
      socket.write('220 test ESMTP\r\n');
      socket.on('data', (data) => {
        const line = String(data);
        heard.push(line);
        if (/^EHLO/i.test(line)) socket.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n');
        else socket.write('502 not implemented\r\n');
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const transport = smtpTransport({ ...settings, port: (server.address() as AddressInfo).port });
    await expect(transport.verify!()).rejects.toMatchObject({ code: 'ETLS' });
    expect(heard.join('')).toContain('STARTTLS');
    expect(heard.join('')).not.toMatch(/AUTH /);
  });
});

describe('check:mail', () => {
  it('signs in, sends one message and says so', async () => {
    const calls: unknown[] = [];
    const said: string[] = [];
    await checkMail(settings, 'to@example.com', (line) => said.push(line), {
      verify: async () => void calls.push('verify'),
      sendMail: async (message) => void calls.push(message),
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ to: { address: 'to@example.com' }, from: { address: settings.from, name: 'ChampionCert' } });
    expect(said.join('\n')).toContain('Signed in to 127.0.0.1:587');
    expect(said.join('\n')).toContain('to@example.com');
    expect(said.join('\n')).not.toContain(settings.password);
  });

  it('explains a failure without ever printing the password', () => {
    const base64 = Buffer.from(settings.password).toString('base64');
    const error = Object.assign(new Error(`535 bad ${settings.password} ${base64}`), { code: 'EAUTH' });
    const told = explainMailError(error, settings.password);
    expect(told).toContain('app-specific password');
    expect(told).toContain('535 bad [redacted] [redacted]');
    expect(explainMailError(new Error('plain'), '')).toBe('plain');
    expect(explainMailError(Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), 'p')).toContain('did not answer');
  });
});

describe('the upgrade from version 5 to 6', () => {
  const version = hosted ? 'SELECT version FROM schema_version' : 'SELECT user_version AS version FROM pragma_user_version';
  const rows = `
    INSERT INTO users (id, email, name, password_hash, google_sub, is_admin, created_at)
    VALUES ('u1', 'password@example.com', 'P', 'hash', NULL, 1, '2026-12-01T00:00:00.000Z'),
           ('u2', 'google@example.com', 'G', NULL, 's2', 0, '2026-12-02T00:00:00.000Z'),
           ('u3', 'linked@example.com', 'L', 'hash', 's3', 0, '2026-12-03T00:00:00.000Z');
    INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at) VALUES ('t', 'u1', 'then', '2099');
    INSERT INTO attempts (id, exam_code, certification_title, mode, config, status, started_at, total, groups, user_id)
    VALUES ('a1', 'AI-200', 'T', 'custom', '{}', 'in-progress', 'then', 1, '[]', 'u1');
    INSERT INTO rate_limits (key, hits, expires_at) VALUES ('k', 1, 9999999999999);`;

  /** A database as version 5 left it, with some of everything that belongs to a person. */
  async function versionFive(): Promise<string> {
    const dbPath = path.join(tempDir(), 'v5.db');
    const schemas = MIGRATIONS.slice(0, 5).map((m) => (typeof m === 'string' ? m : m.schema));
    if (hosted) {
      const old = await connect(dbPath);
      await old.executeMultiple(
        `${schemas.join(';\n')};
         CREATE TABLE schema_version (version INTEGER NOT NULL);
         INSERT INTO schema_version (version) VALUES (5);
         ${rows}`,
      );
      old.close();
    } else {
      const old = new DatabaseSync(dbPath);
      for (const schema of schemas) old.exec(schema);
      old.exec(`PRAGMA user_version = 5; ${rows}`);
      old.close();
    }
    return dbPath;
  }

  it('keeps the data and counts the addresses Google is linked to as verified', async () => {
    const db = await openTestDatabase(await versionFive());
    try {
      expect(await db.get(version)).toEqual({ version: MIGRATIONS.length });
      expect(await db.all('SELECT id, password_hash, is_admin, email_verified_at FROM users ORDER BY id')).toEqual([
        { id: 'u1', password_hash: 'hash', is_admin: 1, email_verified_at: null },
        { id: 'u2', password_hash: null, is_admin: 0, email_verified_at: '2026-12-02T00:00:00.000Z' },
        { id: 'u3', password_hash: 'hash', is_admin: 0, email_verified_at: '2026-12-03T00:00:00.000Z' },
      ]);
      expect(await db.all('SELECT user_id FROM user_sessions')).toEqual([{ user_id: 'u1' }]);
      expect(await db.all('SELECT id, user_id FROM attempts')).toEqual([{ id: 'a1', user_id: 'u1' }]);
      expect(await db.all('SELECT key FROM rate_limits')).toEqual([{ key: 'k' }]);
      expect(await db.all('SELECT * FROM email_tokens')).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('leaves a database newer than the server alone, and refuses to start on it', async () => {
    const dbPath = await versionFive();
    await (await openTestDatabase(dbPath)).close();
    const newer = MIGRATIONS.length + 1;
    if (hosted) {
      const client = await connect(dbPath);
      await client.execute(`UPDATE schema_version SET version = ${newer}`);
      client.close();
    } else {
      const db = new DatabaseSync(dbPath);
      db.exec(`PRAGMA user_version = ${newer}`);
      db.close();
    }
    await expect(openTestDatabase(dbPath)).rejects.toThrow(`Database version ${newer} is newer than this server understands`);
  });
});
