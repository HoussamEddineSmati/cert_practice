/** The launch switch, robots.txt, the sitemap and the tags of each page. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppOptions } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase, type Database } from '../src/db/database.js';
import { escapeHtml, indexingAllowed, withMeta } from '../src/domain/seo.js';
import { pages as pageRoutes } from '../src/routes/pages.js';
import { inlineScriptHashes } from '../src/security.js';
import type { CatalogService } from '../src/services/catalog.js';
import {
  certification,
  EXAM,
  generated,
  OTHER,
  removeTempDirs,
  tempDir,
  writeContent,
  writeJson,
  type Fixture,
} from './helpers.js';

const SITE = 'https://practice.example';
const PASSWORD = 'correct horse: battery';
const basic = `Basic ${Buffer.from(`me:${PASSWORD}`).toString('base64')}`;
const SCRIPT = `\n  document.documentElement.setAttribute('data-theme', 'dark');\n`;
const PAGE = [
  '<!doctype html>',
  '<head>',
  '<!--meta-->',
  '<title>Default title</title>',
  '<meta name="description" content="Default description" />',
  '<!--/meta-->',
  `<script>${SCRIPT}</script>`,
  '</head>',
  '<body><div id="root"></div></body>',
].join('\r\n');

const fixture: Fixture = {
  questions: [generated(1), generated(2), generated(3)],
  samples: { [EXAM]: ['ai-200-g001', 'ai-200-g002'] },
};

const open: FastifyInstance[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const app of open.splice(0)) await app.close();
});
afterAll(removeTempDirs);

interface Setup {
  settings?: Partial<AppOptions['config']>;
  options?: Partial<AppOptions>;
  content?: Fixture;
  page?: string;
}

async function start({ settings = {}, options = {}, content = fixture, page = PAGE }: Setup = {}) {
  const contentDir = writeContent(content);
  writeJson(contentDir, 'web/index.html', page);
  writeJson(contentDir, 'web/og.png', 'png');
  const dbPath = path.join(tempDir(), 'seo.db');
  let db!: Database;
  const app = await buildApp({
    ...options,
    database: async () => (db = openDatabase(dbPath)),
    config: { contentDir, dbPath, webDist: path.join(contentDir, 'web'), ...settings },
  });
  open.push(app);
  return { app, db };
}

/** As it will run once there is a public mode: hosted, the switch on, a public address, no password. */
const launched = (setup: Setup = {}) =>
  start({ ...setup, options: { ...setup.options, hosted: true }, settings: { searchIndexing: true, publicUrl: SITE } });

const get = (app: FastifyInstance, url: string, headers: Record<string, string> = {}) => app.inject({ url, headers });

