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
import { MIGRATIONS, sql, type Database, type Row, type Statement, type Value } from '../db/database.js';
import type { Candidate } from '../domain/selection.js';
import {
  BANK_HELD,
  builtFrom,
  discardStage,
  GROUP_COLUMNS,
  isOvertaken,
  QUESTION_COLUMNS,
  updateBank,
  type BankRows,
  type GroupChanges,
  type RowChanges,
} from './bank-update.js';

export type ManagedBy = 'content' | 'admin';

export interface StoredQuestion {
  question: BankQuestion;
  hasProblems: boolean;
  managedBy: ManagedBy;
}

export type StoredGroup = LoadedGroup & { managedBy: ManagedBy };

/** What bringing the bank up to date did, and what happened to the admin imports. */
export interface SeedReport {
  /** A content question with the same id is used instead; the import returns when it goes away. */
  shadowed: string[];
  /** The content question with the same id has problems, so the valid import is used. */
  kept: string[];
  /** Imports that no longer fit the catalog or their group. */
  heldBack: { id: string; reason: string }[];
  /** False when the stored bank was already up to date. */
  written: boolean;
  /** Whether the fingerprint recorded in the database said, before this, that the bank was up to date. */
  fingerprintMatched: boolean;
  /**
   * The bank was left as it is, because of `onlyIfEmpty`, although it was not built from this content. The
   * lists above then say what an update would do, not what the stored bank holds.
   */
  stale: boolean;
  /** How many question rows were written, only moved, or removed. */
  rows: RowChanges;
  groups: GroupChanges;
}

const differences = ({ rows, groups }: Pick<SeedReport, 'rows' | 'groups'>): number =>
  rows.written + rows.moved + rows.removed + groups.written + groups.removed;

/** What became of the admin imports that the content or the catalog stands against, in words. */
export function describeImports({ shadowed, kept, heldBack }: SeedReport): { level: 'warn' | 'error'; text: string }[] {
  return [
    ...(shadowed.length > 0
      ? [{ level: 'warn' as const, text: `Content files take precedence over admin-imported question(s): ${shadowed.join(', ')}` }]
      : []),
    ...(kept.length > 0
      ? [{ level: 'error' as const, text: `Content entries with problems; the admin-imported question is used instead: ${kept.join(', ')}` }]
      : []),
    ...heldBack.map(({ id, reason }) => ({ level: 'error' as const, text: `Admin-imported question ${id} is held back: ${reason}` })),
  ];
}

/** What a run that compared the stored rows (`seed` with `compare`) found, in words. */
export function describeComparison(report: SeedReport): string {
  const { written, fingerprintMatched, rows, groups } = report;
  const compared = 'Compared every stored row with the content and the admin imports';
  if (!written) return `${compared}: no difference`;
  if (differences(report) === 0) return `${compared}: no difference; recorded the fingerprint, which was out of date`;
  const found = fingerprintMatched ? 'REPAIRED a bank that was recorded as up to date' : 'updated the bank';
  return (
    `${compared}: ${found} (questions: ${rows.written} written, ${rows.moved} moved, ${rows.removed} removed; ` +
    `groups: ${groups.written} written, ${groups.removed} removed)`
  );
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

const groupValues = ({ examCode, group }: LoadedGroup, managedBy: ManagedBy): Value[] => [
  group.id,
  examCode,
  managedBy,
  JSON.stringify(group),
];

const questionValues = (q: BankQuestion, hasProblems: boolean, managedBy: ManagedBy, seq: number | null): Value[] => [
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
];

const groupStatement = (loaded: LoadedGroup, managedBy: ManagedBy): Statement =>
  sql(
    `INSERT OR REPLACE INTO question_groups (${GROUP_COLUMNS.join(', ')}) VALUES (?, ?, ?, ?)`,
    ...groupValues(loaded, managedBy),
  );

/** A null `seq` keeps the position of a question already there, and puts a new one at the end. */
const questionStatement = (q: BankQuestion, hasProblems: boolean, managedBy: ManagedBy, seq: number | null): Statement => {
  const [id, examCode, position, ...rest] = questionValues(q, hasProblems, managedBy, seq);
  return sql(
    `INSERT OR REPLACE INTO questions (${QUESTION_COLUMNS.join(', ')})
     VALUES (?, ?,
       COALESCE(?, (SELECT seq FROM questions WHERE id = ?), (SELECT COALESCE(MAX(seq), -1) + 1 FROM questions)),
       ${rest.map(() => '?').join(', ')})`,
    id!,
    examCode!,
    position!,
    id!,
    ...rest,
  );
};

/** The rows of the content files alone. */
function contentRows(content: LoadedContent): BankRows {
  return {
    groups: new Map(content.groups.map((loaded) => [loaded.group.id, groupValues(loaded, 'content')])),
    questions: new Map(
      content.questions.map(({ question, problems }, seq) => [
        question.id,
        questionValues(question, problems.length > 0, 'content', seq),
      ]),
    ),
  };
}

const digest = ({ groups, questions }: BankRows): string =>
  createHash('sha256')
    .update(JSON.stringify([MIGRATIONS.length, [...groups.values()], [...questions.values()]]))
    .digest('hex');

/**
 * The rows the bank should hold, built from the content files and the stored admin imports. Imports are
 * never deleted: content shadows one with the same id, unless only the import is free of problems.
 * Each import is checked again, because the catalog may have changed. Review decisions are untouched.
 */
function planBank(content: LoadedContent, adminGroups: Row[], adminQuestions: Row[]) {
  const report: Pick<SeedReport, 'shadowed' | 'kept' | 'heldBack'> = { shadowed: [], kept: [], heldBack: [] };
  const rows: BankRows = { questions: new Map(), groups: new Map() };
  const groups = new Map<string, LoadedGroup>();
  const addGroup = (loaded: LoadedGroup, managedBy: ManagedBy) => {
    groups.set(loaded.group.id, loaded);
    rows.groups.set(loaded.group.id, groupValues(loaded, managedBy));
  };
  for (const row of adminGroups) addGroup(toGroup(row), 'admin');
  const own = contentRows(content);
  for (const group of content.groups) {
    groups.set(group.group.id, group);
    rows.groups.set(group.group.id, own.groups.get(group.group.id)!);
  }

  const fromContent = new Map<string, { hasProblems: boolean; seq: number }>();
  content.questions.forEach(({ question, problems }, seq) => {
    fromContent.set(question.id, { hasProblems: problems.length > 0, seq });
  });
  for (const [id, values] of own.questions) rows.questions.set(id, values);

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
    const stored = reason === '' ? question : heldBack(question, reason);
    rows.questions.set(question.id, questionValues(stored, reason !== '', 'admin', seq));
  }
  return { rows, report, contentDigest: digest(own) };
}

