import type {
  Answer,
  AttemptConfig,
  AttemptMode,
  AttemptSummary,
  BankQuestion,
  Outcome,
  QuestionGroup,
} from '../../../shared/contract.js';
import { transaction, type Database } from '../db/database.js';
import { BENCHMARK_PERCENT } from '../domain/scoring.js';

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
}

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

const toRecord = (row: AttemptRow): AttemptRecord => ({
  id: row.id,
  examCode: row.exam_code,
  certificationTitle: row.certification_title,
  mode: row.mode,
  config: JSON.parse(row.config) as AttemptConfig,
  status: row.status,
  startedAt: row.started_at,
  deadlineAt: row.deadline_at,
  submittedAt: row.submitted_at,
  autoSubmitted: row.auto_submitted === 1,
  total: row.total,
  scorePercent: row.score_percent,
  groups: JSON.parse(row.groups) as QuestionGroup[],
});

export class AttemptRepository {
  constructor(private readonly db: Database) {}

  insert(userId: string, attempt: AttemptRecord, items: ItemSnapshot[]): void {
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO attempts (id, user_id, exam_code, certification_title, mode, config, status, started_at, deadline_at, total, groups)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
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
        );
      const insert = this.db.prepare(
        `INSERT INTO attempt_items
           (attempt_id, position, question_id, domain_id, domain_name, objective_id, objective_name, snapshot)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      items.forEach((item, position) => {
        insert.run(
          attempt.id,
          position,
          item.question.id,
          item.question.domainId,
          item.domainName,
          item.question.objectiveId,
          item.objectiveName,
          JSON.stringify(item.question),
        );
      });
    });
  }

  /** Null when the attempt is another user's, exactly as when there is none. */
  find(userId: string, id: string): AttemptRecord | null {
    const row = this.db.prepare('SELECT * FROM attempts WHERE id = ? AND user_id = ?').get(id, userId) as AttemptRow | undefined;
    return row ? toRecord(row) : null;
  }

  /** For an attempt already obtained through `find` or `timedInProgress`. */
  items(attemptId: string): ItemRecord[] {
    const rows = this.db.prepare('SELECT * FROM attempt_items WHERE attempt_id = ? ORDER BY position').all(attemptId);
    return rows.map((row) => this.toItem(row));
  }

  item(userId: string, attemptId: string, questionId: string): ItemRecord | null {
    const row = this.db
      .prepare(
        `SELECT i.* FROM attempt_items i JOIN attempts a ON a.id = i.attempt_id
         WHERE i.attempt_id = ? AND i.question_id = ? AND a.user_id = ?`,
      )
      .get(attemptId, questionId, userId);
    return row ? this.toItem(row) : null;
  }

  private toItem(row: Record<string, unknown>): ItemRecord {
    return {
      questionId: String(row.question_id),
      question: JSON.parse(String(row.snapshot)) as BankQuestion,
      domainName: String(row.domain_name),
      objectiveName: String(row.objective_name),
      answer: row.answer === null ? null : (JSON.parse(String(row.answer)) as Answer),
      flagged: row.flagged === 1,
      outcome: row.outcome as Outcome | null,
    };
  }

  saveItem(userId: string, attemptId: string, questionId: string, answer: Answer | null, flagged: boolean): void {
    this.db
      .prepare(
        `UPDATE attempt_items SET answer = ?, flagged = ?
         WHERE attempt_id = ? AND question_id = ? AND attempt_id IN (SELECT id FROM attempts WHERE user_id = ?)`,
      )
      .run(answer === null ? null : JSON.stringify(answer), flagged ? 1 : 0, attemptId, questionId, userId);
  }

  /** Records the grades and closes the attempt in one step; does nothing if it is already closed. */
  finalize(
    attemptId: string,
    result: { submittedAt: string; autoSubmitted: boolean; scorePercent: number; outcomes: Map<string, Outcome> },
  ): void {
    transaction(this.db, () => {
      const changed = this.db
        .prepare(
          `UPDATE attempts SET status = 'submitted', submitted_at = ?, auto_submitted = ?, score_percent = ?
           WHERE id = ? AND status = 'in-progress'`,
        )
        .run(result.submittedAt, result.autoSubmitted ? 1 : 0, result.scorePercent, attemptId);
      if (Number(changed.changes) === 0) return;
      const update = this.db.prepare('UPDATE attempt_items SET outcome = ? WHERE attempt_id = ? AND question_id = ?');
      for (const [questionId, outcome] of result.outcomes) update.run(outcome, attemptId, questionId);
    });
  }

  /** Every user's: the clock runs out for all of them alike. */
  timedInProgress(): AttemptRecord[] {
    const rows = this.db.prepare(`SELECT * FROM attempts WHERE status = 'in-progress' AND deadline_at IS NOT NULL`).all();
    return (rows as unknown as AttemptRow[]).map(toRecord);
  }

  /** Newest first. */
  summaries(
    userId: string,
    filter: { examCode?: string | undefined; status?: AttemptStatus | undefined; id?: string } = {},
  ): AttemptSummary[] {
    const where = ['a.user_id = ?'];
    const params = [userId];
    for (const [column, value] of [
      ['a.exam_code', filter.examCode],
      ['a.status', filter.status],
      ['a.id', filter.id],
    ] as const) {
      if (value === undefined) continue;
      where.push(`${column} = ?`);
      params.push(value);
    }
    const rows = this.db
      .prepare(
        `SELECT a.*,
           (SELECT COUNT(*) FROM attempt_items i WHERE i.attempt_id = a.id AND i.answer IS NOT NULL) AS answered,
           (SELECT COUNT(*) FROM attempt_items i WHERE i.attempt_id = a.id AND i.flagged = 1) AS flagged
         FROM attempts a WHERE ${where.join(' AND ')}
         ORDER BY a.started_at DESC, a.rowid DESC`,
      )
      .all(...params) as unknown as (AttemptRow & { answered: number; flagged: number })[];
    return rows.map((row) => ({
      id: row.id,
      examCode: row.exam_code,
      certificationTitle: row.certification_title,
      mode: row.mode,
      status: row.status,
      startedAt: row.started_at,
      submittedAt: row.submitted_at,
      deadlineAt: row.deadline_at,
      total: row.total,
      answered: row.answered,
      flagged: row.flagged,
      scorePercent: row.score_percent,
      passedBenchmark: row.score_percent === null ? null : row.score_percent >= BENCHMARK_PERCENT,
    }));
  }

  /** Every item of the user's submitted attempts, oldest submission first. */
  submittedItems(userId: string, examCode?: string): SubmittedItem[] {
    const rows = this.db
      .prepare(
        `SELECT i.attempt_id, a.exam_code, i.question_id, i.domain_id, i.domain_name, i.objective_id, i.objective_name,
                i.outcome, i.flagged
         FROM attempt_items i JOIN attempts a ON a.id = i.attempt_id
         WHERE a.user_id = ? AND a.status = 'submitted' ${examCode === undefined ? '' : 'AND a.exam_code = ?'}
         ORDER BY a.submitted_at, a.rowid, i.position`,
      )
      .all(userId, ...(examCode === undefined ? [] : [examCode]));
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
    }));
  }

  discard(userId: string, id: string): void {
    this.db.prepare(`DELETE FROM attempts WHERE id = ? AND user_id = ? AND status = 'in-progress'`).run(id, userId);
  }

  /** Items follow through the foreign key. */
  reset(userId: string, examCode: string | null): number {
    return transaction(this.db, () => {
      const result =
        examCode === null
          ? this.db.prepare('DELETE FROM attempts WHERE user_id = ?').run(userId)
          : this.db.prepare('DELETE FROM attempts WHERE user_id = ? AND exam_code = ?').run(userId, examCode);
      return Number(result.changes);
    });
  }

  /** Gives attempts made before there were accounts to their owner. */
  claimUnowned(userId: string): void {
    this.db.prepare('UPDATE attempts SET user_id = ? WHERE user_id IS NULL').run(userId);
  }
}
