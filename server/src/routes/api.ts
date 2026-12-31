/**
 * The application's HTTP routes; sign-in is in auth.ts. Handlers only parse input and call a service.
 * A route needs a signed-in user unless it is marked public, and one under /admin an administrator.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { difficultySchema, statusSchema, typeSchema } from '../content/schema.js';
import { notFound, unauthenticated } from '../errors.js';
import type { UserRecord } from '../repo/accounts.js';
import type { AdminService } from '../services/admin.js';
import type { CatalogService } from '../services/catalog.js';
import type { ProgressService } from '../services/progress.js';
import type { SessionService } from '../services/sessions.js';
import { optional, parse } from './validate.js';

const IMPORT_BODY_LIMIT = 5 * 1024 * 1024;

const shortText = z.string().max(100);

const attemptConfigSchema = z.object({
  examCode: shortText,
  mode: z.enum(['full', 'custom', 'incorrect', 'flagged']),
  domainIds: z.array(shortText).max(50),
  objectiveIds: z.array(shortText).max(200),
  difficulties: z.array(difficultySchema).max(3),
  questionCount: z.number().int().min(1).max(150),
  timeLimitMinutes: z.number().int().min(1).max(240).nullable(),
  shuffleQuestions: z.boolean(),
  shuffleOptions: z.boolean(),
  study: z.boolean().default(false),
});

/** The answer itself is checked by the question's type module. */
const itemSchema = z.object({ answer: z.object({}).loose().nullable(), flagged: z.boolean() });
const checkSchema = z.object({ answer: z.object({}).loose().nullable() });

const attemptQuerySchema = z.object({
  examCode: optional(shortText),
  status: optional(z.enum(['in-progress', 'submitted'])),
});

const questionQuerySchema = z.object({
  examCode: optional(shortText),
  status: optional(statusSchema),
  type: optional(typeSchema),
  origin: optional(z.enum(['imported', 'generated'])),
  domainId: optional(shortText),
  q: optional(z.string().max(200)),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
});

const logQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
});

const reviewSchema = z.object({ status: statusSchema, note: z.string().trim().min(1, 'a note is required').max(2_000) });
const retakeSchema = z.object({ sameQuestions: z.boolean() });
const resetSchema = z.object({ examCode: shortText.nullable(), confirm: z.literal('RESET') });
const importQuerySchema = z.object({ dryRun: optional(z.enum(['true', 'false'])) });

type ById = { Params: { id: string } };
type ByExam = { Params: { examCode: string } };

/** The hook in app.ts has already turned away requests without a user; this keeps the type honest. */
function signedIn(request: FastifyRequest): UserRecord {
  if (!request.user) throw unauthenticated();
  return request.user;
}
const userId = (request: FastifyRequest): string => signedIn(request).id;

export function apiRoutes(
  sessions: SessionService,
  progress: ProgressService,
  catalog: CatalogService,
  admin: AdminService,
  healthy: () => Promise<boolean>,
) {
  return async (app: FastifyInstance): Promise<void> => {
    const open = { config: { public: true } };
    app.get('/health', open, async (_request, reply) => {
      const ok = await healthy();
      reply.code(ok ? 200 : 503);
      return { ok };
    });

    app.get('/certifications', open, async () => catalog.summaries());
    app.get<ByExam>('/certifications/:examCode', open, async (request) => {
      const examCode = request.params.examCode.toUpperCase();
      return request.user ? progress.certification(request.user.id, examCode) : catalog.publicDetail(examCode);
    });
    app.get<ByExam>('/sample/:examCode', open, async (request) => {
      const quiz = await catalog.sample(request.params.examCode.toUpperCase());
      if (!quiz) throw notFound('Sample');
      return quiz;
    });

    app.post('/attempts', async (request, reply) => {
      reply.code(201);
      return sessions.create(userId(request), parse(attemptConfigSchema, request.body));
    });
    app.get('/attempts', async (request) => sessions.list(userId(request), parse(attemptQuerySchema, request.query)));
    app.get<ById>('/attempts/:id', async (request) => sessions.session(userId(request), request.params.id));
    app.put<{ Params: { id: string; questionId: string } }>('/attempts/:id/items/:questionId', async (request) => {
      const { answer, flagged } = parse(itemSchema, request.body);
      return sessions.saveItem(userId(request), request.params.id, request.params.questionId, answer, flagged);
    });
    app.post<{ Params: { id: string; questionId: string } }>('/attempts/:id/items/:questionId/check', async (request) => {
      const { answer } = parse(checkSchema, request.body);
      return sessions.check(userId(request), request.params.id, request.params.questionId, answer);
    });
    app.post<ById>('/attempts/:id/submit', async (request) => sessions.submit(userId(request), request.params.id));
    app.get<ById>('/attempts/:id/result', async (request) => sessions.result(userId(request), request.params.id));
    app.post<ById>('/attempts/:id/retake', async (request, reply) => {
      const { sameQuestions } = parse(retakeSchema, request.body);
      reply.code(201);
      return sessions.retake(userId(request), request.params.id, sameQuestions);
    });
    app.delete<ById>('/attempts/:id', async (request, reply) => {
      await sessions.discard(userId(request), request.params.id);
      return reply.code(204).send();
    });

    app.get('/dashboard', async (request) => progress.dashboard(userId(request)));
    app.post('/progress/reset', async (request) =>
      progress.reset(userId(request), parse(resetSchema, request.body).examCode),
    );

    app.get('/admin/summary', async () => admin.summary());
    app.get('/admin/log', async (request) => {
      const { page, pageSize } = parse(logQuerySchema, request.query);
      return admin.log(page, pageSize);
    });
    app.get('/admin/questions', async (request) => admin.list(parse(questionQuerySchema, request.query)));
    app.get<ById>('/admin/questions/:id', async (request) => admin.detail(request.params.id));
    app.post<ById>('/admin/questions/:id/review', async (request) => {
      const { status, note } = parse(reviewSchema, request.body);
      return admin.review(signedIn(request), request.params.id, status, note);
    });
    app.post('/admin/import', { bodyLimit: IMPORT_BODY_LIMIT }, async (request, reply) => {
      const dryRun = parse(importQuerySchema, request.query).dryRun === 'true';
      const report = await admin.import(signedIn(request), request.body, dryRun);
      if (!report.ok) reply.code(422);
      return report;
    });
  };
}
