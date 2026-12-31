/** Study mode: what it shows, when, and what it leaves out of the statistics. */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type {
  Answer,
  AttemptResult,
  AttemptSession,
  AttemptSummary,
  CertificationDetail,
  Dashboard,
  QuestionFeedback,
  SessionQuestion,
} from '../../shared/contract.js';
import { AttemptRepository } from '../src/repo/attempts.js';
import {
  attemptKey,
  choose,
  client,
  config,
  EXAM,
  generated,
  harness,
  many,
  removeTempDirs,
  SECRET,
  signUp,
  typedQuestions,
  type Harness,
} from './helpers.js';

const open: Harness[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const h of open.splice(0)) await h.app.close();
});
afterAll(removeTempDirs);

const TYPES = Object.values(typedQuestions);
async function start(questions: unknown[] = TYPES): Promise<Harness> {
  const h = await harness({ questions });
  open.push(h);
  return h;
}

const study = (h: Harness, extra: Parameters<Harness['start']>[0] = {}) =>
  h.start({ study: true, shuffleQuestions: false, ...extra });

const check = (h: Harness, attemptId: string, questionId: string, answer: unknown) =>
  h.request<QuestionFeedback & { error: { code: string } }>('POST', `/attempts/${attemptId}/items/${questionId}/check`, { answer });

const session = async (h: Harness, id: string) => (await h.request<AttemptSession>('GET', `/attempts/${id}`)).body;

const fixtureOf = (id: string) => TYPES.find((q) => q.id === id)!;
const question = (s: AttemptSession, type: string): SessionQuestion => s.questions.find((q) => q.type === type)!;
const rightAnswer = (s: AttemptSession, type: string): Answer => attemptKey(question(s, type), fixtureOf(question(s, type).id as string));
const refused = (response: { status: number; body: any }) => [response.status, response.body.error.code];

describe('setting up', () => {
  it('is never timed', async () => {
    const h = await start();
    const response = await h.request('POST', '/attempts', config({ study: true, timeLimitMinutes: 30 }));
    expect(refused(response)).toEqual([400, 'VALIDATION']);
  });

  it('is off unless asked for, also in attempts stored before there was such a setting', async () => {
    const h = await start();
    const { study: _study, ...without } = config();
    const made = await h.request<AttemptSession>('POST', '/attempts', without);
    expect(made.status).toBe(201);
    expect(made.body.config.study).toBe(false);
    expect(made.body.checked).toEqual({});

    const { openTestDatabase } = await import('./driver.js');
    const db = await openTestDatabase(h.dbPath);
    await db.run(`UPDATE attempts SET config = json_remove(config, '$.study')`);
    await db.close();
    expect((await session(h, made.body.id)).config.study).toBe(false);
    const [summary] = (await h.request<AttemptSummary[]>('GET', '/attempts')).body;
    expect(summary!.study).toBe(false);
    const submitted = await h.request<AttemptResult>('POST', `/attempts/${made.body.id}/submit`);
    expect(submitted.body.summary).toMatchObject({ study: false, passedBenchmark: false });
  });
});

