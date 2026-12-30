/** Lifecycle of an attempt: assemble, answer, submit, review, retake. */
import { randomUUID } from 'node:crypto';
import type {
  Answer,
  AttemptConfig,
  AttemptResult,
  AttemptSession,
  AttemptSummary,
  Certification,
  ItemState,
  Option,
  QuestionGroup,
  ReviewItem,
  SessionQuestion,
} from '../../../shared/contract.js';
import { attemptFinished, attemptInProgress, invalid, noQuestions, notFound } from '../errors.js';
import { practicePools, timeSpentSeconds } from '../domain/analytics.js';
import { BENCHMARK_PERCENT, gradeItem, scoreAreas, scoreOutcomes } from '../domain/scoring.js';
import {
  applyFilters,
  arrange,
  selectIndividually,
  selectWeighted,
  selectWholeUnits,
  toUnits,
  withoutPartialGroups,
  type Candidate,
} from '../domain/selection.js';
import { deadlineFor, isOverdue, submissionTime } from '../domain/timer.js';
import { typeModule } from '../questions/registry.js';
import type { AttemptRecord, AttemptStatus, ItemRecord, ItemSnapshot } from '../repo/attempts.js';
import type { Services } from './context.js';

const UNCLASSIFIED = 'Unclassified';

export class SessionService {
  constructor(private readonly services: Services) {}

  // ---- creation

  create(userId: string, config: AttemptConfig): AttemptSession {
    const certification = this.certification(config.examCode);
    this.checkFilters(certification, config);
    this.finalizeOverdue();

    const { bank, rng } = this.services;
    let candidates = bank.eligible(config.examCode);
    if (config.mode === 'incorrect' || config.mode === 'flagged') {
      const pool = practicePools(this.services.attempts.submittedItems(userId, config.examCode))[config.mode];
      candidates = candidates.filter((c) => pool.has(c.id));
    }
    const unfiltered = candidates;
    candidates = applyFilters(candidates, config);

    const filtered = config.domainIds.length + config.objectiveIds.length + config.difficulties.length > 0;
    let units: Candidate[][];
    if (config.mode === 'full') {
      const domains = certification.domains.filter((d) => config.domainIds.length === 0 || config.domainIds.includes(d.id));
      // Only an unfiltered full exam reproduces the real one, with its one case study.
      const caseStudies = filtered ? [] : [...bank.groups()].filter(([, g]) => g.group.kind === 'case-study').map(([groupId]) => groupId);
      units = selectWeighted(withoutPartialGroups(unfiltered, candidates), domains, config.questionCount, rng, new Set(caseStudies));
    } else if (config.mode === 'custom' && !filtered) {
      units = selectWholeUnits(candidates, config.questionCount, rng);
    } else {
      units = selectIndividually(candidates, config.questionCount, rng);
    }
    return this.start(userId, certification, config, units);
  }

  retake(userId: string, id: string, sameQuestions: boolean): AttemptSession {
    const original = this.current(userId, id);
    if (original.status === 'in-progress') throw attemptInProgress();
    if (!sameQuestions) return this.create(userId, original.config);

    const certification = this.certification(original.examCode);
    const wanted = new Set(this.services.attempts.items(id).map((i) => i.questionId));
    // Questions withdrawn since the original attempt are left out.
    const candidates = this.services.bank.eligible(original.examCode).filter((c) => wanted.has(c.id));
    return this.start(userId, certification, original.config, toUnits(candidates));
  }

