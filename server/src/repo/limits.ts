/**
 * The counters behind the limits, in the database because a hosted app runs as several instances. A
 * row counts one thing in one window. Its key is a hash, so that no address or email is kept here.
 */
import { createHash } from 'node:crypto';
import { sql, type Database, type Statement } from '../db/database.js';
import type { Allowance } from '../domain/limits.js';
import type { Clock } from '../domain/timer.js';

/** Should someone fill the table faster than it expires, the oldest rows go. */
const MAX_ROWS = 50_000;

export interface Rule extends Allowance {
  key: string;
}

export const rule = (allowance: Allowance, ...parts: string[]): Rule => ({
  ...allowance,
  key: createHash('sha256').update(parts.join('|')).digest('hex'),
});

/** What `take` counted, so that it can be given back; `hits` is the count it brought the window to. */
export type Held = { key: string; expiresAt: number; hits: number }[];

export type Taken = { held: Held } | { retryAfterSeconds: number };

/** Sent ahead of every count, so that what it finds is live. */
export const purgeLimits = (now: number): Statement[] => [
  sql('DELETE FROM rate_limits WHERE expires_at <= ?', now),
  sql('DELETE FROM rate_limits WHERE rowid <= (SELECT MAX(rowid) FROM rate_limits) - ?', MAX_ROWS),
];

export const secondsUntil = (expiresAt: number, now: number): number => Math.max(1, Math.ceil((expiresAt - now) / 1000));

export class LimitRepository {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  /**
   * Counts one against every rule, or against none when any of them is used up. It is one statement,
   * so requests arriving together cannot pass a limit between them, and one round trip.
   */
  async take(rules: Rule[]): Promise<Taken> {
    const now = this.clock().getTime();
    const keys = rules.map((r) => r.key);
    const results = await this.db.batch([
      ...purgeLimits(now),
      sql(
        `WITH wanted (key, cap, expires) AS (VALUES ${rules.map(() => '(?, ?, ?)').join(', ')})
         INSERT INTO rate_limits (key, hits, expires_at)
         SELECT key, 1, expires FROM wanted
         WHERE NOT EXISTS (SELECT 1 FROM wanted w JOIN rate_limits r ON r.key = w.key WHERE r.hits >= w.cap)
         ON CONFLICT (key) DO UPDATE SET hits = hits + 1
         RETURNING key, hits, expires_at`,
        ...rules.flatMap((r) => [r.key, r.limit, now + r.seconds * 1000]),
      ),
      sql(`SELECT key, hits, expires_at FROM rate_limits WHERE key IN (${keys.map(() => '?').join(', ')})`, ...keys),
    ]);
    const [counted, stored] = results.slice(-2);
    if (counted!.rows.length > 0) {
      return {
        held: counted!.rows.map((r) => ({ key: String(r.key), expiresAt: Number(r.expires_at), hits: Number(r.hits) })),
      };
    }
    const full = stored!.rows.filter((row) => Number(row.hits) >= rules.find((r) => r.key === row.key)!.limit);
    return { retryAfterSeconds: secondsUntil(Math.max(...full.map((row) => Number(row.expires_at))), now) };
  }

  /**
   * Takes back what `take` counted, unless its window has passed meanwhile. A window left with nothing
   * in it goes, so that the next one opens with something that does count.
   */
  async giveBack(held: Held): Promise<void> {
    await this.db.batch(
      held.flatMap(({ key, expiresAt }) => [
        sql('UPDATE rate_limits SET hits = hits - 1 WHERE key = ? AND expires_at = ?', key, expiresAt),
        sql('DELETE FROM rate_limits WHERE key = ? AND hits <= 0', key),
      ]),
    );
  }
}
