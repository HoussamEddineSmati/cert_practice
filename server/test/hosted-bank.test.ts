/**
 * A hosted server never rewrites a stored question bank when it starts; only `check:database` does. It fills
 * an empty one, serves any other as it is, and must cope with one older than the content it was deployed with.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { CertificationDetail, CertificationSummary, SampleQuiz } from '../../shared/contract.js';
import { buildApp } from '../src/app.js';
import { loadContent } from '../src/content/loader.js';
import { sql, type Database } from '../src/db/database.js';
import { hostedHandler } from '../src/hosted.js';
import { BankRepository } from '../src/repo/bank.js';
import { PUBLIC_CACHE_MS } from '../src/services/catalog.js';
import { hosted, openTestDatabase } from './driver.js';
import {
  client,
  config,
  EXAM,
  FakeClock,
  generated,
  group,
  many,
  OTHER,
  removeTempDirs,
  signUp,
  tempDir,
  writeContent,
  writeJson,
  type Fixture,
} from './helpers.js';

/** For the test of the hosted entry point: what stands in for Turso, and where its app logs. */
const entry = vi.hoisted(() => ({ open: undefined as undefined | (() => Promise<any>), logged: [] as string[] }));

vi.mock('../src/db/hosted.js', async (original) => ({
  ...(await original<typeof import('../src/db/hosted.js')>()),
  openHostedDatabase: () => entry.open!(),
}));
vi.mock('../src/app.js', async (original) => {
  const real = await original<typeof import('../src/app.js')>();
  const write = (line: string) => void entry.logged.push(line);
  return {
    ...real,
    buildApp: (options: Parameters<typeof real.buildApp>[0]) =>
      real.buildApp(options.logger === true ? { ...options, logger: { write } } : options),
  };
});

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const resource of open.splice(0)) await resource.close();
});
afterAll(removeTempDirs);

const SCENARIO = 'ai-200-scn-1';
const members = [1, 2, 3].map((n) => generated(n, { groupId: SCENARIO }));
const inOther = (n: number) => generated(n, { examCode: OTHER });

/** What the stored bank was built from. */
const older: Fixture = {
  groups: [group(SCENARIO)],
  questions: [...members, generated(11), generated(12), generated(13)],
  samples: { [EXAM]: ['ai-200-g011', 'ai-200-g012', 'ai-200-g013', 'ai-200-g001', 'ai-200-g002', 'ai-200-g003'] },
};
const listedNow = ['ai-200-g011', 'ai-200-g013', 'ai-200-g014', 'ai-200-g001', 'ai-200-g002', 'ai-200-g003'];
/** What is deployed now: a question reworded, one gone, one added, the scenario retold and a new exam. */
const newer: Fixture = {
  groups: [{ ...group(SCENARIO), sections: [{ title: 'Overview', body: 'Retold' }] }],
  questions: [...members, generated(11, { stem: 'Reworded stem' }), generated(13), generated(14)],
  samples: {
    [EXAM]: listedNow,
    [OTHER]: ['az-900-g001'],
  },
};

/** `newer` on disk; the new exam has a file of its own. */
function writeNewer(): string {
  const dir = writeContent(newer);
  writeJson(dir, 'generated/az-900-a.json', { examCode: OTHER, groups: [], questions: [inOther(1), inOther(2)] });
  return dir;
}

const newDatabase = () => path.join(tempDir(), 'hosted-bank.db');

async function database(dbPath: string): Promise<Database> {
  const db = await openTestDatabase(dbPath);
  open.push(db);
  if (hosted && !process.env.LIBSQL_TEST_URL) await db.all('PRAGMA journal_mode = WAL');
  return db;
}

/** What `npm run check:database` does to the bank. */
async function command(contentDir: string, dbPath: string) {
  return new BankRepository(await database(dbPath)).seed(loadContent(contentDir), { compare: true });
}

/** Everything kept about the bank; `row` changes whenever a row is written again. */
async function stored(dbPath: string) {
  const db = await database(dbPath);
  return {
    questions: await db.all('SELECT rowid AS row, * FROM questions ORDER BY id'),
    groups: await db.all('SELECT rowid AS row, * FROM question_groups ORDER BY id'),
    state: await db.all('SELECT key, value FROM bank_state ORDER BY key'),
    schema: await db.all('SELECT name FROM sqlite_master ORDER BY name'),
  };
}

