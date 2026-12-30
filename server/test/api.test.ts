import { connect, type AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type {
  Answer,
  AttemptResult,
  AttemptSession,
  CertificationDetail,
  CertificationSummary,
  Dashboard,
  SessionQuestion,
} from '../../shared/contract.js';
import { buildApp } from '../src/app.js';
import {
  attemptKey,
  choose,
  EXAM,
  generated,
  harness,
  imported,
  OTHER,
  overlayEntry,
  removeTempDirs,
  SECRET,
  signUp,
  typedQuestions,
  writeContent,
  writeJson,
  tempDir,
  type Fixture,
  type Harness,
} from './helpers.js';

const open: Harness[] = [];
const start = async (fixture: Fixture): Promise<Harness> => {
  const h = await harness(fixture);
  open.push(h);
  return h;
};

afterEach(async () => {
  for (const h of open.splice(0)) await h.app.close();
});
afterAll(removeTempDirs);

const groups = [{ id: 'ai-200-case-1', kind: 'case-study', title: 'Case', sections: [{ title: 'Overview', body: 'Text' }] }];

const mixed: Fixture = {
  groups,
  questions: [
    ...Object.values(typedQuestions),
    generated(1, { groupId: 'ai-200-case-1' }),
    generated(2, { groupId: 'ai-200-case-1' }),
  ],
  imported: [imported(1), imported(2)],
  overlay: [
    overlayEntry(1, {
      status: 'corrected',
      patch: { explanation: `${SECRET}patched` },
      corrections: [
        { field: 'explanation', from: `${SECRET}imported explanation 1`, to: `${SECRET}patched`, reason: `${SECRET}reason` },
      ],
    }),
    overlayEntry(2, { status: 'needs-review' }),
  ],
};

/** Ten plain questions: 4 in domain 1, 3 in domain 2, 3 in domain 3; "b" is always right. */
const plain: Fixture = { questions: Array.from({ length: 10 }, (_, i) => generated(i + 1, { domain: i < 4 ? 1 : i < 7 ? 2 : 3 })) };

const FORBIDDEN = ['key', 'explanation', 'optionNotes', 'references', 'corrections', 'validation', 'evidence', 'history', 'source'];

function assertNothingLeaks(value: unknown): void {
  expect(JSON.stringify(value)).not.toContain(SECRET);
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    for (const [name, child] of Object.entries(node)) {
      expect(FORBIDDEN, `property "${name}"`).not.toContain(name);
      walk(child);
    }
  };
  walk(value);
}

const correctAnswer = (question: SessionQuestion): Answer => {
  const typed = Object.values(typedQuestions).find((q) => q.id === question.id);
  return typed ? attemptKey(question, typed) : choose(question.id.startsWith('ai-200-q') ? 'a' : 'b');
};

describe('catalog', () => {
  it('counts only eligible questions', async () => {
    const h = await start(mixed);
    expect((await h.request('GET', '/health')).body).toEqual({ ok: true });
    const list = await h.request<CertificationSummary[]>('GET', '/certifications');
    expect(list.body.map((c) => [c.examCode, c.eligibleQuestions])).toEqual([
      [EXAM, 9],
      [OTHER, 0],
    ]);
    const detail = (await h.request<CertificationDetail>('GET', `/certifications/${EXAM}`)).body;
    expect(detail.eligibleQuestions).toBe(9);
    expect(detail.pool.reduce((n, c) => n + c.count, 0)).toBe(9);
    expect(detail.typeCounts).toMatchObject({ single: 4, matching: 1, ordering: 1 });
    expect(detail.defaults).toEqual({ questionCount: 50, timeLimitMinutes: 100 });
    expect((await h.request('GET', '/certifications/NOPE-1')).status).toBe(404);
    expect((await h.request<CertificationDetail>('GET', `/certifications/${OTHER}`)).body.defaults.questionCount).toBe(40);
  });
});

