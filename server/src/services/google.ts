/** "Sign in with Google": the OpenID Connect authorization code flow with PKCE, without an SDK. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AuthErrorCode } from '../../../shared/contract.js';
import { DEFAULT_NEXT, emailSchema } from '../domain/account.js';
import type { Clock } from '../domain/timer.js';
import type { AccountRepository } from '../repo/accounts.js';
import { hashToken, newToken, PENDING_SECONDS, secondsFrom, type GoogleProfile } from './auth.js';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CALLBACK_PATH = '/api/auth/google/callback';
const TIMEOUT_MS = 10_000;

const claimsSchema = z.object({
  iss: z.enum(['https://accounts.google.com', 'accounts.google.com']),
  aud: z.string(),
  exp: z.number(),
  nonce: z.string(),
  sub: z.string().min(1).max(255),
  email: emailSchema,
  email_verified: z.union([z.boolean(), z.string()]).optional(),
  /** The Google Workspace or Cloud domain of the account; absent for any other account. */
  hd: z.string().optional(),
  name: z.string().optional(),
});

export type GoogleResult =
  | { next: string; profile: GoogleProfile }
  /** `reason` is for the log and never holds a secret, a code or a token. */
  | { next: string; error: AuthErrorCode; reason: string };

export interface GoogleOptions {
  clientId: string;
  clientSecret: string;
  /** The origin browsers use to reach this server. */
  publicUrl: string;
  accounts: AccountRepository;
  clock: Clock;
  fetch: typeof fetch;
}

export class GoogleClient {
  readonly publicUrl: URL;
  private readonly redirectUri: string;

  constructor(private readonly options: GoogleOptions) {
    this.publicUrl = new URL(options.publicUrl);
    this.redirectUri = `${this.publicUrl.origin}${CALLBACK_PATH}`;
  }

  /** `browserToken` goes in a cookie, so only the browser that started the flow can finish it. */
  async start(next: string): Promise<{ url: string; browserToken: string }> {
    const { accounts, clock, clientId } = this.options;
    const browserToken = newToken();
    const flow = { state: newToken(), codeVerifier: newToken(), nonce: newToken(), next };
    const now = clock();
    await accounts.insertFlow(hashToken(browserToken), flow, now.toISOString(), secondsFrom(now, PENDING_SECONDS));
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: createHash('sha256').update(flow.codeVerifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    return { url: `${AUTHORIZE_URL}?${query}`, browserToken };
  }

  async finish(
    browserToken: string | undefined,
    query: { state?: string | undefined; code?: string | undefined; error?: string | undefined },
  ): Promise<GoogleResult> {
    const { accounts, clock } = this.options;
    // The browser kept no cookie, or has dropped it after its 10 minutes.
    if (!browserToken) return { next: DEFAULT_NEXT, error: 'google_cookies', reason: 'no sign-in cookie' };
    const flow = query.state ? await accounts.takeFlow(hashToken(browserToken), query.state, clock().toISOString()) : null;
    if (!flow) return { next: DEFAULT_NEXT, error: 'google_failed', reason: 'unknown, used or expired sign-in' };

    const fail = (error: AuthErrorCode, reason: string): GoogleResult => ({ next: flow.next, error, reason });
    if (query.error === 'access_denied') return fail('google_cancelled', 'cancelled at Google');
    if (query.error !== undefined || !query.code) return fail('google_failed', 'Google returned no code');

    let claims: z.output<typeof claimsSchema>;
    try {
      claims = await this.exchange(query.code, flow.codeVerifier);
    } catch (error) {
      // Only the kind of error: messages from parsing could quote the response.
      return fail('google_failed', `token exchange failed (${error instanceof Error ? error.name : 'unknown'})`);
    }
    if (claims.aud !== this.options.clientId) return fail('google_failed', 'the token is for another client');
    if (claims.exp * 1000 <= clock().getTime()) return fail('google_failed', 'the token has expired');
    if (claims.nonce !== flow.nonce) return fail('google_failed', 'the token is for another sign-in');
    if (claims.email_verified !== true && claims.email_verified !== 'true') {
      return fail('google_unverified', 'the email address is not verified');
    }
    const name = claims.name?.trim().slice(0, 80).trim() || claims.email.split('@')[0]!.slice(0, 80);
    // Google's rule for when `email_verified` settles who owns the address:
    // https://developers.google.com/identity/gsi/web/guides/verify-google-id-token
    const authoritative = claims.email.endsWith('@gmail.com') || Boolean(claims.hd);
    return { next: flow.next, profile: { sub: claims.sub, email: claims.email, name, authoritative } };
  }

  /**
   * The id_token comes straight from Google over TLS, so its signature need not be checked
   * (OpenID Connect Core 3.1.3.7); its claims are.
   */
  private async exchange(code: string, codeVerifier: string): Promise<z.output<typeof claimsSchema>> {
    const response = await this.options.fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        redirect_uri: this.redirectUri,
      }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const { id_token: idToken } = z.object({ id_token: z.string() }).parse(await response.json());
    const payload = Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8');
    return claimsSchema.parse(JSON.parse(payload));
  }
}
