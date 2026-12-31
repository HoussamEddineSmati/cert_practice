/** The account page: name, sessions, and two-step sign-in. All of it needs a session. */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { nameSchema } from '../domain/account.js';
import { unauthenticated } from '../errors.js';
import type { SessionRecord, UserRecord } from '../repo/accounts.js';
import type { AuthService } from '../services/auth.js';
import type { TwoFactorService } from '../services/two-factor.js';
import type { AuthStates } from './auth.js';
import { parse } from './validate.js';

const nameBody = z.object({ name: nameSchema });
const setupSchema = z.object({ password: z.string().min(1).max(200).optional() });
/** What the code is, the service decides: a wrong shape is a wrong code, and is counted as one. */
const codeSchema = z.object({ code: z.string().trim().min(1).max(64) });

type ById = { Params: { id: string } };

/** The hook in app.ts has already turned away requests without a user; this keeps the types honest. */
function signedIn(request: FastifyRequest): { user: UserRecord; session: SessionRecord } {
  const { user, authSession } = request;
  if (!user || !authSession) throw unauthenticated();
  return { user, session: authSession };
}

export function accountRoutes(auth: AuthService, twoFactor: TwoFactorService, state: AuthStates) {
  return async (app: FastifyInstance): Promise<void> => {
    app.patch('/account', async (request) => {
      const { user, session } = signedIn(request);
      return state(await auth.rename(user, parse(nameBody, request.body).name), session);
    });

    app.get('/account/sessions', async (request) => {
      const { user, session } = signedIn(request);
      return auth.sessions(user.id, session);
    });
    app.delete<ById>('/account/sessions/:id', async (request, reply) => {
      const { user, session } = signedIn(request);
      await auth.endOtherSession(user.id, request.params.id, session);
      return reply.code(204).send();
    });
    app.post('/account/sessions/end-others', async (request) => {
      const { user, session } = signedIn(request);
      return auth.endOtherSessions(user.id, session);
    });

    app.post('/account/two-factor/setup', async (request) => {
      const { user, session } = signedIn(request);
      return twoFactor.setup(user, session, parse(setupSchema, request.body).password);
    });
    app.post('/account/two-factor/enable', async (request) => {
      const { user, session } = signedIn(request);
      return twoFactor.enable(user, session, parse(codeSchema, request.body).code);
    });
    app.post('/account/two-factor/confirm', async (request) => {
      const { user, session } = signedIn(request);
      return state(user, await twoFactor.confirm(user, session, parse(codeSchema, request.body).code));
    });
    app.post('/account/two-factor/disable', async (request) => {
      const { user, session } = signedIn(request);
      await twoFactor.disable(user, parse(codeSchema, request.body).code);
      return state({ ...user, twoFactorEnabledAt: null }, session);
    });
    app.post('/account/two-factor/recovery-codes', async (request) => {
      const { user } = signedIn(request);
      return twoFactor.replaceRecoveryCodes(user, parse(codeSchema, request.body).code);
    });
  };
}
