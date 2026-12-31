/**
 * What search engines and link previews are told: the tags of each page, robots.txt and the sitemap.
 * Everything written here comes from the catalog, the bank and PUBLIC_URL, never from the request, but for
 * the exam code in a plan page's title.
 */
import type { Certification } from '../../../shared/contract.js';
import { isLoopback } from './address.js';

const SITE = 'ChampionCert';
const INDEPENDENT = 'Independent, not affiliated with Microsoft.';
const DEFAULT_DESCRIPTION = `${SITE}: timed Microsoft Azure certification practice exams with explanations and official references. ${INDEPENDENT}`;
/** web/index.html holds the default tags between these two; they are replaced per page. */
const REGION = /<!--meta-->[\s\S]*?<!--\/meta-->/;

const PRIVATE_PATHS = ['/api/', '/admin', '/dashboard', '/history', '/exam/'];
/**
 * What the public pages fetch to draw themselves, which a crawler that runs scripts has to fetch too.
 * The longest matching rule wins, so these beat "/api/"; "$" ends the address there.
 */
const RENDER_PATHS = ['/api/auth/session$', '/api/certifications$', '/api/certifications/', '/api/sample/'];

export interface PageMeta {
  title: string;
  description: string;
  /** The one address of a page search engines may list; null for every other page. */
  path: string | null;
}

/**
 * Search engines are let in only when hosted, with the switch on, no shared password, and a public
 * address to name. A local server never is, whatever its settings say.
 */
export function indexingAllowed(switchedOn: boolean, hosted: boolean, hasPassword: boolean, publicUrl: string | null): boolean {
  return switchedOn && hosted && !hasPassword && publicUrl !== null && !isLoopback(new URL(publicUrl).hostname);
}

export const homeMeta: PageMeta = {
  title: `${SITE} | Azure certification practice exams`,
  description: DEFAULT_DESCRIPTION,
  path: '/',
};

export const libraryMeta: PageMeta = {
  title: `Exams Library | ${SITE}`,
  description: `Browse Microsoft Azure certifications and their practice exams. ${INDEPENDENT}`,
  path: '/certifications',
};

const questions = (count: number, kind: string): string => `${count} ${kind} question${count === 1 ? '' : 's'}`;

/** `count` is the number of questions that can be practised; null when it is not known. */
export function certificationMeta({ examCode, title }: Certification, count: number | null): PageMeta {
  const offer =
    count === null ? 'Exam domains, weights and practice options.'
    : count === 0 ? 'Exam domains and weights. There are no practice questions yet.'
    : `Practise with ${questions(count, 'practice')}, with explanations.`;
  return {
    title: `${examCode} practice exam | ${SITE}`,
    description: `${examCode}, ${title}. ${offer} ${INDEPENDENT}`,
    path: `/certifications/${examCode}`,
  };
}

export function sampleMeta({ examCode, title }: Certification, count: number | null): PageMeta {
  const offer = count === null ? `Free ${examCode} sample questions` : questions(count, `free ${examCode} sample`);
  return {
    title: `Free ${examCode} sample questions | ${SITE}`,
    description: `${offer} with answers and explanations, for ${title}. ${INDEPENDENT}`,
    path: `/sample/${examCode}`,
  };
}

/** The page that leads to the samples. It is listed only while there is one to lead to. */
export function sampleIndexMeta(offered: boolean): PageMeta {
  return {
    title: `Free sample questions | ${SITE}`,
    description: `Try free Microsoft Azure certification sample questions with answers and explanations, without an account. ${INDEPENDENT}`,
    path: offered ? '/sample' : null,
  };
}

const privateMeta = (title: string): PageMeta => ({ title, description: DEFAULT_DESCRIPTION, path: null });

export const notFoundMeta = privateMeta(`Page not found | ${SITE}`);

/** A page search engines are not to list: the visitor's own, or an unknown address. */
export function otherMeta(pathname: string): PageMeta {
  if (/^\/login\/?$/i.test(pathname)) return privateMeta(`Sign in | ${SITE}`);
  if (/^\/signup\/?$/i.test(pathname)) return privateMeta(`Create account | ${SITE}`);
  if (/^\/forgot-password\/?$/i.test(pathname)) return privateMeta(`Forgot password | ${SITE}`);
  if (/^\/reset-password\/?$/i.test(pathname)) return privateMeta(`Reset password | ${SITE}`);
  if (/^\/verify-email\/?$/i.test(pathname)) return privateMeta(`Verify email | ${SITE}`);
  if (/^\/account\/?$/i.test(pathname)) return privateMeta(`Account | ${SITE}`);
  if (/^\/unsubscribe\/?$/i.test(pathname)) return privateMeta(`Unsubscribe | ${SITE}`);
  // The one thing taken from the address, and only when it has the shape of an exam code.
  const plan = /^\/plans\/([a-z]{2,4}-\d{2,4})\/?$/i.exec(pathname)?.[1];
  if (plan) return privateMeta(`Study plan for ${plan.toUpperCase()} | ${SITE}`);
  return privateMeta(SITE);
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => ENTITIES[c]!);

export const hasMetaRegion = (html: string): boolean => REGION.test(html);

/** The page with the tags of `meta` in place of the default ones; unchanged where the markers are missing. */
export function withMeta(html: string, meta: PageMeta, publicUrl: string | null): string {
  const absolute = (path: string) => `${publicUrl ?? ''}${path}`;
  const tag = (kind: 'name' | 'property', name: string, content: string) =>
    `<meta ${kind}="${name}" content="${escapeHtml(content)}" />`;
  const url = meta.path === null ? null : absolute(meta.path);
  const image = absolute('/og.png');
  const tags = [
    `<title>${escapeHtml(meta.title)}</title>`,
    tag('name', 'description', meta.description),
    ...(url === null ? [] : [`<link rel="canonical" href="${escapeHtml(url)}" />`, tag('property', 'og:url', url)]),
    tag('property', 'og:type', 'website'),
    tag('property', 'og:site_name', SITE),
    tag('property', 'og:title', meta.title),
    tag('property', 'og:description', meta.description),
    tag('property', 'og:image', image),
    tag('property', 'og:image:width', '1200'),
    tag('property', 'og:image:height', '630'),
    tag('property', 'og:image:alt', `${SITE}: Azure certification practice exams`),
    tag('name', 'twitter:card', 'summary_large_image'),
    tag('name', 'twitter:title', meta.title),
    tag('name', 'twitter:description', meta.description),
    tag('name', 'twitter:image', image),
  ];
  // A function, so that "$" in a text is not read as a pattern.
  return html.replace(REGION, () => `<!--meta-->\n    ${tags.join('\n    ')}\n    <!--/meta-->`);
}

/** `publicUrl` is null while search engines are to stay out. */
export function robotsTxt(publicUrl: string | null): string {
  const rules =
    publicUrl === null
      ? ['Disallow: /']
      : [
          // Ahead of "/api/", for a crawler that takes the first rule that matches instead.
          ...RENDER_PATHS.map((path) => `Allow: ${path}`),
          ...PRIVATE_PATHS.map((path) => `Disallow: ${path}`),
          'Allow: /',
          '',
          `Sitemap: ${publicUrl}/sitemap.xml`,
        ];
  return ['User-agent: *', ...rules, ''].join('\n');
}

export function sitemapXml(publicUrl: string, paths: string[]): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...paths.map((path) => `  <url><loc>${escapeHtml(`${publicUrl}${path}`)}</loc></url>`),
    '</urlset>',
    '',
  ].join('\n');
}
