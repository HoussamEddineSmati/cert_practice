/**
 * Brings the stored bank to the wanted rows by writing only what differs. A hosted database takes each
 * batch as one request, so new and changed rows are first uploaded to a staging table in requests of a
 * bounded size. One small batch then moves them into the bank: readers see the old bank or the new one,
 * never a mix. An interrupted upload resumes where it stopped.
 *
 * The comparison takes several requests, and other servers, including an earlier version that is still
 * live, can write in between. So the database counts the rows written to the bank. Each page is read
 * together with the count, and the last batch applies nothing unless the count is still the one from
 * before the comparison.
 */
import { createHash } from 'node:crypto';
import { sql, type Database, type Value } from '../db/database.js';

export const QUESTION_COLUMNS = [
  'id',
  'exam_code',
  'seq',
  'type',
  'origin',
  'seed_status',
  'has_problems',
  'domain_id',
  'objective_id',
  'difficulty',
  'topic',
  'stem',
  'group_id',
  'corrections',
  'managed_by',
  'data',
  'content_hash',
] as const;
export const GROUP_COLUMNS = ['id', 'exam_code', 'managed_by', 'data'] as const;

/** Every row of the bank by id, each as its values in the order of the columns above. */
export interface BankRows {
  questions: Map<string, Value[]>;
  groups: Map<string, Value[]>;
}

/** How many question rows an update touched. `moved` are those where only the position changed. */
export interface RowChanges {
  written: number;
  moved: number;
  removed: number;
}

/** How many group rows an update wrote or removed. */
export interface GroupChanges {
  written: number;
  removed: number;
}

/** A hosted database limits the size of an answer, so the stored rows are read a page at a time. */
const PAGE_ROWS = 500;
/** Characters of row data in one upload. A single larger row is uploaded on its own. */
const CHUNK_LENGTH = 500_000;

/*
 * The staging table and the triggers below are not part of the schema in MIGRATIONS: an earlier version
 * works with or without them, so a server can be rolled back. A later version that changes the shape of
 * either must give it a new name.
 */

