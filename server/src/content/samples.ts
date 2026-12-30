/**
 * The free samples (content/samples.json): the questions of each exam that anyone may see, answers
 * included. Only the project's own questions qualify; the imported ones have unclear publishing rights.
 * A bad entry is reported and left out; it never stops the load.
 */
import { z } from 'zod';
import type { BankQuestion, Certification, QuestionType } from '../../../shared/contract.js';
import type { Issue, LoadedQuestion, Samples } from './model.js';
import { describeZodError } from './schema.js';

export const SAMPLE_FILE = 'samples.json';

const CHOICE_TYPES: ReadonlySet<QuestionType> = new Set<QuestionType>(['single', 'multiple', 'true-false', 'yes-no']);

const sampleFileSchema = z.record(z.string(), z.array(z.unknown()));

/** Why a question must never be in the sample of an exam, or null. Checked at load and again when serving. */
export function sampleProblem(question: BankQuestion, examCode: string): string | null {
  if (question.origin !== 'generated') return 'only the project’s own (generated) questions may be published';
  if (question.examCode !== examCode) return `belongs to exam ${question.examCode}, not ${examCode}`;
  if (!CHOICE_TYPES.has(question.type) || question.key.type !== 'choice') return `"${question.type}" is not a choice type`;
  return null;
}

export function readSamples(
  raw: unknown,
  certifications: ReadonlyMap<string, Certification>,
  questions: readonly LoadedQuestion[],
  incompleteGroups: ReadonlySet<string>,
  issues: Issue[],
): Samples {
  const samples: Samples = new Map();
  const report = (level: Issue['level'], id: string, message: string) =>
    void issues.push({ level, file: SAMPLE_FILE, id, message });

  const parsed = sampleFileSchema.safeParse(raw);
  if (!parsed.success) {
    issues.push({ level: 'error', file: SAMPLE_FILE, message: `no samples are offered: ${describeZodError(parsed.error)}` });
    return samples;
  }
  const byId = new Map(questions.map((q) => [q.question.id, q]));

  for (const [examCode, ids] of Object.entries(parsed.data)) {
    if (!certifications.has(examCode)) {
      report('error', examCode, 'left out: the exam is not in the catalog');
      continue;
    }
    const chosen = new Map<string, BankQuestion>();
    for (const id of ids) {
      const loaded = typeof id === 'string' ? byId.get(id) : undefined;
      if (!loaded) {
        report('error', String(id), 'left out: there is no such question');
        continue;
      }
      const { question, problems } = loaded;
      const problem = sampleProblem(question, examCode) ?? (problems.length > 0 ? 'the question has problems' : null);
      if (problem) report('error', question.id, `left out: ${problem}`);
      else if (chosen.has(question.id)) report('error', question.id, 'listed twice; the later entry is ignored');
      else {
        chosen.set(question.id, question);
        const { status } = question.validation;
        if (status !== 'verified' && status !== 'corrected') {
          report('warning', question.id, `not shown while its status is "${status}", nor is the rest of its group`);
        }
      }
    }

    // A group is shown whole or not at all.
    for (const groupId of new Set([...chosen.values()].map((q) => q.groupId))) {
      if (groupId === null) continue;
      const missing = questions.map((q) => q.question).filter((q) => q.groupId === groupId && !chosen.has(q.id));
      const lost = incompleteGroups.has(groupId);
      if (missing.length === 0 && !lost) continue;
      const why =
        missing.length > 0
          ? `${missing.map((q) => q.id).join(', ')} missing from the sample or unusable`
          : 'an entry of the group was skipped or ignored';
      report('error', groupId, `group left out: ${why}`);
      for (const question of chosen.values()) if (question.groupId === groupId) chosen.delete(question.id);
    }

    if (chosen.size > 0) samples.set(examCode, [...chosen.values()].map(({ id, groupId }) => ({ id, groupId })));
  }
  return samples;
}
