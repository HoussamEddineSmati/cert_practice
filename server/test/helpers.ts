/** Builds throw-away content directories and apps. Tests never touch the real content or database. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { inject } from 'vitest';
import type {
  Answer,
  AttemptConfig,
  AttemptSession,
  BankQuestion,
  Certification,
  Option,
  QuestionType,
  SessionQuestion,
} from '../../shared/contract.js';
import { buildApp } from '../src/app.js';
import { seededRng } from '../src/domain/random.js';
import { databaseFor, hosted } from './driver.js';

export const EXAM = 'AI-200';
export const OTHER = 'AZ-900';

export function certification(examCode: string, level: Certification['level'], weights: [number, number][]): Certification {
  const prefix = examCode.toLowerCase();
  return {
    examCode,
    title: `${examCode} certification`,
    examTitle: `${examCode} exam`,
    level,
    description: 'Fixture certification',
    status: 'active',
    retirementDate: null,
    durationMinutes: 100,
    durationSource: 'certification-page',
    passingScore: 700,
    skillsMeasuredAsOf: '2026-01-01',
    upcomingChange: null,
    prerequisites: null,
    certificationUrl: 'https://learn.microsoft.com/credentials/',
    studyGuideUrl: 'https://learn.microsoft.com/credentials/',
    lastVerified: '2026-12-01',
    domains: weights.map(([weightMin, weightMax], d) => ({
      id: `${prefix}-d${d + 1}`,
      name: `Domain ${d + 1}`,
      weightMin,
      weightMax,
      objectives: [1, 2].map((o) => ({ id: `${prefix}-d${d + 1}-o${o}`, name: `Objective ${d + 1}.${o}`, skills: [] })),
    })),
  };
}

export const catalog = [
  certification(EXAM, 'Associate', [
    [40, 60],
    [20, 30],
    [20, 30],
  ]),
  certification(OTHER, 'Fundamentals', [[100, 100]]),
];

export const letters = ['a', 'b', 'c', 'd'];
export const fourOptions = (label: string) => letters.map((id) => ({ id, text: `${label} option ${id}` }));

/** Secret strings that must never show up while an attempt is running. */
export const SECRET = 'SECRET-';

export function generated(
  number: number,
  extra: Partial<BankQuestion> & { domain?: number; examCode?: string } = {},
): Record<string, unknown> {
  const { domain = 1, examCode = EXAM, ...overrides } = extra;
  const prefix = examCode.toLowerCase();
  const id = `${prefix}-g${String(number).padStart(3, '0')}`;
  return {
    id,
    examCode,
    origin: 'generated',
    source: null,
    type: 'single',
    stem: `Stem of ${id}`,
    options: fourOptions(id),
    selectCount: null,
    groupId: null,
    domainId: `${prefix}-d${domain}`,
    objectiveId: `${prefix}-d${domain}-o1`,
    difficulty: 'medium',
    topic: 'Fixture',
    key: { type: 'choice', optionIds: ['b'] },
    explanation: `${SECRET}explanation ${id}`,
    optionNotes: { a: `${SECRET}note ${id}` },
    references: [{ title: `${SECRET}reference`, url: 'https://learn.microsoft.com/azure/' }],
    validation: {
      status: 'verified',
      note: 'fixture',
      checkedAt: '2026-12-01',
      corrections: [],
      evidence: [{ url: 'https://learn.microsoft.com/azure/', quote: `${SECRET}quote of at least twenty characters` }],
    },
    ...overrides,
  };
}

export const typedQuestions: Record<QuestionType, Record<string, unknown>> = {
  single: generated(901),
  multiple: generated(902, { type: 'multiple', selectCount: 2, key: { type: 'choice', optionIds: ['a', 'c'] } }),
  'true-false': generated(903, {
    type: 'true-false',
    options: [
      { id: 'a', text: 'True' },
      { id: 'b', text: 'False' },
    ],
    key: { type: 'choice', optionIds: ['a'] },
    optionNotes: {},
  }),
  'yes-no': generated(904, {
    type: 'yes-no',
    options: [
      { id: 'a', text: 'Yes' },
      { id: 'b', text: 'No' },
    ],
    key: { type: 'choice', optionIds: ['b'] },
    optionNotes: {},
  }),
  matching: generated(905, {
    type: 'matching',
    prompts: [
      { id: 'p1', text: 'First prompt' },
      { id: 'p2', text: 'Second prompt' },
    ],
    key: { type: 'matching', pairs: { p1: 'a', p2: 'c' } },
  }),
  ordering: generated(906, {
    type: 'ordering',
    selectCount: 3,
    key: { type: 'ordering', order: ['c', 'a', 'd'] },
  }),
};

