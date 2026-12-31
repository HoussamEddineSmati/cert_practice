/** Study plans, the daily reminder run and the way out of it. */
import { createTransport, type SendMailOptions } from 'nodemailer';
import { describe, expect, it } from 'vitest';
import type { AttemptSession, AuthState, ReminderRun, StudyPlanRequest, StudyPlanView } from '../../shared/contract.js';
import { DEFAULT_LIMITS } from '../src/domain/limits.js';
import { addDays, cachedTimeZones, canonicalTimeZone, daysBetween, isDate, isTimeZone, localDate, planProgress, weekdayOf, yearLater } from '../src/domain/plans.js';
import { RUN_BUDGET_MS } from '../src/services/reminders.js';
import { oneClickHeaders } from '../src/services/mail.js';
import { catalog, certification, choose, config, generated, many, PASSWORD, writeContent, writeJson } from './helpers.js';
import { CRON, SITE, settle, setup, useRound2, type Server, type Setup } from './round2.js';

useRound2();

const ADA = 'ada@example.com';
const BOB = 'bob@example.com';
const DAY = 24 * 60 * 60;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
// The fake clock starts on Tuesday 2026-12-29 at 10:00 UTC.
const TODAY = '2026-12-29';
const PLAN: StudyPlanRequest = { targetDate: '2027-03-01', days: EVERY_DAY, questionsPerDay: 5, reminders: true, timeZone: 'UTC' };

const fixture = {
  certifications: [...catalog, certification('AI-102', 'Associate', [[100, 100]])],
  questions: many(1, 12),
};

const start = (options: Setup = {}) => setup({ fixture, ...options });

const put = (s: Server, cookie: string, plan: Partial<StudyPlanRequest> = {}, exam = 'ai-200') =>
  s.request<StudyPlanView & { error: { code: string } }>({
    method: 'PUT',
    url: `/plans/${exam}`,
    cookie,
    body: { ...PLAN, ...plan },
  });

const plans = async (s: Server, cookie: string) => (await s.request<StudyPlanView[]>({ url: '/plans', cookie })).body;

const run = async (s: Server, headers: Record<string, string> = { authorization: `Bearer ${CRON}` }) => {
  const response = await s.request<ReminderRun>({ url: '/cron/reminders', headers });
  await settle();
  return response;
};

/** Confirms the address through the message sign-up sent. */
async function confirm(s: Server): Promise<void> {
  const token = /#token=([\w-]+)/.exec(String(s.sent.at(-1)!.text))![1];
  expect((await s.request({ method: 'POST', url: '/auth/verify', body: { token } })).status).toBe(204);
}

/** A user with a confirmed address and a plan with reminders. */
async function subscriber(s: Server, email = ADA, plan: Partial<StudyPlanRequest> = {}): Promise<string> {
  const cookie = await s.join(email);
  await confirm(s);
  expect((await put(s, cookie, plan)).status).toBe(200);
  s.sent.length = 0;
  return cookie;
}

const to = (message: SendMailOptions) => (message.to as { address: string }).address;
const unsubscribeToken = (message: SendMailOptions) => /unsubscribe#token=([\w-]+)/.exec(String(message.text))![1]!;

/** Starts an attempt and answers `count` questions, checking each in study mode. */
async function answer(s: Server, cookie: string, count: number, study: boolean): Promise<AttemptSession> {
  const made = await s.request<AttemptSession>({
    method: 'POST',
    url: '/attempts',
    cookie,
    body: config({ study, questionCount: 12 }),
  });
  for (const question of made.body.questions.slice(0, count)) {
    const body = { answer: choose(question.options[0]!.id), flagged: false };
    const url = `/attempts/${made.body.id}/items/${question.id}${study ? '/check' : ''}`;
    expect((await s.request({ method: study ? 'POST' : 'PUT', url, cookie, body })).status).toBe(200);
  }
  return made.body;
}
const submit = (s: Server, cookie: string, attempt: AttemptSession) =>
  s.request({ method: 'POST', url: `/attempts/${attempt.id}/submit`, cookie });

