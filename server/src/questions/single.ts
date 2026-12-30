import { choiceType, exactlyOneKey } from './choice-shared.js';

export const single = choiceType({
  type: 'single',
  shuffleable: true,
  maxSelect: () => 1,
  validate: exactlyOneKey,
  presentedSelectCount: () => null,
});
