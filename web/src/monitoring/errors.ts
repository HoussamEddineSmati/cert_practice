/**
 * Where errors go. Without error tracking this does nothing. With it, errors are held until the
 * client has been downloaded, which happens after the first render.
 */
import { ApiRequestError } from '../api/client.ts';

export type Send = (error: unknown) => void;

/** A page that fails over and over before the client arrives keeps only the first few. */
const EARLY_MAX = 10;

let active = false;
let send: Send | null = null;
let early: unknown[] = [];

/** Everyday failures that the pages already explain: refusals, aborted requests, no network. */
export function isExpected(error: unknown): boolean {
  if (error instanceof ApiRequestError) return error.status === 0 || (error.status >= 400 && error.status < 500);
  const { name, message } = (error ?? {}) as { name?: unknown; message?: unknown };
  if (name === 'AbortError') return true;
  // What Chromium, Firefox and Safari each say when fetch cannot reach anything.
  return name === 'TypeError' && /^(failed to fetch( \(.*\))?|networkerror when attempting.*|load failed)$/i.test(String(message));
}

export function captureError(error: unknown): void {
  if (!active) return;
  try {
    if (isExpected(error)) return;
    if (send) send(error);
    else if (early.length < EARLY_MAX) early.push(error);
  } catch {
    /* reporting a failure must never cause one */
  }
}

const whenIdle = (run: () => void) => {
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 3000 });
  else window.setTimeout(run, 1000);
};

/** Listens at once, loads later. Returns how to stop. */
export function startErrorTracking(load: () => Promise<Send>, later: (run: () => void) => void = whenIdle): () => void {
  active = true;
  // Without an error object there is nothing to report: "Script error." from elsewhere, resize loop notices.
  const thrown = (event: ErrorEvent) => event.error && captureError(event.error);
  const rejected = (event: PromiseRejectionEvent) => captureError(event.reason);
  window.addEventListener('error', thrown);
  window.addEventListener('unhandledrejection', rejected);
  const stop = () => {
    active = false;
    send = null;
    early = [];
    window.removeEventListener('error', thrown);
    window.removeEventListener('unhandledrejection', rejected);
  };
  later(() => {
    Promise.resolve()
      .then(load)
      .then((ready) => {
        if (!active) return;
        send = ready;
        early.splice(0).forEach(captureError);
      })
      // Blocked or not downloadable: carry on without it.
      .catch(stop);
  });
  return stop;
}
