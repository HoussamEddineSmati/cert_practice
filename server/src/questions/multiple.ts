import { choiceType } from './choice-shared.js';

export const multiple = choiceType({
  type: 'multiple',
  shuffleable: true,
  // Over-selecting is accepted and graded as wrong; the exact set is required.
  maxSelect: (question) => question.options.length,
  validate: (question, keyIds) => [
    ...(keyIds.length >= 2 ? [] : ['key must hold at least two options']),
    ...(question.selectCount === keyIds.length ? [] : ['selectCount must equal the number of correct options']),
  ],
  presentedSelectCount: (question) => question.selectCount,
});
