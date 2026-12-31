import { existsSync, readFileSync } from 'node:fs';
import type { Socket } from 'node:net';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { ApiError } from '../../shared/contract.js';
import { hasPassword } from './access.js';
import { DEFAULT_PORT, type Config } from './config.js';
import { formatIssue, loadContent } from './content/loader.js';
import { openDatabase, type Database } from './db/database.js';
import { CLIENT_ADDRESS_HEADER, networkOf } from './domain/address.js';
import { DEFAULT_LIMITS, EXAM_CAPS, type Limits } from './domain/limits.js';
import { systemRng, type Rng } from './domain/random.js';
import { hasMetaRegion, indexingAllowed } from './domain/seo.js';
import { systemClock, type Clock } from './domain/timer.js';
import { AppError, RetryLater } from './errors.js';
import type { Monitor } from './monitoring.js';
import { AccountRepository, type SessionRecord, type UserRecord } from './repo/accounts.js';
import { AdminLogRepository } from './repo/admin-log.js';
import { AttemptRepository } from './repo/attempts.js';
import { BankRepository, describeImports } from './repo/bank.js';
import { LimitRepository } from './repo/limits.js';
import { PlanRepository } from './repo/plans.js';
import { TwoFactorRepository } from './repo/two-factor.js';
import { accountRoutes } from './routes/account.js';
import { apiRoutes } from './routes/api.js';
import { authRoutes, authStates } from './routes/auth.js';
import { pages } from './routes/pages.js';
import { CRON_ROUTE, ONE_CLICK_ROUTE, planRoutes } from './routes/plans.js';
import { readCookie, SESSION_COOKIE } from './routes/cookies.js';
import { AdminService } from './services/admin.js';
import { AuthService } from './services/auth.js';
import { CatalogService } from './services/catalog.js';
import type { Services } from './services/context.js';
import { CredentialService } from './services/credentials.js';
import { GoogleClient } from './services/google.js';
import { healthCheck, type HealthTiming } from './services/health.js';
import { Mailer, smtpTransport, type MailTransport } from './services/mail.js';
import { PlanService } from './services/plans.js';
import { ProgressService } from './services/progress.js';
import { ReminderService } from './services/reminders.js';
import { SessionService } from './services/sessions.js';
import { TwoFactorService } from './services/two-factor.js';
import { securityHeaders } from './security.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The signed-in user, on API requests. */
    user: UserRecord | null;
    /** The session that user came with. */
    authSession: SessionRecord | null;
  }
  interface FastifyContextConfig {
    /** API routes need a signed-in user unless they say otherwise. */
    public?: boolean;
  }
}

type OptionalConfig = Pick<
  Config,
  | 'port'
  | 'publicUrl'
  | 'googleClientId'
  | 'googleClientSecret'
  | 'adminEmails'
  | 'sentryDsn'
  | 'searchIndexing'
  | 'mail'
  | 'mailProblem'
  | 'twoFactorKey'
  | 'cronSecret'
  | 'secretProblems'
>;

