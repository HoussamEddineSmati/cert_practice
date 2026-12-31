/**
 * What administrators did. Rows are only ever added, in the transaction of the action itself, and never
 * hold a secret, a code or a token.
 */
import type { AdminAction } from '../../../shared/contract.js';
import { sql, type Database } from '../db/database.js';
import type { Clock } from '../domain/timer.js';

export interface AdminActor {
  id: string;
  /** Kept as it was at the time. */
  email: string;
}

export interface AdminLogRow {
  id: number;
  at: string;
  actor: string;
  action: AdminAction;
  target: string | null;
  details: Record<string, unknown>;
}

export class AdminLogRepository {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  async add(actor: AdminActor, action: AdminAction, target: string | null, details: Record<string, unknown> = {}): Promise<void> {
    await this.db.run(
      'INSERT INTO admin_log (at, user_id, user_email, action, target, details) VALUES (?, ?, ?, ?, ?, ?)',
      this.clock().toISOString(),
      actor.id,
      actor.email,
      action,
      target,
      JSON.stringify(details),
    );
  }

  /** Newest first. */
  async page(page: number, pageSize: number): Promise<{ rows: AdminLogRow[]; total: number }> {
    const [count, found] = await this.db.batch([
      sql('SELECT COUNT(*) AS n FROM admin_log'),
      sql(
        'SELECT id, at, user_email, action, target, details FROM admin_log ORDER BY id DESC LIMIT ? OFFSET ?',
        pageSize,
        (page - 1) * pageSize,
      ),
    ]);
    const rows = found!.rows.map(
      (r): AdminLogRow => ({
        id: Number(r.id),
        at: String(r.at),
        actor: String(r.user_email),
        action: r.action as AdminAction,
        target: r.target === null ? null : String(r.target),
        details: JSON.parse(String(r.details)) as Record<string, unknown>,
      }),
    );
    return { rows, total: Number(count!.rows[0]!.n) };
  }
}
