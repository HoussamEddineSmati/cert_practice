import { z } from 'zod';
import type { Option } from '../../../shared/contract.js';
import { shuffle } from '../domain/random.js';
import { duplicateIds, relabel, renameKeys } from './util.js';
import type { QuestionTypeModule } from './types.js';

const answerSchema = z.strictObject({
  type: z.literal('ordering'),
  order: z.array(z.string().max(100)).max(50),
});

/** True when the presented list already shows the key's items in the correct relative order. */
function revealsOrder(options: Option[], order: string[]): boolean {
  const wanted = new Set(order);
  const shown = options.filter((o) => wanted.has(o.id));
  return shown.every((option, i) => option.id === order[i]);
}

export const ordering: QuestionTypeModule = {
  type: 'ordering',
  answerSchema,

  validateQuestion(question) {
    const problems: string[] = [];
    if (duplicateIds(question.options)) problems.push('option ids are not unique');
    if (question.key.type !== 'ordering') return [...problems, 'key must be of type "ordering"'];
    const { order } = question.key;
    if (order.length < 2) problems.push('ordering needs at least 2 items in the key');
    if (new Set(order).size !== order.length) problems.push('key repeats an item');
    for (const id of order) if (!question.options.some((o) => o.id === id)) problems.push(`key refers to unknown option "${id}"`);
    if (question.selectCount !== null && question.selectCount !== order.length) {
      problems.push('selectCount must equal the number of items in the key');
    }
    return problems;
  },

  checkAnswer(answer, question) {
    if (answer.type !== 'ordering') return ['expected an answer of type "ordering"'];
    const problems: string[] = [];
    for (const id of answer.order) if (!question.options.some((o) => o.id === id)) problems.push(`unknown option "${id}"`);
    if (new Set(answer.order).size !== answer.order.length) problems.push('an item is used twice');
    return problems;
  },

  isAnswered: (answer) => answer.type === 'ordering' && answer.order.length > 0,

  isComplete: (answer, question) => answer.type === 'ordering' && answer.order.length >= (question.selectCount ?? 1),

  grade(key, answer) {
    if (key.type !== 'ordering' || answer.type !== 'ordering') return false;
    return key.order.length === answer.order.length && key.order.every((id, i) => answer.order[i] === id);
  },

  authoringWarnings(question) {
    if (question.key.type !== 'ordering') return [];
    const { order } = question.key;
    return order.every((id, i) => i === 0 || order[i - 1]! < id) ? ['the ordering key is in alphabetical id order'] : [];
  },

  present(question, { rng }) {
    const order = question.key.type === 'ordering' ? question.key.order : [];
    const options = shuffle(question.options, rng);
    if (order.length >= 2 && revealsOrder(options, order)) {
      // Exchanging the first two key items is enough to break the correct sequence.
      const first = options.findIndex((o) => o.id === order[0]);
      const second = options.findIndex((o) => o.id === order[1]);
      [options[first], options[second]] = [options[second]!, options[first]!];
    }
    const { items, ids } = relabel(options);
    return {
      options: items,
      selectCount: order.length,
      key: { type: 'ordering', order: order.map((id) => ids.get(id)!) },
      optionNotes: renameKeys(question.optionNotes ?? {}, ids),
    };
  },
};
