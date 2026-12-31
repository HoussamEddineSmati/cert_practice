/** The landing page and the site header, signed in and signed out. */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import catalog from '../../../content/catalog.json';
import type { AuthUser, CertificationSummary } from '../../../shared/contract.ts';
import { EXAMPLE_TEXT } from '../features/landing/ExamIllustration.tsx';
import { deferred, emptyDashboard, fail, renderApp, router } from './helpers.tsx';
import { mockApi, signedInUser } from './mockApi.ts';

const exam = (examCode: string, eligibleQuestions: number): CertificationSummary => ({
  examCode,
  title: `Certification ${examCode}`,
  examTitle: `Exam ${examCode}`,
  level: 'Associate',
  description: 'A description.',
  status: 'active',
  durationMinutes: 100,
  durationSource: 'certification-page',
  passingScore: 700,
  skillsMeasuredAsOf: null,
  retirementDate: null,
  upcomingChange: null,
  prerequisites: null,
  certificationUrl: 'https://example.test/c',
  studyGuideUrl: 'https://example.test/s',
  lastVerified: '2026-12-01',
  domains: [{ id: `${examCode}-d1`, name: 'Storage', weightMin: 40, weightMax: 45 }],
  eligibleQuestions,
  sampleQuestions: 0,
});

const CATALOG = [exam('AI-200', 174), exam('AZ-900', 0), exam('AI-901', 161)];

type Reply = { status?: number; body?: unknown };
function server(user: AuthUser | null, certifications: () => Reply | Promise<Reply> = () => ({ body: CATALOG })) {
  return mockApi({
    'GET /auth/session': () => ({ body: { user, googleEnabled: false } }),
    'GET /certifications': certifications,
    'GET /dashboard': () => ({ body: emptyDashboard }),
  });
}

const header = () => within(screen.getByRole('navigation', { name: 'Main' }));
const main = () => within(screen.getByRole('main'));
const links = () => header().getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]);
const open = async (path = '/') => {
  renderApp(path);
  await screen.findByRole('navigation', { name: 'Main' });
};

