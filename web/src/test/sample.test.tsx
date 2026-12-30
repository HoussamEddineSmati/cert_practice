/** The free sample: which quiz, grading of each type, the walk through it, and its failures. */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { QuestionType, SampleQuestion, SampleQuiz } from '../../../shared/contract.ts';
import { isCorrect, needed } from '../features/sample/grade.ts';
import { detail } from './fixtures.ts';
import { choice, deferred, fail, renderApp, router } from './helpers.tsx';
import { mockApi, signedInUser } from './mockApi.ts';

function question(id: string, type: QuestionType, texts: string[], keys: string[], more: Partial<SampleQuestion> = {}): SampleQuestion {
  return {
    id,
    type,
    stem: `Stem of ${id}`,
    options: texts.map((text, i) => ({ id: 'abcd'[i]!, text })),
    selectCount: type === 'multiple' ? keys.length : null,
    groupId: null,
    topic: `Topic of ${id}`,
    domainName: 'Compute',
    explanation: `Explanation of ${id}`,
    optionNotes: {},
    references: [],
    key: { type: 'choice', optionIds: keys },
    ...more,
  };
}

const single = question('one', 'single', ['Alpha', 'Bravo', 'Charlie'], ['b'], {
  optionNotes: { a: 'Alpha is slower.' },
  references: [{ title: 'About Bravo', url: 'https://learn.microsoft.com/bravo' }],
});
const multiple = question('two', 'multiple', ['Red', 'Green', 'Blue'], ['a', 'c'], { groupId: 'g1' });
const trueFalse = question('three', 'true-false', ['True', 'False'], ['a'], { groupId: 'g1' });
const yesNo = question('four', 'yes-no', ['Yes', 'No'], ['b']);

const quiz: SampleQuiz = {
  examCode: 'AI-200',
  title: 'Azure AI Engineer',
  groups: [{ id: 'g1', kind: 'scenario', title: 'Contoso', sections: [{ title: 'Background', body: 'Contoso runs a shop.' }] }],
  questions: [single, multiple, trueFalse, yesNo],
};

describe('grading', () => {
  it.each([
    ['single', single, ['b'], true],
    ['single, wrong', single, ['a'], false],
    ['multiple, the whole set in any order', multiple, ['c', 'a'], true],
    ['multiple, part of it', multiple, ['a'], false],
    ['multiple, one wrong', multiple, ['a', 'b'], false],
    ['multiple, more than the key', multiple, ['a', 'b', 'c'], false],
    ['multiple, one twice', multiple, ['a', 'a'], false],
    ['true-false', trueFalse, ['a'], true],
    ['true-false, wrong', trueFalse, ['b'], false],
    ['yes-no', yesNo, ['b'], true],
    ['yes-no, wrong', yesNo, ['a'], false],
  ])('%s', (_name, asked, picked, right) => {
    expect(isCorrect(asked, choice(...picked))).toBe(right);
  });

  it('gives nothing for no answer', () => {
    expect(isCorrect(single, null)).toBe(false);
  });

  it('needs as many ticks as the question asks for', () => {
    expect(needed(multiple)).toBe(2);
    expect(needed({ type: 'multiple', selectCount: null })).toBe(1);
    expect(needed(trueFalse)).toBe(1);
  });
});

function server(signedIn = false, routes: Parameters<typeof mockApi>[0] = {}) {
  return mockApi({
    'GET /auth/session': () => ({ body: { user: signedIn ? signedInUser : null, googleEnabled: false } }),
    'GET /sample/AI-200': () => ({ body: quiz }),
    ...routes,
  });
}

const main = () => within(screen.getByRole('main'));
const heading = (name: string | RegExp, level = 2) => screen.findByRole('heading', { level, name });
const asked = (number: number) => heading(`Question ${number} of 4`);
const tick = (name: string) => screen.getByRole(/^(Red|Green|Blue)$/.test(name) ? 'checkbox' : 'radio', { name });
const button = (name: string) => main().getByRole('button', { name });
const progress = () => main().getByRole('progressbar', { name: 'Questions answered' });

