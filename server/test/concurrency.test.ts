/**
 * Several servers on one database, and requests that overlap. Runs on both drivers; only the hosted one
 * gives each server its own connection to race with.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { AttemptResult, AttemptSession } from '../../shared/contract.js';
import { buildApp } from '../src/app.js';
import { loadContent } from '../src/content/loader.js';
import { MIGRATIONS, type Database } from '../src/db/database.js';
import { AttemptRepository } from '../src/repo/attempts.js';
import { BankRepository } from '../src/repo/bank.js';
import { databaseFor, hosted, openTestDatabase, query } from './driver.js';
import {
  choose,
  client,
  config,
  cookieFrom,
  EXAM,
  FakeClock,
  generated,
  many,
  PASSWORD,
  removeTempDirs,
  signUp,
  tempDir,
  writeContent,
  writeJson,
  type Fixture,
} from './helpers.js';

const plain: Fixture = { questions: many(1, 10) };
const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const each of open.splice(0)) await each.close();
});
afterAll(removeTempDirs);

/** A fresh database, and as many servers on it as asked for, started at the same moment. */
async function servers(count = 2, fixture = plain) {
  const contentDir = writeContent(fixture);
  const dbPath = path.join(tempDir(), 'shared.db');
  const clock = new FakeClock();
  const start = async (): Promise<FastifyInstance> => {
    const app = await buildApp({
      ...databaseFor(dbPath),
      config: { contentDir, dbPath, webDist: path.join(contentDir, 'no-web') },
      clock: clock.now,
    });
    open.push(app);
    return app;
  };
  // The embedded stand-in for the hosted server cannot set its journal mode itself; readers need WAL.
  if (hosted) {
    const db = await openTestDatabase(dbPath);
    if (!process.env.LIBSQL_TEST_URL) await db.all('PRAGMA journal_mode = WAL');
    await db.close();
  }
  const apps = await Promise.all(Array.from({ length: count }, start));
  return { apps, contentDir, dbPath, clock };
}

async function pair() {
  const shared = await servers(2);
  const [a, b] = shared.apps as [FastifyInstance, FastifyInstance];
  const cookie = await signUp(a);
  return { ...shared, a: client(a, cookie), b: client(b, cookie) };
}

