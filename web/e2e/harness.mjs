/**
 * The built server on a free port with a temporary database, and an installed Chrome or Edge.
 * data/app.db is never opened: DB_PATH always points into a fresh temporary folder, and the run
 * stops before any scenario if the server is not using that empty database.
 *
 * The first account made is the local owner, and so an administrator. `api()` and the browser
 * profiles share its session.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = fileURLToPath(new URL('../../', import.meta.url));
const entry = path.join(root, 'server', 'dist', 'server', 'src', 'index.js');
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

/** The password of every account made here. */
export const PASSWORD = 'e2e passphrase';

/** The browser that `launch` found. */
let channelUsed;

async function launch() {
  const channels = process.env.E2E_CHANNEL ? [process.env.E2E_CHANNEL] : ['chrome', 'msedge'];
  const failures = [];
  for (const channel of channels) {
    try {
      const browser = await chromium.launch({ channel, headless: !process.env.E2E_HEADED });
      channelUsed = channel;
      return browser;
    } catch (error) {
      failures.push(`${channel}: ${error.message.split('\n')[0]}`);
    }
  }
  throw new Error(`No installed browser could be started.\n${failures.join('\n')}`);
}

export async function start() {
  for (const file of [entry, path.join(root, 'web', 'dist', 'index.html')]) {
    if (!existsSync(file)) throw new Error(`${file} is missing. Run "npm run build" first.`);
  }
  const folder = mkdtempSync(path.join(tmpdir(), 'azp-e2e-'));
  const database = path.join(folder, 'e2e.db');
  const port = await freePort();
  const server = spawn(process.execPath, [entry], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DB_PATH: database,
      CONTENT_DIR: 'content',
      // Set but empty, so that neither the shell nor a .env file turns any of them on.
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      ADMIN_EMAILS: '',
      PUBLIC_URL: '',
      SENTRY_DSN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => (log = (log + chunk).slice(-20_000)));
  const exited = new Promise((resolve) => server.once('exit', resolve));
  // Only ever the process started here, whatever way this one ends.
  const kill = () => server.exitCode === null && server.kill();
  process.once('exit', kill);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(1));

  const base = `http://127.0.0.1:${port}`;
  let browser;
  let owner;

  const call = async (cookie, method, route, body) => {
    const response = await fetch(`${base}/api${route}`, {
      method,
      headers: {
        ...(cookie && { Cookie: `${cookie.name}=${cookie.value}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = response.status === 204 ? undefined : await response.json();
    return { status: response.status, data, setCookie: response.headers.getSetCookie() };
  };

  /** A new account with its own session: `api` speaks as it, `open({ account })` browses as it. */
  async function account(name, email = `${name.toLowerCase().replaceAll(' ', '.')}@example.test`) {
    const { status, data, setCookie } = await call(null, 'POST', '/auth/signup', { name, email, password: PASSWORD });
    if (status !== 201) throw new Error(`Sign-up of ${email} answered ${status}: ${JSON.stringify(data)}`);
    const [, key, value] = /^([^=]+)=([^;]+)/.exec(setCookie[0] ?? '') ?? [];
    if (!value) throw new Error('Sign-up set no session cookie');
    const cookie = { name: key, value };
    return { name, email, user: data.user, cookie, api: (method, route, body) => call(cookie, method, route, body) };
  }

  const profiles = [];
  const stop = async () => {
    await browser?.close().catch(() => {});
    kill();
    await exited;
    for (const made of [folder, ...profiles]) rmSync(made, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };

  try {
    const deadline = Date.now() + 30_000;
    for (;;) {
      if (server.exitCode !== null) throw new Error(`The server stopped:\n${log}`);
      const healthy = await fetch(`${base}/api/health`).then((r) => r.ok, () => false);
      if (healthy) break;
      if (Date.now() > deadline) throw new Error(`The server did not start:\n${log}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    // Attempts would be deleted by these tests: be certain this is the throwaway database.
    if (!existsSync(database)) throw new Error('The server is not using the temporary database');
    owner = await account('E2E Owner');
    // Only the first account of an empty database is an administrator.
    const { data: attempts } = await owner.api('GET', '/attempts');
    if (!owner.user.isAdmin || attempts.length) throw new Error('The server is not using an empty database');
    browser = await launch();
  } catch (error) {
    await stop();
    throw error;
  }

  const api = (method, route, body) => owner.api(method, route, body);

  /** Errors seen in any page: console errors and uncaught exceptions. */
  const errors = [];
  const watch = (page) => {
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`${page.url()} ${message.text()} ${message.location().url}`);
    });
    page.on('pageerror', (error) => errors.push(`${page.url()} ${error.stack ?? error.message}`));
  };

  const contexts = [];
  /** A separate browser profile: its own storage, locks and network switch. `account: null` is signed out. */
  async function open({ account: as = owner, ...options } = {}) {
    const context = await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 800 }, ...options });
    if (as) await context.addCookies([{ ...as.cookie, url: base, httpOnly: true, sameSite: 'Lax' }]);
    context.setDefaultTimeout(15_000);
    context.on('page', watch);
    contexts.push(context);
    const page = await context.newPage();
    return { context, page };
  }

  /** A profile whose user has blocked cookies and site data, which only a browser preference can do. */
  async function openBlocked() {
    const profile = mkdtempSync(path.join(tmpdir(), 'azp-e2e-blocked-'));
    profiles.push(profile);
    mkdirSync(path.join(profile, 'Default'));
    writeFileSync(
      path.join(profile, 'Default', 'Preferences'),
      JSON.stringify({ profile: { default_content_setting_values: { cookies: 2 } } }),
    );
    const context = await chromium.launchPersistentContext(profile, {
      channel: channelUsed,
      headless: !process.env.E2E_HEADED,
      baseURL: base,
    });
    context.setDefaultTimeout(15_000);
    context.on('page', watch);
    contexts.push(context);
    const page = await context.newPage();
    return { context, page };
  }

  async function closeAll() {
    await Promise.all(contexts.splice(0).map((context) => context.close().catch(() => {})));
  }

  return { base, browser, api, account, open, openBlocked, closeAll, errors, stop };
}
