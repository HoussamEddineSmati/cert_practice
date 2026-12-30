export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

/** Late saves are accepted this long after the deadline, to absorb network latency. */
export const GRACE_MS = 3000;

export function deadlineFor(startedAt: Date, timeLimitMinutes: number | null): string | null {
  return timeLimitMinutes === null ? null : new Date(startedAt.getTime() + timeLimitMinutes * 60_000).toISOString();
}

/** True once the grace period has passed: the attempt must be finalized and no longer accepts answers. */
export function isOverdue(deadlineAt: string | null, now: Date): boolean {
  return deadlineAt !== null && now.getTime() > Date.parse(deadlineAt) + GRACE_MS;
}

/** A submission at or after the deadline counts as made at the deadline. */
export function submissionTime(deadlineAt: string | null, now: Date): { submittedAt: string; autoSubmitted: boolean } {
  if (deadlineAt !== null && now.getTime() >= Date.parse(deadlineAt)) return { submittedAt: deadlineAt, autoSubmitted: true };
  return { submittedAt: now.toISOString(), autoSubmitted: false };
}