export interface AppOptions {
  config: Pick<Config, 'contentDir' | 'dbPath' | 'webDist'> & Partial<OptionalConfig>;
  clock?: Clock;
  rng?: Rng;
  /** `true` logs to standard output; an object receives the log lines instead. */
  logger?: boolean | { write(line: string): void };
  /** Set only when hosted: every request then needs this password, and any host name is accepted. */
  password?: string;
  /** Says that this is the hosted server, which a password also implies. Only such a server can be indexed. */
  hosted?: boolean;
  /**
   * Opens a hosted server without a password: anyone may use it, on the host of `config.publicUrl` only.
   * A password, when given, stays in force. Without either, only localhost is served.
   */
  publicMode?: boolean;
  /** Opens a hosted database, which is then used instead of the SQLite file at `config.dbPath`. */
  database?: () => Promise<Database>;
  /**
   * Who brings a stored question bank up to date. `at-start`, the default: this server, when it starts.
   * `by-command`, which the hosted entry point sets: only `npm run check:database`. A stored bank is then
   * served as it is, with a warning if it is older than the content; only an empty one is filled.
   */
  bankUpdates?: 'at-start' | 'by-command';
  /** Used to reach Google; tests replace it. */
  fetch?: typeof fetch;
  /** Used in place of SMTP where account emails are set up; tests use it. */
  mailTransport?: MailTransport;
  /** Replaces the default limits, or some of them; tests use it. */
  limits?: Partial<Limits>;
  /** Told about unexpected errors. */
  monitor?: Monitor | undefined;
  health?: Partial<HealthTiming>;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const BODY_LIMIT = 64 * 1024;
const INTERNAL_MESSAGE = 'Something went wrong on the server';
const STALE_BANK =
  'The stored question bank differs from the deployed content and is served as it is. ' +
  'To update it, run npm run check:database from the deployed commit.';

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

/**
 * Google puts a one-time code in the callback address, and a mail client the unsubscribe token in its
 * own; the request log would otherwise keep them.
 */
const redact = (url: string): string => url.replace(/([?&](?:code|state|token)=)[^&#]*/gi, '$1[redacted]');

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
const clientError = (security: Record<string, string>) => (error: NodeJS.ErrnoException, socket: Socket): void => {
  if (error.code === 'ECONNRESET' || !socket.writable) return void socket.destroy();
  const status =
    error.code === 'HPE_HEADER_OVERFLOW' ? '431 Request Header Fields Too Large'
    : error.code === 'ERR_HTTP_REQUEST_TIMEOUT' ? '408 Request Timeout'
    : '400 Bad Request';
  const body = JSON.stringify(apiError('VALIDATION', 'The request is not valid'));
  const headers = [
    'Content-Type: application/json; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Connection: close',
    ...Object.entries(security).map(([name, value]) => `${name}: ${value}`),
  ].join('\r\n');
  socket.end(`HTTP/1.1 ${status}\r\n${headers}\r\n\r\n${body}`);
};

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { password } = options;
  const publicMode = password === undefined && options.publicMode === true;
  const hosted = publicMode || (options.hosted ?? password !== undefined);
  // The one origin a public server answers as; null for every other server.
  const site = publicMode ? (options.config.publicUrl ?? null) : null;
  if (publicMode && site === null) throw new Error('Public mode needs PUBLIC_URL');
  const index = path.join(options.config.webDist, 'index.html');
  const serveWeb = existsSync(index);
  const html = serveWeb ? readFileSync(index, 'utf8') : undefined;
  const indexing = indexingAllowed(
    options.config.searchIndexing === true,
    hosted,
    password !== undefined,
    options.config.publicUrl ?? null,
  );
  // While search engines are to stay out, every answer says so.
  const security: Record<string, string> = {
    ...securityHeaders({ html, sentryDsn: options.config.sentryDsn, hosted }),
    ...(indexing ? {} : { 'x-robots-tag': 'noindex' }),
  };

  const app = Fastify({
    logger: loggerOptions(options.logger),
    bodyLimit: BODY_LIMIT,
    clientErrorHandler: clientError(security),
    // Errors raised before a route is reached, such as an undecodable URL, bypass the error handler.
    frameworkErrors: (error, request, reply: FastifyReply) => {
      const status = error.statusCode ?? 500;
      const body = status < 500 ? apiError('VALIDATION', 'The request address is not valid') : apiError('INTERNAL', INTERNAL_MESSAGE);
      if (status >= 500) void options.monitor?.report(error, { kind: 'request', method: request.method });
      return reply.code(status).headers(security).send(body);
    },
  });

  const content = loadContent(options.config.contentDir);
  const db = options.database ? await options.database() : openDatabase(options.config.dbPath);
  let mailer: Mailer | null = null;
  app.addHook('onClose', async () => {
    await mailer?.settled();
    await db.close();
  });

  const bank = new BankRepository(db);
  const onlyIfEmpty = options.bankUpdates === 'by-command';
  const imports = await bank.seed(content, { onlyIfEmpty }).catch(async (error: unknown) => {
    await db.close();
    throw error;
  });
  for (const issue of content.issues) app.log[issue.level === 'error' ? 'error' : 'warn'](formatIssue(issue));
  // Of a bank left as it is, these would describe what an update is going to do, not what is served.
  if (!imports.stale) {
    for (const message of describeImports(imports)) app.log[message.level](message.text);
  }
  const loaded = `Loaded ${content.certifications.length} certification(s) and ${content.questions.length} question(s)`;
  const { written, moved, removed } = imports.rows;
  const update = `updated (${written} question(s) written, ${moved} moved, ${removed} removed)`;
  const kept = imports.stale ? 'left as it is' : 'already up to date';
  app.log.info(`${loaded}; the stored bank was ${imports.written ? update : kept}`);
  if (imports.stale) {
    app.log.warn(STALE_BANK);
    const warning = Object.assign(new Error(STALE_BANK), { name: 'StaleQuestionBank' });
    await options.monitor?.report(warning, { kind: 'startup' });
  }

  const services: Services = {
    db,
    bank,
    attempts: new AttemptRepository(db),
    certifications: new Map(content.certifications.map((c) => [c.examCode, c])),
    clock: options.clock ?? systemClock,
    rng: options.rng ?? systemRng,
    examCaps: null,
  };
  const limits: Limits = { ...DEFAULT_LIMITS, exams: hosted ? EXAM_CAPS : null, ...options.limits };
  services.examCaps = limits.exams;
  const sessions = new SessionService(services);
  const catalog = new CatalogService(services, content);
  const adminLog = new AdminLogRepository(db, services.clock);
  const admin = new AdminService(services, content, () => catalog.clear(), adminLog);
  for (const problem of options.config.secretProblems ?? []) app.log.warn(problem);

  const { googleClientId: clientId, googleClientSecret: clientSecret } = options.config;
  const publicUrl = options.config.publicUrl ?? (hosted ? null : `http://127.0.0.1:${options.config.port ?? DEFAULT_PORT}`);
  const accounts = new AccountRepository(db);
  const counters = new LimitRepository(db, services.clock);
  const { mail, mailProblem } = options.config;
  if (mail && publicUrl) {
    mailer = new Mailer({
      from: mail.from,
      publicUrl,
      transport: options.mailTransport ?? smtpTransport(mail),
      counters,
      caps: limits.mail,
      failed: async (error) => {
        app.log.error(error);
        await options.monitor?.report(error, { kind: 'mail' });
      },
    });
  } else if (mail || mailProblem) {
    app.log.warn(`Account emails are off: ${mailProblem ?? 'PUBLIC_URL has to be set'}`);
  }
  const auth = new AuthService({
    db,
    accounts,
    attempts: services.attempts,
    adminLog,
    clock: services.clock,
    counters,
    limits,
    adminEmails: new Set(options.config.adminEmails),
    warn: (message) => app.log.warn(message),
    firstUserIsOwner: !hosted,
    takesOverUnverified: hosted && mailer !== null,
  });
  const credentials = new CredentialService({ db, accounts, counters, limits, clock: services.clock, mailer });
  const twoFactor = new TwoFactorService({
    db,
    store: new TwoFactorRepository(db),
    adminLog,
    counters,
    limits,
    clock: services.clock,
    key: options.config.twoFactorKey ?? null,
    warn: (message) => app.log.warn(message),
  });
  const planStore = new PlanRepository(db);
  const reminders = new ReminderService({
    services,
    plans: planStore,
    mailer,
    // A shared password would stand in a mail client's way, and RFC 8058 asks for https.
    oneClick: password === undefined && publicUrl?.startsWith('https:') === true,
  });
  const cronSecret = options.config.cronSecret ?? null;
  if (hosted && mailer && cronSecret === null) app.log.info('Study reminders are not sent: CRON_SECRET is not set');
  const google =
    clientId && clientSecret && publicUrl
      ? new GoogleClient({ clientId, clientSecret, publicUrl, accounts, clock: services.clock, fetch: options.fetch ?? fetch })
      : null;
  if (!google && (clientId || clientSecret)) {
    app.log.warn('Google sign-in is off: it needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and, when hosted, PUBLIC_URL');
  }

  // Locally, the loopback bind plus the host and origin checks stop other web pages (and DNS rebinding)
  // from reaching the server through the browser; when hosted, the shared password replaces the host
  // check, and a public server answers as its public address alone. On top of any of these, everything
  // under /api that is not public needs a signed-in user.
  const onSite = (host: string | undefined): boolean => URL.parse(`https://${host ?? ''}`)?.href === `${site}/`;
  app.decorateRequest('user', null);
  app.decorateRequest('authSession', null);
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    // The matched route counts as well as the address, which can spell /api in escapes.
    const route = request.routeOptions.url ?? '';
    const api = route.startsWith('/api/') || isApi(request.url);
    reply.headers(security);
    // Crawlers may fetch some of the API to draw a page, but none of it is a page to list.
    if (api) reply.header('cache-control', 'no-store').header('x-robots-tag', 'noindex');
    // The job checks its own secret, which stands in for the password and, being asked for on the
    // deployment's own address, for the host as well. No other route does without either.
    if (route === CRON_ROUTE) return;
    if (password !== undefined) {
      // Crawlers have no password, and have to be able to read that they are not wanted.
      if (route !== '/robots.txt' && !hasPassword(request.headers.authorization, password)) {
        reply.header('www-authenticate', 'Basic realm="ChampionCert", charset="UTF-8"');
        return reply.code(401).send(apiError('UNAUTHORIZED', 'A password is required'));
      }
    } else if (site !== null) {
      // The health check is for monitors, which may reach the server by another of its names.
      if (route !== '/api/health' && !onSite(request.headers.host)) {
        const page = !api && (request.method === 'GET' || request.method === 'HEAD');
        // Only a path goes after the public address, so that nothing in it can name another host.
        if (page && request.url.startsWith('/')) {
          return reply.header('cache-control', 'no-store').redirect(new URL(`${site}${request.url}`).href, 308);
        }
        return reply.code(403).send(apiError('FORBIDDEN', 'This server does not answer at this address'));
      }
    } else if (!LOCAL_HOSTS.has(hostnameOf(`http://${request.headers.host ?? ''}`) ?? '')) {
      return reply.code(403).send(apiError('FORBIDDEN', 'This server only answers to localhost'));
    }
    const { origin } = request.headers;
    // A public server insists on the header, which every browser sends with a change.
    const sameSite =
      site !== null ? origin === site
      : origin === undefined ? true
      : password === undefined ? LOCAL_HOSTS.has(hostnameOf(origin) ?? '')
      : hostOf(origin) === request.headers.host;
    if (!SAFE_METHODS.has(request.method) && !sameSite && route !== ONE_CLICK_ROUTE) {
      return reply.code(403).send(apiError('FORBIDDEN', 'Cross-origin requests are not allowed'));
    }
    // The health check looks nobody up: it has to answer when the database does not. Nor does the free
    // sample, which is the same for everyone.
    if (!api || route === '/api/health' || route === '/api/sample/:examCode') return;
    const signedIn = await auth.signedIn(readCookie(request, SESSION_COOKIE));
    request.user = signedIn?.user ?? null;
    request.authSession = signedIn?.session ?? null;
    // Everything under /admin is guarded here, whatever a route says about itself.
    const administration = /^\/api\/admin(\/|$)/.test(route);
    if (request.routeOptions.config?.public && !administration) return;
    if (!request.user) return reply.code(401).send(apiError('UNAUTHENTICATED', 'Sign in to continue'));
    if (!administration) return;
    if (!request.user.isAdmin) return reply.code(403).send(apiError('FORBIDDEN', 'Only an administrator can do this'));
    if (!twoFactor.allows(request.user, request.authSession)) {
      return reply.code(403).send(apiError('TWO_FACTOR_REQUIRED', 'Enter a code from your authenticator app to continue'));
    }
  });

