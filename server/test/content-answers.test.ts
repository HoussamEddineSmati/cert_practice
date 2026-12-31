/** A check on the question files themselves, which it only reads. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { BankQuestion } from '../../shared/contract.js';

describe('true/false and yes/no questions', () => {
  // Were every one of them answered "no", the answer could be guessed without reading.
  it.each(['az-900-a', 'dp-900-a'])('do not all have the negative answer: %s', (name) => {
    const file = new URL(`../../content/generated/${name}.json`, import.meta.url);
    const { questions } = JSON.parse(readFileSync(file, 'utf8')) as { questions: BankQuestion[] };
    const answers = questions
      .filter((q) => q.type === 'true-false' || q.type === 'yes-no')
      .map((q) => q.key.type === 'choice' && q.options.find((o) => o.id === (q.key as { optionIds: string[] }).optionIds[0])?.text);
    expect(answers.some((answer) => answer === 'True' || answer === 'Yes')).toBe(true);
  });
});
