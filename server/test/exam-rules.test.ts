/** Rules of assembling, timing and reviewing an exam, seen through the API. */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AttemptResult, AttemptSession, BankQuestion, Dashboard, SessionQuestion } from '../../shared/contract.js';
import {
  attemptKey,
  choose,
  generated,
  group,
  harness,
  many,
  reload,
  removeTempDirs,
  typedQuestions,
  type Fixture,
  type Harness,
} from './helpers.js';

const open: Harness[] = [];
const start = async (fixture: Fixture): Promise<Harness> => {
  const h = await harness(fixture);
  open.push(h);
  return h;
};
const again = async (h: Harness, fixture: Fixture): Promise<Harness> => {
  const next = await reload(h, fixture);
  open.splice(open.indexOf(h), 1, next);
  return next;
};

afterEach(async () => {
  for (const h of open.splice(0)) await h.app.close();
});
afterAll(removeTempDirs);

const ids = (session: AttemptSession) => session.questions.map((q) => q.id);
const submit = async (h: Harness, id: string) => (await h.request<AttemptResult>('POST', `/attempts/${id}/submit`, {})).body;
const perDomain = (session: AttemptSession) =>
  [1, 2, 3].map((d) => session.questions.filter((q) => q.domainId === `ai-200-d${d}`).length);

/** Members of a group must be adjacent and in bank order. */
function expectTogether(session: AttemptSession, groupId: string, members: string[]): void {
  const at = ids(session).indexOf(members[0]!);
  expect(ids(session).slice(at, at + members.length), groupId).toEqual(members);
}

const plain: Fixture = { questions: many(1, 10) };

describe('the clock', () => {
  const timed = async () => {
    const h = await start(plain);
    const session = await h.start({ timeLimitMinutes: 1 });
    return { h, session, first: session.questions[0]!.id };
  };

  it('keeps the attempt open on every path up to 3 seconds after the deadline', async () => {
    const { h, session, first } = await timed();
    h.clock.advance(63);
    expect((await h.answer(session.id, first, choose('b'))).status).toBe(200);
    expect((await h.request('GET', `/attempts/${session.id}`)).status).toBe(200);
    expect((await h.request('GET', '/attempts?status=in-progress')).body).toHaveLength(1);
    expect((await h.request<Dashboard>('GET', '/dashboard')).body.inProgress).toHaveLength(1);
    expect((await h.request('GET', `/attempts/${session.id}/result`)).status).toBe(409);
  });

  it('refuses a save 3.001 seconds after the deadline', async () => {
    const { h, session, first } = await timed();
    h.clock.advance(63.001);
    const late = await h.answer(session.id, first, choose('b'));
    expect(late).toMatchObject({ status: 409, body: { error: { code: 'ATTEMPT_FINISHED' } } });
    const result = (await h.request<AttemptResult>('GET', `/attempts/${session.id}/result`)).body;
    expect(result).toMatchObject({ unanswered: 10, autoSubmitted: true, timeSpentSeconds: 60 });
    expect(result.summary.submittedAt).toBe(session.deadlineAt);
  });

  it('closes overdue attempts before assembling a new one', async () => {
    const { h, session, first } = await timed();
    await h.answer(session.id, first, choose('a'));
    h.clock.advance(3600);
    // No other request in between: the pool only exists once the old attempt has been graded.
    const practice = await h.start({ mode: 'incorrect' });
    expect(practice.total).toBe(10);
  });
});

