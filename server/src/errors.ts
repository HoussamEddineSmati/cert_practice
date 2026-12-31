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
export const tooManyRequests = (seconds: number): RetryLater =>
  new RetryLater(429, 'TOO_MANY_REQUESTS', 'Too many requests. Try again later', seconds);
export const linkInvalid = (): AppError =>
  new AppError(400, 'LINK_INVALID', 'This link is not valid or has expired. Ask for a new one');
export const alreadyVerified = (): AppError => new AppError(409, 'ALREADY_VERIFIED', 'This email address is already confirmed');
export const noPassword = (): AppError =>
  new AppError(409, 'NO_PASSWORD', 'This account has no password yet. Ask for a link to set one');
export const wrongPassword = (): AppError => new AppError(401, 'INVALID_CREDENTIALS', 'The current password is not correct');
export const busy = (): RetryLater => new RetryLater(503, 'BUSY', 'The server is busy. Try again in a moment', 2);
/** The cap over all mail is reached. Only for a signed-in user: to anyone else it could tell what exists. */
export const mailUnavailable = (seconds: number): RetryLater =>
  new RetryLater(503, 'MAIL_UNAVAILABLE', 'Email cannot be sent at the moment. Try again later', seconds);
export const notStudy = (): AppError => new AppError(409, 'NOT_STUDY', 'Only a study session shows answers while it is open');
export const answerLocked = (): AppError => new AppError(409, 'ANSWER_LOCKED', 'This answer has been checked and cannot change');
export const incompleteAnswer = (): AppError => new AppError(422, 'INCOMPLETE_ANSWER', 'Complete the answer before checking it');
export const currentSession = (): AppError =>
  new AppError(409, 'CURRENT_SESSION', 'This is the session you are using. Sign out to end it');
export const forbidden = (message: string): AppError => new AppError(403, 'FORBIDDEN', message);
export const reauthRequired = (): AppError => new AppError(403, 'REAUTH_REQUIRED', 'Sign in again, then set up two-step sign-in');
export const passwordRequired = (): AppError => invalid('Enter your password', [{ path: 'password', message: 'Required' }]);
export const invalidCode = (): AppError => new AppError(401, 'INVALID_CODE', 'That code is not correct');
export const tooManyCodes = (seconds: number): RetryLater =>
  new RetryLater(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Try again later', seconds);
export const twoFactorEnabled = (): AppError => new AppError(409, 'TWO_FACTOR_ENABLED', 'Two-step sign-in is already on');
export const twoFactorNotEnabled = (): AppError => new AppError(409, 'TWO_FACTOR_NOT_ENABLED', 'Two-step sign-in is not on');
export const twoFactorNotSetUp = (): AppError => new AppError(409, 'TWO_FACTOR_NOT_SET_UP', 'Start the setup again');
export const twoFactorUnavailable = (): AppError =>
  new AppError(503, 'TWO_FACTOR_UNAVAILABLE', 'The server cannot read your authenticator secret. Use a recovery code');
export const noQuestions = (): AppError => new AppError(422, 'NO_QUESTIONS', 'No questions match this configuration');
