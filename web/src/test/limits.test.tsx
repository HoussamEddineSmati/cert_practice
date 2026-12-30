/** Refusals with a wait: what is said, what is kept, and that nothing is sent again by itself. */
import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '../api/client.ts';
import { ConfigForm } from '../features/config/ConfigForm.tsx';
import { blockedByUnfinished, limitMessage, waitText } from '../lib/limits.ts';
import { useStartAttempt } from '../lib/useStartAttempt.ts';
import { detail, result, session } from './fixtures.ts';
import { ATTEMPT, inMs, renderApp, resultFor, router } from './helpers.tsx';
import { mockApi } from './mockApi.ts';

const refuse = (status: number, code: string, message: string, details?: unknown) => () => ({
  status,
  body: { error: { code, message, details } },
});
const refusal = (code: string, details?: unknown, message = 'No.', status = 429) =>
  new ApiRequestError(status, code, message, details);

describe('the wait in words', () => {
  it.each([
    [1, 'Try again in a few seconds.'],
    [45, 'Try again in less than a minute.'],
    [60, 'Try again in about 1 minute.'],
    [61, 'Try again in about 2 minutes.'],
    [720, 'Try again in about 12 minutes.'],
    [3599, 'Try again in about 1 hour.'],
    [5400, 'Try again in about 2 hours.'],
    [86_400, 'Try again in about 24 hours.'],
    [90_000, 'Try again in about 2 days.'],
  ])('%i seconds', (seconds, words) => {
    expect(waitText(seconds)).toBe(words);
  });

  it.each([undefined, null, 'soon', {}, { retryAfterSeconds: '60' }, { retryAfterSeconds: -5 }, { retryAfterSeconds: 0 }, { retryAfterSeconds: NaN }, { retryAfterSeconds: 1e12 }])(
    'falls back when the details are %j',
    (details) => {
      expect(limitMessage(refusal('TOO_MANY_ATTEMPTS', details))).toBe('Too many sign-in attempts. Try again in a few minutes.');
      expect(limitMessage(refusal('BUSY', details, 'Busy', 503))).toBe('The server is busy just now. Try again in a moment.');
      expect(limitMessage(refusal('EXAM_LIMIT', details, 'Twenty exams a day is the limit.'))).toBe('Twenty exams a day is the limit.');
    },
  );

  it.each([
    ['You have started 30 exams in the last 24 hours', 'You have started 30 exams in the last 24 hours. Try again in about 12 minutes.'],
    ['You have started 30 exams in the last 24 hours.', 'You have started 30 exams in the last 24 hours. Try again in about 12 minutes.'],
    ['Request failed with status 429.', 'You have reached a limit on starting exams. Try again in about 12 minutes.'],
    ['  ', 'You have reached a limit on starting exams. Try again in about 12 minutes.'],
  ])('says which exam limit it is, then the wait: %j', (message, shown) => {
    expect(limitMessage(refusal('EXAM_LIMIT', { reason: 'daily', retryAfterSeconds: 720 }, message))).toBe(shown);
  });

  it('knows from the reason when unfinished exams are in the way, and then promises no wait', () => {
    const open = refusal('EXAM_LIMIT', { reason: 'unfinished', retryAfterSeconds: 60 }, 'Twenty are open');
    expect(blockedByUnfinished(open)).toBe(true);
    expect(limitMessage(open)).toBe('Twenty are open.');
    const daily = refusal('EXAM_LIMIT', { reason: 'daily', retryAfterSeconds: 7200 }, 'No more today, finished or unfinished');
    expect(blockedByUnfinished(daily)).toBe(false);
    expect(limitMessage(daily)).toBe('No more today, finished or unfinished. Try again in about 2 hours.');
  });

  it.each([undefined, null, 'unfinished', {}, { reason: 'other' }, { reason: 7 }])(
    'does not take details of %j to mean unfinished exams',
    (details) => {
      const failure = refusal('EXAM_LIMIT', details, 'You have 20 unfinished exams');
      expect(blockedByUnfinished(failure)).toBe(false);
      expect(limitMessage(failure)).toBe('You have 20 unfinished exams.');
    },
  );

  it('still gives the wait when the reason is missing', () => {
    expect(limitMessage(refusal('EXAM_LIMIT', { retryAfterSeconds: 720 }, 'Limit reached'))).toBe(
      'Limit reached. Try again in about 12 minutes.',
    );
  });

  it('covers a 429 from something in front of the server, and leaves other failures alone', () => {
    expect(limitMessage(refusal('BAD_RESPONSE'))).toBe('Too many requests. Try again in a few minutes.');
    expect(limitMessage(refusal('INTERNAL', undefined, 'Broken', 500))).toBeNull();
    expect(limitMessage(new Error('x'))).toBeNull();
  });
});

