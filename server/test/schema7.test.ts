/** The upgrade from version 6, with real data, and what the version before it does on the result. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { AttemptResult, AttemptSession, AuthState, Dashboard, SessionInfo } from '../../shared/contract.js';
import { MIGRATIONS } from '../src/db/database.js';
import { hashPassword } from '../src/domain/password.js';
import { connect, hosted, openTestDatabase } from './driver.js';
import { generated, many, PASSWORD, tempDir } from './helpers.js';
import { setup, useRound2 } from './round2.js';

useRound2();

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const version = hosted ? 'SELECT version FROM schema_version' : 'SELECT user_version AS version FROM pragma_user_version';
const quoted = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'`;

const snapshot = (number: number) => {
  const question = generated(number) as { validation: object };
  return quoted({ ...question, validation: { ...question.validation, history: [] } });
};
const attempt = (id: string, status: string, submitted: string, score: string) => `
  INSERT INTO attempts (id, user_id, exam_code, certification_title, mode, config, status, started_at, submitted_at, total, score_percent, groups)
  VALUES ('${id}', 'u1', 'AI-200', 'AI-200 certification', 'custom',
    ${quoted({ examCode: 'AI-200', mode: 'custom', domainIds: [], objectiveIds: [], difficulties: [], questionCount: 1, timeLimitMinutes: null, shuffleQuestions: false, shuffleOptions: false })},
    '${status}', '2026-12-28T10:00:00.000Z', ${submitted}, 1, ${score}, '[]');`;
const item = (attemptId: string, number: number, answer: string, outcome: string) => `
  INSERT INTO attempt_items (attempt_id, position, question_id, domain_id, domain_name, objective_id, objective_name, snapshot, answer, outcome)
  VALUES ('${attemptId}', 0, 'ai-200-g00${number}', 'ai-200-d1', 'Domain 1', 'ai-200-d1-o1', 'Objective 1.1', ${snapshot(number)}, ${answer}, ${outcome});`;

async function rows(passwordHash: string): Promise<string> {
  const answered = quoted({ type: 'choice', optionIds: ['b'] });
  return `
    INSERT INTO users (id, email, name, password_hash, google_sub, is_admin, created_at, email_verified_at)
    VALUES ('u1', 'ada@example.com', 'Ada', '${passwordHash}', NULL, 1, '2026-12-01T00:00:00.000Z', NULL),
           ('u2', 'bob@example.com', 'Bob', NULL, 's2', 0, '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
    INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at)
    VALUES ('${sha('live')}', 'u1', '2026-12-20T00:00:00.000Z', '2027-01-20T00:00:00.000Z'),
           ('${sha('bob')}', 'u2', '2026-12-21T00:00:00.000Z', '2027-01-21T00:00:00.000Z'),
           ('${sha('old')}', 'u1', '2026-10-01T00:00:00.000Z', '2026-10-31T00:00:00.000Z');
    INSERT INTO email_tokens (token_hash, user_id, email, purpose, expires_at) VALUES ('t', 'u1', 'ada@example.com', 'reset', '2099');
    INSERT INTO rate_limits (key, hits, expires_at) VALUES ('k', 1, 9999999999999);
    INSERT INTO reviews (question_id, status, note, at) VALUES ('ai-200-g002', 'outdated', 'kept', '2026-12-10T00:00:00.000Z');
    ${attempt('done', 'submitted', `'2026-12-28T10:05:00.000Z'`, '100')}
    ${item('done', 1, answered, `'correct'`)}
    ${attempt('open', 'in-progress', 'NULL', 'NULL')}
    ${item('open', 2, 'NULL', 'NULL')}`;
}

/** A database as version 6 left it. */
async function versionSix(): Promise<string> {
  const dbPath = path.join(tempDir(), 'v6.db');
  const schemas = MIGRATIONS.slice(0, 6).map((m) => (typeof m === 'string' ? m : m.schema));
  const data = await rows(await hashPassword(PASSWORD));
  if (hosted) {
    const old = await connect(dbPath);
    await old.executeMultiple(
      `${schemas.join(';\n')};
       CREATE TABLE schema_version (version INTEGER NOT NULL);
       INSERT INTO schema_version (version) VALUES (6);
       ${data}`,
    );
    old.close();
  } else {
    const old = new DatabaseSync(dbPath);
    for (const schema of schemas) old.exec(schema);
    old.exec(`PRAGMA user_version = 6; ${data}`);
    old.close();
  }
  return dbPath;
}