describe('dates', () => {
  it('are read in the time zone of the plan, summer time included', () => {
    const at = (iso: string, zone: string) => localDate(new Date(iso), zone);
    expect(at('2026-12-29T10:00:00Z', 'Pacific/Auckland')).toBe('2026-12-29');
    expect(at('2026-12-29T11:00:00Z', 'Pacific/Auckland')).toBe('2026-12-30');
    expect(at('2026-12-29T06:00:00Z', 'America/Los_Angeles')).toBe('2026-12-28');
    // Paris is one hour ahead in winter and two in summer; the clocks change on 2027-03-28.
    expect(at('2027-03-27T22:30:00Z', 'Europe/Paris')).toBe('2027-03-27');
    expect(at('2027-03-27T23:30:00Z', 'Europe/Paris')).toBe('2027-03-28');
    expect(at('2027-03-28T22:30:00Z', 'Europe/Paris')).toBe('2027-03-29');
    expect(at('2026-12-29T18:30:00Z', 'Asia/Kolkata')).toBe('2026-12-30');
  });

  it('are counted on the calendar', () => {
    expect(weekdayOf(TODAY)).toBe(2);
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
    expect(daysBetween('2027-03-27', '2027-03-29')).toBe(2);
    expect(daysBetween(TODAY, '2026-12-27')).toBe(-2);
    expect(yearLater('2028-02-29')).toBe('2029-03-01');
    expect(isDate('2027-02-28')).toBe(true);
    for (const bad of ['2027-02-29', '2027-13-01', '2027-1-1', 'tomorrow', '']) expect(isDate(bad), bad).toBe(false);
  });

  it('need a time zone by name', () => {
    for (const good of ['UTC', 'Europe/Paris', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5']) expect(isTimeZone(good), good).toBe(true);
    for (const bad of ['+02:00', 'Mars/Olympus', '', 'Europe/Paris ', 'x'.repeat(80)]) expect(isTimeZone(bad), bad).toBe(false);
  });

  it('are read under the one name of a zone, however it is written', () => {
    expect(canonicalTimeZone('europe/paris')).toBe('Europe/Paris');
    expect(canonicalTimeZone('US/Pacific')).toBe('America/Los_Angeles');
    const now = new Date('2026-12-29T23:30:00Z');
    localDate(now, 'Europe/Paris');
    const before = cachedTimeZones();
    for (const spelling of ['europe/paris', 'EUROPE/PARIS', 'eUrOpE/pArIs', 'Europe/paris']) {
      expect(localDate(now, spelling)).toBe('2026-12-30');
    }
    expect(cachedTimeZones()).toEqual(before);
  });

  it('make a week from Sunday, and say whether the pace is enough', () => {
    const plan = { ...PLAN, examCode: 'AI-200', createdAt: '', days: [1, 3], targetDate: '2027-01-05' };
    const eligible = new Set(Array.from({ length: 20 }, (_, i) => `q${i}`));
    const now = new Date('2026-12-30T12:00:00Z'); // Wednesday
    const done = [
      { questionId: 'q0', at: '2026-12-28T09:00:00.000Z' },
      { questionId: 'q1', at: '2026-12-30T09:00:00.000Z' },
      { questionId: 'gone', at: null },
    ];
    const progress = planProgress(plan, done, eligible, now);
    expect(progress.week.map((d) => [d.date, d.planned, d.done])).toEqual([
      ['2026-12-27', false, 0],
      ['2026-12-28', true, 1],
      ['2026-12-29', false, 0],
      ['2026-12-30', true, 1],
      ['2026-12-31', false, 0],
      ['2027-01-01', false, 0],
      ['2027-01-02', false, 0],
    ]);
    expect(progress.today).toEqual({ due: true, done: 1, goal: 5 });
    expect(progress).toMatchObject({ daysLeft: 6, questionsSeen: 2, eligibleQuestions: 20 });
    // 4 left today and 5 next Monday, for 18 unseen questions.
    expect(progress.onTrack).toBe(false);
    expect(planProgress({ ...plan, questionsPerDay: 14 }, done, eligible, now).onTrack).toBe(true);
    const later = new Date('2027-02-01T12:00:00Z');
    expect(planProgress(plan, done, eligible, later)).toMatchObject({ daysLeft: -27, onTrack: false, today: { due: false } });
  });
});

describe('a study plan', () => {
  it('is made, changed, listed and removed, one per exam', async () => {
    const s = await start();
    const ada = await s.join(ADA);
    const made = await put(s, ada, { days: [3, 1, 3], reminders: false, timeZone: 'Europe/Paris' });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({
      examCode: 'AI-200',
      title: 'AI-200 certification',
      targetDate: '2027-03-01',
      days: [1, 3],
      questionsPerDay: 5,
      reminders: false,
      timeZone: 'Europe/Paris',
      createdAt: '2026-12-29T10:00:00.000Z',
      today: { due: false, done: 0, goal: 5 },
      daysLeft: 62,
      questionsSeen: 0,
      eligibleQuestions: 12,
      onTrack: true,
    });
    expect(made.body.week).toHaveLength(7);
    expect(await plans(s, ada)).toEqual([made.body]);

    s.clock.advance(DAY);
    const changed = await put(s, ada, { targetDate: '2027-01-15' });
    expect(changed.body).toMatchObject({ targetDate: '2027-01-15', createdAt: '2026-12-29T10:00:00.000Z', reminders: true });
    expect(await plans(s, ada)).toHaveLength(1);

    const bob = await s.join(BOB);
    expect(await plans(s, bob)).toEqual([]);
    expect((await s.request({ method: 'DELETE', url: '/plans/AI-200', cookie: bob })).status).toBe(204);
    expect(await plans(s, ada)).toHaveLength(1);
    expect((await s.request({ method: 'DELETE', url: '/plans/ai-200', cookie: ada })).status).toBe(204);
    expect((await s.request({ method: 'DELETE', url: '/plans/AI-200', cookie: ada })).status).toBe(204);
    expect(await plans(s, ada)).toEqual([]);
  });

  it('keeps the time zone under its canonical name', async () => {
    const s = await start();
    const ada = await s.join(ADA);
    expect((await put(s, ada, { timeZone: 'europe/PARIS' })).body.timeZone).toBe('Europe/Paris');
    expect(await s.rows('SELECT time_zone FROM study_plans')).toEqual([{ time_zone: 'Europe/Paris' }]);
  });

  it('is checked', async () => {
    const s = await start();
    const ada = await s.join(ADA);
    const bad: Partial<Record<keyof StudyPlanRequest, unknown>>[] = [
      { targetDate: '2026-12-28' },
      { targetDate: '2027-12-30' },
      { targetDate: '2027-02-30' },
      { days: [] },
      { days: [7] },
      { days: [1.5] },
      { questionsPerDay: 4 },
      { questionsPerDay: 101 },
      { reminders: 'yes' as unknown },
      { timeZone: '+02:00' },
      { timeZone: 'Nowhere/Town' },
    ];
    for (const plan of bad) {
      const response = await put(s, ada, plan as Partial<StudyPlanRequest>);
      expect([response.status, response.body.error.code], JSON.stringify(plan)).toEqual([400, 'VALIDATION']);
    }
    expect((await put(s, ada, { targetDate: TODAY })).status).toBe(200);
    expect((await put(s, ada, { targetDate: '2027-12-29', questionsPerDay: 100 })).status).toBe(200);
    // Today is the date where the user is: already the 30th in Auckland.
    s.clock.advance(3 * 60 * 60);
    expect((await put(s, ada, { targetDate: TODAY, timeZone: 'Pacific/Auckland' })).status).toBe(400);
    const none = await put(s, ada, {}, 'AI-102');
    expect([none.status, none.body.error.code]).toEqual([422, 'NO_QUESTIONS']);
    expect((await put(s, ada, {}, 'XX-000')).status).toBe(404);
    expect((await put(s, '')).status).toBe(401);
    expect((await s.request({ url: '/plans' })).status).toBe(401);
  });

  it('counts what was answered in submitted exams and checked in study sessions, on the local date', async () => {
    const s = await start();
    const ada = await s.join(ADA);
    await put(s, ada, { timeZone: 'Pacific/Auckland', targetDate: '2027-03-01' });
    const today = async () => (await plans(s, ada))[0]!;

    const exam = await answer(s, ada, 3, false);
    expect((await today()).today.done).toBe(0);
    expect((await today()).questionsSeen).toBe(0);
    await submit(s, ada, exam);
    // 10:00 UTC is 23:00 on the 29th in Auckland.
    expect((await today()).today).toEqual({ due: true, done: 3, goal: 5 });

    const study = await answer(s, ada, 2, true);
    expect((await today()).today).toEqual({ due: false, done: 5, goal: 5 });
    await submit(s, ada, study);
    expect((await today()).today.done).toBe(5);

    s.clock.advance(2 * 60 * 60);
    const next = await today();
    expect(next.today).toEqual({ due: true, done: 0, goal: 5 });
    expect(next.week.filter((d) => d.done > 0)).toEqual([{ date: TODAY, planned: true, done: 5 }]);
    expect(next.questionsSeen).toBe(12);
  });

  it('submits an exam that ran out before counting', async () => {
    const s = await start();
    const ada = await s.join(ADA);
    await put(s, ada);
    const made = await s.request<AttemptSession>({
      method: 'POST',
      url: '/attempts',
      cookie: ada,
      body: config({ timeLimitMinutes: 1, questionCount: 3 }),
    });
    const [first] = made.body.questions;
    await s.request({
      method: 'PUT',
      url: `/attempts/${made.body.id}/items/${first!.id}`,
      cookie: ada,
      body: { answer: choose(first!.options[0]!.id), flagged: false },
    });
    s.clock.advance(120);
    expect((await plans(s, ada))[0]!.today.done).toBe(1);
  });
});

describe('a server that cannot send reminders', () => {
  const told = async (s: Server) => (await s.request<AuthState>({ url: '/auth/session' })).body;

  it('says so: it needs account emails and CRON_SECRET', async () => {
    expect(await told(await start())).toMatchObject({ emailEnabled: true, remindersEnabled: true });
    expect(await told(await start({ config: { cronSecret: null } }))).toMatchObject({ emailEnabled: true, remindersEnabled: false });
    expect(await told(await start({ config: { mail: null } }))).toMatchObject({ emailEnabled: false, remindersEnabled: false });
    const signup = await (await start({ config: { cronSecret: null } })).request<AuthState>({
      method: 'POST',
      url: '/auth/signup',
      body: { name: 'Ada', email: ADA, password: PASSWORD },
    });
    await settle();
    expect(signup.body.remindersEnabled).toBe(false);
  });

  it.each([{ cronSecret: null }, { mail: null }])('still takes and keeps the wish for them (%o)', async (config) => {
    const s = await start({ config });
    const ada = await s.join(ADA);
    const made = await put(s, ada, { reminders: true });
    expect([made.status, made.body.reminders]).toEqual([200, true]);
    expect((await plans(s, ada))[0]!.reminders).toBe(true);
    expect(await s.rows('SELECT reminders FROM study_plans')).toEqual([{ reminders: 1 }]);
  });
});

describe('the reminder job', () => {
  it('does not exist without CRON_SECRET, and asks for it', async () => {
    const off = await start({ config: { cronSecret: null } });
    expect((await run(off)).status).toBe(404);
    const s = await start();
    await subscriber(s);
    const wrong = [{}, { authorization: 'Bearer ' }, { authorization: `Bearer ${CRON}x` }, { authorization: `Basic ${CRON}` }];
    for (const headers of wrong) expect((await run(s, headers as Record<string, string>)).status).toBe(401);
    expect(s.sent).toEqual([]);
    // A HEAD request must not send anything.
    await s.request({ method: 'HEAD', url: '/cron/reminders', headers: { authorization: `Bearer ${CRON}` } });
    await settle();
    expect(s.sent).toEqual([]);
    expect((await run(s)).body).toEqual({ sent: 1, skipped: 0, failed: 0 });
  });

  it('gets past the shared password, and nothing else does with its secret', async () => {
    const s = await start({ mode: 'password' });
    await subscriber(s);
    // As Vercel calls it: no password, and on the deployment's own address.
    const bare = await s.app.inject({
      url: '/api/cron/reminders',
      headers: { host: 'practice-abc123.vercel.app', authorization: `Bearer ${CRON}` },
    });
    expect([bare.statusCode, bare.json()]).toEqual([200, { sent: 1, skipped: 0, failed: 0 }]);
    for (const url of ['/api/plans', '/api/health', '/api/certifications', '/api/cron/reminders/', '/api/cron']) {
      const response = await s.app.inject({ url, headers: { host: 'practice.example', authorization: `Bearer ${CRON}` } });
      expect(response.statusCode, url).toBe(401);
    }
  });

  it('answers on the deployment address of a public server, which other routes do not', async () => {
    const s = await start({ mode: 'public' });
    await subscriber(s);
    const headers = { host: 'practice-abc123.vercel.app', authorization: `Bearer ${CRON}` };
    const response = await s.app.inject({ url: '/api/cron/reminders', headers });
    expect([response.statusCode, response.json().sent]).toEqual([200, 1]);
    expect((await s.app.inject({ url: '/api/certifications', headers })).statusCode).toBe(403);
  });

  it('writes to those who asked, have confirmed their address and have something left to do today', async () => {
    const s = await start({ limits: { signups: [] } });
    await subscriber(s, ADA);
    await subscriber(s, 'off@example.com', { reminders: false });
    await subscriber(s, 'rest@example.com', { days: [0] });
    const done = await subscriber(s, 'done@example.com');
    await submit(s, done, await answer(s, done, 5, false));
    const partly = await subscriber(s, 'partly@example.com');
    await answer(s, partly, 2, true);
    const unconfirmed = await s.join('unconfirmed@example.com');
    await put(s, unconfirmed);
    s.sent.length = 0;

    expect((await run(s)).body).toEqual({ sent: 2, skipped: 2, failed: 0 });
    expect(s.sent.map(to).sort()).toEqual([ADA, 'partly@example.com']);
    const mail = s.sent.find((m) => to(m) === 'partly@example.com')!;
    expect(mail.subject).toBe('Your ChampionCert study plan for today');
    expect(mail.text).toContain('AI-200: 2 of 5 questions so far.');
    expect(mail.text).toContain('http://127.0.0.1:4310/dashboard');
    expect(mail.text).toContain('http://127.0.0.1:4310/unsubscribe#token=');
    expect(String(mail.text)).not.toContain('partly ');
  });

  it('sends one message a day for all plans, also when it runs twice at once', async () => {
    const contentDir = writeContent({ questions: many(1, 6) });
    writeJson(contentDir, 'generated/az-900-a.json', { examCode: 'AZ-900', groups: [], questions: [generated(1, { examCode: 'AZ-900' })] });
    const s = await start({ contentDir });
    const ada = await subscriber(s);
    expect((await put(s, ada, {}, 'AZ-900')).status).toBe(200);
    const both = await Promise.all([run(s), run(s)]);
    expect(both.map((r) => r.body.sent).sort()).toEqual([0, 1]);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.text).toContain('AI-200: 0 of 5');
    expect(s.sent[0]!.text).toContain('AZ-900: 0 of 5');
    expect((await run(s)).body).toEqual({ sent: 0, skipped: 1, failed: 0 });
    s.clock.advance(DAY - 60 * 60);
    expect((await run(s)).body.sent).toBe(1);
  });

  it('takes the date where the user is', async () => {
    // Run at 06:00 UTC on Wednesday: Wednesday 19:00 in Auckland, still Tuesday 22:00 in Los Angeles.
    const s = await start();
    await subscriber(s, ADA, { days: [3], timeZone: 'Pacific/Auckland' });
    await subscriber(s, BOB, { days: [3], timeZone: 'America/Los_Angeles' });
    s.clock.advance(20 * 60 * 60);
    expect((await run(s)).body).toEqual({ sent: 1, skipped: 1, failed: 0 });
    expect(s.sent.map(to)).toEqual([ADA]);
  });

  it('stops at the day’s cap, tries those first the next day, and leaves reset mail its room', async () => {
    const mail = { ...DEFAULT_LIMITS.mail, reminder: [{ limit: 1, seconds: DAY }] };
    const s = await start({ limits: { mail } });
    await subscriber(s, ADA);
    await subscriber(s, BOB);
    await subscriber(s, 'cy@example.com');
    expect((await run(s)).body).toEqual({ sent: 1, skipped: 2, failed: 0 });
    const first = to(s.sent[0]!);
    expect(await s.rows('SELECT COUNT(*) AS n FROM users WHERE reminded_on IS NOT NULL')).toEqual([{ n: 1 }]);
    expect(s.reports.filter((r) => r.error.name === 'MailCapReached').length).toBeGreaterThan(0);
    expect((await s.request({ method: 'POST', url: '/auth/forgot', body: { email: ADA } })).status).toBe(202);
    await settle();
    expect(s.sent.at(-1)!.subject).toContain('password');

    // The next day's run comes a little earlier than 24 hours later: the count is by date.
    s.clock.advance(DAY - 60 * 60);
    s.sent.length = 0;
    expect((await run(s)).body.sent).toBe(1);
    expect(to(s.sent[0]!)).not.toBe(first);
  });

  it('counts a message that fails, without saying to whom, and does not retry it that day', async () => {
    let failing = false;
    const s = await start({
      send: () => {
        if (failing) throw Object.assign(new Error(`rejected ${ADA}`), { code: 'EENVELOPE', responseCode: 550 });
      },
    });
    await subscriber(s);
    failing = true;
    expect((await run(s)).body).toEqual({ sent: 0, skipped: 0, failed: 1 });
    failing = false;
    expect((await run(s)).body).toEqual({ sent: 0, skipped: 1, failed: 0 });
    const report = s.reports.at(-1)!;
    expect([report.context.kind, report.error.message]).toEqual(['mail', 'Mail could not be sent (EENVELOPE 550)']);
    expect(s.log.join('')).not.toContain(`rejected ${ADA}`);
  });

  it('stops starting messages when its time is up', async () => {
    let s!: Server;
    s = await start({ send: () => void (s && s.clock.advance(RUN_BUDGET_MS / 1000)) });
    for (let i = 0; i < 5; i++) await subscriber(s, `u${i}@example.com`);
    const result = (await run(s)).body;
    expect(result.sent + result.skipped).toBe(5);
    expect(result.sent).toBeLessThanOrEqual(3);
    expect(result.skipped).toBeGreaterThanOrEqual(2);
  });

  it('sends nothing while account emails are off', async () => {
    const s = await start({ config: { mail: null } });
    const ada = await s.join(ADA);
    await s.db().run(`UPDATE users SET email_verified_at = created_at`);
    await put(s, ada);
    expect((await run(s)).body).toEqual({ sent: 0, skipped: 0, failed: 0 });
  });
});

describe('unsubscribing', () => {
  const unsubscribe = (s: Server, token: string) => s.request<any>({ method: 'POST', url: '/reminders/unsubscribe', body: { token } });
  const reminders = async (s: Server, cookie: string) => (await plans(s, cookie)).map((p) => p.reminders);

  it('works from the page without signing in, for every plan of the user', async () => {
    const s = await start();
    const ada = await subscriber(s);
    const bob = await subscriber(s, BOB);
    await run(s);
    const token = unsubscribeToken(s.sent.find((m) => to(m) === ADA)!);
    const stored = JSON.stringify(await s.rows('SELECT * FROM unsubscribe_tokens'));
    expect(stored).not.toContain(token);

    const wrong = await unsubscribe(s, 'nonsense');
    expect([wrong.status, wrong.body.error.code]).toEqual([400, 'LINK_INVALID']);
    expect((await unsubscribe(s, token)).status).toBe(204);
    expect((await unsubscribe(s, token)).status).toBe(204);
    expect(await reminders(s, ada)).toEqual([false]);
    expect(await reminders(s, bob)).toEqual([true]);
    s.clock.advance(DAY);
    s.sent.length = 0;
    await run(s);
    expect(s.sent.map(to)).toEqual([BOB]);
    s.clock.advance(90 * DAY);
    expect((await unsubscribe(s, token)).status).toBe(400);
  });

  it.each(['application/x-www-form-urlencoded', 'multipart/form-data; boundary=x'])(
    'works in one click of a mail client, as %s',
    async (type) => {
      const s = await start({ mode: 'public' });
      const ada = await subscriber(s);
      await run(s);
      const [mail] = s.sent;
      const headers = mail!.headers as { 'List-Unsubscribe': { value: string }; 'List-Unsubscribe-Post': string };
      expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
      const url = new URL(headers['List-Unsubscribe'].value.slice(1, -1));
      expect(url.origin + url.pathname).toBe(`${SITE}/api/reminders/one-click`);

      // No cookie and no Origin.
      const response = await s.app.inject({
        method: 'POST',
        url: `${url.pathname}${url.search}`,
        headers: { host: 'practice.example', 'content-type': type },
        payload: 'List-Unsubscribe=One-Click',
      });
      expect(response.statusCode, response.body).toBe(204);
      expect(await reminders(s, ada)).toEqual([false]);
      const log = s.log.join('');
      expect(log).toContain('/api/reminders/one-click?token=[redacted]');
      expect(log).not.toContain(url.searchParams.get('token'));
    },
  );

  it('sends a browser that opens the header address on to the page, changing nothing', async () => {
    const s = await start({ mode: 'public' });
    const ada = await subscriber(s);
    await run(s);
    const token = unsubscribeToken(s.sent[0]!);
    const response = await s.request({ url: `/reminders/one-click?token=${token}` });
    expect([response.status, response.headers.location]).toEqual([302, `/unsubscribe#token=${token}`]);
    expect(await reminders(s, ada)).toEqual([true]);
  });

  it('keeps other routes closed to requests without an Origin', async () => {
    const s = await start({ mode: 'public' });
    for (const url of ['/api/reminders/unsubscribe', '/api/auth/login']) {
      const response = await s.app.inject({
        method: 'POST',
        url,
        headers: { host: 'practice.example' },
        payload: { token: 'x', email: ADA, password: PASSWORD },
      });
      expect(response.statusCode, url).toBe(403);
    }
    const form = await s.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { host: 'practice.example', origin: SITE, 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'email=a',
    });
    expect(form.statusCode).toBe(415);
  });

  it('offers no one-click behind the shared password or without https', async () => {
    for (const mode of ['password', 'local'] as const) {
      const s = await start({ mode });
      await subscriber(s);
      await run(s);
      expect(s.sent[0]!.headers, mode).toBeUndefined();
      expect(s.sent[0]!.text, mode).toContain('/unsubscribe#token=');
    }
  });

  it('writes the headers unbroken into the message', async () => {
    const url = `${SITE}/api/reminders/one-click?token=${'A_b-9'.repeat(9)}`;
    const composer = createTransport({ streamTransport: true, buffer: true });
    const { message } = await composer.sendMail({ from: 'a@example.com', to: 'b@example.com', text: 'x', ...oneClickHeaders(url) });
    const text = String(message);
    expect(text).toContain(`List-Unsubscribe: <${url}>\r\n`);
    expect(text).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n');
  });

  it('is not needed by someone who never confirmed an address another then claims', async () => {
    const s = await start();
    const squatter = await s.join(ADA);
    await put(s, squatter);
    await s.request({ method: 'POST', url: '/auth/forgot', body: { email: ADA } });
    await settle();
    const token = /#token=([\w-]+)/.exec(String(s.sent.at(-1)!.text))![1];
    expect((await s.request({ method: 'POST', url: '/auth/reset', body: { token, password: PASSWORD } })).status).toBe(204);
    await settle();
    expect(await s.rows('SELECT reminders FROM study_plans')).toEqual([{ reminders: 0 }]);
  });
});
