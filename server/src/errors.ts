import type { ExamLimitDetails, RetryDetails } from '../../shared/contract.js';

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** A refusal that says when to come back, in `details` and in the Retry-After header. */
export class RetryLater extends AppError {
  constructor(
    statusCode: number,
    code: string,
    message: string,
    readonly retryAfterSeconds: number,
    /** What `details` holds besides the wait. */
    extra?: Omit<ExamLimitDetails, keyof RetryDetails>,
  ) {
    super(statusCode, code, message, { retryAfterSeconds, ...extra });
  }
}

export const notFound = (what: string): AppError => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const invalid = (message: string, details?: unknown): AppError => new AppError(400, 'VALIDATION', message, details);
export const attemptFinished = (): AppError => new AppError(409, 'ATTEMPT_FINISHED', 'This attempt has already been submitted');
export const attemptInProgress = (): AppError => new AppError(409, 'ATTEMPT_IN_PROGRESS', 'This attempt is still in progress');
export const unauthenticated = (): AppError => new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
export const emailTaken = (): AppError => new AppError(409, 'EMAIL_TAKEN', 'An account with this email address already exists');
export const invalidCredentials = (): AppError => new AppError(401, 'INVALID_CREDENTIALS', 'The email or password is not correct');
export const tooManyAttempts = (seconds: number): RetryLater =>
  new RetryLater(429, 'TOO_MANY_ATTEMPTS', 'Too many failed attempts. Try again in a few minutes', seconds);
export const tooManySignups = (seconds: number): RetryLater =>
  new RetryLater(429, 'TOO_MANY_REQUESTS', 'Too many sign-ups from your network. Try again later', seconds);
export const dailyExamLimit = (limit: number, seconds: number): RetryLater =>
  new RetryLater(429, 'EXAM_LIMIT', `You have started ${limit} exams in the last 24 hours`, seconds, { reason: 'daily' });
/** No time makes room here, only finishing or discarding one; the wait just keeps a client from hammering. */
export const openExamLimit = (limit: number): RetryLater =>
  new RetryLater(429, 'EXAM_LIMIT', `You have ${limit} unfinished exams. Submit or discard one to start another`, 60, {
    reason: 'unfinished',
  });
export const busy = (): RetryLater => new RetryLater(503, 'BUSY', 'The server is busy. Try again in a moment', 2);
export const noQuestions = (): AppError => new AppError(422, 'NO_QUESTIONS', 'No questions match this configuration');
