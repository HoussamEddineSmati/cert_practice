/**
 * `npm run test:load`: simulated users take exams on the built server at once, and every answer and score
 * is checked against what they sent and against the content files. See "Load test" in the README.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import type {
  Answer,
  AttemptResult,
  AttemptSession,
  BankQuestion,
  CertificationDetail,
  Dashboard,
  ItemState,
  Outcome,
  SessionQuestion,
} from '../../../shared/contract.js';
import type { ServerSettings, Stats } from './server.js';

const { values: options } = parseArgs({
  options: {
    users: { type: 'string', default: '10,50,100,200' },
    latency: { type: 'string', default: '5' },
    think: { type: 'string', default: '1000' },
    signups: { type: 'string', default: '4' },
    exam: { type: 'string', default: 'AI-200' },
  },
});
const LEVELS = options.users.split(',').map(Number);
const LATENCY_MS = Number(options.latency);
const THINK_MS = Number(options.think);
const SIGNUPS_PER_SECOND = Number(options.signups);
const EXAM = options.exam.toUpperCase();
const QUESTIONS = 50;
const SITE = 'https://practice.example';
const TIMEOUT_MS = 60_000;
/** Turso's free plan, a month (see "Hosting on Vercel" in the README). */
const FREE = { read: 500_000_000, written: 10_000_000 };

const root = path.resolve(import.meta.dirname, '..', '..', '..');
const loader = pathToFileURL(path.join(root, 'server', 'dist', 'server', 'src', 'content', 'loader.js')).href;
const { loadContent } = (await import(loader)) as typeof import('../../src/content/loader.js');
const bank = new Map<string, BankQuestion>(
  loadContent(path.join(root, 'content')).questions.map(({ question }) => [question.id, question]),
);

// ---- what a user knows

/** The right answer in the ids of this attempt, which are new for matching and ordering items. */
function solve(shown: SessionQuestion): Answer {
  const source = bank.get(shown.id)!;
  const key = source.key;
  if (key.type === 'choice') return key;
  const textOf = (list: { id: string; text: string }[], id: string) => list.find((o) => o.id === id)!.text;
  const idOf = (list: { id: string; text: string }[], text: string) => list.find((o) => o.text === text)!.id;
  const option = (id: string) => idOf(shown.options, textOf(source.options, id));
  if (key.type === 'ordering') return { type: 'ordering', order: key.order.map(option) };
  const pairs = Object.entries(key.pairs).map(([prompt, choice]) => [
    idOf(shown.prompts!, textOf(source.prompts!, prompt)),
    option(choice),
  ]);
  return { type: 'matching', pairs: Object.fromEntries(pairs) };
}

/** An answer the question accepts and that is not right. */
function miss(shown: SessionQuestion, right: Answer): Answer {
  if (right.type === 'choice') {
    const other = shown.options.find((o) => !right.optionIds.includes(o.id))!.id;
    return { type: 'choice', optionIds: [other] };
  }
  if (right.type === 'ordering') return { type: 'ordering', order: [...right.order].reverse() };
  const choices = Object.values(right.pairs);
  const rotated = Object.keys(right.pairs).map((prompt, i) => [prompt, choices[(i + 1) % choices.length]!]);
  const wrong: Answer = { type: 'matching', pairs: Object.fromEntries(rotated) };
  return isDeepStrictEqual(wrong, right) ? { type: 'matching', pairs: Object.fromEntries(rotated.slice(1)) } : wrong;
}

// ---- measuring

interface Measured {
  times: Map<string, number[]>;
  problems: string[];
  busy: number;
  /** Connections this computer would not take, its queue of new ones being full; they are made again. */
  refused: number;
  finished: number;
}

const newMeasured = (): Measured => ({ times: new Map(), problems: [], busy: 0, refused: 0, finished: 0 });

function check(measured: Measured, ok: boolean, what: string): void {
  if (!ok) measured.problems.push(what);
}

const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });

class User {
  private cookie = '';

  constructor(
    private readonly port: number,
    private readonly number: number,
    private readonly measured: Measured,
    /** Run after each request, for the accounting of a single user. */
    private readonly after: (route: string) => Promise<void> = async () => undefined,
  ) {}

