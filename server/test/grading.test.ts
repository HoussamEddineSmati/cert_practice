import { describe, expect, it } from 'vitest';
import type { Answer, QuestionType } from '../../shared/contract.js';
import { seededRng } from '../src/domain/random.js';
import { gradeItem, scoreOutcomes } from '../src/domain/scoring.js';
import { questionTypes, typeModule } from '../src/questions/registry.js';
import type { QuestionShape } from '../src/questions/types.js';
import { choose, typedQuestions } from './helpers.js';

const question = (type: QuestionType) => typedQuestions[type] as unknown as QuestionShape;
const grade = (type: QuestionType, answer: Answer | null) => gradeItem(type, question(type).key, answer);

describe('grading is all or nothing', () => {
  it('single', () => {
    expect(grade('single', choose('b'))).toBe('correct');
    expect(grade('single', choose('a'))).toBe('incorrect');
    expect(grade('single', null)).toBe('unanswered');
    expect(grade('single', choose())).toBe('unanswered');
  });

  it('multiple needs the exact set', () => {
    expect(grade('multiple', choose('c', 'a'))).toBe('correct');
    expect(grade('multiple', choose('a'))).toBe('incorrect');
    expect(grade('multiple', choose('a', 'c', 'd'))).toBe('incorrect');
    expect(grade('multiple', choose('a', 'b'))).toBe('incorrect');
    expect(scoreOutcomes([grade('multiple', choose('a'))]).scorePercent).toBe(0);
  });

  it('true-false and yes-no', () => {
    expect(grade('true-false', choose('a'))).toBe('correct');
    expect(grade('true-false', choose('b'))).toBe('incorrect');
    expect(grade('yes-no', choose('b'))).toBe('correct');
    expect(grade('yes-no', choose('a'))).toBe('incorrect');
  });

  it('matching needs every pair', () => {
    expect(grade('matching', { type: 'matching', pairs: { p2: 'c', p1: 'a' } })).toBe('correct');
    expect(grade('matching', { type: 'matching', pairs: { p1: 'a' } })).toBe('incorrect');
    expect(grade('matching', { type: 'matching', pairs: { p1: 'a', p2: 'b' } })).toBe('incorrect');
    expect(grade('matching', { type: 'matching', pairs: {} })).toBe('unanswered');
  });

  it('ordering needs the exact sequence', () => {
    const order = (...ids: string[]): Answer => ({ type: 'ordering', order: ids });
    expect(grade('ordering', order('c', 'a', 'd'))).toBe('correct');
    expect(grade('ordering', order('a', 'c', 'd'))).toBe('incorrect');
    expect(grade('ordering', order('c', 'a'))).toBe('incorrect');
    expect(grade('ordering', order('c', 'a', 'd', 'b'))).toBe('incorrect');
    expect(grade('ordering', order())).toBe('unanswered');
  });

  it('an answer of the wrong kind never scores', () => {
    expect(grade('matching', choose('a'))).not.toBe('correct');
  });

  it('rounds the percentage to one decimal and applies the 70% benchmark', () => {
    expect(scoreOutcomes(['correct', 'correct', 'incorrect']).scorePercent).toBe(66.7);
    const seven = scoreOutcomes([...Array(7).fill('correct'), ...Array(3).fill('unanswered')]);
    expect(seven).toMatchObject({ correct: 7, unanswered: 3, incorrect: 0, scorePercent: 70, passedBenchmark: true });
  });
});

describe('question type modules', () => {
  it('accept their own fixtures', () => {
    for (const type of questionTypes) expect(typeModule(type).validateQuestion(question(type))).toEqual([]);
  });

  it('reject unknown ids in answers', () => {
    expect(typeModule('single').checkAnswer(choose('z'), question('single'))).not.toEqual([]);
    expect(typeModule('single').checkAnswer(choose('a', 'b'), question('single'))).not.toEqual([]);
    expect(typeModule('matching').checkAnswer({ type: 'matching', pairs: { p9: 'a' } }, question('matching'))).not.toEqual([]);
    expect(typeModule('ordering').checkAnswer({ type: 'ordering', order: ['a', 'a'] }, question('ordering'))).not.toEqual([]);
  });

  it('reject broken keys', () => {
    const broken = { ...question('single'), key: choose('z') };
    expect(typeModule('single').validateQuestion(broken)).toContain('key refers to unknown option "z"');
  });

  it('never presents ordering items in the correct order, shuffled or not', () => {
    const two: QuestionShape = { ...question('ordering'), selectCount: 2, key: { type: 'ordering', order: ['a', 'b'] } };
    for (let seed = 0; seed < 300; seed++) {
      for (const [shape, order] of [
        [question('ordering'), ['c', 'a', 'd']],
        [two, ['a', 'b']],
      ] as const) {
        const shown = typeModule('ordering').present(shape, { shuffleOptions: false, rng: seededRng(seed) });
        const wanted = order.map((id) => shape.options.find((o) => o.id === id)!.text);
        const relative = shown.options.map((o) => o.text).filter((text) => wanted.includes(text));
        expect(relative).not.toEqual(wanted);
        expect(shown.selectCount).toBe(order.length);
      }
    }
  });

  it('keeps true-false and yes-no in place and shuffles the rest', () => {
    const orders = (type: QuestionType, shuffleOptions: boolean) =>
      new Set(
        Array.from({ length: 30 }, (_, seed) =>
          typeModule(type)
            .present(question(type), { shuffleOptions, rng: seededRng(seed) })
            .options.map((o) => question(type).options.find((original) => original.text === o.text)!.id)
            .join(),
        ),
      );
    expect(orders('true-false', true)).toEqual(new Set(['a,b']));
    expect(orders('yes-no', true)).toEqual(new Set(['a,b']));
    expect(orders('single', false)).toEqual(new Set(['a,b,c,d']));
    expect(orders('single', true).size).toBeGreaterThan(5);
    expect(orders('matching', false).size).toBeGreaterThan(5);
  });
});
