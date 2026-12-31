import type {
  Answer,
  AttemptConfig,
  AttemptMode,
  AttemptSummary,
  BankQuestion,
  Outcome,
  QuestionGroup,
} from '../../../shared/contract.js';
import { sql, type Database, type Row, type Statement, type Value } from '../db/database.js';
import { BENCHMARK_PERCENT } from '../domain/scoring.js';
import { purgeLimits, type Rule } from './limits.js';

export type AttemptStatus = 'in-progress' | 'submitted';

export interface AttemptRecord {
  id: string;
  examCode: string;
  certificationTitle: string;
  mode: AttemptMode;
  config: AttemptConfig;
  status: AttemptStatus;
  startedAt: string;
  deadlineAt: string | null;
  submittedAt: string | null;
  autoSubmitted: boolean;
  total: number;
  scorePercent: number | null;
  groups: QuestionGroup[];
}

/** The question exactly as it stood when the attempt started. */
export interface ItemSnapshot {
  question: BankQuestion;
  domainName: string;
  objectiveName: string;
}

export interface ItemRecord extends ItemSnapshot {
  questionId: string;
  answer: Answer | null;
  flagged: boolean;
  outcome: Outcome | null;
  /** When a study answer was checked, which also fixed it. */
  checkedAt: string | null;
}

export interface SubmittedItem {
  attemptId: string;
  examCode: string;
  questionId: string;
  domainId: string;
  domainName: string;
  objectiveId: string;
  objectiveName: string;
  outcome: Outcome;
  flagged: boolean;
  /** From a study session, whose answers were shown: not part of any score. */
  study: boolean;
}

/** One question of the user's that counts as seen, and when it was answered; null when it was not. */
export interface Activity {
  examCode: string;
  questionId: string;
  at: string | null;
}

/** Attempts from before study mode have no such setting. */
const toConfig = (json: string): AttemptConfig => {
  const config = JSON.parse(json) as AttemptConfig;
  return { ...config, study: config.study === true };
};

interface AttemptRow {
  id: string;
  exam_code: string;
  certification_title: string;
  mode: AttemptMode;
  config: string;
  status: AttemptStatus;
  started_at: string;
  deadline_at: string | null;
  submitted_at: string | null;
  auto_submitted: number;
  total: number;
  score_percent: number | null;
  groups: string;
}

const toRecord = (row: Row): AttemptRecord => {
  const r = row as unknown as AttemptRow;
  return {
    id: r.id,
    examCode: r.exam_code,
    certificationTitle: r.certification_title,
    mode: r.mode,
    config: toConfig(r.config),
    status: r.status,
    startedAt: r.started_at,
    deadlineAt: r.deadline_at,
    submittedAt: r.submitted_at,
    autoSubmitted: r.auto_submitted === 1,
    total: r.total,
    scorePercent: r.score_percent,
    groups: JSON.parse(r.groups) as QuestionGroup[],
  };
};

const toItem = (row: Row): ItemRecord => ({
  questionId: String(row.question_id),
  question: JSON.parse(String(row.snapshot)) as BankQuestion,
  domainName: String(row.domain_name),
  objectiveName: String(row.objective_name),
  answer: row.answer === null ? null : (JSON.parse(String(row.answer)) as Answer),
  flagged: row.flagged === 1,
  outcome: row.outcome as Outcome | null,
  checkedAt: row.checked_at === null ? null : String(row.checked_at),
});

export const toSummary = (attempt: AttemptRecord, answered: number, flagged: number): AttemptSummary => ({
  id: attempt.id,
  examCode: attempt.examCode,
  certificationTitle: attempt.certificationTitle,
  mode: attempt.mode,
  status: attempt.status,
  startedAt: attempt.startedAt,
  submittedAt: attempt.submittedAt,
  deadlineAt: attempt.deadlineAt,
  total: attempt.total,
  answered,
  flagged,
  scorePercent: attempt.scorePercent,
  passedBenchmark: attempt.scorePercent === null || attempt.config.study ? null : attempt.scorePercent >= BENCHMARK_PERCENT,
  study: attempt.config.study,
});

const attemptStatement = (userId: string, id: string): Statement =>
  sql('SELECT * FROM attempts WHERE id = ? AND user_id = ?', id, userId);

