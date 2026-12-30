/** The HTML pages with their tags, robots.txt and the sitemap. None of them looks at who is asking. */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  certificationMeta,
  homeMeta,
  libraryMeta,
  notFoundMeta,
  otherMeta,
  robotsTxt,
  sampleIndexMeta,
  sampleMeta,
  sitemapXml,
  withMeta,
  type PageMeta,
} from '../domain/seo.js';
import { notFound } from '../errors.js';
import { waitUntil } from '../monitoring.js';
import type { CatalogService } from '../services/catalog.js';

export interface PageOptions {
  catalog: CatalogService;
  /** The built index.html, when the web app is served. */
  html: string | undefined;
  publicUrl: string | null;
  indexing: boolean;
  /** Told when a page had to do without what the database knows. */
  failed: (error: unknown, request: FastifyRequest) => Promise<void>;
}

const CACHE = 'public, max-age=0';
/** How long a page waits for a count before it is sent without it. */
const COUNT_WAIT_MS = 1500;

/** The exam code an address segment spells, percent-escapes included; null when they are malformed. */
function codeIn(segment: string): string | null {
  try {
    return decodeURIComponent(segment).toUpperCase();
  } catch {
    return null;
  }
}

export function pages({ catalog, html, publicUrl, indexing, failed }: PageOptions) {
  /** The count, or null when the database fails or is slow to answer: the page is served all the same. */
  const counted = async (request: FastifyRequest, count: () => Promise<number>): Promise<number | null> => {
    // Handled here, so that a failure after the page has gone is still told and never left unhandled.
    const answer = count().catch(async (error: unknown) => {
      await failed(error, request);
      return null;
    });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(resolve, COUNT_WAIT_MS, 'late')));
    const first = await Promise.race([answer, late]);
    clearTimeout(timer);
    if (first !== 'late') return first;
    request.log.warn('The database is slow to answer; the page is sent without its count');
    // Where the function would otherwise be paused once it has answered.
    waitUntil()?.(answer);
    return null;
  };

  /** Null for an exam that does not exist, or has no sample. */
  const metaFor = async (request: FastifyRequest, pathname: string): Promise<PageMeta | null> => {
    if (pathname === '/' || /^\/index\.html$/i.test(pathname)) return homeMeta;
    if (/^\/certifications\/?$/i.test(pathname)) return libraryMeta;
    if (/^\/sample\/?$/i.test(pathname)) {
      return sampleIndexMeta((await counted(request, () => catalog.sampledExams())) !== 0);
    }
    const [, kind, code] = /^\/(certifications|sample)\/([^/]+)\/?$/i.exec(pathname) ?? [];
    if (!kind || !code) return otherMeta(pathname);

    const examCode = codeIn(code);
    if (examCode === null) return null;
    let certification;
    try {
      certification = catalog.certification(examCode);
    } catch {
      return null;
    }
    if (kind.toLowerCase() === 'certifications') {
      const count = await counted(request, async () => {
        const all = await catalog.summaries();
        return all.find((c) => c.examCode === examCode)!.eligibleQuestions;
      });
      return certificationMeta(certification, count);
    }
    const count = await counted(request, () => catalog.sampleCount(examCode));
    return count === 0 ? null : sampleMeta(certification, count);
  };

  /** The app shell for an address; the app itself decides what to show. */
  const send = async (request: FastifyRequest, reply: FastifyReply, pathname: string): Promise<FastifyReply> => {
    const meta = await metaFor(request, pathname);
    if (!meta) reply.code(404);
    if (!meta?.path) reply.header('x-robots-tag', 'noindex');
    return reply
      .header('cache-control', CACHE)
      .type('text/html; charset=utf-8')
      .send(withMeta(html!, meta ?? notFoundMeta, publicUrl));
  };

  const routes = async (app: FastifyInstance): Promise<void> => {
    const listed = indexing ? publicUrl : null;

    app.get('/robots.txt', async (_request, reply) =>
      reply.header('cache-control', CACHE).type('text/plain; charset=utf-8').send(robotsTxt(listed)),
    );

    app.get('/sitemap.xml', async (_request, reply) => {
      if (listed === null) throw notFound('Sitemap');
      const certifications = await catalog.summaries();
      const paths = [
        homeMeta.path!,
        libraryMeta.path!,
        ...certifications.map((c) => `/certifications/${c.examCode}`),
        ...(certifications.some((c) => c.sampleQuestions > 0) ? ['/sample'] : []),
        ...certifications.filter((c) => c.sampleQuestions > 0).map((c) => `/sample/${c.examCode}`),
      ];
      return reply.header('cache-control', CACHE).type('application/xml; charset=utf-8').send(sitemapXml(listed, paths));
    });

    if (html !== undefined) {
      // Ahead of the static files, which would send index.html as it was built.
      for (const url of ['/', '/index.html']) app.get(url, (request, reply) => send(request, reply, url));
    }
  };

  return { routes, send };
}
