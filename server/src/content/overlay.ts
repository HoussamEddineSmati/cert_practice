/** Turns an imported question plus its validation overlay entry into a bank question. */
import type { z } from 'zod';
import type { BankQuestion, Correction, Option } from '../../../shared/contract.js';
import { canonical, questionProblems, type IntegrityContext } from './integrity.js';
import { describeZodError, importedQuestionSchema, overlayEntrySchema } from './schema.js';

export type ImportedQuestion = z.infer<typeof importedQuestionSchema>;
type OverlayEntry = z.infer<typeof overlayEntrySchema>;

export interface OverlayResult {
  question: BankQuestion;
  problems: string[];
}

/** The imported question as it stands without any review. */
export function baseQuestion(
  imported: ImportedQuestion,
  examCode: string,
  sourceFile: string,
  context: IntegrityContext,
): BankQuestion {
  // The documents' "Domain N" headings follow the study-guide order used by the catalog ids.
  const number = /^Domain\s+(\d+)/.exec(imported.domainHeading)?.[1];
  const domainId = `${examCode.toLowerCase()}-d${number}`;
  const known = context.certifications.get(examCode)?.domains.some((d) => d.id === domainId);
  return {
    id: imported.id,
    examCode,
    origin: 'imported',
    source: { file: sourceFile, number: imported.number },
    type: imported.type,
    stem: imported.stem,
    options: imported.options,
    selectCount: imported.selectCount,
    groupId: null,
    domainId: known ? domainId : '',
    objectiveId: '',
    difficulty: 'medium',
    topic: imported.topic,
    key: imported.key,
    explanation: imported.explanation,
    optionNotes: {},
    references: [],
    validation: { status: 'unreviewed', note: 'Not yet reviewed', checkedAt: null, corrections: [], evidence: [], history: [] },
  };
}

type Patch = OverlayEntry['patch'];

/** "stem", "options", "options[a]", "options.a.text", "key.optionIds", ... */
const CORRECTION_FIELD = /^(stem|options|key|explanation|type|selectCount)(?:\[([^\]]+)\]|\.([^.]+))?(?:\.text)?$/;

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** A key written as JSON (the whole key or its ids), or as the ids in text: "a, c", "p1=a, p2=b". */
function describesKey(value: string, key: BankQuestion['key']): boolean {
  const payload = key.type === 'choice' ? key.optionIds : key.type === 'matching' ? key.pairs : key.order;
  const json = parseJson(value);
  if (json !== null && typeof json === 'object') return [canonical(key), canonical(payload)].includes(canonical(json));
  const tokens = value
    .split(/(?:\s|,|;|\+|\||=|:|->|>|\u2192|\band\b|\bthen\b)+/i)
    .filter(Boolean)
    .map((t) => t.toLowerCase());
  const lower = (ids: string[]) => ids.map((id) => id.toLowerCase());
  if (key.type === 'choice') return canonical(tokens.sort()) === canonical(lower(key.optionIds).sort());
  if (key.type === 'ordering') return canonical(tokens) === canonical(lower(key.order));
  const pairs = Object.entries(key.pairs).map(([p, o]) => lower([p, o]).join(' '));
  const written = tokens.flatMap((token, i) => (i % 2 === 0 ? [`${token} ${tokens[i + 1] ?? ''}`] : []));
  return canonical(written.sort()) === canonical(pairs.sort());
}

/**
 * The options that a "from" or "to" of the field "options" quotes, or null when it does not quote
 * `options` exactly. Forms: one option's text; "a: text" segments joined by " | "; the whole array as JSON.
 * Segments are matched against the real texts, which may themselves contain " | ".
 */
function quotedOptions(value: string, options: readonly Option[]): string[] | null {
  if (value === '') return [];
  if (canonical(parseJson(value)) === canonical(options)) return options.map((o) => o.id);
  const plain = options.find((o) => o.text === value);
  if (plain) return [plain.id];
  for (const { id, text } of options) {
    const segment = `${id}: ${text}`;
    if (value === segment) return [id];
    if (!value.startsWith(`${segment} | `)) continue;
    const rest = quotedOptions(value.slice(segment.length + 3), options);
    if (rest) return [id, ...rest];
  }
  return null;
}

