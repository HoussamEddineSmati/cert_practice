/** Study mode: every question type checked, the lock, a reload, a lost connection and how results are shown. */
import assert from 'node:assert/strict';
import { FIRST_DOMAIN } from './answering.e2e.mjs';
import {
  attemptIdOf,
  becomes,
  canonical,
  clickAnswer,
  config,
  correctAnswer,
  goTo,
  loaded,
  questionCard,
  savedItem,
  wrongAnswer,
} from './helpers.mjs';

const TYPES = ['single', 'multiple', 'true-false', 'yes-no', 'matching', 'ordering'];

export default function study(scenario, env) {
  scenario('study mode: chosen on the setup page, checked type by type, locked and kept across a reload', async () => {
    const person = await env.account('Study Person');
    const { page } = await env.open({ account: person });

    await page.goto('/certifications/AI-200?mode=custom');
    await page.getByRole('radio', { name: /^Study/ }).check();
    assert.equal(await page.getByRole('spinbutton', { name: 'Time limit in minutes' }).count(), 0);
    const details = page.locator('.domain-picker details').first();
    if (!(await details.evaluate((node) => node.open))) await details.locator('summary').click();
    const detail = (await env.api('GET', '/certifications/AI-200')).data;
    for (const objective of detail.domains[0].objectives) await page.getByRole('checkbox', { name: objective.name }).check();
    await page.getByRole('spinbutton', { name: 'Questions' }).fill('150');
    await page.getByRole('button', { name: 'Start studying' }).click();
    await page.waitForURL(/\/exam\//);
    await loaded(page);
    const id = attemptIdOf(page);
    const session = (await person.api('GET', `/attempts/${id}`)).data;
    assert.equal(session.config.study, true);
    assert.equal(session.deadlineAt, null);
    await page.getByText('Study mode').waitFor();

    const card = questionCard(page);
    const verdict = (name) => page.getByRole('heading', { level: 2, name, exact: true });
    const checkButton = page.getByRole('button', { name: 'Check answer' });
    const locked = async (where) => {
      assert.equal(await card.locator('input:enabled, select:enabled, [draggable="true"]').count(), 0, `${where} is locked`);
      assert.equal(await checkButton.count(), 0, `${where}: nothing left to check`);
      assert.equal(await page.getByRole('button', { name: 'Clear answer' }).count(), 0);
      await page.getByText('Answer locked').waitFor();
    };

    const sent = new Map();
    for (const [at, type] of TYPES.entries()) {
      const index = session.questions.findIndex((q) => q.type === type);
      const question = session.questions[index];
      await goTo(page, index + 1);
      await checkButton.click();
      await page.getByRole('alert').getByText(/first\.$/).waitFor();

      const right = await correctAnswer(env.api, question);
      const answer = at % 2 ? wrongAnswer(question, right) : right;
      await clickAnswer(page, question, answer);
      await checkButton.click();
      const shown = verdict(at % 2 ? 'Incorrect' : 'Correct');
      await shown.waitFor();
      await becomes(() => shown.evaluate((node) => node === document.activeElement), true, `focus on the verdict of ${type}`);
      await locked(type);
      await page.getByRole('heading', { name: 'Explanation' }).waitFor();
      sent.set(index, answer);
      assert.equal(canonical((await savedItem(person.api, id, question.id)).answer), canonical(answer), `${type} is stored`);
    }

    // The server refuses another answer, and still takes the mark.
    const [first] = sent.keys();
    const question = session.questions[first];
    const other = wrongAnswer(question, await correctAnswer(env.api, question));
    const refused = await person.api('PUT', `/attempts/${id}/items/${question.id}`, { answer: other, flagged: false });
    assert.equal(refused.status, 409);
    assert.equal(refused.data.error.code, 'ANSWER_LOCKED');
    await goTo(page, first + 1);
    await page.getByRole('button', { name: 'Mark for Review' }).click();
    await becomes(async () => (await savedItem(person.api, id, question.id)).flagged, true, 'the mark is saved');

    await page.reload();
    await loaded(page);
    for (const [index, answer] of sent) {
      await goTo(page, index + 1);
      await page.locator('.verdict').waitFor();
      await locked(`question ${index + 1} after a reload`);
      assert.equal(canonical((await savedItem(person.api, id, session.questions[index].id)).answer), canonical(answer));
    }

    await page.getByRole('button', { name: 'Finish studying' }).click();
    await page.getByRole('dialog', { name: 'Finish studying?' }).getByRole('button', { name: 'Finish and see results' }).click();
    await page.getByRole('heading', { name: 'Your score' }).waitFor();
    await page.getByText('does not count toward your averages', { exact: false }).waitFor();
    await page.locator('.tag', { hasText: 'Study' }).first().waitFor();
    assert.equal(await page.getByText(/at or above|below the|passed/i).count(), 0, 'no pass or fail');

    await page.goto('/history');
    const row = page.locator('tbody tr').first();
    await row.locator('.tag', { hasText: 'Study' }).waitFor();
    assert.doesNotMatch(await row.innerText(), /passed/i);
    await page.getByText('Study sessions do not count toward your averages.').waitFor();
    await page.goto('/dashboard');
    await page.getByRole('heading', { name: 'Progress by certification' }).waitFor();
    assert.equal(await page.locator('.progress-card dd', { hasText: 'None yet' }).count(), 3, 'no average, best or latest');
  }, { timeout: 240_000 });

  scenario('study mode: a lost connection keeps the answer, which is checked once it is back', async ({ allow }) => {
    allow(/ERR_INTERNET_DISCONNECTED|Failed to load resource|NetworkError|due to access control|offline/i);
    const person = await env.account('Offline Student');
    const attempt = (await person.api('POST', '/attempts', config('AI-200', { objectiveIds: FIRST_DOMAIN, study: true }))).data;
    const { page, context } = await env.open({ account: person });
    await page.goto(`/exam/${attempt.id}`);
    await loaded(page);
    const question = attempt.questions[0];
    const answer = await correctAnswer(env.api, question);

    await context.setOffline(true);
    await clickAnswer(page, question, answer);
    await page.getByRole('button', { name: 'Check answer' }).click();
    await page.getByText('Your answer could not be checked', { exact: false }).waitFor();
    assert.equal(await page.locator('.verdict').count(), 0);
    await context.setOffline(false);
    // The retried save takes the warning away, which moves the button: wait for that first.
    await page.getByText('Saved', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Check answer' }).click();
    await page.getByRole('heading', { level: 2, name: 'Correct' }).waitFor();
    assert.equal(canonical((await savedItem(person.api, attempt.id, question.id)).answer), canonical(answer));
  });

  scenario('study mode: questions of a case study are checked in place', async () => {
    const person = await env.account('Case Student');
    const attempt = (
      await person.api('POST', '/attempts', config('AI-200', { mode: 'full', questionCount: 50, study: true }))
    ).data;
    const group = attempt.groups.find((g) => g.kind === 'case-study');
    const index = attempt.questions.findIndex((q) => q.groupId === group.id);
    const question = attempt.questions[index];
    const { page } = await env.open({ account: person });
    await page.goto(`/exam/${attempt.id}`);
    await loaded(page);
    await goTo(page, index + 1);
    await clickAnswer(page, question, await correctAnswer(env.api, question));
    await page.getByRole('button', { name: 'Check answer' }).click();
    await page.getByRole('heading', { level: 2, name: 'Correct' }).waitFor();
    await page.getByRole('tab').first().waitFor();
  });
}