describe('keys stay secret', () => {
  it('until a study question is checked, and then for that one alone', async () => {
    const h = await start();
    const attempt = await study(h);
    const [first, second] = attempt.questions;
    const seen: unknown[] = [attempt, await session(h, attempt.id)];
    seen.push((await h.answer(attempt.id, first!.id, choose(first!.options[0]!.id), true)).body);
    for (const url of ['/attempts', '/dashboard', `/certifications/${EXAM}`, '/certifications', '/plans', '/account/sessions']) {
      seen.push((await h.request('GET', url)).body);
    }
    expect(JSON.stringify(seen)).not.toContain(SECRET);
    expect((await h.request('GET', `/attempts/${attempt.id}/result`)).status).toBe(409);
    expect((await h.request('POST', `/attempts/${attempt.id}/retake`, { sameQuestions: true })).status).toBe(409);

    const feedback = await check(h, attempt.id, first!.id, choose(first!.options[0]!.id));
    expect(feedback.status).toBe(200);
    const after = await session(h, attempt.id);
    expect(after.checked).toEqual({ [first!.id]: feedback.body });
    expect(JSON.stringify(after)).toContain(`${SECRET}explanation ${first!.id}`);
    expect(JSON.stringify(after)).not.toContain(`${SECRET}explanation ${second!.id}`);
    expect(Object.keys(feedback.body).sort()).toEqual(['answer', 'corrections', 'explanation', 'key', 'optionNotes', 'outcome', 'references']);
    expect(JSON.stringify(after)).not.toContain('quote of at least');
  });

  it('for exams, checked or not', async () => {
    const h = await start();
    const exam = await h.start();
    const target = exam.questions[0]!;
    const response = await check(h, exam.id, target.id, choose(target.options[0]!.id));
    expect(refused(response)).toEqual([409, 'NOT_STUDY']);
    expect(refused(await check(h, exam.id, 'no-such-question', choose('a')))).toEqual([409, 'NOT_STUDY']);
    expect(JSON.stringify([response.body, await session(h, exam.id)])).not.toContain(SECRET);
    // Nothing was saved or locked on the way.
    expect((await session(h, exam.id)).items.every((i) => i.answer === null)).toBe(true);
    await h.request('POST', `/attempts/${exam.id}/submit`);
    expect(refused(await check(h, exam.id, target.id, choose('a')))).toEqual([409, 'NOT_STUDY']);
  });

  it('from other users and visitors', async () => {
    const h = await start();
    const attempt = await study(h);
    const id = attempt.questions[0]!.id;
    await check(h, attempt.id, id, choose(attempt.questions[0]!.options[0]!.id));
    const other = client(h.app, await signUp(h.app, 'other@example.com'));
    const url = `/attempts/${attempt.id}/items/${id}/check`;
    for (const [who, status] of [
      [other, 404],
      [client(h.app), 401],
    ] as const) {
      const response = await who('POST', url, { answer: choose('a') });
      expect(response.status).toBe(status);
      expect(JSON.stringify(response.body)).not.toContain(SECRET);
    }
  });
});

