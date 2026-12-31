/** The pages anyone can read: certifications signed out and in, the links to the sample, titles. */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { AuthUser, CertificationDetail, CertificationSummary } from '../../../shared/contract.ts';
import { AUTH_KEY } from '../features/auth/account.ts';
import { firstSentence } from '../lib/format.ts';
import { detail } from './fixtures.ts';
import { emptyDashboard, fail, renderApp, router } from './helpers.tsx';
import { mockApi, signedInUser } from './mockApi.ts';

const PATH = '/certifications/AI-200';
const INDEPENDENT = 'Independent, not affiliated with Microsoft.';

const summary = (overrides: Partial<CertificationSummary> = {}): CertificationSummary => ({
  ...detail,
  domains: detail.domains.map(({ id, name, weightMin, weightMax }) => ({ id, name, weightMin, weightMax })),
  ...overrides,
});

const unfinished = {
  id: 'open-1', examCode: 'AI-200', certificationTitle: 'Azure AI Engineer', mode: 'custom', status: 'in-progress',
  startedAt: '2026-12-29T10:00:00Z', submittedAt: null, deadlineAt: null, total: 3, answered: 1, flagged: 0,
  scorePercent: null, passedBenchmark: null,
};

/** As the real server: progress counts only for someone signed in. */
function server(signedIn: boolean, certification: Partial<CertificationDetail> = {}, routes: Parameters<typeof mockApi>[0] = {}) {
  const state: { user: AuthUser | null } = { user: signedIn ? signedInUser : null };
  const published = { ...detail, sampleQuestions: 7, ...certification };
  const calls = mockApi({
    'GET /auth/session': () => ({ body: { user: state.user, googleEnabled: false } }),
    'POST /auth/signup': () => {
      state.user = signedInUser;
      return { status: 201, body: { user: state.user, googleEnabled: false } };
    },
    'POST /auth/logout': () => {
      state.user = null;
      return { status: 204 };
    },
    'GET /certifications/AI-200': () => ({ body: state.user ? { ...published, incorrectCount: 4, flaggedCount: 2 } : published }),
    'GET /certifications': () => ({ body: [summary({ sampleQuestions: 7 }), summary({ examCode: 'AZ-900', sampleQuestions: 0 })] }),
    'GET /attempts': () => ({ body: [unfinished] }),
    'GET /dashboard': () => ({ body: emptyDashboard }),
    ...routes,
  });
  return { calls, state };
}

const main = () => within(screen.getByRole('main'));
const loaded = () => screen.findByRole('heading', { level: 1, name: 'Azure AI Engineer' });
const meta = () => document.querySelector('meta[name="description"]')?.getAttribute('content');
const canonical = () => document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? null;
const invitation = () => main().queryByRole('region', { name: /^(Practice AI-200|Coming soon)$/ });