describe('a full attempt', () => {
  it('runs from creation to dashboard without leaking any answer while open', async () => {
    const h = await start(mixed);
    const session = await h.start({ mode: 'full', questionCount: 50, timeLimitMinutes: 30 });
    expect(session.total).toBe(9);
    expect(session.groups).toHaveLength(1);
    expect(session.questions.some((q) => q.id === 'ai-200-q002')).toBe(false);
    assertNothingLeaks(session);

    const positions = session.questions.map((q, i) => (q.groupId ? i : -1)).filter((i) => i >= 0);
    expect(positions[1]! - positions[0]!).toBe(1);

    for (const question of session.questions) {
      const saved = await h.answer(session.id, question.id, correctAnswer(question), true);
      expect(saved.status).toBe(200);
      assertNothingLeaks(saved.body);
    }
    assertNothingLeaks((await h.request('GET', `/attempts/${session.id}`)).body);
    assertNothingLeaks((await h.request('GET', '/attempts')).body);
    assertNothingLeaks((await h.request('GET', '/dashboard')).body);
    assertNothingLeaks((await h.request('GET', `/certifications/${EXAM}`)).body);
    const early = await h.request('GET', `/attempts/${session.id}/result`);
    expect(early).toMatchObject({ status: 409, body: { error: { code: 'ATTEMPT_IN_PROGRESS' } } });
    assertNothingLeaks(early.body);

    h.clock.advance(90);
    const result = (await h.request<AttemptResult>('POST', `/attempts/${session.id}/submit`, {})).body;
    expect(result).toMatchObject({
      correct: 9,
      total: 9,
      scorePercent: 100,
      passedBenchmark: true,
      benchmarkPercent: 70,
      timeSpentSeconds: 90,
      autoSubmitted: false,
    });
    expect(result.items.find((i) => i.question.id === 'ai-200-q001')!.question).toMatchObject({
      validationStatus: 'corrected',
      explanation: `${SECRET}patched`,
    });
    expect(result.byDomain.reduce((n, a) => n + a.total, 0)).toBe(9);

    // Submitting twice gives the same result.
    h.clock.advance(1000);
    expect((await h.request('POST', `/attempts/${session.id}/submit`, {})).body).toEqual(result);
    expect((await h.request('GET', `/attempts/${session.id}/result`)).body).toEqual(result);

    for (const response of [
      await h.request('GET', `/attempts/${session.id}`),
      await h.answer(session.id, session.questions[0]!.id, null),
      await h.request('DELETE', `/attempts/${session.id}`),
    ]) {
      expect(response).toMatchObject({ status: 409, body: { error: { code: 'ATTEMPT_FINISHED' } } });
      assertNothingLeaks(response.body);
    }

    const dashboard = (await h.request<Dashboard>('GET', '/dashboard')).body;
    expect(dashboard.totals).toEqual({ examsCompleted: 1, questionsAnswered: 9, averageScore: 100, timeSpentSeconds: 90 });
    expect(dashboard.byCertification[0]).toMatchObject({ examCode: EXAM, attempts: 1, questionsSeen: 9, flaggedCount: 9 });
    expect(dashboard.recent).toHaveLength(1);
    expect(dashboard.weakAreas).toEqual([]);
  });

  it('keeps the snapshot when content changes afterwards', async () => {
    const h = await start(plain);
    const session = await h.start();
    await h.request('POST', `/attempts/${session.id}/submit`, {});
    writeJson(h.contentDir, 'generated/ai-200-a.json', { examCode: EXAM, groups: [], questions: [] });
    const again = await h.restart();
    open.splice(open.indexOf(h), 1, again);
    const result = (await again.request<AttemptResult>('GET', `/attempts/${session.id}/result`)).body;
    expect(result.items).toHaveLength(10);
    expect(result.items[0]!.question.explanation).toContain(SECRET);
    expect((await again.request('POST', '/attempts', { ...session.config })).status).toBe(422);
  });

  it('survives a server restart mid-attempt', async () => {
    const h = await start(plain);
    const session = await h.start({ timeLimitMinutes: 10 });
    const id = session.questions[3]!.id;
    await h.answer(session.id, id, choose('b'), true);
    const again = await h.restart();
    open.splice(open.indexOf(h), 1, again);
    const resumed = (await again.request<AttemptSession>('GET', `/attempts/${session.id}`)).body;
    expect(resumed.questions).toEqual(session.questions);
    expect(resumed.deadlineAt).toBe(session.deadlineAt);
    expect(resumed.items.find((i) => i.questionId === id)).toEqual({ questionId: id, answer: choose('b'), flagged: true });
  });

  it('can be discarded while in progress', async () => {
    const h = await start(plain);
    const session = await h.start();
    expect((await h.request('DELETE', `/attempts/${session.id}`)).status).toBe(204);
    expect((await h.request('GET', `/attempts/${session.id}`)).status).toBe(404);
  });
});

