/**
 * The built server on a free port with a temporary database, and one of three browser engines: an
 * installed Chrome or Edge (the default), or Playwright's own Firefox or WebKit build.
 * data/app.db is never opened: DB_PATH always points into a fresh temporary folder, and the run
 * stops before any scenario if the server is not using that empty database.
 *
 * The first account made is the local owner, and so an administrator. `api()` and the browser
 * profiles share its session.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';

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

/** `E2E_BROWSER=firefox`, or `node e2e/run.mjs firefox`, which needs no shell syntax. */
export const ENGINE = process.env.E2E_BROWSER || process.argv[2] || 'chrome';
const ENGINES = { chrome: chromium, firefox, webkit };
if (!Object.hasOwn(ENGINES, ENGINE)) throw new Error(`E2E_BROWSER must be chrome, firefox or webkit, not "${ENGINE}"`);
const headless = !process.env.E2E_HEADED;

/** The password of every account made here. */
export const PASSWORD = 'e2e passphrase';

/** The browser that `launch` found. */
let channelUsed;

async function launch() {
  if (ENGINE !== 'chrome') {
    return ENGINES[ENGINE].launch({ headless }).catch((error) => {
      throw new Error(`${ENGINE} could not be started; "npm run e2e:install" in web/ downloads it.\n${error.message}`);
    });
  }
  const channels = process.env.E2E_CHANNEL ? [process.env.E2E_CHANNEL] : ['chrome', 'msedge'];
  const failures = [];
  for (const channel of channels) {
    try {
      const browser = await chromium.launch({ channel, headless });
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
      // No run ever sends mail.
      MAIL_USER: '',
      MAIL_PASSWORD: '',
      CRON_SECRET: '',
      // A key of this run's own, so that two-step sign-in can be set up.
      TWO_FACTOR_KEY: randomBytes(32).toString('base64'),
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
  /** Firefox reads this preference only when it starts, so it gets a browser of its own. */
  let opaque;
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
    await opaque?.close().catch(() => {});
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
      // Firefox reports a font it stopped fetching (NS_BINDING_ABORTED) because the test left the page.
      if (/downloadable font: download failed.*status=2152398850/.test(message.text())) return;
      if (message.type() === 'error') errors.push(`${page.url()} ${message.text()} ${message.location().url}`);
    });
    page.on('pageerror', (error) => errors.push(`${page.url()} ${error.stack ?? error.message}`));
  };

  const contexts = [];
  /**
   * A separate browser profile: its own storage, locks and network switch. `account: null` is signed out.
   * `from` is a browser other than the shared one, for what only a launch option can set.
   */
  async function open({ account: as = owner, from = browser, ...options } = {}) {
    const context = await from.newContext({ baseURL: base, viewport: { width: 1280, height: 800 }, ...options });
    if (as) await context.addCookies([{ ...as.cookie, url: base, httpOnly: true, sameSite: 'Lax' }]);
    context.setDefaultTimeout(15_000);
    context.on('page', watch);
    contexts.push(context);
    const page = await context.newPage();
    return { context, page };
  }

  /**
   * A profile whose user has blocked cookies and site data, which only a browser preference can do.
   * WebKit has no such preference here, so there the session cookie of a sign-up is thrown away
   * instead: the app is left in the same position, a success with no session behind it.
   */
  async function openBlocked() {
    if (ENGINE === 'webkit') {
      const { context, page } = await open({ account: null });
      await context.route('**/api/auth/signup', async (route) => {
        const response = await route.fetch();
        await context.clearCookies();
        const { 'set-cookie': _dropped, ...headers } = response.headers();
        await route.fulfill({ response, headers });
      });
      return { context, page };
    }
    const profile = mkdtempSync(path.join(tmpdir(), 'azp-e2e-blocked-'));
    profiles.push(profile);
    let context;
    if (ENGINE === 'firefox') {
      context = await firefox.launchPersistentContext(profile, {
        firefoxUserPrefs: { 'network.cookie.cookieBehavior': 2 },
        headless,
        baseURL: base,
      });
    } else {
      mkdirSync(path.join(profile, 'Default'));
      writeFileSync(
        path.join(profile, 'Default', 'Preferences'),
        JSON.stringify({ profile: { default_content_setting_values: { cookies: 2 } } }),
      );
      context = await chromium.launchPersistentContext(profile, { channel: channelUsed, headless, baseURL: base });
    }
    context.setDefaultTimeout(15_000);
    context.on('page', watch);
    contexts.push(context);
    const page = await context.newPage();
    return { context, page };
  }

  /**
   * A profile that can be given `prefers-reduced-transparency`, with `reduce()` to turn it on and
   * `live` saying whether the page was open without it first. Null where the engine cannot report the
   * preference at all: released WebKit does not have it.
   */
  async function openReducible({ colorScheme = 'light', ...options } = {}) {
    if (ENGINE === 'webkit') return null;
    if (ENGINE === 'firefox') {
      opaque ??= await firefox.launch({
        headless,
        firefoxUserPrefs: { 'layout.css.prefers-reduced-transparency.enabled': true, 'ui.prefersReducedTransparency': 1 },
      });
      const opened = await open({ ...options, colorScheme, reducedMotion: 'reduce', from: opaque });
      return { ...opened, live: false, reduce: async () => {} };
    }
    const opened = await open({ ...options, colorScheme, reducedMotion: 'reduce' });
    const reduce = async () => {
      const cdp = await opened.context.newCDPSession(opened.page);
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [
          { name: 'prefers-color-scheme', value: colorScheme },
          { name: 'prefers-reduced-transparency', value: 'reduce' },
          { name: 'prefers-reduced-motion', value: 'reduce' },
        ],
      });
    };
    return { ...opened, live: true, reduce };
  }

  async function closeAll() {
    await Promise.all(contexts.splice(0).map((context) => context.close().catch(() => {})));
  }

  return { engine: ENGINE, base, browser, api, account, open, openBlocked, openReducible, closeAll, errors, stop };
}