/** The statements with which the version before this one writes what this one changed the tables of. */
const VERSION_SIX_WRITES = [
  `INSERT INTO users (id, email, name, password_hash, google_sub, is_admin, created_at, email_verified_at)
   VALUES ('u3', 'cy@example.com', 'Cy', NULL, NULL, 0, 'then', NULL)`,
  `INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at)
   SELECT 'new', id, 'then', '2099' FROM users WHERE id = 'u3'`,
  `INSERT INTO attempts (id, user_id, exam_code, certification_title, mode, config, status, started_at, deadline_at, total, groups)
   SELECT 'a3', 'u3', 'AI-200', 't', 'custom', '{}', 'in-progress', 'then', NULL, 1, '[]'`,
  `INSERT INTO attempt_items (attempt_id, position, question_id, domain_id, domain_name, objective_id, objective_name, snapshot)
   SELECT 'a3', 0, 'q', 'd', 'D', 'o', 'O', '{}' WHERE EXISTS (SELECT 1 FROM attempts WHERE id = 'a3')`,
  `UPDATE attempt_items SET answer = NULL, flagged = 1 WHERE attempt_id = 'a3' AND question_id = 'q'`,
  `DELETE FROM user_sessions WHERE expires_at <= '2026'`,
];

describe('the upgrade from version 6', () => {
  it('keeps everything, and leaves people signed in', async () => {
    const dbPath = await versionSix();
    const s = await setup({ dbPath, fixture: { questions: many(1, 3) } });
    expect(await s.db().get(version)).toEqual({ version: MIGRATIONS.length });
    const cookie = 'azp_session=live';

    const state = (await s.request<AuthState>({ url: '/auth/session', cookie })).body;
    expect(state.user).toMatchObject({ id: 'u1', isAdmin: true, twoFactor: { enabled: false } });
    const sessions = (await s.request<SessionInfo[]>({ url: '/account/sessions', cookie })).body;
    expect(sessions).toEqual([
      {
        id: expect.stringMatching(/^[0-9a-f]{32}$/),
        device: 'Unknown device',
        createdAt: '2026-12-20T00:00:00.000Z',
        lastSeenAt: s.clock.now().toISOString(),
        current: true,
      },
    ]);
    expect((await s.request({ url: '/admin/summary', cookie })).status).toBe(200);
    expect((await s.request({ url: '/auth/session', cookie: 'azp_session=old' })).body.user).toBeNull();

    const result = (await s.request<AttemptResult>({ url: '/attempts/done/result', cookie })).body;
    expect(result.summary).toMatchObject({ scorePercent: 100, study: false, passedBenchmark: true });
    expect(result.config.study).toBe(false);
    const open = (await s.request<AttemptSession>({ url: '/attempts/open', cookie })).body;
    expect([open.config.study, open.checked]).toEqual([false, {}]);
    const check = await s.request({
      method: 'POST',
      url: '/attempts/open/items/ai-200-g002/check',
      cookie,
      body: { answer: { type: 'choice', optionIds: ['a'] } },
    });
    expect(check.body.error.code).toBe('NOT_STUDY');
    const dashboard = (await s.request<Dashboard>({ url: '/dashboard', cookie })).body;
    expect(dashboard.totals).toMatchObject({ examsCompleted: 1, averageScore: 100 });
    expect(await s.rows('SELECT key FROM rate_limits')).not.toEqual([]);
    expect(await s.rows('SELECT note FROM reviews')).toEqual([{ note: 'kept' }]);
    // Ids are each their own.
    const ids = await s.rows<{ id: string }>('SELECT id FROM user_sessions');
    expect(new Set(ids.map((r) => r.id)).size).toBe(ids.length);
  });

  it('still takes what the version before writes, should the two run side by side', async () => {
    const db = await openTestDatabase(await versionSix());
    try {
      for (const statement of VERSION_SIX_WRITES) await db.run(statement);
      expect(await db.get(`SELECT id, device FROM user_sessions WHERE token_hash = 'new'`)).toEqual({ id: null, device: null });
    } finally {
      await db.close();
    }
  });

  // Hosted only: the local driver keeps its version elsewhere.
  it.runIf(hosted)('can be taken back by the documented statements, keeping what version 6 had', async () => {
    const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
    const statements = /BEGIN; DROP INDEX user_sessions_id;.*?UPDATE schema_version SET version = 6; COMMIT;/.exec(readme)![0];
    const dbPath = await versionSix();
    const read = async (text: string) => {
      const client = await connect(dbPath);
      try {
        return (await client.execute(text)).rows.map((row) => ({ ...row }));
      } finally {
        client.close();
      }
    };
    const queries = [
      'SELECT type, name, sql FROM sqlite_master ORDER BY name',
      'SELECT * FROM users ORDER BY id',
      'SELECT * FROM user_sessions ORDER BY token_hash',
      'SELECT * FROM attempt_items ORDER BY attempt_id',
    ];
    const before = [];
    for (const query of queries) before.push(await read(query));

    await (await openTestDatabase(dbPath)).close();
    const client = await connect(dbPath);
    await client.executeMultiple(statements);
    client.close();

    expect(await read(version)).toEqual([{ version: 6 }]);
    for (const [i, query] of queries.entries()) expect(await read(query), query).toEqual(before[i]);
    // And forward again.
    await (await openTestDatabase(dbPath)).close();
    expect(await read(version)).toEqual([{ version: MIGRATIONS.length }]);
  });
});

