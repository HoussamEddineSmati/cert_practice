/**
 * The Sentry client, set up to say what broke and where, and nothing about who or what they typed.
 * Only a build made with SENTRY_DSN contains it.
 */
import {
  breadcrumbsIntegration,
  BrowserClient,
  captureException,
  dedupeIntegration,
  defaultStackParser,
  getCurrentScope,
  linkedErrorsIntegration,
  makeFetchTransport,
  type Breadcrumb,
  type ErrorEvent,
} from '@sentry/browser';
import type { Send } from './errors.ts';

/** Queries and hashes carry search words, return addresses and one-time codes. */
export const scrubUrl = (url: string): string => url.replace(/[?#][\s\S]*$/, '');

/** The patterns in scrubText slow down quadratically on long text, so they are given only the start. */
const SCRUB_MAX = 2000;

/** A JSON parse error quotes its input, which may be anything typed. Found before the cut removes the end. */
function hideQuotedJson(text: string): string {
  const start = text.indexOf('"');
  const end = text.lastIndexOf(' is not valid JSON');
  return start < 0 || end < start ? text : `${text.slice(0, start)}[text]${text.slice(end)}`;
}

/** A word the cut would split is dropped whole: half an address or token would not be recognised. */
function shorten(text: string): string {
  if (text.length <= SCRUB_MAX) return text;
  let end = SCRUB_MAX;
  while (end > 0 && !/\s/.test(text.charAt(end))) end -= 1;
  return `${text.slice(0, end)} [cut]`;
}

/** A message can quote what it failed on. */
export const scrubText = (text: string): string =>
  shorten(hideQuotedJson(text))
    .replace(/((?:https?:\/\/|\/)[^\s"'()?#]*)[?#][^\s"'()]*/g, '$1')
    // No second "@" after the first: with one allowed, "a@a@a@..." takes cubic time.
    .replace(/[^\s"'<>(),;:]+@[^\s"'<>(),;:@]+\.[^\s"'<>(),;:]+/g, '[email]')
    .slice(0, 500);

/** Where the page went and what it asked for. Clicks, typing, console lines and the rest are dropped. */
export function scrubBreadcrumb({ category, data, level, timestamp, type }: Breadcrumb): Breadcrumb | null {
  const url = (value: unknown) => (typeof value === 'string' ? scrubUrl(value) : undefined);
  if (category === 'fetch') {
    return { category, level, timestamp, type, data: { method: data?.method, status_code: data?.status_code, url: url(data?.url) } };
  }
  if (category === 'navigation') return { category, timestamp, data: { from: url(data?.from), to: url(data?.to) } };
  return null;
}

export function scrubEvent(event: ErrorEvent): ErrorEvent {
  delete event.user;
  delete event.extra;
  delete event.server_name;
  event.request = { url: scrubUrl(window.location.href) };
  if (event.message) event.message = scrubText(event.message);
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = scrubText(exception.value);
    for (const frame of exception.stacktrace?.frames ?? []) {
      if (frame.filename) frame.filename = scrubUrl(frame.filename);
      delete frame.vars;
    }
  }
  return event;
}

export function connect(dsn: string, transport = makeFetchTransport): Send {
  const client = new BrowserClient({
    dsn,
    transport,
    stackParser: defaultStackParser,
    // Only these: nothing for tracing, replay, sessions, the console or the DOM.
    integrations: [
      linkedErrorsIntegration(),
      dedupeIntegration(),
      breadcrumbsIntegration({ dom: false, xhr: false, sentry: false, fetch: true, history: true }),
    ],
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    },
    sendClientReports: false,
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  });
  getCurrentScope().setClient(client);
  client.init();
  return (error) => {
    // Anything else would be sent key by key, and could be an answer or a form.
    captureException(error instanceof Error ? error : new Error(`A value that is not an Error was thrown (${typeof error})`));
  };
}
