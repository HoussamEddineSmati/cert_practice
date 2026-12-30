import { createHash } from 'node:crypto';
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
import { MIGRATIONS, sql, type Database, type Row, type Statement } from '../db/database.js';
import type { Candidate } from '../domain/selection.js';

export type ManagedBy = 'content' | 'admin';

export interface StoredQuestion {
  question: BankQuestion;
  hasProblems: boolean;
  managedBy: ManagedBy;
}

export type StoredGroup = LoadedGroup & { managedBy: ManagedBy };

/** What happened to admin imports when the bank was rebuilt. */
export interface SeedReport {
  /** A content question with the same id is used instead; the import returns when it goes away. */
  shadowed: string[];
  /** The content question with the same id has problems, so the valid import is used. */
  kept: string[];
  /** Imports that no longer fit the catalog or their group. */
  heldBack: { id: string; reason: string }[];
  /** False when the stored bank was already up to date. */
  written: boolean;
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

/** A question may only be examined when it is approved and its group (if any) is present. */
const ELIGIBLE = `status IN ('verified', 'corrected') AND (group_id IS NULL OR group_id IN (SELECT id FROM question_groups))`;

/** For a list of ids passed as one JSON parameter. */
const IN_LIST = 'IN (SELECT value FROM json_each(?))';

const toGroup = (row: Row): StoredGroup => ({
  examCode: String(row.exam_code),
  group: JSON.parse(String(row.data)) as QuestionGroup,
  managedBy: row.managed_by as ManagedBy,
});

const groupStatement = ({ examCode, group }: LoadedGroup, managedBy: ManagedBy): Statement =>
  sql(
    'INSERT OR REPLACE INTO question_groups (id, exam_code, managed_by, data) VALUES (?, ?, ?, ?)',
    group.id,
    examCode,
    managedBy,
    JSON.stringify(group),
  );

/** A null `seq` keeps the position of a question already there, and puts a new one at the end. */
const questionStatement = (q: BankQuestion, hasProblems: boolean, managedBy: ManagedBy, seq: number | null): Statement =>
  sql(
    `INSERT OR REPLACE INTO questions
       (id, exam_code, seq, type, origin, seed_status, has_problems, domain_id, objective_id, difficulty, topic, stem,
        group_id, corrections, managed_by, data, content_hash)
     VALUES (?, ?,
       COALESCE(?, (SELECT seq FROM questions WHERE id = ?), (SELECT COALESCE(MAX(seq), -1) + 1 FROM questions)),
       ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    q.id,
    q.examCode,
    seq,
    q.id,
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

/**
 * The statements that build the bank from the content files and the stored admin imports. Imports are
 * never deleted: content shadows one with the same id, unless only the import is free of problems.
 * Each import is checked again, because the catalog may have changed. Review decisions are untouched.
 */
function planBank(content: LoadedContent, adminGroups: Row[], adminQuestions: Row[]) {
  const report: Omit<SeedReport, 'written'> = { shadowed: [], kept: [], heldBack: [] };
  const writes = [sql('DELETE FROM questions'), sql('DELETE FROM question_groups')];
  const groups = new Map<string, LoadedGroup>();
  const addGroup = (loaded: LoadedGroup, managedBy: ManagedBy) => {
    groups.set(loaded.group.id, loaded);
    writes.push(groupStatement(loaded, managedBy));
  };
  for (const row of adminGroups) addGroup(toGroup(row), 'admin');
  for (const group of content.groups) addGroup(group, 'content');

  const fromContent = new Map<string, { hasProblems: boolean; seq: number }>();
  content.questions.forEach(({ question, problems }, seq) => {
    const hasProblems = problems.length > 0;
    fromContent.set(question.id, { hasProblems, seq });
    writes.push(questionStatement(question, hasProblems, 'content', seq));
  });

  const context: IntegrityContext = {
    certifications: new Map(content.certifications.map((c) => [c.examCode, c])),
    groups,
  };
  for (const row of adminQuestions) {
    const question = JSON.parse(String(row.data)) as BankQuestion;
    const problems = questionProblems(question, context);
    const current = fromContent.get(question.id);
    if (current && (!current.hasProblems || problems.length > 0)) {
      report.shadowed.push(question.id);
      continue;
    }
    if (current) report.kept.push(question.id);
    const reason = problems.join('; ');
    if (reason !== '') report.heldBack.push({ id: question.id, reason });
    const seq = current?.seq ?? content.questions.length + Number(row.position);
    writes.push(questionStatement(reason === '' ? question : heldBack(question, reason), reason !== '', 'admin', seq));
  }
  return { writes, report };
}

export class BankRepository {
  constructor(private readonly db: Database) {}

  /**
   * Brings the stored bank up to date, writing nothing when a fingerprint of everything it would write
   * matches the stored one. The rewrite is one batch, so readers never see part of a bank.
   */
  async seed(content: LoadedContent): Promise<SeedReport> {
    for (let attempt = 1; ; attempt++) {
      const [state, adminGroups, adminQuestions] = await this.db.batch([
        sql('SELECT key, value FROM bank_state'),
        sql('SELECT exam_code, data FROM admin_groups'),
        sql('SELECT position, data FROM admin_questions ORDER BY position'),
      ]);
      const stored = new Map(state!.rows.map((r) => [String(r.key), String(r.value)]));
      const { writes, report } = planBank(content, adminGroups!.rows, adminQuestions!.rows);
      const fingerprint = createHash('sha256').update(JSON.stringify([MIGRATIONS.length, writes])).digest('hex');
      if (stored.get('fingerprint') === fingerprint) return { ...report, written: false };
      try {
        await this.db.batch([
          // Fails, undoing the batch, if an admin import has arrived since the imports were read.
          sql(
            `INSERT INTO bank_state (key, value) SELECT 'guard', NULL
             WHERE COALESCE((SELECT value FROM bank_state WHERE key = 'admin-revision'), '0') <> ?`,
            stored.get('admin-revision') ?? '0',
          ),
          ...writes,
          sql(
            `INSERT INTO bank_state (key, value) VALUES ('fingerprint', ?)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
            fingerprint,
          ),
        ]);
        return { ...report, written: true };
      } catch (error) {
        const overtaken = error instanceof Error && error.message.includes('NOT NULL constraint failed: bank_state');
        if (!overtaken || attempt === 3) throw error;
      }
    }
  }

  async saveGroup(loaded: LoadedGroup, managedBy: ManagedBy): Promise<void> {
    await this.db.batch([groupStatement(loaded, managedBy)]);
  }

  async saveQuestion(q: BankQuestion, hasProblems: boolean, managedBy: ManagedBy, seq: number): Promise<void> {
    await this.db.batch([questionStatement(q, hasProblems, managedBy, seq)]);
  }

  /** Stores admin imports and puts them in the bank; a question already there keeps its position. */
  async saveAdmin(groups: LoadedGroup[], questions: BankQuestion[]): Promise<void> {
    await this.db.batch([
      ...groups.flatMap((loaded) => [
        sql(
          'INSERT OR REPLACE INTO admin_groups (id, exam_code, data) VALUES (?, ?, ?)',
          loaded.group.id,
          loaded.examCode,
          JSON.stringify(loaded.group),
        ),
        groupStatement(loaded, 'admin'),
      ]),
      ...questions.flatMap((q) => [
        sql(
          `INSERT INTO admin_questions (id, position, data)
           VALUES (?, (SELECT COALESCE(MAX(position), -1) + 1 FROM admin_questions), ?)
           ON CONFLICT (id) DO UPDATE SET data = excluded.data`,
          q.id,
          JSON.stringify(q),
        ),
        questionStatement(q, false, 'admin', null),
      ]),
      sql(
        `INSERT INTO bank_state (key, value) VALUES ('admin-revision', '1')
         ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`,
      ),
    ]);
  }

  async eligible(examCode: string): Promise<Candidate[]> {
    const rows = (await this.db.all(
      `SELECT id, domain_id, objective_id, difficulty, group_id, seq FROM question_view
       WHERE exam_code = ? AND ${ELIGIBLE} ORDER BY seq, id`,
      examCode,
    )) as unknown as {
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

  /** The eligible question ids of every exam that has any. */
  async eligibleIds(): Promise<Map<string, Set<string>>> {
    const byExam = new Map<string, Set<string>>();
    for (const row of await this.db.all(`SELECT exam_code, id FROM question_view WHERE ${ELIGIBLE}`)) {
      const examCode = String(row.exam_code);
      byExam.set(examCode, (byExam.get(examCode) ?? new Set()).add(String(row.id)));
    }
    return byExam;
  }

  async eligibleCounts(): Promise<Map<string, number>> {
    const rows = await this.db.all(`SELECT exam_code, COUNT(*) AS n FROM question_view WHERE ${ELIGIBLE} GROUP BY exam_code`);
    return new Map(rows.map((r) => [String(r.exam_code), Number(r.n)]));
  }

  async typeCounts(examCode: string): Promise<Partial<Record<QuestionType, number>>> {
    const rows = await this.db.all(
      `SELECT type, COUNT(*) AS n FROM question_view WHERE exam_code = ? AND ${ELIGIBLE} GROUP BY type`,
      examCode,
    );
    return Object.fromEntries(rows.map((r) => [r.type, r.n]));
  }

  /**
   * The questions with their effective validation (admin decisions applied) and the groups they belong
   * to, in one round trip however many there are.
   */
  async findMany(ids: string[]): Promise<{ questions: Map<string, StoredQuestion>; groups: Map<string, StoredGroup> }> {
    const list = JSON.stringify(ids);
    const [rows, reviews, groups] = await this.db.batch([
      sql(`SELECT id, status, has_problems, managed_by, data, content_hash FROM question_view WHERE id ${IN_LIST}`, list),
      sql(`SELECT question_id, at, status, note, content_hash FROM reviews WHERE question_id ${IN_LIST} ORDER BY id`, list),
      sql(
        `SELECT id, exam_code, managed_by, data FROM question_groups
         WHERE id IN (SELECT group_id FROM questions WHERE id ${IN_LIST})`,
        list,
      ),
    ]);
    const decisions = new Map<string, Row[]>();
    for (const row of reviews!.rows) {
      const id = String(row.question_id);
      decisions.set(id, [...(decisions.get(id) ?? []), row]);
    }
    const questions = rows!.rows.map((row): [string, StoredQuestion] => {
      const question = JSON.parse(String(row.data)) as BankQuestion;
      const history = (decisions.get(String(row.id)) ?? []).map((r): Validation['history'][number] => {
        const status = r.status as ValidationStatus;
        const approval = status === 'verified' || status === 'corrected';
        const entry = { at: String(r.at), status, note: String(r.note) };
        return approval && r.content_hash !== row.content_hash ? { ...entry, superseded: true } : entry;
      });
      const latest = history.at(-1);
      question.validation = {
        ...question.validation,
        status: row.status as ValidationStatus,
        history,
        ...(latest && !latest.superseded && row.has_problems === 0 ? { note: latest.note, checkedAt: latest.at.slice(0, 10) } : {}),
      };
      return [String(row.id), { question, hasProblems: row.has_problems === 1, managedBy: row.managed_by as ManagedBy }];
    });
    return { questions: new Map(questions), groups: new Map(groups!.rows.map((r) => [String(r.id), toGroup(r)])) };
  }

  async find(id: string): Promise<StoredQuestion | null> {
    return (await this.findMany([id])).questions.get(id) ?? null;
  }

  async findGroup(id: string): Promise<StoredGroup | null> {
    const row = await this.db.get('SELECT exam_code, managed_by, data FROM question_groups WHERE id = ?', id);
    return row ? toGroup(row) : null;
  }

  async groups(): Promise<Map<string, StoredGroup>> {
    const rows = await this.db.all('SELECT id, exam_code, managed_by, data FROM question_groups');
    return new Map(rows.map((r) => [String(r.id), toGroup(r)]));
  }

  /** Stored definitions, without admin decisions: every question of the exams, and any with one of the ids. */
  async definitions(examCodes: string[], ids: string[]): Promise<Map<string, { question: BankQuestion; managedBy: ManagedBy }>> {
    const rows = await this.db.all(
      `SELECT id, managed_by, data FROM questions WHERE exam_code ${IN_LIST} OR id ${IN_LIST} ORDER BY exam_code, seq`,
      JSON.stringify(examCodes),
      JSON.stringify(ids),
    );
    return new Map(
      rows.map((r) => [String(r.id), { question: JSON.parse(String(r.data)) as BankQuestion, managedBy: r.managed_by as ManagedBy }]),
    );
  }

  /** Records the decision together with the content it was made about. */
  async addReview(questionId: string, status: ValidationStatus, note: string, at: string): Promise<void> {
    await this.db.run(
      `INSERT INTO reviews (question_id, status, note, at, content_hash)
       SELECT id, ?, ?, ?, content_hash FROM questions WHERE id = ?`,
      status,
      note,
      at,
      questionId,
    );
  }

  async list(filter: QuestionFilter): Promise<Page<AdminQuestionRow>> {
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
    const [count, page] = await this.db.batch([
      sql(`SELECT COUNT(*) AS n FROM question_view ${clause}`, ...params),
      sql(
        `SELECT status, corrections, data FROM question_view ${clause} ORDER BY exam_code, seq, id LIMIT ? OFFSET ?`,
        ...params,
        filter.pageSize,
        (filter.page - 1) * filter.pageSize,
      ),
    ]);
    const items = page!.rows.map((row): AdminQuestionRow => {
      const q = JSON.parse(String(row.data)) as BankQuestion;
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
        status: row.status as ValidationStatus,
        corrections: Number(row.corrections),
        source: q.source,
      };
    });
    return { items, page: filter.page, pageSize: filter.pageSize, total: Number(count!.rows[0]!.n) };
  }

  async summary(): Promise<AdminSummary[]> {
    const rows = (await this.db.all(
      'SELECT exam_code, status, origin, type, COUNT(*) AS n FROM question_view GROUP BY exam_code, status, origin, type',
    )) as unknown as { exam_code: string; status: ValidationStatus; origin: Origin; type: QuestionType; n: number }[];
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
