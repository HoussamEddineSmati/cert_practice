/** What to say when the server refuses for now. */
import type { ExamLimitDetails } from '../../../shared/contract.ts';
import { isApiError } from '../api/client.ts';

const HOUR = 3600;
const DAY = 24 * HOUR;

/** Seconds to wait, only when the reply carries a sensible number of them. */
function retryAfter(details: unknown): number | null {
  const seconds = (details as { retryAfterSeconds?: unknown } | null | undefined)?.retryAfterSeconds;
  return typeof seconds === 'number' && seconds > 0 && seconds <= 7 * DAY ? seconds : null;
}

/** "Try again in about 12 minutes." Rounded up, so that it is never too early. */
export function waitText(seconds: number): string {
  if (seconds <= 10) return 'Try again in a few seconds.';
  if (seconds < 60) return 'Try again in less than a minute.';
  const minutes = Math.ceil(seconds / 60);
  if (minutes === 1) return 'Try again in about 1 minute.';
  if (minutes < 60) return `Try again in about ${minutes} minutes.`;
  const hours = Math.ceil(seconds / HOUR);
  if (hours === 1) return 'Try again in about 1 hour.';
  if (seconds <= DAY) return `Try again in about ${hours} hours.`;
  return `Try again in about ${Math.ceil(seconds / DAY)} days.`;
}

/** The server's messages may lack their last full stop, and another sentence may follow. */
const asSentence = (text: string) => (!text || /[.!?]$/.test(text) ? text : `${text}.`);

/** Whether unfinished exams are what stands in the way, rather than the day's count. */
export const blockedByUnfinished = (failure: unknown): boolean =>
  isApiError(failure, 'EXAM_LIMIT') && (failure.details as Partial<ExamLimitDetails> | null | undefined)?.reason === 'unfinished';

/** What a count of refusals was about, where it is not signing in or signing up. */
export type LimitWords = Partial<Record<'TOO_MANY_ATTEMPTS' | 'TOO_MANY_REQUESTS', string>>;

export const MAIL_LIMIT: LimitWords = { TOO_MANY_REQUESTS: 'Too many emails asked for.' };

/** The whole message for a refusal that passes with time; null for any other failure. */
export function limitMessage(failure: unknown, words: LimitWords = {}): string | null {
  if (!isApiError(failure)) return null;
  const seconds = retryAfter(failure.details);
  const wait = (fallback: string) => (seconds === null ? fallback : waitText(seconds));
  switch (failure.code) {
    case 'TOO_MANY_ATTEMPTS':
      return `${words.TOO_MANY_ATTEMPTS ?? 'Too many sign-in attempts.'} ${wait('Try again in a few minutes.')}`;
    case 'TOO_MANY_REQUESTS':
      return `${words.TOO_MANY_REQUESTS ?? 'Too many sign-ups from your network.'} ${wait('Try again later.')}`;
    case 'BUSY':
      return `The server is busy just now. ${wait('Try again in a moment.')}`;
    case 'MAIL_UNAVAILABLE':
      return `We can't send email right now. ${wait('Please try again later.')}`;
    case 'EXAM_LIMIT': {
      // With no message of its own, the client fills in the status, which says nothing to a learner.
      const said = /^Request failed with status/.test(failure.message) ? '' : failure.message.trim();
      const reason = asSentence(said) || 'You have reached a limit on starting exams.';
      // Waiting makes no room among unfinished exams, whatever number the reply carries.
      return seconds === null || blockedByUnfinished(failure) ? reason : `${reason} ${waitText(seconds)}`;
    }
    default:
      // Something in front of the server may refuse with a page or a code of its own.
      return failure.status === 429 ? `Too many requests. ${wait('Try again in a few minutes.')}` : null;
  }
}
