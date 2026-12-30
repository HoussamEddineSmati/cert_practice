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
export const noQuestions = (): AppError => new AppError(422, 'NO_QUESTIONS', 'No questions match this configuration');
