import type { ApiError } from '../../../shared/contract.ts';

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const isApiError = (e: unknown, code?: string): e is ApiRequestError =>
  e instanceof ApiRequestError && (code === undefined || e.code === code);

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  keepalive?: boolean;
  timeoutMs?: number;
}

/** A request with no answer by then is given up and treated like a network failure. */
export const REQUEST_TIMEOUT_MS = 15_000;

/** Counts sign-ins and sign-outs, so that a late 401 from before one is not taken for news. */
let generation = 0;
export const sessionGeneration = () => generation;
export const nextSession = () => {
  generation += 1;
};

const unauthenticated = new Set<() => void>();

/** Called when the server says there is no session any more. */
export function onUnauthenticated(listener: () => void): () => void {
  unauthenticated.add(listener);
  return () => {
    unauthenticated.delete(listener);
  };
}

const stepUp = new Set<() => void>();

/** Called when an administrator's page needs a code from their authenticator first. */
export function onTwoFactorRequired(listener: () => void): () => void {
  stepUp.add(listener);
  return () => {
    stepUp.delete(listener);
  };
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const sentIn = generation;
  const { method = 'GET', body, signal, keepalive, timeoutMs = REQUEST_TIMEOUT_MS } = options;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort);

  /** The caller's abort stays an abort; everything else that stops a reply is a network error. */
  const unreachable = (error: unknown) => {
    if (signal?.aborted) return error;
    return new ApiRequestError(
      0,
      'NETWORK',
      timedOut
        ? 'The practice server did not answer in time. Check that it is running.'
        : 'The practice server could not be reached. Check that it is running.',
    );
  };

  let response: Response;
  let payload: unknown;
  try {
    try {
      response = await fetch(`/api${path}`, {
        method,
        signal: controller.signal,
        keepalive,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      throw unreachable(error);
    }

    if (response.status === 204) return undefined as T;

    try {
      payload = await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw unreachable(error);
      throw new ApiRequestError(
        response.status,
        'BAD_RESPONSE',
        'The practice server sent a reply that could not be read. Check that it is running.',
      );
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }

  if (!response.ok) {
    const error = (payload as Partial<ApiError> & { errors?: unknown }).error;
    // UNAUTHORIZED is the hosted site's own password, not our session.
    if (response.status === 401 && error?.code === 'UNAUTHENTICATED' && sentIn === generation) {
      for (const listener of [...unauthenticated]) listener();
    }
    if (response.status === 403 && error?.code === 'TWO_FACTOR_REQUIRED' && sentIn === generation) {
      for (const listener of [...stepUp]) listener();
    }
    throw new ApiRequestError(
      response.status,
      error?.code ?? 'HTTP_ERROR',
      error?.message ?? `Request failed with status ${response.status}.`,
      error?.details ?? payload,
    );
  }
  return payload as T;
}