/** Starts a server as the hosted entry point does, noting everything it asks of the database on the way. */
async function start(contentDir: string, dbPath: string, clock = new FakeClock()) {
  const logged: { level: number; msg: string }[] = [];
  const report = vi.fn(async (_error: unknown, _context: unknown) => {});
  const asked: string[] = [];
  let batches = 0;
  const app = await buildApp({
    database: async () => {
      const db = await openTestDatabase(dbPath);
      if (hosted && !process.env.LIBSQL_TEST_URL) await db.all('PRAGMA journal_mode = WAL');
      const all = db.all.bind(db);
      const batch = db.batch.bind(db);
      const run = db.run.bind(db);
      const transaction = db.transaction.bind(db);
      vi.spyOn(db, 'all').mockImplementation((text, ...args) => (asked.push(text), all(text, ...args)));
      vi.spyOn(db, 'run').mockImplementation((text, ...args) => (asked.push(text), run(text, ...args)));
      vi.spyOn(db, 'batch').mockImplementation((statements) => {
        batches += 1;
        asked.push(...statements.map((s) => s.sql));
        return batch(statements);
      });
      vi.spyOn(db, 'transaction').mockImplementation((work) => (asked.push('TRANSACTION'), transaction(work)));
      return db;
    },
    bankUpdates: 'by-command',
    config: { contentDir, dbPath, webDist: path.join(contentDir, 'no-web') },
    logger: { write: (line) => void logged.push(JSON.parse(line) as { level: number; msg: string }) },
    monitor: { report },
    clock: clock.now,
  });
  open.push(app);
  return {
    app,
    report,
    onStart: { asked: [...asked], batches },
    warnings: () => logged.filter((line) => line.level >= 40).map((line) => line.msg),
    messages: () => logged.map((line) => line.msg),
  };
}

const writesNothing = (asked: string[]) => asked.every((text) => /^\s*SELECT\b/i.test(text));
const sampleOf = (app: Awaited<ReturnType<typeof start>>['app'], exam = EXAM) =>
  client(app)<SampleQuiz>('GET', `/sample/${exam}`);
/** `[eligibleQuestions, sampleQuestions]` of an exam in the public list. */
async function counts(app: Awaited<ReturnType<typeof start>>['app'], exam = EXAM): Promise<number[]> {
  const list = (await client(app)<CertificationSummary[]>('GET', '/certifications')).body;
  const found = list.find((c) => c.examCode === exam)!;
  return [found.eligibleQuestions, found.sampleQuestions];
}

/** A database whose bank was built from `older`, and the content directory now deployed. */
async function deployedAhead() {
  const dbPath = newDatabase();
  await command(writeContent(older), dbPath);
  return { dbPath, contentDir: writeNewer() };
}