describe('two servers on one database', () => {
  it('start together: one schema and one complete bank', async () => {
    const { apps, dbPath } = await servers(3);
    expect(await query(dbPath, 'SELECT COUNT(*) AS n FROM questions')).toEqual([{ n: 10 }]);
    if (hosted) expect(await query(dbPath, 'SELECT version FROM schema_version')).toEqual([{ version: MIGRATIONS.length }]);
    for (const app of apps) {
      const list = (await app.inject({ url: '/api/certifications', headers: { host: 'localhost' } })).json();
      expect(list[0]).toMatchObject({ examCode: EXAM, eligibleQuestions: 10 });
    }
  });

  it('share sessions and attempts', async () => {
    const { a, b } = await pair();
    const session = (await a<AttemptSession>('POST', '/attempts', config())).body;
    const id = session.questions[0]!.id;
    expect((await b('PUT', `/attempts/${session.id}/items/${id}`, { answer: choose('b'), flagged: true })).status).toBe(200);
    const seen = (await a<AttemptSession>('GET', `/attempts/${session.id}`)).body;
    expect(seen.items.find((i) => i.questionId === id)).toEqual({ questionId: id, answer: choose('b'), flagged: true });
    expect((await b<AttemptResult>('POST', `/attempts/${session.id}/submit`, {})).body.correct).toBe(1);
    expect((await a('GET', `/attempts/${session.id}`)).status).toBe(409);
  });

  it('give one address to one account when both are asked at once', async () => {
    const { apps, dbPath } = await servers(2);
    for (let round = 0; round < 3; round++) {
      const email = `ada${round}@example.com`;
      const answers = await Promise.all(
        apps.map((app) =>
          app.inject({ method: 'POST', url: '/api/auth/signup', payload: { name: 'Ada', email, password: PASSWORD } }),
        ),
      );
      expect(answers.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect(answers.find((r) => r.statusCode === 409)!.json().error.code).toBe('EMAIL_TAKEN');
      expect(cookieFrom(answers.find((r) => r.statusCode === 201)!)).toBeTruthy();
    }
    expect(await query(dbPath, 'SELECT email FROM users')).toHaveLength(3);
    // Only one of the accounts was the first.
    expect(await query(dbPath, 'SELECT id FROM users WHERE is_admin = 1')).toHaveLength(1);
  });

  /**
   * Has `other` happen between the reading and the writing of the request that next calls `step`. If
   * `other` needs the write lock it cannot finish before that request has, so it is not waited for long.
   */
  function meanwhile<T>(step: 'finalize' | 'saveItem', other: () => Promise<T>): () => Promise<T> {
    // Taken here, so that `other` is not part of a transaction the step is running in.
    const outside = AsyncLocalStorage.snapshot();
    const original = AttemptRepository.prototype[step] as (...args: unknown[]) => Promise<unknown>;
    let result: Promise<T> | undefined;
    vi.spyOn(AttemptRepository.prototype, step).mockImplementationOnce(async function (this: AttemptRepository, ...args: unknown[]) {
      result = outside(other);
      await Promise.race([result, sleep(200)]);
      return original.apply(this, args) as never;
    });
    return () => {
      expect(result, `${step} was not reached`).toBeDefined();
      return result!;
    };
  }

  /** An attempt on server A with its first four answers right. */
  async function answered() {
    const shared = await pair();
    const session = (await shared.a<AttemptSession>('POST', '/attempts', config({ timeLimitMinutes: 5 }))).body;
    for (const q of session.questions.slice(0, 4)) {
      await shared.a('PUT', `/attempts/${session.id}/items/${q.id}`, { answer: choose('b'), flagged: false });
    }
    const last = session.questions[9]!.id;
    const url = `/attempts/${session.id}`;
    return {
      ...shared,
      url,
      last,
      save: (call: typeof shared.a) => call('PUT', `${url}/items/${last}`, { answer: choose('b'), flagged: false }),
      submit: (call: typeof shared.a) => call<AttemptResult>('POST', `${url}/submit`, {}),
    };
  }

  /** The answer, its grade and the score must tell the same story. */
  function expectConsistent(result: AttemptResult, last: string, landed: boolean): void {
    const item = result.items.find((i) => i.question.id === last)!;
    expect([item.answer, item.outcome]).toEqual(landed ? [choose('b'), 'correct'] : [null, 'unanswered']);
    expect(result).toMatchObject(landed ? { correct: 5, scorePercent: 50 } : { correct: 4, scorePercent: 40 });
  }

  it('grade an attempt once when it is submitted twice at the same moment', async () => {
    const { a, b, save, submit } = await answered();
    const other = meanwhile('finalize', async () => {
      // A save and a second submission, both arriving while the first is grading.
      const saved = save(b);
      return [await submit(b), await saved] as const;
    });
    const first = await submit(a);
    const [second, saved] = await other();
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body).toEqual(first.body);
    expect(saved).toMatchObject({ status: 409, body: { error: { code: 'ATTEMPT_FINISHED' } } });
    expectConsistent(first.body, first.body.items[9]!.question.id, false);
  });

  it('never accept an answer that the grading did not see', async () => {
    const { a, b, last, save, submit } = await answered();
    const other = meanwhile('finalize', () => save(b));
    const submitted = await submit(a);
    const saved = await other();
    expect(saved).toMatchObject({ status: 409, body: { error: { code: 'ATTEMPT_FINISHED' } } });
    expectConsistent(submitted.body, last, false);
    expectConsistent((await a<AttemptResult>('GET', `/attempts/${submitted.body.summary.id}/result`)).body, last, false);
  });

  it('never let an answer land after the attempt was submitted', async () => {
    const { a, b, url, last, save, submit } = await answered();
    // The save has seen the attempt open; the submission completes before it writes.
    const other = meanwhile('saveItem', () => submit(b));
    const saved = await save(a);
    expect((await other()).status).toBe(200);
    expect(saved).toMatchObject({ status: 409, body: { error: { code: 'ATTEMPT_FINISHED' } } });
    expectConsistent((await a<AttemptResult>('GET', `${url}/result`)).body, last, false);
  });

  it.each([
    ['discarded', (b: Awaited<ReturnType<typeof answered>>['b'], url: string) => b('DELETE', url), 204],
    ['reset', (b: Awaited<ReturnType<typeof answered>>['b']) => b('POST', '/progress/reset', { examCode: null, confirm: 'RESET' }), 200],
  ] as const)('answer 404 to a save of an attempt just %s', async (_label, remove, status) => {
    const { a, b, dbPath, url, save } = await answered();
    const other = meanwhile('saveItem', () => remove(b, url));
    const saved = await save(a);
    expect((await other()).status).toBe(status);
    expect(saved).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } });
    expect(await query(dbPath, 'SELECT * FROM attempt_items')).toEqual([]);
  });

  it('keep a submit and a reset that overlap apart', async () => {
    const { a, b, dbPath, submit } = await answered();
    const other = meanwhile('finalize', () => b('POST', '/progress/reset', { examCode: null, confirm: 'RESET' }));
    const submitted = await submit(a);
    expect((await other()).status).toBe(200);
    // The reset waited for the grading, then removed the attempt, perhaps before its result was read.
    expect([200, 404]).toContain(submitted.status);
    expect(await query(dbPath, 'SELECT * FROM attempt_items')).toEqual([]);
  });
});

