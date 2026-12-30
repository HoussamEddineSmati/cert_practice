const HOME = '/dashboard';
const BASE = 'http://same.invalid';

/** `next` comes from the address bar: only a path on this site is followed. */
export function safeNext(next: string | null | undefined): string {
  // Backslashes and control characters are rewritten or dropped by browsers, so never accepted.
  if (!next || !next.startsWith('/') || next.startsWith('//') || /[\\\u0000-\u001f\u007f-\u009f]/.test(next)) return HOME;
  // Dot segments can collapse into a path that starts with two slashes, which names another host.
  const url = new URL(next, BASE);
  return url.origin === BASE && !url.pathname.startsWith('//') ? next : HOME;
}

export const authPath = (page: '/login' | '/signup', next: string | null) =>
  next ? `${page}?next=${encodeURIComponent(next)}` : page;
