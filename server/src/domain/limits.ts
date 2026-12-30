/** How much one client or account may ask for. Counted in the database; see repo/limits.ts. */

/** `limit` in a window of `seconds`, which opens with the first one counted. */
export interface Allowance {
  limit: number;
  seconds: number;
}

export interface Limits {
  /** Failed logins per email and client address; per email alone where no address is known. */
  loginPerEmail: Allowance;
  /** Failed logins per client address, over all emails. */
  loginPerAddress: Allowance;
  /** New accounts per client address: every allowance has to have room. */
  signups: Allowance[];
  /** Exams per user; null for no cap. */
  exams: { perDay: Allowance; inProgress: number } | null;
}

const QUARTER_HOUR = 15 * 60;
const HOUR = 60 * 60;
const DAY = 24 * HOUR;

export const EXAM_CAPS: NonNullable<Limits['exams']> = { perDay: { limit: 30, seconds: DAY }, inProgress: 20 };

/**
 * A local server knows no client addresses, so only the login limit per email ever applies to it.
 * A hosted one gets `EXAM_CAPS` as well.
 */
export const DEFAULT_LIMITS: Limits = {
  loginPerEmail: { limit: 10, seconds: QUARTER_HOUR },
  loginPerAddress: { limit: 50, seconds: QUARTER_HOUR },
  signups: [
    { limit: 10, seconds: HOUR },
    { limit: 30, seconds: DAY },
  ],
  exams: null,
};