/** What stands in the way of another exam. */
export interface ExamCaps {
  /** Counts the exams started; it is kept apart from them, so discarding one gives nothing back. */
  daily: Rule;
  inProgress: number;
  now: number;
}

/** Why an exam was not stored: the day's count, until it opens again, or too many unfinished ones. */
export type Refusal = { fullUntil: number } | 'in-progress';

/** `INSERT ... VALUES`, or the same row only when `condition` holds. */
const insertStatement = (into: string, values: Value[], condition?: Statement): Statement => {
  const marks = values.map(() => '?').join(', ');
  return condition
    ? sql(`INSERT INTO ${into} SELECT ${marks} WHERE ${condition.sql}`, ...values, ...condition.args)
    : sql(`INSERT INTO ${into} VALUES (${marks})`, ...values);
};

/** Items are deleted explicitly: a hosted database is not relied on to cascade. */
const deleteStatements = (where: string, ...args: string[]): Statement[] => [
  sql(`DELETE FROM attempt_items WHERE attempt_id IN (SELECT id FROM attempts WHERE ${where})`, ...args),
  sql(`DELETE FROM attempts WHERE ${where}`, ...args),
];

export class AttemptRepository {
  constructor(private readonly db: Database) {}

  /**
   * Stores a new attempt. With `caps` it is stored and counted only if both have room, all in the one
   * batch, so that exams started together cannot pass a cap between them.
   */
  async insert(userId: string, attempt: AttemptRecord, items: ItemSnapshot[], caps?: ExamCaps): Promise<Refusal | null> {
    const room =
      caps &&
      sql(
        `(SELECT COUNT(*) FROM attempts WHERE user_id = ? AND status = 'in-progress') < ?
         AND NOT EXISTS (SELECT 1 FROM rate_limits WHERE key = ? AND hits >= ?)`,
        userId,
        caps.inProgress,
        caps.daily.key,
        caps.daily.limit,
      );
    const stored = caps && sql('EXISTS (SELECT 1 FROM attempts WHERE id = ?)', attempt.id);
    const statements = [
      insertStatement(
        `attempts (id, user_id, exam_code, certification_title, mode, config, status, started_at, deadline_at, total, groups)`,
        [
          attempt.id,
          userId,
          attempt.examCode,
          attempt.certificationTitle,
          attempt.mode,
          JSON.stringify(attempt.config),
          attempt.status,
          attempt.startedAt,
          attempt.deadlineAt,
          attempt.total,
          JSON.stringify(attempt.groups),
        ],
        room,
      ),
      ...items.map((item, position) =>
        insertStatement(
          `attempt_items (attempt_id, position, question_id, domain_id, domain_name, objective_id, objective_name, snapshot)`,
          [
            attempt.id,
            position,
            item.question.id,
            item.question.domainId,
            item.domainName,
            item.question.objectiveId,
            item.objectiveName,
            JSON.stringify(item.question),
          ],
          stored,
        ),
      ),
    ];
    if (!caps) {
      await this.db.batch(statements);
      return null;
    }
    const results = await this.db.batch([
      ...purgeLimits(caps.now),
      ...statements,
      sql(
        `INSERT INTO rate_limits (key, hits, expires_at) SELECT ?, 1, ? WHERE EXISTS (SELECT 1 FROM attempts WHERE id = ?)
         ON CONFLICT (key) DO UPDATE SET hits = hits + 1`,
        caps.daily.key,
        caps.now + caps.daily.seconds * 1000,
        attempt.id,
      ),
      sql(
        `SELECT EXISTS (SELECT 1 FROM attempts WHERE id = ?) AS stored,
                (SELECT expires_at FROM rate_limits WHERE key = ? AND hits >= ?) AS full_until`,
        attempt.id,
        caps.daily.key,
        caps.daily.limit,
      ),
    ]);
    const outcome = results.at(-1)!.rows[0]!;
    if (Number(outcome.stored) === 1) return null;
    return outcome.full_until === null ? 'in-progress' : { fullUntil: Number(outcome.full_until) };
  }

  /** Null when the attempt is another user's, exactly as when there is none. */
  async find(userId: string, id: string): Promise<AttemptRecord | null> {
    const { sql: text, args } = attemptStatement(userId, id);
    const row = await this.db.get(text, ...args);
    return row ? toRecord(row) : null;
  }