describe('the indexes', () => {
  it.each([
    'DELETE FROM user_sessions WHERE expires_at <= ?',
    'DELETE FROM oauth_flows WHERE expires_at <= ?',
    'DELETE FROM pending_links WHERE expires_at <= ?',
    'DELETE FROM email_tokens WHERE expires_at <= ?',
    'DELETE FROM unsubscribe_tokens WHERE expires_at <= ?',
    `SELECT p.*, u.email, u.reminded_on FROM study_plans p JOIN users u ON u.id = p.user_id
     WHERE p.reminders = 1 AND u.email_verified_at IS NOT NULL ORDER BY COALESCE(u.reminded_on, ''), u.id, p.exam_code`,
    `SELECT a.exam_code, i.question_id FROM attempts a JOIN attempt_items i ON i.attempt_id = a.id
     WHERE a.user_id = ? AND a.exam_code IN (SELECT value FROM json_each(?))
       AND (a.status = 'in-progress' OR a.submitted_at >= ?) AND (a.status = 'submitted' OR i.checked_at IS NOT NULL)`,
    'SELECT id FROM user_sessions WHERE user_id = ? AND expires_at > ?',
    'DELETE FROM user_sessions WHERE id = ? AND user_id = ?',
  ])('serve %s', async (statement) => {
    const db = await openTestDatabase(path.join(tempDir(), 'plan.db'));
    try {
      const args = Array.from({ length: statement.split('?').length - 1 }, () => '[]');
      const plan = (await db.all(`EXPLAIN QUERY PLAN ${statement}`, ...args)).map((row) => String(row.detail));
      // A scan of a whole table; reading a partial index through is not one.
      expect(plan.filter((line) => /^SCAN (?!json_each)(?!p USING)/.test(line))).toEqual([]);
      expect(plan.join(' ')).toContain('USING');
    } finally {
      await db.close();
    }
  });
});
