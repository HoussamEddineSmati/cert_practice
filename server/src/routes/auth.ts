/**
 * Accounts: sign-up, sign-in and sign-out, and passwords and email addresses. Every route that does not
 * declare itself public needs a signed-in user.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthState } from '../../../shared/contract.js';
import { deviceLabel, emailSchema, nameSchema, passwordSchema, safeNext } from '../domain/account.js';
import { AppError, notFound, RetryLater } from '../errors.js';
import type { SessionProof, SessionRecord, UserRecord } from '../repo/accounts.js';
import { PENDING_SECONDS, SESSION_SECONDS, toAuthUser, type AuthService } from '../services/auth.js';
import type { CredentialService } from '../services/credentials.js';
import type { GoogleClient } from '../services/google.js';
import type { TwoFactorService } from '../services/two-factor.js';
import { FLOW_COOKIE, LINK_COOKIE, readCookie, SESSION_COOKIE, setCookie } from './cookies.js';
import { parse } from './validate.js';

const AUTH_PATH = '/api/auth';

const signupSchema = z.object({ name: nameSchema, email: emailSchema, password: passwordSchema });
/** No minimum length here: a password that is too short is simply a wrong one. */
const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(200) });
const forgotSchema = z.object({ email: emailSchema });
/** A token that fits nothing is a bad link, not a bad request. */
const linkToken = z.string().min(1).max(200);
const resetSchema = z.object({ token: linkToken, password: passwordSchema });
const verifySchema = z.object({ token: linkToken });
const changeSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordSchema });

/** A repeated parameter arrives as an array and counts as missing. */
const single = z.string().max(4000).optional().catch(undefined);
const callbackSchema = z.object({ state: single, code: single, error: single });

/** What a browser is told about its sign-in. A session that was just made has confirmed nothing: pass null. */
export type AuthStates = (user: UserRecord | null, session: SessionRecord | null) => AuthState;

export const authStates =
  (googleEnabled: boolean, emailEnabled: boolean, remindersEnabled: boolean, twoFactor: TwoFactorService): AuthStates =>
  (user, session) => ({
    user: user ? toAuthUser(user, twoFactor.state(user, session)) : null,
    googleEnabled,
    emailEnabled,
    remindersEnabled,
  });

