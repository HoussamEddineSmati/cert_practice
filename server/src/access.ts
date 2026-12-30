import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

/** Checks an HTTP Basic header against the shared password. Any user name is accepted. */
export function hasPassword(header: string | undefined, password: string): boolean {
  const encoded = /^Basic +(\S+)$/i.exec(header ?? '')?.[1];
  if (encoded === undefined) return false;
  const credentials = Buffer.from(encoded, 'base64').toString('utf8');
  const colon = credentials.indexOf(':');
  // Digests have equal lengths, which timingSafeEqual needs.
  return colon !== -1 && timingSafeEqual(digest(credentials.slice(colon + 1)), digest(password));
}