describe('input checking', () => {
  it('checks answers against the question type and ids', async () => {
    const h = await start(mixed);
    const session = await h.start();
    const put = (id: string, answer: unknown) =>
      h.request('PUT', `/attempts/${session.id}/items/${id}`, { answer, flagged: false });
    const bad: [string, unknown][] = [
      ['ai-200-g901', choose('z')],
      ['ai-200-g901', choose('a', 'b')],
      ['ai-200-g901', { type: 'ordering', order: ['a'] }],
      ['ai-200-g901', { type: 'choice' }],
      ['ai-200-g905', choose('a')],
      ['ai-200-g905', { type: 'matching', pairs: { p1: 'zz' } }],
      ['ai-200-g906', { type: 'ordering', order: ['a', 'a'] }],
    ];
    for (const [id, answer] of bad) expect((await put(id, answer)).status, JSON.stringify(answer)).toBe(400);
    expect((await put('ai-200-g999', null)).status).toBe(404);
    expect((await put('ai-200-g901', choose())).body).toEqual({ questionId: 'ai-200-g901', answer: null, flagged: false });
    expect((await put('ai-200-g905', { type: 'matching', pairs: {} })).body.answer).toBeNull();
    expect((await h.request('PUT', `/attempts/${session.id}/items/ai-200-g901`, { answer: null })).status).toBe(400);
    expect((await put('ai-200-g902', choose('a'))).status).toBe(200);
  });

  it('checks the attempt configuration', async () => {
    const h = await start(plain);
    const base = (await h.start()).config;
    for (const change of [
      { questionCount: 0 },
      { questionCount: 151 },
      { timeLimitMinutes: 0 },
      { timeLimitMinutes: 241 },
      { difficulties: ['extreme'] },
      { domainIds: ['nope'] },
      { mode: 'other' },
    ]) {
      const response = await h.request('POST', '/attempts', { ...base, ...change });
      expect(response, JSON.stringify(change)).toMatchObject({ status: 400, body: { error: { code: 'VALIDATION' } } });
    }
    expect((await h.request('POST', '/attempts', { ...base, examCode: 'NOPE-1' })).status).toBe(404);
    const none = await h.request('POST', '/attempts', { ...base, difficulties: ['hard'] });
    expect(none).toMatchObject({ status: 422, body: { error: { code: 'NO_QUESTIONS' } } });
    expect((await h.start({ questionCount: 150 })).total).toBe(10);
    expect((await h.start({ domainIds: ['ai-200-d2'] })).total).toBe(3);
    expect((await h.request('GET', '/attempts?status=bogus')).status).toBe(400);
  });

  it('only answers local callers and limits body sizes', async () => {
    const h = await start(plain);
    const post = (headers: Record<string, string>, payload = '{"examCode":null,"confirm":"RESET"}') =>
      h.app.inject({
        method: 'POST',
        url: '/api/progress/reset',
        headers: { 'content-type': 'application/json', cookie: h.cookie, ...headers },
        payload,
      });
    expect((await post({ origin: 'https://evil.example' })).statusCode).toBe(403);
    expect((await post({ origin: 'null' })).statusCode).toBe(403);
    expect((await post({ host: 'evil.example' })).statusCode).toBe(403);
    expect((await post({ origin: 'http://localhost:5310' })).statusCode).toBe(200);
    expect((await post({ origin: 'http://127.0.0.1:4310' })).statusCode).toBe(200);
    expect((await post({}, JSON.stringify({ examCode: 'x'.repeat(100_000), confirm: 'RESET' }))).statusCode).toBe(413);
    expect((await post({ 'content-type': 'text/plain' })).statusCode).toBe(415);
    const malformed = await post({}, '{nope');
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.code).toBe('VALIDATION');
    expect((await h.request('GET', '/nope')).body).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  });
});