export const imported = (number: number) => ({
  id: `ai-200-q${String(number).padStart(3, '0')}`,
  number,
  topic: 'Imported fixture',
  type: 'single',
  stem: `Imported stem ${number}\n    indented code line`,
  options: fourOptions(`imported ${number}`),
  selectCount: null,
  domainHeading: 'Domain 2: Something',
  key: { type: 'choice', optionIds: ['a'] },
  explanation: `${SECRET}imported explanation ${number}`,
});

export const overlayEntry = (number: number, extra: Record<string, unknown> = {}) => ({
  id: `ai-200-q${String(number).padStart(3, '0')}`,
  status: 'verified',
  note: 'checked',
  checkedAt: '2026-12-29',
  domainId: 'ai-200-d2',
  objectiveId: 'ai-200-d2-o1',
  difficulty: 'easy',
  corrections: [],
  patch: {},
  optionNotes: {},
  references: [],
  evidence: [{ url: 'https://learn.microsoft.com/azure/', quote: 'a quote that is long enough' }],
  ...extra,
});

export interface Fixture {
  questions?: unknown[];
  groups?: unknown[];
  imported?: unknown[];
  overlay?: unknown[];
  certifications?: unknown[];
  /** content/samples.json */
  samples?: unknown;
}

const tempDirs: string[] = [];

export function tempDir(): string {
  const dir = mkdtempSync(path.join(inject('tempRoot'), 'test-'));
  tempDirs.push(dir);
  return dir;
}

export function removeTempDirs(): void {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      // A file libSQL still holds; global-setup removes it at the end.
      if (!hosted) throw error;
    }
  }
}

export function writeJson(root: string, name: string, value: unknown): void {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), typeof value === 'string' ? value : JSON.stringify(value));
}

export function writeContent(fixture: Fixture): string {
  const root = tempDir();
  writeJson(root, 'catalog.json', { certifications: fixture.certifications ?? catalog });
  if (fixture.imported) {
    writeJson(root, 'questions/ai-200.imported.json', {
      examCode: EXAM,
      sourceFiles: { questions: 'q.docx', answers: 'a.docx' },
      questions: fixture.imported,
    });
  }
  if (fixture.overlay) writeJson(root, 'validation/ai-200-001.json', { examCode: EXAM, entries: fixture.overlay });
  writeJson(root, 'generated/ai-200-a.json', { examCode: EXAM, groups: fixture.groups ?? [], questions: fixture.questions ?? [] });
  if (fixture.samples !== undefined) writeJson(root, 'samples.json', fixture.samples);
  return root;
}

export class FakeClock {
  private time = Date.parse('2026-12-29T10:00:00.000Z');
  readonly now = (): Date => new Date(this.time);
  advance(seconds: number): void {
    this.time += seconds * 1000;
  }
}

export const config = (extra: Partial<AttemptConfig> = {}): AttemptConfig => ({
  examCode: EXAM,
  mode: 'custom',
  domainIds: [],
  objectiveIds: [],
  difficulties: [],
  questionCount: 10,
  timeLimitMinutes: null,
  shuffleQuestions: true,
  shuffleOptions: true,
  study: false,
  ...extra,
});

export const PASSWORD = 'a long test password';
export const OWNER = 'owner@example.com';

/** The `name=value` of a cookie the response sets, ready to send back. */
export function cookieFrom(response: { headers: Record<string, unknown> }, name = 'azp_session'): string {
  const header = response.headers['set-cookie'];
  const found = [header].flat().find((value) => typeof value === 'string' && value.startsWith(`${name}=`));
  if (typeof found !== 'string') throw new Error(`no ${name} cookie was set`);
  return found.split(';')[0]!;
}

