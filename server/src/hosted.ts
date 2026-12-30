/**
 * The server as Vercel runs it (api/index.js): behind the shared password, with its data in Turso.
 * A missing setting stops it at once; there is no fallback to a database that would not last.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openHostedDatabase, tursoSettings } from './db/hosted.js';

export function hostedHandler(env: NodeJS.ProcessEnv = process.env) {
  const password = env.APP_PASSWORD ?? '';
  // Fail closed: without a password the whole app, admin screens included, would be public.
  if (password.length < 12) throw new Error('APP_PASSWORD must be set to at least 12 characters');
  const turso = tursoSettings(env);
  // loadConfig also reads the Google, PUBLIC_URL and ADMIN_EMAILS settings.
  const config = loadConfig(env);

  const start = async (): Promise<FastifyInstance> => {
    const app = await buildApp({ config, logger: true, password, database: () => openHostedDatabase(turso) });
    await app.ready();
    return app;
  };
  let started: Promise<FastifyInstance> | undefined;

  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    let app: FastifyInstance;
    try {
      // A failed start is forgotten, so that the next request tries again.
      app = await (started ??= start().catch((error: unknown) => {
        started = undefined;
        throw error;
      }));
    } catch (error) {
      console.error(`The server could not start: ${error instanceof Error ? error.message : 'unknown error'}`);
      response.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ error: { code: 'INTERNAL', message: 'The server is temporarily unavailable' } }));
      return;
    }
    app.server.emit('request', request, response);
  };
}
