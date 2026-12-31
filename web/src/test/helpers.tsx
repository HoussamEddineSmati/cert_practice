import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { vi } from 'vitest';
import type { Answer, AttemptResult, AttemptSession, Dashboard, ReviewItem } from '../../../shared/contract.ts';
import { App } from '../App.tsx';
import { result, session } from './fixtures.ts';
import type { Call } from './mockApi.ts';

export const ATTEMPT = 'attempt-1';

export const router: { navigate: NavigateFunction; path: string; hash: string; state: unknown } = {
  navigate: () => {},
  path: '',
  hash: '',
  state: null,
};
function Spy() {
  router.navigate = useNavigate();
  const { pathname, search, hash, state } = useLocation();
  router.path = pathname + search;
  router.hash = hash;
  router.state = state;
  return null;
}

/** The whole app, in StrictMode, at an address. */
export function renderApp(path = `/exam/${ATTEMPT}`, state?: unknown) {
  const [address = '', hash] = path.split('#');
  const [pathname, search] = address.split('?');
  const entry = { pathname, search: search ? `?${search}` : '', hash: hash ? `#${hash}` : '', state };
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={[entry]}>
        <Spy />
        <App />
      </MemoryRouter>
    </StrictMode>,
  );
}

export function deferred<T = { status?: number; body?: unknown }>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export const ok = () => ({ body: {} });
export const fail = (status: number, code: string, message = code) => () => ({ status, body: { error: { code, message } } });
export const offline = () => {
  throw new TypeError('Failed to fetch');
};

export const saves = (handler: (call: Call) => unknown = ok) =>
  Object.fromEntries(
    ['q-single', 'q-multiple', 'q-ordering', 'q-matching'].map((id) => [
      `PUT /attempts/${ATTEMPT}/items/${id}`,
      handler as (call: Call) => { status?: number; body?: unknown },
    ]),
  );

export const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT');
export const submits = (calls: Call[]) => calls.filter((c) => c.path.endsWith('/submit'));

export const choice = (...optionIds: string[]): Answer => ({ type: 'choice', optionIds });

/** A submitted attempt as the server would report it, with what it had stored. */
export function resultFor(
  stored: Record<string, Answer> = {},
  overrides: Partial<AttemptResult> = {},
  source: AttemptSession = session(),
): AttemptResult {
  const items = source.questions.map((question): ReviewItem => ({
    question: {
      ...question,
      examCode: 'AI-200',
      origin: 'generated',
      source: null,
      key: question.type === 'ordering' ? { type: 'ordering', order: [] } : choice('a'),
      explanation: 'Because.',
      optionNotes: {},
      references: [],
      validationStatus: 'verified',
      corrections: [],
    },
    answer: stored[question.id] ?? null,
    flagged: false,
    outcome: stored[question.id] ? 'incorrect' : 'unanswered',
  }));
  return { ...result, total: items.length, items, ...overrides };
}

export const emptyDashboard: Dashboard = {
  totals: { examsCompleted: 0, questionsAnswered: 0, averageScore: null, timeSpentSeconds: 0 },
  inProgress: [],
  recent: [],
  byCertification: [],
  weakAreas: [],
};

/** Fake timers that still let the testing library wait. */
export function fakeClock() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  return user;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const examReady = () => screen.findByRole('radio', { name: 'Alpha' });
export const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();
