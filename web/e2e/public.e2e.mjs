/** What anyone can see without an account: a certification page, the free sample, and the way in. */
import assert from 'node:assert/strict';
import { PASSWORD } from './harness.mjs';
import { contrast, expectNoOverflow } from './helpers.mjs';

const WIDTHS = [360, 390, 768, 1024, 1280, 1440, 1920];
/** An exam no other scenario writes to. The suite shares one database, and admin imports into AZ-900. */
const UNUSED = 'AZ-120';
const field = (page, label) => page.getByLabel(label, { exact: true });
const focused = (locator) => locator.evaluate((node) => node === document.activeElement);

export default function publicPages(scenario, env) {
  const expectNoQuestions = async () => {
    const found = await (await fetch(`${env.base}/api/certifications/${UNUSED}`)).json();
    assert.equal(found.eligibleQuestions, 0, `${UNUSED} is meant to have no questions: an earlier scenario or the content added some`);
  };

  scenario('public: a signed-out visitor reads a certification page at every width', async () => {
    await expectNoQuestions();
    const published = await (await fetch(`${env.base}/api/certifications/AI-200`)).json();
    assert.ok(published.sampleQuestions > 0 && published.eligibleQuestions > 0);
    const { page } = await env.open({ account: null });
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/certifications/AI-200');
      await page.getByRole('heading', { name: 'Practice AI-200' }).waitFor();
      await page.getByRole('heading', { name: 'Skills measured' }).waitFor();
      await page.getByRole('link', { name: 'Create a free account' }).waitFor();
      await page.getByRole('link', { name: `Try ${published.sampleQuestions} free questions` }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Start exam' }).count(), 0);
      await expectNoOverflow(page, `the certification page at ${width}`);
    }
    assert.equal(await page.title(), 'AI-200 practice exam | ChampionCert');
    assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'), `${env.base}/certifications/AI-200`);
    assert.equal(await page.locator('meta[name="description"]').count(), 1);

    // An exam without questions says so.
    await page.goto(`/certifications/${UNUSED}`);
    await page.getByRole('heading', { name: 'No practice questions yet' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Create a free account' }).count(), 0);
  });

  for (const width of [1280, 390]) {
    scenario(`public: the sample at ${width} px from the certification page to a new account and back`, async () => {
      // The answers come with the sample: that is what lets the browser mark it.
      const sample = await (await fetch(`${env.base}/api/sample/AI-200`)).json();
      const count = sample.questions.length;
      const { page } = await env.open({ account: null, viewport: { width, height: width < 600 ? 844 : 800 } });
      await page.goto('/certifications/AI-200');
      await page.getByRole('link', { name: `Try ${count} free questions` }).click();

      for (const [index, question] of sample.questions.entries()) {
        const heading = page.getByRole('heading', { name: `Question ${index + 1} of ${count}` });
        await heading.waitFor();
        if (index > 0) assert.ok(await focused(heading), `focus on question ${index + 1}`);
        await expectNoOverflow(page, `question ${index + 1} at ${width}`);
        // The first one wrong, the rest right.
        const right = question.key.optionIds;
        const wrong = question.options.map((o) => o.id).filter((id) => !right.includes(id));
        const picked = index === 0 ? [...wrong, ...right].slice(0, right.length) : right;
        for (const id of picked) await page.locator('label.option', { has: page.locator(`input[value="${id}"]`) }).click();
        await page.getByRole('button', { name: 'Check answer' }).click();
        const verdict = page.getByRole('heading', { name: index === 0 ? 'Incorrect' : 'Correct', exact: true });
        await verdict.waitFor();
        assert.ok(await focused(verdict), `focus on the verdict of question ${index + 1}`);
        // Brought into view, clear of the header.
        const [box, bar] = [await verdict.boundingBox(), await page.locator('.nav').boundingBox()];
        assert.ok(box.y >= bar.y + bar.height - 1 && box.y + box.height <= page.viewportSize().height,
          `verdict visible on question ${index + 1} at ${width} (${box.y})`);
        await expectNoOverflow(page, `feedback ${index + 1} at ${width}`);
        await page.getByRole('button', { name: index === count - 1 ? 'See your score' : 'Next question' }).click();
      }

      await page.getByRole('heading', { name: `You got ${count - 1} of ${count} right` }).waitFor();
      for (const summary of await page.locator('.sample-review summary').all()) await summary.click();
      await expectNoOverflow(page, `the end of the sample at ${width}`);
      assert.deepEqual(
        await page.evaluate(() => [Object.keys(localStorage).filter((k) => k !== 'azp:theme'), sessionStorage.length]),
        [[], 0],
        'nothing about the sample is stored',
      );

      await page.getByRole('main').getByRole('link', { name: 'Create a free account' }).click();
      await field(page, 'Name').fill('Sample Visitor');
      await field(page, 'Email').fill(`sample.${width}@example.test`);
      await field(page, 'Password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Create account' }).click();
      await page.getByRole('heading', { name: 'Your practice session' }).waitFor();
      assert.equal(new URL(page.url()).pathname, '/certifications/AI-200');
    });
  }

  scenario('public: the free practice buttons lead to the samples, at every width', async () => {
    const { page } = await env.open({ account: null });
    await page.goto('/');
    await page.getByRole('main').getByRole('link', { name: 'Start Free Practice Test' }).click();
    await page.getByRole('heading', { name: 'Free sample questions' }).waitFor();
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoOverflow(page, `/sample at ${width}`);
      await page.goto('/certifications');
      await page.locator('.sample-link').first().waitFor();
      await expectNoOverflow(page, `the library at ${width}`);
      await page.goto('/sample');
      await page.locator('.sample-card').first().waitFor();
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Start Free Practice' }).click();
    await page.locator('.sample-card a').first().click();
    await page.getByRole('heading', { name: /^Question 1 of / }).waitFor();
  });

  scenario('public: titles and descriptions in the app are the ones the server wrote into the page', async () => {
    await expectNoQuestions();
    const { page } = await env.open({ account: null });
    const unescape = (text) => text.replaceAll('&#39;', "'").replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
    for (const [path, ready] of [
      ['/', 'h1'],
      ['/certifications', '.cert'],
      ['/certifications/AI-200', '.invitation h2'],
      [`/certifications/${UNUSED}`, '.invitation h2'],
      ['/sample', '.sample-list'],
      ['/sample/AI-200', '.sample-card'],
    ]) {
      const html = await (await fetch(`${env.base}${path}`)).text();
      const written = [/<title>([^<]*)<\/title>/, /<meta name="description" content="([^"]*)"/].map((found) => unescape(found.exec(html)[1]));
      await page.goto(path);
      await page.locator(ready).first().waitFor();
      const shown = [await page.title(), await page.locator('meta[name="description"]').getAttribute('content')];
      assert.deepEqual(shown, written, path);
    }
  });

  scenario('public: the new text reaches 4.5:1 in both themes', async () => {
    const sample = await (await fetch(`${env.base}/api/sample/AI-200`)).json();
    const [first] = sample.questions;
    const wrong = first.options.map((o) => o.id).find((id) => !first.key.optionIds.includes(id));
    for (const colorScheme of ['light', 'dark']) {
      // No transitions: a colour half way through one is not what is being measured.
      const { page } = await env.open({ account: null, colorScheme, reducedMotion: 'reduce' });
      const legible = async (selector) => {
        const found = page.locator(selector).first();
        await found.waitFor();
        const ratio = await contrast(found);
        assert.ok(ratio >= 4.5, `${colorScheme} ${selector} ${ratio.toFixed(2)}`);
      };
      await page.goto('/certifications/AI-200');
      for (const selector of ['.invitation p', '.invitation .fine', '.skill-count', '.invitation a']) await legible(selector);
      await page.goto('/sample/AI-200');
      await page.getByRole('button', { name: 'Check answer' }).click();
      await legible('.sample-incomplete');
      await page.locator(`input[value="${wrong}"]`).check();
      await page.getByRole('button', { name: 'Check answer' }).click();
      for (const selector of ['.sample-card .fine', '.verdict', '.option-note', '.option.is-wrong .tag-error', '.option.is-correct .tag-success', '.references a']) {
        await legible(selector);
      }
      await env.closeAll();
    }
  });
}