  /** The attempt with all its items, in one round trip. */
  async load(userId: string, id: string): Promise<{ attempt: AttemptRecord; items: ItemRecord[] } | null> {
    const [attempts, items] = await this.db.batch([
      attemptStatement(userId, id),
      sql('SELECT * FROM attempt_items WHERE attempt_id = ? ORDER BY position', id),
    ]);
    const row = attempts!.rows[0];
    return row ? { attempt: toRecord(row), items: items!.rows.map(toItem) } : null;
  }

  /** The attempt with one of its items, in one round trip. */
  async loadItem(userId: string, id: string, questionId: string): Promise<{ attempt: AttemptRecord; item: ItemRecord | null } | null> {
    const [attempts, items] = await this.db.batch([
      attemptStatement(userId, id),
      sql('SELECT * FROM attempt_items WHERE attempt_id = ? AND question_id = ?', id, questionId),
    ]);
    const row = attempts!.rows[0];
    const item = items!.rows[0];
    return row ? { attempt: toRecord(row), item: item ? toItem(item) : null } : null;
  }

  /**
   * False when the answer was checked, or the attempt is no longer open: an answer never lands after
   * either.
   */
  async saveItem(userId: string, attemptId: string, questionId: string, answer: Answer | null, flagged: boolean): Promise<boolean> {
    return this.updateItem(userId, attemptId, questionId, 'answer = ?, flagged = ?', [
      answer === null ? null : JSON.stringify(answer),
      flagged ? 1 : 0,
    ], 'AND checked_at IS NULL');
  }

  /** For a checked item, of which only the flag can still change. */
  async saveFlag(userId: string, attemptId: string, questionId: string, flagged: boolean): Promise<boolean> {
    return this.updateItem(userId, attemptId, questionId, 'flagged = ?', [flagged ? 1 : 0]);
  }

  /** Saves and locks in one statement, so that of two checks only one sets the answer. False as for `saveItem`. */
  async checkItem(userId: string, attemptId: string, questionId: string, answer: Answer, at: string): Promise<boolean> {
    return this.updateItem(userId, attemptId, questionId, 'answer = ?, checked_at = ?', [JSON.stringify(answer), at], 'AND checked_at IS NULL');
  }

  private async updateItem(
    userId: string,
    attemptId: string,
    questionId: string,
    set: string,
    values: Value[],
    condition = '',
  ): Promise<boolean> {
    const changes = await this.db.run(
      `UPDATE attempt_items SET ${set}
       WHERE attempt_id = ? AND question_id = ? ${condition}
         AND attempt_id IN (SELECT id FROM attempts WHERE user_id = ? AND status = 'in-progress')`,
      ...values,
      attemptId,
      questionId,
      userId,
    );
    return changes > 0;
  }

  /**
   * What counts towards study plans: every question of a submitted attempt, and the checked ones of an
   * open study session. `since` leaves out attempts submitted before it.
   */
  async activity(userId: string, examCodes: string[], since = ''): Promise<Activity[]> {
    const rows = await this.db.all(
      `SELECT a.exam_code, i.question_id,
              COALESCE(i.checked_at, CASE WHEN a.status = 'submitted' AND i.answer IS NOT NULL THEN a.submitted_at END) AS at
       FROM attempts a JOIN attempt_items i ON i.attempt_id = a.id
       WHERE a.user_id = ? AND a.exam_code IN (SELECT value FROM json_each(?))
         AND (a.status = 'in-progress' OR a.submitted_at >= ?)
         AND (a.status = 'submitted' OR i.checked_at IS NOT NULL)`,
      userId,
      JSON.stringify(examCodes),
      since,
    );
    return rows.map((r) => ({
      examCode: String(r.exam_code),
      questionId: String(r.question_id),
      at: r.at === null ? null : String(r.at),
    }));
  }

