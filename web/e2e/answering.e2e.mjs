/** Answering, moving about, scenarios and case studies, and the submit dialog. */
import assert from 'node:assert/strict';
import {
  attemptIdOf,
  becomes,
  clickAnswer,
  config,
  correctAnswer,
  expectSaved,
  goTo,
  heading,
  questionCard,
  savedItem,
  sleep,
  typeAnswer,
  until,
} from './helpers.mjs';

const TYPES = ['single', 'multiple', 'true-false', 'yes-no', 'matching', 'ordering'];
export const FIRST_DOMAIN = ['ai-200-d1-o1', 'ai-200-d1-o2'];

const seconds = (text) => text.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);

export default function answering(scenario, env) {
  scenario('all six question types, with the keyboard and with the pointer; list, mark and refresh', async () => {
    const { page } = await env.open();
    await page.goto('/certifications/AI-200?mode=custom');
    const detail = (await env.api('GET', '/certifications/AI-200')).data;
    for (const objective of detail.domains[0].objectives) {
      const details = page.locator('.domain-picker').first().locator('details');
      if (!(await details.evaluate((node) => node.open))) await details.locator('summary').click();
      await page.getByRole('checkbox', { name: objective.name }).check();
    }
    await page.getByRole('spinbutton', { name: 'Questions' }).fill('150');
    await page.getByRole('button', { name: 'Start exam' }).click();
    await page.waitForURL(/\/exam\//);
    const id = attemptIdOf(page);
    const session = (await env.api('GET', `/attempts/${id}`)).data;

    for (const type of TYPES) {
      const index = session.questions.findIndex((q) => q.type === type);
      assert.ok(index >= 0, `the session holds a ${type} question`);
      const question = session.questions[index];
      const answer = await correctAnswer(env.api, question);
      await goTo(page, index + 1);

      await clickAnswer(page, question, answer);
      await expectSaved(env.api, id, question.id, answer);

      await page.getByRole('button', { name: 'Clear answer' }).click();
      await expectSaved(env.api, id, question.id, null);
      const focused = await page.evaluate(() => Boolean(document.activeElement?.closest('article fieldset')));
      assert.ok(focused, `focus stays on the ${type} answer controls after clearing`);

      await typeAnswer(page, question, answer);
      await expectSaved(env.api, id, question.id, answer);
    }

    // Next, Previous, Mark for Review and the question list.
    await goTo(page, 1);
    assert.ok(await page.getByRole('button', { name: 'Previous' }).isDisabled());
    await page.getByRole('button', { name: 'Next' }).click();
    await heading(page, 2).waitFor();
    await becomes(() => heading(page, 2).evaluate((node) => node === document.activeElement), true, 'focus on the heading');
    await page.getByRole('button', { name: 'Mark for Review' }).click();
    await until(async () => (await savedItem(env.api, id, session.questions[1].id)).flagged, { message: 'the flag' });
    await page.getByRole('button', { name: 'Previous' }).click();
    await heading(page, 1).waitFor();

    await page.getByRole('button', { name: 'Question list' }).click();
    const list = page.getByRole('dialog', { name: 'Question list' });
    await list.getByRole('button', { name: /^Question 2, (un)?answered, marked for review$/ }).click();
    await heading(page, 2).waitFor();

    // A refresh keeps the position, the answers and the mark.
    const matchingAt = session.questions.findIndex((q) => q.type === 'matching');
    await goTo(page, matchingAt + 1);
    await page.reload();
    await heading(page, matchingAt + 1).waitFor();
    const expected = await correctAnswer(env.api, session.questions[matchingAt]);
    for (const [promptId, optionId] of Object.entries(expected.pairs)) {
      assert.equal(await page.locator(`[id="${session.questions[matchingAt].id}-${promptId}"]`).inputValue(), optionId);
    }
    await goTo(page, 2);
    assert.equal(await page.getByRole('button', { name: 'Mark for Review' }).getAttribute('aria-pressed'), 'true');
    await env.api('DELETE', `/attempts/${id}`);
  }, { timeout: 240_000 });

  scenario('case study: tabs, retained answers, time across a refresh, small screens', async () => {
    const { page } = await env.open();
    const session = (
      await env.api('POST', '/attempts', config('AI-200', { mode: 'full', questionCount: 50, timeLimitMinutes: 120, shuffleQuestions: true }))
    ).data;
    const study = session.groups.find((g) => g.kind === 'case-study');
    assert.ok(study, 'a full exam holds a case study');
    const members = session.questions.map((q, i) => (q.groupId === study.id ? i : -1)).filter((i) => i >= 0);
    assert.equal(members.at(-1) - members[0], members.length - 1, 'its questions stay together');

    await page.goto(`/exam/${session.id}`);
    await goTo(page, members[0] + 1);
    const tab = (i) => page.getByRole('tab', { name: study.sections[i].title, exact: true });
    await tab(2).click();
    await becomes(() => tab(2).getAttribute('aria-selected'), 'true', 'tab 2 selected');
    await page.keyboard.press('ArrowRight');
    await becomes(() => tab(3).getAttribute('aria-selected'), 'true', 'tab 3 selected');
    await becomes(() => tab(3).evaluate((node) => node === document.activeElement), true, 'focus on the tab');
    await page.getByRole('tabpanel').getByText(study.sections[3].body.slice(0, 30).replace(/^- /, ''), { exact: false }).waitFor();

    const question = session.questions[members[0]];
    const answer = await correctAnswer(env.api, question);
    await clickAnswer(page, question, answer);
    await expectSaved(env.api, session.id, question.id, answer);
    await page.getByRole('button', { name: 'Next' }).click();
    await becomes(() => tab(3).getAttribute('aria-selected'), 'true', 'the tab is kept between its questions');
    await page.getByRole('button', { name: 'Previous' }).click();

    const timer = page.locator('.exam-time');
    const before = seconds(await timer.textContent());
    await sleep(2100);
    await page.reload();
    await heading(page, members[0] + 1).waitFor();
    const after = seconds(await timer.textContent());
    assert.ok(after <= before - 1 && after > before - 30, `the clock went on: ${before} then ${after}`);
    for (const optionId of answer.optionIds ?? []) {
      assert.ok(await questionCard(page).locator(`input[value="${optionId}"]`).isChecked());
    }

    // Small screen: Next brings the question into view below the header and above the command bar.
    await page.setViewportSize({ width: 360, height: 640 });
    for (let step = 1; step < 3; step++) {
      await page.getByRole('button', { name: 'Next' }).click();
      await heading(page, members[0] + 1 + step).waitFor();
      let place;
      const inView = async () => {
        place = await page.evaluate(() => ({
          top: document.querySelector('article h1').getBoundingClientRect().top,
          bottom: document.querySelector('article h1').getBoundingClientRect().bottom,
          header: document.querySelector('.exam-head').getBoundingClientRect().bottom,
          bar: document.querySelector('.exam-commands').getBoundingClientRect().top,
        }));
        return place.top >= place.header - 1 && place.bottom <= place.bar;
      };
      await until(inView).catch(() => assert.fail(`question ${members[0] + 1 + step} in view: ${JSON.stringify(place)}`));
    }

    // Tabbing never leaves the focused control behind the command bar.
    await heading(page, members[0] + 3).focus();
    for (let presses = 0; presses < 12; presses++) {
      await page.keyboard.press('Tab');
      const hidden = await page.evaluate(() => {
        const element = document.activeElement;
        if (!element?.closest('main')) return null;
        const bar = document.querySelector('.exam-commands').getBoundingClientRect();
        const box = (element.closest('label') ?? element).getBoundingClientRect();
        const room = bar.top - document.querySelector('.exam-head').getBoundingClientRect().bottom;
        return box.height < room && box.bottom > bar.top + 1 ? `${element.tagName} ${box.bottom} under ${bar.top}` : null;
      });
      assert.equal(hidden, null);
    }
    await env.api('DELETE', `/attempts/${session.id}`);
  });

  scenario('scenario questions show their context and keep answers', async () => {
    const { page } = await env.open();
    const bank = (await env.api('GET', '/admin/questions?examCode=AI-200&origin=generated&pageSize=100')).data.items;
    const groupOf = async (row) => (await env.api('GET', `/admin/questions/${row.id}`)).data.group;
    let member;
    let group;
    for (const row of bank) {
      group = await groupOf(row);
      if (group?.kind === 'scenario') {
        member = row;
        break;
      }
    }
    assert.ok(member, 'the content has a scenario');
    const session = (
      await env.api('POST', '/attempts', config('AI-200', { objectiveIds: [member.objectiveId], questionCount: 150 }))
    ).data;
    const members = session.questions.map((q, i) => (q.groupId === group.id ? i : -1)).filter((i) => i >= 0);
    assert.ok(members.length >= 2, 'at least two questions of the scenario');

    await page.goto(`/exam/${session.id}`);
    for (const index of members.slice(0, 2)) {
      await goTo(page, index + 1);
      await page.getByRole('region', { name: `Scenario: ${group.title}` }).waitFor();
      const question = session.questions[index];
      const answer = await correctAnswer(env.api, question);
      await clickAnswer(page, question, answer);
      await expectSaved(env.api, session.id, question.id, answer);
    }
    await goTo(page, members[0] + 1);
    assert.ok((await questionCard(page).locator('input:checked, select, .order-answer li').count()) > 0);
    await env.api('DELETE', `/attempts/${session.id}`);
  });

  scenario('submit dialog lists what is missing; a slow submission can be cancelled until it is sent', async ({ allow }) => {
    const { page } = await env.open();
    const session = (await env.api('POST', '/attempts', config('AI-200', { objectiveIds: FIRST_DOMAIN, questionCount: 150 }))).data;
    const matchingAt = session.questions.findIndex((q) => q.type === 'matching');
    const matching = session.questions[matchingAt];
    const full = await correctAnswer(env.api, matching);
    const partial = { type: 'matching', pairs: Object.fromEntries(Object.entries(full.pairs).slice(0, 1)) };
    await env.api('PUT', `/attempts/${session.id}/items/${matching.id}`, { answer: partial, flagged: true });

    const submitted = [];
    page.on('request', (request) => request.url().endsWith('/submit') && submitted.push(request.url()));
    await page.goto(`/exam/${session.id}`);
    await page.getByRole('button', { name: 'Finish exam' }).click();
    const dialog = page.getByRole('dialog', { name: 'Submit exam?' });
    const section = (name) => dialog.locator('.submit-list', { has: page.getByRole('heading', { name }) });
    await section(`Unanswered (${session.total - 1})`).waitFor();
    await section('Incomplete (1)').getByRole('button', { name: `Go to question ${matchingAt + 1}` }).waitFor();
    await section('Marked for review (1)').getByRole('button', { name: `Go to question ${matchingAt + 1}` }).waitFor();
    await dialog.getByRole('button', { name: 'Keep working' }).click();

    // Saves are held back, so the submission waits in "Saving answers".
    let release;
    let held = new Promise((resolve) => (release = resolve));
    await page.route('**/api/attempts/*/items/*', async (route) => {
      await held;
      await route.continue();
    });
    const single = session.questions.findIndex((q) => q.type === 'single');
    await goTo(page, single + 1);
    await questionCard(page).locator('label.option').first().click();

    const ways = {
      'Keep working': () => dialog.getByRole('button', { name: 'Keep working' }).click(),
      'the X': () => dialog.getByRole('button', { name: 'Close dialog' }).click(),
      Escape: () => page.keyboard.press('Escape'),
      'a backdrop click': () => page.mouse.click(8, 8),
    };
    for (const [name, dismiss] of Object.entries(ways)) {
      await page.getByRole('button', { name: 'Finish exam' }).click();
      await dialog.getByRole('button', { name: 'Submit exam' }).click();
      await dialog.getByRole('button', { name: 'Saving answers' }).waitFor();
      await dismiss();
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(submitted.length, 0, `${name} cancels`);
    }
    // Longer than the dialog was willing to wait.
    await sleep(3000);
    release();
    await page.getByText('Saved', { exact: true }).waitFor();
    await sleep(6000);
    assert.equal(submitted.length, 0, 'nothing was submitted after cancelling');
    assert.equal((await env.api('GET', `/attempts/${session.id}`)).status, 200);

    // Once the request has gone, the dialog stays.
    await page.unroute('**/api/attempts/*/items/*');
    let send;
    const reply = new Promise((resolve) => (send = resolve));
    await page.route('**/api/attempts/*/submit', async (route) => {
      await reply;
      await route.continue();
    });
    await page.getByRole('button', { name: 'Finish exam' }).click();
    await dialog.getByRole('button', { name: 'Submit exam' }).click();
    await dialog.getByRole('button', { name: 'Submitting' }).waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.mouse.click(8, 8);
    await sleep(300);
    assert.ok(await dialog.isVisible(), 'the dialog cannot be closed while submitting');
    assert.ok(await dialog.getByRole('button', { name: 'Close dialog' }).isDisabled());
    assert.ok(await dialog.getByRole('button', { name: 'Keep working' }).isDisabled());
    send();
    await page.getByRole('heading', { name: 'Your score' }).waitFor();
    assert.equal(submitted.length, 1);
    allow(/ERR_ABORTED/);
  });
}
