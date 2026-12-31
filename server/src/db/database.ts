/**
 * The database the repositories use, the schema, and the local driver (node:sqlite). The hosted driver
 * is in hosted.ts.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BankQuestion } from '../../../shared/contract.js';
import { contentHash } from '../content/integrity.js';

export type Value = string | number | null;
export type Row = Record<string, unknown>;

export interface Statement {
  sql: string;
  args: Value[];
}

export const sql = (text: string, ...args: Value[]): Statement => ({ sql: text, args });

export interface Result {
  rows: Row[];
  /** Rows written; 0 for a statement that returns rows. */
  changes: number;
}

export interface Connection {
  execute(statement: Statement): Promise<Result>;
  /** In order, all or nothing, and in one round trip to a hosted database. */
  batch(statements: Statement[]): Promise<Result[]>;
}

/** A connection of its own, plus transactions on it. */
export interface Driver extends Connection {
  /** Holds the write lock while `work` runs, which may be run again if the database was busy. */
  transaction<T>(work: (inside: Connection) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export class Database {
  /** The transaction the current call chain is in, so that other requests never join it. */
  private readonly current = new AsyncLocalStorage<{ connection: Connection; open: boolean }>();

  constructor(private readonly driver: Driver) {}

  private connection(): Connection {
    const transaction = this.current.getStore();
    if (!transaction) return this.driver;
    // A query nobody awaited would otherwise run after the commit.
    if (!transaction.open) throw new Error('A query outlived its transaction');
    return transaction.connection;
  }

  async all(text: string, ...args: Value[]): Promise<Row[]> {
    return (await this.connection().execute({ sql: text, args })).rows;
  }

  async get(text: string, ...args: Value[]): Promise<Row | undefined> {
    return (await this.all(text, ...args))[0];
  }

  /** The number of rows written. */
  async run(text: string, ...args: Value[]): Promise<number> {
    return (await this.connection().execute({ sql: text, args })).changes;
  }

  async batch(statements: Statement[]): Promise<Result[]> {
    return this.connection().batch(statements);
  }

  /**
   * Everything `work` asks of this database happens in one write transaction. Keep it short: a hosted
   * database stops one after 5 seconds. Inside a transaction, this joins it.
   */
  transaction<T>(work: () => Promise<T>): Promise<T> {
    if (this.current.getStore()) return work();
    return this.driver.transaction((connection) => {
      const transaction = { connection, open: true };
      return this.current.run(transaction, async () => {
        try {
          return await work();
        } finally {
          transaction.open = false;
        }
      });
    });
  }

  close(): Promise<void> {
    return this.driver.close();
  }
}

export const isUniqueViolation = (error: unknown, column: string): boolean =>
  error instanceof Error && error.message.includes(`UNIQUE constraint failed: ${column}`);

/** A migration that also converts rows. A hosted database never held rows to convert, so it takes `schema`. */
type Conversion = ((db: DatabaseSync) => void) & { schema: string };

/** Entry n upgrades a database from version n to n + 1. Never edit a released entry. */
export const MIGRATIONS: readonly (string | Conversion)[] = [
  `
  CREATE TABLE questions (
    id TEXT PRIMARY KEY,
    exam_code TEXT NOT NULL,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    origin TEXT NOT NULL,
    seed_status TEXT NOT NULL,
    has_problems INTEGER NOT NULL,
    domain_id TEXT NOT NULL,
    objective_id TEXT NOT NULL,
    difficulty TEXT NOT NULL,
    topic TEXT NOT NULL,
    stem TEXT NOT NULL,
    group_id TEXT,
    corrections INTEGER NOT NULL,
    managed_by TEXT NOT NULL CHECK (managed_by IN ('content', 'admin')),
    data TEXT NOT NULL
  );
  CREATE INDEX questions_exam ON questions (exam_code, seq);

  CREATE TABLE question_groups (
    id TEXT PRIMARY KEY,
    exam_code TEXT NOT NULL,
    managed_by TEXT NOT NULL CHECK (managed_by IN ('content', 'admin')),
    data TEXT NOT NULL
  );

  -- Admin decisions live apart from the bank so that re-seeding never loses them.
  CREATE TABLE reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id TEXT NOT NULL,
    status TEXT NOT NULL,
    note TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX reviews_question ON reviews (question_id, id);

  CREATE VIEW question_view AS
  SELECT q.*,
    CASE WHEN q.has_problems = 1 THEN 'unreviewed'
    ELSE COALESCE((SELECT r.status FROM reviews r WHERE r.question_id = q.id ORDER BY r.id DESC LIMIT 1), q.seed_status)
    END AS status
  FROM questions q;

  CREATE TABLE attempts (
    id TEXT PRIMARY KEY,
    exam_code TEXT NOT NULL,
    certification_title TEXT NOT NULL,
    mode TEXT NOT NULL,
    config TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('in-progress', 'submitted')),
    started_at TEXT NOT NULL,
    deadline_at TEXT,
    submitted_at TEXT,
    auto_submitted INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL,
    score_percent REAL,
    groups TEXT NOT NULL
  );
  CREATE INDEX attempts_exam ON attempts (exam_code, status);

  CREATE TABLE attempt_items (
    attempt_id TEXT NOT NULL REFERENCES attempts (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    question_id TEXT NOT NULL,
    domain_id TEXT NOT NULL,
    domain_name TEXT NOT NULL,
    objective_id TEXT NOT NULL,
    objective_name TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    answer TEXT,
    flagged INTEGER NOT NULL DEFAULT 0,
    outcome TEXT,
    PRIMARY KEY (attempt_id, question_id)
  );
  `,
  Object.assign(tieReviewsToContent, { schema: tieReviewsSchema() }),
  // Accounts. Attempts from before them have no owner until the first local account claims them.
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT,
    google_sub TEXT UNIQUE,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  -- Only hashes of the tokens held by browsers are stored, here and below.
  CREATE TABLE user_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX user_sessions_user ON user_sessions (user_id);

  -- A Google sign-in that has been started and has not come back yet.
  CREATE TABLE oauth_flows (
    token_hash TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    nonce TEXT NOT NULL,
    next TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  -- A Google identity waiting for the password of the account that has its email address.
  CREATE TABLE pending_links (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    google_sub TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  ALTER TABLE attempts ADD COLUMN user_id TEXT REFERENCES users (id) ON DELETE CASCADE;
  CREATE INDEX attempts_user ON attempts (user_id, exam_code, status);
  `,
  // What the stored bank was built from, so that an unchanged one is not written again.
  `
  CREATE TABLE bank_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // Counters for the limits on sign-in, sign-up and starting exams (repo/limits.ts).
  `
  CREATE TABLE rate_limits (key TEXT PRIMARY KEY, hits INTEGER NOT NULL, expires_at INTEGER NOT NULL);
  CREATE INDEX rate_limits_expiry ON rate_limits (expires_at);
  `,
  // Account emails. Google has verified the address of every account it is linked to.
  `
  ALTER TABLE users ADD COLUMN email_verified_at TEXT;
  UPDATE users SET email_verified_at = created_at WHERE google_sub IS NOT NULL;

  -- The links sent by email: each works once, for the address it was sent to.
  CREATE TABLE email_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('reset', 'verify')),
    expires_at TEXT NOT NULL
  );
  CREATE INDEX email_tokens_user ON email_tokens (user_id);
  `,
  // Sessions that can be listed, two-step sign-in, the admin log, study mode, study plans and reminders.
  // Additive: the version before this one names its columns when it writes, so it works beside these.
  `
  -- Sessions made by the version before this one have no id until they are first listed.
  ALTER TABLE user_sessions ADD COLUMN id TEXT;
  ALTER TABLE user_sessions ADD COLUMN last_seen_at TEXT;
  ALTER TABLE user_sessions ADD COLUMN device TEXT;
  ALTER TABLE user_sessions ADD COLUMN two_factor_at TEXT;
  UPDATE user_sessions SET id = lower(hex(randomblob(16))), last_seen_at = created_at, device = 'Unknown device';
  CREATE UNIQUE INDEX user_sessions_id ON user_sessions (id);
  CREATE INDEX user_sessions_expiry ON user_sessions (expires_at);
  CREATE INDEX oauth_flows_expiry ON oauth_flows (expires_at);
  CREATE INDEX pending_links_expiry ON pending_links (expires_at);
  CREATE INDEX email_tokens_expiry ON email_tokens (expires_at);

  -- The secret is encrypted (domain/totp.ts). It is pending until two_factor_enabled_at is set.
  ALTER TABLE users ADD COLUMN two_factor_secret TEXT;
  ALTER TABLE users ADD COLUMN two_factor_enabled_at TEXT;
  ALTER TABLE users ADD COLUMN two_factor_step INTEGER;
  CREATE TABLE recovery_codes (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    PRIMARY KEY (user_id, code_hash)
  );

  -- Only ever added to. No reference to users: what was done stays on record.
  CREATE TABLE admin_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    details TEXT NOT NULL
  );

  -- Set when a study answer is checked; from then on the answer is fixed.
  ALTER TABLE attempt_items ADD COLUMN checked_at TEXT;

  CREATE TABLE study_plans (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    exam_code TEXT NOT NULL,
    target_date TEXT NOT NULL,
    days TEXT NOT NULL,
    questions_per_day INTEGER NOT NULL,
    reminders INTEGER NOT NULL,
    time_zone TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, exam_code)
  );
  CREATE INDEX study_plans_reminders ON study_plans (user_id) WHERE reminders = 1;

  -- The day, in UTC, of the last reminder: claimed before sending, so that none goes twice.
  ALTER TABLE users ADD COLUMN reminded_on TEXT;
  CREATE TABLE unsubscribe_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX unsubscribe_tokens_expiry ON unsubscribe_tokens (expires_at);
  `,
];

/**
 * Approvals become tied to the content they were given for, and admin imports move into their own
 * tables so that rebuilding the bank from content can never destroy one.
 */
function tieReviewsSchema(): string {
  return `
    CREATE TABLE admin_questions (id TEXT PRIMARY KEY, position INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TABLE admin_groups (id TEXT PRIMARY KEY, exam_code TEXT NOT NULL, data TEXT NOT NULL);
    INSERT INTO admin_questions (id, position, data) SELECT id, seq, data FROM questions WHERE managed_by = 'admin';
    INSERT INTO admin_groups (id, exam_code, data) SELECT id, exam_code, data FROM question_groups WHERE managed_by = 'admin';

    ALTER TABLE questions ADD COLUMN content_hash TEXT;
    ALTER TABLE reviews ADD COLUMN content_hash TEXT;

    DROP VIEW question_view;
    CREATE VIEW question_view AS
    SELECT q.*,
      CASE WHEN q.has_problems = 1 THEN 'unreviewed'
      ELSE COALESCE((
        SELECT CASE WHEN r.status IN ('verified', 'corrected') AND r.content_hash IS NOT q.content_hash
                    THEN q.seed_status ELSE r.status END
        FROM reviews r WHERE r.question_id = q.id ORDER BY r.id DESC LIMIT 1), q.seed_status)
      END AS status
    FROM questions q;
  `;
}

function tieReviewsToContent(db: DatabaseSync): void {
  db.exec(tieReviewsSchema());
  // Earlier decisions are taken to be about the questions as last loaded, the closest record there is.
  const question = db.prepare('UPDATE questions SET content_hash = ? WHERE id = ?');
  const reviews = db.prepare('UPDATE reviews SET content_hash = ? WHERE question_id = ?');
  for (const row of db.prepare('SELECT id, data FROM questions').all()) {
    const hash = contentHash(JSON.parse(String(row.data)) as BankQuestion);
    question.run(hash, String(row.id));
    reviews.run(hash, String(row.id));
  }
}

/** One queue per file: two servers in one process must not wait for each other inside SQLite. */
const queues = new Map<string, Queue>();

type Queue = <T>(work: () => T | Promise<T>) => Promise<T>;

function createQueue(): Queue {
  let tail: Promise<unknown> = Promise.resolve();
  return (work) => {
    const result = tail.then(work);
    tail = result.catch(() => undefined);
    return result;
  };
}

export function openDatabase(dbPath: string): Database {
  if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  try {
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return new Database(localDriver(db, dbPath));
}

/**
 * There is a single connection, so everything takes its turn: nothing from another request can land
 * inside an open transaction.
 */
function localDriver(db: DatabaseSync, dbPath: string): Driver {
  const queue = (dbPath !== ':memory:' && queues.get(dbPath)) || createQueue();
  if (dbPath !== ':memory:') queues.set(dbPath, queue);

  const execute = ({ sql: text, args }: Statement): Result => {
    const statement = db.prepare(text);
    if (statement.columns().length === 0) return { rows: [], changes: Number(statement.run(...args).changes) };
    // node:sqlite rows have no prototype.
    return { rows: statement.all(...args).map((row) => ({ ...row })), changes: 0 };
  };
  const inside: Connection = {
    execute: async (statement) => execute(statement),
    batch: async (statements) => statements.map(execute),
  };

  return {
    execute: (statement) => queue(() => execute(statement)),
    batch: (statements) => queue(() => atomically(db, () => statements.map(execute))),
    transaction: (work) => queue(() => atomically(db, () => work(inside))),
    close: () => queue(() => db.close()),
  };
}

async function atomically<T>(db: DatabaseSync, work: () => T | Promise<T>): Promise<T> {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = await work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function migrate(db: DatabaseSync): void {
  const version = (): number => Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  const current = version();
  if (current > MIGRATIONS.length) throw new Error(`Database version ${current} is newer than this server understands`);
  while (version() < MIGRATIONS.length) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // Read again under the write lock: another server may have just applied it.
      const next = version();
      const migration = MIGRATIONS[next];
      if (migration !== undefined) {
        if (typeof migration === 'string') db.exec(migration);
        else migration(db);
        db.exec(`PRAGMA user_version = ${next + 1}`);
      }
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
}
