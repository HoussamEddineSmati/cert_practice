/** Every page at four widths, contrast of the current nav link, and the reduced preferences. */
import assert from 'node:assert/strict';
import { FIRST_DOMAIN } from './answering.e2e.mjs';
import { becomes, config, contrast, correctAnswer, emptyExams, expectNoOverflow, goTo, wrongAnswer } from './helpers.mjs';

const WIDTHS = [360, 768, 1024, 1280];

export default function layout(scenario, env) {
  let done;
  let open;

  scenario('no horizontal overflow at 360, 768, 1024 and 1280 px on any page', async ({ allow }) => {
    allow(/status of 404/);
    // A submitted and an unfinished attempt give every page something to show.
    const first = (await env.api('POST', '/attempts', config('AI-200', { objectiveIds: FIRST_DOMAIN, questionCount: 150 }))).data;
    for (const [index, question] of first.questions.slice(0, 16).entries()) {
      const right = await correctAnswer(env.api, question);
      const answer = index % 3 === 0 ? right : wrongAnswer(question, right);
      await env.api('PUT', `/attempts/${first.id}/items/${question.id}`, { answer, flagged: index % 5 === 0 });
    }
    await env.api('POST', `/attempts/${first.id}/submit`, {});
    done = first.id;
    open = (await env.api('POST', '/attempts', config('AI-200', { mode: 'full', questionCount: 50, timeLimitMinutes: 120 }))).data;
    const mixed = (await env.api('POST', '/attempts', config('AI-200', { objectiveIds: FIRST_DOMAIN, questionCount: 150 }))).data;
    for (const type of ['matching', 'ordering']) {
      const question = mixed.questions.find((q) => q.type === type);
      await env.api('PUT', `/attempts/${mixed.id}/items/${question.id}`, {
        answer: await correctAnswer(env.api, question),
        flagged: true,
      });
    }

    const [empty] = await emptyExams(env.api);
    const pages = [
      ['/', 'h1'],
      ['/certifications', '.cert'],
      ['/certifications/AI-200', '.unfinished'],
      ['/certifications/AI-200?mode=custom', '.domain-picker'],
      [`/certifications/${empty}`, '.config-form'],
      ['/dashboard', '.resume-list'],
      ['/history', 'table'],
      ['/account', '.account-details'],
      ['/admin', 'table.stack tbody tr'],
      ['/admin?question=ai-200-g006', '.admin-detail'],
      [`/exam/${done}/result`, '.score-card'],
      [`/exam/${done}/review`, '.review-card'],
      ['/nothing-here', 'h1, h2'],
    ];
    for (const width of WIDTHS) {
      const { page } = await env.open({ viewport: { width, height: 800 } });
      for (const [path, ready] of pages) {
        await page.goto(path);
        await page.locator(ready).first().waitFor();
        await expectNoOverflow(page, `${path} at ${width}`);
        if (path === '/admin') {
          const caption = await page.locator('.summary caption').boundingBox();
          assert.ok(caption.height < 60, `the table caption is one line at ${width} (${caption.height}px)`);
        }
      }
      const signedOut = await env.open({ account: null, viewport: { width, height: 800 } });
      for (const path of ['/login', '/signup', '/forgot-password', '/reset-password', '/verify-email']) {
        await signedOut.page.goto(path);
        await signedOut.page.locator('.auth-card').waitFor();
        await expectNoOverflow(signedOut.page, `${path} at ${width}`);
      }
      // Up to 64rem the links, the account among them, are behind the menu button.
      if (width <= 1024) {
        await page.goto('/dashboard');
        await page.getByRole('button', { name: 'Menu' }).click();
        await page.getByRole('button', { name: 'Sign out' }).waitFor();
        await expectNoOverflow(page, `the menu at ${width}`);
      }

      for (const attempt of [mixed, open]) {
        await page.goto(`/exam/${attempt.id}`);
        await page.getByRole('button', { name: 'Question list' }).waitFor();
        const wanted = [
          attempt.questions.findIndex((q) => q.type === 'matching'),
          attempt.questions.findIndex((q) => q.type === 'ordering'),
          attempt.questions.findIndex((q) => q.groupId),
        ].filter((i) => i >= 0);
        for (const index of wanted) {
          await goTo(page, index + 1);
          await expectNoOverflow(page, `question ${index + 1} (${attempt.questions[index].type}) at ${width}`);
        }
        for (const opener of ['Question list', 'Finish exam', 'Exit']) {
          await page.getByRole('button', { name: opener }).click();
          await page.getByRole('dialog').waitFor();
          await expectNoOverflow(page, `${opener} dialog at ${width}`);
          await page.keyboard.press('Escape');
        }
      }
      await env.closeAll();
    }
  }, { timeout: 300_000 });

  scenario('the account and emailed-link pages fit 320 px', async () => {
    const signedIn = await env.open({ viewport: { width: 320, height: 700 } });
    await signedIn.page.goto('/account');
    await signedIn.page.locator('.account-details').waitFor();
    await expectNoOverflow(signedIn.page, '/account at 320');
    const signedOut = await env.open({ account: null, viewport: { width: 320, height: 700 } });
    for (const path of ['/login', '/forgot-password', '/reset-password', '/verify-email']) {
      await signedOut.page.goto(path);
      await signedOut.page.locator('.auth-card').waitFor();
      await expectNoOverflow(signedOut.page, `${path} at 320`);
    }
  });

  scenario('the current nav link reaches 4.5:1 in both themes, resting and hovered', async () => {
    for (const colorScheme of ['light', 'dark']) {
      // No transitions: a colour half way through one is not what is being measured.
      const { page } = await env.open({ colorScheme, reducedMotion: 'reduce' });
      await page.goto('/dashboard');
      await page.locator('h1').waitFor();
      const current = page.locator('.nav-links a[aria-current="page"]');
      const ratio = await contrast(current);
      assert.ok(ratio >= 4.5, `${colorScheme} current link ${ratio.toFixed(2)}`);
      const other = page.locator('.nav-links a', { hasText: 'History' });
      await other.hover();
      assert.ok((await contrast(other)) >= 4.5, `${colorScheme} hovered link`);
    }
  });

  scenario('the menu and theme buttons stay legible when hovered, in both themes', async ({ note }) => {
    for (const colorScheme of ['light', 'dark']) {
      const { page } = await env.open({ colorScheme, reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
      const measure = async (where, control) => {
        await control.hover();
        const ratio = await contrast(control);
        note(`${colorScheme} hovered ${where}: ${ratio.toFixed(2)}:1`);
        // An icon needs 3:1 (WCAG 1.4.11); these are held to what text needs.
        assert.ok(ratio >= 4.5, `${colorScheme} hovered ${where} ${ratio.toFixed(2)}`);
      };
      await page.goto('/dashboard');
      await page.locator('h1').waitFor();
      const theme = page.getByRole('button', { name: /^Switch to/ });
      await measure('menu button', page.getByRole('button', { name: 'Menu' }));
      await measure('theme button', theme);
      await page.goto(`/exam/${open.id}`);
      await page.getByRole('button', { name: 'Question list' }).waitFor();
      await measure('theme button in an exam', theme);
    }
  });

  scenario('reduced motion and reduced transparency are honoured', async ({ skip }) => {
    const reducible = await env.openReducible();
    const { page } = reducible ?? (await env.open({ reducedMotion: 'reduce' }));
    let release;
    const held = new Promise((resolve) => (release = resolve));
    await page.route('**/api/dashboard', async (route) => {
      await held;
      await route.continue();
    });
    await page.goto('/dashboard');
    // The page's own, not the one shown while the session is asked for, which is gone a moment later.
    const block = page.locator('.main .skeleton-block').first();
    await block.waitFor();
    assert.equal(await block.evaluate((node) => getComputedStyle(node).animationName), 'none');
    release();
    await page.locator('.resume-list').waitFor();
    const duration = await page.locator('.button').first().evaluate((node) => parseFloat(getComputedStyle(node).transitionDuration));
    assert.ok(duration < 0.001, `transitions are instant (${duration}s)`);

    if (!reducible) return skip('reduced transparency: the engine has no prefers-reduced-transparency media query');
    const filter = () => page.locator('.nav').evaluate((node) => getComputedStyle(node).backdropFilter);
    if (reducible.live) assert.notEqual(await filter(), 'none');
    await reducible.reduce();
    assert.ok(await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches));
    // The glass script reacts to the change of preference on the next frame.
    await becomes(filter, 'none', 'no backdrop filter on the bar');
    await page.getByRole('button', { name: /^Discard/ }).first().click();
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.evaluate((node) => getComputedStyle(node).backdropFilter), 'none');
    assert.match(await dialog.evaluate((node) => getComputedStyle(node).backgroundColor), /^rgb\(/, 'an opaque dialog');
  });
}