describe('a certification page, signed out', () => {
  it('shows the facts, skills, weights and question counts', async () => {
    const { calls } = server(false);
    renderApp(PATH);
    await loaded();
    expect(router.path).toBe(PATH);
    expect(main().getByText('700, on a scaled range up to 1000')).toBeInTheDocument();
    expect(main().getByRole('heading', { name: 'Skills measured' })).toBeInTheDocument();
    expect(main().getAllByText('20 to 25%').length).toBeGreaterThan(0);
    expect(main().getByText('12 practice questions')).toBeInTheDocument();
    expect(main().getByText('Containers').closest('summary')).toHaveTextContent('Containers (9 questions)');
    expect(main().getByText('Run a container')).toBeInTheDocument();
    // Nothing that belongs to an account is shown or asked for.
    expect(main().queryByRole('heading', { name: 'Your practice session' })).not.toBeInTheDocument();
    expect(main().queryByRole('button', { name: 'Start exam' })).not.toBeInTheDocument();
    // StrictMode asks twice.
    expect([...new Set(calls.map((c) => c.path))].filter((path) => path !== '/auth/session')).toEqual(['/certifications/AI-200']);
  });

  it('invites to sign up or in, coming back here, and to try the sample', async () => {
    server(false);
    renderApp(PATH);
    await loaded();
    const box = within(invitation()!);
    const next = '?next=%2Fcertifications%2FAI-200';
    expect(box.getByRole('link', { name: 'Create a free account' })).toHaveAttribute('href', `/signup${next}`);
    expect(box.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', `/login${next}`);
    expect(box.getByRole('link', { name: 'Try 7 free questions' })).toHaveAttribute('href', '/sample/AI-200');
    expect(box.getByText(/12 practice questions/)).toBeInTheDocument();
  });

  it.each([
    [1, 'Try 1 free question'],
    [0, null],
  ])('with %i sample questions', async (sampleQuestions, name) => {
    server(false, { sampleQuestions });
    renderApp(PATH);
    await loaded();
    const link = main().queryByRole('link', { name: /free question/ });
    expect(link?.textContent ?? null).toBe(name);
  });

  it('says plainly that an exam has no practice questions, and invites no practice', async () => {
    server(false, { eligibleQuestions: 0, sampleQuestions: 0, pool: [] });
    renderApp(PATH);
    await loaded();
    const box = within(invitation()!);
    expect(box.getByRole('heading', { name: 'Coming soon' })).toBeInTheDocument();
    expect(box.getByText(/There are no AI-200 practice questions yet/)).toBeInTheDocument();
    expect(box.queryByRole('link', { name: 'Create a free account' })).not.toBeInTheDocument();
    expect(box.queryByRole('link', { name: /free question/ })).not.toBeInTheDocument();
    expect(box.getByRole('link', { name: 'Browse the other exams' })).toHaveAttribute('href', '/certifications');
    expect(main().queryByText(/\b0 (practice )?questions/)).not.toBeInTheDocument();
    // The tags are written by an effect, which may run after the text is on screen.
    await waitFor(() =>
      expect(meta()).toBe(
        `AI-200, Azure AI Engineer. Exam domains and weights. There are no practice questions yet. ${INDEPENDENT}`,
      ),
    );
  });

  it('lands back here, with the form, after signing up', async () => {
    server(false);
    const user = userEvent.setup();
    renderApp(PATH);
    await loaded();
    await user.click(main().getByRole('link', { name: 'Create a free account' }));
    await user.type(await screen.findByLabelText('Name', { selector: 'input' }), 'Ada');
    await user.type(screen.getByLabelText('Email', { selector: 'input' }), signedInUser.email);
    await user.type(screen.getByLabelText('Password', { selector: 'input' }), 'correct horse');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('heading', { name: 'Your practice session' })).toBeInTheDocument();
    expect(router.path).toBe(PATH);
    expect(invitation()).not.toBeInTheDocument();
  });

  it('answers an unknown code as not found', async () => {
    server(false, {}, { 'GET /certifications/NOPE': fail(404, 'NOT_FOUND') });
    renderApp('/certifications/nope');
    expect(await screen.findByRole('heading', { name: 'No such certification' })).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Page not found | ChampionCert'));
    expect(canonical()).toBeNull();
  });
});

