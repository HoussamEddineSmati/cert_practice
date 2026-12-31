/** Catalog and session configuration. */
import assert from 'node:assert/strict';
import { attemptIdOf, becomes, emptyExams } from './helpers.mjs';

export default function setup(scenario, env) {
  scenario('catalog: search, level filter, exams without questions, lower-case address', async () => {
    const { page } = await env.open();
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Exams Library' }).click();
    await page.getByRole('heading', { level: 1, name: 'Exams Library' }).waitFor();

    const search = page.getByRole('searchbox', { name: 'Search' });
    await search.fill('ai-200');
    await becomes(() => page.locator('.cert').count(), 1, 'the search result');
    await search.fill('no such exam');
    await page.getByRole('heading', { name: 'No certification matches' }).waitFor();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    assert.equal(await search.inputValue(), '', 'cleared at once');

    // Editing in the middle keeps the caret where it is.
    await search.click();
    await page.keyboard.type('ai00');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('-2');
    await becomes(() => search.inputValue(), 'ai-200', 'typed into the middle');
    await search.fill('');

    await page.getByRole('button', { name: 'Fundamentals' }).click();
    const catalog = (await env.api('GET', '/certifications')).data;
    const fundamentals = catalog.filter((c) => c.level === 'Fundamentals').length;
    await becomes(() => page.locator('.cert').count(), fundamentals, 'the level filter');

    await page.getByRole('button', { name: 'All', exact: true }).click();
    const [code] = await emptyExams(env.api);
    const empty = page.locator('.cert', { has: page.locator(`.code:text-is("${code}")`) });
    await empty.getByText('No questions yet').waitFor();
    await empty.getByRole('link', { name: `Coming soon: ${code}, view skills measured`, exact: true }).click();
    await page.getByText('There are no practice questions for this exam yet').waitFor();
    assert.ok(await page.getByRole('button', { name: 'Coming soon', exact: true }).isDisabled());
    assert.equal(await page.getByRole('button', { name: 'Start exam' }).count(), 0);

    await page.goto('/certifications/ai-200');
    await page.getByText('Developing AI Cloud Solutions on Azure', { exact: false }).first().waitFor();
    await page.getByRole('button', { name: 'Start exam' }).waitFor();
  });

  scenario('configuration: validation, untimed, custom filters and the live count', async () => {
    const { page } = await env.open();
    await page.goto('/certifications/AI-200');
    const startButton = page.getByRole('button', { name: 'Start exam' });
    const count = page.getByRole('spinbutton', { name: 'Questions' });
    const minutes = page.getByRole('spinbutton', { name: 'Time limit in minutes' });
    const untimed = page.getByRole('checkbox', { name: 'Untimed' });
    const detail = (await env.api('GET', '/certifications/AI-200')).data;

    assert.ok(await page.getByRole('radio', { name: /Full practice exam/ }).isChecked());
    assert.equal(await count.inputValue(), String(detail.defaults.questionCount));
    assert.equal(await minutes.inputValue(), String(detail.defaults.timeLimitMinutes));

    for (const bad of ['0', '151', '']) {
      await count.fill(bad);
      await page.getByText('Enter a whole number from 1 to 150.').waitFor();
      assert.ok(await startButton.isDisabled(), `start is off for ${bad}`);
    }
    await count.fill('5');
    await minutes.fill('241');
    await page.getByText(/whole number of minutes from 1 to 240/).waitFor();
    assert.ok(await startButton.isDisabled());
    await untimed.check();
    assert.ok(await minutes.isDisabled());
    assert.ok(await startButton.isEnabled());
    // The switch sits with the field it governs.
    const gap = (await untimed.boundingBox()).y - ((await minutes.boundingBox()).y + (await minutes.boundingBox()).height);
    assert.ok(gap >= 0 && gap < 32, `the checkbox follows the field (${gap}px)`);
    assert.ok((await untimed.boundingBox()).height <= 24, 'a checkbox is not stretched to the height of a field');
    await untimed.uncheck();
    await minutes.fill('30');

    await page.getByRole('radio', { name: /Custom session/ }).check();
    const total = page.locator('.matching-count strong');
    await page.locator('.domain-picker').first().getByRole('checkbox').first().check();
    const first = detail.domains[0].id;
    const inDomain = detail.pool.filter((c) => c.domainId === first).reduce((sum, c) => sum + c.count, 0);
    await becomes(() => total.textContent(), String(inDomain), 'the count for one objective');
    await page.getByRole('checkbox', { name: 'Hard' }).check();
    const hard = detail.pool.filter((c) => c.domainId === first && c.difficulty === 'hard').reduce((sum, c) => sum + c.count, 0);
    await becomes(() => total.textContent(), String(hard), 'the count for hard questions');
    await page.getByRole('checkbox', { name: 'Hard' }).uncheck();

    await page.getByRole('checkbox', { name: 'Shuffle questions' }).uncheck();
    await count.fill('4');
    await startButton.click();
    await page.waitForURL(/\/exam\//);
    await page.getByRole('heading', { level: 1, name: 'Question 1 of 4' }).waitFor();
    const session = (await env.api('GET', `/attempts/${attemptIdOf(page)}`)).data;
    assert.equal(session.config.timeLimitMinutes, null);
    assert.equal(session.config.shuffleQuestions, false);
    assert.ok(session.questions.every((q) => q.domainId === first));

    // The session is now offered for resuming, and another can still be started.
    await page.goto('/certifications/AI-200');
    await page.getByRole('heading', { name: /Unfinished session/ }).waitFor();
    assert.ok(await page.getByRole('button', { name: 'Start exam' }).isEnabled());
    await page.locator('.unfinished').getByRole('link', { name: /Resume/ }).first().click();
    await page.getByRole('heading', { level: 1, name: 'Question 1 of 4' }).waitFor();
    await env.api('DELETE', `/attempts/${session.id}`);
  });
}