describe('checking an answer', () => {
  it.each(['single', 'multiple', 'true-false', 'yes-no', 'matching', 'ordering'])('tells the outcome of a %s question', async (type) => {
    const h = await start();
    const attempt = await study(h);
    const target = question(attempt, type);
    const answer = rightAnswer(attempt, type);
    const feedback = (await check(h, attempt.id, target.id, answer)).body;
    expect(feedback.outcome).toBe('correct');
    expect(feedback.answer).toEqual(answer);
    // In the ids of this attempt, so that the page can mark its own options.
    if (answer.type === 'ordering') expect(feedback.key).toEqual(answer);
    if (answer.type === 'matching') expect(feedback.key).toEqual(answer);
  });

  it('refuses what is not complete, and saves nothing', async () => {
    const h = await start();
    const attempt = await study(h);
    const multiple = question(attempt, 'multiple');
    const matching = question(attempt, 'matching');
    const ordering = question(attempt, 'ordering');
    const single = question(attempt, 'single');
    const incomplete: [SessionQuestion, unknown][] = [
      [single, null],
      [single, { type: 'choice', optionIds: [] }],
      [multiple, choose(multiple.options[0]!.id)],
      [matching, { type: 'matching', pairs: { [matching.prompts![0]!.id]: matching.options[0]!.id } }],
      [ordering, { type: 'ordering', order: ordering.options.slice(0, 2).map((o) => o.id) }],
    ];
    for (const [target, answer] of incomplete) {
      expect(refused(await check(h, attempt.id, target.id, answer)), target.type).toEqual([422, 'INCOMPLETE_ANSWER']);
    }
    expect(refused(await check(h, attempt.id, single.id, choose('nope')))).toEqual([400, 'VALIDATION']);
    expect(refused(await check(h, attempt.id, single.id, { type: 'ordering', order: [] }))).toEqual([400, 'VALIDATION']);
    expect(refused(await check(h, attempt.id, 'no-such-question', choose('a')))).toEqual([404, 'NOT_FOUND']);
    const now = await session(h, attempt.id);
    expect(now.checked).toEqual({});
    expect(now.items.every((i) => i.answer === null)).toBe(true);
  });

  it('a second time tells the same and changes nothing', async () => {
    const h = await start();
    const attempt = await study(h);
    const target = question(attempt, 'single');
    const right = rightAnswer(attempt, 'single') as Extract<Answer, { type: 'choice' }>;
    const wrong = choose(target.options.find((o) => !right.optionIds.includes(o.id))!.id);
    const first = (await check(h, attempt.id, target.id, wrong)).body;
    expect(first.outcome).toBe('incorrect');
    expect(first.answer).toEqual(wrong);
    for (const answer of [right, null, choose('nope')]) {
      const again = await check(h, attempt.id, target.id, answer);
      expect([again.status, again.body]).toEqual([200, first]);
    }
    const now = await session(h, attempt.id);
    expect(now.items.find((i) => i.questionId === target.id)!.answer).toEqual(wrong);
    expect(now.checked[target.id]!.answer).toEqual(wrong);
  });

  it('locks the answer, while the flag stays free', async () => {
    const h = await start();
    const attempt = await study(h);
    const target = question(attempt, 'multiple');
    const right = rightAnswer(attempt, 'multiple') as Extract<Answer, { type: 'choice' }>;
    await check(h, attempt.id, target.id, right);

    for (const answer of [null, choose(target.options[0]!.id), choose(...target.options.map((o) => o.id))]) {
      const response = await h.answer(attempt.id, target.id, answer);
      expect(refused(response)).toEqual([409, 'ANSWER_LOCKED']);
    }
    // The same choices in another order are the same answer.
    const flagged = await h.answer(attempt.id, target.id, choose(...[...right.optionIds].reverse()), true);
    expect(flagged.status).toBe(200);
    expect(flagged.body).toEqual({ questionId: target.id, answer: right, flagged: true });
    const item = (await session(h, attempt.id)).items.find((i) => i.questionId === target.id);
    expect(item).toEqual({ questionId: target.id, answer: right, flagged: true });
  });

  it('once, when two checks arrive together', async () => {
    const h = await start();
    const attempt = await study(h);
    const target = question(attempt, 'single');
    const answers = target.options.map((o) => choose(o.id));
    const responses = await Promise.all(answers.map((answer) => check(h, attempt.id, target.id, answer)));
    for (const response of responses) expect([response.status, response.body]).toEqual([200, responses[0]!.body]);
    const now = await session(h, attempt.id);
    const stored = now.items.find((i) => i.questionId === target.id)!.answer as Extract<Answer, { type: 'choice' }>;
    expect(responses[0]!.body.answer).toEqual(stored);
    const right = responses[0]!.body.key as Extract<Answer, { type: 'choice' }>;
    expect(responses[0]!.body.outcome).toBe(right.optionIds.includes(stored.optionIds[0]!) ? 'correct' : 'incorrect');
  });

  /** Runs `meanwhile` after the item has been read and before anything is written. */
  function between(meanwhile: () => Promise<unknown>): void {
    const load = AttemptRepository.prototype.loadItem;
    vi.spyOn(AttemptRepository.prototype, 'loadItem').mockImplementationOnce(async function (this: AttemptRepository, ...args) {
      const found = await load.apply(this, args);
      await meanwhile();
      return found;
    });
  }

  it('keeps the first of two checks that both found the question open', async () => {
    const h = await start();
    const attempt = await study(h);
    const target = question(attempt, 'single');
    const [a, b] = target.options;
    let winner: QuestionFeedback | undefined;
    between(async () => (winner = (await check(h, attempt.id, target.id, choose(a!.id))).body));
    const late = await check(h, attempt.id, target.id, choose(b!.id));
    expect([late.status, late.body]).toEqual([200, winner]);
    expect(late.body.answer).toEqual(choose(a!.id));
    expect((await session(h, attempt.id)).items.find((i) => i.questionId === target.id)!.answer).toEqual(choose(a!.id));
  });

  it('refuses a save that read the question before it was checked', async () => {
    const h = await start();
    const attempt = await study(h);
    const target = question(attempt, 'single');
    const [a, b] = target.options;
    between(() => check(h, attempt.id, target.id, choose(a!.id)));
    expect(refused(await h.answer(attempt.id, target.id, choose(b!.id)))).toEqual([409, 'ANSWER_LOCKED']);
    expect((await session(h, attempt.id)).items.find((i) => i.questionId === target.id)!.answer).toEqual(choose(a!.id));

    // The same answer is no conflict, and its flag is kept.
    const other = question(attempt, 'yes-no');
    between(() => check(h, attempt.id, other.id, choose(other.options[0]!.id)));
    expect((await h.answer(attempt.id, other.id, choose(other.options[0]!.id), true)).status).toBe(200);
    expect((await session(h, attempt.id)).items.find((i) => i.questionId === other.id)!.flagged).toBe(true);
  });

  it.each([
    ['submitted', 'POST', '/submit', [409, 'ATTEMPT_FINISHED']],
    ['discarded', 'DELETE', '', [404, 'NOT_FOUND']],
  ] as const)('tells nothing when the session is %s under it', async (_name, method, path, expected) => {
    const h = await start();
    const attempt = await study(h);
    const target = question(attempt, 'single');
    between(() => h.request(method, `/attempts/${attempt.id}${path}`));
    const response = await check(h, attempt.id, target.id, choose(target.options[0]!.id));
    expect(refused(response)).toEqual(expected);
    expect(JSON.stringify(response.body)).not.toContain(SECRET);
    // And plainly, after the fact.
    expect(refused(await check(h, attempt.id, target.id, choose('a')))).toEqual(expected);
  });
});

