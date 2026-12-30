/** Limits failed logins per email address. Kept in memory, so a restart clears it. */
import type { Clock } from './timer.js';

const LIMIT = 10;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_KEYS = 10_000;

export class LoginThrottle {
  private readonly failures = new Map<string, number[]>();

  constructor(private readonly clock: Clock) {}

  /**
   * Counts an attempt as failed before the password is checked, so that parallel guesses cannot pass
   * the limit together. Returns how to take it back when the password is right, or null when blocked.
   */
  take(key: string): (() => void) | null {
    const now = this.clock().getTime();
    const recent = (this.failures.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
    // Re-inserting keeps the map in order of last use, so the first key is the one to drop.
    this.failures.delete(key);
    this.failures.set(key, recent);
    if (this.failures.size > MAX_KEYS) this.failures.delete(this.failures.keys().next().value!);
    if (recent.length >= LIMIT) return null;
    recent.push(now);
    return () => {
      // A later call replaces the array, so the one that is stored now has to be changed.
      const stored = this.failures.get(key);
      const at = stored?.lastIndexOf(now) ?? -1;
      if (at >= 0) stored!.splice(at, 1);
    };
  }
}
