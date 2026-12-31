/** Question bank review and bundle import. */
import type {
  AdminLogEntry,
  AdminQuestionRow,
  AdminSummary,
  BankQuestion,
  ImportReport,
  Page,
  QuestionGroup,
  ValidationStatus,
} from '../../../shared/contract.js';
import { emptyRegistry, readBundle } from '../content/bundle.js';
import { canonical, fingerprint } from '../content/integrity.js';
import type { LoadedContent, LoadedGroup } from '../content/model.js';
import { AppError, notFound } from '../errors.js';
import type { AdminActor, AdminLogRepository, AdminLogRow } from '../repo/admin-log.js';
import type { QuestionFilter } from '../repo/bank.js';
import type { Services } from './context.js';

/** A log row in words, built from what was recorded. */
function summarize({ action, details }: AdminLogRow): string {
  switch (action) {
    case 'question-review':
      return `Status from ${details.from} to ${details.to}. Note: ${details.note}`;
    case 'import':
      return `Imported a bundle: ${details.added} added, ${details.updated} updated, ${details.unchanged} unchanged`;
    case 'admin-granted':
      return 'Became an administrator through ADMIN_EMAILS';
    case 'two-factor-enabled':
      return 'Turned two-step sign-in on';
    case 'two-factor-disabled':
      return 'Turned two-step sign-in off';
    case 'two-factor-recovery-used':
      return 'Used a recovery code';
    case 'two-factor-codes-replaced':
      return 'Replaced the recovery codes';
  }
}

export class AdminService {
  constructor(
    private readonly services: Services,
    /** The deployed content, which the stored bank of a hosted server can be older than. */
    private readonly content: Pick<LoadedContent, 'questions' | 'groups'>,
    /** Called after a change to the bank. */
    private readonly changed: () => void,
    private readonly actions: AdminLogRepository,
  ) {}

  async log(page: number, pageSize: number): Promise<Page<AdminLogEntry>> {
    const { rows, total } = await this.actions.page(page, pageSize);
    const items = rows.map((row): AdminLogEntry => {
      const { id, at, actor, action, target } = row;
      return { id, at, actor, action, target, summary: summarize(row) };
    });
    return { items, page, pageSize, total };
  }

  summary(): Promise<AdminSummary[]> {
    return this.services.bank.summary();
  }

  list(filter: QuestionFilter): Promise<Page<AdminQuestionRow>> {
    return this.services.bank.list(filter);
  }

  async detail(id: string): Promise<{ question: BankQuestion; group: QuestionGroup | null }> {
    const stored = await this.services.bank.find(id);
    if (!stored) throw notFound('Question');
    const { groupId } = stored.question;
    const group = groupId === null ? null : await this.services.bank.findGroup(groupId);
    return { question: stored.question, group: group?.group ?? null };
  }

  async review(actor: AdminActor, id: string, status: ValidationStatus, note: string): Promise<BankQuestion> {
    const { db, bank, clock } = this.services;
    // The decision and the record of it, together.
    await db.transaction(async () => {
      const stored = await bank.find(id);
      if (!stored) throw notFound('Question');
      if (stored.hasProblems && (status === 'verified' || status === 'corrected')) {
        throw new AppError(
          422,
          'INVALID_QUESTION',
          `This question cannot be approved until its content is fixed. ${stored.question.validation.note}`,
        );
      }
      await bank.addReview(id, status, note, clock().toISOString());
      await this.actions.add(actor, 'question-review', id, { from: stored.question.validation.status, to: status, note });
    });
    this.changed();
    return (await bank.find(id))!.question;
  }