describe('signing in and out on a certification page', () => {
  it('keeps the form as before for someone signed in', async () => {
    server(true);
    renderApp(PATH);
    await loaded();
    expect(await main().findByRole('button', { name: 'Start exam' })).toBeEnabled();
    expect(main().getByRole('radio', { name: /Incorrect questions/ })).toBeInTheDocument();
    expect(await main().findByRole('link', { name: /^Resume/ })).toBeInTheDocument();
    expect(invitation()).not.toBeInTheDocument();
    expect(main().queryByText('12 practice questions')).not.toBeInTheDocument();
  });

  it.each([
    ['here', async () => {
      const user = userEvent.setup();
      await user.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: 'Sign out' }));
    }],
    ['in another tab', async () => {
      await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key: AUTH_KEY, newValue: 'out:1' })));
    }],
  ])('leaves nothing of the account after signing out %s', async (_name, signOut) => {
    server(true);
    renderApp(PATH);
    await screen.findByRole('link', { name: /^Resume/ });
    await signOut();
    await waitFor(() => expect(invitation()).toBeInTheDocument());
    await loaded();
    expect(router.path).toBe(PATH);
    expect(main().queryByRole('link', { name: /^Resume/ })).not.toBeInTheDocument();
    expect(main().queryByText(/Incorrect questions|Flagged questions|Unfinished/)).not.toBeInTheDocument();
    expect(main().queryByText(/Your session ended/)).not.toBeInTheDocument();
  });

  it('says so when the session ends under the person', async () => {
    let ended = false;
    server(true, {}, {
      'GET /auth/session': () => ({ body: { user: ended ? null : signedInUser, googleEnabled: false, emailEnabled: false, remindersEnabled: false } }),
      'GET /attempts': () => {
        ended = true;
        return fail(401, 'UNAUTHENTICATED')();
      },
    });
    renderApp(PATH);
    expect(await screen.findByText(/Your session ended\. Sign in again to set up practice/)).toBeInTheDocument();
    expect(router.path).toBe(PATH);
    await loaded();
    expect(main().queryByRole('button', { name: 'Start exam' })).not.toBeInTheDocument();
  });
});

describe('the library search in the address', () => {
  const search = () => screen.getByRole('searchbox', { name: 'Search' });
  const codes = () => [...document.querySelectorAll('.cert .code')].map((code) => code.textContent);

  it('is taken from ?q= on load, and followed through links, Back and Forward', async () => {
    server(false);
    renderApp('/certifications?q=az-900');
    await screen.findByText('AZ-900', { selector: '.code' });
    expect(search()).toHaveValue('az-900');
    expect(codes()).toEqual(['AZ-900']);

    await act(async () => void router.navigate('/certifications?q=ai-200'));
    expect(search()).toHaveValue('ai-200');
    expect(codes()).toEqual(['AI-200']);

    await act(async () => void router.navigate(-1));
    expect(search()).toHaveValue('az-900');
    expect(codes()).toEqual(['AZ-900']);

    await act(async () => void router.navigate(1));
    expect(search()).toHaveValue('ai-200');
    expect(codes()).toEqual(['AI-200']);
  });
});

describe('a library card', () => {
  const card = async (examCode: string) => {
    const code = await screen.findByText(examCode, { selector: '.code' });
    return within(code.closest('li')!);
  };
  const library = (certifications: CertificationSummary[]) =>
    server(false, {}, { 'GET /certifications': () => ({ body: certifications }) });

  it('leads to setting up practice when the exam has questions', async () => {
    library([summary({ eligibleQuestions: 12 })]);
    renderApp('/certifications');
    const found = await card('AI-200');
    const link = found.getByRole('link', { name: /^Set up practice ?for AI-200$/ });
    expect(link).toHaveAttribute('href', '/certifications/AI-200');
    // A button, and not the primary one: a library of them would have a page of primaries.
    expect(link).toHaveClass('button');
    expect(link).not.toHaveClass('button-primary');
    expect(found.getByText('12 questions')).toBeInTheDocument();
    expect(found.queryByText('Coming soon')).not.toBeInTheDocument();
  });

  it('says coming soon when it has none, and still leads to the skills', async () => {
    library([summary({ examCode: 'AZ-305', eligibleQuestions: 0 })]);
    renderApp('/certifications');
    const found = await card('AZ-305');
    const link = found.getByRole('link', { name: 'Coming soon: AZ-305, view skills measured' });
    expect(link).toHaveTextContent(/^Coming soon$/);
    expect(link).toHaveAttribute('href', '/certifications/AZ-305');
    expect(link).not.toHaveClass('button');
    expect(found.getByText('No questions yet')).toBeInTheDocument();
    expect(found.queryByRole('link', { name: /Set up practice/ })).not.toBeInTheDocument();
  });
});

