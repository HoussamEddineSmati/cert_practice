/** Optional check that every evidence quote really appears on the Microsoft page or repository file it cites. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { LoadedQuestion } from './model.js';

const LEARN_HOST = 'learn.microsoft.com';
const GITHUB_HOST = 'raw.githubusercontent.com';
/** Compared in lower case: GitHub owner names are not case sensitive. */
const GITHUB_OWNERS = new Set(['azure', 'azure-samples', 'microsoft', 'microsoftdocs', 'pgvector']);
const CONCURRENCY = 4;
const TIMEOUT_MS = 30_000;

export interface EvidenceFailure {
  questionId: string;
  url: string;
  reason: string;
}

export interface EvidenceReport {
  checked: number;
  pages: number;
  failures: EvidenceFailure[];
}

export type Fetcher = (url: string) => Promise<string>;

function accepted({ protocol, hostname, pathname }: URL): boolean {
  if (protocol !== 'https:') return false;
  if (hostname === LEARN_HOST) return true;
  return hostname === GITHUB_HOST && GITHUB_OWNERS.has(pathname.split('/')[1]!.toLowerCase());
}

/** The address to fetch for a piece of evidence; throws for hosts that are not accepted. */
export function markdownUrl(url: string): string {
  const target = new URL(url);
  if (!accepted(target)) {
    throw new Error(`not an https://${LEARN_HOST} address or a file in an accepted repository on ${GITHUB_HOST}`);
  }
  target.hash = '';
  // Repository files are served as they are.
  if (target.hostname === GITHUB_HOST) return target.toString();
  target.searchParams.set('accept', 'text/markdown');
  // Learn expects the media type unencoded.
  return target.toString().replace('accept=text%2Fmarkdown', 'accept=text/markdown');
}

const fetchPage: Fetcher = async (url) => {
  const response = await fetch(url, {
    headers: { 'user-agent': 'azure-practice-content-check' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (!accepted(new URL(response.url))) throw new Error(`redirected to an address that is not accepted: ${response.url}`);
  return response.text();
};

const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** Drops inline markdown so that a quote copied from the rendered page still matches. */
const plain = (value: string): string =>
  collapse(
    value
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\*\*|__|`/g, '')
      .replace(/(^|\s)[*_](?=\S)|(?<=\S)[*_](?=\s|[.,;:)]|$)/g, '$1')
      .replace(/^\s*(?:[-*+]|#{1,6}|>|\d+\.)\s+/gm, '')
      .replace(/\\([\\`*_{}[\]()#+\-.!<>|])/g, '$1'),
  );

export function quoteFound(page: string, quote: string): boolean {
  return collapse(page).includes(collapse(quote)) || plain(page).includes(plain(quote));
}

export async function checkEvidence(
  questions: readonly LoadedQuestion[],
  cacheDir: string,
  fetcher: Fetcher = fetchPage,
): Promise<EvidenceReport> {
  const byUrl = new Map<string, { questionId: string; quote: string }[]>();
  const report: EvidenceReport = { checked: 0, pages: 0, failures: [] };

  for (const { question } of questions) {
    for (const { url, quote } of question.validation.evidence) {
      report.checked += 1;
      try {
        const target = markdownUrl(url);
        const list = byUrl.get(target) ?? [];
        list.push({ questionId: question.id, quote });
        byUrl.set(target, list);
      } catch (error) {
        report.failures.push({ questionId: question.id, url, reason: (error as Error).message });
      }
    }
  }

  mkdirSync(cacheDir, { recursive: true });
  const queue = [...byUrl.entries()];
  report.pages = queue.length;

  const worker = async (): Promise<void> => {
    for (let next = queue.pop(); next; next = queue.pop()) {
      const [url, quotes] = next;
      const cached = path.join(cacheDir, `${createHash('sha256').update(url).digest('hex')}.md`);
      try {
        let page: string;
        if (existsSync(cached)) page = readFileSync(cached, 'utf8');
        else {
          page = await fetcher(url);
          writeFileSync(cached, page, 'utf8');
        }
        for (const { questionId, quote } of quotes) {
          if (!quoteFound(page, quote)) report.failures.push({ questionId, url, reason: `quote not found: "${quote}"` });
        }
      } catch (error) {
        for (const { questionId } of quotes) {
          report.failures.push({ questionId, url, reason: `page could not be fetched: ${(error as Error).message}` });
        }
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  report.failures.sort((a, b) => a.questionId.localeCompare(b.questionId));
  return report;
}
