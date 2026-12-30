// Runs the API (port 4310) and the web dev server (port 5310) together, without extra dependencies.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const env = { ...process.env };
// The server reads the root .env itself; only PORT is needed here, for the proxy. As there, a real variable wins.
const envFile = fileURLToPath(new URL('../../.env', import.meta.url));
const port = env.PORT ?? (existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')).PORT : undefined);
if (port) env.API_TARGET ??= `http://127.0.0.1:${port}`;
// Browsers use the web dev server, so Google sign-in has to come back to it.
env.PUBLIC_URL ||= 'http://127.0.0.1:5310';
const windows = process.platform === 'win32';

const children = ['server', 'web'].map((folder) =>
  spawn('npm run dev', {
    cwd: fileURLToPath(new URL(`../../${folder}`, import.meta.url)),
    env,
    shell: true,
    stdio: 'inherit',
    // A process group of its own lets the whole tree be signalled outside Windows.
    detached: !windows,
  }),
);

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode !== null || child.pid === undefined) continue;
    // Only the trees started above are stopped, by their own process id.
    if (windows) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGTERM');
  }
  process.exitCode = code;
}

for (const child of children) child.on('exit', (code) => stop(code ?? 1));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
