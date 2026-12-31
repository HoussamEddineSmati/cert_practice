/** What the result and review screens claim. */
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AttemptResult } from '../../../shared/contract.ts';
import { session } from './fixtures.ts';
import { ATTEMPT, choice, renderApp, resultFor } from './helpers.tsx';
import { mockApi } from './mockApi.ts';

const show = (result: AttemptResult, page: 'result' | 'review' = 'result') => {
  mockApi({ [`GET /attempts/${ATTEMPT}/result`]: () => ({ body: result }) });
  renderApp(`/exam/${ATTEMPT}/${page}`);
};

describe('result', () => {
  it.each([
    [true, 'Passed: met the 70% practice benchmark'],
    [false, 'Not passed: below the 70% practice benchmark'],
  ])('passedBenchmark %s reads "%s"', async (passed, verdict) => {
    show(resultFor({}, { passedBenchmark: passed, scorePercent: passed ? 80 : 40 }));
    await screen.findByRole('heading', { name: 'Your score' });
    const line = document.querySelector('.verdict')!;
    expect(line.textContent).toBe(verdict);
    expect(line).toHaveClass(passed ? 'is-pass' : 'is-fail');
  });

  it('gives no verdict where there is none', async () => {
    show(resultFor({}, { passedBenchmark: null, scorePercent: 80 }));
    await screen.findByRole('heading', { name: 'Your score' });
    expect(document.querySelector('.score')!.textContent).not.toMatch(/pass|benchmark/i);
  });

  it('says in full that this is not Microsoft’s score', async () => {
    show(resultFor());
    await screen.findByRole('heading', { name: 'Your score' });
    expect(document.querySelector('.score .fine')!.textContent).toBe(
      'This is the share of questions you answered correctly. It is not Microsoft’s score: real exams pass at 700 on a scaled range up to 1000, and this benchmark does not predict a real result.',
    );
  });
});

describe('review', () => {
  const reviewed = () => {
    const result = resultFor({ 'q-single': choice('b') });
    const [first, second] = result.items;
    first!.question.origin = 'imported';
    first!.question.source = { file: 'questions.docx', number: 12 };
    first!.question.corrections = [{ field: 'key', from: 'b', to: 'a', reason: 'The documentation says otherwise.' }];
    second!.question.origin = 'generated';
    return result;
  };
  const card = async (number: number) => screen.findByRole('article', { name: `Question ${number}` });

  it('shows corrections with their reason and explains the source letters', async () => {
    show(reviewed(), 'review');
    const first = within(await card(1));
    expect(first.getByRole('heading', { name: 'Corrections to the supplied source' })).toBeInTheDocument();
    expect(first.getByText('The documentation says otherwise.', { exact: false })).toBeInTheDocument();
    expect(first.getByText('Source said').nextElementSibling).toHaveTextContent('b');
    expect(first.getByText('Changed to').nextElementSibling).toHaveTextContent('a');
    expect(first.getByText(/are the letters in the source file/)).toBeInTheDocument();
    expect(within(await card(2)).queryByText(/Corrections to the supplied source/)).not.toBeInTheDocument();
  });

  it('labels imported and original questions correctly', async () => {
    show(reviewed(), 'review');
    const imported = await card(1);
    const original = await card(2);
    expect(imported).toHaveTextContent('Imported from your practice file, question 12.');
    expect(imported).not.toHaveTextContent('Original practice question');
    expect(original).toHaveTextContent('Original practice question, not a Microsoft exam question.');
    expect(original).not.toHaveTextContent('Imported from');
  });

  it('keeps the source note out of a result with no corrections', async () => {
    show(resultFor({}, {}, session()), 'review');
    await card(1);
    expect(screen.queryByText(/letters in the source file/)).not.toBeInTheDocument();
  });
});
