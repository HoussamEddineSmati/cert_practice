// Runs the API (port 4310) and the web dev server (port 5310) together, without extra dependencies.
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const env = { ...process.env };
if (env.PORT) env.API_TARGET ??= `http://127.0.0.1:${env.PORT}`;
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
