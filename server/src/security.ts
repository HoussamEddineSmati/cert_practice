/** The headers every response carries, whether a page, an API answer or an error. */
import { createHash } from 'node:crypto';

/** 180 days. */
const HSTS = 'max-age=15552000';
const PERMISSIONS = 'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()';

/** The hashes of the scripts written into the page, so that the policy follows whatever was built. */
export function inlineScriptHashes(html: string): string[] {
  // A browser turns every line ending into LF before it hashes a script.
  const scripts = html.replace(/\r\n?/g, '\n').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi);
  return [...scripts]
    .filter(([, attributes]) => !/(^|\s)src\s*=/i.test(attributes!))
    .map(([, , code]) => `'sha256-${createHash('sha256').update(code!, 'utf8').digest('base64')}'`);
}

/** Where a browser sends its reports: the origin of the DSN, without the key; null when it is not one. */
export function ingestOrigin(dsn: string | null | undefined): string | null {
  const url = dsn ? URL.parse(dsn) : null;
  return url && (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : null;
}

export interface HeaderOptions {
  /** The built index.html, when the web app is served. */
  html?: string | undefined;
  sentryDsn?: string | null | undefined;
  hosted: boolean;
}

export function securityHeaders({ html, sentryDsn, hosted }: HeaderOptions): Record<string, string> {
  const ingest = ingestOrigin(sentryDsn);
  const policy = [
    "default-src 'self'",
    ["script-src 'self'", ...inlineScriptHashes(html ?? '')].join(' '),
    // React and the glass script style elements through the CSSOM, which needs nothing extra.
    "style-src 'self'",
    // The glass script draws its displacement map into a data: URL.
    "img-src 'self' data:",
    "font-src 'self'",
    ["connect-src 'self'", ...(ingest ? [ingest] : [])].join(' '),
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ];
  return {
    'content-security-policy': policy.join('; '),
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': PERMISSIONS,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    ...(hosted ? { 'strict-transport-security': HSTS } : {}),
  };
}