describe('a hosted server starting', () => {
  it('fills an empty bank, without a warning', async () => {
    const server = await start(writeContent(older), newDatabase());
    expect(await counts(server.app)).toEqual([6, 6]);
    expect(server.warnings()).toEqual([]);
    expect(server.report).not.toHaveBeenCalled();
  });

  it('fills a bank that was emptied by hand, whatever its fingerprint says', async () => {
    const dbPath = newDatabase();
    const contentDir = writeContent(older);
    await command(contentDir, dbPath);
    const db = await database(dbPath);
    await db.batch([sql('DELETE FROM questions'), sql('DELETE FROM question_groups')]);
    expect(await counts((await start(contentDir, dbPath)).app)).toEqual([6, 6]);
  });

  it('asks once and writes nothing when the bank is current', async () => {
    const dbPath = newDatabase();
    const contentDir = writeContent(older);
    await command(contentDir, dbPath);
    const before = await stored(dbPath);

    const server = await start(contentDir, dbPath);
    expect(server.onStart.batches).toBe(1);
    expect(writesNothing(server.onStart.asked)).toBe(true);
    expect(server.warnings()).toEqual([]);
    expect(server.report).not.toHaveBeenCalled();
    expect(server.messages().join()).toContain('already up to date');
    expect(await stored(dbPath)).toEqual(before);
  });

  it('serves an older bank as it is, writes nothing, and says which command updates it', async () => {
    const { dbPath, contentDir } = await deployedAhead();
    const before = await stored(dbPath);

    const server = await start(contentDir, dbPath);
    expect(server.onStart.batches).toBe(1);
    expect(writesNothing(server.onStart.asked)).toBe(true);
    expect(server.warnings()).toEqual([expect.stringContaining('npm run check:database')]);
    expect(server.report.mock.calls).toEqual([
      [expect.objectContaining({ name: 'StaleQuestionBank' }), { kind: 'startup' }],
    ]);
    expect(await counts(server.app)).toEqual([6, 1]);
    expect(await stored(dbPath)).toEqual(before);
  });

  it('writes nothing when several start at once on an older bank', async () => {
    const { dbPath, contentDir } = await deployedAhead();
    const before = await stored(dbPath);

    const servers = await Promise.all(Array.from({ length: 5 }, () => start(contentDir, dbPath)));
    for (const server of servers) {
      expect(writesNothing(server.onStart.asked)).toBe(true);
      expect(server.warnings()).toHaveLength(1);
      expect(await counts(server.app)).toEqual([6, 1]);
    }
    expect(await stored(dbPath)).toEqual(before);
  });

  it('gets one complete bank when several start at once on an empty one', async () => {
    const dbPath = newDatabase();
    const contentDir = writeContent({ questions: many(1, 40) });
    const servers = await Promise.all(Array.from({ length: 3 }, () => start(contentDir, dbPath)));
    for (const server of servers) expect(await counts(server.app)).toEqual([40, 0]);
    expect((await stored(dbPath)).questions).toHaveLength(40);
  });

  it('leaves the bank another server filled while this one was about to', async () => {
    const dbPath = newDatabase();
    const db = await database(dbPath);
    const other = await database(dbPath);
    const batch = db.batch.bind(db);
    let filled = false;
    vi.spyOn(db, 'batch').mockImplementation(async (statements) => {
      // This server has found the bank empty and has not begun to count the writes.
      if (!filled && statements[0]!.sql.startsWith('CREATE TRIGGER')) {
        filled = true;
        await new BankRepository(other).seed(loadContent(writeContent(older)));
      }
      return batch(statements);
    });

    const report = await new BankRepository(db).seed(loadContent(writeNewer()), { onlyIfEmpty: true });
    expect(report).toMatchObject({ written: false, stale: true });
    const after = await stored(dbPath);
    expect(after.questions.map((q) => q.id)).toEqual(older.questions!.map((q) => (q as { id: string }).id).sort());
    expect(after.schema.map((row) => row.name)).not.toContain('bank_stage_v1');
  });

  it('does not take an admin import for new content, but does take an earlier version’s bank', async () => {
    const dbPath = newDatabase();
    const contentDir = writeContent(older);
    const first = await start(contentDir, dbPath);
    const admin = client(first.app, await signUp(first.app));
    const bundle = { examCode: EXAM, groups: [], questions: [generated(50)] };
    expect((await admin('POST', '/admin/import', bundle)).status).toBe(200);

    const second = await start(contentDir, dbPath);
    expect(second.warnings()).toEqual([]);
    expect(second.report).not.toHaveBeenCalled();

    // An earlier version that rewrites the bank records its own fingerprint and nothing else.
    const db = await database(dbPath);
    await db.run(`UPDATE bank_state SET value = 'previous version' WHERE key = 'fingerprint'`);
    expect((await start(contentDir, dbPath)).warnings()).toHaveLength(1);
  });
});