describe('timer', () => {
  const timed = async () => {
    const h = await start(plain);
    const session = await h.start({ timeLimitMinutes: 1 });
    const first = session.questions[0]!.id;
    await h.answer(session.id, first, choose('b'));
    return { h, session, first, second: session.questions[1]!.id };
  };

  it('sets the deadline on the server clock', async () => {
    const { session } = await timed();
    expect(Date.parse(session.deadlineAt!) - Date.parse(session.startedAt)).toBe(60_000);
    expect(session.serverNow).toBe(session.startedAt);
  });

  it('accepts a save inside the grace period and counts it', async () => {
    const { h, session, second } = await timed();
    h.clock.advance(63);
    expect((await h.answer(session.id, second, choose('b'))).status).toBe(200);
    const result = (await h.request<AttemptResult>('POST', `/attempts/${session.id}/submit`, {})).body;
    expect(result).toMatchObject({ correct: 2, autoSubmitted: true, timeSpentSeconds: 60 });
    expect(result.summary.submittedAt).toBe(session.deadlineAt);
  });

  const reads: [string, (h: Harness, id: string, questionId: string) => Promise<unknown>][] = [
    [
      'session',
      async (h, id) => expect((await h.request('GET', `/attempts/${id}`)).body.error.code).toBe('ATTEMPT_FINISHED'),
    ],
    [
      'save',
      async (h, id, questionId) =>
        expect((await h.answer(id, questionId, choose('b'))).body.error.code).toBe('ATTEMPT_FINISHED'),
    ],
    ['list', async (h) => expect((await h.request('GET', '/attempts?status=submitted')).body).toHaveLength(1)],
    ['dashboard', async (h) => expect((await h.request('GET', '/dashboard')).body.inProgress).toEqual([])],
    ['result', async (h, id) => expect((await h.request('GET', `/attempts/${id}/result`)).status).toBe(200)],
    ['submit', async (h, id) => expect((await h.request('POST', `/attempts/${id}/submit`, {})).status).toBe(200)],
    [
      'certification detail',
      async (h) => expect((await h.request('GET', `/certifications/${EXAM}`)).body.incorrectCount).toBe(9),
    ],
  ];

  it.each(reads)('finalizes an overdue attempt on %s with the saved answers', async (_label, read) => {
    const { h, session, second } = await timed();
    h.clock.advance(3600);
    await read(h, session.id, second);
    const result = (await h.request<AttemptResult>('GET', `/attempts/${session.id}/result`)).body;
    expect(result).toMatchObject({ correct: 1, unanswered: 9, autoSubmitted: true, timeSpentSeconds: 60 });
    expect(result.summary.submittedAt).toBe(session.deadlineAt);
  });
});

