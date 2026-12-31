/**
 * axe-core (WCAG 2.2 A and AA, and its best-practice rules for headings and landmarks) on every page
 * and important state, in both themes, then an exam with the keyboard alone.
 *
 * It finds only what a machine can: it is no substitute for listening to a screen reader.
 * `A11Y_DUMP=<folder>` also writes each state's accessibility snapshot and what axe could not decide.
 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { FIRST_DOMAIN } from './answering.e2e.mjs';
import { PASSWORD } from './harness.mjs';
import {
  becomes,
  config,
  correctAnswer,
  emptyExams,
  goTo,
  heading,
  inDays,
  signIn,
  sleep,
  tabTo,
  totp,
  typeAnswer,
  wrongAnswer,
} from './helpers.mjs';

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const DUMP = process.env.A11Y_DUMP;

export default function a11y(scenario, env) {
  let data;

  /** Attempts for the pages to show: one finished, one with every question type, one with a case study. */
  async function prepare() {
    if (data) return data;
    const person = await env.account('Axe Visitor');
    const start = async (extra) => (await person.api('POST', '/attempts', config('AI-200', extra))).data;
    const answerWith = async (attempt, question, make) =>
      person.api('PUT', `/attempts/${attempt.id}/items/${question.id}`, {
        answer: make(await correctAnswer(env.api, question), question),
        flagged: true,
      });

    const done = await start({ objectiveIds: FIRST_DOMAIN, questionCount: 150 });
    for (const [index, type] of ['single', 'multiple', 'matching', 'ordering', 'yes-no', 'true-false'].entries()) {
      const question = done.questions.find((q) => q.type === type);
      await answerWith(done, question, (right) => (index % 2 ? right : wrongAnswer(question, right)));
    }
    await person.api('POST', `/attempts/${done.id}/submit`, {});

    const mixed = await start({ objectiveIds: FIRST_DOMAIN, questionCount: 150 });
    for (const type of ['matching', 'ordering']) {
      await answerWith(mixed, mixed.questions.find((q) => q.type === type), (right) => right);
    }
    const full = await start({ mode: 'full', questionCount: 50, timeLimitMinutes: 120 });

    const bank = (await env.api('GET', '/admin/questions?examCode=AI-200&origin=generated&pageSize=100')).data.items;
    let scenarioOf;
    for (const row of bank) {
      const { group } = (await env.api('GET', `/admin/questions/${row.id}`)).data;
      if (group?.kind === 'scenario') {
        scenarioOf = row.objectiveId;
        break;
      }
    }
    const scene = await start({ objectiveIds: [scenarioOf], questionCount: 150 });
    return (data = { person, done, mixed, full, scene });
  }

  /** Collects rather than asserts, so that one run names everything that is wrong. */
  function auditor(theme) {
    const found = new Map();
    const run = async (page, state) => {
      // Fonts and the last frame, so that sizes and colours are the final ones.
      await page.evaluate(() => document.fonts.ready);
      await sleep(100);
      if (!(await page.evaluate(() => Boolean(window.axe)))) await page.evaluate(AXE);
      const result = await page.evaluate(async (tags) => {
        const { violations, incomplete } = await window.axe.run(document, { runOnly: { type: 'tag', values: tags } });
        const flat = (list) =>
          list.flatMap((rule) =>
            rule.nodes.map((node) => ({ rule: rule.id, target: node.target.join(' '), why: node.failureSummary ?? '' })),
          );
        return { violations: flat(violations), incomplete: flat(incomplete) };
      }, TAGS);
      for (const { rule, target, why } of result.violations) {
        const key = `${rule}: ${target.replace(/\[id\$?="[^"]*"\]|#_r_[0-9a-z]+_/g, '#id')}`;
        const entry = found.get(key) ?? { states: [], why: why.replace(/\s+/g, ' ') };
        entry.states.push(state);
        found.set(key, entry);
      }
      if (DUMP) {
        mkdirSync(DUMP, { recursive: true });
        const name = `${env.engine}-${theme}-${state}`.replace(/[^\w-]+/g, '_');
        const tree = await page.locator('body').ariaSnapshot();
        const unsure = result.incomplete.map((i) => `${i.rule}: ${i.target}\n  ${i.why.replace(/\s+/g, ' ')}`).join('\n');
        writeFileSync(path.join(DUMP, `${name}.txt`), `${await page.title()}\n\n${tree}\n\n--- undecided\n${unsure}\n`);
      }
    };
    const assertClean = () =>
      assert.deepEqual(
        [...found].map(([key, { states, why }]) => `${key} [${[...new Set(states)].join(', ')}] ${why}`),
        [],
        `${theme} theme`,
      );
    return { run, assertClean };
  }

  async function profile(theme, options = {}) {
    // Reduced motion: a colour half way through a transition is not what is being measured.
    return env.open({ colorScheme: theme, reducedMotion: 'reduce', ...options });
  }

  /** The server sends no mail here, so what a mailing one would say is put in its place. */
  async function mailing(context, { googleEnabled = false } = {}) {
    await context.route('**/api/auth/session', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), emailEnabled: true, googleEnabled } });
    });
  }

  const titled = (page, name) => page.getByRole('heading', { name }).first().waitFor();
  const visit = async (page, address, name) => {
    await page.goto(address);
    await titled(page, name);
  };

  for (const theme of ['light', 'dark']) {
    scenario(`a11y ${theme}: signed out, from the landing page to the sample and the account forms`, async ({ allow }) => {
      allow(/status of 4\d\d/);
      const { run, assertClean } = auditor(theme);
      const { page } = await profile(theme, { account: null });
      const [empty] = await emptyExams(env.api);

      await page.goto('/');
      await page.locator('.hero-chips a').first().waitFor();
      await run(page, 'landing');
      await visit(page, '/certifications', 'Exams Library');
      await page.locator('.cert').first().waitFor();
      await run(page, 'exam library');
      await page.getByRole('searchbox', { name: 'Search' }).fill('nothing matches this');
      await titled(page, 'No certification matches');
      await run(page, 'exam library, nothing found');
      await visit(page, '/certifications/AI-200', 'Practice AI-200');
      await run(page, 'certification page');
      await visit(page, `/certifications/${empty}`, 'Coming soon');
      await run(page, 'certification without questions');
      await visit(page, '/sample', 'Free sample questions');
      await page.locator('.sample-card').first().waitFor();
      await run(page, 'sample list');

      const sample = await (await fetch(`${env.base}/api/sample/AI-200`)).json();
      await visit(page, '/sample/AI-200', /^Question 1 of /);
      await run(page, 'sample question');
      await page.getByRole('button', { name: 'Check answer' }).click();
      await page.locator('.sample-incomplete').waitFor();
      await run(page, 'sample, nothing chosen');
      for (const [index, question] of sample.questions.entries()) {
        await titled(page, `Question ${index + 1} of ${sample.questions.length}`);
        const right = question.key.optionIds;
        const wrong = question.options.map((o) => o.id).filter((id) => !right.includes(id));
        for (const id of index ? right : [...wrong, ...right].slice(0, right.length)) {
          await page.locator(`input[value="${id}"]`).check();
        }
        await page.getByRole('button', { name: 'Check answer' }).click();
        await page.locator('.verdict').waitFor();
        if (index < 2) await run(page, `sample feedback ${index + 1}`);
        await page.getByRole('button', { name: index === sample.questions.length - 1 ? 'See your score' : 'Next question' }).click();
      }
      await titled(page, /^You got /);
      for (const summary of await page.locator('.sample-review summary').all()) await summary.click();
      await run(page, 'sample score');

      await visit(page, '/login', 'Sign in');
      await run(page, 'sign in');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.getByText('Enter your password.').waitFor();
      await run(page, 'sign in, field errors');
      await page.getByLabel('Email', { exact: true }).fill('nobody@example.test');
      await page.getByLabel('Password', { exact: true }).fill('not the password');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.getByRole('alert').getByText('do not match', { exact: false }).waitFor();
      await run(page, 'sign in, refused');
      await visit(page, '/login?error=google_cookies', 'Sign in');
      await run(page, 'sign in, Google error');
      await visit(page, '/signup', 'Create an account');
      await page.getByRole('button', { name: 'Create account' }).click();
      await page.getByText('Enter your name.').waitFor();
      await run(page, 'sign up, field errors');
      for (const address of ['/forgot-password', '/reset-password', '/verify-email', '/nothing-here']) {
        await page.goto(address);
        await page.locator('h1, h2').first().waitFor();
        await run(page, address);
      }

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/certifications');
      await page.getByRole('button', { name: 'Menu' }).click();
      await run(page, 'menu, signed out');
      assertClean();
    }, { timeout: 300_000 });

    scenario(`a11y ${theme}: the pages of an account that emails can reach`, async ({ allow }) => {
      allow(/status of (401|503)/);
      const { person } = await prepare();
      const { run, assertClean } = auditor(theme);

      const out = await profile(theme, { account: null });
      await mailing(out.context, { googleEnabled: true });
      await out.page.route('**/api/auth/forgot', (route) => route.fulfill({ status: 202, json: {} }));
      await out.page.route('**/api/auth/verify', (route) => route.fulfill({ status: 204 }));
      await visit(out.page, '/login', 'Sign in');
      await run(out.page, 'sign in with Google and a forgotten password');
      await visit(out.page, '/forgot-password', 'Forgot your password?');
      await run(out.page, 'forgot password');
      await out.page.getByLabel('Email', { exact: true }).fill('nobody@example.test');
      await out.page.getByRole('button', { name: 'Send the link' }).click();
      await out.page.getByRole('status').waitFor();
      await run(out.page, 'forgot password, sent');
      await visit(out.page, '/reset-password#token=made-up', 'Set a new password');
      await run(out.page, 'reset password');
      await visit(out.page, '/verify-email#token=made-up', 'Verify your email');
      await run(out.page, 'verify email');
      await out.page.getByRole('button', { name: 'Verify email' }).click();
      await out.page.getByText('Your email is verified', { exact: false }).waitFor();
      await run(out.page, 'email verified');

      const { page, context } = await profile(theme, { account: person });
      await mailing(context);
      await page.route('**/api/auth/verify/resend', (route) =>
        route.fulfill({ status: 503, json: { error: { code: 'MAIL_UNAVAILABLE', message: 'No' } } }),
      );
      await visit(page, '/account', 'Account');
      await page.getByRole('button', { name: 'Change password' }).click();
      await page.getByText('Enter your current password.').waitFor();
      await page.getByRole('button', { name: 'Send the email again' }).click();
      await page.getByText("We can't send email right now", { exact: false }).waitFor();
      await run(page, 'account with errors');
      await visit(page, '/dashboard', 'Dashboard');
      await page.locator('.resume-list').waitFor();
      await run(page, 'dashboard with the email banner');
      await page.getByRole('button', { name: 'Reset progress' }).click();
      await page.getByRole('dialog').waitFor();
      await run(page, 'reset progress dialog');
      await page.keyboard.press('Escape');
      await visit(page, '/history', 'History');
      await page.locator('table').waitFor();
      await run(page, 'history');
      await visit(page, '/certifications/AI-200', 'Your practice session');
      await run(page, 'session setup');
      await visit(page, '/certifications/AI-200?mode=custom', 'Your practice session');
      await page.getByRole('spinbutton', { name: 'Questions' }).fill('0');
      await page.getByText('Enter a whole number from 1 to 150.').waitFor();
      await run(page, 'custom session with an error');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/dashboard');
      await page.getByRole('button', { name: 'Menu' }).click();
      await run(page, 'menu, signed in');
      assertClean();
    }, { timeout: 300_000 });

    scenario(`a11y ${theme}: the exam in every state, its result and review`, async ({ allow }) => {
      allow(/status of (401|500)|ERR_FAILED/);
      const { person, done, mixed, full, scene } = await prepare();
      const { run, assertClean } = auditor(theme);
      const { page } = await profile(theme, { account: person });

      await page.goto(`/exam/${mixed.id}`);
      await page.getByRole('button', { name: 'Question list' }).waitFor();
      for (const type of ['single', 'multiple', 'true-false', 'yes-no', 'matching', 'ordering']) {
        const index = mixed.questions.findIndex((q) => q.type === type);
        await goTo(page, index + 1);
        await run(page, `exam, ${type}`);
      }
      await goTo(page, mixed.questions.findIndex((q) => q.type === 'multiple') + 1);
      for (const box of await page.locator('article input[type="checkbox"]').all()) {
        if (await box.isEnabled()) await box.check();
      }
      await run(page, 'exam, the most choices made');

      for (const [name, opener] of [['question list', 'Question list'], ['submit', 'Finish exam'], ['leave', 'Exit']]) {
        await page.getByRole('button', { name: opener }).click();
        await page.getByRole('dialog').waitFor();
        await run(page, `exam, ${name} dialog`);
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
      }

      await page.route('**/api/attempts/*/items/*', (route) => route.fulfill({ status: 500, json: {} }));
      await page.getByRole('button', { name: 'Mark for Review' }).click();
      await page.getByRole('alert').getByText('Not all changes are saved', { exact: false }).waitFor();
      await run(page, 'exam, not saved');
      await page.unroute('**/api/attempts/*/items/*');

      const study = full.groups.find((g) => g.kind === 'case-study');
      await page.goto(`/exam/${full.id}`);
      await goTo(page, full.questions.findIndex((q) => q.groupId === study.id) + 1);
      await run(page, 'exam, case study');
      // The button to fold the case study away is offered where it sits above the question.
      await page.setViewportSize({ width: 390, height: 844 });
      await run(page, 'exam, case study, narrow');
      await page.getByRole('button', { name: 'Hide case study' }).click();
      await run(page, 'exam, case study hidden');
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/exam/${scene.id}`);
      await goTo(page, scene.questions.findIndex((q) => scene.groups.some((g) => g.id === q.groupId)) + 1);
      await run(page, 'exam, scenario');

      await visit(page, `/exam/${done.id}/result`, 'Your score');
      await run(page, 'result');
      await visit(page, `/exam/${done.id}/review`, 'Review your answers');
      await page.locator('.review-card').first().waitFor();
      await run(page, 'review');
      await page.getByRole('group', { name: 'Show questions' }).getByRole('button', { name: /^Flagged/ }).click();
      await run(page, 'review, flagged only');
      assertClean();
    }, { timeout: 300_000 });

    scenario(`a11y ${theme}: study mode, study plans and unsubscribing`, async ({ allow }) => {
      allow(/status of 400/);
      const { run, assertClean } = auditor(theme);
      const person = await env.account(`Axe Study ${theme}`);
      await signIn(env.base, person.email, PASSWORD);
      const attempt = (
        await person.api('POST', '/attempts', config('AI-200', { objectiveIds: FIRST_DOMAIN, questionCount: 150, study: true }))
      ).data;
      const at = (type) => attempt.questions.findIndex((q) => q.type === type);
      for (const [index, type] of ['single', 'multiple', 'matching', 'ordering'].entries()) {
        const question = attempt.questions[at(type)];
        const right = await correctAnswer(env.api, question);
        await person.api('POST', `/attempts/${attempt.id}/items/${question.id}/check`, {
          answer: index % 2 ? right : wrongAnswer(question, right),
        });
      }
      const { page } = await profile(theme, { account: person });

      await visit(page, '/certifications/AI-200?study=1&count=15', 'Your practice session');
      await run(page, 'session setup, study');
      await page.goto(`/exam/${attempt.id}`);
      await page.getByRole('button', { name: 'Question list' }).waitFor();
      for (const type of ['single', 'multiple', 'matching', 'ordering']) {
        await goTo(page, at(type) + 1);
        await page.locator('.verdict').waitFor();
        await run(page, `study, ${type} checked`);
      }
      await goTo(page, at('true-false') + 1);
      await page.getByRole('button', { name: 'Check answer' }).click();
      await page.getByRole('alert').waitFor();
      await run(page, 'study, nothing chosen');
      await page.getByRole('button', { name: 'Finish studying' }).click();
      await page.getByRole('dialog').waitFor();
      await run(page, 'study, finish dialog');
      await page.getByRole('button', { name: 'Finish and see results' }).click();
      await titled(page, 'Your score');
      await run(page, 'study result');
      await visit(page, '/history', 'History');
      await page.locator('table').waitFor();
      await run(page, 'history with a study session');

      await visit(page, '/plans/AI-200', 'Study plan for AI-200');
      await page.getByRole('button', { name: 'Save plan' }).click();
      await page.getByText('Choose the date of your exam.').waitFor();
      await run(page, 'plan, errors');
      await page.getByLabel('Exam date').fill(inDays(30));
      await page.getByRole('button', { name: 'Save plan' }).click();
      await page.getByText('Plan saved.').waitFor();
      await run(page, 'plan, saved');
      await page.getByRole('button', { name: 'Delete plan' }).click();
      await page.getByRole('dialog').waitFor();
      await run(page, 'plan, delete dialog');
      await page.keyboard.press('Escape');
      await visit(page, '/dashboard', 'Study plan');
      await page.locator('.week').waitFor();
      await run(page, 'dashboard with a plan');
      await page.route('**/api/plans', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: (await response.json()).map((plan) => ({ ...plan, daysLeft: -1 })) });
      });
      await visit(page, '/dashboard', 'Study plan');
      await page.getByRole('link', { name: /^Choose a new date/ }).waitFor();
      await run(page, 'dashboard, exam date passed');

      await visit(page, '/account', 'Account');
      await page.locator('.session-list li').nth(1).waitFor();
      await run(page, 'account with two sessions');
      await page.getByRole('button', { name: 'Sign out all other devices' }).click();
      await page.getByRole('dialog').waitFor();
      await run(page, 'end sessions dialog');

      const out = await profile(theme, { account: null });
      await visit(out.page, '/unsubscribe#token=made-up', 'Reminder emails');
      await run(out.page, 'unsubscribe');
      await out.page.getByRole('button', { name: 'Stop reminder emails' }).click();
      await titled(out.page, 'This link does not work');
      await run(out.page, 'unsubscribe, refused');
      assertClean();
    }, { timeout: 300_000 });

    scenario(`a11y ${theme}: two-step sign-in and the admin log`, async ({ allow }) => {
      allow(/status of 403/);
      const { run: audit, assertClean } = auditor(theme);
      // From the top: a field scrolled half under the header would be reported as too small a target.
      const run = async (page, state) => {
        await page.evaluate(() => window.scrollTo(0, 0));
        await audit(page, state);
      };
      const { data: me } = await env.api('GET', '/auth/session');
      const { page } = await profile(theme);

      await visit(page, '/admin', 'Question bank');
      await page.getByRole('link', { name: 'Set it up on your account page' }).waitFor();
      await run(page, 'question bank with the recommendation');
      await visit(page, '/account', 'Two-step sign-in');
      await run(page, 'two-step, off');
      await page.getByLabel('Your password', { exact: true }).fill(PASSWORD);
      await page.getByRole('button', { name: 'Set up two-step sign-in' }).click();
      await page.getByRole('img', { name: /^QR code/ }).waitFor();
      await run(page, 'two-step, setting up');
      const key = await page.getByTestId('two-step-key').innerText();
      await page.getByLabel('Code', { exact: true }).fill(totp(key));
      await page.getByRole('button', { name: 'Turn on' }).click();
      await titled(page, 'Your recovery codes');
      await run(page, 'two-step, recovery codes');
      const codes = await page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem').allInnerTexts();
      await page.getByRole('button', { name: 'I have saved them' }).click();
      await page.getByText('Two-step sign-in is on.').waitFor();
      await run(page, 'two-step, on');

      const other = await profile(theme, { account: await signIn(env.base, me.user.email, PASSWORD) });
      await visit(other.page, '/admin', 'Confirm it is you');
      await other.page.getByRole('button', { name: 'Confirm' }).click();
      await other.page.getByText('Enter the code.').waitFor();
      await run(other.page, 'two-step, confirm');
      await visit(page, '/admin?tab=log', 'Admin log');
      await page.locator('table.log').waitFor();
      await run(page, 'admin log');
      await page.route('**/api/admin/log**', (route) =>
        route.fulfill({ status: 403, json: { error: { code: 'TWO_FACTOR_REQUIRED', message: 'Enter a code first' } } }),
      );
      await page.reload();
      await page.getByRole('dialog', { name: 'Confirm it is you' }).waitFor();
      await run(page, 'two-step, confirmation run out');
      await page.unroute('**/api/admin/log**');

      await visit(page, '/account', 'Two-step sign-in');
      await page.getByRole('button', { name: 'Turn off' }).click();
      await run(page, 'two-step, turning off');
      await page.getByLabel('Code', { exact: true }).fill(codes[0]);
      await page.getByRole('button', { name: 'Turn off two-step sign-in' }).click();
      await page.getByText('Two-step sign-in is off.').waitFor();
      assertClean();
    }, { timeout: 300_000 });

    scenario(`a11y ${theme}: empty, loading and failed pages, and the question bank`, async ({ allow }) => {
      allow(/status of (422|500)/);
      const { run, assertClean } = auditor(theme);
      const fresh = await env.account(`Axe Fresh ${theme}`);
      const { page } = await profile(theme, { account: fresh });
      await visit(page, '/dashboard', 'No attempts yet');
      await run(page, 'dashboard, empty');
      await page.goto('/history');
      await page.locator('.state').waitFor();
      await run(page, 'history, empty');
      await visit(page, '/admin', 'No access');
      await run(page, 'no access');

      let release;
      const held = new Promise((resolve) => (release = resolve));
      await page.route('**/api/dashboard', async (route) => {
        await held;
        await route.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: 'Something went wrong on the server' } } });
      });
      await page.goto('/dashboard');
      // The page's own, not the one shown while the session is asked for, which has no heading.
      await page.locator('.main .skeleton').waitFor();
      await run(page, 'dashboard, loading');
      release();
      await page.getByRole('alert').waitFor();
      await run(page, 'dashboard, failed');

      const owner = await profile(theme);
      await visit(owner.page, '/admin', 'Question bank');
      await owner.page.locator('table.stack tbody tr').first().waitFor();
      await run(owner.page, 'question bank');
      await owner.page.goto('/admin?question=ai-200-g008');
      await owner.page.locator('.admin-detail').waitFor();
      await owner.page.getByRole('button', { name: 'Save decision' }).click();
      await owner.page.getByText('Write what you checked before saving.').waitFor();
      await run(owner.page, 'question bank, one question');
      await owner.page.goto('/admin');
      await owner.page.getByRole('textbox', { name: 'Bundle' }).fill('{"examCode":"AI-200","questions":[{"id":"broken"}]}');
      await owner.page.getByRole('button', { name: 'Check without saving' }).click();
      await owner.page.getByText('The bundle was rejected', { exact: false }).waitFor();
      await run(owner.page, 'question bank, rejected import');
      assertClean();
    }, { timeout: 300_000 });
  }

  scenario('keyboard only: into an exam, through every question type, the dialogs and the result', async ({ skip }) => {
    const { page } = await env.open();
    const webkit = env.engine === 'webkit';
    /** Playwright's WebKit build on Windows never tabs to a link, with Option held or without. */
    const reach = (link) => (webkit ? link.focus() : tabTo(page, link));
    if (webkit) skip('the Tab order of links: this build leaves them out, so they are focused directly');
    const focused = (locator) => locator.evaluate((node) => node === document.activeElement);
    /** A keyboard user must be able to see where they are. */
    const ringed = async (where) => {
      const ring = await page.evaluate(() => {
        const node = document.activeElement;
        const style = getComputedStyle(node);
        const label = node.closest('label');
        return (
          (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) ||
          style.boxShadow !== 'none' ||
          (label !== null && getComputedStyle(label).outlineStyle !== 'none')
        );
      });
      assert.ok(ring, `a visible focus mark on ${where}`);
    };
    const press = async (locator, key = 'Enter') => {
      await tabTo(page, locator);
      await ringed(String(locator));
      await page.keyboard.press(key);
    };

    await page.goto('/certifications/AI-200?mode=custom');
    await page.getByRole('heading', { name: 'Your practice session' }).waitFor();

    // The first stop of every page is the way past the header.
    const skipLink = page.getByRole('link', { name: 'Skip to content' });
    if (webkit) await skipLink.focus();
    else await page.keyboard.press('Tab');
    assert.ok(await focused(skipLink), 'the skip link comes first');
    await page.keyboard.press('Enter');
    await becomes(() => focused(page.locator('main')), true, 'focus on the content after skipping');

    // A change of page moves focus to the new content.
    await reach(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'History' }));
    await page.keyboard.press('Enter');
    await titled(page, 'History');
    await becomes(() => focused(page.locator('main')), true, 'focus on the content after following a link');

    await page.goto('/certifications/AI-200?mode=custom');
    const details = page.locator('.domain-picker details').first();
    if (!(await details.evaluate((node) => node.open))) await press(details.locator('summary'));
    const objectives = (await env.api('GET', '/certifications/AI-200')).data.domains[0].objectives;
    for (const objective of objectives) await press(page.getByRole('checkbox', { name: objective.name }), 'Space');
    const count = page.getByRole('spinbutton', { name: 'Questions' });
    await tabTo(page, count);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('150');
    await press(page.getByRole('button', { name: 'Start exam' }));
    await page.waitForURL(/\/exam\//);
    await page.getByRole('button', { name: 'Question list' }).waitFor();
    const id = /\/exam\/([^/?#]+)/.exec(page.url())[1];
    const session = (await env.api('GET', `/attempts/${id}`)).data;

    /** Question list, by keyboard: focus goes to the new question's heading. */
    const jump = async (number) => {
      await press(page.getByRole('button', { name: 'Question list' }));
      await page.getByRole('dialog').waitFor();
      assert.ok(await page.evaluate(() => Boolean(document.activeElement.closest('dialog'))), 'focus moves into the dialog');
      await press(page.getByRole('dialog').getByRole('button', { name: new RegExp(`^Question ${number}, `) }));
      await heading(page, number).waitFor();
      await becomes(() => focused(heading(page, number)), true, `focus on the heading of question ${number}`);
    };

    // The order is shuffled, so question 1 may be of any type: stay only if it is the one on screen.
    let shown = 1;
    for (const type of ['single', 'multiple', 'true-false', 'yes-no', 'matching', 'ordering']) {
      const index = session.questions.findIndex((q) => q.type === type);
      if (index + 1 !== shown) {
        shown = index + 1;
        await jump(shown);
      }
      const question = session.questions[index];
      await typeAnswer(page, question, await correctAnswer(env.api, question));
    }

    await press(page.getByRole('button', { name: 'Mark for Review' }), 'Space');
    await becomes(() => page.getByRole('button', { name: 'Mark for Review' }).getAttribute('aria-pressed'), 'true', 'marked');

    // Escape closes each dialog and puts focus back on the button that opened it.
    for (const opener of ['Question list', 'Finish exam', 'Exit']) {
      const button = page.getByRole('button', { name: opener });
      await press(button);
      await page.getByRole('dialog').waitFor();
      for (let presses = 0; presses < 3; presses++) {
        await page.keyboard.press('Tab');
        // Past its last control a modal dialog lets focus out to the browser, never to the page behind.
        const outside = await page.evaluate(() => Boolean(document.activeElement?.closest('.exam') && !document.activeElement.closest('dialog')));
        assert.equal(outside, false, `focus stays off the page behind the ${opener} dialog`);
      }
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await becomes(() => focused(button), true, `focus back on ${opener}`);
    }

    await press(page.getByRole('button', { name: 'Finish exam' }));
    await press(page.getByRole('dialog').getByRole('button', { name: 'Submit exam' }));
    await page.getByRole('heading', { name: 'Your score' }).waitFor();
    await becomes(() => focused(page.locator('main')), true, 'focus on the result');
    await reach(page.getByRole('link', { name: 'Review every question' }));
    await page.keyboard.press('Enter');
    await titled(page, 'Review your answers');
    await becomes(() => focused(page.locator('main')), true, 'focus on the review');
  }, { timeout: 240_000 });
}
