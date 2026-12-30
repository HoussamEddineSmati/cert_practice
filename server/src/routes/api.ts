/** All HTTP routes. Handlers only parse input and call a service. */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { difficultySchema, statusSchema, typeSchema } from '../content/schema.js';
import type { AdminService } from '../services/admin.js';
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
});

/** The answer itself is checked by the question's type module. */
const itemSchema = z.object({ answer: z.object({}).loose().nullable(), flagged: z.boolean() });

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

const reviewSchema = z.object({ status: statusSchema, note: z.string().trim().min(1, 'a note is required').max(2_000) });
const retakeSchema = z.object({ sameQuestions: z.boolean() });
const resetSchema = z.object({ examCode: shortText.nullable(), confirm: z.literal('RESET') });
const importQuerySchema = z.object({ dryRun: optional(z.enum(['true', 'false'])) });

type ById = { Params: { id: string } };

export function apiRoutes(sessions: SessionService, progress: ProgressService, admin: AdminService) {
  return async (app: FastifyInstance): Promise<void> => {
    app.get('/health', async () => ({ ok: true }));

    app.get('/certifications', async () => progress.certifications());
    app.get<{ Params: { examCode: string } }>('/certifications/:examCode', async (request) =>
      progress.certification(request.params.examCode),
    );

    app.post('/attempts', async (request, reply) => {
      reply.code(201);
      return sessions.create(parse(attemptConfigSchema, request.body));
    });
    app.get('/attempts', async (request) => sessions.list(parse(attemptQuerySchema, request.query)));
    app.get<ById>('/attempts/:id', async (request) => sessions.session(request.params.id));
    app.put<{ Params: { id: string; questionId: string } }>('/attempts/:id/items/:questionId', async (request) => {
      const { answer, flagged } = parse(itemSchema, request.body);
      return sessions.saveItem(request.params.id, request.params.questionId, answer, flagged);
    });
    app.post<ById>('/attempts/:id/submit', async (request) => sessions.submit(request.params.id));
    app.get<ById>('/attempts/:id/result', async (request) => sessions.result(request.params.id));
    app.post<ById>('/attempts/:id/retake', async (request, reply) => {
      const { sameQuestions } = parse(retakeSchema, request.body);
      reply.code(201);
      return sessions.retake(request.params.id, sameQuestions);
    });
    app.delete<ById>('/attempts/:id', async (request, reply) => {
      sessions.discard(request.params.id);
      return reply.code(204).send();
    });

    app.get('/dashboard', async () => progress.dashboard());
    app.post('/progress/reset', async (request) => progress.reset(parse(resetSchema, request.body).examCode));

    app.get('/admin/summary', async () => admin.summary());
    app.get('/admin/questions', async (request) => admin.list(parse(questionQuerySchema, request.query)));
    app.get<ById>('/admin/questions/:id', async (request) => admin.detail(request.params.id));
    app.post<ById>('/admin/questions/:id/review', async (request) => {
      const { status, note } = parse(reviewSchema, request.body);
      return admin.review(request.params.id, status, note);
    });
    app.post('/admin/import', { bodyLimit: IMPORT_BODY_LIMIT }, async (request, reply) => {
      const dryRun = parse(importQuerySchema, request.query).dryRun === 'true';
      const report = admin.import(request.body, dryRun);
      if (!report.ok) reply.code(422);
      return report;
    });
  };
}