describe('practice pools, retake, analytics and reset', () => {
  const runAndSubmit = async (h: Harness, session: AttemptSession, wrong: string[], flagged: string[] = []) => {
    for (const q of session.questions) {
      await h.answer(session.id, q.id, choose(wrong.includes(q.id) ? 'a' : 'b'), flagged.includes(q.id));
    }
    return (await h.request<AttemptResult>('POST', `/attempts/${session.id}/submit`, {})).body;
  };

  it('uses the most recent result of each question', async () => {
    const h = await start(plain);
    const empty = await h.request('POST', '/attempts', { ...(await h.start()).config, mode: 'incorrect' });
    expect(empty.body.error.code).toBe('NO_QUESTIONS');

    await runAndSubmit(h, await h.start(), ['ai-200-g001', 'ai-200-g002', 'ai-200-g003'], ['ai-200-g004']);
    const incorrect = await h.start({ mode: 'incorrect', questionCount: 100 });
    expect(incorrect.questions.map((q) => q.id).sort()).toEqual(['ai-200-g001', 'ai-200-g002', 'ai-200-g003']);
    const flagged = await h.start({ mode: 'flagged' });
    expect(flagged.questions.map((q) => q.id)).toEqual(['ai-200-g004']);

    h.clock.advance(60);
    await runAndSubmit(h, incorrect, ['ai-200-g001']);
    const detail = (await h.request<CertificationDetail>('GET', `/certifications/${EXAM}`)).body;
    expect(detail).toMatchObject({ incorrectCount: 1, flaggedCount: 1 });

    h.clock.advance(60);
    await runAndSubmit(h, flagged, []);
    expect((await h.request<CertificationDetail>('GET', `/certifications/${EXAM}`)).body.flaggedCount).toBe(0);
  });

  it('retakes the same questions or draws again', async () => {
    const h = await start(plain);
    const session = await h.start({ questionCount: 4 });
    const running = await h.request('POST', `/attempts/${session.id}/retake`, { sameQuestions: true });
    expect(running.body.error.code).toBe('ATTEMPT_IN_PROGRESS');
    await h.request('POST', `/attempts/${session.id}/submit`, {});

    const same = await h.request<AttemptSession>('POST', `/attempts/${session.id}/retake`, { sameQuestions: true });
    expect(same.status).toBe(201);
    expect(same.body.id).not.toBe(session.id);
    expect(same.body.questions.map((q) => q.id).sort()).toEqual(session.questions.map((q) => q.id).sort());
    expect(same.body.items.every((i) => i.answer === null && !i.flagged)).toBe(true);
    assertNothingLeaks(same.body);

    const fresh = await h.request<AttemptSession>('POST', `/attempts/${session.id}/retake`, { sameQuestions: false });
    expect(fresh.body.total).toBe(4);
    expect((await h.request('POST', '/attempts/nope/retake', { sameQuestions: true })).status).toBe(404);
  });

  it('aggregates scores and weak areas', async () => {
    const h = await start(plain);
    const first = await runAndSubmit(h, await h.start(), ['ai-200-g001', 'ai-200-g002', 'ai-200-g003', 'ai-200-g004']);
    expect(first.byDomain.map((a) => [a.id, a.correct, a.total, a.percent])).toEqual([
      ['ai-200-d1', 0, 4, 0],
      ['ai-200-d2', 3, 3, 100],
      ['ai-200-d3', 3, 3, 100],
    ]);
    h.clock.advance(60);
    await runAndSubmit(h, await h.start(), []);
    const dashboard = (await h.request<Dashboard>('GET', '/dashboard')).body;
    expect(dashboard.byCertification[0]).toMatchObject({
      attempts: 2,
      averageScore: 80,
      bestScore: 100,
      lastScore: 100,
      questionsSeen: 10,
      eligibleQuestions: 10,
      incorrectCount: 0,
    });
    expect(dashboard.byCertification[0]!.scores.map((s) => s.scorePercent)).toEqual([60, 100]);
    expect(dashboard.weakAreas).toEqual([
      expect.objectContaining({ id: 'ai-200-d1-o1', domainId: 'ai-200-d1', examCode: EXAM, correct: 4, total: 8, percent: 50 }),
    ]);
  });

  it('resets one exam or everything, and only when confirmed', async () => {
    const h = await start({ questions: [generated(1)] });
    writeJson(h.contentDir, 'generated/az-900-a.json', {
      examCode: OTHER,
      questions: [generated(1, { examCode: OTHER })],
    });
    const app = await h.restart();
    open.splice(open.indexOf(h), 1, app);
    await app.start();
    await app.start({ examCode: OTHER });

    expect((await app.request('POST', '/progress/reset', { examCode: EXAM })).status).toBe(400);
    expect((await app.request('POST', '/progress/reset', { examCode: EXAM, confirm: 'RESET' })).body).toEqual({ deletedAttempts: 1 });
    expect((await app.request('GET', '/attempts')).body).toHaveLength(1);
    expect((await app.request('POST', '/progress/reset', { examCode: null, confirm: 'RESET' })).body).toEqual({ deletedAttempts: 1 });
    expect((await app.request('GET', '/attempts')).body).toEqual([]);
  });
});

