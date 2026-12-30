/**
 * What needs no account: the certifications, their practice pools and the free samples. Anyone can ask
 * for these, so the answers are kept briefly in memory and cannot use up the database's read quota.
 */
import type {
  CertificationDetail,
  CertificationSummary,
  Certification,
  PoolCell,
  SampleQuestion,
  SampleQuiz,
} from '../../../shared/contract.js';
import { canonical } from '../content/integrity.js';
import type { LoadedContent } from '../content/model.js';
import { sampleProblem } from '../content/samples.js';
import { notFound } from '../errors.js';
import type { StoredGroup, StoredQuestion } from '../repo/bank.js';
import type { Services } from './context.js';

/** How long another instance may go on showing what an administrator has since changed. */
export const PUBLIC_CACHE_MS = 60_000;

const FUNDAMENTALS_QUESTIONS = 40;
const DEFAULT_QUESTIONS = 50;
const MAX_TIME_LIMIT = 240;

export class CatalogService {
  /** Keys are built from catalog exam codes only, so requests cannot make it grow. */
  private readonly cached = new Map<string, { until: number; value: Promise<unknown> }>();

  constructor(
    private readonly services: Pick<Services, 'bank' | 'certifications' | 'clock'>,
    /** The deployed content, which the stored bank of a hosted server can be older than. */
    private readonly content: Pick<LoadedContent, 'samples' | 'questions' | 'groups'>,
  ) {}

  /** Forgets everything, after a change to the bank. */
  clear(): void {
    this.cached.clear();
  }

  certification(examCode: string): Certification {
    const certification = this.services.certifications.get(examCode);
    if (!certification) throw notFound(`Certification ${examCode}`);
    return certification;
  }

  summaries(): Promise<CertificationSummary[]> {
    return this.remember('summaries', async () => {
      const counts = await this.services.bank.eligibleCounts();
      return Promise.all(
        [...this.services.certifications.values()].map(async ({ domains, ...certification }) => ({
          ...certification,
          domains: domains.map(({ id, name, weightMin, weightMax }) => ({ id, name, weightMin, weightMax })),
          eligibleQuestions: counts.get(certification.examCode) ?? 0,
          sampleQuestions: await this.sampleCount(certification.examCode),
        })),
      );
    });
  }

  /** The detail as a visitor without an account sees it. */
  async publicDetail(examCode: string): Promise<CertificationDetail> {
    const certification = this.certification(examCode);
    return this.remember(`detail:${examCode}`, async () => (await this.detail(certification)).detail);
  }

  /** The detail read now, with nobody's progress in it, and the ids that can be practised. */
  async detail(certification: Certification): Promise<{ detail: CertificationDetail; eligibleIds: Set<string> }> {
    const { examCode } = certification;
    const [eligible, typeCounts, sampleQuestions] = await Promise.all([
      this.services.bank.eligible(examCode),
      this.services.bank.typeCounts(examCode),
      this.sampleCount(examCode),
    ]);
    const cells = new Map<string, PoolCell>();
    for (const { domainId, objectiveId, difficulty } of eligible) {
      const key = `${domainId}|${objectiveId}|${difficulty}`;
      const cell = cells.get(key) ?? { domainId, objectiveId, difficulty, count: 0 };
      cell.count += 1;
      cells.set(key, cell);
    }
    return {
      eligibleIds: new Set(eligible.map((c) => c.id)),
      detail: {
        ...certification,
        eligibleQuestions: eligible.length,
        sampleQuestions,
        pool: [...cells.values()],
        typeCounts,
        incorrectCount: 0,
        flaggedCount: 0,
        defaults: {
          questionCount: certification.level === 'Fundamentals' ? FUNDAMENTALS_QUESTIONS : DEFAULT_QUESTIONS,
          timeLimitMinutes: Math.min(certification.durationMinutes, MAX_TIME_LIMIT),
        },
      },
    };
  }

  /** Null when the exam has no sample, or nothing of it may be shown at the moment. */
  sample(examCode: string): Promise<SampleQuiz | null> {
    const entries = this.content.samples.get(examCode);
    const certification = this.services.certifications.get(examCode);
    if (!entries || !certification) return Promise.resolve(null);
    return this.remember(`sample:${examCode}`, () => this.buildSample(certification, entries));
  }

  async sampleCount(examCode: string): Promise<number> {
    return (await this.sample(examCode))?.questions.length ?? 0;
  }

