/** Bringing the stored bank up to date: what is written, and what a reader or another server can see. */
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { loadContent } from '../src/content/loader.js';
import type { LoadedContent } from '../src/content/model.js';
import { sql, type Database, type Statement } from '../src/db/database.js';
import { BankRepository, describeComparison } from '../src/repo/bank.js';
import { discardStage, GROUP_COLUMNS, QUESTION_COLUMNS } from '../src/repo/bank-update.js';
import { hosted, openTestDatabase } from './driver.js';
import { EXAM, generated, group, many, removeTempDirs, tempDir, writeContent, type Fixture } from './helpers.js';

const open: Database[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const db of open.splice(0)) await db.close();
});
afterAll(removeTempDirs);

const content = (fixture: Fixture): LoadedContent => loadContent(writeContent(fixture));
const ids = (from: number, count: number) => many(from, count).map((q) => String(q.id));
const NOTHING = { written: 0, moved: 0, removed: 0 };

async function server(dbPath = path.join(tempDir(), 'seeding.db')) {
  const db = await openTestDatabase(dbPath);
  open.push(db);
  if (hosted && !process.env.LIBSQL_TEST_URL) await db.all('PRAGMA journal_mode = WAL');
  return { db, bank: new BankRepository(db), dbPath };
}

/** Each stored question in bank order. `row` changes whenever the row is written again. */
const rows = async (db: Database) =>
  (await db.all('SELECT id, rowid AS row, seq FROM questions ORDER BY seq, id')) as { id: string; row: number; seq: number }[];
const order = async (db: Database) => (await rows(db)).map((r) => r.id);
const rewritten = (before: Awaited<ReturnType<typeof rows>>, after: Awaited<ReturnType<typeof rows>>) =>
  after.filter((r) => before.find((b) => b.id === r.id)?.row !== r.row).map((r) => r.id);
const explanations = async (db: Database) =>
  new Set(
    (await db.all(`SELECT DISTINCT substr(json_extract(data, '$.explanation'), 1, 3) AS start FROM questions`)).map((r) => r.start),
  );
const fingerprint = async (db: Database) => (await db.get(`SELECT value FROM bank_state WHERE key = 'fingerprint'`))?.value;
const staged = async (db: Database): Promise<number | null> => {
  if (!(await db.get(`SELECT name FROM sqlite_master WHERE name = 'bank_stage_v1'`))) return null;
  return Number((await db.get('SELECT COUNT(*) AS n FROM bank_stage_v1'))!.n);
};

const isUpload = (statements: Statement[]) => statements.some((s) => s.sql.startsWith('INSERT OR REPLACE INTO bank_stage'));
const isApply = (statements: Statement[]) => statements.length > 2 && statements.some((s) => s.sql.startsWith('DROP TABLE'));

/** Runs `before` once, ahead of the reading of the second page of questions of `db`. */
function beforeSecondPage(db: Database, before: () => Promise<unknown>) {
  let pages = 0;
  return intercept(db, async (statements, batch) => {
    if (statements.some((s) => s.sql.includes('FROM questions WHERE id >')) && ++pages === 2) await before();
    return batch(statements);
  });
}

/** Every column of every row of the bank. */
const bankOf = async (db: Database) => ({
  questions: await db.all(`SELECT ${QUESTION_COLUMNS.join(', ')} FROM questions ORDER BY id`),
  groups: await db.all(`SELECT ${GROUP_COLUMNS.join(', ')} FROM question_groups ORDER BY id`),
});
/** The rows a bank built from nothing holds. Ask before opening the databases of a test: see `connect`. */
async function expectedBank(wanted: LoadedContent) {
  const { db, bank } = await server();
  await bank.seed(wanted);
  return bankOf(db);
}

