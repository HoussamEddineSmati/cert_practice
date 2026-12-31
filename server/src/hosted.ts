/**
 * The server as Vercel runs it (api/index.js): behind the shared password, or open to anyone in public
 * mode, with its data in Turso. A missing setting stops it at once; there is no fallback to a database
 * that would not last.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openHostedDatabase, tursoSettings } from './db/hosted.js';
import { isLoopback } from './domain/address.js';
import { createMonitor, waitUntil } from './monitoring.js';
import { securityHeaders } from './security.js';

/** How long a health check waits for a start: its caller has to hear that all is not well. */
const HEALTH_START_MS = 3000;

const isHealth = (request: IncomingMessage): boolean => /^\/api\/health(\?|$)/i.test(request.url ?? '');

/** The answer while there is no app to give one. The health check keeps its own shape. */
function unavailable(request: IncomingMessage, response: ServerResponse, sentryDsn: string | undefined): void {
  response.writeHead(503, {
    ...securityHeaders({ sentryDsn, hosted: true }),
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(
    JSON.stringify(isHealth(request) ? { ok: false } : { error: { code: 'INTERNAL', message: 'The server is temporarily unavailable' } }),
  );
}

const couldNotStart = (error: unknown): void =>
  console.error(`The server could not start: ${error instanceof Error ? error.message : 'unknown error'}`);

/** An address other people's browsers can reach safely. */
const isPublicSite = (publicUrl: string | null): boolean => {
  const url = publicUrl === null ? null : new URL(publicUrl);
  return url !== null && url.protocol === 'https:' && !isLoopback(url.hostname);
};

export function hostedHandler(env: NodeJS.ProcessEnv = process.env) {
  const password = env.APP_PASSWORD ?? '';
  // Fail closed: opening the site takes two steps, no password and PUBLIC_MODE=on. A password, when set,
  // is in force whatever PUBLIC_MODE says.
  const publicMode = password === '' && env.PUBLIC_MODE?.trim().toLowerCase() === 'on';
  if (!publicMode && password.length < 12) {
    throw new Error('APP_PASSWORD must be set to at least 12 characters (or, to open the site, unset it and set PUBLIC_MODE=on)');
  }
  const turso = tursoSettings(env);
  // loadConfig also reads the Google, mail, PUBLIC_URL, ADMIN_EMAILS and SENTRY_DSN settings.
  const config = loadConfig(env);
  if (publicMode && !isPublicSite(config.publicUrl)) {
    throw new Error('PUBLIC_MODE=on needs PUBLIC_URL: the https address of the site, not one of this computer');
  }
  const monitor = createMonitor(config.sentryDsn, env);

  const start = async (): Promise<FastifyInstance> => {
    const app = await buildApp({
      config,
      logger: true,
      hosted: true,
      ...(publicMode ? { publicMode } : { password }),
      monitor,
      database: () => openHostedDatabase(turso),
      // Instances start at any time, earlier deployments included: none of them rewrites a stored bank.
      bankUpdates: 'by-command',
    });
    await app.ready();
    return app;
  };
  let started: Promise<FastifyInstance> | undefined;
  // A failed start is forgotten, so that the next request tries again.
  const starting = (): Promise<FastifyInstance> =>
    (started ??= start().catch((error: unknown) => {
      started = undefined;
      throw error;
    }));
  const failed = async (error: unknown): Promise<void> => {
    couldNotStart(error);
    await monitor?.report(error, { kind: 'startup' });
  };

  /** The app, or nothing if it is not there in time. The start goes on, and a failure of it is still told. */
  const soon = async (app: Promise<FastifyInstance>): Promise<FastifyInstance | undefined> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => (timer = setTimeout(resolve, HEALTH_START_MS, undefined)));
    try {
      const first = await Promise.race([app, late]);
      if (!first) {
        const rest = app.then(() => undefined, failed);
        // Where the function would otherwise be paused once it has answered.
        waitUntil()?.(rest);
      }
      return first;
    } finally {
      clearTimeout(timer);
    }
  };

  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    let app: FastifyInstance | undefined;
    try {
      app = await (isHealth(request) ? soon(starting()) : starting());
    } catch (error) {
      await failed(error);
    }
    if (app) app.server.emit('request', request, response);
    else unavailable(request, response, env.SENTRY_DSN);
  };
}

/** `hostedHandler`, except that a bad setting is answered and reported instead of crashing the function. */
export function vercelHandler(env: NodeJS.ProcessEnv = process.env) {
  try {
    return hostedHandler(env);
  } catch (error) {
    couldNotStart(error);
    const monitor = createMonitor(env.SENTRY_DSN?.trim(), env);
    let reported: Promise<void> | undefined;
    return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
      await (reported ??= monitor?.report(error, { kind: 'startup' }));
      unavailable(request, response, env.SENTRY_DSN);
    };
  }
}
