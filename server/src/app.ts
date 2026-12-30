import { existsSync } from 'node:fs';
import type { Socket } from 'node:net';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { ApiError } from '../../shared/contract.js';
import { hasPassword } from './access.js';
import { DEFAULT_PORT, type Config } from './config.js';
import { formatIssue, loadContent } from './content/loader.js';
import { openDatabase, type Database } from './db/database.js';
import { systemRng, type Rng } from './domain/random.js';
import { systemClock, type Clock } from './domain/timer.js';
import { AppError } from './errors.js';
import { AccountRepository, type UserRecord } from './repo/accounts.js';
import { AttemptRepository } from './repo/attempts.js';
import { BankRepository } from './repo/bank.js';
import { apiRoutes } from './routes/api.js';
import { authRoutes } from './routes/auth.js';
import { readCookie, SESSION_COOKIE } from './routes/cookies.js';
import { AdminService } from './services/admin.js';
import { AuthService } from './services/auth.js';
import type { Services } from './services/context.js';
import { GoogleClient } from './services/google.js';
import { ProgressService } from './services/progress.js';
import { SessionService } from './services/sessions.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in user, on API requests. */
    user: UserRecord | null;
  }
  interface FastifyContextConfig {
    /** API routes need a signed-in user unless they say otherwise. */
    public?: boolean;
  }
}

type AccountConfig = Pick<Config, 'port' | 'publicUrl' | 'googleClientId' | 'googleClientSecret' | 'adminEmails'>;

export interface AppOptions {
  config: Pick<Config, 'contentDir' | 'dbPath' | 'webDist'> & Partial<AccountConfig>;
  clock?: Clock;
  rng?: Rng;
  /** `true` logs to standard output; an object receives the log lines instead. */
  logger?: boolean | { write(line: string): void };
  /** Set only when hosted: every request then needs this password, and any host name is accepted. */
  password?: string;
  /** Opens a hosted database, which is then used instead of the SQLite file at `config.dbPath`. */
  database?: () => Promise<Database>;
  /** Used to reach Google; tests replace it. */
  fetch?: typeof fetch;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const BODY_LIMIT = 64 * 1024;
const INTERNAL_MESSAGE = 'Something went wrong on the server';

function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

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

/** Google puts a one-time code in the callback address, which the request log would otherwise keep. */
const redact = (url: string): string => url.replace(/([?&](?:code|state)=)[^&#]*/gi, '$1[redacted]');

function loggerOptions(logger: AppOptions['logger']) {
  if (!logger) return false;
  return {
    level: 'info',
    ...(logger === true ? {} : { stream: logger }),
    serializers: {
      req: (request: FastifyRequest) => ({
        method: request.method,
        url: redact(request.url),
        host: request.host,
        remoteAddress: request.ip,
      }),
    },
  };
}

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
    logger: loggerOptions(options.logger),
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
  const db = options.database ? await options.database() : openDatabase(options.config.dbPath);
  app.addHook('onClose', () => db.close());

  const bank = new BankRepository(db);
  const imports = await bank.seed(content).catch(async (error: unknown) => {
    await db.close();
    throw error;
  });
  for (const issue of content.issues) app.log[issue.level === 'error' ? 'error' : 'warn'](formatIssue(issue));
  if (imports.shadowed.length > 0) {
    app.log.warn(`Content files take precedence over admin-imported question(s): ${imports.shadowed.join(', ')}`);
  }
  if (imports.kept.length > 0) {
    app.log.error(`Content entries with problems; the admin-imported question is used instead: ${imports.kept.join(', ')}`);
  }
  for (const { id, reason } of imports.heldBack) app.log.error(`Admin-imported question ${id} is held back: ${reason}`);
  const loaded = `Loaded ${content.certifications.length} certification(s) and ${content.questions.length} question(s)`;
  app.log.info(`${loaded}; the stored bank was ${imports.written ? 'rebuilt' : 'already up to date'}`);

  const services: Services = {
    db,
    bank,
    attempts: new AttemptRepository(db),
    certifications: new Map(content.certifications.map((c) => [c.examCode, c])),
    clock: options.clock ?? systemClock,
    rng: options.rng ?? systemRng,
  };
  const sessions = new SessionService(services);

  const { password } = options;
  const hosted = password !== undefined;
  const { googleClientId: clientId, googleClientSecret: clientSecret } = options.config;
  const publicUrl = options.config.publicUrl ?? (hosted ? null : `http://127.0.0.1:${options.config.port ?? DEFAULT_PORT}`);
  const accounts = new AccountRepository(db);
  const auth = new AuthService({
    db,
    accounts,
    attempts: services.attempts,
    clock: services.clock,
    adminEmails: new Set(options.config.adminEmails),
    firstUserIsOwner: !hosted,
  });
  const google =
    clientId && clientSecret && publicUrl
      ? new GoogleClient({ clientId, clientSecret, publicUrl, accounts, clock: services.clock, fetch: options.fetch ?? fetch })
      : null;
  if (!google && (clientId || clientSecret)) {
    app.log.warn('Google sign-in is off: it needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and, when hosted, PUBLIC_URL');
  }

  // Locally, the loopback bind plus the host and origin checks stop other web pages (and DNS rebinding)
  // from reaching the server through the browser; when hosted, the shared password replaces the host
  // check. On top of either, everything under /api that is not public needs a signed-in user.
  app.decorateRequest('user', null);
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    // The matched route counts as well as the address, which can spell /api in escapes.
    const route = request.routeOptions.url ?? '';
    const api = route.startsWith('/api/') || isApi(request.url);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    if (api) reply.header('cache-control', 'no-store');
    if (password !== undefined) {
      if (!hasPassword(request.headers.authorization, password)) {
        reply.header('www-authenticate', 'Basic realm="Azure practice", charset="UTF-8"');
        return reply.code(401).send(apiError('UNAUTHORIZED', 'A password is required'));
      }
    } else if (!LOCAL_HOSTS.has(hostnameOf(`http://${request.headers.host ?? ''}`) ?? '')) {
      return reply.code(403).send(apiError('FORBIDDEN', 'This server only answers to localhost'));
    }
    const { origin } = request.headers;
    const sameSite = (value: string): boolean =>
      password === undefined ? LOCAL_HOSTS.has(hostnameOf(value) ?? '') : hostOf(value) === request.headers.host;
    if (!SAFE_METHODS.has(request.method) && origin !== undefined && !sameSite(origin)) {
      return reply.code(403).send(apiError('FORBIDDEN', 'Cross-origin requests are not allowed'));
    }
    if (!api) return;
    request.user = await auth.userFor(readCookie(request, SESSION_COOKIE));
    if (request.routeOptions.config?.public) return;
    if (!request.user) return reply.code(401).send(apiError('UNAUTHENTICATED', 'Sign in to continue'));
    if (/^\/api\/admin(\/|$)/.test(route) && !request.user.isAdmin) {
      return reply.code(403).send(apiError('FORBIDDEN', 'Only an administrator can do this'));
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
  await app.register(authRoutes(auth, google, hosted || publicUrl?.startsWith('https:') === true), { prefix: '/api/auth' });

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
