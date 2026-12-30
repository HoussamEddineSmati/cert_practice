/**
 * Puts the content of a checkout into a stored question bank, as `check:database` does, unless that looks
 * like a mistake. Every refusal comes before the database is upgraded or written.
 */
import { formatIssue, loadContent } from '../content/loader.js';
import type { LoadedContent } from '../content/model.js';
import type { Database } from '../db/database.js';
import { BankRepository, type SeedReport } from '../repo/bank.js';

export interface ReleaseOptions {
  contentDir: string;
  /** Opens the database as it is, without creating or upgrading anything. It is only read. */
  openStored: () => Promise<Database>;
  /** Opens it brought up to the current schema. */
  open: () => Promise<Database>;
  /** Accepts that an exam loses every question it has from the content. */
  allowRemovals: boolean;
}

/** The caller closes `db`. */
export async function releaseBank({
  contentDir,
  openStored,
  open,
  allowRemovals,
}: ReleaseOptions): Promise<{ db: Database; content: LoadedContent; report: SeedReport }> {
  const content = loadContent(contentDir);
  // A damaged file loads as fewer questions, which would then be removed from the bank.
  const errors = content.issues.filter((issue) => issue.level === 'error');
  if (errors.length > 0) {
    throw new Error([`Nothing was written: the content has ${errors.length} error(s)`, ...errors.map(formatIssue)].join('\n'));
  }
  if (!allowRemovals) await refuseRemovals(content, openStored);

  const db = await open();
  try {
    return { db, content, report: await new BankRepository(db).seed(content, { compare: true }) };
  } catch (error) {
    await db.close();
    throw error;
  }
}

/** A missing file raises no issue, so an exam that would be left without any question is taken for one. */
async function refuseRemovals(content: LoadedContent, openStored: ReleaseOptions['openStored']): Promise<void> {
  const db = await openStored();
  let stored: Map<string, number>;
  try {
    stored = await new BankRepository(db).contentCounts();
  } finally {
    await db.close();
  }
  const remaining = new Set(content.questions.map(({ question }) => question.examCode));
  const lost = [...stored].filter(([examCode]) => !remaining.has(examCode));
  if (lost.length === 0) return;
  const exams = lost.map(([examCode, count]) => `${examCode} (${count} stored)`).join(', ');
  throw new Error(
    `Nothing was written: this would remove every content question of ${exams}. If that is intended, ` +
      `run npm run check:database --prefix server -- --allow-removals`,
  );
}
