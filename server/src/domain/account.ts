/** Rules for account fields and for the addresses sign-in may return to. */
import { z } from 'zod';

export const DEFAULT_NEXT = '/dashboard';

export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const nameSchema = z.string().trim().min(1).max(80);
export const passwordSchema = z.string().min(10).max(200);

/** Backslashes and control characters are rewritten or dropped by browsers, which can change the host. */
const UNSAFE_IN_PATH = /[\\\u0000-\u001f\u007f-\u009f]|\p{Surrogate}/u;
/** A stand-in origin, to resolve a path the way a browser would. */
const BASE = 'http://same.invalid';

/** `value` when it is a path on this site, otherwise the dashboard. Safe to send in a Location header. */
export function safeNext(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2000) return DEFAULT_NEXT;
  if (!value.startsWith('/') || value.startsWith('//') || UNSAFE_IN_PATH.test(value)) return DEFAULT_NEXT;
  const path = value.replace(/[^\x21-\x7e]+/g, (text) => encodeURIComponent(text));
  // Dot segments can collapse into a path that starts with two slashes, which names another host.
  const url = new URL(path, BASE);
  return url.origin === BASE && !url.pathname.startsWith('//') ? path : DEFAULT_NEXT;
}
