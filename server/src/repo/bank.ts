import type {
  AdminQuestionRow,
  AdminSummary,
  BankQuestion,
  Difficulty,
  Origin,
  Page,
  QuestionGroup,
  QuestionType,
  Validation,
  ValidationStatus,
} from '../../../shared/contract.js';
import { heldBack } from '../content/bundle.js';
import { contentHash, questionProblems, type IntegrityContext } from '../content/integrity.js';
import type { LoadedContent, LoadedGroup } from '../content/model.js';
import { transaction, type Database } from '../db/database.js';
import type { Candidate } from '../domain/selection.js';

export type ManagedBy = 'content' | 'admin';

export interface StoredQuestion {
  question: BankQuestion;
  hasProblems: boolean;
  managedBy: ManagedBy;
}

/** What happened to admin imports when the bank was rebuilt. */
export interface SeedReport {
  /** A content question with the same id is used instead; the import returns when it goes away. */
  shadowed: string[];
  /** The content question with the same id has problems, so the valid import is used. */
  kept: string[];
  /** Imports that no longer fit the catalog or their group. */
  heldBack: { id: string; reason: string }[];
}

export interface QuestionFilter {
  examCode?: string | undefined;
  status?: ValidationStatus | undefined;
  type?: QuestionType | undefined;
  origin?: Origin | undefined;
  domainId?: string | undefined;
  q?: string | undefined;
  page: number;
  pageSize: number;
}

interface QuestionRow {
  id: string;
  status: ValidationStatus;
  has_problems: number;
  managed_by: ManagedBy;
  data: string;
  content_hash: string;
}

/** A question may only be examined when it is approved and its group (if any) is present. */
const ELIGIBLE = `status IN ('verified', 'corrected') AND (group_id IS NULL OR group_id IN (SELECT id FROM question_groups))`;

export class BankRepository {
  constructor(private readonly db: Database) {}

  /**
   * Rebuilds the bank from the content files and the stored admin imports. Imports are never deleted:
   * content shadows one with the same id, unless only the import is free of problems. Each import is
   * checked again, because the catalog may have changed. Review decisions are untouched.
   */
  seed(content: LoadedContent): SeedReport {
    const report: SeedReport = { shadowed: [], kept: [], heldBack: [] };
    transaction(this.db, () => {
      this.db.exec('DELETE FROM questions; DELETE FROM question_groups;');
      for (const group of this.adminGroups()) this.saveGroup(group, 'admin');
      for (const group of content.groups) this.saveGroup(group, 'content');
      content.questions.forEach(({ question, problems }, index) => {
        this.saveQuestion(question, problems.length > 0, 'content', index);
      });

      const context: IntegrityContext = {
        certifications: new Map(content.certifications.map((c) => [c.examCode, c])),
        groups: this.groups(),
      };
      for (const row of this.db.prepare('SELECT position, data FROM admin_questions ORDER BY position').all()) {
        const question = JSON.parse(String(row.data)) as BankQuestion;
        const problems = questionProblems(question, context);
        const current = this.find(question.id);
        if (current && (!current.hasProblems || problems.length > 0)) {
          report.shadowed.push(question.id);
          continue;
        }
        if (current) report.kept.push(question.id);
        const reason = problems.join('; ');
        if (reason !== '') report.heldBack.push({ id: question.id, reason });
        const seq = this.seqOf(question.id) ?? content.questions.length + Number(row.position);
        this.saveQuestion(reason === '' ? question : heldBack(question, reason), reason !== '', 'admin', seq);
      }
    });
    return report;
  }

  private adminGroups(): LoadedGroup[] {
    return this.db
      .prepare('SELECT exam_code, data FROM admin_groups')
      .all()
      .map((r) => ({ examCode: String(r.exam_code), group: JSON.parse(String(r.data)) as QuestionGroup }));
  }

  saveGroup({ examCode, group }: LoadedGroup, managedBy: ManagedBy): void {
    this.db
      .prepare('INSERT OR REPLACE INTO question_groups (id, exam_code, managed_by, data) VALUES (?, ?, ?, ?)')
      .run(group.id, examCode, managedBy, JSON.stringify(group));
  }