/** What the version before this one does when it starts: the whole bank replaced in one batch, with its own fingerprint. */
async function previousVersionWrites(db: Database, bank: Awaited<ReturnType<typeof bankOf>>, print: string) {
  const insert = (table: string, columns: readonly string[], row: Record<string, unknown>) =>
    sql(
      `INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ...columns.map((c) => row[c] as string | number | null),
    );
  await db.batch([
    sql('DELETE FROM questions'),
    sql('DELETE FROM question_groups'),
    ...bank.groups.map((row) => insert('question_groups', GROUP_COLUMNS, row)),
    ...bank.questions.map((row) => insert('questions', QUESTION_COLUMNS, row)),
    sql(`INSERT INTO bank_state (key, value) VALUES ('fingerprint', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, print),
  ]);
}

/**
 * Runs `before` ahead of the last step of the first update of `db` only, or ahead of its first upload;
 * returns how many last steps were tried.
 */
function beforeFirstApply(db: Database, before: () => Promise<unknown>, step: (statements: Statement[]) => boolean = isApply) {
  const applies = { count: 0 };
  let done = false;
  intercept(db, async (statements, batch) => {
    if (isApply(statements)) applies.count += 1;
    if (!done && step(statements)) {
      done = true;
      await before();
    }
    return batch(statements);
  });
  return applies;
}

/** Runs `change` instead of each batch of `db`; it is given the real one. */
function intercept(db: Database, change: (statements: Statement[], batch: Database['batch']) => ReturnType<Database['batch']>) {
  const batch = db.batch.bind(db);
  return vi.spyOn(db, 'batch').mockImplementation((statements) => change(statements, batch));
}

