import { choiceType, exactlyOneKey } from './choice-shared.js';

export const yesNo = choiceType({
  type: 'yes-no',
  shuffleable: false,
  maxSelect: () => 1,
  validate: (question, keyIds) => [
    ...(question.options.length === 2 ? [] : ['yes-no needs exactly 2 options']),
    ...exactlyOneKey(question, keyIds),
  ],
  presentedSelectCount: () => null,
});
