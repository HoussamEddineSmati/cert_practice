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

export const notFound = (what: string): AppError => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const invalid = (message: string, details?: unknown): AppError => new AppError(400, 'VALIDATION', message, details);
export const attemptFinished = (): AppError => new AppError(409, 'ATTEMPT_FINISHED', 'This attempt has already been submitted');
export const attemptInProgress = (): AppError => new AppError(409, 'ATTEMPT_IN_PROGRESS', 'This attempt is still in progress');
export const unauthenticated = (): AppError => new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue');
export const emailTaken = (): AppError => new AppError(409, 'EMAIL_TAKEN', 'An account with this email address already exists');
export const invalidCredentials = (): AppError => new AppError(401, 'INVALID_CREDENTIALS', 'The email or password is not correct');
export const tooManyAttempts = (): AppError =>
  new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many failed attempts. Try again in a few minutes');
export const noQuestions = (): AppError => new AppError(422, 'NO_QUESTIONS', 'No questions match this configuration');