describe('full exams', () => {
  it('follow the domain weights', async () => {
    const h = await start({
      questions: [...many(1, 12), ...many(101, 6, { domain: 2 }), ...many(201, 60, { domain: 3 })],
    });
    for (let i = 0; i < 5; i++) expect(perDomain(await h.start({ mode: 'full', questionCount: 20 }))).toEqual([10, 5, 5]);
  });

  it('never use part of a group', async () => {
    const h = await start({
      groups: [group('ai-200-scn-1')],
      questions: [
        ...many(1, 3, { groupId: 'ai-200-scn-1' }),
        generated(4, { groupId: 'ai-200-scn-1', difficulty: 'hard' }),
        ...many(5, 2),
      ],
    });
    for (let i = 0; i < 10; i++) {
      // No room for the group, then a filter that would cut it.
      expect(ids(await h.start({ mode: 'full', questionCount: 3 })).sort()).toEqual(['ai-200-g005', 'ai-200-g006']);
      expect(ids(await h.start({ mode: 'full', difficulties: ['medium'] })).sort()).toEqual(['ai-200-g005', 'ai-200-g006']);
    }
  });

  const caseStudies: Fixture = {
    groups: [group('ai-200-case-1', 'case-study'), group('ai-200-case-2', 'case-study'), group('ai-200-scn-1')],
    questions: [
      ...many(1, 5, { groupId: 'ai-200-case-1', domain: 2 }),
      ...many(11, 5, { groupId: 'ai-200-case-2', domain: 2 }),
      ...many(21, 2, { groupId: 'ai-200-scn-1' }),
      ...many(101, 30),
      ...many(201, 30, { domain: 2 }),
      ...many(301, 30, { domain: 3 }),
    ],
  };
  const casesIn = (session: AttemptSession) =>
    [...new Set(session.questions.map((q) => q.groupId).filter((g) => g?.includes('case')))].sort();

  it('include exactly one case study, at random, counted toward its domain', async () => {
    const h = await start(caseStudies);
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const session = await h.start({ mode: 'full', questionCount: 20 });
      expect(casesIn(session)).toHaveLength(1);
      expect(session.total).toBe(20);
      expect(perDomain(session)).toEqual([10, 5, 5]);
      seen.add(casesIn(session)[0]!);
    }
    expect([...seen].sort()).toEqual(['ai-200-case-1', 'ai-200-case-2']);
    // Still only one when the second would be needed to reach the count.
    const large = await h.start({ mode: 'full', questionCount: 150 });
    expect(casesIn(large)).toHaveLength(1);
    expect(large.total).toBe(97);
  });

  it('leave custom and filtered sessions as they were', async () => {
    const h = await start(caseStudies);
    for (const mode of ['custom', 'full'] as const) {
      const session = await h.start({ mode, questionCount: 150, difficulties: mode === 'full' ? ['medium'] : [] });
      expect(casesIn(session), mode).toEqual(['ai-200-case-1', 'ai-200-case-2']);
    }
  });
});

describe('shuffling', () => {
  const fixture: Fixture = { questions: many(1, 10) };
  const bankOrder = fixture.questions!.map((q) => (q as { id: string }).id);
  const optionOrder = (q: SessionQuestion) => q.options.map((o) => o.id).join('');

  it('reorders questions only when asked to', async () => {
    const h = await start(fixture);
    const orders = new Set<string>();
    for (let i = 0; i < 5; i++) {
      expect(ids(await h.start({ shuffleQuestions: false }))).toEqual(bankOrder);
      orders.add(ids(await h.start({ shuffleQuestions: true })).join());
    }
    expect(orders.size).toBeGreaterThan(1);
  });

  it('reorders options only when asked to', async () => {
    const h = await start(fixture);
    const still = await h.start({ shuffleOptions: false });
    expect(new Set(still.questions.map(optionOrder))).toEqual(new Set(['abcd']));
    const shuffled = await h.start({ shuffleOptions: true });
    expect(new Set(shuffled.questions.map(optionOrder)).size).toBeGreaterThan(1);
  });
});