  private start(userId: string, certification: Certification, config: AttemptConfig, units: Candidate[][]): AttemptSession {
    if (units.length === 0) throw noQuestions();
    const { bank, rng, clock, attempts } = this.services;

    const groups = new Map<string, QuestionGroup>();
    const items = arrange(units, config.shuffleQuestions, rng).map(({ id }): ItemSnapshot => {
      const { question } = bank.find(id)!;
      const presented = typeModule(question.type).present(question, { shuffleOptions: config.shuffleOptions, rng });
      if (question.groupId !== null) groups.set(question.groupId, bank.findGroup(question.groupId)!.group);
      const domain = certification.domains.find((d) => d.id === question.domainId);
      return {
        question: { ...question, ...presented, validation: { ...question.validation, history: [] } },
        domainName: domain?.name ?? UNCLASSIFIED,
        objectiveName: domain?.objectives.find((o) => o.id === question.objectiveId)?.name ?? UNCLASSIFIED,
      };
    });

    const startedAt = clock();
    const record: AttemptRecord = {
      id: randomUUID(),
      examCode: config.examCode,
      certificationTitle: certification.title,
      mode: config.mode,
      config,
      status: 'in-progress',
      startedAt: startedAt.toISOString(),
      deadlineAt: deadlineFor(startedAt, config.timeLimitMinutes),
      submittedAt: null,
      autoSubmitted: false,
      total: items.length,
      scorePercent: null,
      groups: [...groups.values()],
    };
    attempts.insert(userId, record, items);
    return this.toSession(record, attempts.items(record.id));
  }

  private certification(examCode: string): Certification {
    const certification = this.services.certifications.get(examCode);
    if (!certification) throw notFound(`Certification ${examCode}`);
    return certification;
  }

  private checkFilters(certification: Certification, config: AttemptConfig): void {
    const domainIds = new Set(certification.domains.map((d) => d.id));
    const objectiveIds = new Set(certification.domains.flatMap((d) => d.objectives.map((o) => o.id)));
    const unknown = [
      ...config.domainIds.filter((id) => !domainIds.has(id)),
      ...config.objectiveIds.filter((id) => !objectiveIds.has(id)),
    ];
    if (unknown.length > 0) throw invalid(`Unknown domain or objective for ${certification.examCode}: ${unknown.join(', ')}`);
  }

  // ---- while in progress

  session(userId: string, id: string): AttemptSession {
    const attempt = this.current(userId, id);
    if (attempt.status !== 'in-progress') throw attemptFinished();
    return this.toSession(attempt, this.services.attempts.items(id));
  }

  saveItem(userId: string, id: string, questionId: string, answer: unknown, flagged: boolean): ItemState {
    const attempt = this.current(userId, id);
    if (attempt.status !== 'in-progress') throw attemptFinished();
    const item = this.services.attempts.item(userId, id, questionId);
    if (!item) throw notFound('Question in this attempt');

    const stored = this.checkAnswer(item, answer);
    this.services.attempts.saveItem(userId, id, questionId, stored, flagged);
    return { questionId, answer: stored, flagged };
  }

  /** Validates an answer against the question's own type and ids; an empty selection becomes null. */
  private checkAnswer(item: ItemRecord, answer: unknown): Answer | null {
    if (answer === null) return null;
    const module = typeModule(item.question.type);
    const parsed = module.answerSchema.safeParse(answer);
    if (!parsed.success) throw invalid(`The answer is not valid for a ${item.question.type} question`);
    const problems = module.checkAnswer(parsed.data, item.question);
    if (problems.length > 0) throw invalid('The answer does not fit this question', problems);
    return module.isAnswered(parsed.data) ? parsed.data : null;
  }

  discard(userId: string, id: string): void {
    const attempt = this.current(userId, id);
    if (attempt.status !== 'in-progress') throw attemptFinished();
    this.services.attempts.discard(userId, id);
  }

  // ---- submission and results

  submit(userId: string, id: string): AttemptResult {
    const attempt = this.current(userId, id);
    if (attempt.status === 'in-progress') this.finalize(attempt);
    return this.toResult(userId, this.require(userId, id));
  }

  result(userId: string, id: string): AttemptResult {
    const attempt = this.current(userId, id);
    if (attempt.status === 'in-progress') throw attemptInProgress();
    return this.toResult(userId, attempt);
  }

  list(userId: string, filter: { examCode?: string | undefined; status?: AttemptStatus | undefined }): AttemptSummary[] {
    this.finalizeOverdue();
    return this.services.attempts.summaries(userId, filter);
  }

