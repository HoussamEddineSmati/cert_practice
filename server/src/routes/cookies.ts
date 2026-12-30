/** The few cookies this server uses. Values are base64url tokens, so nothing needs escaping. */
import type { FastifyReply, FastifyRequest } from 'fastify';

export const SESSION_COOKIE = 'azp_session';
/** Ties a Google sign-in in progress, and a link waiting for a password, to one browser. */
export const FLOW_COOKIE = 'azp_oauth';
export const LINK_COOKIE = 'azp_link';

export function readCookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const equals = part.indexOf('=');
    if (equals > 0 && part.slice(0, equals).trim() === name) return part.slice(equals + 1).trim();
  }
  return undefined;
}

/** `maxAge` 0 removes the cookie. */
export function setCookie(
  reply: FastifyReply,
  name: string,
  value: string,
  { maxAge, path, secure }: { maxAge: number; path: string; secure: boolean },
): void {
  // Lax, not Strict: the cookies have to arrive when Google sends the browser back.
  reply.header('set-cookie', `${name}=${value}; Max-Age=${maxAge}; Path=${path}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}