describe('a finished study session', () => {
  /** An exam with every answer wrong, then a study session with every answer right. */
  async function both() {
    const questions = [...many(1, 4), generated(5, { domain: 2 })];
    const h = await start(questions);
    const wrong = await h.start({ shuffleOptions: false });
    for (const q of wrong.questions) await h.answer(wrong.id, q.id, choose('a'), false);
    await h.request('POST', `/attempts/${wrong.id}/submit`);
    h.clock.advance(60);
    const before = (await h.request<Dashboard>('GET', '/dashboard')).body;

    const attempt = await study(h, { shuffleOptions: false });
    for (const q of attempt.questions.slice(0, 3)) await check(h, attempt.id, q.id, choose('b'));
    const last = attempt.questions[4]!;
    await h.answer(attempt.id, attempt.questions[3]!.id, choose('b'), true);
    const result = await h.request<AttemptResult>('POST', `/attempts/${attempt.id}/submit`);
    return { h, attempt, last, result: result.body, before };
  }

  it('has a result and a review, marked as study, without pass or fail', async () => {
    const { h, attempt, result } = await both();
    expect(result.summary).toMatchObject({ study: true, passedBenchmark: null, scorePercent: 80, answered: 4 });
    // 80 percent, and still neither passed nor failed, on the result itself too.
    expect(result.passedBenchmark).toBeNull();
    expect(result.config.study).toBe(true);
    expect(result.items).toHaveLength(5);
    const read = (await h.request<AttemptResult>('GET', `/attempts/${attempt.id}/result`)).body;
    expect([read.summary.study, read.passedBenchmark]).toEqual([true, null]);
  });

  it('counts for the pools and questions seen, and for no score', async () => {
    const { h, attempt, last, before } = await both();
    const dashboard = (await h.request<Dashboard>('GET', '/dashboard')).body;
    expect(dashboard.totals).toMatchObject({ examsCompleted: 1, averageScore: 0, questionsAnswered: 9 });
    expect(dashboard.weakAreas).toEqual(before.weakAreas);
    expect(dashboard.weakAreas).not.toEqual([]);
    const [progress] = dashboard.byCertification;
    expect(progress).toMatchObject({ attempts: 1, averageScore: 0, bestScore: 0, lastScore: 0, questionsSeen: 5 });
    expect(progress!.scores).toHaveLength(1);
    // Right in the study session, so no longer to practise; the one left blank still is.
    expect(progress).toMatchObject({ incorrectCount: 1, flaggedCount: 1 });
    expect(dashboard.recent.map((a) => [a.study, a.scorePercent])).toEqual([
      [true, 80],
      [false, 0],
    ]);

    const detail = (await h.request<CertificationDetail>('GET', `/certifications/${EXAM}`)).body;
    expect(detail).toMatchObject({ incorrectCount: 1, flaggedCount: 1 });
    const practise = await h.start({ mode: 'incorrect' });
    expect(practise.questions.map((q) => q.id)).toEqual([last.id]);
    expect(attempt.total).toBe(5);
  });

  it('shows up without scores for a certification that was only studied', async () => {
    const h = await start(many(1, 4));
    const attempt = await study(h);
    await h.request('POST', `/attempts/${attempt.id}/submit`);
    const dashboard = (await h.request<Dashboard>('GET', '/dashboard')).body;
    expect(dashboard.totals).toMatchObject({ examsCompleted: 0, averageScore: null });
    expect(dashboard.weakAreas).toEqual([]);
    expect(dashboard.byCertification).toMatchObject([
      { attempts: 0, averageScore: null, bestScore: null, lastScore: null, scores: [], questionsSeen: 4, incorrectCount: 4 },
    ]);
  });

  it('keeps the mode when taken again', async () => {
    const h = await start(many(1, 4));
    const attempt = await study(h);
    await check(h, attempt.id, attempt.questions[0]!.id, choose(attempt.questions[0]!.options[0]!.id));
    await h.request('POST', `/attempts/${attempt.id}/submit`);
    for (const sameQuestions of [true, false]) {
      const again = await h.request<AttemptSession>('POST', `/attempts/${attempt.id}/retake`, { sameQuestions });
      expect(again.status).toBe(201);
      expect(again.body.config.study).toBe(true);
      expect(again.body.checked).toEqual({});
      expect(JSON.stringify(again.body)).not.toContain(SECRET);
    }
  });
});
