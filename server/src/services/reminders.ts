/** The daily reminder run, and the way out of it. */
import type { ReminderRun } from '../../../shared/contract.js';
import { reminderMail, type DueExam } from '../domain/mail.js';
import { doneByDate, isPlanned, localDate } from '../domain/plans.js';
import { linkInvalid } from '../errors.js';
import type { PlanRepository, Subscription } from '../repo/plans.js';
import { hashToken, newToken, secondsFrom } from './auth.js';
import type { Services } from './context.js';
import { oneClickHeaders, type Mailer } from './mail.js';

/** How long after the start a run may still begin a message; what is left waits for tomorrow. */
export const RUN_BUDGET_MS = 40_000;
/** Messages on their way at once. */
const AT_ONCE = 3;
const UNSUBSCRIBE_SECONDS = 90 * 24 * 60 * 60;
/** Further back than the start of today anywhere. */
const RECENT_MS = 48 * 60 * 60 * 1000;

export const ONE_CLICK_PATH = '/api/reminders/one-click';

export interface ReminderOptions {
  services: Pick<Services, 'attempts' | 'certifications' | 'clock'>;
  plans: PlanRepository;
  /** Null when account emails are off, and then nothing is sent. */
  mailer: Mailer | null;
  /** Whether a mail client can reach the server to unsubscribe: https, and no shared password. */
  oneClick: boolean;
}

type Result = keyof ReminderRun | 'full';

export class ReminderService {
  constructor(private readonly options: ReminderOptions) {}

  async run(): Promise<ReminderRun> {
    const counts: ReminderRun = { sent: 0, skipped: 0, failed: 0 };
    const { mailer, plans, services } = this.options;
    if (!mailer) return counts;
    const started = services.clock().getTime();
    const queue = await plans.subscriptions();
    let next = 0;
    let full = false;
    const worker = async (): Promise<void> => {
      while (next < queue.length && !full && services.clock().getTime() - started < RUN_BUDGET_MS) {
        const user = queue[next++]!;
        const result = await this.remind(mailer, user).catch(async (error: unknown): Promise<Result> => {
          await mailer.report(error);
          return 'failed';
        });
        if (result === 'full') full = true;
        counts[result === 'full' ? 'skipped' : result] += 1;
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    // Left for another day: the day's messages or the time ran out.
    counts.skipped += queue.length - next;
    return counts;
  }

  private async remind(mailer: Mailer, user: Subscription): Promise<Result> {
    const { plans, services, oneClick } = this.options;
    const now = services.clock();
    const day = now.toISOString().slice(0, 10);
    if (user.remindedOn !== null && user.remindedOn >= day) return 'skipped';
    const due = await this.due(user, now);
    if (due.length === 0) return 'skipped';

    // Claimed before anything is sent: a run beside this one finds the day taken.
    if (!(await plans.claimDay(user.userId, day))) return 'skipped';
    if ((await mailer.claim('reminder', day)) !== null) {
      await plans.releaseDay(user.userId, day, user.remindedOn);
      return 'full';
    }
    const token = newToken();
    await plans.addUnsubscribeToken(hashToken(token), user.userId, now.toISOString(), secondsFrom(now, UNSUBSCRIBE_SECONDS));
    // A message that fails is not tried again today: it may have been delivered all the same.
    await mailer.send(
      user.email,
      reminderMail(due, mailer.link('dashboard'), mailer.link('unsubscribe', token)),
      oneClick ? oneClickHeaders(mailer.address(`${ONE_CLICK_PATH}?token=${token}`)) : {},
    );
    return 'sent';
  }

  /** The plans whose goal for today, where the user is, has not been reached. */
  private async due(user: Subscription, now: Date): Promise<DueExam[]> {
    const { attempts, certifications } = this.options.services;
    const planned = user.plans.filter(
      (plan) => certifications.has(plan.examCode) && isPlanned(plan, localDate(now, plan.timeZone)),
    );
    if (planned.length === 0) return [];
    const since = new Date(now.getTime() - RECENT_MS).toISOString();
    const activity = await attempts.activity(
      user.userId,
      planned.map((plan) => plan.examCode),
      since,
    );
    return planned.flatMap((plan) => {
      const today = localDate(now, plan.timeZone);
      const own = activity.filter((a) => a.examCode === plan.examCode);
      const done = doneByDate(own, plan.timeZone, today).get(today) ?? 0;
      return done < plan.questionsPerDay ? [{ examCode: plan.examCode, done, goal: plan.questionsPerDay }] : [];
    });
  }

  async unsubscribe(token: string): Promise<void> {
    const { plans, services } = this.options;
    if (!(await plans.unsubscribe(hashToken(token), services.clock().toISOString()))) throw linkInvalid();
  }
}
