/**
 * Error reports to Sentry, for a hosted server with SENTRY_DSN set. A report is built here field by
 * field: what went wrong and where in the code, never anything of the request but its method and route
 * pattern. The SDK is loaded when the first report is made, so it costs a cold start nothing, and no
 * failure of it reaches a request.
 */
import type { ErrorEvent } from '@sentry/core';

export interface ErrorContext {
  /** `mail`: an account email that could not be sent. */
  kind: 'request' | 'startup' | 'mail';
  method?: string;
  /** The pattern, such as /api/attempts/:id; never the address that was asked for. */
  route?: string | undefined;
}

export interface Monitor {
  /** Resolves when the request may be answered; it never rejects. */
  report(error: unknown, context: ErrorContext): Promise<void>;
}

/** How long sending may go on. */
const SEND_MS = 2000;
/** How long an answer is held for it, where Vercel offers no way to finish after answering. */
const HOLD_MS = 1000;
/** A broken deployment fails every request; these keep that from using up the quota. */
const PER_MINUTE = 10;

/** How much of a message is looked at: some of the patterns below take quadratic time. */
const SCRUB_CHARS = 2000;
/**
 * A quoted value. A quote after a letter or digit is an apostrophe and opens nothing; one before a
 * letter or digit (O'Brien) closes only if no later quote can.
 */
const QUOTED = /(?<![\p{L}\p{N}_])(?:'(?:[^']|'(?=[\p{L}\p{N}_]))*'(?![\p{L}\p{N}_])|'[^']*'|"[^"]*")/gu;
/** A quote that was opened and, the message being cut, may have been closed further on. */
const UNCLOSED = /(?<![\p{L}\p{N}_])["'][\s\S]*$/u;

/** Removes what a message can quote: addresses, emails, tokens, query strings and quoted values. */
export function scrub(text: string): string {
  const cut = text.length > SCRUB_CHARS;
  // The last word of a cut message may be half of an email or a token, which no pattern would know.
  const clean = (cut ? text.slice(0, SCRUB_CHARS).replace(/\S+$/, '[cut]') : text)
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[url]')
    .replace(/[^\s"'<>(),;:=]+@[^\s"'<>(),;:]+/g, '[email]')
    .replace(/\b(Bearer|Basic|Cookie:?)\s+\S+/gi, '$1 [redacted]')
    .replace(/\?[^\s"']+/g, '?[redacted]')
    .replace(/\b(code|state|token|password|secret|authToken|azp_\w+)=[^\s&;"']+/gi, '$1=[redacted]')
    .replace(QUOTED, '[quoted]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[ip]')
    .replace(/(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi, '[ip]')
    .replace(/(?=[\w+/=-]*\d)[\w+/=-]{24,}(?:\.[\w-]+)*/g, '[token]');
  return (cut ? clean.replace(UNCLOSED, '[quoted]') : clean).slice(0, 500);
}

/** Vercel keeps a function running for what is handed to this; @vercel/functions reads the same. */
export function waitUntil(): ((task: Promise<unknown>) => void) | undefined {
  type RequestContext = { get?(): { waitUntil?(task: Promise<unknown>): void } | undefined };
  const context = (globalThis as { [key: symbol]: RequestContext | undefined })[Symbol.for('@vercel/request-context')];
  const current = context?.get?.();
  return current?.waitUntil?.bind(current);
}

async function connect(dsn: string, env: NodeJS.ProcessEnv) {
  const { createStackParser, createTransport } = await import('@sentry/core');
  const { nodeStackLineParser, ServerRuntimeClient } = await import('@sentry/core/server');
  const parse = createStackParser(nodeStackLineParser());

  const client = new ServerRuntimeClient({
    dsn,
    environment: env.VERCEL_ENV || 'production',
    ...(env.VERCEL_GIT_COMMIT_SHA ? { release: env.VERCEL_GIT_COMMIT_SHA } : {}),
    platform: 'node',
    integrations: [],
    sendClientReports: false,
    stackParser: parse,
    transport: (options) =>
      createTransport(options, async (request) => {
        const response = await fetch(options.url, {
          method: 'POST',
          body: request.body as string,
          signal: AbortSignal.timeout(SEND_MS),
        });
        await response.arrayBuffer();
        return { statusCode: response.status };
      }),
    // Whatever the SDK added on the way does not go.
    beforeSend: ({ event_id, timestamp, platform, level, environment, release, sdk, exception, tags }) =>
      ({ type: undefined, event_id, timestamp, platform, level, environment, release, sdk, exception, tags }) as ErrorEvent,
  });
  client.init();

  return async (error: unknown, { kind, method, route }: ErrorContext): Promise<void> => {
    const known = error instanceof Error;
    // Only the frame lines: a message can run over several lines.
    const frames = known ? (error.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line)) : [];
    client.captureEvent({
      level: 'error',
      platform: 'node',
      tags: { kind, ...(method ? { method } : {}), ...(route ? { route } : {}) },
      exception: {
        values: [
          {
            type: known ? error.name : typeof error,
            value: known ? scrub(error.message) : 'Something that is not an Error was thrown',
            stacktrace: { frames: parse(frames.join('\n')) },
          },
        ],
      },
    });
    await client.flush(SEND_MS);
  };
}

export function createMonitor(dsn: string | null | undefined, env: NodeJS.ProcessEnv = process.env): Monitor | undefined {
  if (!dsn) return undefined;
  let sdk: ReturnType<typeof connect> | undefined;
  let minute = 0;
  let sent = 0;
  const failed = (error: unknown): void => {
    console.error(`Error report not sent: ${error instanceof Error ? scrub(error.message) : 'unknown error'}`);
  };

  return {
    async report(error, context) {
      try {
        const now = Math.floor(Date.now() / 60_000);
        if (now !== minute) [minute, sent] = [now, 0];
        if (++sent > PER_MINUTE) return;
        const sending = (sdk ??= connect(dsn, env)).then((send) => send(error, context)).catch(failed);
        const keepAlive = waitUntil();
        if (keepAlive) return keepAlive(sending);
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([sending, new Promise((resolve) => (timer = setTimeout(resolve, HOLD_MS)))]);
        clearTimeout(timer);
      } catch (problem) {
        failed(problem);
      }
    },
  };
}
