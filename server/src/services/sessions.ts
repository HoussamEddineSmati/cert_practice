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
  QuestionFeedback,
  QuestionGroup,
  ReviewItem,
  SessionQuestion,
} from '../../../shared/contract.js';
import {
  answerLocked,
  attemptFinished,
  attemptInProgress,
  dailyExamLimit,
  incompleteAnswer,
  invalid,
  noQuestions,
  notFound,
  notStudy,
  openExamLimit,
} from '../errors.js';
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
import { toSummary, type AttemptRecord, type AttemptStatus, type ItemRecord, type ItemSnapshot } from '../repo/attempts.js';
import { rule, secondsUntil } from '../repo/limits.js';
import type { Services } from './context.js';

const UNCLASSIFIED = 'Unclassified';

export class SessionService {
  constructor(private readonly services: Services) {}

  // ---- creation

  async create(userId: string, config: AttemptConfig): Promise<AttemptSession> {
    if (config.study && config.timeLimitMinutes !== null) {
      throw invalid('Study mode is not timed', [{ path: 'timeLimitMinutes', message: 'must be null in study mode' }]);
    }
    const certification = this.certification(config.examCode);
    this.checkFilters(certification, config);
    await this.finalizeOverdue(userId);

    const { bank, rng } = this.services;
    let candidates = await bank.eligible(config.examCode);
    if (config.mode === 'incorrect' || config.mode === 'flagged') {
      const pool = practicePools(await this.services.attempts.submittedItems(userId, config.examCode))[config.mode];
      candidates = candidates.filter((c) => pool.has(c.id));
    }
    const unfiltered = candidates;
    candidates = applyFilters(candidates, config);

    const filtered = config.domainIds.length + config.objectiveIds.length + config.difficulties.length > 0;
    let units: Candidate[][];
    if (config.mode === 'full') {
      const domains = certification.domains.filter((d) => config.domainIds.length === 0 || config.domainIds.includes(d.id));
      // Only an unfiltered full exam reproduces the real one, with its one case study.
      const groups = filtered ? [] : [...(await bank.groups())];
      const caseStudies = groups.filter(([, g]) => g.group.kind === 'case-study').map(([groupId]) => groupId);
      units = selectWeighted(withoutPartialGroups(unfiltered, candidates), domains, config.questionCount, rng, new Set(caseStudies));
    } else if (config.mode === 'custom' && !filtered) {
      units = selectWholeUnits(candidates, config.questionCount, rng);
    } else {
      units = selectIndividually(candidates, config.questionCount, rng);
    }
    return this.start(userId, certification, config, units);
  }

  async retake(userId: string, id: string, sameQuestions: boolean): Promise<AttemptSession> {
    const { attempt: original, items } = await this.withItems(userId, id);
    if (original.status === 'in-progress') throw attemptInProgress();
    if (!sameQuestions) return this.create(userId, original.config);
    // An exam whose time is up must not count as unfinished.
    if (this.services.examCaps) await this.finalizeOverdue(userId);

    const certification = this.certification(original.examCode);
    const wanted = new Set(items.map((i) => i.questionId));
    // Questions withdrawn since the original attempt are left out.
    const candidates = (await this.services.bank.eligible(original.examCode)).filter((c) => wanted.has(c.id));
    return this.start(userId, certification, original.config, toUnits(candidates));
  }

  private async start(
    userId: string,
    certification: Certification,
    config: AttemptConfig,
    units: Candidate[][],
  ): Promise<AttemptSession> {
    if (units.length === 0) throw noQuestions();
    const { bank, rng, clock } = this.services;

    const arranged = arrange(units, config.shuffleQuestions, rng);
    const stored = await bank.findMany(arranged.map((c) => c.id));
    const groups = new Map<string, QuestionGroup>();
    // A question another server has just removed from the bank is left out.
    const items = arranged.flatMap(({ id }): ItemSnapshot[] => {
      const question = stored.questions.get(id)?.question;
      if (!question) return [];
      if (question.groupId !== null) {
        const group = stored.groups.get(question.groupId)?.group;
        if (!group) return [];
        groups.set(question.groupId, group);
      }
      const presented = typeModule(question.type).present(question, { shuffleOptions: config.shuffleOptions, rng });
      const domain = certification.domains.find((d) => d.id === question.domainId);
      return [
        {
          question: { ...question, ...presented, validation: { ...question.validation, history: [] } },
          domainName: domain?.name ?? UNCLASSIFIED,
          objectiveName: domain?.objectives.find((o) => o.id === question.objectiveId)?.name ?? UNCLASSIFIED,
        },
      ];
    });
    if (items.length === 0) throw noQuestions();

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
    await this.store(userId, record, items);
    const unanswered = items.map((item) => ({
      ...item,
      questionId: item.question.id,
      answer: null,
      flagged: false,
      outcome: null,
      checkedAt: null,
    }));
    return this.toSession(record, unanswered);
  }

