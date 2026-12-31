/** How much one client or account may ask for. Counted in the database; see repo/limits.ts. */

/** `limit` in a window of `seconds`, which opens with the first one counted. */
export interface Allowance {
  limit: number;
  seconds: number;
}

/**
 * The mail caps are separate counts, not one inside another, so that using one up never takes the room
 * of another. Verification mail may use `shared` alone; reset mail and password notices use their own
 * first and then `shared`.
 */
export type MailPool = 'shared' | 'reset' | 'notice' | 'reminder';

export interface Limits {
  /** Failed logins per email and client address; per email alone where no address is known. */
  loginPerEmail: Allowance;
  /** Failed logins per client address, over all emails. */
  loginPerAddress: Allowance;
  /** New accounts per client address: every allowance has to have room. */
  signups: Allowance[];
  /** Requests for a password link, per email address whether or not it has an account. */
  forgotPerEmail: Allowance;
  forgotPerAddress: Allowance[];
  /** Verification emails a signed-in user may ask for again: every allowance has to have room. */
  resendPerUser: Allowance[];
  /** Verification emails one client network may cause, by signing up and by asking again. */
  verifyPerAddress: Allowance[];
  /** Password notices per account, so that one account cannot use up the room kept for them. */
  noticePerUser: Allowance;
  /** Wrong codes of two-step sign-in, per user: every allowance has to have room. */
  twoFactorPerUser: Allowance[];
  /** Every email sent, over all accounts, so that the mail provider does not block the mailbox. */
  mail: Record<MailPool, Allowance[]>;
  /** Exams per user; null for no cap. */
  exams: { perDay: Allowance; inProgress: number } | null;
}

const QUARTER_HOUR = 15 * 60;
const HOUR = 60 * 60;
const DAY = 24 * HOUR;

export const EXAM_CAPS: NonNullable<Limits['exams']> = { perDay: { limit: 30, seconds: DAY }, inProgress: 20 };

/**
 * A local server knows no client addresses, so the limits per address never apply to it. A hosted one
 * gets `EXAM_CAPS` as well.
 *
 * Without reminders the mail caps add up to 20 an hour and 100 a day, which keeps even a burst across
 * two windows under the lowest hourly limit Zoho states (50 to 500 external messages an hour). Reminders
 * go out in one run a day and are counted by calendar day, apart from the rest: 30 of them and the 20 of
 * an hour come to that 50.
 */
export const DEFAULT_LIMITS: Limits = {
  loginPerEmail: { limit: 10, seconds: QUARTER_HOUR },
  loginPerAddress: { limit: 50, seconds: QUARTER_HOUR },
  signups: [
    { limit: 10, seconds: HOUR },
    { limit: 30, seconds: DAY },
  ],
  forgotPerEmail: { limit: 3, seconds: HOUR },
  forgotPerAddress: [
    { limit: 10, seconds: HOUR },
    { limit: 20, seconds: DAY },
  ],
  resendPerUser: [
    { limit: 3, seconds: HOUR },
    { limit: 5, seconds: DAY },
  ],
  verifyPerAddress: [
    { limit: 5, seconds: HOUR },
    { limit: 15, seconds: DAY },
  ],
  noticePerUser: { limit: 3, seconds: DAY },
  twoFactorPerUser: [
    { limit: 5, seconds: QUARTER_HOUR },
    { limit: 20, seconds: DAY },
  ],
  mail: {
    shared: [
      { limit: 10, seconds: HOUR },
      { limit: 50, seconds: DAY },
    ],
    reset: [
      { limit: 5, seconds: HOUR },
      { limit: 30, seconds: DAY },
    ],
    notice: [
      { limit: 5, seconds: HOUR },
      { limit: 20, seconds: DAY },
    ],
    reminder: [{ limit: 30, seconds: DAY }],
  },
  exams: null,
};
