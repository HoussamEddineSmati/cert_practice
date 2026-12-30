import type { Answer, SampleQuestion } from '../../../../shared/contract.ts';

/** One point for exactly the key: every correct option and no other. */
export function isCorrect(question: Pick<SampleQuestion, 'key'>, answer: Answer | null): boolean {
  if (answer?.type !== 'choice') return false;
  const key = question.key.optionIds;
  return answer.optionIds.length === key.length && key.every((id) => answer.optionIds.includes(id));
}

/** How many options must be ticked before the answer can be checked. */
export const needed = (question: Pick<SampleQuestion, 'type' | 'selectCount'>): number =>
  question.type === 'multiple' ? (question.selectCount ?? 1) : 1;