describe('a hosted server whose bank is older than its content', () => {
  it('samples only what is stored and listed as the content has it now', async () => {
    const { dbPath, contentDir } = await deployedAhead();
    const { app } = await start(contentDir, dbPath);

    // g011 was reworded, g012 is no longer listed, g014 is not stored and the scenario was retold.
    const response = await sampleOf(app);
    expect(response.status).toBe(200);
    expect(response.body.questions.map((q) => q.id)).toEqual(['ai-200-g013']);
    expect(response.body.groups).toEqual([]);
    const answer = JSON.stringify(response.body);
    for (const unpublished of ['Reworded stem', 'Retold', 'ai-200-g011', 'ai-200-g012', 'ai-200-g014']) {
      expect(answer).not.toContain(unpublished);
    }
  });

  it('does not sample a question the deployed content has since retired or corrected', async () => {
    const dbPath = newDatabase();
    await command(writeContent(older), dbPath);
    const validation = (status: string) => ({ ...(generated(1).validation as object), status }) as never;
    const changed = [
      generated(11, { validation: validation('outdated') }),
      generated(12, { explanation: 'Corrected explanation' }),
      generated(13),
    ];
    const samples = older.samples as Record<string, string[]>;
    const serve = async (fixture: Fixture) => {
      const { app } = await start(writeContent(fixture), dbPath);
      return (await sampleOf(app)).body;
    };
    expect((await serve({ ...older, questions: [...members, ...changed], samples })).questions.map((q) => q.id)).toEqual([
      'ai-200-g013',
      ...members.map((q) => q.id),
    ]);

    // One of the scenario: the whole group goes with it.
    for (const change of [
      { validation: validation('needs-review') },
      { optionNotes: { a: 'Corrected note' } },
      { references: [{ title: 'Corrected', url: 'https://learn.microsoft.com/azure/' }] },
    ]) {
      const questions = [generated(1, { groupId: SCENARIO, ...change }), ...members.slice(1), ...older.questions!.slice(3)];
      const body = await serve({ ...older, questions });
      expect(body.questions.map((q) => q.id), Object.keys(change)[0]).toEqual(['ai-200-g011', 'ai-200-g012', 'ai-200-g013']);
      expect(body.groups).toEqual([]);
    }
  });

  it('counts what is stored, and offers nothing of an exam that is not there yet', async () => {
    const { dbPath, contentDir } = await deployedAhead();
    const { app } = await start(contentDir, dbPath);
    const cookie = await signUp(app);
    const user = client(app, cookie);

    expect(await counts(app)).toEqual([6, 1]);
    for (const who of [client(app), user]) {
      const detail = (await who<CertificationDetail>('GET', `/certifications/${EXAM}`)).body;
      expect([detail.eligibleQuestions, detail.sampleQuestions]).toEqual([6, 1]);
    }
    expect(await counts(app, OTHER)).toEqual([0, 0]);
    expect((await sampleOf(app, OTHER)).status).toBe(404);
    expect((await user('POST', '/attempts', config({ examCode: OTHER }))).status).toBe(422);
    expect((await user('POST', '/attempts', config())).status).toBe(201);
  });

  it('serves the new bank once the command has run, without a restart, and keeps the attempts', async () => {
    const { dbPath, contentDir } = await deployedAhead();
    const clock = new FakeClock();
    const { app } = await start(contentDir, dbPath, clock);
    const user = client(app, await signUp(app));
    const attempt = (await user<{ id: string; total: number }>('POST', '/attempts', config())).body;
    expect(await counts(app)).toEqual([6, 1]);

    expect((await command(contentDir, dbPath)).written).toBe(true);
    clock.advance(PUBLIC_CACHE_MS / 1000);
    // In the order listed, with the retold scenario.
    const sample = (await sampleOf(app)).body;
    expect(sample.questions.map((q) => q.id)).toEqual(listedNow);
    expect(sample.groups.map((g) => g.sections[0]!.body)).toEqual(['Retold']);
    expect(await counts(app)).toEqual([6, 6]);
    expect(await counts(app, OTHER)).toEqual([2, 1]);
    expect((await user<{ total: number }>('GET', `/attempts/${attempt.id}`)).body.total).toBe(attempt.total);
  });

  it('does not let an admin import take the place of what the content holds', async () => {
    const { dbPath, contentDir } = await deployedAhead();
    const { app } = await start(contentDir, dbPath);
    const admin = client(app, await signUp(app));
    const send = (questions: unknown[], groups: unknown[] = []) =>
      admin<{ errors: { path: string; message: string }[]; added: number; unchanged: number }>('POST', '/admin/import', {
        examCode: EXAM,
        groups,
        questions,
      });

    // An id that only the deployed content has, and one it has reworded.
    for (const taken of [generated(14, { stem: 'Mine' }), generated(11, { stem: 'Mine too' })]) {
      const refused = await send([taken]);
      expect(refused.status).toBe(422);
      expect(refused.body.errors).toEqual([{ path: taken.id, message: expect.stringContaining('content file') }]);
    }
    const copy = await send([{ ...generated(14), id: 'ai-200-g060' }]);
    expect(copy.body.errors).toEqual([{ path: 'ai-200-g060', message: 'duplicate of ai-200-g014' }]);
    expect((await send([], [group(SCENARIO)])).body.errors).toEqual([
      { path: SCENARIO, message: expect.stringContaining('content file') },
    ]);
    expect((await send([generated(14)])).body).toMatchObject({ added: 0, unchanged: 1 });
    expect((await send([generated(70)])).body).toMatchObject({ added: 1 });
  });
});

describe('the hosted entry point', () => {
  it('starts on an older bank without writing to it', async () => {
    const { dbPath, contentDir } = await deployedAhead();
    const before = await stored(dbPath);
    entry.open = () => database(dbPath);
    const handler = hostedHandler({
      APP_PASSWORD: 'correct horse: battery',
      TURSO_DATABASE_URL: 'libsql://example.turso.io',
      TURSO_AUTH_TOKEN: 'token',
      CONTENT_DIR: contentDir,
    });
    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const authorization = `Basic ${Buffer.from('any:correct horse: battery').toString('base64')}`;
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/certifications`, {
        headers: { authorization },
      });
      expect(response.status).toBe(200);
      const list = (await response.json()) as CertificationSummary[];
      expect(list.find((c) => c.examCode === OTHER)!.eligibleQuestions).toBe(0);
    } finally {
      server.close();
    }
    expect(entry.logged.join('\n')).toContain('npm run check:database');
    expect(await stored(dbPath)).toEqual(before);
  });
});
