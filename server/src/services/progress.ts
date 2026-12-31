/** A user's view of a certification, dashboard and progress reset. */
import type { CertificationDetail, Dashboard } from '../../../shared/contract.js';
import { buildDashboard, practicePools } from '../domain/analytics.js';
import type { CatalogService } from './catalog.js';
import type { Services } from './context.js';
import type { SessionService } from './sessions.js';

export class ProgressService {
  constructor(
    private readonly services: Services,
    private readonly sessions: SessionService,
    private readonly catalog: CatalogService,
  ) {}

  async certification(userId: string, examCode: string): Promise<CertificationDetail> {
    const certification = this.catalog.certification(examCode);
    await this.sessions.finalizeOverdue(userId);

    const [{ detail, eligibleIds }, submitted] = await Promise.all([
      this.catalog.detail(certification),
      this.services.attempts.submittedItems(userId, examCode),
    ]);
    const pools = practicePools(submitted);
    const available = (pool: Set<string>) => [...pool].filter((id) => eligibleIds.has(id)).length;

    return { ...detail, incorrectCount: available(pools.incorrect), flaggedCount: available(pools.flagged) };
  }

  async dashboard(userId: string): Promise<Dashboard> {
    await this.sessions.finalizeOverdue(userId);
    const attempts = await this.services.attempts.summaries(userId);
    const examCodes = [...new Set(attempts.map((a) => a.examCode))];
    const [items, eligible] = await Promise.all([
      this.services.attempts.submittedItems(userId),
      this.services.bank.eligibleIds(examCodes),
    ]);
    return buildDashboard({
      attempts,
      items,
      eligible: new Map(examCodes.map((code) => [code, eligible.get(code) ?? new Set<string>()])),
      questionsAnswered: attempts.filter((a) => a.status === 'submitted').reduce((sum, a) => sum + a.answered, 0),
    });
  }

  async reset(userId: string, examCode: string | null): Promise<{ deletedAttempts: number }> {
    return { deletedAttempts: await this.services.attempts.reset(userId, examCode) };
  }
}