  /**
   * Validates the whole bundle first; nothing is written when there is any error. A real import checks
   * and writes in one transaction, so that two of them cannot both pass against the same bank.
   */
  async import(actor: AdminActor, raw: unknown, dryRun: boolean): Promise<ImportReport> {
    if (dryRun) return (await this.checkAndSave(raw, true)).report;
    const report = await this.services.db.transaction(async () => {
      const { report, examCodes } = await this.checkAndSave(raw, false);
      if (report.ok) {
        const { added, updated, unchanged } = report;
        await this.actions.add(actor, 'import', examCodes.join(', ') || null, { added, updated, unchanged });
      }
      return report;
    });
    this.changed();
    return report;
  }

  private async checkAndSave(raw: unknown, dryRun: boolean): Promise<{ report: ImportReport; examCodes: string[] }> {
    const { bank, certifications } = this.services;
    const existingGroups = await bank.groups();
    // What a content file holds counts as content's also while it is not in the stored bank yet.
    for (const loaded of this.content.groups) existingGroups.set(loaded.group.id, { ...loaded, managedBy: 'content' });
    const bundle = readBundle(raw, 'bundle', { certifications, groups: existingGroups }, emptyRegistry());
    const report: ImportReport = { ok: false, added: 0, updated: 0, unchanged: 0, errors: [] };
    const fail = (path: string, message: string) => void report.errors.push({ path, message });

    for (const issue of bundle.issues) {
      if (issue.level === 'error') fail(issue.id ?? '(bundle)', issue.message.replace(/^loaded as unreviewed: /, ''));
    }

    const groups: LoadedGroup[] = [];
    for (const loaded of bundle.groups) {
      const current = existingGroups.get(loaded.group.id);
      if (current && canonical(current.group) === canonical(loaded.group) && current.examCode === loaded.examCode) continue;
      if (current && current.examCode !== loaded.examCode) fail(loaded.group.id, `group id is already used by ${current.examCode}`);
      else if (current?.managedBy === 'content') fail(loaded.group.id, 'this group comes from a content file; edit the file instead');
      else {
        if (current) report.updated += 1;
        groups.push(loaded);
      }
    }

    // Definitions as stored, without admin decisions, for comparison and duplicate detection.
    const examCodes = new Set(bundle.questions.map((q) => q.question.examCode));
    const ids = new Set(bundle.questions.map((q) => q.question.id));
    const stored = await bank.definitions([...examCodes], [...ids]);
    // As above; an import that stands in for a content entry with problems stays the definition.
    for (const { question, problems } of this.content.questions) {
      if (!examCodes.has(question.examCode) && !ids.has(question.id)) continue;
      if (problems.length === 0 || !stored.has(question.id)) stored.set(question.id, { question, managedBy: 'content' });
    }
    const definitions = new Map([...stored].map(([id, { question }]) => [id, question]));

    const writes: BankQuestion[] = [];
    for (const { question, problems } of bundle.questions) {
      if (problems.length > 0) continue;
      const current = stored.get(question.id);
      if (current && canonical(current.question) === canonical(question)) report.unchanged += 1;
      else if (current?.managedBy === 'content') fail(question.id, 'this question comes from a content file; edit the file instead');
      else {
        if (current) report.updated += 1;
        else report.added += 1;
        writes.push(question);
      }
    }

    // Duplicates are judged on the bank as it would be afterwards, so an update cannot turn into a copy.
    for (const question of writes) definitions.set(question.id, question);
    const prints = new Map<string, string[]>();
    for (const question of definitions.values()) {
      const print = fingerprint(question);
      prints.set(print, [...(prints.get(print) ?? []), question.id]);
    }
    for (const question of writes) {
      const twin = prints.get(fingerprint(question))!.find((id) => id !== question.id);
      if (twin) fail(question.id, `duplicate of ${twin}`);
    }

    report.ok = report.errors.length === 0;
    const named = [...new Set([...examCodes, ...bundle.groups.map((g) => g.examCode)])].sort();
    if (!report.ok) return { report: { ...report, added: 0, updated: 0, unchanged: 0 }, examCodes: named };
    if (!dryRun && groups.length + writes.length > 0) await bank.saveAdmin(groups, writes);
    return { report, examCodes: named };
  }
}
