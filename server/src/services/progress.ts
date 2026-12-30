/** Certification catalog views, dashboard and progress reset. */
import type { CertificationDetail, CertificationSummary, Dashboard, PoolCell } from '../../../shared/contract.js';
import { notFound } from '../errors.js';
import { buildDashboard, practicePools } from '../domain/analytics.js';
import type { Services } from './context.js';
import type { SessionService } from './sessions.js';

const FUNDAMENTALS_QUESTIONS = 40;
const DEFAULT_QUESTIONS = 50;
const MAX_TIME_LIMIT = 240;

export class ProgressService {
  constructor(
    private readonly services: Services,
    private readonly sessions: SessionService,
  ) {}

  async certifications(): Promise<CertificationSummary[]> {
    const counts = await this.services.bank.eligibleCounts();
    return [...this.services.certifications.values()].map(({ domains, ...certification }) => ({
      ...certification,
      domains: domains.map(({ id, name, weightMin, weightMax }) => ({ id, name, weightMin, weightMax })),
      eligibleQuestions: counts.get(certification.examCode) ?? 0,
    }));
  }

  async certification(userId: string, examCode: string): Promise<CertificationDetail> {
    const certification = this.services.certifications.get(examCode);
    if (!certification) throw notFound(`Certification ${examCode}`);
    await this.sessions.finalizeOverdue(userId);

    const [eligible, submitted, typeCounts] = await Promise.all([
      this.services.bank.eligible(examCode),
      this.services.attempts.submittedItems(userId, examCode),
      this.services.bank.typeCounts(examCode),
    ]);
    const cells = new Map<string, PoolCell>();
    for (const { domainId, objectiveId, difficulty } of eligible) {
      const key = `${domainId}|${objectiveId}|${difficulty}`;
      const cell = cells.get(key) ?? { domainId, objectiveId, difficulty, count: 0 };
      cell.count += 1;
      cells.set(key, cell);
    }
    const ids = new Set(eligible.map((c) => c.id));
    const pools = practicePools(submitted);
    const available = (pool: Set<string>) => [...pool].filter((id) => ids.has(id)).length;

    return {
      ...certification,
      eligibleQuestions: eligible.length,
      pool: [...cells.values()],
      typeCounts,
      incorrectCount: available(pools.incorrect),
      flaggedCount: available(pools.flagged),
      defaults: {
        questionCount: certification.level === 'Fundamentals' ? FUNDAMENTALS_QUESTIONS : DEFAULT_QUESTIONS,
        timeLimitMinutes: Math.min(certification.durationMinutes, MAX_TIME_LIMIT),
      },
    };
  }

  async dashboard(userId: string): Promise<Dashboard> {
    await this.sessions.finalizeOverdue(userId);
    const [attempts, items, eligible] = await Promise.all([
      this.services.attempts.summaries(userId),
      this.services.attempts.submittedItems(userId),
      this.services.bank.eligibleIds(),
    ]);
    const examCodes = new Set(attempts.map((a) => a.examCode));
    return buildDashboard({
      attempts,
      items,
      eligible: new Map([...examCodes].map((code) => [code, eligible.get(code) ?? new Set<string>()])),
      questionsAnswered: attempts.filter((a) => a.status === 'submitted').reduce((sum, a) => sum + a.answered, 0),
    });
  }

  async reset(userId: string, examCode: string | null): Promise<{ deletedAttempts: number }> {
    return { deletedAttempts: await this.services.attempts.reset(userId, examCode) };
  }
}