/** How often a server starts over when others keep writing the bank under it. */
const SEED_ATTEMPTS = 5;

export class BankRepository {
  constructor(private readonly db: Database) {}

  /**
   * Brings the stored bank up to date, writing nothing when a fingerprint of the rows it should hold
   * matches the stored one; that check takes one read. Otherwise only the differences are written, and
   * readers see them all at once (see bank-update.ts). With `compare`, the stored rows are compared even
   * when the fingerprints match, which repairs a bank that was changed without its fingerprint.
   *
   * With `onlyIfEmpty`, as a hosted server starts, a bank that holds anything is never written: the one
   * read only tells whether it is `stale`. An empty one is filled.
   */
  async seed(
    content: LoadedContent,
    { compare = false, onlyIfEmpty = false }: { compare?: boolean; onlyIfEmpty?: boolean } = {},
  ): Promise<SeedReport> {
    for (let attempt = 1; ; attempt++) {
      const [state, adminGroups, adminQuestions, bank] = await this.db.batch([
        sql(`SELECT key, value FROM bank_state WHERE key IN ('fingerprint', 'admin-revision', 'built-from')`),
        sql('SELECT exam_code, data FROM admin_groups'),
        sql('SELECT position, data FROM admin_questions ORDER BY position'),
        sql(`SELECT ${BANK_HELD} AS held`),
      ]);
      const stored = new Map(state!.rows.map((r) => [String(r.key), String(r.value)]));
      const held = Number(bank!.rows[0]!.held) === 1;
      const { rows, report, contentDigest } = planBank(content, adminGroups!.rows, adminQuestions!.rows);
      const fingerprint = digest(rows);
      const fingerprintMatched = stored.get('fingerprint') === fingerprint;
      // An empty bank under a matching fingerprint was emptied by hand.
      const fill = onlyIfEmpty && !held && rows.questions.size + rows.groups.size > 0;
      if ((onlyIfEmpty && held) || (fingerprintMatched && !compare && !fill)) {
        // Overtaken by another server: what this one had uploaded is not needed.
        if (attempt > 1) await discardStage(this.db);
        const stale = !fingerprintMatched && stored.get('built-from') !== builtFrom(contentDigest, stored.get('fingerprint'));
        const unchanged = { rows: { written: 0, moved: 0, removed: 0 }, groups: { written: 0, removed: 0 } };
        return { ...report, written: false, fingerprintMatched, stale, ...unchanged };
      }
      try {
        const marks = { fingerprint, content: contentDigest };
        const changes = await updateBank(this.db, rows, marks, stored.get('admin-revision') ?? '0', onlyIfEmpty);
        const written = !fingerprintMatched || differences(changes) > 0;
        return { ...report, written, fingerprintMatched, stale: false, ...changes };
      } catch (error) {
        if (!isOvertaken(error)) throw error;
        if (attempt === SEED_ATTEMPTS) {
          throw new Error(
            `The question bank was not updated: another server or an admin import wrote to it during each of ` +
              `${SEED_ATTEMPTS} attempts. Nothing from this update was applied. Try again when the other writes have stopped.`,
            { cause: error },
          );
        }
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

  /** Stored content questions of each exam. Reads a bank of any schema version, and a database without one. */
  async contentCounts(): Promise<Map<string, number>> {
    if (!(await this.db.get(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'questions'`))) return new Map();
    const rows = await this.db.all(
      `SELECT exam_code, COUNT(*) AS n FROM questions WHERE managed_by = 'content' GROUP BY exam_code ORDER BY exam_code`,
    );
    return new Map(rows.map((r) => [String(r.exam_code), Number(r.n)]));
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

  /** The eligible question ids of each of the exams that has any. */
  async eligibleIds(examCodes: string[]): Promise<Map<string, Set<string>>> {
    const byExam = new Map<string, Set<string>>();
    // Named exams only: a hosted database counts every row it looks at.
    for (const row of await this.db.all(
      `SELECT exam_code, id FROM question_view WHERE exam_code ${IN_LIST} AND ${ELIGIBLE}`,
      JSON.stringify(examCodes),
    )) {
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