const scrolled = vi.fn();
beforeEach(() => {
  scrolled.mockClear();
  Element.prototype.scrollIntoView = scrolled;
  window.scrollTo = vi.fn();
});
afterEach(() => {
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

describe('signed out', () => {
  it('offers the exams, the two sections of the landing page, sign in and a free start', async () => {
    server(null);
    await open();
    expect(links()).toEqual([
      ['Exams Library', '/certifications'],
      ['Practice Tests', '/#practice-tests'],
      ['Performance Analytics', '/#features'],
      ['Sign In', '/login'],
      ['Start Free Practice', '/sample'],
    ]);
    expect(header().queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'ChampionCert, home' })).toHaveAttribute('href', '/');
  });

  it('sends the hero buttons to the free sample and to the exams', async () => {
    server(null);
    await open();
    expect(main().getByRole('heading', { level: 1 })).toHaveTextContent('Practice Smarter. Pass Your Certification on Day One.');
    expect(main().getByRole('link', { name: 'Start Free Practice Test' })).toHaveAttribute('href', '/sample');
    expect(main().getByRole('link', { name: 'Explore Exams' })).toHaveAttribute('href', '/certifications');
    await waitFor(() => expect(document.title).toBe('ChampionCert | Azure certification practice exams'));
  });

  it('keeps where the person was heading when moving from sign in to sign up', async () => {
    server(null);
    await open('/login?next=%2Fhistory');
    expect(header().getByRole('link', { name: 'Sign In' })).toHaveAttribute('href', '/login?next=%2Fhistory');
    expect(main().getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/signup?next=%2Fhistory');
    // Free practice is the sample, which needs no account and so no way back.
    expect(header().getByRole('link', { name: 'Start Free Practice' })).toHaveAttribute('href', '/sample');
  });

  it.each([
    ['Practice Tests', 'practice-tests', 'Ready to sit now'],
    ['Performance Analytics', 'features', 'Engineered for Exam Day Success'],
  ])('%s goes to its section from another page, and again when already there', async (name, id, title) => {
    server(null);
    const user = userEvent.setup();
    await open('/login');
    await user.click(screen.getByRole('button', { name: 'Menu' }));
    await user.click(header().getByRole('link', { name }));
    const section = await screen.findByRole('region', { name: title });
    expect(section).toHaveAttribute('id', id);
    expect(router.path).toBe('/');
    expect(section).toHaveFocus();
    expect(scrolled.mock.contexts.at(-1)).toBe(section);
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-expanded', 'false');
    // Not marked as the current page: it is a part of one.
    expect(header().getByRole('link', { name })).not.toHaveAttribute('aria-current');

    const before = scrolled.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Menu' }));
    await user.click(header().getByRole('link', { name }));
    await waitFor(() => expect(scrolled.mock.calls.length).toBeGreaterThan(before));
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('the logo', () => {
  it('scrolls to the top when already on the landing page', async () => {
    server(null);
    const user = userEvent.setup();
    await open();
    await user.click(header().getByRole('link', { name: 'Practice Tests' }));
    vi.mocked(window.scrollTo).mockClear();
    await user.click(screen.getByRole('link', { name: 'ChampionCert, home' }));
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('leaves the page where it is when the click opens another tab', async () => {
    server(null);
    const user = userEvent.setup();
    await open();
    vi.mocked(window.scrollTo).mockClear();
    await user.keyboard('{Control>}');
    await user.click(screen.getByRole('link', { name: 'ChampionCert, home' }));
    await user.keyboard('{/Control}');
    expect(window.scrollTo).not.toHaveBeenCalled();
  });
});

describe('signed in', () => {
  it('offers an administrator the real destinations and the account', async () => {
    server(signedInUser);
    await open();
    expect(links()).toEqual([
      ['Exams Library', '/certifications'],
      ['Dashboard', '/dashboard'],
      ['History', '/history'],
      ['Question bank', '/admin'],
      ['Account', '/account'],
    ]);
    expect(header().getByText(signedInUser.name)).toBeInTheDocument();
    expect(header().getByRole('button', { name: 'Sign out' })).toBeEnabled();
  });

  it('keeps the question bank for administrators', async () => {
    server({ ...signedInUser, isAdmin: false });
    await open();
    expect(links().map(([text]) => text)).toEqual(['Exams Library', 'Dashboard', 'History', 'Account']);
  });

  it('starts practice at the exams instead of signing up', async () => {
    server(signedInUser);
    await open();
    expect(main().getByRole('link', { name: 'Start Free Practice Test' })).toHaveAttribute('href', '/certifications');
    expect(main().getByRole('link', { name: 'Explore Exams' })).toHaveAttribute('href', '/certifications');
  });

  it('names the site in the title of other pages', async () => {
    server(signedInUser);
    await open('/dashboard');
    await waitFor(() => expect(document.title).toBe('Dashboard | ChampionCert'));
  });
});

describe('facts line and chips', () => {
  const chips = () => within(main().getByRole('list', { name: 'Exams with practice questions' })).queryAllByRole('link');
  const facts = () => main().getByText('Explanations with official references').closest('ul')!;

  it('shows no number while the catalog is loading, then the real one', async () => {
    const reply = deferred();
    server(null, () => reply.promise);
    await open();
    expect(facts()).toHaveTextContent('Counting practice questions');
    expect(facts().textContent).not.toMatch(/\d/);
    expect(chips()).toHaveLength(0);

    reply.resolve({ body: CATALOG });
    expect(await main().findByText('335 questions ready to practice')).toBeInTheDocument();
    expect(facts()).not.toHaveTextContent('Counting');
    expect(chips().map((chip) => [chip.textContent, chip.getAttribute('href')])).toEqual([
      ['AI-200', '/certifications/AI-200'],
      ['AI-901', '/certifications/AI-901'],
    ]);
  });

  it('writes one question in the singular', async () => {
    server(null, () => ({ body: [exam('AI-200', 1)] }));
    await open();
    expect(await main().findByText('1 question ready to practice')).toBeInTheDocument();
  });

  it.each([
    ['no exam has questions', [exam('AZ-900', 0)], 'No practice tests yet'],
    ['the catalog is empty', [], 'The catalog is empty'],
  ])('says so when %s', async (_name, catalog, title) => {
    server(null, () => ({ body: catalog }));
    await open();
    expect(await main().findByText('No practice questions yet')).toBeInTheDocument();
    expect(main().getByRole('heading', { name: title })).toBeInTheDocument();
    expect(chips()).toHaveLength(0);
    expect(facts().textContent).not.toMatch(/\d/);
  });

  it('invents nothing when the catalog cannot be loaded, and can try again', async () => {
    let up = false;
    server(null, () => (up ? { body: CATALOG } : fail(500, 'INTERNAL', 'The server broke.')()));
    const user = userEvent.setup();
    await open();
    expect(await main().findByText('Question count unavailable')).toBeInTheDocument();
    expect(facts().textContent).not.toMatch(/\d/);
    expect(chips()).toHaveLength(0);
    expect(main().getByRole('alert')).toHaveTextContent('The server broke.');

    up = true;
    await user.click(main().getByRole('button', { name: 'Try again' }));
    expect(await main().findByText('335 questions ready to practice')).toBeInTheDocument();
    expect(main().queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('the exams ready to sit', () => {
  it('are each listed exactly once as a link, and none without questions', async () => {
    const at = (examCode: string, level: CertificationSummary['level'], questions: number) => ({ ...exam(examCode, questions), level });
    const many = [
      at('AZ-900', 'Fundamentals', 3),
      at('AI-901', 'Fundamentals', 4),
      ...['AZ-104', 'AI-200', 'AI-103', 'AI-300', 'AZ-700', 'DP-300', 'DP-420', 'DP-750'].map((code) => at(code, 'Associate', 5)),
      at('AZ-305', 'Expert', 0),
      at('AZ-140', 'Specialty', 6),
    ];
    server(null, () => ({ body: many }));
    await open();
    await main().findByText('53 questions ready to practice');
    const list = within(screen.getByRole('region', { name: 'Ready to sit now' }));
    const hrefs = list.getAllByRole('link').map((link) => link.getAttribute('href'));
    const ready = many.filter((c) => c.eligibleQuestions > 0).map((c) => `/certifications/${c.examCode}`);
    expect([...hrefs].sort()).toEqual([...ready].sort());
  });
});

describe('the example exam', () => {
  it('shows an exam that has questions, under its own title and one of its domains', async () => {
    server(null);
    await open();
    const ai200 = catalog.certifications.find((c) => c.examCode === 'AI-200')!;
    const title = ai200.title.replace('Microsoft Certified: ', '');
    const picture = main().getByRole('img', { name: EXAMPLE_TEXT });
    expect(picture).toHaveTextContent(`${title} (AI-200)`);
    expect(EXAMPLE_TEXT).toContain(`${title} (AI-200)`);
    expect(ai200.domains[0]!.name).toBe('Develop containerized solutions on Azure');
    expect(picture).toHaveTextContent('94% on Containers');
    expect(picture.querySelector('.mock-option.is-picked')).toHaveTextContent('Event-driven job');
    expect(EXAMPLE_TEXT).toContain('with Event-driven job selected');
  });

  it('is one labelled picture with nothing to operate', async () => {
    server(null);
    await open();
    const picture = main().getByRole('img', { name: EXAMPLE_TEXT });
    expect(picture).toHaveTextContent('Example exam');
    expect(picture.querySelectorAll('a, button, input, select, textarea, [tabindex]')).toHaveLength(0);
    expect(main().getByText(/figures are illustrative, not real results/)).toBeInTheDocument();
  });

  it('has its headings in order', async () => {
    server(null);
    await open();
    await main().findByText('335 questions ready to practice');
    const levels = main().getAllByRole('heading').map((heading) => Number(heading.tagName[1]));
    expect(levels).toEqual([1, 2, 3, 3, 3, 3, 2, 3, 2]);
  });
});
