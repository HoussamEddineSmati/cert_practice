/** Scores, review, and every way of starting again from what was learned. */
import assert from 'node:assert/strict';
import { FIRST_DOMAIN } from './answering.e2e.mjs';
import {
  attemptIdOf,
  canonical,
  clickAnswer,
  config,
  correctAnswer,
  loaded,
  expectSaved,
  goTo,
  questionCard,
  savedItem,
  until,
  wrongAnswer,
} from './helpers.mjs';

const round1 = (value) => Math.round(value * 10) / 10;

export default function results(scenario, env) {
  let attempt;

  scenario('the result adds up to what the API says; one of two correct scores zero', async () => {
    const { page } = await env.open();
    const session = (await env.api('POST', '/attempts', config('AI-200', { objectiveIds: FIRST_DOMAIN, questionCount: 150 }))).data;
    attempt = session.id;
    const put = (question, answer, flagged = false) =>
      env.api('PUT', `/attempts/${session.id}/items/${question.id}`, { answer, flagged });

    const multiple = session.questions.find((q) => q.type === 'multiple' && q.selectCount === 2);
    assert.ok(multiple, 'there is a choose-two question');
    const rest = session.questions.filter((q) => q !== multiple);
    const right = rest.slice(0, 5);
    // Enough wrong answers in one objective to make it a weak area.
    const wrong = rest.slice(5).filter((q) => q.objectiveId === FIRST_DOMAIN[1]).slice(0, 14);
    for (const question of right) await put(question, await correctAnswer(env.api, question));
    for (const [index, question] of wrong.entries()) {
      await put(question, wrongAnswer(question, await correctAnswer(env.api, question)), index < 2);
    }

    await page.goto(`/exam/${session.id}`);
    await goTo(page, session.questions.indexOf(multiple) + 1);
    const key = await correctAnswer(env.api, multiple);
    const half = { type: 'choice', optionIds: [key.optionIds[0], wrongAnswer(multiple, key).optionIds[0]] };
    await clickAnswer(page, multiple, half);
    await expectSaved(env.api, session.id, multiple.id, half);

    await page.getByRole('button', { name: 'Finish exam' }).click();
    await page.getByRole('button', { name: 'Submit exam' }).click();
    await page.getByRole('heading', { name: 'Your score' }).waitFor();

    const result = (await env.api('GET', `/attempts/${session.id}/result`)).data;
    assert.equal(result.correct, right.length);
    assert.equal(result.incorrect, wrong.length + 1);
    assert.equal(result.unanswered, session.total - right.length - wrong.length - 1);
    assert.equal(result.correct + result.incorrect + result.unanswered, result.total);
    assert.equal(result.scorePercent, round1((result.correct / result.total) * 100));
    assert.equal(result.items.find((i) => i.question.id === multiple.id).outcome, 'incorrect');
    for (const areas of [result.byDomain, result.byObjective]) {
      assert.equal(areas.reduce((sum, a) => sum + a.total, 0), result.total);
      assert.equal(areas.reduce((sum, a) => sum + a.correct, 0), result.correct);
    }

    const stat = (name) => page.locator('.score-stats > div', { has: page.locator(`dt:text-is("${name}")`) }).locator('dd').textContent();
    assert.equal(await stat('Correct'), String(result.correct));
    assert.equal(await stat('Incorrect'), String(result.incorrect));
    assert.equal(await stat('Unanswered'), String(result.unanswered));
    assert.equal(await stat('Total'), String(result.total));
    assert.equal(await page.locator('.score-value').textContent(), `${result.scorePercent}%`);
    assert.match(await page.locator('.verdict').textContent(), result.passedBenchmark ? /^Passed/ : /^Not passed/);
    await page.getByText('It is not Microsoft’s score', { exact: false }).waitFor();
    for (const area of result.byDomain) {
      await page.getByRole('table', { name: 'Score by domain' }).getByRole('row', { name: new RegExp(`${area.correct} of ${area.total}`) }).waitFor();
    }
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => /^azp:(unsaved|pos):/.test(k)).length), 0);
  });

  scenario('review with explanations and links, then retake, practise and resume', async () => {
    const { page } = await env.open();
    const result = (await env.api('GET', `/attempts/${attempt}/result`)).data;
    await page.goto(`/exam/${attempt}/result`);
    await page.getByRole('link', { name: 'Review every question' }).click();
    await page.getByRole('heading', { level: 1, name: 'Review your answers' }).waitFor();
    assert.equal(await page.locator('.review-card').count(), result.total);
    assert.equal(await page.locator('.explanation').count(), result.total);
    const links = await page.locator('.references a').evaluateAll((list) => list.map((a) => a.href));
    assert.ok(links.length > 0 && links.every((href) => href.startsWith('https://')), 'documentation links');
    const corrected = result.items.filter((i) => i.question.corrections.length).length;
    assert.equal(await page.getByText('the letters in the source file', { exact: false }).count(), corrected);
    for (const [name, total] of [['Incorrect', result.incorrect], ['Unanswered', result.unanswered], ['Flagged', 2]]) {
      await page.getByRole('group', { name: 'Show questions' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
      await until(async () => (await page.locator('.review-card').count()) === total, { message: `${name} filter` });
    }

    // Retake the same questions.
    await page.goto(`/exam/${attempt}/result`);
    await page.getByRole('button', { name: 'Retake same questions' }).click();
    await page.waitForURL((url) => !url.pathname.includes(attempt) && url.pathname.startsWith('/exam/'));
    await loaded(page);
    const retake = (await env.api('GET', `/attempts/${attemptIdOf(page)}`)).data;
    assert.deepEqual(retake.questions.map((q) => q.id).sort(), result.items.map((i) => i.question.id).sort());
    await env.api('DELETE', `/attempts/${retake.id}`);

    // Practise what was answered wrong or left blank.
    await page.goto(`/exam/${attempt}/result`);
    await page.getByRole('button', { name: 'Practise incorrect' }).click();
    await page.waitForURL((url) => !url.pathname.includes(attempt) && url.pathname.startsWith('/exam/'));
    await loaded(page);
    const incorrect = (await env.api('GET', `/attempts/${attemptIdOf(page)}`)).data;
    assert.equal(incorrect.config.mode, 'incorrect');
    assert.equal(incorrect.total, result.incorrect + result.unanswered);

    // Leave it, and resume it from the dashboard with its answer.
    const first = incorrect.questions[0];
    const answer = await correctAnswer(env.api, first);
    await clickAnswer(page, first, answer);
    await expectSaved(env.api, incorrect.id, first.id, answer);
    await page.getByRole('button', { name: 'Exit' }).click();
    await page.getByRole('button', { name: 'Save and exit' }).click();
    await page.getByRole('heading', { level: 1, name: 'Dashboard' }).waitFor();
    await page.getByText('Time in timed exams').waitFor();
    await page.locator('.resume-list').getByRole('link', { name: /Resume/ }).first().click();
    await page.getByRole('heading', { level: 1, name: `Question 1 of ${incorrect.total}` }).waitFor();
    assert.equal(canonical((await savedItem(env.api, incorrect.id, first.id)).answer), canonical(answer));
    assert.ok((await questionCard(page).locator('input:checked, .order-answer li, select').count()) > 0);
    await env.api('DELETE', `/attempts/${incorrect.id}`);

    // Practise the flagged ones from the dashboard.
    await page.goto('/dashboard');
    await page.getByRole('link', { name: 'Practise 2 flagged questions' }).click();
    assert.ok(await page.getByRole('radio', { name: /Flagged questions/ }).isChecked());
    await page.getByRole('button', { name: 'Start exam' }).click();
    await page.waitForURL(/\/exam\//);
    await loaded(page);
    const flagged = (await env.api('GET', `/attempts/${attemptIdOf(page)}`)).data;
    assert.equal(flagged.config.mode, 'flagged');
    assert.equal(flagged.total, 2);
    await env.api('DELETE', `/attempts/${flagged.id}`);

    // A weak area leads to a session on that objective.
    const dashboard = (await env.api('GET', '/dashboard')).data;
    const [weak] = dashboard.weakAreas;
    assert.ok(weak, 'there is a weak area');
    await page.goto('/dashboard');
    await page.locator('.weak-list li', { hasText: weak.name }).getByRole('link', { name: /Practise/ }).click();
    assert.ok(await page.getByRole('radio', { name: /Custom session/ }).isChecked());
    assert.ok(await page.getByRole('checkbox', { name: weak.name }).isChecked());
    await page.getByRole('button', { name: 'Start exam' }).click();
    await page.waitForURL(/\/exam\//);
    await loaded(page);
    const session = (await env.api('GET', `/attempts/${attemptIdOf(page)}`)).data;
    assert.ok(session.questions.every((q) => q.objectiveId === weak.id));
    await env.api('DELETE', `/attempts/${session.id}`);
  }, { timeout: 180_000 });
}
