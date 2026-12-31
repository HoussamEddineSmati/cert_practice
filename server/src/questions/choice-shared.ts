/** Behaviour common to the four option-picking types. Not a question type itself. */
import { z } from 'zod';
import type { Answer, QuestionType } from '../../../shared/contract.js';
import { shuffle } from '../domain/random.js';
import { duplicateIds } from './util.js';
import type { QuestionShape, QuestionTypeModule } from './types.js';

export const choiceAnswerSchema = z.strictObject({
  type: z.literal('choice'),
  optionIds: z.array(z.string().max(100)).max(50),
});

export interface ChoiceRules {
  type: QuestionType;
  shuffleable: boolean;
  /** Most options a learner may pick. */
  maxSelect(question: QuestionShape): number;
  /** Type-specific definition rules, run after the common ones. */
  validate(question: QuestionShape, keyIds: string[]): string[];
  presentedSelectCount(question: QuestionShape): number | null;
}

export function choiceType(rules: ChoiceRules): QuestionTypeModule {
  return {
    type: rules.type,
    answerSchema: choiceAnswerSchema,

    validateQuestion(question) {
      const problems: string[] = [];
      if (question.options.length < 2) problems.push('needs at least 2 options');
      if (duplicateIds(question.options)) problems.push('option ids are not unique');
      if (question.key.type !== 'choice') return [...problems, `key must be of type "choice" for ${rules.type}`];
      const keyIds = question.key.optionIds;
      if (new Set(keyIds).size !== keyIds.length) problems.push('key repeats an option');
      const known = new Set(question.options.map((o) => o.id));
      for (const id of keyIds) if (!known.has(id)) problems.push(`key refers to unknown option "${id}"`);
      return [...problems, ...rules.validate(question, keyIds)];
    },

    checkAnswer(answer, question) {
      if (answer.type !== 'choice') return [`expected an answer of type "choice"`];
      const problems: string[] = [];
      const known = new Set(question.options.map((o) => o.id));
      for (const id of answer.optionIds) if (!known.has(id)) problems.push(`unknown option "${id}"`);
      if (new Set(answer.optionIds).size !== answer.optionIds.length) problems.push('an option is selected twice');
      const max = rules.maxSelect(question);
      if (answer.optionIds.length > max) problems.push(`at most ${max} option(s) can be selected`);
      return problems;
    },

    isAnswered: (answer) => answer.type === 'choice' && answer.optionIds.length > 0,

    isComplete: (answer, question) => answer.type === 'choice' && answer.optionIds.length >= (question.selectCount ?? 1),

    grade(key: Answer, answer: Answer) {
      if (key.type !== 'choice' || answer.type !== 'choice') return false;
      const selected = new Set(answer.optionIds);
      return selected.size === key.optionIds.length && key.optionIds.every((id) => selected.has(id));
    },

    present(question, { shuffleOptions, rng }) {
      return {
        options: rules.shuffleable && shuffleOptions ? shuffle(question.options, rng) : [...question.options],
        selectCount: rules.presentedSelectCount(question),
      };
    },
  };
}

/** One correct option out of the list: shared by single, true-false and yes-no. */
export const exactlyOneKey = (question: QuestionShape, keyIds: string[]): string[] => [
  ...(keyIds.length === 1 ? [] : ['key must hold exactly one option']),
  ...(question.selectCount === null || question.selectCount === 1 ? [] : ['selectCount must be null or 1']),
];