  // JSON only. An empty body is accepted so that body-less POST and DELETE calls work.
  app.removeAllContentTypeParsers();
  const parseJson = app.getDefaultJsonParser('error', 'error');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    if (body === '') done(null, undefined);
    else parseJson(request, body as string, done);
  });

  app.setErrorHandler(async (error: FastifyError, request, reply) => {
    if (error instanceof AppError) {
      if (error instanceof RetryLater) reply.header('retry-after', error.retryAfterSeconds);
      return reply.code(error.statusCode).send(apiError(error.code, error.message, error.details));
    }
    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) return reply.code(status).send(apiError('VALIDATION', error.message));
    request.log.error(error);
    await options.monitor?.report(error, { kind: 'request', method: request.method, route: request.routeOptions.url });
    return reply.code(500).send(apiError('INTERNAL', INTERNAL_MESSAGE));
  });

  const healthy = healthCheck(() => db.get('SELECT 1 AS ok'), services.clock, options.health);
  await app.register(apiRoutes(sessions, new ProgressService(services, sessions, catalog), catalog, admin, healthy), {
    prefix: '/api',
  });
  // Only behind Vercel is there a header to believe; a local server is reached directly.
  const addressOf = (request: FastifyRequest) => (hosted ? networkOf(request.headers[CLIENT_ADDRESS_HEADER]) : null);
  const secureCookies = hosted || publicUrl?.startsWith('https:') === true;
  // The job sends nothing without mail, and has no route without its secret.
  const remindersEnabled = credentials.emailEnabled && cronSecret !== null;
  const state = authStates(google !== null, credentials.emailEnabled, remindersEnabled, twoFactor);
  await app.register(authRoutes(auth, credentials, google, secureCookies, addressOf, state), { prefix: '/api/auth' });
  await app.register(accountRoutes(auth, twoFactor, state), { prefix: '/api' });
  const plans = new PlanService(services, sessions, planStore);
  await app.register(planRoutes(plans, reminders, cronSecret), { prefix: '/api' });

  if (html !== undefined && !hasMetaRegion(html)) {
    app.log.warn('index.html has no <!--meta--> region; every page is sent with its default tags');
  }
  const web = pages({
    catalog,
    html,
    publicUrl: options.config.publicUrl ?? null,
    indexing,
    failed: async (error, request) => {
      request.log.error(error);
      await options.monitor?.report(error, { kind: 'request', method: request.method });
    },
  });
  await app.register(web.routes);
  // `index: false` leaves "/" to the page routes.
  if (serveWeb) await app.register(fastifyStatic, { root: options.config.webDist, index: false });

  app.setNotFoundHandler((request, reply) => {
    const pathname = request.url.split('?')[0]!;
    // Client-side routes get the app shell; API calls and missing files get a real 404.
    const read = request.method === 'GET' || request.method === 'HEAD';
    if (serveWeb && read && !isApi(pathname) && path.extname(pathname) === '') {
      return web.send(request, reply, pathname);
    }
    return reply.code(404).send(apiError('NOT_FOUND', 'Not found'));
  });

  return app;
}
