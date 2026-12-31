/** Study plans, one per user and exam, and what the reminders need. */
import type { StudyPlan } from '../../../shared/contract.js';
import { sql, type Database, type Row } from '../db/database.js';

export interface Subscription {
  userId: string;
  email: string;
  /** The UTC day of the last reminder. */
  remindedOn: string | null;
  plans: StudyPlan[];
}

const toPlan = (row: Row): StudyPlan => ({
  examCode: String(row.exam_code),
  targetDate: String(row.target_date),
  days: JSON.parse(String(row.days)) as number[],
  questionsPerDay: Number(row.questions_per_day),
  reminders: row.reminders === 1,
  timeZone: String(row.time_zone),
  createdAt: String(row.created_at),
});

export class PlanRepository {
  constructor(private readonly db: Database) {}

  /** The nearest target date first. */
  async list(userId: string): Promise<StudyPlan[]> {
    const rows = await this.db.all('SELECT * FROM study_plans WHERE user_id = ? ORDER BY target_date, exam_code', userId);
    return rows.map(toPlan);
  }

  /** A plan that is there already keeps the day it was made. */
  async save(userId: string, plan: StudyPlan): Promise<StudyPlan> {
    const row = await this.db.get(
      `INSERT INTO study_plans
         (user_id, exam_code, target_date, days, questions_per_day, reminders, time_zone, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, exam_code) DO UPDATE SET target_date = excluded.target_date, days = excluded.days,
         questions_per_day = excluded.questions_per_day, reminders = excluded.reminders, time_zone = excluded.time_zone
       RETURNING *`,
      userId,
      plan.examCode,
      plan.targetDate,
      JSON.stringify(plan.days),
      plan.questionsPerDay,
      plan.reminders ? 1 : 0,
      plan.timeZone,
      plan.createdAt,
    );
    return toPlan(row!);
  }

  async delete(userId: string, examCode: string): Promise<void> {
    await this.db.run('DELETE FROM study_plans WHERE user_id = ? AND exam_code = ?', userId, examCode);
  }

  /**
   * Who asked for reminders and has a confirmed address, those reminded longest ago first, so that a
   * full day does not leave the same people out each time. Reads only the plans that have them on.
   */
  async subscriptions(): Promise<Subscription[]> {
    const rows = await this.db.all(
      `SELECT p.*, u.email, u.reminded_on FROM study_plans p JOIN users u ON u.id = p.user_id
       WHERE p.reminders = 1 AND u.email_verified_at IS NOT NULL
       ORDER BY COALESCE(u.reminded_on, ''), u.id, p.exam_code`,
    );
    const users = new Map<string, Subscription>();
    for (const row of rows) {
      const userId = String(row.user_id);
      const user = users.get(userId) ?? {
        userId,
        email: String(row.email),
        remindedOn: row.reminded_on === null ? null : String(row.reminded_on),
        plans: [],
      };
      user.plans.push(toPlan(row));
      users.set(userId, user);
    }
    return [...users.values()];
  }

  /**
   * Marks the user as reminded on `day`, in one statement, so that of two runs only one sends. False
   * also when reminders have been turned off since they were listed.
   */
  async claimDay(userId: string, day: string): Promise<boolean> {
    const changes = await this.db.run(
      `UPDATE users SET reminded_on = ?
       WHERE id = ? AND (reminded_on IS NULL OR reminded_on < ?) AND email_verified_at IS NOT NULL
         AND EXISTS (SELECT 1 FROM study_plans WHERE user_id = users.id AND reminders = 1)`,
      day,
      userId,
      day,
    );
    return changes > 0;
  }

  /** For a claim that nothing was sent under. */
  async releaseDay(userId: string, day: string, previous: string | null): Promise<void> {
    await this.db.run('UPDATE users SET reminded_on = ? WHERE id = ? AND reminded_on = ?', previous, userId, day);
  }

  async addUnsubscribeToken(tokenHash: string, userId: string, now: string, expiresAt: string): Promise<void> {
    await this.db.batch([
      sql('DELETE FROM unsubscribe_tokens WHERE expires_at <= ?', now),
      sql('INSERT INTO unsubscribe_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)', tokenHash, userId, expiresAt),
    ]);
  }

  /** Turns every reminder of the token's user off. False when the token fits nobody. */
  async unsubscribe(tokenHash: string, now: string): Promise<boolean> {
    const row = await this.db.get(
      'SELECT user_id FROM unsubscribe_tokens WHERE token_hash = ? AND expires_at > ?',
      tokenHash,
      now,
    );
    if (!row) return false;
    await this.db.run('UPDATE study_plans SET reminders = 0 WHERE user_id = ? AND reminders = 1', String(row.user_id));
    return true;
  }
}
