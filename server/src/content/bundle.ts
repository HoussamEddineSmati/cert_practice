/** Reads a ContentBundle (content/generated/*.json and the admin import). Never throws on bad entries. */
import type { BankQuestion } from '../../../shared/contract.js';
import { fingerprint, questionProblems, questionWarnings, type IntegrityContext } from './integrity.js';
import type { Issue, LoadedGroup, LoadedQuestion } from './model.js';
import { bundleSchema, describeZodError, generatedQuestionSchema, groupSchema, salvageSchema } from './schema.js';

/** What has already been accepted, for duplicate detection across files. */
export interface Registry {
  ids: Set<string>;
  fingerprints: Map<string, string>;
  groups: Map<string, LoadedGroup>;
  /** Groups that lost a question: an entry of theirs was skipped as unreadable, or ignored as a second copy. */
  incompleteGroups: Set<string>;
}

export const emptyRegistry = (): Registry => ({
  ids: new Set(),
  fingerprints: new Map(),
  groups: new Map(),
  incompleteGroups: new Set(),
});

export interface Bundle {
  questions: LoadedQuestion[];
  groups: LoadedGroup[];
  issues: Issue[];
}

export function withoutPrompts(q: BankQuestion): BankQuestion {
  if (q.type !== 'matching') delete q.prompts;
  return q;
}

/** The question as it is kept when it has problems: never eligible, with the reason as its note. */
export const heldBack = (question: BankQuestion, reason: string): BankQuestion => ({
  ...question,
  validation: { ...question.validation, status: 'unreviewed', note: `Held back: ${reason}`, corrections: [] },
});

/** Registers a question and reports it as held back when something is wrong. Returns null when the id is taken. */
export function accept(
  question: BankQuestion,
  problems: string[],
  file: string,
  registry: Registry,
  issues: Issue[],
): LoadedQuestion | null {
  const { id } = question;
  if (registry.ids.has(id)) {
    if (question.groupId !== null) registry.incompleteGroups.add(question.groupId);
    issues.push({ level: 'error', file, id, message: 'duplicate question id; this later copy is ignored' });
    return null;
  }
  registry.ids.add(id);

  const all = [...problems];
  const print = fingerprint(question);
  const twin = registry.fingerprints.get(print);
  if (twin) all.push(`duplicate of ${twin}`);
  else registry.fingerprints.set(print, id);

  if (all.length === 0) {
    for (const message of questionWarnings(question)) issues.push({ level: 'warning', file, id, message });
    return { question, problems: [] };
  }
  const message = all.join('; ');
  issues.push({ level: 'error', file, id, message: `loaded as unreviewed: ${message}` });
  return { question: heldBack(question, message), problems: all };
}

export function readBundle(raw: unknown, file: string, context: IntegrityContext, registry: Registry): Bundle {
  const bundle: Bundle = { questions: [], groups: [], issues: [] };
  const parsed = bundleSchema.safeParse(raw);
  if (!parsed.success) {
    bundle.issues.push({ level: 'error', file, message: `not a content bundle: ${describeZodError(parsed.error)}` });
    return bundle;
  }
  const { examCode } = parsed.data;
  if (!context.certifications.has(examCode)) {
    bundle.issues.push({ level: 'error', file, message: `exam ${examCode} is not in the catalog` });
  }

  parsed.data.groups.forEach((entry, index) => {
    const result = groupSchema.safeParse(entry);
    if (!result.success) {
      bundle.issues.push({ level: 'error', file, id: `groups[${index}]`, message: describeZodError(result.error) });
      return;
    }
    const group = result.data;
    if (registry.groups.has(group.id)) {
      bundle.issues.push({ level: 'error', file, id: group.id, message: 'duplicate group id; this later copy is ignored' });
      return;
    }
    const loaded = { examCode, group };
    registry.groups.set(group.id, loaded);
    bundle.groups.push(loaded);
  });

  const known: IntegrityContext = { certifications: context.certifications, groups: new Map([...context.groups, ...registry.groups]) };

  parsed.data.questions.forEach((entry, index) => {
    const result = generatedQuestionSchema.safeParse(entry);
    let question: BankQuestion;
    let problems: string[];
    if (result.success) {
      question = withoutPrompts({ ...result.data, validation: { ...result.data.validation, history: [] } });
      problems = questionProblems(question, known);
      if (question.examCode !== examCode) problems.push(`examCode ${question.examCode} differs from the file's ${examCode}`);
    } else {
      const salvage = salvageSchema.safeParse(entry);
      const reason = describeZodError(result.error);
      const { groupId } = (entry ?? {}) as { groupId?: unknown };
      if (!salvage.success) {
        if (typeof groupId === 'string') registry.incompleteGroups.add(groupId);
        bundle.issues.push({ level: 'error', file, id: `questions[${index}]`, message: `unreadable, skipped: ${reason}` });
        return;
      }
      question = {
        ...salvage.data,
        examCode,
        origin: 'generated',
        source: null,
        selectCount: null,
        groupId: typeof groupId === 'string' ? groupId : null,
        domainId: '',
        objectiveId: '',
        difficulty: 'medium',
        topic: '',
        explanation: '',
        optionNotes: {},
        references: [],
        validation: { status: 'unreviewed', note: '', checkedAt: null, corrections: [], evidence: [], history: [] },
      };
      problems = [reason];
    }
    const loaded = accept(question, problems, file, registry, bundle.issues);
    if (loaded) bundle.questions.push(loaded);
  });
  return bundle;
}