describe('transactions', () => {
  async function database(): Promise<Database> {
    const dbPath = path.join(tempDir(), 'tx.db');
    const db = await openTestDatabase(dbPath);
    open.push(db);
    if (hosted && !process.env.LIBSQL_TEST_URL) await db.all('PRAGMA journal_mode = WAL');
    return db;
  }
  const insert = (db: Database, key: string) => db.run("INSERT INTO bank_state (key, value) VALUES (?, 'x')", key);
  const keys = async (db: Database) => (await db.all('SELECT key FROM bank_state ORDER BY key')).map((r) => r.key);
  const gate = () => {
    let release!: () => void;
    const passed = new Promise<void>((resolve) => (release = resolve));
    return { passed, release };
  };

  it('keep what others ask for out of an open one, also when it rolls back', async () => {
    const db = await database();
    const entered = gate();
    const leave = gate();
    const failing = db.transaction(async () => {
      await insert(db, 'inside');
      entered.release();
      await leave.passed;
      expect(await keys(db)).toEqual(['inside']);
      throw new Error('boom');
    });
    await entered.passed;
    // Asked for while the transaction is open, by a caller that is not part of it.
    const outsideRead = keys(db);
    const outsideWrite = insert(db, 'outside');
    leave.release();
    await expect(failing).rejects.toThrow('boom');
    await outsideWrite;
    expect(await outsideRead).not.toContain('inside');
    expect(await keys(db)).toEqual(['outside']);
  });

  it('commit everything or nothing, and join an enclosing one', async () => {
    const db = await database();
    await db.transaction(async () => {
      await insert(db, 'a');
      await db.transaction(() => insert(db, 'b'));
    });
    await expect(
      db.transaction(async () => {
        await db.transaction(() => insert(db, 'c'));
        await insert(db, 'a');
      }),
    ).rejects.toThrow('UNIQUE constraint failed: bank_state.key');
    await expect(db.batch([{ sql: "INSERT INTO bank_state VALUES ('d', 'x')", args: [] }, { sql: 'nonsense', args: [] }])).rejects.toThrow();
    expect(await keys(db)).toEqual(['a', 'b']);
  });

  it('refuse a query that was left running after the end', async () => {
    const db = await database();
    const later = gate();
    let stray!: Promise<unknown>;
    await db.transaction(async () => {
      stray = later.passed.then(() => insert(db, 'late'));
    });
    later.release();
    await expect(stray).rejects.toThrow('outlived its transaction');
  });
});

describe('seeding', () => {
  async function stored() {
    const contentDir = writeContent(plain);
    const dbPath = path.join(tempDir(), 'seed.db');
    const db = await openTestDatabase(dbPath);
    open.push(db);
    if (hosted && !process.env.LIBSQL_TEST_URL) await db.all('PRAGMA journal_mode = WAL');
    const bank = new BankRepository(db);
    const rewrite = (questions: unknown[]) =>
      writeJson(contentDir, 'generated/ai-200-a.json', { examCode: EXAM, groups: [], questions });
    return { db, bank, rewrite, seed: () => bank.seed(loadContent(contentDir)) };
  }

  it('writes nothing when nothing changed, and applies every change', async () => {
    const { db, bank, rewrite, seed } = await stored();
    expect((await seed()).written).toBe(true);
    // A mark that only a rewrite would remove.
    await db.run("UPDATE questions SET topic = 'mark' WHERE id = 'ai-200-g001'");
    const marked = async () => (await db.get("SELECT topic FROM questions WHERE id = 'ai-200-g001'"))!.topic;
    expect((await seed()).written).toBe(false);
    expect(await marked()).toBe('mark');

    rewrite([...many(1, 10), generated(11)]);
    expect((await seed()).written).toBe(true);
    expect(await marked()).toBe('Fixture');
    expect((await bank.eligible(EXAM)).length).toBe(11);

    await bank.saveAdmin([], [generated(50) as never]);
    expect((await seed()).written).toBe(true);
    expect((await seed()).written).toBe(false);
    expect((await bank.eligible(EXAM)).length).toBe(12);
  });

  it('keeps reporting what happened to imports when it has nothing to write', async () => {
    const { bank, rewrite, seed } = await stored();
    await seed();
    await bank.saveAdmin([], [generated(1) as never]);
    rewrite(many(1, 10));
    expect(await seed()).toMatchObject({ shadowed: ['ai-200-g001'] });
    expect(await seed()).toMatchObject({ shadowed: ['ai-200-g001'], written: false });
  });

  it('never shows a reader part of a bank', async () => {
    const { bank, rewrite, seed } = await stored();
    await seed();
    rewrite(many(1, 40));
    let done = false;
    const seen = new Set<number>();
    const watch = (async () => {
      while (!done) {
        seen.add((await bank.eligible(EXAM)).length);
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();
    await seed();
    seen.add((await bank.eligible(EXAM)).length);
    done = true;
    await watch;
    expect([...seen].filter((n) => n !== 10 && n !== 40)).toEqual([]);
    expect(seen).toContain(40);
  });
});