  /** How many exams have a sample to show. The database is not asked while no sample is listed. */
  async sampledExams(): Promise<number> {
    const counts = await Promise.all([...this.services.certifications.keys()].map((code) => this.sampleCount(code)));
    return counts.filter((count) => count > 0).length;
  }

  private async buildSample(
    certification: Certification,
    entries: NonNullable<ReturnType<LoadedContent['samples']['get']>>,
  ): Promise<SampleQuiz | null> {
    const { examCode } = certification;
    const stored = await this.services.bank.findMany(entries.map((e) => e.id));
    // What was listed for publishing is the question as the content has it now: approved there, and shown
    // with the same text, answer and explanations. A stored one that differs, or comes with other
    // background, was not.
    const listed = new Set(entries.map((e) => e.id));
    const deployed = new Map(
      this.content.questions.flatMap(({ question, problems }) => {
        if (!listed.has(question.id)) return [];
        const own: StoredQuestion = { question, hasProblems: problems.length > 0, managedBy: 'content' };
        const published = sampleQuestion(own, question.groupId, certification);
        return published ? [[question.id, canonical(published)] as const] : [];
      }),
    );
    const background = new Map(this.content.groups.map(({ group }) => [group.id, canonical(publicGroup(group))]));
    // Groups of which a question cannot be shown; none of their questions are.
    const incomplete = new Set<string>();
    const groups = new Map<string, StoredGroup['group']>();
    const shown: SampleQuestion[] = [];

    for (const { id, groupId } of entries) {
      const group = groupId === null ? null : stored.groups.get(groupId);
      const groupServable =
        group === null ||
        (group?.managedBy === 'content' &&
          group.examCode === examCode &&
          canonical(publicGroup(group.group)) === background.get(group.group.id));
      const question = groupServable ? sampleQuestion(stored.questions.get(id), groupId, certification) : null;
      if (!question || canonical(question) !== deployed.get(id)) {
        if (groupId !== null) incomplete.add(groupId);
        continue;
      }
      if (group) groups.set(group.group.id, publicGroup(group.group));
      shown.push(question);
    }

    const questions = shown.filter((q) => q.groupId === null || !incomplete.has(q.groupId));
    if (questions.length === 0) return null;
    return {
      examCode,
      title: certification.title,
      groups: [...groups.values()].filter((g) => !incomplete.has(g.id)),
      questions,
    };
  }

  private remember<T>(key: string, load: () => Promise<T>): Promise<T> {
    const now = this.services.clock().getTime();
    const hit = this.cached.get(key);
    if (hit && now < hit.until) return hit.value as Promise<T>;
    const value: Promise<T> = load().catch((error: unknown) => {
      if (this.cached.get(key)?.value === value) this.cached.delete(key);
      throw error;
    });
    this.cached.set(key, { until: now + PUBLIC_CACHE_MS, value });
    return value;
  }
}

/** A group as the public sees it, built field by field. */
const publicGroup = ({ id, kind, title, sections }: StoredGroup['group']): StoredGroup['group'] => ({
  id,
  kind,
  title,
  sections: sections.map((s) => ({ title: s.title, body: s.body })),
});

/**
 * A stored question as the public sees it, or null when it may not be shown: it has to come from a
 * content file, pass the sample rules and be approved, admin decisions included. Built field by field,
 * so that nothing else a question holds can follow along.
 */
function sampleQuestion(
  stored: StoredQuestion | undefined,
  groupId: string | null,
  certification: Certification,
): SampleQuestion | null {
  if (!stored || stored.managedBy !== 'content' || stored.hasProblems) return null;
  const { question } = stored;
  const { key, validation } = question;
  if (sampleProblem(question, certification.examCode) || key.type !== 'choice' || question.groupId !== groupId) return null;
  if (validation.status !== 'verified' && validation.status !== 'corrected') return null;
  return {
    id: question.id,
    type: question.type,
    stem: question.stem,
    options: question.options.map((o) => ({ id: o.id, text: o.text })),
    selectCount: question.selectCount,
    groupId: question.groupId,
    topic: question.topic,
    explanation: question.explanation,
    optionNotes: { ...question.optionNotes },
    references: question.references.map((r) => ({ title: r.title, url: r.url })),
    key: { type: 'choice', optionIds: [...key.optionIds] },
    domainName: certification.domains.find((d) => d.id === question.domainId)?.name ?? '',
  };
}
