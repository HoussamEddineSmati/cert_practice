import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { emailSchema } from './domain/account.js';

export const DEFAULT_PORT = 4310;

/** Where account emails are sent from; see services/mail.ts. */
export interface MailSettings {
  host: string;
  /** 465 is TLS from the start; any other port has to upgrade with STARTTLS. */
  port: number;
  user: string;
  password: string;
  from: string;
}

export interface Config {
  rootDir: string;
  contentDir: string;
  dbPath: string;
  webDist: string;
  port: number;
  host: '127.0.0.1';
  /** The origin browsers use, when set. A local server falls back to its own loopback address. */
  publicUrl: string | null;
  googleClientId: string | null;
  googleClientSecret: string | null;
  /** Lower-cased. */
  adminEmails: string[];
  /** Null when account emails are not set up. */
  mail: MailSettings | null;
  /** Why they are off although something of them is set, for the log. */
  mailProblem: string | null;
  /** Turns on error reports; see monitoring.ts. */
  sentryDsn: string | null;
  /** The launch switch: lets search engines in, where the server is public at all; see domain/seo.ts. */
  searchIndexing: boolean;
  /** Encrypts two-step secrets; without it two-step sign-in is off. */
  twoFactorKey: Buffer | null;
  /** What the reminder job has to send; without it the job's route does not exist. */
  cronSecret: string | null;
  /** Settings that are set but cannot be used, for the log. Never holds their values. */
  secretProblems: string[];
}

/** 32 bytes written in base64, as `openssl rand -base64 32` prints them. */
const KEY_TEXT = /^[A-Za-z0-9+/_-]{43}=?$/;
const MIN_CRON_SECRET = 16;

function secrets(env: NodeJS.ProcessEnv): Pick<Config, 'twoFactorKey' | 'cronSecret' | 'secretProblems'> {
  const secretProblems: string[] = [];
  const key = env.TWO_FACTOR_KEY?.trim() ?? '';
  const twoFactorKey = KEY_TEXT.test(key) ? Buffer.from(key, 'base64') : null;
  if (key && !twoFactorKey) secretProblems.push('Two-step sign-in is off: TWO_FACTOR_KEY has to be 32 bytes in base64');
  const cron = env.CRON_SECRET?.trim() ?? '';
  const cronSecret = cron.length >= MIN_CRON_SECRET ? cron : null;
  if (cron && !cronSecret) {
    secretProblems.push(`Reminders are not sent: CRON_SECRET has to be at least ${MIN_CRON_SECRET} characters`);
  }
  return { twoFactorKey, cronSecret, secretProblems };
}

/** The project root is found by marker so it works from both src/ and dist/. */
function findRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(dir, 'shared', 'contract.ts'))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('Project root not found (shared/contract.ts is missing)');
    dir = parent;
  }
  return dir;
}

/** Adds the settings in a root .env, if there is one. Variables already set win, even when empty. */
export function loadEnvFile(): void {
  const file = path.join(findRoot(), '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

function originOf(value: string | undefined): string | null {
  if (!value) return null;
  const url = URL.parse(value);
  const bare = url && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
  if (!bare || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new Error(`Invalid PUBLIC_URL: ${value} (expected an address such as https://example.com, without a path)`);
  }
  return url.origin;
}

function mailSettings(env: NodeJS.ProcessEnv): Pick<Config, 'mail' | 'mailProblem'> {
  const value = (name: string) => env[name]?.trim() ?? '';
  const off = (mailProblem: string | null) => ({ mail: null, mailProblem });
  const [user, password] = [value('MAIL_USER'), value('MAIL_PASSWORD')];
  if (!user && !password) {
    const others = ['MAIL_HOST', 'MAIL_PORT', 'MAIL_FROM'].some((name) => value(name) !== '');
    return off(others ? 'MAIL_USER and MAIL_PASSWORD are not set' : null);
  }
  if (!user || !password) return off('MAIL_USER and MAIL_PASSWORD have to be set together');
  const port = Number(value('MAIL_PORT') || 465);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return off('MAIL_PORT is not a port number');
  const from = value('MAIL_FROM') || user;
  if (!emailSchema.safeParse(from).success) return off('MAIL_FROM has to be an email address; it defaults to MAIL_USER');
  return { mail: { host: value('MAIL_HOST') || 'smtp.zoho.com', port, user, password, from }, mailProblem: null };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rootDir = findRoot();
  // Relative paths are resolved against the project root, whatever the working directory is.
  const resolve = (value: string | undefined, fallback: string) => path.resolve(rootDir, value || fallback);
  const port = Number(env.PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid PORT: ${env.PORT}`);
  return {
    rootDir,
    contentDir: resolve(env.CONTENT_DIR, 'content'),
    dbPath: env.DB_PATH === ':memory:' ? ':memory:' : resolve(env.DB_PATH, path.join('data', 'app.db')),
    webDist: path.join(rootDir, 'web', 'dist'),
    port,
    host: '127.0.0.1',
    publicUrl: originOf(env.PUBLIC_URL),
    googleClientId: env.GOOGLE_CLIENT_ID || null,
    googleClientSecret: env.GOOGLE_CLIENT_SECRET || null,
    adminEmails: (env.ADMIN_EMAILS ?? '')
      .split(',')
      .map((email) => email.trim().toLowerCase())
      .filter((email) => email !== ''),
    ...mailSettings(env),
    ...secrets(env),
    sentryDsn: env.SENTRY_DSN?.trim() || null,
    searchIndexing: env.SEARCH_INDEXING?.trim().toLowerCase() === 'on',
  };
}