const title = (html: string) => /<title>([^<]*)<\/title>/.exec(html)?.[1];
const content = (html: string, name: string) => new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`).exec(html)?.[1];
const canonical = (html: string) => /<link rel="canonical" href="([^"]*)"/.exec(html)?.[1];
const listed = async (app: FastifyInstance) =>
  [...(await get(app, '/sitemap.xml')).body.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);

/** RFC 9309: the longest rule that matches wins, Allow on a tie, and "$" ends the address. */
function crawlable(robots: string, url: string): boolean {
  let best = { length: 0, allowed: true };
  for (const [, kind, rule] of robots.matchAll(/^(Allow|Disallow): (\S+)$/gm)) {
    const matches = rule!.endsWith('$') ? url === rule!.slice(0, -1) : url.startsWith(rule!);
    const allowed = kind === 'Allow';
    if (matches && (rule!.length > best.length || (rule!.length === best.length && allowed))) {
      best = { length: rule!.length, allowed };
    }
  }
  return best.allowed;
}

describe('search engines are kept out', () => {
  const closed: [string, Partial<AppOptions['config']>][] = [
    ['by default', {}],
    ['without the switch, at a public address', { publicUrl: SITE }],
    ['without PUBLIC_URL', { searchIndexing: true }],
    ['on a loopback address', { searchIndexing: true, publicUrl: 'http://127.0.0.1:4310' }],
    ['on localhost', { searchIndexing: true, publicUrl: 'http://localhost:4310' }],
  ];

  const expectClosed = async (app: FastifyInstance) => {
    const robots = await get(app, '/robots.txt');
    expect(robots.statusCode).toBe(200);
    expect(robots.headers['content-type']).toMatch(/^text\/plain/);
    expect(robots.body).toBe('User-agent: *\nDisallow: /\n');
    expect((await get(app, '/sitemap.xml')).statusCode).toBe(404);
    for (const url of ['/', '/certifications', `/sample/${EXAM}`, '/login', '/og.png', '/robots.txt', '/api/certifications']) {
      expect((await get(app, url)).headers['x-robots-tag'], url).toBe('noindex');
    }
  };

  it.each(closed)('%s', async (_label, settings) => {
    await expectClosed((await start({ settings, options: { hosted: true } })).app);
  });

  it('on a local server, whatever the settings say', async () => {
    await expectClosed((await start({ settings: { searchIndexing: true, publicUrl: SITE } })).app);
  });

  it('behind the shared password, whatever the switch says; only robots.txt can be read without it', async () => {
    const { app } = await start({
      settings: { searchIndexing: true, publicUrl: SITE },
      options: { hosted: true, password: PASSWORD },
    });
    const host = 'practice.example';
    for (const method of ['GET', 'HEAD'] as const) {
      const robots = await app.inject({ method, url: '/robots.txt', headers: { host } });
      expect(robots.statusCode).toBe(200);
      expect(robots.headers['x-robots-tag']).toBe('noindex');
    }
    expect((await get(app, '/robots.txt', { host })).body).toBe('User-agent: *\nDisallow: /\n');
    for (const url of ['/', '/index.html', '/sitemap.xml', '/og.png', `/sample/${EXAM}`, `/api/sample/${EXAM}`, '/robots.txt.bak']) {
      const response = await get(app, url, { host });
      expect(response.statusCode, url).toBe(401);
      expect(response.headers['x-robots-tag'], url).toBe('noindex');
    }
    expect((await app.inject({ method: 'POST', url: '/robots.txt', headers: { host } })).statusCode).toBe(401);
    const page = await get(app, '/', { host, authorization: basic });
    expect([page.statusCode, page.headers['x-robots-tag']]).toEqual([200, 'noindex']);
    expect((await get(app, '/sitemap.xml', { host, authorization: basic })).statusCode).toBe(404);
  });

  it('unless SEARCH_INDEXING is exactly "on"', () => {
    for (const [value, expected] of [['on', true], [' ON ', true], ['', false], ['off', false], ['true', false], ['1', false]] as const) {
      expect(loadConfig({ SEARCH_INDEXING: value }).searchIndexing, value).toBe(expected);
    }
    expect(loadConfig({}).searchIndexing).toBe(false);
    expect(indexingAllowed(true, true, false, SITE)).toBe(true);
    expect(indexingAllowed(true, false, false, SITE)).toBe(false);
    expect(indexingAllowed(true, true, true, SITE)).toBe(false);
  });
});

describe('search engines are let in', () => {
  it('to the public pages, and are told where the sitemap is', async () => {
    const { app } = await launched();
    const robots = await get(app, '/robots.txt');
    expect(robots.body).toBe(
      [
        'User-agent: *',
        'Allow: /api/auth/session$',
        'Allow: /api/certifications$',
        'Allow: /api/certifications/',
        'Allow: /api/sample/',
        'Disallow: /api/',
        'Disallow: /admin',
        'Disallow: /dashboard',
        'Disallow: /history',
        'Disallow: /exam/',
        'Allow: /',
        '',
        `Sitemap: ${SITE}/sitemap.xml`,
        '',
      ].join('\n'),
    );
    for (const url of ['/', '/index.html', '/certifications', `/certifications/${EXAM}`, '/sample', `/sample/${EXAM}`, '/robots.txt', '/og.png']) {
      expect((await get(app, url)).headers['x-robots-tag'], url).toBeUndefined();
    }
  });

  it('to what the public pages fetch, and to nothing else under /api', async () => {
    const { app } = await launched();
    const robots = (await get(app, '/robots.txt')).body;
    const fetched = ['/api/auth/session', '/api/certifications', `/api/certifications/${EXAM}`, `/api/sample/${EXAM}`];
    for (const url of fetched) {
      expect(crawlable(robots, url), url).toBe(true);
      // It may be fetched to draw a page, and is never listed itself.
      const response = await get(app, url);
      expect([response.statusCode, response.headers['x-robots-tag']], url).toEqual([200, 'noindex']);
    }
    const closed = [
      '/api/', '/api/health', '/api/auth/login', '/api/auth/signup', '/api/auth/logout', '/api/auth/google/start',
      '/api/auth/google/callback?code=x', '/api/auth/sessions', '/api/certifications-private', '/api/sample',
      '/api/attempts', '/api/attempts/x/result', '/api/dashboard', '/api/progress/reset', '/api/admin/questions',
    ];
    for (const url of closed) expect(crawlable(robots, url), url).toBe(false);
  });

  it('but never to a private page, sign-in, sign-up or an address the app does not know', async () => {
    const { app } = await launched();
    const titles: Record<string, string> = {
      '/login': 'Sign in | ChampionCert',
      '/signup': 'Create account | ChampionCert',
      '/unsubscribe': 'Unsubscribe | ChampionCert',
      [`/plans/${EXAM}`]: `Study plan for ${EXAM} | ChampionCert`,
      '/plans/ai-200/?x=1': `Study plan for ${EXAM} | ChampionCert`,
    };
    const others = ['/dashboard', '/history', '/admin', '/exam/x', '/exam/x/result', '/nope', '/plans/%3Cscript%3E', '/plans'];
    for (const url of [...Object.keys(titles), ...others]) {
      const response = await get(app, url);
      expect(response.statusCode, url).toBe(200);
      expect(response.headers['x-robots-tag'], url).toBe('noindex');
      expect(canonical(response.body), url).toBeUndefined();
      expect(title(response.body), url).toBe(titles[url] ?? 'ChampionCert');
    }
  });

  it('with a sitemap of the public pages and the samples there are', async () => {
    const { app } = await launched();
    const response = await get(app, '/sitemap.xml', { host: 'localhost' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^application\/xml/);
    expect([...response.body.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1])).toEqual(
      ['/', '/certifications', `/certifications/${EXAM}`, `/certifications/${OTHER}`, '/sample', `/sample/${EXAM}`].map((p) => `${SITE}${p}`),
    );
  });

  it('but not to the sample index while there is no sample', async () => {
    const { app } = await launched({ content: { questions: fixture.questions } });
    const response = await get(app, '/sample');
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-robots-tag']).toBe('noindex');
    expect(title(response.body)).toBe('Free sample questions | ChampionCert');
    expect(canonical(response.body)).toBeUndefined();
    expect(await listed(app)).not.toContain(`${SITE}/sample`);
  });
});

describe('the tags of a page', () => {
  const pages: [string, string, string, RegExp][] = [
    ['/', 'ChampionCert | Azure certification practice exams', '/', /timed Microsoft Azure certification practice exams/],
    ['/certifications', 'Exams Library | ChampionCert', '/certifications', /Browse Microsoft Azure certifications/],
    [`/certifications/${EXAM}`, `${EXAM} practice exam | ChampionCert`, `/certifications/${EXAM}`, /Practise with 3 practice questions,/],
    ['/certifications/ai-200', `${EXAM} practice exam | ChampionCert`, `/certifications/${EXAM}`, /3 practice questions/],
    [`/certifications/${OTHER}/`, `${OTHER} practice exam | ChampionCert`, `/certifications/${OTHER}`, /no practice questions yet/],
    ['/sample', 'Free sample questions | ChampionCert', '/sample', /^Try free Microsoft Azure certification sample questions/],
    ['/Sample/?utm=x', 'Free sample questions | ChampionCert', '/sample', /sample questions/],
    [`/sample/${EXAM}`, `Free ${EXAM} sample questions | ChampionCert`, `/sample/${EXAM}`, /^2 free AI-200 sample questions with/],
    ['/sample/ai-200?utm=x', `Free ${EXAM} sample questions | ChampionCert`, `/sample/${EXAM}`, /^2 free AI-200 sample/],
    ['/certifications/AI%2D200', `${EXAM} practice exam | ChampionCert`, `/certifications/${EXAM}`, /3 practice questions/],
    ['/sample/ai%2d200', `Free ${EXAM} sample questions | ChampionCert`, `/sample/${EXAM}`, /^2 free AI-200 sample/],
  ];

  it.each(pages)('%s', async (url, expected, address, description) => {
    const { app } = await launched();
    const response = await get(app, url);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(response.headers['cache-control']).toBe('public, max-age=0');
    const html = response.body;
    expect(html).not.toContain('Default ');
    expect(html.match(/<title>/g)).toHaveLength(1);
    expect(title(html)).toBe(expected);
    expect(canonical(html)).toBe(`${SITE}${address}`);
    expect(content(html, 'og:url')).toBe(`${SITE}${address}`);
    for (const name of ['og:title', 'twitter:title']) expect(content(html, name), name).toBe(expected);
    const text = content(html, 'description')!;
    expect(text).toMatch(description);
    expect(text).toContain('not affiliated with Microsoft');
    expect(text).not.toMatch(/guarantee|pass rate|rated|rating/i);
    for (const name of ['og:description', 'twitter:description']) expect(content(html, name), name).toBe(text);
    for (const name of ['og:image', 'twitter:image']) expect(content(html, name), name).toBe(`${SITE}/og.png`);
    expect([content(html, 'og:image:width'), content(html, 'og:image:height')]).toEqual(['1200', '630']);
    expect([content(html, 'og:type'), content(html, 'twitter:card')]).toEqual(['website', 'summary_large_image']);
    // The script the policy allows is still the one in the page.
    expect(html).toContain(`<script>${SCRIPT}</script>`);
    const hash = createHash('sha256').update(SCRIPT).digest('base64');
    expect(response.headers['content-security-policy']).toContain(`script-src 'self' 'sha256-${hash}'`);
  });

  it('answers 404 with the app for an exam that does not exist, or has no sample', async () => {
    const { app } = await launched();
    for (const url of ['/certifications/NOPE-1', '/sample/NOPE-1', `/sample/${OTHER}`, '/certifications/%22%3Cscript%3E']) {
      const response = await get(app, url);
      expect(response.statusCode, url).toBe(404);
      expect(response.headers['content-type'], url).toBe('text/html; charset=utf-8');
      expect(response.headers['x-robots-tag'], url).toBe('noindex');
      expect(response.body, url).toContain('<div id="root">');
      expect(title(response.body), url).toBe('Page not found | ChampionCert');
      expect(canonical(response.body), url).toBeUndefined();
      expect(response.body, url).not.toMatch(/NOPE|%22|<script>"|"<script/);
    }
  });

  it('finds no exam in malformed percent escapes', async () => {
    const { app } = await launched();
    const malformed = ['/certifications/%zz', '/certifications/AI%', '/sample/%E0%A4%A'];
    // The router turns these away itself.
    for (const url of malformed) expect((await get(app, url)).statusCode, url).toBe(400);
    // Should one get past it, the page is simply not found. The catalog is never asked.
    const web = pageRoutes({ catalog: {} as CatalogService, html: PAGE, publicUrl: SITE, indexing: true, failed: async () => {} });
    const direct = Fastify();
    direct.get('/probe/:n', (request, reply) => web.send(request, reply, malformed[Number((request.params as { n: string }).n)]!));
    open.push(direct);
    for (const n of malformed.keys()) {
      const response = await get(direct, `/probe/${n}`);
      expect(response.statusCode, malformed[n]).toBe(404);
      expect(title(response.body), malformed[n]).toBe('Page not found | ChampionCert');
    }
  });

  it('takes nothing from the request, the Host header included', async () => {
    const { app } = await start({ settings: { publicUrl: SITE }, options: { password: PASSWORD } });
    const headers = { host: 'evil.example', authorization: basic, 'x-forwarded-host': 'evil.example' };
    for (const url of ['/', `/certifications/${EXAM}?q=evil`, `/sample/${EXAM}`, '/evil', '/certifications/evil']) {
      const response = await get(app, url, headers);
      expect(response.body, url).not.toContain('evil');
    }
    expect(canonical((await get(app, `/sample/${EXAM}`, headers)).body)).toBe(`${SITE}/sample/${EXAM}`);
  });

  it('are relative without PUBLIC_URL', async () => {
    const { app } = await start();
    const html = (await get(app, `/sample/${EXAM}`)).body;
    expect(canonical(html)).toBe(`/sample/${EXAM}`);
    expect(content(html, 'og:image')).toBe('/og.png');
  });

  it('escapes what comes from the content', async () => {
    const hostile = certification(EXAM, 'Associate', [[100, 100]]);
    hostile.title = `"><script>alert('1')</script> & $& $' <!--/meta-->`;
    const { app } = await launched({ content: { ...fixture, certifications: [hostile] } });
    const escaped = '&quot;&gt;&lt;script&gt;alert(&#39;1&#39;)&lt;/script&gt; &amp; $&amp; $&#39; &lt;!--/meta--&gt;';
    for (const url of [`/certifications/${EXAM}`, `/sample/${EXAM}`]) {
      const html = (await get(app, url)).body;
      expect(content(html, 'description'), url).toContain(escaped);
      expect(html.match(/<script>/g), url).toHaveLength(1);
      expect(html.match(/<!--\/meta-->/g), url).toHaveLength(1);
    }
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });

  it('are served without the counts while the database does not answer', async () => {
    const report = vi.fn(async () => {});
    const { app, db } = await launched({ options: { monitor: { report } } });
    vi.spyOn(db, 'all').mockRejectedValue(new Error('Database: gone'));
    vi.spyOn(db, 'batch').mockRejectedValue(new Error('Database: gone'));
    for (const url of ['/', `/certifications/${EXAM}`, '/sample', `/sample/${EXAM}`]) {
      const response = await get(app, url);
      expect(response.statusCode, url).toBe(200);
      expect(content(response.body, 'description'), url).not.toMatch(/\d+ (practice|free)/);
    }
    // An outage does not take the sample index out of search engines.
    expect(canonical((await get(app, '/sample')).body)).toBe(`${SITE}/sample`);
    expect(report).toHaveBeenCalledTimes(4);
    expect((await get(app, '/sitemap.xml')).statusCode).toBe(500);
  });

  it('are served without the counts, and soon, while the database never answers', async () => {
    const report = vi.fn(async () => {});
    const { app, db } = await launched({ options: { monitor: { report } } });
    const waiting: ((error: Error) => void)[] = [];
    const never = () => new Promise<never>((_resolve, reject) => void waiting.push(reject));
    vi.spyOn(db, 'all').mockImplementation(never);
    vi.spyOn(db, 'batch').mockImplementation(never);
    const urls = [`/certifications/${EXAM}`, '/sample', `/sample/${EXAM}`];
    const started = Date.now();
    const responses = await Promise.all(urls.map((url) => get(app, url)));
    expect(Date.now() - started).toBeLessThan(10_000);
    for (const [i, response] of responses.entries()) {
      expect(response.statusCode, urls[i]).toBe(200);
      expect(canonical(response.body), urls[i]).toBe(`${SITE}${urls[i]}`);
      expect(content(response.body, 'description'), urls[i]).not.toMatch(/\d+ (practice|free)/);
    }
    expect(report).not.toHaveBeenCalled();
    // A failure that comes after the page has gone is still told, and left unhandled by nobody.
    for (const reject of waiting) reject(new Error('Database: gone'));
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(urls.length));
  });

  it('count from the cache, not anew for every visit', async () => {
    const { app, db } = await launched();
    const spies = [vi.spyOn(db, 'all'), vi.spyOn(db, 'batch')];
    const visit = () => Promise.all([`/certifications/${EXAM}`, '/sample', `/sample/${EXAM}`, '/sitemap.xml'].map((url) => get(app, url)));
    await visit();
    const first = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    await visit();
    await visit();
    expect(spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBe(first);
  });

  it('are left as built where the page has no marks, and answer HEAD', async () => {
    const page = '<title>As built</title>';
    const { app } = await launched({ page });
    for (const url of ['/', '/index.html', `/certifications/${EXAM}`]) expect((await get(app, url)).body, url).toBe(page);
    for (const url of ['/', '/certifications']) {
      expect((await app.inject({ method: 'HEAD', url })).statusCode, url).toBe(200);
    }
    expect((await get(app, '/missing.js')).statusCode).toBe(404);
  });

  it('leave the inline script of the real page as the policy allows it', () => {
    const html = readFileSync(fileURLToPath(new URL('../../web/index.html', import.meta.url)), 'utf8');
    const rendered = withMeta(html, { title: 'T', description: 'D', path: '/' }, SITE);
    expect(rendered).not.toBe(html);
    expect(rendered.match(/<title>/g)).toHaveLength(1);
    expect(inlineScriptHashes(rendered)).toEqual(inlineScriptHashes(html));
    expect(inlineScriptHashes(html)).toHaveLength(1);
  });
});