describe('sign-in and sign-up', () => {
  const guest = () => ({ body: { user: null, googleEnabled: false } });

  it.each([
    ['/login', 'POST /auth/login', 'Sign in', 429, 'TOO_MANY_ATTEMPTS', 'Too many sign-in attempts. Try again in about 12 minutes.'],
    ['/login', 'POST /auth/login', 'Sign in', 503, 'BUSY', 'The server is busy just now. Try again in about 12 minutes.'],
    ['/signup', 'POST /auth/signup', 'Create account', 429, 'TOO_MANY_REQUESTS', 'Too many sign-ups from your network. Try again in about 12 minutes.'],
    ['/signup', 'POST /auth/signup', 'Create account', 503, 'BUSY', 'The server is busy just now. Try again in about 12 minutes.'],
  ])('%s says why on %i %s, keeps what was typed and sends once', async (path, route, button, status, code, message) => {
    const calls = mockApi({
      'GET /auth/session': guest,
      [route]: refuse(status, code, 'No.', { retryAfterSeconds: 720 }),
    });
    const user = userEvent.setup();
    renderApp(path);
    await user.type(await screen.findByLabelText('Email', { selector: 'input' }), 'ada@example.com');
    await user.type(screen.getByLabelText('Password', { selector: 'input' }), 'correct horse');
    if (path === '/signup') await user.type(screen.getByLabelText('Name', { selector: 'input' }), 'Ada');
    await user.click(screen.getByRole('button', { name: button }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(alert).toHaveFocus();
    expect(screen.getByLabelText('Email', { selector: 'input' })).toHaveValue('ada@example.com');
    expect(screen.getByLabelText('Password', { selector: 'input' })).toHaveValue('correct horse');
    expect(screen.getByRole('button', { name: button })).toBeEnabled();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });
});

describe('starting and retaking', () => {
  const limit = refuse(429, 'EXAM_LIMIT', 'You have 20 unfinished exams. Submit or discard one to start another', {
    reason: 'unfinished',
    retryAfterSeconds: 60,
  });
  const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;

  it('keeps the chosen settings, points to the dashboard and sends once', async () => {
    const calls = mockApi({ 'GET /attempts': () => ({ body: [] }), 'POST /attempts': limit });
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/certifications/AI-200?mode=custom']}>
        <ConfigForm detail={detail} />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole('checkbox', { name: 'Hard' }));
    await user.click(screen.getByRole('button', { name: 'Start exam' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'You have 20 unfinished exams. Submit or discard one to start another. You can finish or discard them on your dashboard.',
    );
    expect(screen.getByRole('link', { name: 'your dashboard' })).toHaveAttribute('href', '/dashboard');
    expect(screen.getByRole('checkbox', { name: 'Hard' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Start exam' })).toBeEnabled();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('says why a retake was refused', async () => {
    const calls = mockApi({
      [`GET /attempts/${ATTEMPT}/result`]: () => ({ body: resultFor() }),
      'GET /attempts': () => ({ body: [] }),
      [`POST /attempts/${ATTEMPT}/retake`]: limit,
    });
    const user = userEvent.setup();
    renderApp(`/exam/${ATTEMPT}/result`);
    await user.click(await screen.findByRole('button', { name: 'Retake same questions' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You have 20 unfinished exams.');
    expect(router.path).toBe(`/exam/${ATTEMPT}/result`);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('does not take a 429 for a lost reply', async () => {
    const config = session().config;
    let posted = false;
    // Another tab's attempt with the same settings appears while this request is refused.
    const calls = mockApi({
      'POST /attempts': () => {
        posted = true;
        return limit();
      },
      'GET /attempts': () => ({
        body: posted ? [{ ...result.summary, id: 'other', status: 'in-progress', startedAt: inMs(1000) }] : [],
      }),
      'GET /attempts/other': () => ({ body: session({ id: 'other', config }) }),
    });
    const view = renderHook(() => ({ ...useStartAttempt(), path: useLocation().pathname }), { wrapper });
    await act(() => view.result.current.start({ config }));
    await act(() => view.result.current.start({ config }));
    expect(view.result.current.path).toBe('/');
    expect((view.result.current.failure as ApiRequestError).code).toBe('EXAM_LIMIT');
    expect(calls.map((c) => `${c.method} ${c.path.split('?')[0]}`)).toEqual([
      'GET /attempts',
      'POST /attempts',
      'GET /attempts',
      'POST /attempts',
    ]);
  });
});