describe('history', () => {
  it('shows the question as it was taken, not as it is now', async () => {
    const h = await start(plain);
    const session = await h.start();
    await h.answer(session.id, 'ai-200-g001', choose('b'));
    await submit(h, session.id);

    const changed = { key: { type: 'choice' as const, optionIds: ['c'] }, stem: 'Rewritten', explanation: 'New reason' };
    const next = await again(h, { questions: [generated(1, changed), ...many(2, 9)] });
    const result = (await next.request<AttemptResult>('GET', `/attempts/${session.id}/result`)).body;
    const item = result.items.find((i) => i.question.id === 'ai-200-g001')!;
    expect(item.question.key).toEqual(choose('b'));
    expect(item.question.stem).toBe('Stem of ai-200-g001');
    expect(item.question.explanation).toContain('ai-200-g001');
    expect(item.outcome).toBe('correct');
  });

  it('retakes a group as one block', async () => {
    const h = await start({ groups: [group('ai-200-scn-1')], questions: [...many(1, 8), ...many(9, 4, { groupId: 'ai-200-scn-1' })] });
    const session = await h.start({ questionCount: 12 });
    await submit(h, session.id);
    for (let i = 0; i < 10; i++) {
      const retake = await h.request<AttemptSession>('POST', `/attempts/${session.id}/retake`, { sameQuestions: true });
      expect(retake.body.total).toBe(12);
      expectTogether(retake.body, 'ai-200-scn-1', ['ai-200-g009', 'ai-200-g010', 'ai-200-g011', 'ai-200-g012']);
    }
  });

  it('takes "most recent" from the time of submission, not of the start', async () => {
    const h = await start(plain);
    const earlier = await h.start();
    h.clock.advance(60);
    const later = await h.start();
    for (const id of ids(later)) await h.answer(later.id, id, choose('a'), true);
    await submit(h, later.id);
    h.clock.advance(60);
    for (const id of ids(earlier)) await h.answer(earlier.id, id, choose('b'));
    await submit(h, earlier.id);

    for (const mode of ['incorrect', 'flagged']) {
      const response = await h.request('POST', '/attempts', { ...earlier.config, mode });
      expect(response.body.error?.code, mode).toBe('NO_QUESTIONS');
    }
  });

  it('counts only timed exams in the dashboard time', async () => {
    const h = await start(plain);
    const untimed = await h.start();
    h.clock.advance(100_000);
    await submit(h, untimed.id);
    const timed = await h.start({ timeLimitMinutes: 5 });
    h.clock.advance(90);
    await submit(h, timed.id);
    const { totals } = (await h.request<Dashboard>('GET', '/dashboard')).body;
    expect(totals).toMatchObject({ examsCompleted: 2, timeSpentSeconds: 90 });
  });

  it('rounds exact halves up, in scores and in averages', async () => {
    const h = await start({ questions: many(1, 80) });
    const attempt = async (right: number) => {
      const session = await h.start({ questionCount: 80 });
      for (const id of ids(session).slice(0, right)) await h.answer(session.id, id, choose('b'));
      h.clock.advance(60);
      return submit(h, session.id);
    };
    const averages = async () => {
      const dashboard = (await h.request<Dashboard>('GET', '/dashboard')).body;
      return [dashboard.totals.averageScore, dashboard.byCertification[0]!.averageScore];
    };
    expect((await attempt(27)).scorePercent).toBe(33.8);
    expect((await attempt(1)).scorePercent).toBe(1.3);
    expect(await averages()).toEqual([17.6, 17.6]); // (33.8 + 1.3) / 2 = 17.55
    expect((await attempt(23)).scorePercent).toBe(28.8); // 23 / 80 = 28.75 %
  });
});

describe('matching and ordering ids', () => {
  const fixture: Fixture = {
    questions: [
      { ...typedQuestions.matching, optionNotes: { b: 'note on b' } },
      { ...typedQuestions.ordering, optionNotes: { b: 'note on b' } },
    ],
  };
  const bank = fixture.questions as unknown as BankQuestion[];
  const [matching, ordering] = bank.map((q) => q.id) as [string, string];
  const allIds = (q: SessionQuestion) => [...q.options, ...(q.prompts ?? [])].map((o) => o.id);
  const solve = async (h: Harness, session: AttemptSession) => {
    for (const q of session.questions) {
      const saved = await h.answer(session.id, q.id, attemptKey(q, bank.find((b) => b.id === q.id) as never), true);
      expect(saved.status).toBe(200);
    }
    return submit(h, session.id);
  };

  it('are random in each attempt, with key and notes following them', async () => {
    const h = await start(fixture);
    const first = await h.start();
    const second = await h.start();
    for (const session of [first, second]) {
      for (const q of session.questions) for (const id of allIds(q)) expect(id).toMatch(/^[0-9a-f]{16}$/);
    }
    expect(allIds(second.questions[0]!)).not.toEqual(allIds(first.questions[0]!));
    // The authored id is no longer accepted.
    expect((await h.answer(first.id, ordering, { type: 'ordering', order: ['a'] })).status).toBe(400);

    const result = await solve(h, first);
    expect(result).toMatchObject({ correct: 2, total: 2 });
    for (const { question } of result.items) {
      const noted = Object.keys(question.optionNotes);
      expect(noted).toHaveLength(1);
      const original = bank.find((b) => b.id === question.id)!;
      expect(question.options.find((o) => o.id === noted[0])!.text).toBe(original.options.find((o) => o.id === 'b')!.text);
    }
  });

  it('work for retakes and the practice pools', async () => {
    const h = await start(fixture);
    const session = await h.start();
    await submit(h, session.id); // both unanswered
    const retake = (await h.request<AttemptSession>('POST', `/attempts/${session.id}/retake`, { sameQuestions: true })).body;
    expect((await solve(h, retake)).correct).toBe(2);
    h.clock.advance(60);
    const flagged = await h.start({ mode: 'flagged' });
    expect(ids(flagged).sort()).toEqual([matching, ordering]);
    expect((await solve(h, flagged)).correct).toBe(2);
  });
});