/** Only there while an update is under way. */
const STAGE = 'bank_stage_v1';
const CREATE_STAGE = sql(`CREATE TABLE IF NOT EXISTS ${STAGE} (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
const DROP_STAGE = sql(`DROP TABLE IF EXISTS ${STAGE}`);

/**
 * The bank_state entry that only ever grows: a trigger adds one for each row inserted, updated or deleted
 * in the bank, whichever code did it. Unlike the fingerprint, it cannot return to an earlier value.
 */
const WRITES = 'bank-writes';
const WATCH = ['questions', 'question_groups'].flatMap((table) =>
  ['insert', 'update', 'delete'].map((event) =>
    sql(
      `CREATE TRIGGER IF NOT EXISTS bank_watch_v1_${table}_${event} AFTER ${event.toUpperCase()} ON ${table}
       BEGIN UPDATE bank_state SET value = value + 1 WHERE key = '${WRITES}'; END`,
    ),
  ),
);
/** True of a bank that holds anything at all. */
export const BANK_HELD = 'EXISTS (SELECT 1 FROM questions) OR EXISTS (SELECT 1 FROM question_groups)';

/** For a list of ids or keys passed as one JSON parameter. */
const IN_LIST = 'IN (SELECT value FROM json_each(?))';

/** Fails, undoing the batch it is in, when `condition` holds. */
const abortIf = (condition: string, ...args: Value[]) =>
  sql(`INSERT INTO bank_state (key, value) SELECT 'guard', NULL WHERE ${condition}`, ...args);

class Overtaken extends Error {
  constructor() {
    super('The question bank was written while it was being compared');
  }
}

/** True for the error of an update that found the bank changed under it: nothing was applied. */
export const isOvertaken = (error: unknown): boolean =>
  error instanceof Overtaken || (error instanceof Error && error.message.includes('NOT NULL constraint failed: bank_state'));

/** Makes sure that writes to the bank are being counted, and returns the count so far. */
async function watch(db: Database): Promise<string> {
  const results = await db.batch([
    ...WATCH,
    sql(`INSERT OR IGNORE INTO bank_state (key, value) VALUES (?, '0')`, WRITES),
    sql('SELECT value FROM bank_state WHERE key = ?', WRITES),
  ]);
  return String(results.at(-1)!.rows[0]!.value);
}

/** Removes what an update that was not completed left behind. */
export async function discardStage(db: Database): Promise<void> {
  await db.batch([DROP_STAGE]);
}

async function difference(
  db: Database,
  table: 'questions' | 'question_groups',
  columns: readonly string[],
  wanted: ReadonlyMap<string, Value[]>,
  writes: string,
) {
  const missing = new Map(wanted);
  const changed: Value[][] = [];
  const moved: [string, Value][] = [];
  const removed: string[] = [];
  const seq = columns.indexOf('seq');
  for (let after = ''; ; ) {
    const [count, page] = await db.batch([
      sql('SELECT value FROM bank_state WHERE key = ?', WRITES),
      sql(`SELECT ${columns.join(', ')} FROM ${table} WHERE id > ? ORDER BY id LIMIT ?`, after, PAGE_ROWS),
    ]);
    // The pages read so far are of another bank than this one: comparing on would be wasted.
    if (String(count!.rows[0]?.value) !== writes) throw new Overtaken();
    const rows = page!.rows;
    for (const row of rows) {
      const id = String(row.id);
      const values = missing.get(id);
      if (!values) {
        removed.push(id);
        continue;
      }
      missing.delete(id);
      const differing = columns.flatMap((column, i) => (row[column] === values[i] ? [] : [i]));
      if (differing.length === 1 && differing[0] === seq) moved.push([id, values[seq]!]);
      else if (differing.length > 0) changed.push(values);
    }
    if (rows.length < PAGE_ROWS) return { changed: [...changed, ...missing.values()], moved, removed };
    after = String(rows.at(-1)!.id);
  }
}

/** The rows as JSON arrays of a bounded length, each keyed by a hash of its text. */
function chunked(rows: Value[][]): { key: string; value: string }[] {
  const chunks: { key: string; value: string }[] = [];
  let parts: string[] = [];
  let length = 0;
  const end = (): void => {
    if (parts.length === 0) return;
    const value = `[${parts.join(',')}]`;
    chunks.push({ key: createHash('sha256').update(value).digest('hex'), value });
    parts = [];
    length = 0;
  };
  for (const row of rows) {
    const part = JSON.stringify(row);
    if (length + part.length > CHUNK_LENGTH) end();
    parts.push(part);
    length += part.length;
  }
  end();
  return chunks;
}

/** Uploads the chunks that are not staged yet, each in a request of its own. */
async function upload(db: Database, chunks: { key: string; value: string }[]): Promise<void> {
  if (chunks.length === 0) return;
  const [, stored] = await db.batch([CREATE_STAGE, sql(`SELECT key FROM ${STAGE}`)]);
  const staged = new Set(stored!.rows.map((r) => String(r.key)));
  for (const { key, value } of chunks) {
    if (staged.has(key)) continue;
    await db.batch([CREATE_STAGE, sql(`INSERT OR REPLACE INTO ${STAGE} (key, value) VALUES (?, ?)`, key, value)]);
  }
}

/** Takes the JSON list of chunk keys as its parameter. */
const fromStage = (table: string, columns: readonly string[]): string =>
  `INSERT OR REPLACE INTO ${table} (${columns.join(', ')})
   SELECT ${columns.map((_, i) => `json_extract(r.value, '$[${i}]')`).join(', ')}
   FROM ${STAGE} AS s, json_each(s.value) AS r WHERE s.key ${IN_LIST}`;

/** What an update records about the bank it leaves. */
export interface BankMarks {
  /** Of all the rows: the content files and the admin imports. */
  fingerprint: string;
  /** Of the rows of the content files alone; see `builtFrom`. */
  content: string;
}

/**
 * The `built-from` entry: the content the last update used, and the fingerprint it recorded. An admin import
 * changes what the fingerprint should be without changing either; an earlier version that puts its own
 * bank back changes the recorded fingerprint and not this entry.
 */
export const builtFrom = (content: string, fingerprint: string | undefined): string => JSON.stringify([content, fingerprint]);

/**
 * Compares the stored rows with `wanted`, writes the difference and records `marks`. Throws an error
 * `isOvertaken` recognises, changing nothing in the bank, if the bank was written while this ran or an
 * admin import arrived after `adminRevision`, the one `wanted` was built from, was read. With
 * `onlyIfEmpty`, the same happens if the bank holds anything.
 */
export async function updateBank(
  db: Database,
  wanted: BankRows,
  marks: BankMarks,
  adminRevision: string,
  onlyIfEmpty: boolean,
): Promise<{ rows: RowChanges; groups: GroupChanges }> {
  // Before the first stored row is read.
  const writes = await watch(db);
  const groups = await difference(db, 'question_groups', GROUP_COLUMNS, wanted.groups, writes);
  const questions = await difference(db, 'questions', QUESTION_COLUMNS, wanted.questions, writes);
  const groupChunks = chunked(groups.changed);
  const questionChunks = chunked(questions.changed);
  await upload(db, [...groupChunks, ...questionChunks]);

  const keys = (chunks: { key: string }[]): string => JSON.stringify(chunks.map((c) => c.key));
  const all = [...groupChunks, ...questionChunks];
  await db.batch([
    CREATE_STAGE,
    // The bank still holds the rows that were compared.
    abortIf(`COALESCE((SELECT value FROM bank_state WHERE key = ?), '') <> ?`, WRITES, writes),
    // An import can arrive before the count was read, and `wanted` would not have it.
    abortIf(`COALESCE((SELECT value FROM bank_state WHERE key = 'admin-revision'), '0') <> ?`, adminRevision),
    // Another server may have removed the table since the upload, without writing to the bank.
    abortIf(`(SELECT COUNT(*) FROM ${STAGE} WHERE key ${IN_LIST}) <> ?`, keys(all), new Set(all.map((c) => c.key)).size),
    // Another server may have filled the bank before the count was read.
    ...(onlyIfEmpty ? [abortIf(BANK_HELD)] : []),
    sql(`DELETE FROM question_groups WHERE id ${IN_LIST}`, JSON.stringify(groups.removed)),
    sql(`DELETE FROM questions WHERE id ${IN_LIST}`, JSON.stringify(questions.removed)),
    sql(fromStage('question_groups', GROUP_COLUMNS), keys(groupChunks)),
    sql(fromStage('questions', QUESTION_COLUMNS), keys(questionChunks)),
    sql(
      'UPDATE questions SET seq = m.value FROM json_each(?) AS m WHERE questions.id = m.key',
      JSON.stringify(Object.fromEntries(questions.moved)),
    ),
    sql(
      `INSERT INTO bank_state (key, value) VALUES ('fingerprint', ?), ('built-from', ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      marks.fingerprint,
      builtFrom(marks.content, marks.fingerprint),
    ),
    DROP_STAGE,
  ]);
  return {
    rows: { written: questions.changed.length, moved: questions.moved.length, removed: questions.removed.length },
    groups: { written: groups.changed.length, removed: groups.removed.length },
  };
}
