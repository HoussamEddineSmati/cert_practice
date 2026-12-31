/** Pure progress calculations over submitted attempts. */
import type { AttemptSummary, CertificationProgress, Dashboard, Outcome, WeakArea } from '../../../shared/contract.js';
import { BENCHMARK_PERCENT, percent } from './scoring.js';

const WEAK_AREA_MIN_ANSWERED = 3;
const WEAK_AREA_LIMIT = 8;

export interface ItemResult {
  examCode: string;
  questionId: string;
  domainId: string;
  domainName: string;
  objectiveId: string;
  objectiveName: string;
  outcome: Outcome;
  flagged: boolean;
  /** From a study session, whose answers were shown. */
  study?: boolean;
}

/** Most recent result of each question; `items` must be in submission order. */
export function latestResults<T extends ItemResult>(items: readonly T[]): Map<string, T> {
  const latest = new Map<string, T>();
  for (const item of items) latest.set(item.questionId, item);
  return latest;
}

export function practicePools(items: readonly ItemResult[]): { incorrect: Set<string>; flagged: Set<string> } {
  const latest = [...latestResults(items).values()];
  return {
    incorrect: new Set(latest.filter((i) => i.outcome !== 'correct').map((i) => i.questionId)),
    flagged: new Set(latest.filter((i) => i.flagged).map((i) => i.questionId)),
  };
}

type Submitted = AttemptSummary & { submittedAt: string; scorePercent: number };

/** Mean of one-decimal percentages, summed as whole tenths so that no half is lost to floating point. */
const average = (values: number[]): number =>
  percent(values.reduce((sum, value) => sum + Math.round(value * 10), 0), values.length * 1000);

/** Objectives answered often enough to judge and below the benchmark, worst first. Exams only. */
export function weakAreas(items: readonly ItemResult[]): WeakArea[] {
  const areas = new Map<string, WeakArea>();
  for (const item of items) {
    if (item.study || item.outcome === 'unanswered' || item.objectiveId === '') continue;
    const key = `${item.examCode}/${item.objectiveId}`;
    const area = areas.get(key) ?? {
      id: item.objectiveId,
      name: item.objectiveName,
      examCode: item.examCode,
      domainId: item.domainId,
      domainName: item.domainName,
      correct: 0,
      total: 0,
      percent: 0,
    };
    area.total += 1;
    if (item.outcome === 'correct') area.correct += 1;
    areas.set(key, area);
  }
  return [...areas.values()]
    .map((area) => ({ ...area, percent: percent(area.correct, area.total) }))
    .filter((area) => area.total >= WEAK_AREA_MIN_ANSWERED && area.percent < BENCHMARK_PERCENT)
    .sort((a, b) => a.percent - b.percent || b.total - a.total || a.id.localeCompare(b.id))
    .slice(0, WEAK_AREA_LIMIT);
}

export function buildDashboard(input: {
  /** All attempts, newest start first. */
  attempts: readonly AttemptSummary[];
  /** Items of submitted attempts, oldest submission first. */
  items: readonly ItemResult[];
  /** Ids currently eligible, per exam. */
  eligible: ReadonlyMap<string, ReadonlySet<string>>;
  /** Answers given in submitted attempts. */
  questionsAnswered: number;
}): Dashboard {
  const submitted = input.attempts
    .filter((a): a is Submitted => a.status === 'submitted' && a.submittedAt !== null && a.scorePercent !== null)
    .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
  const newestFirst = [...submitted].reverse();
  // Study sessions showed their answers, so no score of theirs counts anywhere.
  const exams = submitted.filter((a) => !a.study);
  const averageOf = (scores: number[]) => (scores.length > 0 ? average(scores) : null);

  const byCertification: CertificationProgress[] = [...new Set(newestFirst.map((a) => a.examCode))].map((examCode) => {
    const attempts = exams.filter((a) => a.examCode === examCode);
    const items = input.items.filter((i) => i.examCode === examCode);
    const eligible = input.eligible.get(examCode) ?? new Set<string>();
    const pools = practicePools(items);
    const available = (ids: Set<string>) => [...ids].filter((id) => eligible.has(id)).length;
    const scores = attempts.map((a) => a.scorePercent);
    return {
      examCode,
      title: newestFirst.find((a) => a.examCode === examCode)!.certificationTitle,
      attempts: attempts.length,
      averageScore: averageOf(scores),
      bestScore: scores.length > 0 ? Math.max(...scores) : null,
      lastScore: scores.at(-1) ?? null,
      questionsSeen: new Set(items.map((i) => i.questionId)).size,
      eligibleQuestions: eligible.size,
      incorrectCount: available(pools.incorrect),
      flaggedCount: available(pools.flagged),
      scores: attempts.map((a) => ({ attemptId: a.id, submittedAt: a.submittedAt, scorePercent: a.scorePercent })),
    };
  });

  return {
    totals: {
      examsCompleted: exams.length,
      questionsAnswered: input.questionsAnswered,
      averageScore: averageOf(exams.map((a) => a.scorePercent)),
      // Timed attempts only: an untimed one can stay open for days.
      timeSpentSeconds: exams
        .filter((a) => a.deadlineAt !== null)
        .reduce((sum, a) => sum + timeSpentSeconds(a.startedAt, a.submittedAt), 0),
    },
    inProgress: input.attempts.filter((a) => a.status === 'in-progress'),
    recent: newestFirst.slice(0, 5),
    byCertification,
    weakAreas: weakAreas(input.items),
  };
}

export const timeSpentSeconds = (startedAt: string, submittedAt: string): number =>
  Math.max(0, Math.round((Date.parse(submittedAt) - Date.parse(startedAt)) / 1000));