describe('a notice that the skills change', () => {
  const first = 'Skills measured change on Jan. 14, 2027.';
  const whole = `${first} The study guide now shows only the new version; its change log reports minor changes, e.g. to RAG.`;

  it('is its first sentence on a library card', async () => {
    server(false, {}, { 'GET /certifications': () => ({ body: [summary({ upcomingChange: whole })] }) });
    renderApp('/certifications');
    const item = (await screen.findByText('AI-200', { selector: '.code' })).closest('li')!;
    expect(item.querySelector('.changes li')!.textContent).toBe(first);
  });

  it('is whole on the certification page', async () => {
    server(false, { upcomingChange: whole });
    renderApp(PATH);
    await loaded();
    expect(document.querySelector('.changes li')!.textContent).toBe(whole);
  });

  it.each([
    ['A change is due. More follows.', 'A change is due.'],
    ['New on 1.2.2027 for version 2.5 of the guide. More follows.', 'New on 1.2.2027 for version 2.5 of the guide.'],
    ['Changes in the U.S. Government cloud, e.g. Azure Arc, etc. are listed. More follows.', 'Changes in the U.S. Government cloud, e.g. Azure Arc, etc. are listed.'],
    ['Due Dec. 1, 2027', 'Due Dec. 1, 2027'],
  ])('ends "%s" at a sentence, not at a date or an abbreviation', (text, sentence) => {
    expect(firstSentence(text)).toBe(sentence);
  });
});

describe('links to the sample', () => {
  it('are on the library cards that have one, for a visitor', async () => {
    server(false);
    renderApp('/certifications');
    const link = await screen.findByRole('link', { name: /^Try 7 free questions ?for AI-200$/ });
    expect(link).toHaveAttribute('href', '/sample/AI-200');
    expect(screen.queryByRole('link', { name: /free questions for AZ-900/ })).not.toBeInTheDocument();
  });

  it('are not offered to someone signed in', async () => {
    server(true);
    renderApp('/certifications');
    await screen.findByRole('link', { name: /AZ-900/ });
    expect(screen.queryByRole('link', { name: /free question/ })).not.toBeInTheDocument();
  });
});

describe('titles, description and canonical address', () => {
  const origin = window.location.origin;

  it('follow the page during navigation', async () => {
    server(false);
    renderApp('/');
    await screen.findByRole('navigation', { name: 'Main' });
    await waitFor(() => expect(document.title).toBe('ChampionCert | Azure certification practice exams'));
    expect(canonical()).toBe(`${origin}/`);

    await act(async () => void router.navigate('/certifications'));
    await waitFor(() => expect(document.title).toBe('Exams Library | ChampionCert'));
    expect(canonical()).toBe(`${origin}/certifications`);
    expect(meta()).toBe(`Browse Microsoft Azure certifications and their practice exams. ${INDEPENDENT}`);

    // Typed in lower case, listed under the one address.
    await act(async () => void router.navigate('/certifications/ai-200?mode=custom'));
    await loaded();
    // The description is the last to change: the title and address are there while it still loads.
    await waitFor(() =>
      expect(meta()).toBe(
        `AI-200, Azure AI Engineer. Practise with 12 practice questions, with explanations. ${INDEPENDENT}`,
      ),
    );
    expect(document.title).toBe('AI-200 practice exam | ChampionCert');
    expect(canonical()).toBe(`${origin}/certifications/AI-200`);
    expect(document.querySelectorAll('meta[name="description"], link[rel="canonical"]')).toHaveLength(2);

    // A page that is not listed has no canonical address and the site's description.
    await act(async () => void router.navigate('/login'));
    await waitFor(() => expect(document.title).toBe('Sign in | ChampionCert'));
    expect(canonical()).toBeNull();
    expect(meta()).toContain('timed Microsoft Azure certification practice exams');
  });
});
