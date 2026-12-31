import { z } from 'zod';
import { shuffle } from '../domain/random.js';
import { duplicateIds, relabel, renameKeys } from './util.js';
import type { QuestionTypeModule } from './types.js';

const answerSchema = z.strictObject({
  type: z.literal('matching'),
  pairs: z.record(z.string().max(100), z.string().max(100)),
});

/** Each prompt takes one choice; a choice may be used more than once, and some may be distractors. */
export const matching: QuestionTypeModule = {
  type: 'matching',
  answerSchema,

  validateQuestion(question) {
    const problems: string[] = [];
    const prompts = question.prompts ?? [];
    if (prompts.length < 2) problems.push('matching needs at least 2 prompts');
    if (question.options.length < 2) problems.push('matching needs at least 2 choices');
    if (duplicateIds(prompts)) problems.push('prompt ids are not unique');
    if (duplicateIds(question.options)) problems.push('option ids are not unique');
    if (question.selectCount !== null) problems.push('selectCount must be null for matching');
    if (question.key.type !== 'matching') return [...problems, 'key must be of type "matching"'];
    const pairs = question.key.pairs;
    for (const prompt of prompts) if (!Object.hasOwn(pairs, prompt.id)) problems.push(`key has no match for prompt "${prompt.id}"`);
    for (const [promptId, optionId] of Object.entries(pairs)) {
      if (!prompts.some((p) => p.id === promptId)) problems.push(`key refers to unknown prompt "${promptId}"`);
      if (!question.options.some((o) => o.id === optionId)) problems.push(`key refers to unknown option "${optionId}"`);
    }
    return problems;
  },

  checkAnswer(answer, question) {
    if (answer.type !== 'matching') return ['expected an answer of type "matching"'];
    const problems: string[] = [];
    for (const [promptId, optionId] of Object.entries(answer.pairs)) {
      if (!(question.prompts ?? []).some((p) => p.id === promptId)) problems.push(`unknown prompt "${promptId}"`);
      if (!question.options.some((o) => o.id === optionId)) problems.push(`unknown option "${optionId}"`);
    }
    return problems;
  },

  isAnswered: (answer) => answer.type === 'matching' && Object.keys(answer.pairs).length > 0,

  isComplete: (answer, question) =>
    answer.type === 'matching' && (question.prompts ?? []).every((prompt) => Object.hasOwn(answer.pairs, prompt.id)),

  grade(key, answer) {
    if (key.type !== 'matching' || answer.type !== 'matching') return false;
    const expected = Object.entries(key.pairs);
    return (
      Object.keys(answer.pairs).length === expected.length &&
      expected.every(([promptId, optionId]) => Object.hasOwn(answer.pairs, promptId) && answer.pairs[promptId] === optionId)
    );
  },

  authoringWarnings(question) {
    if (question.key.type !== 'matching') return [];
    const { pairs } = question.key;
    const chosen = (question.prompts ?? []).map((p) => pairs[p.id]!);
    return chosen.every((id, i) => i === 0 || chosen[i - 1]! < id) ? ['the matching key pairs prompts and choices in order'] : [];
  },

  present(question, { rng }) {
    // Choices are always shuffled: their authored order usually mirrors the prompts.
    const options = relabel(shuffle(question.options, rng));
    const prompts = relabel(question.prompts ?? []);
    const pairs = question.key.type === 'matching' ? Object.entries(question.key.pairs) : [];
    return {
      options: options.items,
      prompts: prompts.items,
      selectCount: null,
      key: { type: 'matching', pairs: Object.fromEntries(pairs.map(([p, o]) => [prompts.ids.get(p)!, options.ids.get(o)!])) },
      optionNotes: renameKeys(question.optionNotes ?? {}, options.ids),
    };
  },
};
