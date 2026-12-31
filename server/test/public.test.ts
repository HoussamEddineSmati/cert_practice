/** What needs no account: the certification detail and the free sample. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { CertificationDetail, CertificationSummary, SampleQuiz } from '../../shared/contract.js';
import { buildApp } from '../src/app.js';
import { loadContent } from '../src/content/loader.js';
import type { Database } from '../src/db/database.js';
import { BankRepository } from '../src/repo/bank.js';
import { CatalogService, PUBLIC_CACHE_MS } from '../src/services/catalog.js';
import { openTestDatabase } from './driver.js';
import {
  choose,
  client,
  EXAM,
  FakeClock,
  generated,
  group,
  harness,
  imported,
  OTHER,
  overlayEntry,
  reload,
  removeTempDirs,
  SECRET,
  signUp,
  tempDir,
  typedQuestions,
  writeContent,
  type Fixture,
  type Harness,
} from './helpers.js';

const open: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const resource of open.splice(0)) await resource.close();
});
afterAll(removeTempDirs);

const SCENARIO = 'ai-200-scn-1';
const WHOLE = ['ai-200-g001', 'ai-200-g002', 'ai-200-g003', 'ai-200-g011', 'ai-200-g012'];
const fixture: Fixture = {
  groups: [group(SCENARIO)],
  questions: [
    ...[1, 2, 3].map((n) => generated(n, { groupId: SCENARIO })),
    generated(11),
    generated(12, { domain: 2 }),
    typedQuestions.matching,
    typedQuestions.ordering,
  ],
  imported: [imported(1)],
  overlay: [overlayEntry(1)],
  samples: { [EXAM]: WHOLE },
};

async function start(extra: Fixture = {}): Promise<Harness> {
  const h = await harness({ ...fixture, ...extra });
  open.push({ close: () => h.app.close() });
  return h;
}

const anonymous = (app: FastifyInstance) => client(app);
const sampleOf = async (app: FastifyInstance, exam = EXAM) => anonymous(app)<SampleQuiz>('GET', `/sample/${exam}`);
const idsOf = async (app: FastifyInstance) => (await sampleOf(app)).body.questions.map((q) => q.id);
/** `sampleQuestions` of the exam, as the list and both kinds of detail give it. */
async function counted(h: Harness): Promise<number[]> {
  const list = (await anonymous(h.app)<CertificationSummary[]>('GET', '/certifications')).body;
  const signedOut = (await anonymous(h.app)<CertificationDetail>('GET', `/certifications/${EXAM}`)).body;
  const signedIn = (await h.request<CertificationDetail>('GET', `/certifications/${EXAM}`)).body;
  return [list.find((c) => c.examCode === EXAM)!.sampleQuestions, signedOut.sampleQuestions, signedIn.sampleQuestions];
}
const review = (h: Harness, id: string, status: string) =>
  h.request('POST', `/admin/questions/${id}/review`, { status, note: 'checked again' });

describe('the certification detail without an account', () => {
  it('is what a user sees, without anybody’s progress', async () => {
    const h = await start();
    const attempt = await h.start();
    for (const q of attempt.questions) await h.answer(attempt.id, q.id, choose('a'), true);
    await h.request('POST', `/attempts/${attempt.id}/submit`, {});

    const own = (await h.request<CertificationDetail>('GET', `/certifications/${EXAM}`)).body;
    expect(own.incorrectCount).toBeGreaterThan(0);
    expect(own.flaggedCount).toBeGreaterThan(0);

    // Asked for after the owner's, and in either order afterwards: nothing of one user is kept.
    for (const cookie of ['', 'azp_session=forged']) {
      const response = await client(h.app, cookie)<CertificationDetail>('GET', `/certifications/${EXAM}`);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ ...own, incorrectCount: 0, flaggedCount: 0 });
    }
    const other = client(h.app, await signUp(h.app, 'other@example.com'));
    expect((await other('GET', `/certifications/${EXAM}`)).body).toEqual({ ...own, incorrectCount: 0, flaggedCount: 0 });
    expect((await h.request('GET', `/certifications/${EXAM}`)).body).toEqual(own);
  });

  it('takes the exam code in any case and knows no other exam', async () => {
    const h = await start();
    expect((await anonymous(h.app)('GET', '/certifications/ai-200')).body.examCode).toBe(EXAM);
    const missing = await anonymous(h.app)('GET', '/certifications/NOPE-1');
    expect([missing.status, missing.body.error.code]).toEqual([404, 'NOT_FOUND']);
  });
});