/** Checks one correction against the imported and patched values; `covered` collects the option ids it explains. */
function correctionProblem(base: BankQuestion, patch: Patch, correction: Correction, covered: Set<string>): string | null {
  const { field, from, to } = correction;
  const [, name, bracketed, dotted] = CORRECTION_FIELD.exec(field) ?? [];
  const target = name as keyof Patch | undefined;
  if (!target || patch[target] === undefined) return `correction for "${field}", which is not patched`;
  const differs = (side: 'from' | 'to') =>
    `correction "${field}": "${side}" differs from the ${side === 'from' ? 'imported' : 'patched'} value`;

  if (target === 'options') {
    const before = base.options;
    const after = patch.options!;
    const id = bracketed ?? dotted;
    if (id !== undefined) {
      const texts = [before, after].map((list) => list.find((o) => o.id === id)?.text);
      if (texts[0] === undefined && texts[1] === undefined) return `correction "${field}" names an unknown option`;
      const quotes = (value: string, text: string | undefined) =>
        text === undefined ? value === '' : value === text || value === `${id}: ${text}`;
      if (!quotes(from, texts[0])) return differs('from');
      if (!quotes(to, texts[1])) return differs('to');
      covered.add(id);
      return null;
    }
    const removed = quotedOptions(from, before);
    if (!removed) return differs('from');
    const added = quotedOptions(to, after);
    if (!added) return differs('to');
    for (const optionId of new Set([...removed, ...added])) {
      const oneSided =
        (before.some((o) => o.id === optionId) && !removed.includes(optionId)) ||
        (after.some((o) => o.id === optionId) && !added.includes(optionId));
      if (oneSided) return `correction "${field}": "from" and "to" do not name the same options`;
      covered.add(optionId);
    }
    return null;
  }

  const matches = (value: string, actual: unknown): boolean => {
    if (target === 'key') return describesKey(value, actual as BankQuestion['key']);
    if (target === 'selectCount') return value === String(actual);
    return value === actual;
  };
  if (!matches(from, base[target])) return differs('from');
  if (!matches(to, patch[target])) return differs('to');
  return null;
}

function patchProblems(base: BankQuestion, entry: OverlayEntry): string[] {
  const { patch, corrections, status } = entry;
  const patched = Object.keys(patch);
  const problems: string[] = [];
  if (patched.length > 0 && status !== 'corrected') problems.push(`a patch requires status "corrected", not "${status}"`);
  if (patched.length === 0 && status === 'corrected') problems.push('status "corrected" requires a patch');

  const covered = new Set<string>();
  for (const correction of corrections) {
    const problem = correctionProblem(base, patch, correction, covered);
    if (problem) problems.push(problem);
  }
  for (const field of patched) {
    if (!corrections.some((c) => CORRECTION_FIELD.exec(c.field)?.[1] === field)) {
      problems.push(`patched field "${field}" has no matching correction`);
    }
  }
  if (patch.options) {
    const text = (options: readonly Option[], id: string) => options.find((o) => o.id === id)?.text;
    const ids = new Set([...base.options, ...patch.options].map((o) => o.id));
    const unexplained = [...ids].filter((id) => text(base.options, id) !== text(patch.options!, id) && !covered.has(id));
    if (unexplained.length > 0) problems.push(`changed option(s) ${unexplained.join(', ')} without a correction`);
  }
  return problems;
}

/** Keeps whatever classification of a rejected entry is still valid, so reviewers can find the question. */
function classify(base: BankQuestion, entry: unknown, context: IntegrityContext): BankQuestion {
  const value = (entry ?? {}) as Record<string, unknown>;
  const domain = context.certifications.get(base.examCode)?.domains.find((d) => d.id === value.domainId);
  if (!domain) return base;
  const objective = domain.objectives.find((o) => o.id === value.objectiveId);
  const difficulty = overlayEntrySchema.shape.difficulty.safeParse(value.difficulty);
  return {
    ...base,
    domainId: domain.id,
    objectiveId: objective?.id ?? '',
    difficulty: difficulty.success ? difficulty.data : base.difficulty,
  };
}

export function applyOverlay(base: BankQuestion, rawEntry: unknown, context: IntegrityContext): OverlayResult {
  const reject = (problems: string[]): OverlayResult => ({ question: classify(base, rawEntry, context), problems });

  const parsed = overlayEntrySchema.safeParse(rawEntry);
  if (!parsed.success) return reject([`invalid validation entry: ${describeZodError(parsed.error)}`]);
  const entry = parsed.data;

  const patchErrors = patchProblems(base, entry);
  if (patchErrors.length > 0) return reject(patchErrors);

  const question: BankQuestion = {
    ...base,
    ...entry.patch,
    domainId: entry.domainId,
    objectiveId: entry.objectiveId,
    difficulty: entry.difficulty,
    optionNotes: entry.optionNotes,
    references: entry.references,
    validation: {
      status: entry.status,
      note: entry.note,
      checkedAt: entry.checkedAt,
      corrections: entry.corrections,
      evidence: entry.evidence,
      history: [],
    },
  };
  const problems = questionProblems(question, context);
  if (problems.length > 0) return reject(problems);

  return { question, problems: [] };
}