describe('admin', () => {
  it('lists, filters and summarizes the bank', async () => {
    const h = await start(mixed);
    const summary = (await h.request('GET', '/admin/summary')).body;
    expect(summary).toEqual([
      expect.objectContaining({
        examCode: EXAM,
        total: 10,
        byStatus: { verified: 8, corrected: 1, 'needs-review': 1, outdated: 0, unreviewed: 0 },
        byOrigin: { imported: 2, generated: 8 },
      }),
    ]);
    const page = (await h.request('GET', '/admin/questions?status=needs-review&examCode=&page=1&pageSize=5')).body;
    expect(page).toMatchObject({ total: 1, page: 1, pageSize: 5, items: [{ id: 'ai-200-q002', corrections: 0 }] });
    expect((await h.request('GET', '/admin/questions?q=indented')).body.total).toBe(2);
    expect((await h.request('GET', '/admin/questions?q=%25')).body.total).toBe(0);
    const detail = (await h.request('GET', '/admin/questions/ai-200-g001')).body;
    expect(detail.group.id).toBe('ai-200-case-1');
    expect(detail.question.key).toEqual(choose('b'));
    expect((await h.request('GET', '/admin/questions/nope')).status).toBe(404);
  });

  it('applies review decisions, which survive re-seeding', async () => {
    const h = await start(mixed);
    const review = (id: string, body: unknown) => h.request('POST', `/admin/questions/${id}/review`, body);
    expect((await review('ai-200-q002', { status: 'verified', note: '  ' })).status).toBe(400);
    const approved = await review('ai-200-q002', { status: 'verified', note: 'Checked by hand' });
    expect(approved.body.validation).toMatchObject({
      status: 'verified',
      note: 'Checked by hand',
      history: [{ status: 'verified', note: 'Checked by hand', at: h.clock.now().toISOString() }],
    });
    await review('ai-200-g001', { status: 'outdated', note: 'Retired feature' });
    expect((await h.start()).total).toBe(9);

    const again = await h.restart();
    open.splice(open.indexOf(h), 1, again);
    expect((await again.request('GET', '/admin/questions/ai-200-q002')).body.question.validation.status).toBe('verified');
    expect((await again.request('GET', '/admin/questions/ai-200-g001')).body.question.validation.status).toBe('outdated');
  });

  it('cannot approve a question whose content is broken', async () => {
    const h = await start({ questions: [generated(1, { key: { type: 'choice', optionIds: ['z'] } })] });
    const response = await h.request('POST', '/admin/questions/ai-200-g001/review', { status: 'verified', note: 'x' });
    expect(response).toMatchObject({ status: 422, body: { error: { code: 'INVALID_QUESTION' } } });
  });

  it('imports a bundle only when all of it is valid', async () => {
    const h = await start(plain);
    const bundle = (questions: unknown[], extraGroups: unknown[] = []) => ({ examCode: EXAM, groups: extraGroups, questions });
    const send = (body: unknown, dryRun = false) => h.request('POST', `/admin/import?dryRun=${dryRun}`, body);
    const total = async () => (await h.request('GET', '/admin/questions')).body.total;

    const broken = await send(bundle([generated(50), generated(51, { key: { type: 'choice', optionIds: ['z'] } })]));
    expect(broken.status).toBe(422);
    expect(broken.body).toMatchObject({ ok: false, added: 0, errors: [{ path: 'ai-200-g051' }] });
    expect(await total()).toBe(10);

    expect((await send({ nonsense: true })).status).toBe(422);
    expect((await send(bundle([generated(1, { stem: 'changed' })]))).body.errors[0].message).toContain('content file');
    expect((await send(bundle([{ ...generated(60), stem: 'Stem of ai-200-g001', options: (generated(1) as any).options }]))).body.errors[0].message).toContain('duplicate of ai-200-g001');

    const good = bundle(
      [generated(1), generated(50, { groupId: 'ai-200-scn-1' })],
      [{ id: 'ai-200-scn-1', kind: 'scenario', title: 'S', sections: [{ title: 'T', body: 'B' }] }],
    );
    expect((await send(good, true)).body).toEqual({ ok: true, added: 1, updated: 0, unchanged: 1, errors: [] });
    expect(await total()).toBe(10);
    expect((await send(good)).body).toMatchObject({ ok: true, added: 1, unchanged: 1 });
    expect(await total()).toBe(11);
    expect((await send(bundle([generated(50, { groupId: 'ai-200-scn-1', stem: 'Better stem' })]))).body).toMatchObject({ updated: 1 });

    const again = await h.restart();
    open.splice(open.indexOf(h), 1, again);
    const kept = (await again.request('GET', '/admin/questions/ai-200-g050')).body;
    expect(kept.question.stem).toBe('Better stem');
    expect(kept.group.id).toBe('ai-200-scn-1');
  });
});

