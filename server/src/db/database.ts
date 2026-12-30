import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BankQuestion } from '../../../shared/contract.js';
import { contentHash } from '../content/integrity.js';

/** Entry n upgrades a database from user_version n to n + 1. Never edit a released entry. */
export const MIGRATIONS: readonly (string | ((db: DatabaseSync) => void))[] = [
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
  tieReviewsToContent,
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
];

/**
 * Approvals become tied to the content they were given for, and admin imports move into their own
 * tables so that rebuilding the bank from content can never destroy one.
 */
function tieReviewsToContent(db: DatabaseSync): void {
  db.exec(`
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
  `);
  // Earlier decisions are taken to be about the questions as last loaded, the closest record there is.
  const question = db.prepare('UPDATE questions SET content_hash = ? WHERE id = ?');
  const reviews = db.prepare('UPDATE reviews SET content_hash = ? WHERE question_id = ?');
  for (const row of db.prepare('SELECT id, data FROM questions').all()) {
    const hash = contentHash(JSON.parse(String(row.data)) as BankQuestion);
    question.run(hash, String(row.id));
    reviews.run(hash, String(row.id));
  }
}

export type Database = DatabaseSync;

export function openDatabase(dbPath: string): Database {
  if (dbPath !== ':memory:') mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  migrate(db);
  return db;
}

function migrate(db: Database): void {
  const current = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  if (current > MIGRATIONS.length) throw new Error(`Database version ${current} is newer than this server understands`);
  for (let version = current; version < MIGRATIONS.length; version++) {
    transaction(db, () => {
      const migration = MIGRATIONS[version]!;
      if (typeof migration === 'string') db.exec(migration);
      else migration(db);
      db.exec(`PRAGMA user_version = ${version + 1}`);
    });
  }
}

/** node:sqlite is synchronous, so `work` must not await. */
export function transaction<T>(db: Database, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
