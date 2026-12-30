import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { ConfigForm } from '../features/config/ConfigForm.tsx';
import { checkConfig, initialDraft, poolCount } from '../features/config/configModel.ts';
import { detail, session } from './fixtures.ts';
import { mockApi } from './mockApi.ts';

const draft = (query = '') => initialDraft(detail, new URLSearchParams(query));

describe('session configuration', () => {
  it('counts matching questions from the pool', () => {
    expect(poolCount(detail.pool, [], [])).toBe(12);
    expect(poolCount(detail.pool, ['ai-200-d1-o1'], [])).toBe(9);
    expect(poolCount(detail.pool, ['ai-200-d1-o1'], ['hard'])).toBe(4);
    expect(poolCount(detail.pool, ['ai-200-d1-o2'], ['hard'])).toBe(0);
  });

  it('starts a full exam from the official defaults', () => {
    const check = checkConfig(draft(), detail);
    expect(check.config).toMatchObject({ mode: 'full', questionCount: 50, timeLimitMinutes: 100, objectiveIds: [] });
    expect(check.notice).toContain('12');
  });

  it('presets a custom session from a weak-area link and ignores unknown ids', () => {
    expect(draft('mode=custom&objective=ai-200-d1-o2&objective=nope')).toMatchObject({
      mode: 'custom',
      objectiveIds: ['ai-200-d1-o2'],
      timed: false,
    });
  });

  it('rejects out-of-range numbers and filters that match nothing', () => {
    expect(checkConfig({ ...draft(), count: '151' }, detail).errors.count).toBeDefined();
    expect(checkConfig({ ...draft(), count: '' }, detail).config).toBeNull();
    expect(checkConfig({ ...draft(), minutes: '241' }, detail).errors.minutes).toBeDefined();
    expect(checkConfig({ ...draft(), timed: false, minutes: '' }, detail).config?.timeLimitMinutes).toBeNull();
    const none = checkConfig({ ...draft('mode=custom'), objectiveIds: ['ai-200-d1-o2'], difficulties: ['hard'] }, detail);
    expect(none.errors.filters).toBeDefined();
    expect(none.config).toBeNull();
  });

  it('shows the live count and creates one attempt for a double click', async () => {
    let release = () => {};
    const calls = mockApi({
      'GET /attempts': () => ({ body: [] }),
      'POST /attempts': () => new Promise((resolve) => (release = () => resolve({ status: 201, body: session() }))),
    });
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/certifications/AI-200?mode=custom']}>
        <ConfigForm detail={detail} />
      </MemoryRouter>,
    );
    expect(screen.getByText('12', { selector: 'strong' })).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Hard' }));
    expect(screen.getByText('4', { selector: 'strong' })).toBeInTheDocument();

    await user.dblClick(screen.getByRole('button', { name: 'Start exam' }));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({
      mode: 'custom',
      difficulties: ['hard'],
      timeLimitMinutes: null,
    });
    release();
  });

  it('cannot start an exam that has no questions, and says why', () => {
    render(
      <MemoryRouter>
        <ConfigForm detail={{ ...detail, eligibleQuestions: 0, pool: [] }} />
      </MemoryRouter>,
    );
    const button = screen.getByRole('button', { name: 'Coming soon' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/no practice questions for this exam yet/);
    expect(screen.queryByRole('button', { name: 'Start exam' })).not.toBeInTheDocument();
  });
});
