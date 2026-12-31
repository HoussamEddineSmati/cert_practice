/** A user's study plans and how far each has come. */
import type { StudyPlan, StudyPlanRequest, StudyPlanView } from '../../../shared/contract.js';
import { localDate, planProgress, yearLater } from '../domain/plans.js';
import { invalid, noQuestions, notFound } from '../errors.js';
import type { PlanRepository } from '../repo/plans.js';
import type { Services } from './context.js';
import type { SessionService } from './sessions.js';

export class PlanService {
  constructor(
    private readonly services: Services,
    private readonly sessions: SessionService,
    private readonly plans: PlanRepository,
  ) {}

  async list(userId: string): Promise<StudyPlanView[]> {
    await this.sessions.finalizeOverdue(userId);
    return this.views(userId, await this.plans.list(userId));
  }

  async save(userId: string, examCode: string, request: StudyPlanRequest): Promise<StudyPlanView> {
    const { certifications, bank, clock } = this.services;
    if (!certifications.has(examCode)) throw notFound(`Certification ${examCode}`);
    const now = clock();
    const today = localDate(now, request.timeZone);
    if (request.targetDate < today || request.targetDate > yearLater(today)) {
      throw invalid('Choose a date from today to a year from now', [{ path: 'targetDate', message: 'out of range' }]);
    }
    if (!(await bank.eligibleIds([examCode])).has(examCode)) throw noQuestions();

    await this.sessions.finalizeOverdue(userId);
    const saved = await this.plans.save(userId, { examCode, ...request, createdAt: now.toISOString() });
    return (await this.views(userId, [saved]))[0]!;
  }

  async delete(userId: string, examCode: string): Promise<void> {
    await this.plans.delete(userId, examCode);
  }

  private async views(userId: string, plans: StudyPlan[]): Promise<StudyPlanView[]> {
    if (plans.length === 0) return [];
    const { attempts, bank, certifications, clock } = this.services;
    const examCodes = plans.map((plan) => plan.examCode);
    const [activity, eligible] = await Promise.all([attempts.activity(userId, examCodes), bank.eligibleIds(examCodes)]);
    const now = clock();
    return plans.map((plan) => ({
      ...plan,
      // An exam that has left the catalog keeps its plan, so that it can be removed.
      title: certifications.get(plan.examCode)?.title ?? plan.examCode,
      ...planProgress(
        plan,
        activity.filter((a) => a.examCode === plan.examCode),
        eligible.get(plan.examCode) ?? new Set(),
        now,
      ),
    }));
  }
}
