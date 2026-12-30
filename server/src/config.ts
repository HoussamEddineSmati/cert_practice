import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Config {
  rootDir: string;
  contentDir: string;
  dbPath: string;
  webDist: string;
  port: number;
  host: '127.0.0.1';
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rootDir = findRoot();
  // Relative paths are resolved against the project root, whatever the working directory is.
  const resolve = (value: string | undefined, fallback: string) => path.resolve(rootDir, value || fallback);
  const port = Number(env.PORT || 4310);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid PORT: ${env.PORT}`);
  return {
    rootDir,
    contentDir: resolve(env.CONTENT_DIR, 'content'),
    dbPath: env.DB_PATH === ':memory:' ? ':memory:' : resolve(env.DB_PATH, path.join('data', 'app.db')),
    webDist: path.join(rootDir, 'web', 'dist'),
    port,
    host: '127.0.0.1',
  };
}
