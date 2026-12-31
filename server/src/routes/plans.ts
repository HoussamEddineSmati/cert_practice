/**
 * Study plans, the reminder job and unsubscribing. Three of these are reached without a session: the
 * job proves itself with CRON_SECRET, and the two ways to unsubscribe with the token from a message.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { hasBearer } from '../access.js';
import { canonicalTimeZone, isDate, isTimeZone } from '../domain/plans.js';
import { AppError, notFound, unauthenticated } from '../errors.js';
import type { PlanService } from '../services/plans.js';
import { ONE_CLICK_PATH, type ReminderService } from '../services/reminders.js';
import { parse } from './validate.js';

/** The job's route: the one that CRON_SECRET opens in place of the shared password. */
export const CRON_ROUTE = '/api/cron/reminders';
/** A mail client sends no Origin, and no cookie counts here. */
export const ONE_CLICK_ROUTE = ONE_CLICK_PATH;

const planSchema = z.object({
  targetDate: z.string().refine(isDate, 'expected a date as YYYY-MM-DD'),
  days: z
    .array(z.number().int().min(0).max(6))
    .min(1, 'choose at least one day')
    .max(7)
    .transform((days) => [...new Set(days)].sort((a, b) => a - b)),
  questionsPerDay: z.number().int().min(5).max(100),
  reminders: z.boolean(),
  timeZone: z
    .string()
    .max(64)
    .refine(isTimeZone, 'expected an IANA time zone such as Europe/Paris')
    .transform(canonicalTimeZone),
});

const tokenSchema = z.object({ token: z.string().min(1).max(200) });

type ByExam = { Params: { examCode: string } };

const userId = (request: FastifyRequest): string => {
  if (!request.user) throw unauthenticated();
  return request.user.id;
};

export function planRoutes(plans: PlanService, reminders: ReminderService, cronSecret: string | null) {
  return async (app: FastifyInstance): Promise<void> => {
    const open = { config: { public: true } };

    app.get('/plans', async (request) => plans.list(userId(request)));
    app.put<ByExam>('/plans/:examCode', async (request) =>
      plans.save(userId(request), request.params.examCode.toUpperCase(), parse(planSchema, request.body)),
    );
    app.delete<ByExam>('/plans/:examCode', async (request, reply) => {
      await plans.delete(userId(request), request.params.examCode.toUpperCase());
      return reply.code(204).send();
    });

    app.post('/reminders/unsubscribe', open, async (request, reply) => {
      await reminders.unsubscribe(parse(tokenSchema, request.body).token);
      return reply.code(204).send();
    });

    // No HEAD twin: a GET here sends mail.
    app.get('/cron/reminders', { ...open, exposeHeadRoute: false }, async (request) => {
      if (cronSecret === null) throw notFound('Reminders');
      if (!hasBearer(request.headers.authorization, cronSecret)) {
        throw new AppError(401, 'UNAUTHORIZED', 'The job secret is required');
      }
      return reminders.run();
    });

    await app.register(async (child) => {
      // RFC 8058 posts a form, which says nothing that is needed here.
      child.removeAllContentTypeParsers();
      child.addContentTypeParser('*', { parseAs: 'string' }, (_request, _body, done) => done(null, undefined));

      child.post('/reminders/one-click', open, async (request, reply) => {
        await reminders.unsubscribe(parse(tokenSchema, request.query).token);
        return reply.code(204).send();
      });
      // Opened in a browser instead: on to the page, which asks before it changes anything.
      child.get('/reminders/one-click', { ...open, exposeHeadRoute: false }, async (request, reply) => {
        const { token } = parse(tokenSchema, request.query);
        return reply.redirect(`/unsubscribe#token=${encodeURIComponent(token)}`);
      });
    });
  };
}
