/** Rules a question must satisfy beyond its JSON shape. Shared by the content loader and the admin import. */
import { createHash } from 'node:crypto';
import type { BankQuestion, Certification, Option, QuestionGroup } from '../../../shared/contract.js';
import { typeModule } from '../questions/registry.js';

export interface IntegrityContext {
  certifications: ReadonlyMap<string, Certification>;
  groups: ReadonlyMap<string, { examCode: string; group: QuestionGroup }>;
}

const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase();

const duplicateTexts = (options: Option[]): boolean => new Set(options.map((o) => normalize(o.text))).size !== options.length;

/** JSON with sorted object keys, so that key order does not make two equal values look different. */
export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v,
  );

/**
 * Identifies what an approval was given for. Stored with every review decision, so changing what goes
 * into it (or how) supersedes all earlier approvals.
 */
export function contentHash({ stem, type, options, prompts, key, selectCount }: BankQuestion): string {
  // The order of a choice key means nothing; every other array order is part of the question.
  const answer = key.type === 'choice' ? { ...key, optionIds: [...key.optionIds].sort() } : key;
  const value = { stem, type, options, prompts: prompts ?? [], key: answer, selectCount };
  return createHash('sha256').update(canonical(value)).digest('hex');
}

/** Questions with the same fingerprint are the same question under two ids. */
export function fingerprint(q: BankQuestion): string {
  const texts = (options: Option[]) => options.map((o) => normalize(o.text)).sort();
  return JSON.stringify([q.examCode, q.groupId, normalize(q.stem), texts(q.options), texts(q.prompts ?? [])]);
}

export function questionProblems(q: BankQuestion, context: IntegrityContext): string[] {
  const problems: string[] = [];
  const certification = context.certifications.get(q.examCode);
  if (!certification) {
    problems.push(`exam ${q.examCode} is not in the catalog`);
  } else {
    const domain = certification.domains.find((d) => d.id === q.domainId);
    if (!domain) problems.push(`unknown domainId "${q.domainId}"`);
    else if (!domain.objectives.some((o) => o.id === q.objectiveId)) {
      problems.push(`objectiveId "${q.objectiveId}" does not belong to ${q.domainId}`);
    }
  }
  if (!q.id.startsWith(`${q.examCode.toLowerCase()}-`)) problems.push(`id does not start with "${q.examCode.toLowerCase()}-"`);
  if (q.groupId !== null) {
    const group = context.groups.get(q.groupId);
    if (!group || group.examCode !== q.examCode) problems.push(`unknown groupId "${q.groupId}"`);
  }
  problems.push(...typeModule(q.type).validateQuestion(q));
  if (duplicateTexts(q.options)) problems.push('two options have the same text');
  for (const optionId of Object.keys(q.optionNotes)) {
    if (!q.options.some((o) => o.id === optionId)) problems.push(`optionNotes refers to unknown option "${optionId}"`);
  }
  return problems;
}

/**
 * An option named by its letter: "Option A", "options B and C", "choice (d)". A capital "A" after "answer"
 * is only taken for a letter when "is", "and", "or" or punctuation follows, since "answer" is also a verb.
 * "option A/B testing", "option C#", "option B-series" and "option A record" are not references.
 */
const OPTION_LETTER = new RegExp(
  String.raw`\b(?:(?:[Oo]ptions?|[Cc]hoices?)[ \u00a0]+(?:\([A-Ha-h]\)|["'“‘*]{0,2}[A-H])` +
    String.raw`|[Aa]nswers?[ \u00a0]+(?:\([A-Ha-h]\)|[B-H]|A(?=[,.;:)]|[ \u00a0]+(?:is|and|or)\b)))` +
    String.raw`(?![\w#+]|\/B[- ]test|-(?![A-H]\b)\w|(?<=A) record\b)`,
);

/** The site shuffles options, so the letter an author saw is not the one a learner sees. */
function letterReferences(q: BankQuestion): string[] {
  const texts: [string, string][] = [
    ['stem', q.stem],
    ['explanation', q.explanation],
    ...Object.entries(q.optionNotes).map(([id, note]): [string, string] => [`optionNotes.${id}`, note]),
  ];
  const found = texts.flatMap(([field, text]) => {
    const match = OPTION_LETTER.exec(text);
    return match ? [`${field} ("${match[0]}")`] : [];
  });
  return found.length > 0 ? [`refers to options by letter, but options are shuffled: ${found.join(', ')}`] : [];
}

export function questionWarnings(q: BankQuestion): string[] {
  const warnings: string[] = typeModule(q.type).authoringWarnings?.(q) ?? [];
  const { status, evidence } = q.validation;
  if ((status === 'verified' || status === 'corrected') && evidence.length === 0) warnings.push(`${status} without evidence`);
  for (const { quote } of evidence) {
    if (quote.length < 20 || quote.length > 200) warnings.push(`evidence quote is ${quote.length} characters (expected 20 to 200)`);
  }
  return [...warnings, ...letterReferences(q)];
}
