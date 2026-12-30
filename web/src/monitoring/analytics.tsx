/**
 * Vercel Web Analytics: page views only, without cookies. Only a production build made on Vercel
 * contains it. The script and what it sends go to the site's own /_vercel path, as the
 * Content-Security-Policy requires.
 */
import { inject, pageview, type BeforeSendEvent } from '@vercel/analytics';
import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

/** Queries and hashes carry search words and return addresses; an attempt id names one person's session. */
export const scrubPath = (path: string): string =>
  path.replace(/[?#][\s\S]*$/, '').replace(/\/exam\/[^/]+/gi, '/exam/[id]');

export function scrubEvent(event: BeforeSendEvent): BeforeSendEvent | null {
  try {
    const { origin, pathname } = new URL(event.url, window.location.origin);
    return { ...event, url: origin + scrubPath(pathname) };
  } catch {
    // An address that cannot be read is not sent at all.
    return null;
  }
}

/** Reports each page the router shows, redirects included, which the script alone would miss. */
export function PageViews() {
  const { pathname } = useLocation();
  const reported = useRef<string | null>(null);

  useEffect(() => {
    if (reported.current === pathname) return;
    try {
      // Harmless to repeat: the script is added once.
      if (reported.current === null) {
        inject({ mode: 'production', disableAutoTrack: true, beforeSend: scrubEvent });
      }
      reported.current = pathname;
      pageview({ path: scrubPath(pathname) });
    } catch {
      /* counting visits must never break the page */
    }
  }, [pathname]);

  return null;
}
