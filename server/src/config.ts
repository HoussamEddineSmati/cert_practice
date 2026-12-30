import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 4310;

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
  /** Turns on error reports; see monitoring.ts. */
  sentryDsn: string | null;
  /** The launch switch: lets search engines in, where the server is public at all; see domain/seo.ts. */
  searchIndexing: boolean;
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
    sentryDsn: env.SENTRY_DSN?.trim() || null,
    searchIndexing: env.SEARCH_INDEXING?.trim().toLowerCase() === 'on',
  };
}