describe('the quiz', () => {
  it('asks one question at a time and marks it, moving focus on each step', async () => {
    const calls = server();
    const user = userEvent.setup();
    renderApp('/sample/ai-200');
    await asked(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('AI-200 sample questions');
    await waitFor(() => expect(document.title).toBe('Free AI-200 sample questions | ChampionCert'));
    expect(main().getByText('Stem of one')).toBeInTheDocument();
    expect(main().queryByText('Stem of two')).not.toBeInTheDocument();
    expect(main().queryByText('Explanation of one')).not.toBeInTheDocument();
    expect(progress()).toHaveAttribute('value', '0');

    // Nothing ticked: it says what is missing and marks nothing.
    await user.click(button('Check answer'));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose an answer first.');
    await user.click(tick('Alpha'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(button('Check answer'));

    const verdict = main().getByRole('heading', { level: 3, name: 'Incorrect' });
    expect(verdict).toHaveFocus();
    // Words, not colour alone.
    const [alpha, bravo] = within(main().getByRole('list', { name: 'Options' })).getAllByRole('listitem');
    expect(alpha).toHaveTextContent('Your answer');
    expect(alpha).toHaveTextContent('Incorrect');
    expect(alpha).toHaveTextContent('Alpha is slower.');
    expect(bravo).toHaveTextContent('Correct answer');
    expect(main().getByText('Explanation of one')).toBeInTheDocument();
    expect(main().getByRole('link', { name: /About Bravo/ })).toHaveAttribute('href', 'https://learn.microsoft.com/bravo');
    expect(progress()).toHaveAttribute('value', '1');

    await user.click(button('Next question'));
    expect(await asked(2)).toHaveFocus();
    expect(main().getByRole('heading', { name: 'Contoso' })).toBeInTheDocument();
    expect(main().getByText('Contoso runs a shop.')).toBeInTheDocument();
    // Nothing was sent anywhere or stored.
    const sent = new Set(calls.map((c) => `${c.method} ${c.path}`));
    sent.delete('GET /auth/session');
    expect([...sent]).toEqual(['GET /sample/AI-200']);
    expect(Object.keys(localStorage).filter((key) => key !== 'azp:user' && key !== 'azp:auth')).toEqual([]);
    expect(Object.keys(sessionStorage)).toEqual([]);
  });

  it('runs to the score, a review and an invitation that comes back to the certification', async () => {
    server();
    const user = userEvent.setup();
    renderApp('/sample/AI-200');
    await asked(1);
    await user.click(tick('Bravo'));
    await user.click(button('Check answer'));
    expect(main().getByRole('heading', { level: 3, name: 'Correct' })).toHaveFocus();
    await user.click(button('Next question'));

    // The whole set: one of two is not yet an answer, two with a wrong one is wrong.
    await asked(2);
    expect(main().getByText('Contoso runs a shop.')).toBeInTheDocument();
    await user.click(tick('Red'));
    await user.click(button('Check answer'));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose 2 answers first.');
    await user.click(tick('Green'));
    await user.click(button('Check answer'));
    expect(main().getByRole('heading', { level: 3, name: 'Incorrect' })).toBeInTheDocument();
    expect(main().getByText('The point needs every correct answer and no other.')).toBeInTheDocument();
    await user.click(button('Next question'));

    await asked(3);
    expect(main().getByText('Contoso runs a shop.')).toBeInTheDocument();
    await user.click(tick('True'));
    await user.click(button('Check answer'));
    await user.click(button('Next question'));

    await asked(4);
    expect(main().queryByText('Contoso runs a shop.')).not.toBeInTheDocument();
    await user.click(tick('No'));
    await user.click(button('Check answer'));
    await user.click(button('See your score'));

    const score = await heading('You got 3 of 4 right');
    expect(score).toHaveFocus();
    expect(main().getByText('75%')).toBeInTheDocument();
    const next = '?next=%2Fcertifications%2FAI-200';
    expect(main().getByRole('link', { name: 'Create a free account' })).toHaveAttribute('href', `/signup${next}`);
    expect(main().getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', `/login${next}`);
    const rows = main().getAllByRole('group').filter((node) => node.tagName === 'DETAILS');
    expect(rows.map((row) => row.querySelector('summary')!.textContent)).toEqual([
      'Correct Question 1: Topic of one',
      'Incorrect Question 2: Topic of two',
      'Correct Question 3: Topic of three',
      'Correct Question 4: Topic of four',
    ]);

    await user.click(button('Try the sample again'));
    expect(await asked(1)).toHaveFocus();
    expect(tick('Bravo')).not.toBeChecked();
    expect(progress()).toHaveAttribute('value', '0');
  });

  it('can be done from the keyboard alone', async () => {
    server(false, { 'GET /sample/AI-200': () => ({ body: { ...quiz, questions: [single] } }) });
    const user = userEvent.setup();
    renderApp('/sample/AI-200');
    await heading('Question 1 of 1');
    tick('Alpha').focus();
    await user.keyboard('{ArrowDown}');
    expect(tick('Bravo')).toBeChecked();
    await user.keyboard('{Enter}');
    expect(main().getByRole('heading', { level: 3, name: 'Correct' })).toHaveFocus();
    button('See your score').focus();
    await user.keyboard('{Enter}');
    expect(await heading('You got 1 of 1 right')).toHaveFocus();
  });

  it('offers practice rather than an account to someone signed in', async () => {
    server(true, { 'GET /sample/AI-200': () => ({ body: { ...quiz, questions: [single] } }) });
    const user = userEvent.setup();
    renderApp('/sample/AI-200');
    await heading('Question 1 of 1');
    await user.click(tick('Alpha'));
    await user.click(button('Check answer'));
    await user.click(button('See your score'));
    expect(main().getByRole('link', { name: 'Set up practice' })).toHaveAttribute('href', '/certifications/AI-200');
    expect(main().queryByRole('link', { name: 'Create a free account' })).not.toBeInTheDocument();
  });

  it('shows that it is loading', async () => {
    const reply = deferred();
    server(false, { 'GET /sample/AI-200': () => reply.promise });
    renderApp('/sample/AI-200');
    expect(await screen.findByText('Loading sample questions')).toBeInTheDocument();
    reply.resolve({ body: quiz });
    expect(await asked(1)).toBeInTheDocument();
  });

  it.each([
    ['there is none', fail(404, 'NOT_FOUND', 'Sample not found')],
    ['it is empty', () => ({ body: { ...quiz, questions: [] } })],
  ])('says so when %s', async (_name, reply) => {
    server(false, { 'GET /sample/AI-200': reply });
    renderApp('/sample/AI-200');
    expect(await screen.findByRole('heading', { name: 'No free sample here' })).toBeInTheDocument();
    expect(main().getByRole('link', { name: 'Browse exams' })).toHaveAttribute('href', '/certifications');
    await waitFor(() => expect(document.title).toBe('Page not found | ChampionCert'));
  });

  it('says so when it cannot be loaded, and tries again', async () => {
    let up = false;
    server(false, { 'GET /sample/AI-200': () => (up ? { body: quiz } : fail(500, 'INTERNAL', 'The server broke.')()) });
    const user = userEvent.setup();
    renderApp('/sample/AI-200');
    expect(await screen.findByRole('alert')).toHaveTextContent('The server broke.');
    up = true;
    await user.click(button('Try again'));
    expect(await asked(1)).toBeInTheDocument();
  });
});

describe('the list of samples', () => {
  const offer = (examCode: string, sampleQuestions: number) => ({
    ...detail,
    examCode,
    title: `Certification ${examCode}`,
    sampleQuestions,
  });
  const list = (...rows: ReturnType<typeof offer>[]) => ({ 'GET /certifications': () => ({ body: rows }) });
  const canonical = () => document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? null;

  it('lists the exams that have one', async () => {
    server(false, list(offer('AI-200', 7), offer('AZ-900', 0), offer('AI-901', 1)));
    renderApp('/sample');
    expect(await screen.findByRole('link', { name: /^Try 7 free questions ?for AI-200$/ })).toHaveAttribute('href', '/sample/AI-200');
    expect(screen.getByRole('link', { name: /^Try 1 free question ?for AI-901$/ })).toHaveAttribute('href', '/sample/AI-901');
    expect(screen.queryByText('AZ-900')).not.toBeInTheDocument();
    await waitFor(() => expect(canonical()).toBe(`${window.location.origin}/sample`));
    expect(document.title).toBe('Free sample questions | ChampionCert');
    expect(document.querySelector('meta[name="description"]')).toHaveAttribute(
      'content',
      'Try free Microsoft Azure certification sample questions with answers and explanations, without an account. Independent, not affiliated with Microsoft.',
    );
  });

  it('goes straight to the quiz when there is only one, without leaving a step behind', async () => {
    server(false, list(offer('AI-200', 4), offer('AZ-900', 0)));
    renderApp('/sample');
    expect(await asked(1)).toBeInTheDocument();
    await waitFor(() => expect(router.path).toBe('/sample/AI-200'));
  });

  it('says so when there is none', async () => {
    server(false, list(offer('AZ-900', 0)));
    renderApp('/sample');
    expect(await screen.findByRole('heading', { name: 'No free sample yet' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Free sample questions | ChampionCert'));
    expect(canonical()).toBeNull();
  });

  it('says so when it cannot be loaded', async () => {
    server(false, { 'GET /certifications': fail(500, 'INTERNAL', 'The server broke.') });
    renderApp('/sample');
    expect(await screen.findByRole('alert')).toHaveTextContent('The server broke.');
  });
});