describe('serving the web build', () => {
  it('falls back to the app shell without swallowing API or asset 404s', async () => {
    const webDist = tempDir();
    writeJson(webDist, 'index.html', '<!doctype html><title>shell</title>');
    writeJson(webDist, 'assets/app.js', 'export {};');
    const app = await buildApp({
      config: { contentDir: writeContent(plain), dbPath: path.join(tempDir(), 'web.db'), webDist },
    });
    try {
      const cookie = await signUp(app);
      const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
      expect((await get('/')).body).toContain('shell');
      expect((await get('/exam/123?x=1')).body).toContain('shell');
      expect((await get('/assets/app.js')).statusCode).toBe(200);
      expect((await get('/assets/missing.js')).statusCode).toBe(404);
      for (const url of ['/api/nope', '/api', '/api/attempts/x/y/z']) {
        const response = await get(url);
        expect(response.statusCode, url).toBe(404);
        expect(response.json().error.code).toBe('NOT_FOUND');
      }
      expect((await get('/api/health')).json()).toEqual({ ok: true });
    } finally {
      await app.close();
    }
  });
});

describe('malformed requests', () => {
  const shape = { error: { code: 'VALIDATION', message: expect.any(String) } };

  it('answers an undecodable address with an ApiError', async () => {
    const h = await start(plain);
    for (const url of ['/api/%zz', '/api/attempts/%E0%A4%A', '/%zz']) {
      const response = await h.app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(400);
      expect(response.json(), url).toEqual(shape);
    }
  });

  it('answers a request Node cannot parse with an ApiError', async () => {
    const h = await start(plain);
    await h.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = h.app.server.address() as AddressInfo;
    const response = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => socket.write('GET /api/he alth HTTP/1.1\r\nHost: localhost\r\n\r\n'));
      let data = '';
      socket.on('data', (chunk) => (data += chunk));
      socket.on('close', () => resolve(data));
      socket.on('error', reject);
    });
    const [head, body] = response.split('\r\n\r\n');
    expect(head).toMatch(/^HTTP\/1\.1 400 /);
    expect(JSON.parse(body!)).toEqual(shape);
  });
});
