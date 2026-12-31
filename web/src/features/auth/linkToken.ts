/**
 * The token of an emailed link arrives in the fragment. It is taken off the address bar at once and
 * held in memory only: never in storage, in the history or in anything reported.
 */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** By history entry, so that the page finds it again if it is drawn anew. A reload forgets it. */
const held = new Map<number, string>();
let entries = 0;

const tokenIn = (hash: string) => new URLSearchParams(hash.slice(1)).get('token');

/** Taken off the address before the app was drawn, for the page to pick up. */
let waiting: { pathname: string; token: string } | null = null;

/** Run before the first render: the app first waits for its session, and the address must not. */
export function captureLinkToken() {
  const { pathname, search, hash } = window.location;
  const token = /^\/(reset-password|verify-email|unsubscribe)\/?$/i.test(pathname) ? tokenIn(hash) : null;
  if (!token) return;
  waiting = { pathname, token };
  window.history.replaceState(window.history.state, '', pathname + search);
}

/** Once a link is used or refused: coming back to its page must not offer it again. */
export function dropLinkToken(token: string) {
  for (const [entry, value] of held) if (value === token) held.delete(entry);
}

/** Null when the address carries no token. */
export function useLinkToken(): string | null {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const entry = (state as { link?: number } | null)?.link;
  const early = entry === undefined && waiting?.pathname === pathname ? waiting.token : null;
  const arrived = tokenIn(hash) ?? early;
  const found = arrived ?? (entry === undefined ? undefined : held.get(entry));
  // Kept on the page too: an in-page link, such as "Skip to content", leaves the history entry.
  const [kept, setKept] = useState(found);
  if (found !== undefined && found !== kept) setKept(found);

  useEffect(() => {
    if (arrived === null) return;
    waiting = null;
    entries += 1;
    held.set(entries, arrived);
    navigate(pathname + search, { replace: true, state: { link: entries } });
  }, [pathname, search, arrived, navigate]);

  return (found ?? kept) || null;
}