  /** Every read path goes through this or `current`, so an expired attempt is never seen as open. */
  finalizeOverdue(): void {
    const now = this.services.clock();
    for (const attempt of this.services.attempts.timedInProgress()) {
      if (isOverdue(attempt.deadlineAt, now)) this.finalize(attempt);
    }
  }

  private require(userId: string, id: string): AttemptRecord {
    const attempt = this.services.attempts.find(userId, id);
    if (!attempt) throw notFound('Attempt');
    return attempt;
  }

  private current(userId: string, id: string): AttemptRecord {
    const attempt = this.require(userId, id);
    if (attempt.status !== 'in-progress' || !isOverdue(attempt.deadlineAt, this.services.clock())) return attempt;
    this.finalize(attempt);
    return this.require(userId, id);
  }

  private finalize(attempt: AttemptRecord): void {
    const outcomes = new Map(
      this.services.attempts
        .items(attempt.id)
        .map((item) => [item.questionId, gradeItem(item.question.type, item.question.key, item.answer)]),
    );
    this.services.attempts.finalize(attempt.id, {
      ...submissionTime(attempt.deadlineAt, this.services.clock()),
      scorePercent: scoreOutcomes([...outcomes.values()]).scorePercent,
      outcomes,
    });
  }

  // ---- views

  /** Built field by field: nothing that reveals an answer may be added here. */
  private toSession(attempt: AttemptRecord, items: ItemRecord[]): AttemptSession {
    const options = (list: Option[]) => list.map(({ id, text }) => ({ id, text }));
    return {
      id: attempt.id,
      status: 'in-progress',
      config: attempt.config,
      certificationTitle: attempt.certificationTitle,
      startedAt: attempt.startedAt,
      deadlineAt: attempt.deadlineAt,
      serverNow: this.services.clock().toISOString(),
      total: attempt.total,
      questions: items.map(({ question: q }): SessionQuestion => ({
        id: q.id,
        type: q.type,
        stem: q.stem,
        options: options(q.options),
        ...(q.prompts ? { prompts: options(q.prompts) } : {}),
        selectCount: q.selectCount,
        groupId: q.groupId,
        domainId: q.domainId,
        objectiveId: q.objectiveId,
        difficulty: q.difficulty,
        topic: q.topic,
      })),
      groups: attempt.groups,
      items: items.map((i) => ({ questionId: i.questionId, answer: i.answer, flagged: i.flagged })),
    };
  }

  private toResult(userId: string, attempt: AttemptRecord): AttemptResult {
    const items = this.services.attempts.items(attempt.id);
    const score = scoreOutcomes(items.map((i) => i.outcome!));
    const domains = this.services.certifications.get(attempt.examCode)?.domains ?? [];

    const review = items.map((item): ReviewItem => {
      const { validation, ...question } = item.question;
      return {
        question: { ...question, validationStatus: validation.status, corrections: validation.corrections },
        answer: item.answer,
        flagged: item.flagged,
        outcome: item.outcome!,
      };
    });

    return {
      summary: this.services.attempts.summaries(userId, { id: attempt.id })[0]!,
      config: attempt.config,
      correct: score.correct,
      incorrect: score.incorrect,
      unanswered: score.unanswered,
      total: score.total,
      scorePercent: score.scorePercent,
      benchmarkPercent: BENCHMARK_PERCENT,
      passedBenchmark: score.passedBenchmark,
      timeSpentSeconds: timeSpentSeconds(attempt.startedAt, attempt.submittedAt!),
      autoSubmitted: attempt.autoSubmitted,
      byDomain: scoreAreas(
        items.map((i) => ({ id: i.question.domainId, name: i.domainName, outcome: i.outcome! })),
        domains.map((d) => d.id),
      ),
      byObjective: scoreAreas(
        items.map((i) => ({ id: i.question.objectiveId, name: i.objectiveName, outcome: i.outcome! })),
        domains.flatMap((d) => d.objectives.map((o) => o.id)),
      ),
      groups: attempt.groups,
      items: review,
    };
  }
}