export async function signUp(app: FastifyInstance, email = OWNER, headers: Record<string, string> = {}): Promise<string> {
  const payload = { name: email.split('@')[0]!, email, password: PASSWORD };
  const response = await app.inject({ method: 'POST', url: '/api/auth/signup', headers, payload });
  if (response.statusCode !== 201) throw new Error(`could not sign up: ${response.body}`);
  return cookieFrom(response);
}

/** Calls the API as whoever holds `cookie`; nobody when it is empty. */
export const client =
  (app: FastifyInstance, cookie = '') =>
  async <T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const response = await app.inject({
      method,
      url: `/api${url}`,
      headers: cookie ? { cookie } : {},
      ...(body === undefined ? {} : { payload: body as object }),
    });
    return { status: response.statusCode, body: (response.body === '' ? undefined : response.json()) as T };
  };

export interface Harness {
  app: FastifyInstance;
  /** The session of the first account, which owns the data and is an administrator. */
  cookie: string;
  clock: FakeClock;
  contentDir: string;
  dbPath: string;
  request<T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<{ status: number; body: T }>;
  start(extra?: Partial<AttemptConfig>): Promise<AttemptSession>;
  answer(attemptId: string, questionId: string, answer: Answer | null, flagged?: boolean): Promise<{ status: number; body: any }>;
  restart(): Promise<Harness>;
}

export async function harness(
  fixture: Fixture,
  existing?: { contentDir: string; dbPath: string; clock: FakeClock; cookie?: string },
): Promise<Harness> {
  const contentDir = existing?.contentDir ?? writeContent(fixture);
  const dbPath = existing?.dbPath ?? path.join(tempDir(), 'test.db');
  const clock = existing?.clock ?? new FakeClock();
  const app = await buildApp({
    ...databaseFor(dbPath),
    config: { contentDir, dbPath, webDist: path.join(contentDir, 'no-web') },
    clock: clock.now,
    rng: seededRng(7),
  });

  const cookie = existing?.cookie ?? (await signUp(app));
  const request: Harness['request'] = client(app, cookie);
  return {
    app,
    cookie,
    clock,
    contentDir,
    dbPath,
    request,
    async start(extra) {
      const response = await request<AttemptSession>('POST', '/attempts', config(extra));
      if (response.status !== 201) throw new Error(`could not start: ${JSON.stringify(response.body)}`);
      return response.body;
    },
    answer: (attemptId, questionId, answer, flagged = false) =>
      request('PUT', `/attempts/${attemptId}/items/${questionId}`, { answer, flagged }),
    async restart() {
      await app.close();
      return harness(fixture, { contentDir, dbPath, clock, cookie });
    },
  };
}

export const choose = (...optionIds: string[]): Answer => ({ type: 'choice', optionIds });

/** A fixture's matching or ordering key in the ids of one attempt, found through the texts. */
export function attemptKey(shown: Pick<SessionQuestion, 'options' | 'prompts'>, fixture: Record<string, unknown>): Answer {
  const bank = fixture as unknown as BankQuestion;
  const translate = (from: Option[], to: Option[], id: string) => to.find((o) => o.text === from.find((f) => f.id === id)!.text)!.id;
  const option = (id: string) => translate(bank.options, shown.options, id);
  if (bank.key.type === 'ordering') return { type: 'ordering', order: bank.key.order.map(option) };
  if (bank.key.type !== 'matching') return bank.key;
  return {
    type: 'matching',
    pairs: Object.fromEntries(Object.entries(bank.key.pairs).map(([p, o]) => [translate(bank.prompts!, shown.prompts!, p), option(o)])),
  };
}

/** Replaces the generated content of a running harness and boots it again. */
export async function reload(h: Harness, fixture: Fixture): Promise<Harness> {
  writeJson(h.contentDir, 'catalog.json', { certifications: fixture.certifications ?? catalog });
  writeJson(h.contentDir, 'generated/ai-200-a.json', { examCode: EXAM, groups: fixture.groups ?? [], questions: fixture.questions ?? [] });
  return h.restart();
}

/** `count` generated questions numbered from `from`. */
export const many = (from: number, count: number, extra: Parameters<typeof generated>[1] = {}) =>
  Array.from({ length: count }, (_, i) => generated(from + i, extra));

export const group = (id: string, kind: 'scenario' | 'case-study' = 'scenario') => ({
  id,
  kind,
  title: id,
  sections: [{ title: 'Overview', body: 'Text' }],
});
