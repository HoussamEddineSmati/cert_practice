/**
 * No page may break the Content-Security-Policy the server sends with it. Without that header there
 * is nothing to break, so this passes either way; with it, every main page is held to it.
 */
import assert from 'node:assert/strict';
import { config, sleep } from './helpers.mjs';

/** Opens a profile that records every violation, wherever it navigates. */
async function watched(env, options) {
  const { context, page } = await env.open(options);
  const violations = [];
  await context.exposeFunction('reportViolation', (violation) => violations.push(violation));
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      window.reportViolation(`${location.pathname}: ${event.effectiveDirective} refused ${event.blockedURI || 'inline'}`);
    });
  });
  return { page, violations };
}

async function visit(page, path, ready) {
  await page.goto(path);
  await ready(page).waitFor();
  await page.evaluate(() => document.fonts.ready);
  // Violations arrive as events, a moment after what caused them.
  await sleep(200);
}

const titled = (name) => (page) => page.getByRole('heading', { name }).first();

export default function csp(scenario, env) {
  scenario('csp: no page reports a violation, in either theme', async () => {
    const visitor = await env.account('Csp Visitor');
    const started = async () => (await visitor.api('POST', '/attempts', config('AI-200', { questionCount: 5 }))).data.id;
    const finished = await started();
    await visitor.api('POST', `/attempts/${finished}/submit`, {});
    const running = await started();

    const everyone = [
      ['/', titled(/Practice Smarter/)],
      ['/certifications', titled('Exams Library')],
      ['/sample', titled('Free sample questions')],
      ['/sample/AI-200', titled(/^Question 1 of /)],
      ['/no-such-page', titled('Page not found')],
    ];
    const profiles = [
      {
        account: null,
        pages: [
          ...everyone,
          ['/certifications/AI-200', titled('Practice AI-200')],
          ['/login', titled('Sign in')],
          ['/signup', titled('Create an account')],
          ['/forgot-password', titled('Forgot your password?')],
          ['/reset-password', titled('This link does not work')],
        ],
      },
      {
        account: visitor,
        pages: [
          ...everyone,
          ['/dashboard', titled('Dashboard')],
          ['/history', titled('History')],
          ['/account', titled('Account')],
          ['/plans/AI-200', titled('Study plan for AI-200')],
          ['/unsubscribe#token=made-up', titled('Reminder emails')],
          ['/certifications/AI-200', titled('Your practice session')],
          [`/exam/${finished}/result`, titled('Your score')],
          [`/exam/${finished}/review`, (page) => page.getByRole('article').first()],
          [`/exam/${running}`, (page) => page.getByRole('button', { name: 'Question list' })],
        ],
      },
      // The owner, for the administrator's page.
      { account: undefined, pages: [['/admin', titled('Question bank')], ['/admin?tab=log', titled('Admin log')]] },
    ];

    for (const colorScheme of ['light', 'dark']) {
      for (const { account, pages } of profiles) {
        const { page, violations } = await watched(env, { account, colorScheme });
        for (const [path, ready] of pages) {
          await visit(page, path, ready);
          assert.equal(await page.locator('html').getAttribute('data-theme'), colorScheme, `${path} theme`);
        }
        // A dialog, the last page being the running exam for the visitor.
        if (account === visitor) {
          await page.getByRole('button', { name: 'Question list' }).click();
          await page.getByRole('dialog').waitFor();
          await sleep(200);
        }
        assert.deepEqual(violations, [], `${colorScheme}, ${account === null ? 'signed out' : 'signed in'}`);
        await env.closeAll();
      }
    }
  }, { timeout: 300_000 });
}
