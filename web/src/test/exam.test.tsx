import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { QuestionGroup } from '../../../shared/contract.ts';
import { ExamPage } from '../features/exam/ExamPage.tsx';
import { mirrorKey, resetQueues } from '../features/exam/saveQueue.ts';
import { ResultPage } from '../features/result/ResultPage.tsx';
import { multiple, result, session, single } from './fixtures.ts';
import { mockApi } from './mockApi.ts';

const app = () =>
  render(
    <StrictMode>
      <MemoryRouter initialEntries={['/exam/attempt-1']}>
        <Routes>
          <Route path="/exam/:id" element={<ExamPage />} />
          <Route path="/exam/:id/result" element={<ResultPage />} />
          <Route path="/dashboard" element={<p>Dashboard</p>} />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  );

const ok = () => ({ body: {} });
const items = {
  'PUT /attempts/attempt-1/items/q-single': ok,
  'PUT /attempts/attempt-1/items/q-multiple': ok,
  'PUT /attempts/attempt-1/items/q-ordering': ok,
};

afterEach(() => resetQueues());

describe('exam screen', () => {
  it('saves choices, navigates with focus on the heading, flags and submits', async () => {
    const calls = mockApi({
      'GET /attempts/attempt-1': () => ({ body: session() }),
      'POST /attempts/attempt-1/submit': () => ({ body: result }),
      ...items,
    });
    const user = userEvent.setup();
    app();

    await user.click(await screen.findByRole('radio', { name: 'Bravo' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Question 2 of 3' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Mark for Review' }));
    expect(screen.getByRole('button', { name: 'Mark for Review' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Question list' }));
    const list = screen.getByRole('dialog', { name: 'Question list' });
    expect(within(list).getByRole('button', { name: 'Question 1, answered' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'Question 2, unanswered, marked for review' })).toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: 'Question 1, answered' }));
    expect(screen.getByRole('radio', { name: 'Bravo' })).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Finish exam' }));
    await user.click(screen.getByRole('button', { name: 'Submit exam' }));
    expect(await screen.findByRole('heading', { name: 'Your score' })).toBeInTheDocument();

    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts.at(-1)).toMatchObject({ path: '/attempts/attempt-1/items/q-multiple', body: { answer: null, flagged: true } });
    expect(calls.filter((c) => c.path.endsWith('/submit'))).toHaveLength(1);
  });

  it('returns focus to the control that opened a dialog', async () => {
    mockApi({ 'GET /attempts/attempt-1': () => ({ body: session() }), ...items });
    const user = userEvent.setup();
    app();
    const opener = await screen.findByRole('button', { name: 'Question list' });
    await user.click(opener);
    await user.click(screen.getByRole('button', { name: 'Close dialog' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('replays unsaved changes after a refresh and shows them', async () => {
    localStorage.setItem(
      mirrorKey('attempt-1'),
      JSON.stringify({ 'q-single': { answer: { type: 'choice', optionIds: ['c'] }, flagged: false } }),
    );
    const calls = mockApi({ 'GET /attempts/attempt-1': () => ({ body: session() }), ...items });
    app();
    expect(await screen.findByRole('radio', { name: 'Charlie' })).toBeChecked();
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.path.endsWith('q-single'))).toBe(true));
  });

  it('says when an answer is not saved', async () => {
    mockApi({
      'GET /attempts/attempt-1': () => ({ body: session() }),
      'PUT /attempts/attempt-1/items/q-single': () => ({ status: 500, body: { error: { code: 'INTERNAL', message: 'x' } } }),
    });
    const user = userEvent.setup();
    app();
    await user.click(await screen.findByRole('radio', { name: 'Alpha' }));
    expect(await screen.findByRole('button', { name: 'Retry now' })).toBeInTheDocument();
    expect(screen.getByText('Not saved')).toBeInTheDocument();
  });

  it('goes to the result when the attempt is already finished', async () => {
    mockApi({
      'GET /attempts/attempt-1': () => ({ status: 409, body: { error: { code: 'ATTEMPT_FINISHED', message: 'done' } } }),
      'GET /attempts/attempt-1/result': () => ({ body: result }),
    });
    app();
    expect(await screen.findByRole('heading', { name: 'Your score' })).toBeInTheDocument();
  });

  it('submits by itself when the time is up', async () => {
    const past = new Date(Date.now() - 1000).toISOString();
    const calls = mockApi({
      'GET /attempts/attempt-1': () => ({ body: session({ deadlineAt: past }) }),
      'POST /attempts/attempt-1/submit': () => ({ body: { ...result, autoSubmitted: true } }),
    });
    app();
    expect(await screen.findByRole('heading', { name: 'Your score' })).toBeInTheDocument();
    expect(calls.filter((c) => c.path.endsWith('/submit'))).toHaveLength(1);
  });

  it('keeps the case study tab while moving between its questions', async () => {
    const group: QuestionGroup = {
      id: 'case-1',
      kind: 'case-study',
      title: 'Contoso',
      sections: [
        { title: 'Overview', body: 'A shop.' },
        { title: 'Requirements', body: '- Fast\n- Cheap' },
      ],
    };
    const questions = [single, multiple].map((q) => ({ ...q, groupId: 'case-1' }));
    mockApi({ 'GET /attempts/attempt-1': () => ({ body: session({ questions, groups: [group] }) }), ...items });
    const user = userEvent.setup();
    app();
    await user.click(await screen.findByRole('tab', { name: 'Requirements' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('tab', { name: 'Requirements' })).toHaveAttribute('aria-selected', 'true');
    screen.getByRole('tab', { name: 'Requirements' }).focus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveTextContent('A shop.');
  });

  it('offers a retry when the exam cannot be loaded', async () => {
    let fail = true;
    mockApi({
      'GET /attempts/attempt-1': () =>
        fail ? { status: 500, body: { error: { code: 'INTERNAL', message: 'The server failed.' } } } : { body: session() },
    });
    const user = userEvent.setup();
    app();
    expect(await screen.findByRole('alert')).toHaveTextContent('The server failed.');
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('radio', { name: 'Alpha' })).toBeInTheDocument();
  });
});
