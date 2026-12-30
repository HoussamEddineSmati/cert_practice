import { useEffect } from 'react';

/** Titles and descriptions are worded as the server writes them into each page (server/src/domain/seo.ts). */
export const HOME_TITLE = 'ChampionCert | Azure certification practice exams';
export const INDEPENDENT = 'Independent, not affiliated with Microsoft.';
export const DESCRIPTION = `ChampionCert: timed Microsoft Azure certification practice exams with explanations and official references. ${INDEPENDENT}`;

/** The server knows the site's public address; the address bar may be a preview of it. */
const origin = (() => {
  const written = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href;
  return written ? new URL(written).origin : window.location.origin;
})();

interface PageMeta {
  description?: string | undefined;
  /** The page's one public address; a page without it has no canonical. */
  path?: string | undefined;
}

export function useTitle(title: string, { description = DESCRIPTION, path }: PageMeta = {}): void {
  useEffect(() => {
    document.title = title ? `${title} | ChampionCert` : HOME_TITLE;

    let meta = document.querySelector('meta[name="description"]');
    if (!meta) {
      meta = document.head.appendChild(document.createElement('meta'));
      meta.setAttribute('name', 'description');
    }
    meta.setAttribute('content', description);

    let canonical = document.querySelector('link[rel="canonical"]');
    if (!path) return canonical?.remove();
    if (!canonical) {
      canonical = document.head.appendChild(document.createElement('link'));
      canonical.setAttribute('rel', 'canonical');
    }
    canonical.setAttribute('href', `${origin}${path}`);
  }, [title, description, path]);
}
