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

  certifications(): CertificationSummary[] {
    const counts = this.services.bank.eligibleCounts();
    return [...this.services.certifications.values()].map(({ domains, ...certification }) => ({
      ...certification,
      domains: domains.map(({ id, name, weightMin, weightMax }) => ({ id, name, weightMin, weightMax })),
      eligibleQuestions: counts.get(certification.examCode) ?? 0,
    }));
  }

  certification(userId: string, examCode: string): CertificationDetail {
    const certification = this.services.certifications.get(examCode);
    if (!certification) throw notFound(`Certification ${examCode}`);
    this.sessions.finalizeOverdue();

    const eligible = this.services.bank.eligible(examCode);
    const cells = new Map<string, PoolCell>();
    for (const { domainId, objectiveId, difficulty } of eligible) {
      const key = `${domainId}|${objectiveId}|${difficulty}`;
      const cell = cells.get(key) ?? { domainId, objectiveId, difficulty, count: 0 };
      cell.count += 1;
      cells.set(key, cell);
    }
    const ids = new Set(eligible.map((c) => c.id));
    const pools = practicePools(this.services.attempts.submittedItems(userId, examCode));
    const available = (pool: Set<string>) => [...pool].filter((id) => ids.has(id)).length;

    return {
      ...certification,
      eligibleQuestions: eligible.length,
      pool: [...cells.values()],
      typeCounts: this.services.bank.typeCounts(examCode),
      incorrectCount: available(pools.incorrect),
      flaggedCount: available(pools.flagged),
      defaults: {
        questionCount: certification.level === 'Fundamentals' ? FUNDAMENTALS_QUESTIONS : DEFAULT_QUESTIONS,
        timeLimitMinutes: Math.min(certification.durationMinutes, MAX_TIME_LIMIT),
      },
    };
  }

  dashboard(userId: string): Dashboard {
    this.sessions.finalizeOverdue();
    const attempts = this.services.attempts.summaries(userId);
    const examCodes = new Set(attempts.map((a) => a.examCode));
    return buildDashboard({
      attempts,
      items: this.services.attempts.submittedItems(userId),
      eligible: new Map([...examCodes].map((code) => [code, new Set(this.services.bank.eligible(code).map((c) => c.id))])),
      questionsAnswered: attempts.filter((a) => a.status === 'submitted').reduce((sum, a) => sum + a.answered, 0),
    });
  }

  reset(userId: string, examCode: string | null): { deletedAttempts: number } {
    return { deletedAttempts: this.services.attempts.reset(userId, examCode) };
  }
}