describe('the free sample', () => {
  it('carries the answers, field by field, to anyone', async () => {
    const h = await start();
    const { status, body } = await sampleOf(h.app);
    expect(status).toBe(200);
    expect(body).toMatchObject({ examCode: EXAM, title: `${EXAM} certification` });
    expect(body.groups).toEqual([group(SCENARIO)]);
    expect(body.questions.map((q) => q.id)).toEqual(WHOLE);
    const source = generated(12, { domain: 2 }) as any;
    expect(body.questions.at(-1)).toEqual({
      id: 'ai-200-g012',
      type: 'single',
      stem: source.stem,
      options: source.options,
      selectCount: null,
      groupId: null,
      topic: 'Fixture',
      explanation: source.explanation,
      optionNotes: source.optionNotes,
      references: source.references,
      key: { type: 'choice', optionIds: ['b'] },
      domainName: 'Domain 2',
    });
    // Neither the review, its evidence, nor anything else of the bank question.
    expect(JSON.stringify(body)).not.toContain(`${SECRET}quote`);
    expect(await counted(h)).toEqual([5, 5, 5]);

    expect((await sampleOf(h.app, 'ai-200')).body).toEqual(body);
    for (const exam of [OTHER, 'NOPE-1']) {
      const missing = await sampleOf(h.app, exam);
      expect([missing.status, (missing.body as any).error.code], exam).toEqual([404, 'NOT_FOUND']);
    }
  });

  it('leaves out what may not be in it, says so, and still starts', async () => {
    const ids = [
      'ai-200-q001', // imported: verified and eligible, and still never public
      'ai-200-g905', // matching
      'ai-200-g906', // ordering
      'ai-200-g999', // no such question
      42,
      'ai-200-g011',
      'ai-200-g011', // twice
      'ai-200-g001', // two of the three of the scenario
      'ai-200-g002',
    ];
    const samples = { [EXAM]: ids, [OTHER]: ['ai-200-g012'], 'NOPE-1': ['ai-200-g012'] };
    const { issues } = loadContent(writeContent({ ...fixture, samples }));
    const reported = issues.filter((i) => i.file === 'samples.json');
    expect(reported.map((i) => [i.level, i.id])).toEqual(
      ['ai-200-q001', 'ai-200-g905', 'ai-200-g906', 'ai-200-g999', '42', 'ai-200-g011', SCENARIO, 'ai-200-g012', 'NOPE-1'].map((id) => [
        'error',
        id,
      ]),
    );
    expect(reported[0]!.message).toContain('generated');
    expect(reported.find((i) => i.id === SCENARIO)!.message).toContain('ai-200-g003');

    const h = await start({ samples });
    expect(await idsOf(h.app)).toEqual(['ai-200-g011']);
    expect((await sampleOf(h.app)).body.groups).toEqual([]);
    expect((await sampleOf(h.app, OTHER)).status).toBe(404);
  });

  const member = generated(2, { groupId: SCENARIO });
  const lost: [string, string, unknown][] = [
    ['is unreadable', 'ai-200-g002', { ...member, stem: '' }],
    ['has the id of an earlier question', 'ai-200-g012', { ...member, id: 'ai-200-g012' }],
    ['has the id of an imported question', 'ai-200-q001', { ...member, id: 'ai-200-q001' }],
  ];
  const cases = lost.flatMap(([why, id, entry]) => [
    { why, listed: 'listed', entry, ids: ['ai-200-g001', id, 'ai-200-g003', 'ai-200-g011'] },
    { why, listed: 'not listed', entry, ids: ['ai-200-g001', 'ai-200-g003', 'ai-200-g011'] },
  ]);

  it.each(cases)('drops the whole group when a member $why and is $listed', async ({ entry, ids }) => {
    const extra: Fixture = {
      questions: [
        generated(1, { groupId: SCENARIO }),
        generated(12),
        entry,
        generated(3, { groupId: SCENARIO }),
        generated(11),
      ],
      samples: { [EXAM]: ids },
    };
    const { issues } = loadContent(writeContent({ ...fixture, ...extra }));
    expect(issues.filter((i) => i.file === 'samples.json' && i.id === SCENARIO)).toHaveLength(1);

    const h = await start(extra);
    const { body } = await sampleOf(h.app);
    expect(body.groups).toEqual([]);
    expect(body.questions.filter((q) => q.groupId === SCENARIO)).toEqual([]);
    expect(body.questions.map((q) => q.id)).toContain('ai-200-g011');
  });

  it.each([['not an object', ['ai-200-g011']], ['not JSON', '{']])('offers none when the file is %s', async (_label, samples) => {
    const content = loadContent(writeContent({ ...fixture, samples }));
    expect(content.samples.size).toBe(0);
    expect(content.issues.some((i) => i.level === 'error' && i.file === 'samples.json')).toBe(true);
    const h = await start({ samples });
    expect((await sampleOf(h.app)).status).toBe(404);
  });

  it('keeps out what may not be shown also when the list was not checked', async () => {
    const h = await start();
    const bundle = { examCode: EXAM, groups: [], questions: [generated(500)] };
    expect((await h.request('POST', '/admin/import', bundle)).status).toBe(200);
    const db = await openTestDatabase(h.dbPath);
    open.push(db);
    const entry = (id: string, groupId: string | null = null) => ({ id, groupId });
    const unchecked = [
      entry('ai-200-q001'), // imported
      entry('ai-200-g500'), // brought in by an administrator, not the project's own content
      entry('ai-200-g905'),
      entry('ai-200-g001'), // listed without its group
      entry('ai-200-g002', SCENARIO),
      entry('ai-200-g003', SCENARIO),
      entry('ai-200-g404', SCENARIO), // gone, and with it the rest of the group
      entry('ai-200-g011'),
    ];
    const certifications = new Map(loadContent(h.contentDir).certifications.map((c) => [c.examCode, c]));
    const samples = new Map([
      [EXAM, unchecked],
      [OTHER, [entry('ai-200-g012')]], // another exam's question
    ]);
    const services = { bank: new BankRepository(db), certifications, clock: new FakeClock().now };
    const service = new CatalogService(services, { ...loadContent(h.contentDir), samples });
    const quiz = await service.sample(EXAM);
    expect(quiz!.questions.map((q) => q.id)).toEqual(['ai-200-g011']);
    expect(quiz!.groups).toEqual([]);
    expect(await service.sample(OTHER)).toBeNull();
  });

  it('drops a question an administrator withdraws, with its whole group, at once', async () => {
    const h = await start();
    expect(await counted(h)).toEqual([5, 5, 5]);
    await review(h, 'ai-200-g002', 'outdated');
    expect(await idsOf(h.app)).toEqual(['ai-200-g011', 'ai-200-g012']);
    expect((await sampleOf(h.app)).body.groups).toEqual([]);
    expect(await counted(h)).toEqual([2, 2, 2]);

    await review(h, 'ai-200-g011', 'needs-review');
    await review(h, 'ai-200-g012', 'needs-review');
    expect((await sampleOf(h.app)).status).toBe(404);
    expect(await counted(h)).toEqual([0, 0, 0]);

    await review(h, 'ai-200-g002', 'verified');
    expect(await idsOf(h.app)).toEqual(['ai-200-g001', 'ai-200-g002', 'ai-200-g003']);
  });

  it('drops the group of a question the content does not approve, or that is broken', async () => {
    const h = await start();
    const members = (second: Record<string, unknown>) => [
      generated(1, { groupId: SCENARIO }),
      second,
      generated(3, { groupId: SCENARIO }),
      generated(11),
    ];
    const unapproved = generated(2, { groupId: SCENARIO }) as any;
    unapproved.validation.status = 'needs-review';
    const broken = { ...generated(2, { groupId: SCENARIO }), difficulty: 'impossible' };
    for (const second of [unapproved, broken]) {
      const next = await reload(h, { ...fixture, questions: members(second) });
      open.push({ close: () => next.app.close() });
      expect(await idsOf(next.app)).toEqual(['ai-200-g011']);
    }
  });

  it('asks the database once, however many visitors, until the answer is stale, and writes nothing', async () => {
    const contentDir = writeContent(fixture);
    const dbPath = path.join(tempDir(), 'sample.db');
    const clock = new FakeClock();
    let db!: Database;
    const app = await buildApp({
      database: async () => (db = await openTestDatabase(dbPath)),
      config: { contentDir, dbPath, webDist: path.join(contentDir, 'no-web') },
      clock: clock.now,
    });
    open.push(app);
    const spies = (['all', 'get', 'run', 'batch', 'transaction'] as const).map((name) => vi.spyOn(db, name));
    const calls = () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    const visit = () =>
      Promise.all(
        ['/certifications', `/certifications/${EXAM}`, `/sample/${EXAM}`].flatMap((url) =>
          Array.from({ length: 5 }, () => anonymous(app)('GET', url)),
        ),
      );

    expect(new Set((await visit()).map((r) => r.status))).toEqual(new Set([200]));
    const first = calls();
    // One count, one pool and its types, and one sample.
    expect(first).toBe(4);
    clock.advance(PUBLIC_CACHE_MS / 1000 - 1);
    await visit();
    // Nor does a made-up session make the sample look anyone up.
    await client(app, 'azp_session=forged')('GET', `/sample/${EXAM}`);
    expect(calls()).toBe(first);
    clock.advance(1);
    await visit();
    expect(calls()).toBe(2 * first);
    expect(spies[2]).not.toHaveBeenCalled();
    expect(spies[4]).not.toHaveBeenCalled();
  });

  it('does not keep a failed answer', async () => {
    const contentDir = writeContent(fixture);
    const dbPath = path.join(tempDir(), 'sample.db');
    let db!: Database;
    const app = await buildApp({
      database: async () => (db = await openTestDatabase(dbPath)),
      config: { contentDir, dbPath, webDist: path.join(contentDir, 'no-web') },
    });
    open.push(app);
    const batch = vi.spyOn(db, 'batch').mockRejectedValueOnce(new Error('Database: gone'));
    expect((await sampleOf(app)).status).toBe(500);
    expect((await sampleOf(app)).status).toBe(200);
    expect(batch).toHaveBeenCalledTimes(2);
  });
});

describe('the sample of the real content', () => {
  it('lists seven sound questions of the project’s own for each exam', () => {
    const content = loadContent(fileURLToPath(new URL('../../content', import.meta.url)));
    expect(content.issues.filter((i) => i.file === 'samples.json')).toEqual([]);
    expect([...content.samples].map(([exam, entries]) => [exam, entries.length])).toEqual([
      ['AI-200', 7],
      ['AI-901', 7],
      ['AZ-900', 7],
      ['DP-900', 7],
    ]);
    const origin = new Map(content.questions.map((q) => [q.question.id, q.question.origin]));
    for (const { id } of [...content.samples.values()].flat()) expect(origin.get(id), id).toBe('generated');
  });

});