  /** Inserts the attempt, unless the user has started or left open too many. */
  private async store(userId: string, record: AttemptRecord, items: ItemSnapshot[]): Promise<void> {
    const { attempts, examCaps, clock } = this.services;
    if (!examCaps) {
      await attempts.insert(userId, record, items);
      return;
    }
    const now = clock().getTime();
    const daily = rule(examCaps.perDay, 'exam', userId);
    const refusal = await attempts.insert(userId, record, items, { daily, inProgress: examCaps.inProgress, now });
    if (refusal === 'in-progress') throw openExamLimit(examCaps.inProgress);
    if (refusal) throw dailyExamLimit(daily.limit, secondsUntil(refusal.fullUntil, now));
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

  async session(userId: string, id: string): Promise<AttemptSession> {
    const { attempt, items } = await this.withItems(userId, id);
    if (attempt.status !== 'in-progress') throw attemptFinished();
    return this.toSession(attempt, items);
  }

  async saveItem(userId: string, id: string, questionId: string, answer: unknown, flagged: boolean): Promise<ItemState> {
    let { item } = await this.openItem(userId, id, questionId);
    const stored = this.checkAnswer(item, answer);
    const { attempts } = this.services;
    if (item.checkedAt === null) {
      if (await attempts.saveItem(userId, id, questionId, stored, flagged)) return { questionId, answer: stored, flagged };
      // Checked or closed since it was read.
      item = await this.checkedMeanwhile(userId, id, questionId);
    }
    // A checked answer stays; the flag can still change.
    const same = stored !== null && item.answer !== null && typeModule(item.question.type).grade(item.answer, stored);
    if (!same) throw answerLocked();
    if (!(await attempts.saveFlag(userId, id, questionId, flagged))) await this.closed(userId, id);
    return { questionId, answer: item.answer, flagged };
  }

  /**
   * Study mode: saves the answer, fixes it and tells what was right. A second call tells the same again,
   * whatever it brings.
   */
  async check(userId: string, id: string, questionId: string, answer: unknown): Promise<QuestionFeedback> {
    const { attempt, item } = await this.openItem(userId, id, questionId, true);
    if (!attempt.config.study) throw notStudy();
    if (item.checkedAt !== null) return feedback(item);

    const checked = this.checkAnswer(item, answer);
    if (checked === null || !typeModule(item.question.type).isComplete(checked, item.question)) throw incompleteAnswer();
    const now = this.services.clock().toISOString();
    if (await this.services.attempts.checkItem(userId, id, questionId, checked, now)) {
      return feedback({ ...item, answer: checked, checkedAt: now });
    }
    // Another request checked it first, with an answer of its own, or closed the attempt.
    return feedback(await this.checkedMeanwhile(userId, id, questionId));
  }

  /** The item of an attempt that still takes answers. With `studyFirst` an exam is told so before anything else. */
  private async openItem(
    userId: string,
    id: string,
    questionId: string,
    studyFirst = false,
  ): Promise<{ attempt: AttemptRecord; item: ItemRecord }> {
    const { attempt, item } = await this.current(userId, id, () => this.services.attempts.loadItem(userId, id, questionId));
    if (studyFirst && !attempt.config.study) throw notStudy();
    if (attempt.status !== 'in-progress') throw attemptFinished();
    if (!item) throw notFound('Question in this attempt');
    return { attempt, item };
  }

  /** For a write that found no open, unchecked item: what is there now, if it is checked. */
  private async checkedMeanwhile(userId: string, id: string, questionId: string): Promise<ItemRecord> {
    const { item } = await this.openItem(userId, id, questionId);
    if (item.checkedAt === null) await this.closed(userId, id);
    return item;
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

  async discard(userId: string, id: string): Promise<void> {
    const { attempt } = await this.current(userId, id, async () => {
      const found = await this.services.attempts.find(userId, id);
      return found && { attempt: found };
    });
    if (attempt.status !== 'in-progress') throw attemptFinished();
    if (!(await this.services.attempts.discard(userId, id))) await this.closed(userId, id);
  }

  // ---- submission and results

  async submit(userId: string, id: string): Promise<AttemptResult> {
    await this.finalize(userId, id);
    const { attempt, items } = await this.withItems(userId, id);
    return this.toResult(attempt, items);
  }

  async result(userId: string, id: string): Promise<AttemptResult> {
    const { attempt, items } = await this.withItems(userId, id);
    if (attempt.status === 'in-progress') throw attemptInProgress();
    return this.toResult(attempt, items);
  }

  async list(
    userId: string,
    filter: { examCode?: string | undefined; status?: AttemptStatus | undefined },
  ): Promise<AttemptSummary[]> {
    await this.finalizeOverdue(userId);
    return this.services.attempts.summaries(userId, filter);
  }

  /** Every read path goes through this or `current`, so an expired attempt is never seen as open. */
  async finalizeOverdue(userId: string): Promise<void> {
    const open = await this.services.attempts.timedInProgress(userId);
    const now = this.services.clock();
    for (const attempt of open) {
      if (isOverdue(attempt.deadlineAt, now)) await this.finalize(userId, attempt.id);
    }
  }

  /** What `load` finds of the user's attempt, submitted first if its time is up. */
  private async current<T extends { attempt: AttemptRecord }>(userId: string, id: string, load: () => Promise<T | null>): Promise<T> {
    let found = await load();
    if (found && found.attempt.status === 'in-progress' && isOverdue(found.attempt.deadlineAt, this.services.clock())) {
      await this.finalize(userId, id);
      found = await load();
    }
    if (!found) throw notFound('Attempt');
    return found;
  }

  private withItems(userId: string, id: string): Promise<{ attempt: AttemptRecord; items: ItemRecord[] }> {
    return this.current(userId, id, () => this.services.attempts.load(userId, id));
  }

  /** For a write that found the attempt no longer open: another request submitted or removed it. */
  private async closed(userId: string, id: string): Promise<never> {
    throw (await this.services.attempts.find(userId, id)) ? attemptFinished() : notFound('Attempt');
  }

  /**
   * Grades and closes the attempt if it is still open. The transaction holds the write lock from the
   * reading of the answers on, so the outcomes and the score are of the same answers, written once.
   */
  private async finalize(userId: string, id: string): Promise<void> {
    const { db, attempts, clock } = this.services;
    await db.transaction(async () => {
      const found = await attempts.load(userId, id);
      if (found?.attempt.status !== 'in-progress') return;
      const outcomes = new Map(
        found.items.map((item) => [item.questionId, gradeItem(item.question.type, item.question.key, item.answer)]),
      );
      await attempts.finalize(id, {
        ...submissionTime(found.attempt.deadlineAt, clock()),
        scorePercent: scoreOutcomes([...outcomes.values()]).scorePercent,
        outcomes,
      });
    });
  }

  // ---- views

  /**
   * Built field by field: nothing that reveals an answer may be added here, save for the questions a
   * study session has checked.
   */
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
      checked: Object.fromEntries(
        attempt.config.study ? items.filter((i) => i.checkedAt !== null).map((i) => [i.questionId, feedback(i)]) : [],
      ),
    };
  }

  private toResult(attempt: AttemptRecord, items: ItemRecord[]): AttemptResult {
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
      summary: toSummary(attempt, items.filter((i) => i.answer !== null).length, items.filter((i) => i.flagged).length),
      config: attempt.config,
      correct: score.correct,
      incorrect: score.incorrect,
      unanswered: score.unanswered,
      total: score.total,
      scorePercent: score.scorePercent,
      benchmarkPercent: BENCHMARK_PERCENT,
      passedBenchmark: attempt.config.study ? null : score.passedBenchmark,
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

/** What checking a question tells. Only ever for a checked item of a study session. */
function feedback({ question, answer }: ItemRecord): QuestionFeedback {
  return {
    outcome: gradeItem(question.type, question.key, answer),
    // A checked item always has an answer, and it can no longer change.
    answer: answer!,
    key: question.key,
    explanation: question.explanation,
    optionNotes: question.optionNotes,
    references: question.references,
    corrections: question.validation.corrections,
  };
}