  private send(method: string, url: string, body?: unknown) {
    return new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const headers = {
        host: new URL(SITE).host,
        origin: SITE,
        'x-vercel-forwarded-for': `10.${(this.number >> 8) & 255}.${this.number & 255}.1`,
        ...(this.cookie && { cookie: this.cookie }),
        ...(payload !== undefined && { 'content-type': 'application/json' }),
      };
      const request = http.request({ host: '127.0.0.1', port: this.port, method, path: url, headers, agent }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () =>
          resolve({ status: response.statusCode!, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }),
        );
      });
      request.setTimeout(TIMEOUT_MS, () => request.destroy(new Error('timed out')));
      request.on('error', reject);
      request.end(payload);
    });
  }

  /** `route` names the line of the report. A documented BUSY is waited out and tried again. */
  async call<T>(route: string, url: string, body?: unknown): Promise<T> {
    const method = route.split(' ')[0]!;
    const expected = route === 'POST /api/auth/signup' || route === 'POST /api/attempts' ? 201 : 200;
    for (let attempt = 1; ; attempt++) {
      const started = performance.now();
      const response = await this.send(method, url, body).catch(async (error: NodeJS.ErrnoException) => {
        // Nothing was sent, so it is safe to send again.
        if (error.code !== 'ECONNREFUSED' || attempt >= 50) throw new Error(`${route}: ${error.message}`);
        this.measured.refused += 1;
        await sleep(100 + Math.random() * 200);
        return null;
      });
      if (response === null) continue;
      const times = this.measured.times.get(route) ?? [];
      this.measured.times.set(route, times);
      times.push(performance.now() - started);
      if (response.status === 503 && response.text.includes('"BUSY"') && attempt < 20) {
        this.measured.busy += 1;
        await sleep(Number(response.headers['retry-after']) * 1000 * (0.5 + Math.random()));
        continue;
      }
      if (response.status !== expected) throw new Error(`${route}: ${response.status} ${response.text.slice(0, 200)}`);
      const session = response.headers['set-cookie']?.find((c) => c.startsWith('azp_session='));
      if (session) this.cookie = session.split(';')[0]!;
      await this.after(route);
      return (response.headers['content-type']?.includes('json') ? JSON.parse(response.text) : response.text) as T;
    }
  }

  /** A visitor looks around and signs up. */
  async join(): Promise<void> {
    await this.call('GET / (page)', '/');
    await this.call('GET /api/auth/session', '/api/auth/session');
    await this.call('GET /api/certifications', '/api/certifications');
    await this.call('GET /api/certifications/:code', `/api/certifications/${EXAM}`);
    await this.call('POST /api/auth/signup', '/api/auth/signup', {
      name: `Load ${this.number}`,
      email: `load${this.number}@example.com`,
      password: `load test password ${this.number}`,
    });
  }

  /** A signed-in user takes one exam of 50 questions, as the web app asks for it. */
  async takeExam(think: number, submitTogether: () => Promise<void>): Promise<void> {
    const { measured } = this;
    await this.call('GET /api/auth/session', '/api/auth/session');
    await this.call('GET /api/dashboard', '/api/dashboard');
    await this.call('GET /certifications (page)', '/certifications');
    await this.call('GET /api/certifications', '/api/certifications');
    const detail = await this.call<CertificationDetail>('GET /api/certifications/:code', `/api/certifications/${EXAM}`);
    await this.call('GET /api/attempts', `/api/attempts?examCode=${EXAM}&status=in-progress`);
    const created = await this.call<AttemptSession>('POST /api/attempts', '/api/attempts', {
      examCode: EXAM,
      mode: 'full',
      domainIds: [],
      objectiveIds: [],
      difficulties: [],
      questionCount: QUESTIONS,
      timeLimitMinutes: detail.defaults.timeLimitMinutes,
      shuffleQuestions: true,
      shuffleOptions: true,
    });
    const attempt = `/api/attempts/${created.id}`;
    const session = await this.call<AttemptSession>('GET /api/attempts/:id', attempt);
    check(measured, session.questions.length === QUESTIONS, `the exam has ${session.questions.length} questions`);

    const sent = new Map<string, ItemState>();
    const expected = new Map<string, Outcome>();
    const save = async (questionId: string, answer: Answer | null, flagged: boolean) => {
      await sleep(think * (0.5 + Math.random()));
      const item = { questionId, answer, flagged };
      const saved = await this.call<ItemState>('PUT /api/attempts/:id/items/:q', `${attempt}/items/${questionId}`, {
        answer,
        flagged,
      });
      check(measured, isDeepStrictEqual(saved, item), `a save answered with something else: ${questionId}`);
      sent.set(questionId, item);
    };

    for (const [i, question] of session.questions.entries()) {
      const right = solve(question);
      const dice = Math.random();
      const flagged = Math.random() < 0.1;
      expected.set(question.id, dice < 0.65 ? 'correct' : dice < 0.95 ? 'incorrect' : 'unanswered');
      // Some change their mind: the later save has to win.
      if (Math.random() < 0.1) await save(question.id, dice < 0.65 ? miss(question, right) : right, false);
      await save(question.id, dice < 0.65 ? right : dice < 0.95 ? miss(question, right) : null, flagged);
      if (i === QUESTIONS / 2) {
        // A reload in the middle of the exam shows everything saved so far.
        const reloaded = await this.call<AttemptSession>('GET /api/attempts/:id', attempt);
        const kept = reloaded.items.filter((item) => sent.has(item.questionId));
        check(measured, kept.length === sent.size && kept.every((item) => isDeepStrictEqual(item, sent.get(item.questionId))), 'a reload lost an answer');
      }
    }

    await submitTogether();
    const result = await this.call<AttemptResult>('POST /api/attempts/:id/submit', `${attempt}/submit`, {});
    this.grade(result, sent, expected);
    const again = await this.call<AttemptResult>('GET /api/attempts/:id/result', `${attempt}/result`);
    check(measured, isDeepStrictEqual(again, result), 'the stored result differs from the submitted one');

    const dashboard = await this.call<Dashboard>('GET /api/dashboard', '/api/dashboard');
    const { examsCompleted, questionsAnswered, averageScore } = dashboard.totals;
    const answered = [...sent.values()].filter((item) => item.answer !== null).length;
    check(
      measured,
      examsCompleted === 1 && questionsAnswered === answered && averageScore === result.scorePercent,
      `the dashboard is wrong: ${JSON.stringify(dashboard.totals)}`,
    );
    measured.finished += 1;
  }

  private grade(result: AttemptResult, sent: Map<string, ItemState>, expected: Map<string, Outcome>): void {
    const { measured } = this;
    check(measured, result.items.length === QUESTIONS, `the result has ${result.items.length} items`);
    for (const item of result.items) {
      const { id } = item.question;
      const saved = sent.get(id);
      check(measured, isDeepStrictEqual(item.answer, saved?.answer ?? null) && item.flagged === saved?.flagged, `lost answer: ${id}`);
      check(measured, item.outcome === expected.get(id), `wrong grade: ${id} is ${item.outcome}, not ${expected.get(id)}`);
    }
    const correct = [...expected.values()].filter((o) => o === 'correct').length;
    check(
      measured,
      // One decimal; multiplied first, since (29 / 50) * 100 is not 58.
      result.correct === correct && result.scorePercent === Math.round((correct * 1000) / QUESTIONS) / 10,
      `wrong score: ${result.correct} and ${result.scorePercent}%, not ${correct}`,
    );
  }
}

