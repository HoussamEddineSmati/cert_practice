import { choiceType, exactlyOneKey } from './choice-shared.js';

export const trueFalse = choiceType({
  type: 'true-false',
  shuffleable: false,
  maxSelect: () => 1,
  validate: (question, keyIds) => [
    ...(question.options.length === 2 ? [] : ['true-false needs exactly 2 options']),
    ...exactlyOneKey(question, keyIds),
  ],
  presentedSelectCount: () => null,
});