  /**
   * Records the grades and closes the attempt in one step. Call in the transaction that read the graded
   * answers and saw the attempt open, so that no save and no second submission can come between.
   */
  async finalize(
    attemptId: string,
    result: { submittedAt: string; autoSubmitted: boolean; scorePercent: number; outcomes: Map<string, Outcome> },
  ): Promise<void> {
    await this.db.batch([
      sql(
        `UPDATE attempts SET status = 'submitted', submitted_at = ?, auto_submitted = ?, score_percent = ?
         WHERE id = ? AND status = 'in-progress'`,
        result.submittedAt,
        result.autoSubmitted ? 1 : 0,
        result.scorePercent,
        attemptId,
      ),
      ...[...result.outcomes].map(([questionId, outcome]) =>
        sql('UPDATE attempt_items SET outcome = ? WHERE attempt_id = ? AND question_id = ?', outcome, attemptId, questionId),
      ),
    ]);
  }

  async timedInProgress(userId: string): Promise<{ id: string; deadlineAt: string }[]> {
    const rows = await this.db.all(
      `SELECT id, deadline_at FROM attempts WHERE user_id = ? AND status = 'in-progress' AND deadline_at IS NOT NULL`,
      userId,
    );
    return rows.map((r) => ({ id: String(r.id), deadlineAt: String(r.deadline_at) }));
  }

  /** Newest first. */
  async summaries(
    userId: string,
    filter: { examCode?: string | undefined; status?: AttemptStatus | undefined } = {},
  ): Promise<AttemptSummary[]> {
    const where = ['a.user_id = ?'];
    const params = [userId];
    for (const [column, value] of [
      ['a.exam_code', filter.examCode],
      ['a.status', filter.status],
    ] as const) {
      if (value === undefined) continue;
      where.push(`${column} = ?`);
      params.push(value);
    }
    const rows = await this.db.all(
      `SELECT a.*,
         (SELECT COUNT(*) FROM attempt_items i WHERE i.attempt_id = a.id AND i.answer IS NOT NULL) AS answered,
         (SELECT COUNT(*) FROM attempt_items i WHERE i.attempt_id = a.id AND i.flagged = 1) AS flagged
       FROM attempts a WHERE ${where.join(' AND ')}
       ORDER BY a.started_at DESC, a.rowid DESC`,
      ...params,
    );
    return rows.map((row) => toSummary(toRecord(row), Number(row.answered), Number(row.flagged)));
  }

  /** Every item of the user's submitted attempts, oldest submission first. */
  async submittedItems(userId: string, examCode?: string): Promise<SubmittedItem[]> {
    const rows = await this.db.all(
      `SELECT i.attempt_id, a.exam_code, i.question_id, i.domain_id, i.domain_name, i.objective_id, i.objective_name,
              i.outcome, i.flagged, json_extract(a.config, '$.study') AS study
       FROM attempt_items i JOIN attempts a ON a.id = i.attempt_id
       WHERE a.user_id = ? AND a.status = 'submitted' ${examCode === undefined ? '' : 'AND a.exam_code = ?'}
       ORDER BY a.submitted_at, a.rowid, i.position`,
      userId,
      ...(examCode === undefined ? [] : [examCode]),
    );
    return rows.map((r) => ({
      attemptId: String(r.attempt_id),
      examCode: String(r.exam_code),
      questionId: String(r.question_id),
      domainId: String(r.domain_id),
      domainName: String(r.domain_name),
      objectiveId: String(r.objective_id),
      objectiveName: String(r.objective_name),
      outcome: r.outcome as Outcome,
      flagged: r.flagged === 1,
      study: r.study === 1,
    }));
  }

  /** False when there was no open attempt to remove. */
  async discard(userId: string, id: string): Promise<boolean> {
    const results = await this.db.batch(deleteStatements(`id = ? AND user_id = ? AND status = 'in-progress'`, id, userId));
    return results[1]!.changes > 0;
  }

  /** The number of attempts removed. */
  async reset(userId: string, examCode: string | null): Promise<number> {
    const statements =
      examCode === null
        ? deleteStatements('user_id = ?', userId)
        : deleteStatements('user_id = ? AND exam_code = ?', userId, examCode);
    return (await this.db.batch(statements))[1]!.changes;
  }

  /** Gives attempts made before there were accounts to their owner. */
  async claimUnowned(userId: string): Promise<void> {
    await this.db.run('UPDATE attempts SET user_id = ? WHERE user_id IS NULL', userId);
  }
}