// ---- running

const temp = mkdtempSync(path.join(tmpdir(), 'azure-practice-load-'));
writeFileSync(path.join(temp, 'index.html'), '<!doctype html><html><head><!--meta--><!--/meta--></head><body></body></html>');
let child: ChildProcess | undefined;

const nextMessage = <T>(from: ChildProcess): Promise<T> =>
  new Promise((resolve, reject) => {
    const gone = (code: number | null) => reject(new Error(`the server stopped (${code})`));
    from.once('exit', gone);
    from.once('message', (message) => {
      from.off('exit', gone);
      resolve(message as T);
    });
  });

async function startServer(name: string, rows: boolean) {
  const settings: ServerSettings = { dbPath: path.join(temp, `${name}.db`), webDist: temp, latencyMs: LATENCY_MS, rows };
  const server = fork(path.join(import.meta.dirname, 'server.ts'), [JSON.stringify(settings)], {
    execArgv: ['--import', 'tsx', '--disable-warning=ExperimentalWarning'],
  });
  child = server;
  const { port } = await nextMessage<{ port: number }>(server);
  return {
    port,
    stats: () => {
      const reply = nextMessage<Stats>(server);
      server.send('stats');
      return reply;
    },
    stop: async () => {
      const ended = new Promise((resolve) => server.once('exit', resolve));
      server.send('stop');
      await ended;
    },
  };
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;

function report(times: Map<string, number[]>): void {
  console.log('| Route | Requests | p50 ms | p95 ms | p99 ms | max ms |\n|---|--:|--:|--:|--:|--:|');
  for (const [route, list] of times) {
    const sorted = [...list].sort((a, b) => a - b);
    const at = [50, 95, 99, 100].map((p) => Math.round(percentile(sorted, p)));
    console.log(`| ${route} | ${list.length} | ${at.join(' | ')} |`);
  }
}

/** One user by itself, counting after every request: what an account and an exam cost the database. */
async function account(): Promise<string[]> {
  const server = await startServer('accounting', true);
  const measured = newMeasured();
  const costs = new Map<string, { calls: number; requests: number; read: number; written: number }>();
  const unmodelled = new Set<string>();
  const user = new User(server.port, 1, measured, async (route) => {
    const stats = await server.stats();
    stats.unmodelled.forEach((sql) => unmodelled.add(sql));
    const cost = costs.get(route) ?? { calls: 0, requests: 0, read: 0, written: 0 };
    costs.set(route, {
      calls: cost.calls + 1,
      requests: cost.requests + stats.requests,
      read: cost.read + stats.read,
      written: cost.written + stats.written,
    });
  });
  const print = (title: string) => {
    console.log(`\n### ${title}\n\n| Route | Calls | DB requests | Rows read | Rows written |\n|---|--:|--:|--:|--:|`);
    const total = { calls: 0, requests: 0, read: 0, written: 0 };
    for (const [route, cost] of costs) {
      console.log(`| ${route} | ${cost.calls} | ${cost.requests} | ${cost.read} | ${cost.written} |`);
      for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += cost[key];
    }
    console.log(`| **Total** | ${total.calls} | ${total.requests} | ${total.read} | ${total.written} |`);
    costs.clear();
    return total;
  };
  await user.join();
  print('One visitor signing up (empty database)');
  await user.takeExam(0, async () => undefined);
  const exam = print('One exam of 50 questions (a first one, one signed-in user)');
  const perMonth = Math.floor(Math.min(FREE.read / exam.read, FREE.written / exam.written));
  console.log(
    `\nTurso free plan: ${Math.floor(FREE.read / exam.read)} such exams a month by rows read, ` +
      `${Math.floor(FREE.written / exam.written)} by rows written, so about ${perMonth}.`,
  );
  if (unmodelled.size > 0) console.log(`Statements the row estimate does not model:\n  ${[...unmodelled].join('\n  ')}`);
  await server.stop();
  return measured.problems;
}

async function load(users: number): Promise<string[]> {
  const server = await startServer(`load-${users}`, false);
  const measured = newMeasured();
  const all = Array.from({ length: users }, (_, i) => new User(server.port, i + 1, measured));
  const gaveUp = (error: unknown) => void measured.problems.push(error instanceof Error ? error.message : String(error));

  console.log(`\n### ${users} users, ${LATENCY_MS} ms to the database, ${THINK_MS} ms between answers`);
  const joining = performance.now();
  const joined = await Promise.all(
    all.map(async (user, i) => {
      await sleep((i * 1000) / SIGNUPS_PER_SECOND);
      return user.join().then(
        () => user,
        (error: unknown) => void gaveUp(error),
      );
    }),
  );
  const signup = await server.stats();
  console.log(
    `\nSign-ups at ${SIGNUPS_PER_SECOND} a second took ${((performance.now() - joining) / 1000).toFixed(1)} s; ` +
      `${measured.busy} BUSY answer(s), server memory up to ${signup.peakMemoryMB} MB.`,
  );
  const signupTimes = measured.times;
  const signupBusy = measured.busy;
  measured.times = new Map();
  measured.busy = 0;

  const ready = joined.filter((user) => user !== undefined);
  let waiting = ready.length;
  let release!: () => void;
  const everyone = new Promise<void>((resolve) => (release = resolve));
  const arrive = () => {
    if (--waiting === 0) release();
  };
  const started = performance.now();
  await Promise.all(
    ready.map(async (user) => {
      let arrived = false;
      const together = () => {
        arrived = true;
        arrive();
        return everyone;
      };
      await sleep(Math.random() * 1000);
      await user.takeExam(THINK_MS, together).catch((error: unknown) => {
        gaveUp(error);
        // Nobody waits for one who has given up.
        if (!arrived) arrive();
      });
    }),
  );
  const seconds = (performance.now() - started) / 1000;
  const stats = await server.stats();
  await server.stop();

  const times = new Map([['POST /api/auth/signup', signupTimes.get('POST /api/auth/signup') ?? []], ...measured.times]);
  const total = [...measured.times.values()].reduce((sum, list) => sum + list.length, 0);
  console.log(
    `All ${users} starting an exam at once and submitting at once: ${measured.finished} finished in ${seconds.toFixed(1)} s, ` +
      `${Math.round(total / seconds)} requests a second, ${(stats.requests / Math.max(1, measured.finished)).toFixed(0)} database ` +
      `requests an exam, ${measured.busy + signupBusy} BUSY, ${measured.refused} connection(s) refused and made again, server thread ${Math.round(stats.busy * 100)}% busy, ` +
      `memory up to ${stats.peakMemoryMB} MB.\n`,
  );
  report(times);
  for (const line of [...signup.errors, ...stats.errors]) console.log(`server error: ${line}`);
  console.log(`\nProblems: ${measured.problems.length}`);
  for (const problem of [...new Set(measured.problems)].slice(0, 10)) console.log(`  ${problem}`);
  return measured.problems;
}

try {
  console.log(`Load test: ${EXAM}, database ${process.env.LIBSQL_TEST_URL ?? 'embedded libSQL file'}`);
  let problems = (await account()).length;
  for (const users of LEVELS) problems += (await load(users)).length;
  if (problems > 0) process.exitCode = 1;
  console.log(`\n${problems === 0 ? 'All answers and scores were right.' : `${problems} problem(s).`}`);
} finally {
  child?.kill();
  agent.destroy();
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