describe('updating the stored bank', () => {
  const ten = many(1, 10);

  it('fills an empty database in content order and leaves no staging table', async () => {
    const { db, bank } = await server();
    const report = await bank.seed(content({ questions: ten }));
    expect(report).toMatchObject({ written: true, rows: { written: 10, moved: 0, removed: 0 } });
    expect(await order(db)).toEqual(ids(1, 10));
    expect((await rows(db)).map((r) => r.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(await staged(db)).toBeNull();
  });

  it('checks an unchanged bank with one read and no write', async () => {
    const { db, bank } = await server();
    const same = content({ questions: ten });
    await bank.seed(same);
    const batches = vi.spyOn(db, 'batch');
    const reads = vi.spyOn(db, 'all');
    expect(await bank.seed(same)).toMatchObject({ written: false, rows: NOTHING });
    expect(batches).toHaveBeenCalledTimes(1);
    expect(batches.mock.calls[0]![0].every((s) => s.sql.startsWith('SELECT'))).toBe(true);
    expect(reads).not.toHaveBeenCalled();
  });

  it('writes only the question that changed', async () => {
    const { db, bank } = await server();
    await bank.seed(content({ questions: ten }));
    const before = await rows(db);
    const changed = ten.map((q, i) => (i === 4 ? generated(5, { explanation: 'Reworded' }) : q));
    expect((await bank.seed(content({ questions: changed }))).rows).toEqual({ written: 1, moved: 0, removed: 0 });
    expect(rewritten(before, await rows(db))).toEqual(['ai-200-g005']);
    expect((await bank.find('ai-200-g005'))!.question.explanation).toBe('Reworded');
  });

  it('removes only what is gone, and adds what is new', async () => {
    const { db, bank } = await server();
    await bank.seed(content({ questions: ten }));
    const before = await rows(db);
    const report = await bank.seed(content({ questions: [...ten.slice(0, 9), generated(11)] }));
    expect(report.rows).toEqual({ written: 1, moved: 0, removed: 1 });
    expect(rewritten(before, await rows(db))).toEqual(['ai-200-g011']);
    expect(await order(db)).toEqual([...ids(1, 9), 'ai-200-g011']);
  });

  it('only moves the questions whose position changed', async () => {
    const { db, bank } = await server();
    await bank.seed(content({ questions: ten }));
    const before = await rows(db);
    const reordered = [ten[2]!, ten[0]!, ten[1]!, ...ten.slice(3)];
    expect((await bank.seed(content({ questions: reordered }))).rows).toEqual({ written: 0, moved: 3, removed: 0 });
    expect(rewritten(before, await rows(db))).toEqual([]);
    const expected = reordered.map((q) => String(q.id));
    expect(await order(db)).toEqual(expected);
    expect((await bank.eligible(EXAM)).map((c) => c.id)).toEqual(expected);

    // A new first question moves every other one.
    const report = await bank.seed(content({ questions: [generated(20), ...reordered] }));
    expect(report.rows).toEqual({ written: 1, moved: 10, removed: 0 });
    expect(await order(db)).toEqual(['ai-200-g020', ...expected]);
  });

  it('adds, changes and removes groups', async () => {
    const { bank } = await server();
    const questions = [generated(1, { groupId: 'ai-200-scn-1' })];
    await bank.seed(content({ groups: [group('ai-200-scn-1'), group('ai-200-scn-2')], questions }));
    await bank.seed(content({ groups: [{ ...group('ai-200-scn-1'), title: 'Renamed' }, group('ai-200-scn-3')], questions }));
    const stored = await bank.groups();
    expect([...stored.keys()].sort()).toEqual(['ai-200-scn-1', 'ai-200-scn-3']);
    expect(stored.get('ai-200-scn-1')!.group.title).toBe('Renamed');
  });

  it('lets content shadow an admin import and gives it back, keeping imports and reviews', async () => {
    const { db, bank } = await server();
    const stem = async () => (await bank.find('ai-200-g050'))!.question.stem;
    const kept = async () => [
      await db.all('SELECT * FROM admin_questions'),
      await db.all('SELECT * FROM reviews'),
    ];
    await bank.seed(content({ questions: ten }));
    await bank.saveAdmin([], [generated(50, { stem: 'Admin version' }) as never]);
    await bank.addReview('ai-200-g001', 'outdated', 'Old', '2026-12-29T10:00:00.000Z');
    const before = await kept();

    // Only the fingerprint is behind after an import: no question has to be written.
    expect(await bank.seed(content({ questions: ten }))).toMatchObject({ written: true, rows: NOTHING });

    const shadowing = content({ questions: [...ten, generated(50, { stem: 'Content version' })] });
    expect(await bank.seed(shadowing)).toMatchObject({ shadowed: ['ai-200-g050'], rows: { written: 1 } });
    expect(await stem()).toBe('Content version');

    expect((await bank.seed(content({ questions: ten }))).rows).toEqual({ written: 1, moved: 0, removed: 0 });
    expect(await stem()).toBe('Admin version');
    expect((await bank.find('ai-200-g050'))!.managedBy).toBe('admin');
    expect(await kept()).toEqual(before);
  });
});

/** A hundred questions of about 20 kB each, so that an upload takes several requests. */
const large = (start: 'old' | 'new') =>
  content({ questions: Array.from({ length: 100 }, (_, i) => generated(i + 1, { explanation: `${start} ${'x'.repeat(19_000)}` })) });

describe('an update that is interrupted', () => {
  async function filled() {
    const shared = await server();
    await shared.bank.seed(large('old'));
    return { ...shared, print: await fingerprint(shared.db) };
  }
  async function untouched(db: Database, print: unknown) {
    expect(await explanations(db)).toEqual(new Set(['old']));
    expect(await fingerprint(db)).toBe(print);
  }

  it('leaves the old bank while uploading, and uploads only the rest the next time', async () => {
    const { db, bank, print } = await filled();
    let uploads = 0;
    const lost = intercept(db, async (statements, batch) => {
      if (isUpload(statements) && ++uploads === 3) throw new Error('connection lost');
      return batch(statements);
    });
    await expect(bank.seed(large('new'))).rejects.toThrow('connection lost');
    lost.mockRestore();
    await untouched(db, print);
    expect(await staged(db)).toBe(2);

    let resumed = 0;
    let complete: number | null = null;
    intercept(db, async (statements, batch) => {
      if (isUpload(statements)) resumed += 1;
      if (isApply(statements)) complete = await staged(db);
      return batch(statements);
    });
    expect((await bank.seed(large('new'))).rows.written).toBe(100);
    expect(complete).toBeGreaterThan(3);
    expect(resumed).toBe(complete! - 2);
    expect(await explanations(db)).toEqual(new Set(['new']));
    expect(await staged(db)).toBeNull();
  });

  it('changes nothing when the last step fails part way', async () => {
    const { db, bank, print } = await filled();
    const failing = intercept(db, (statements, batch) =>
      batch(isApply(statements) ? [...statements, sql('nonsense')] : statements),
    );
    await expect(bank.seed(large('new'))).rejects.toThrow();
    failing.mockRestore();
    await untouched(db, print);
    expect(await staged(db)).toBeGreaterThan(3);
    let uploads = 0;
    intercept(db, async (statements, batch) => {
      if (isUpload(statements)) uploads += 1;
      return batch(statements);
    });
    expect((await bank.seed(large('new'))).written).toBe(true);
    expect(uploads).toBe(0);
    expect(await explanations(db)).toEqual(new Set(['new']));
  });

  it('clears what was uploaded for content that has since changed', async () => {
    const { db, bank } = await filled();
    const failing = intercept(db, async (statements, batch) => {
      if (isApply(statements)) throw new Error('connection lost');
      return batch(statements);
    });
    await expect(bank.seed(large('new'))).rejects.toThrow('connection lost');
    failing.mockRestore();
    await bank.seed(content({ questions: many(1, 3) }));
    expect(await order(db)).toEqual(ids(1, 3));
    expect(await staged(db)).toBeNull();
  });
});

describe('writers that overlap', () => {
  it('two servers starting together both succeed, with one complete bank', async () => {
    for (const fixture of [large('new'), content({ questions: many(1, 40) })]) {
      const first = await server();
      const second = await server(first.dbPath);
      const reports = await Promise.all([first.bank.seed(fixture), second.bank.seed(fixture)]);
      expect(reports.some((r) => r.written)).toBe(true);
      expect(await order(first.db)).toEqual(fixture.questions.map((q) => q.question.id));
      expect(await staged(first.db)).toBeNull();
      expect((await second.bank.seed(fixture)).written).toBe(false);
    }
  });

  it('starts over when another server writes its bank between the comparison and the last step', async () => {
    const newer = await server();
    const older = await server(newer.dbPath);
    const old = content({ questions: many(1, 10) });
    const next = content({ questions: [...many(1, 9), generated(11)] });
    await older.bank.seed(old);
    await newer.bank.seed(content({ questions: many(1, 5) }));

    let applies = 0;
    intercept(newer.db, async (statements, batch) => {
      if (isApply(statements) && ++applies === 1) await older.bank.seed(old);
      return batch(statements);
    });
    expect((await newer.bank.seed(next)).written).toBe(true);
    expect(applies).toBe(2);
    expect(await order(newer.db)).toEqual([...ids(1, 9), 'ai-200-g011']);
    expect(await staged(newer.db)).toBeNull();
  });

  it('includes an admin import that arrives during the update', async () => {
    const { db, bank, dbPath } = await server();
    const other = await server(dbPath);
    await bank.seed(content({ questions: many(1, 3) }));
    let applies = 0;
    intercept(db, async (statements, batch) => {
      if (isApply(statements) && ++applies === 1) await other.bank.saveAdmin([], [generated(50) as never]);
      return batch(statements);
    });
    await bank.seed(content({ questions: many(1, 5) }));
    expect(applies).toBe(2);
    expect(await order(db)).toEqual([...ids(1, 5), 'ai-200-g050']);
  });

  it('shows a reader the old bank or the new one while a large update is uploaded', async () => {
    const { db, bank, dbPath } = await server();
    const reader = await server(dbPath);
    await bank.seed(large('old'));
    const seen = new Set<string>();
    const look = async () => void seen.add([...(await explanations(reader.db))].sort().join('+'));
    intercept(db, async (statements, batch) => {
      await look();
      const result = await batch(statements);
      await look();
      return result;
    });
    await bank.seed(large('new'));
    expect(seen).toEqual(new Set(['old', 'new']));
  });
});

describe('a bank of 5,000 questions', () => {
  it('is filled, checked, edited and reordered in requests of a bounded size', async () => {
    const { db, bank } = await server();
    const base = content({ questions: [generated(1, { explanation: 'x'.repeat(2000) })] });
    const [{ question, problems }] = base.questions as [LoadedContent['questions'][number]];
    const questions = Array.from({ length: 5000 }, (_, i) => ({
      question: { ...question, id: `ai-200-g${String(i).padStart(5, '0')}` },
      problems,
    }));
    const full = { ...base, questions };
    const all = questions.map((q) => q.question.id);

    let largest = 0;
    intercept(db, async (statements, batch) => {
      largest = Math.max(largest, JSON.stringify(statements).length);
      return batch(statements);
    });

    expect((await bank.seed(full)).rows.written).toBe(5000);
    expect(await order(db)).toEqual(all);
    expect((await bank.seed(full)).written).toBe(false);

    const edited = questions.map((q, i) => (i === 2500 ? { ...q, question: { ...q.question, stem: 'Edited' } } : q));
    expect((await bank.seed({ ...base, questions: edited })).rows).toEqual({ written: 1, moved: 0, removed: 0 });

    expect((await bank.seed({ ...base, questions: edited.slice(1) })).rows).toEqual({ written: 0, moved: 4999, removed: 1 });
    expect(await order(db)).toEqual(all.slice(1));
    expect(largest).toBeLessThan(800_000);
  });
});

describe('a bank that other code writes to during an update', () => {
  const old = () => content({ questions: many(1, 600) });
  // Every row differs, and the bank takes two pages to read.
  const next = () => content({ questions: Array.from({ length: 600 }, (_, i) => generated(i + 1, { explanation: 'Reworded' })) });

  /** A bank holding the old content, and two servers on it. `putOldBack` writes it as `writer` would. */
  async function restorable(writer: string) {
    const expected = await expectedBank(next());
    const before = await expectedBank(old());
    const first = await server();
    const other = await server(first.dbPath);
    const putOldBack = () =>
      writer === 'an earlier version' ? previousVersionWrites(other.db, before, 'previous version') : other.bank.seed(old());
    await putOldBack();
    const start = await fingerprint(first.db);
    // Another server finishes the update and the old bank comes back: the fingerprint is as it was.
    const changeAndRestore = async () => {
      await other.bank.seed(next());
      await putOldBack();
      expect(await fingerprint(other.db)).toBe(start);
    };
    return { expected, first, other, changeAndRestore };
  }

  // Another update removes the staging table, so only an upload made after it leaves that guard satisfied.
  it.each([
    ['an earlier version', 'upload'],
    ['an earlier version', 'last step'],
    ['another server with the old content', 'upload'],
    ['another server with the old content', 'last step'],
  ])('starts over when %s puts the old bank back ahead of the %s, after another server updated it', async (writer, moment) => {
    const { expected, first, changeAndRestore } = await restorable(writer);
    const applies = beforeFirstApply(first.db, changeAndRestore, moment === 'upload' ? isUpload : isApply);

    expect((await first.bank.seed(next())).written).toBe(true);
    expect(applies.count).toBe(2);
    expect(await bankOf(first.db)).toEqual(expected);
    expect(await staged(first.db)).toBeNull();
  });

  it.each(['an earlier version', 'another server with the old content'])(
    'starts over at the next page, before uploading anything, when %s puts the old bank back between two',
    async (writer) => {
      const { expected, first, changeAndRestore } = await restorable(writer);
      const steps: string[] = [];
      let pages = 0;
      intercept(first.db, async (statements, batch) => {
        if (statements[0]!.sql.startsWith('CREATE TRIGGER')) steps.push('compare');
        if (isUpload(statements)) steps.push('upload');
        if (isApply(statements)) steps.push('apply');
        if (statements.some((s) => s.sql.includes('FROM questions WHERE id >')) && ++pages === 2) await changeAndRestore();
        return batch(statements);
      });

      expect((await first.bank.seed(next())).written).toBe(true);
      expect(steps.slice(0, 3)).toEqual(['compare', 'compare', 'upload']);
      expect(steps.filter((step) => step === 'apply')).toHaveLength(1);
      expect(await bankOf(first.db)).toEqual(expected);
    },
  );

  // The first page shows the new rows and calls for no write, so the second must not be taken with it.
  it('misses nothing when the old bank comes back while a bank that held the new rows is compared', async () => {
    const expected = await expectedBank(next());
    const before = await expectedBank(old());
    const first = await server();
    const other = await server(first.dbPath);
    await first.bank.seed(next());
    beforeSecondPage(first.db, () => previousVersionWrites(other.db, before, 'previous version'));

    expect((await first.bank.seed(next(), { compare: true })).written).toBe(true);
    expect(await bankOf(first.db)).toEqual(expected);
  });

  it('starts over when the bank changes and there was nothing to upload', async () => {
    const next = content({ questions: many(1, 5) });
    const expected = await expectedBank(next);
    const before = await expectedBank(content({ questions: many(1, 10) }));
    const changed = await expectedBank(content({ questions: many(1, 10).map((q) => ({ ...q, topic: 'Changed' })) }));
    const first = await server();
    const other = await server(first.dbPath);
    await previousVersionWrites(other.db, before, 'previous version');

    let uploads = 0;
    let applies = 0;
    intercept(first.db, async (statements, batch) => {
      if (isUpload(statements)) uploads += 1;
      if (isApply(statements) && ++applies === 1) {
        expect(uploads).toBe(0);
        await previousVersionWrites(other.db, changed, 'another version');
      }
      return batch(statements);
    });
    await first.bank.seed(next);
    expect(applies).toBe(2);
    expect(await bankOf(first.db)).toEqual(expected);
  });

  it('starts over when the staging table is dropped and the bank is not written', async () => {
    const wanted = content({ questions: [...many(1, 9).map((q) => ({ ...q, topic: 'Changed' })), generated(11)] });
    const expected = await expectedBank(wanted);
    const first = await server();
    const other = await server(first.dbPath);
    await first.bank.seed(content({ questions: many(1, 10) }));
    const print = await fingerprint(first.db);

    const applies = beforeFirstApply(first.db, async () => {
      await discardStage(other.db);
      expect(await fingerprint(other.db)).toBe(print);
    });
    await first.bank.seed(wanted);
    expect(applies.count).toBe(2);
    expect(await bankOf(first.db)).toEqual(expected);
  });

  const columns = (table: readonly string[]) => table.filter((c) => c !== 'id').join(', ');
  it.each([
    ['a question is added', `INSERT INTO questions (id, ${columns(QUESTION_COLUMNS)}) SELECT 'ai-200-zzz', ${columns(QUESTION_COLUMNS)} FROM questions LIMIT 1`],
    ['a question is changed', `UPDATE questions SET topic = 'Other' WHERE id = 'ai-200-g001'`],
    ['a question is removed', `DELETE FROM questions WHERE id = 'ai-200-g002'`],
    ['a group is added', `INSERT INTO question_groups (id, ${columns(GROUP_COLUMNS)}) SELECT 'ai-200-scn-9', ${columns(GROUP_COLUMNS)} FROM question_groups`],
    ['a group is changed', `UPDATE question_groups SET data = replace(data, 'ai-200-scn-1', 'ai-200-scn-x')`],
    ['a group is removed', `DELETE FROM question_groups`],
  ])('starts over when %s after the comparison', async (_what, write) => {
    const groups = [group('ai-200-scn-1')];
    const questions = [generated(1, { groupId: 'ai-200-scn-1' }), ...many(2, 4)];
    const wanted = content({ groups, questions: [...questions, generated(11)] });
    const expected = await expectedBank(wanted);
    const first = await server();
    const other = await server(first.dbPath);
    await first.bank.seed(content({ groups, questions }));

    const applies = beforeFirstApply(first.db, () => other.db.run(write));
    await first.bank.seed(wanted);
    expect(applies.count).toBe(2);
    expect(await bankOf(first.db)).toEqual(expected);
  });

  it('keeps an admin import that arrives before the comparison starts', async () => {
    const first = await server();
    const other = await server(first.dbPath);
    await first.bank.seed(content({ questions: many(1, 3) }));

    let comparisons = 0;
    intercept(first.db, async (statements, batch) => {
      // The plan has been made; the writes are not being counted yet.
      if (statements[0]!.sql.startsWith('CREATE TRIGGER') && ++comparisons === 1) {
        await other.bank.saveAdmin([], [generated(50) as never]);
      }
      return batch(statements);
    });
    await first.bank.seed(content({ questions: many(1, 5) }));
    expect(comparisons).toBe(2);
    expect(await order(first.db)).toEqual([...ids(1, 5), 'ai-200-g050']);
  });

  it('gives up with a clear message, changing nothing, when every attempt is overtaken', async () => {
    const first = await server();
    const other = await server(first.dbPath);
    await first.bank.seed(content({ questions: many(1, 3) }));
    const print = await fingerprint(first.db);

    let applies = 0;
    intercept(first.db, async (statements, batch) => {
      if (isApply(statements)) await other.db.run(`UPDATE questions SET topic = ? WHERE id = 'ai-200-g001'`, `write ${++applies}`);
      return batch(statements);
    });
    await expect(first.bank.seed(content({ questions: many(1, 5) }))).rejects.toThrow(/wrote to it during each of 5 attempts/);
    expect(applies).toBe(5);
    expect(await order(first.db)).toEqual(ids(1, 3));
    expect(await fingerprint(first.db)).toBe(print);
  });
});

describe('comparing every stored row', () => {
  const groups = [group('ai-200-scn-1')];
  const questions = [generated(1, { groupId: 'ai-200-scn-1' }), ...many(2, 9)];

  it('repairs a bank that no longer matches its fingerprint, and says what it found', async () => {
    const wanted = content({ groups, questions });
    const expected = await expectedBank(wanted);
    const { db, bank } = await server();
    await bank.seed(wanted);
    await db.run(`UPDATE questions SET topic = 'Stale' WHERE id = 'ai-200-g002'`);
    await db.run(`DELETE FROM questions WHERE id = 'ai-200-g003'`);
    await db.run(`UPDATE questions SET seq = 99 WHERE id = 'ai-200-g004'`);
    await db.run(`DELETE FROM question_groups`);

    // A start trusts the fingerprint.
    expect((await bank.seed(wanted)).written).toBe(false);

    const report = await bank.seed(wanted, { compare: true });
    expect(report).toMatchObject({
      written: true,
      fingerprintMatched: true,
      rows: { written: 2, moved: 1, removed: 0 },
      groups: { written: 1, removed: 0 },
    });
    expect(describeComparison(report)).toContain('REPAIRED a bank that was recorded as up to date (questions: 2 written, 1 moved');
    expect(await bankOf(db)).toEqual(expected);

    const again = await bank.seed(wanted, { compare: true });
    expect(again).toMatchObject({ written: false, rows: NOTHING, groups: { written: 0, removed: 0 } });
    expect(describeComparison(again)).toMatch(/: no difference$/);
    expect(await staged(db)).toBeNull();
  });

  it('tells an out-of-date bank, and an out-of-date fingerprint, apart from a repair', async () => {
    const { db, bank } = await server();
    await bank.seed(content({ groups, questions }));
    const changed = await bank.seed(content({ groups, questions: questions.slice(0, 8) }), { compare: true });
    expect(describeComparison(changed)).toContain('updated the bank (questions: 0 written, 0 moved, 2 removed');

    await db.run(`UPDATE bank_state SET value = 'other' WHERE key = 'fingerprint'`);
    const recorded = await bank.seed(content({ groups, questions: questions.slice(0, 8) }), { compare: true });
    expect(recorded).toMatchObject({ written: true, fingerprintMatched: false, rows: NOTHING });
    expect(describeComparison(recorded)).toContain('no difference; recorded the fingerprint');
  });
});
