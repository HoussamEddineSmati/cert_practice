import { existsSync } from 'node:fs';
import type { Socket } from 'node:net';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { ApiError } from '../../shared/contract.js';
import type { Config } from './config.js';
import { formatIssue, loadContent } from './content/loader.js';
import { openDatabase } from './db/database.js';
import { systemRng, type Rng } from './domain/random.js';
import { systemClock, type Clock } from './domain/timer.js';
import { AppError } from './errors.js';
import { AttemptRepository } from './repo/attempts.js';
import { BankRepository } from './repo/bank.js';
import { apiRoutes } from './routes/api.js';
import { AdminService } from './services/admin.js';
import type { Services } from './services/context.js';
import { ProgressService } from './services/progress.js';
import { SessionService } from './services/sessions.js';

export interface AppOptions {
  config: Pick<Config, 'contentDir' | 'dbPath' | 'webDist'>;
  clock?: Clock;
  rng?: Rng;
  logger?: boolean;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const BODY_LIMIT = 64 * 1024;
const INTERNAL_MESSAGE = 'Something went wrong on the server';

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

const apiError = (code: string, message: string, details?: unknown): ApiError => ({
  error: { code, message, ...(details === undefined ? {} : { details }) },
});

const isApi = (url: string): boolean => /^\/api(\/|\?|$)/i.test(url);

/** Answers requests too broken for Node to parse, which never reach Fastify. */
function clientError(error: NodeJS.ErrnoException, socket: Socket): void {
  if (error.code === 'ECONNRESET' || !socket.writable) return void socket.destroy();
  const status =
    error.code === 'HPE_HEADER_OVERFLOW' ? '431 Request Header Fields Too Large'
    : error.code === 'ERR_HTTP_REQUEST_TIMEOUT' ? '408 Request Timeout'
    : '400 Bad Request';
  const body = JSON.stringify(apiError('VALIDATION', 'The request is not valid'));
  const headers = `Content-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close`;
  socket.end(`HTTP/1.1 ${status}\r\n${headers}\r\n\r\n${body}`);
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ? { level: 'info' } : false,
    bodyLimit: BODY_LIMIT,
    clientErrorHandler: clientError,
    // Errors raised before a route is reached, such as an undecodable URL, bypass the error handler.
    frameworkErrors: (error, _request, reply: FastifyReply) => {
      const status = error.statusCode ?? 500;
      const body = status < 500 ? apiError('VALIDATION', 'The request address is not valid') : apiError('INTERNAL', INTERNAL_MESSAGE);
      return reply.code(status).header('x-content-type-options', 'nosniff').send(body);
    },
  });

  const content = loadContent(options.config.contentDir);
  const db = openDatabase(options.config.dbPath);
  app.addHook('onClose', async () => db.close());

  const bank = new BankRepository(db);
  const imports = bank.seed(content);
  for (const issue of content.issues) app.log[issue.level === 'error' ? 'error' : 'warn'](formatIssue(issue));
  if (imports.shadowed.length > 0) {
    app.log.warn(`Content files take precedence over admin-imported question(s): ${imports.shadowed.join(', ')}`);
  }
  if (imports.kept.length > 0) {
    app.log.error(`Content entries with problems; the admin-imported question is used instead: ${imports.kept.join(', ')}`);
  }
  for (const { id, reason } of imports.heldBack) app.log.error(`Admin-imported question ${id} is held back: ${reason}`);
  app.log.info(`Loaded ${content.certifications.length} certification(s) and ${content.questions.length} question(s)`);

  const services: Services = {
    db,
    bank,
    attempts: new AttemptRepository(db),
    certifications: new Map(content.certifications.map((c) => [c.examCode, c])),
    clock: options.clock ?? systemClock,
    rng: options.rng ?? systemRng,
  };
  const sessions = new SessionService(services);

  // There are no accounts: access control is the loopback bind plus these two checks, which stop
  // other web pages (and DNS rebinding) from reaching the local server through the browser.
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    if (isApi(request.url)) reply.header('cache-control', 'no-store');
    if (!LOCAL_HOSTS.has(hostnameOf(`http://${request.headers.host ?? ''}`) ?? '')) {
      return reply.code(403).send(apiError('FORBIDDEN', 'This server only answers to localhost'));
    }
    const { origin } = request.headers;
    if (!SAFE_METHODS.has(request.method) && origin !== undefined && !LOCAL_HOSTS.has(hostnameOf(origin) ?? '')) {
      return reply.code(403).send(apiError('FORBIDDEN', 'Cross-origin requests are not allowed'));
    }
  });

  // JSON only. An empty body is accepted so that body-less POST and DELETE calls work.
  app.removeAllContentTypeParsers();
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (body === '') done(null, undefined);
    else parseJson(request, body as string, done);
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send(apiError(error.code, error.message, error.details));
    }
    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) return reply.code(status).send(apiError('VALIDATION', error.message));
    request.log.error(error);
    return reply.code(500).send(apiError('INTERNAL', INTERNAL_MESSAGE));
  });

  await app.register(apiRoutes(sessions, new ProgressService(services, sessions), new AdminService(services)), {
    prefix: '/api',
  });

  const serveWeb = existsSync(path.join(options.config.webDist, 'index.html'));
  if (serveWeb) await app.register(fastifyStatic, { root: options.config.webDist });

  app.setNotFoundHandler((request, reply) => {
    const pathname = request.url.split('?')[0]!;
    // Client-side routes get the app shell; API calls and missing files get a real 404.
    if (serveWeb && request.method === 'GET' && !isApi(pathname) && path.extname(pathname) === '') {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send(apiError('NOT_FOUND', 'Not found'));
  });

  return app;
}