  saveQuestion(q: BankQuestion, hasProblems: boolean, managedBy: ManagedBy, seq: number): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO questions
           (id, exam_code, seq, type, origin, seed_status, has_problems, domain_id, objective_id, difficulty, topic, stem,
            group_id, corrections, managed_by, data, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        q.id,
        q.examCode,
        seq,
        q.type,
        q.origin,
        q.validation.status,
        hasProblems ? 1 : 0,
        q.domainId,
        q.objectiveId,
        q.difficulty,
        q.topic,
        q.stem,
        q.groupId,
        q.validation.corrections.length,
        managedBy,
        JSON.stringify(q),
        contentHash(q),
      );
  }

  nextSeq(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), -1) + 1 AS next FROM questions').get() as { next: number };
    return row.next;
  }

  private seqOf(id: string): number | null {
    const row = this.db.prepare('SELECT seq FROM questions WHERE id = ?').get(id) as { seq: number } | undefined;
    return row?.seq ?? null;
  }

  /** Stores an admin import and puts it in the bank, keeping its position when it already exists. */
  saveAdminQuestion(q: BankQuestion): void {
    this.db
      .prepare(
        `INSERT INTO admin_questions (id, position, data)
         VALUES (?, (SELECT COALESCE(MAX(position), -1) + 1 FROM admin_questions), ?)
         ON CONFLICT (id) DO UPDATE SET data = excluded.data`,
      )
      .run(q.id, JSON.stringify(q));
    this.saveQuestion(q, false, 'admin', this.seqOf(q.id) ?? this.nextSeq());
  }

  saveAdminGroup(loaded: LoadedGroup): void {
    this.db
      .prepare('INSERT OR REPLACE INTO admin_groups (id, exam_code, data) VALUES (?, ?, ?)')
      .run(loaded.group.id, loaded.examCode, JSON.stringify(loaded.group));
    this.saveGroup(loaded, 'admin');
  }

  eligible(examCode: string): Candidate[] {
    const rows = this.db
      .prepare(
        `SELECT id, domain_id, objective_id, difficulty, group_id, seq FROM question_view
         WHERE exam_code = ? AND ${ELIGIBLE} ORDER BY seq, id`,
      )
      .all(examCode) as unknown as {
      id: string;
      domain_id: string;
      objective_id: string;
      difficulty: Difficulty;
      group_id: string | null;
      seq: number;
    }[];
    return rows.map((r) => ({
      id: r.id,
      domainId: r.domain_id,
      objectiveId: r.objective_id,
      difficulty: r.difficulty,
      groupId: r.group_id,
      seq: r.seq,
    }));
  }

  eligibleCounts(): Map<string, number> {
    const rows = this.db
      .prepare(`SELECT exam_code, COUNT(*) AS n FROM question_view WHERE ${ELIGIBLE} GROUP BY exam_code`)
      .all() as unknown as { exam_code: string; n: number }[];
    return new Map(rows.map((r) => [r.exam_code, r.n]));
  }

  typeCounts(examCode: string): Partial<Record<QuestionType, number>> {
    const rows = this.db
      .prepare(`SELECT type, COUNT(*) AS n FROM question_view WHERE exam_code = ? AND ${ELIGIBLE} GROUP BY type`)
      .all(examCode) as unknown as { type: QuestionType; n: number }[];
    return Object.fromEntries(rows.map((r) => [r.type, r.n]));
  }

  /** The question with its effective validation (admin decisions applied). */
  find(id: string): StoredQuestion | null {
    const row = this.db
      .prepare('SELECT id, status, has_problems, managed_by, data, content_hash FROM question_view WHERE id = ?')
      .get(id) as QuestionRow | undefined;
    if (!row) return null;
    const question = JSON.parse(row.data) as BankQuestion;
    const history = this.db
      .prepare('SELECT at, status, note, content_hash FROM reviews WHERE question_id = ? ORDER BY id')
      .all(id)
      .map((r): Validation['history'][number] => {
        const status = r.status as ValidationStatus;
        const approval = status === 'verified' || status === 'corrected';
        const entry = { at: String(r.at), status, note: String(r.note) };
        return approval && r.content_hash !== row.content_hash ? { ...entry, superseded: true } : entry;
      });
    const latest = history.at(-1);
    question.validation = {
      ...question.validation,
      status: row.status,
      history,
      ...(latest && !latest.superseded && row.has_problems === 0 ? { note: latest.note, checkedAt: latest.at.slice(0, 10) } : {}),
    };
    return { question, hasProblems: row.has_problems === 1, managedBy: row.managed_by };
  }

  findGroup(id: string): { examCode: string; group: QuestionGroup; managedBy: ManagedBy } | null {
    const row = this.db.prepare('SELECT exam_code, managed_by, data FROM question_groups WHERE id = ?').get(id) as
      | { exam_code: string; managed_by: ManagedBy; data: string }
      | undefined;
    return row ? { examCode: row.exam_code, group: JSON.parse(row.data) as QuestionGroup, managedBy: row.managed_by } : null;
  }

  groups(): Map<string, LoadedGroup> {
    const rows = this.db.prepare('SELECT id, exam_code, data FROM question_groups').all() as unknown as {
      id: string;
      exam_code: string;
      data: string;
    }[];
    return new Map(rows.map((r) => [r.id, { examCode: r.exam_code, group: JSON.parse(r.data) as QuestionGroup }]));
  }

  allQuestions(examCode: string): BankQuestion[] {
    return this.db
      .prepare('SELECT data FROM questions WHERE exam_code = ?')
      .all(examCode)
      .map((r) => JSON.parse(String(r.data)) as BankQuestion);
  }

  /** Records the decision together with the content it was made about. */
  addReview(questionId: string, status: ValidationStatus, note: string, at: string): void {
    this.db
      .prepare(
        `INSERT INTO reviews (question_id, status, note, at, content_hash)
         SELECT id, ?, ?, ?, content_hash FROM questions WHERE id = ?`,
      )
      .run(status, note, at, questionId);
  }

  list(filter: QuestionFilter): Page<AdminQuestionRow> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    const equals: [string, string | undefined][] = [
      ['exam_code', filter.examCode],
      ['status', filter.status],
      ['type', filter.type],
      ['origin', filter.origin],
      ['domain_id', filter.domainId],
    ];
    for (const [column, value] of equals) {
      if (value === undefined) continue;
      where.push(`${column} = ?`);
      params.push(value);
    }
    if (filter.q !== undefined) {
      const like = `%${filter.q.replace(/[\\%_]/g, '\\$&')}%`;
      where.push(`(id LIKE ? ESCAPE '\\' OR stem LIKE ? ESCAPE '\\' OR topic LIKE ? ESCAPE '\\')`);
      params.push(like, like, like);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM question_view ${clause}`).get(...params) as { n: number }).n;
    const rows = this.db
      .prepare(`SELECT status, corrections, data FROM question_view ${clause} ORDER BY exam_code, seq, id LIMIT ? OFFSET ?`)
      .all(...params, filter.pageSize, (filter.page - 1) * filter.pageSize) as unknown as {
      status: ValidationStatus;
      corrections: number;
      data: string;
    }[];
    const items = rows.map((row): AdminQuestionRow => {
      const q = JSON.parse(row.data) as BankQuestion;
      return {
        id: q.id,
        examCode: q.examCode,
        type: q.type,
        stem: q.stem,
        topic: q.topic,
        domainId: q.domainId,
        objectiveId: q.objectiveId,
        difficulty: q.difficulty,
        origin: q.origin,
        status: row.status,
        corrections: row.corrections,
        source: q.source,
      };
    });
    return { items, page: filter.page, pageSize: filter.pageSize, total };
  }

  summary(): AdminSummary[] {
    const rows = this.db
      .prepare('SELECT exam_code, status, origin, type, COUNT(*) AS n FROM question_view GROUP BY exam_code, status, origin, type')
      .all() as unknown as { exam_code: string; status: ValidationStatus; origin: Origin; type: QuestionType; n: number }[];
    const byExam = new Map<string, AdminSummary>();
    for (const row of rows) {
      const entry = byExam.get(row.exam_code) ?? {
        examCode: row.exam_code,
        total: 0,
        byStatus: { verified: 0, corrected: 0, 'needs-review': 0, outdated: 0, unreviewed: 0 },
        byOrigin: { imported: 0, generated: 0 },
        byType: {},
      };
      entry.total += row.n;
      entry.byStatus[row.status] += row.n;
      entry.byOrigin[row.origin] += row.n;
      entry.byType[row.type] = (entry.byType[row.type] ?? 0) + row.n;
      byExam.set(row.exam_code, entry);
    }
    return [...byExam.values()].sort((a, b) => a.examCode.localeCompare(b.examCode));
  }
}
