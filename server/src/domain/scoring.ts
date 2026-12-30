/** Pure scoring rules: one point per question, all or nothing. */
import type { Answer, AreaScore, Outcome, QuestionType } from '../../../shared/contract.js';
import { typeModule } from '../questions/registry.js';

export const BENCHMARK_PERCENT = 70;

/**
 * The one rounding rule for percentages: one decimal, halves up. Multiplying before dividing keeps exact
 * halves exact (23/80 is 28.8, while (23 / 80) * 100 is 28.749999...).
 */
export const percent = (correct: number, total: number): number => (total === 0 ? 0 : Math.round((correct * 1000) / total) / 10);

export function gradeItem(type: QuestionType, key: Answer, answer: Answer | null): Outcome {
  const module = typeModule(type);
  if (answer === null || !module.isAnswered(answer)) return 'unanswered';
  return module.grade(key, answer) ? 'correct' : 'incorrect';
}

export interface Score {
  correct: number;
  incorrect: number;
  unanswered: number;
  total: number;
  scorePercent: number;
  passedBenchmark: boolean;
}

export function scoreOutcomes(outcomes: readonly Outcome[]): Score {
  const count = (outcome: Outcome) => outcomes.filter((o) => o === outcome).length;
  const correct = count('correct');
  const total = outcomes.length;
  const scorePercent = percent(correct, total);
  return {
    correct,
    incorrect: count('incorrect'),
    unanswered: count('unanswered'),
    total,
    scorePercent,
    passedBenchmark: total > 0 && scorePercent >= BENCHMARK_PERCENT,
  };
}

/** Totals per area, in the order given by `orderedIds`; areas outside it follow in first-seen order. */
export function scoreAreas(
  entries: readonly { id: string; name: string; outcome: Outcome }[],
  orderedIds: readonly string[] = [],
): AreaScore[] {
  const areas = new Map<string, AreaScore>();
  for (const { id, name, outcome } of entries) {
    const area = areas.get(id) ?? { id, name, correct: 0, total: 0, percent: 0 };
    area.total += 1;
    if (outcome === 'correct') area.correct += 1;
    areas.set(id, area);
  }
  const rank = (id: string) => {
    const index = orderedIds.indexOf(id);
    return index === -1 ? orderedIds.length : index;
  };
  return [...areas.values()]
    .map((area) => ({ ...area, percent: percent(area.correct, area.total) }))
    .sort((a, b) => rank(a.id) - rank(b.id));
}