export function authRoutes(
  auth: AuthService,
  credentials: CredentialService,
  google: GoogleClient | null,
  secure: boolean,
  /** The client's network where it can be trusted, for the limits; null otherwise. */
  addressOf: (request: FastifyRequest) => string | null,
  state: AuthStates,
) {
  const device = (request: FastifyRequest): string => deviceLabel(request.headers['user-agent']);

  const sessionCookie = (reply: FastifyReply, token: string): void =>
    setCookie(reply, SESSION_COOKIE, token, { maxAge: SESSION_SECONDS, path: '/', secure });

  const signIn = async (request: FastifyRequest, reply: FastifyReply, userId: string, proof: SessionProof): Promise<void> => {
    sessionCookie(reply, await auth.startSession(userId, readCookie(request, SESSION_COOKIE), proof, device(request)));
  };

  const shortLived = (reply: FastifyReply, name: string, value: string): void =>
    setCookie(reply, name, value, { maxAge: value === '' ? 0 : PENDING_SECONDS, path: AUTH_PATH, secure });

  const requireGoogle = (): GoogleClient => {
    if (!google) throw notFound('Google sign-in');
    return google;
  };

  return async (app: FastifyInstance): Promise<void> => {
    const open = { config: { public: true } };
    // No HEAD twin: these two change state.
    const browserOnly = { ...open, exposeHeadRoute: false };

    app.get('/session', open, async (request) => state(request.user, request.authSession));

    app.post('/signup', open, async (request, reply) => {
      const user = await auth.signup(parse(signupSchema, request.body), addressOf(request));
      await signIn(request, reply, user.id, { passwordHash: user.passwordHash! });
      credentials.sendVerification(user, addressOf(request));
      reply.code(201);
      return state(user, null);
    });

    app.post('/login', open, async (request, reply) => {
      const body = parse(loginSchema, request.body);
      const { user, linked } = await auth.login(body, readCookie(request, LINK_COOKIE), addressOf(request));
      await signIn(request, reply, user.id, { passwordHash: user.passwordHash! });
      if (linked) shortLived(reply, LINK_COOKIE, '');
      return state(user, null);
    });

    app.post('/logout', open, async (request, reply) => {
      await auth.endSession(readCookie(request, SESSION_COOKIE));
      setCookie(reply, SESSION_COOKIE, '', { maxAge: 0, path: '/', secure });
      shortLived(reply, LINK_COOKIE, '');
      return reply.code(204).send();
    });

    app.post('/forgot', open, async (request, reply) => {
      credentials.requireMail();
      const { email } = parse(forgotSchema, request.body);
      await credentials.forgot(email, addressOf(request));
      return reply.code(202).send({});
    });

    app.post('/reset', open, async (request, reply) => {
      credentials.requireMail();
      const { token, password } = parse(resetSchema, request.body);
      await credentials.reset(token, password);
      return reply.code(204).send();
    });

    app.post('/verify', open, async (request, reply) => {
      credentials.requireMail();
      await credentials.verify(parse(verifySchema, request.body).token);
      return reply.code(204).send();
    });

    app.post('/verify/resend', async (request, reply) => {
      await credentials.resend(request.user!, addressOf(request));
      return reply.code(202).send({});
    });

    app.post('/password', async (request, reply) => {
      const body = parse(changeSchema, request.body);
      sessionCookie(reply, await credentials.changePassword(request.user!, body, device(request)));
      return state(request.user, null);
    });

    app.get<{ Querystring: { next?: unknown } }>('/google/start', browserOnly, async (request, reply) => {
      const client = requireGoogle();
      const next = safeNext(request.query.next);
      const { protocol, host, origin } = client.publicUrl;
      // The cookie must belong to the host Google sends the browser back to: localhost is not 127.0.0.1.
      if (URL.parse(`${protocol}//${request.headers.host}`)?.host !== host) {
        return reply.redirect(`${origin}${AUTH_PATH}/google/start?${new URLSearchParams({ next })}`);
      }
      const { url, browserToken } = await client.start(next);
      shortLived(reply, FLOW_COOKIE, browserToken);
      return reply.redirect(url);
    });

    app.get('/google/callback', browserOnly, async (request, reply) => {
      const client = requireGoogle();
      const result = await client.finish(readCookie(request, FLOW_COOKIE), parse(callbackSchema, request.query));
      shortLived(reply, FLOW_COOKIE, '');
      const back = (error: string) => reply.redirect(`/login?${new URLSearchParams({ error, next: result.next })}`);
      if ('error' in result) {
        request.log.warn(`Google sign-in failed: ${result.reason}`);
        return back(result.error);
      }
      const outcome = await auth.signInWithGoogle(result.profile, addressOf(request)).catch((error: unknown) => {
        if (error instanceof RetryLater && error.code === 'TOO_MANY_REQUESTS') return null;
        throw error;
      });
      if (outcome === null) {
        request.log.warn('Google sign-in failed: too many new accounts from this address');
        return back('google_too_many');
      }
      if (outcome.kind === 'conflict') {
        request.log.warn('Google sign-in failed: the email address belongs to an account linked to another Google account');
        return back('google_failed');
      }
      if (outcome.kind === 'link-required') {
        shortLived(reply, LINK_COOKIE, outcome.linkToken);
        return back('google_link_required');
      }
      try {
        await signIn(request, reply, outcome.userId, { googleSub: outcome.googleSub });
      } catch (error) {
        if (!(error instanceof AppError && error.code === 'INVALID_CREDENTIALS')) throw error;
        request.log.warn('Google sign-in failed: the Google link was removed while it was under way');
        return back('google_failed');
      }
      return reply.redirect(result.next);
    });
  };
}
