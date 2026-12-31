/** The network, other tabs, refusals and the clock. */
import assert from 'node:assert/strict';
import {
  attemptIdOf,
  canonical,
  clickAnswer,
  config,
  correctAnswer,
  expectSaved,
  goTo,
  loaded,
  questionCard,
  savedItem,
  sleep,
  until,
} from './helpers.mjs';

/** A short custom session of single-answer questions, so that any option can be clicked. */
async function choiceSession(env, overrides = {}) {
  const session = (
    await env.api('POST', '/attempts', config('AI-200', { objectiveIds: ['ai-200-d1-o1'], questionCount: 150, ...overrides }))
  ).data;
  const singles = session.questions.map((q, i) => ({ q, number: i + 1 })).filter(({ q }) => q.type === 'single');
  return { session, singles };
}
const option = (page, index) => questionCard(page).locator('label.option').nth(index);
const picked = (question, index) => ({ type: 'choice', optionIds: [question.options[index].id] });
const BLOCKED = { name: 'This exam is open in another tab' };
/** What Chromium and WebKit write to the console for a request that had no network. Firefox writes nothing. */
const OFFLINE = /ERR_INTERNET_DISCONNECTED|WebKit encountered an internal error/;

export default function reliability(scenario, env) {
  scenario('offline: the change is kept and said to be unsaved, then sent', async ({ allow }) => {
    allow(OFFLINE);
    const { page, context } = await env.open();
    const { session, singles } = await choiceSession(env);
    await page.goto(`/exam/${session.id}`);
    await goTo(page, singles[0].number);
    await context.setOffline(true);
    await option(page, 1).click();
    await page.getByRole('alert').getByText('Not all changes are saved on the server.').waitFor();
    await page.getByText('Not saved', { exact: true }).waitFor();
    assert.equal((await savedItem(env.api, session.id, singles[0].q.id)).answer, null);
    await context.setOffline(false);
    await expectSaved(env.api, session.id, singles[0].q.id, picked(singles[0].q, 1));
    await page.getByText('Saved', { exact: true }).waitFor();
    await page.getByRole('status').getByText('All changes are saved.').waitFor({ state: 'attached' });
    await env.api('DELETE', `/attempts/${session.id}`);
  });

  scenario('a second tab is kept out until it takes over; refresh and a crash leave no lock', async ({ skip }) => {
    const { page: first, context } = await env.open();
    const { session, singles } = await choiceSession(env);
    const [one] = singles;
    await first.goto(`/exam/${session.id}`);
    await goTo(first, one.number);

    const second = await context.newPage();
    await second.goto(`/exam/${session.id}`);
    await second.getByRole('heading', BLOCKED).waitFor();
    assert.equal(await second.locator('article').count(), 0);
    await option(first, 0).click();
    await expectSaved(env.api, session.id, one.q.id, picked(one.q, 0));

    await second.getByRole('button', { name: 'Use this tab' }).click();
    await first.getByRole('heading', BLOCKED).waitFor();
    await goTo(second, one.number);
    assert.ok(await option(second, 0).locator('input').isChecked(), 'the state came from the server');
    await option(second, 1).click();
    await expectSaved(env.api, session.id, one.q.id, picked(one.q, 1));

    await first.getByRole('button', { name: 'Use this tab' }).click();
    await second.getByRole('heading', BLOCKED).waitFor();
    await goTo(first, one.number);
    assert.ok(await option(first, 1).locator('input').isChecked(), 'what the other tab saved is shown');

    // A refresh does not lock the tab out of its own exam.
    await first.reload();
    await first.getByRole('button', { name: 'Question list' }).waitFor();
    assert.equal(await first.getByRole('heading', BLOCKED).count(), 0);

    // Nor does a crash.
    if (env.engine === 'chrome') {
      const session2 = await context.newCDPSession(first);
      const crashed = first.waitForEvent('crash');
      session2.send('Page.crash').catch(() => {});
      await crashed;
    } else {
      skip('a crashed tab leaves no lock: only Chromium can be made to crash a page; a closed tab is checked instead');
      await first.close();
    }
    const third = await context.newPage();
    await third.goto(`/exam/${session.id}`);
    await third.getByRole('button', { name: 'Question list' }).waitFor();
    assert.equal(await third.getByRole('heading', BLOCKED).count(), 0);
    await env.api('DELETE', `/attempts/${session.id}`);
  });

  // Blocking cookies would also block signing in, so only storage and locks are refused here.
  scenario('with site data blocked the exam still opens and saves', async () => {
    const { page, context } = await env.open();
    await context.addInitScript(() => {
      const deny = () => {
        throw new DOMException('Site data is blocked', 'SecurityError');
      };
      for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(window, name, { get: deny });
      Object.defineProperty(navigator, 'locks', { value: { request: async () => deny() } });
    });
    const { session, singles } = await choiceSession(env);
    const [one] = singles;
    await page.goto(`/exam/${session.id}`);
    await page.getByRole('button', { name: 'Question list' }).waitFor();
    const denied = await page.evaluate(() => navigator.locks.request('probe', () => 'granted').catch((e) => e.name));
    assert.equal(denied, 'SecurityError', 'locks are refused in this profile');
    assert.equal(await page.evaluate(() => { try { return localStorage.length; } catch (e) { return e.name; } }), 'SecurityError');
    await goTo(page, one.number);
    await option(page, 0).click();
    await expectSaved(env.api, session.id, one.q.id, picked(one.q, 0));
    assert.equal(await page.getByRole('heading', BLOCKED).count(), 0);
    await env.api('DELETE', `/attempts/${session.id}`);
  });

  scenario('a lost create reply is recovered only by a request for the same settings', async ({ allow }) => {
    allow(/ERR_FAILED/);
    const { page } = await env.open();
    const open = async () => (await env.api('GET', '/attempts?status=in-progress')).data.map((a) => a.id);
    const before = await open();
    const created = async () => (await open()).filter((id) => !before.includes(id));

    await page.goto('/certifications/AI-200?mode=custom');
    const count = page.getByRole('spinbutton', { name: 'Questions' });
    const startExam = page.getByRole('button', { name: 'Start exam' });
    /** The server creates the attempt; neither its reply nor the lookup after it arrives. */
    const lose = async () => {
      let lost = false;
      await page.route('**/api/attempts', async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fetch();
        lost = true;
        return route.abort();
      });
      await page.route('**/api/attempts?**', (route) => (lost ? route.abort() : route.fallback()));
      await startExam.click();
      await page.getByRole('alert').getByText('could not be reached', { exact: false }).waitFor();
      await page.unrouteAll({ behavior: 'wait' });
    };

    // Other settings next: a new attempt with those, not the one that was lost.
    await count.fill('10');
    await lose();
    const [first] = await created();
    await count.fill('5');
    await startExam.click();
    await page.waitForURL(/\/exam\//);
    assert.notEqual(attemptIdOf(page), first);
    assert.equal((await env.api('GET', `/attempts/${attemptIdOf(page)}`)).data.total, 5);
    assert.equal((await created()).length, 2);

    // The same settings next: the lost one is opened and nothing more is made.
    await page.goto('/certifications/AI-200?mode=custom');
    await count.fill('7');
    await lose();
    const all = await created();
    assert.equal(all.length, 3);
    await startExam.click();
    await page.waitForURL(/\/exam\//);
    // The attempts are deleted next: the page must have finished reading this one.
    await loaded(page);
    assert.equal((await env.api('GET', `/attempts/${attemptIdOf(page)}`)).data.total, 7);
    assert.deepEqual(await created(), all);
    for (const id of all) await env.api('DELETE', `/attempts/${id}`);
  });

  scenario('a save held up in the old tab is not sent after a takeover', async () => {
    const { page: first, context } = await env.open();
    const { session, singles } = await choiceSession(env);
    const [one] = singles;
    await first.goto(`/exam/${session.id}`);
    await goTo(first, one.number);
    let held;
    await first.route(`**/items/${one.q.id}`, (route) => (held = route));
    await option(first, 0).click();
    await until(() => held, { message: 'the save to be on its way' });

    const second = await context.newPage();
    await second.goto(`/exam/${session.id}`);
    await second.getByRole('button', { name: 'Use this tab' }).click();
    await first.getByRole('heading', BLOCKED).waitFor();
    await goTo(second, one.number);
    await option(second, 1).click();
    await expectSaved(env.api, session.id, one.q.id, picked(one.q, 1));

    await held.continue().catch(() => {});
    await sleep(500);
    assert.equal(canonical((await savedItem(env.api, session.id, one.q.id)).answer), canonical(picked(one.q, 1)));
    await env.api('DELETE', `/attempts/${session.id}`);
  });

  scenario('a change still unconfirmed when the page is closed is sent on the way out', async ({ allow }) => {
    allow(/status of 500/);
    const { page } = await env.open();
    const { session, singles } = await choiceSession(env);
    const [one] = singles;
    await page.goto(`/exam/${session.id}`);
    await goTo(page, one.number);
    let refused = false;
    await page.route(`**/items/${one.q.id}`, (route) => {
      if (refused) return route.continue();
      refused = true;
      return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: 'Try later' } } });
    });
    await option(page, 0).click();
    await page.getByText('Not saved', { exact: true }).waitFor();
    // Leave before the retry is due; the browser asks first, because something is unsaved.
    page.on('dialog', (dialog) => dialog.accept());
    await page.goto('about:blank');
    await expectSaved(env.api, session.id, one.q.id, picked(one.q, 0));
    await env.api('DELETE', `/attempts/${session.id}`);
  });

  scenario('a refused change can be left out; a discarded attempt is reported', async ({ allow }) => {
    allow(/status of (400|404)/);
    const { page } = await env.open();
    const { session, singles } = await choiceSession(env);
    const [one, two] = singles;
    await page.route(`**/items/${one.q.id}`, (route) =>
      route.fulfill({ status: 400, json: { error: { code: 'VALIDATION', message: 'The answer does not fit this question' } } }),
    );
    await page.goto(`/exam/${session.id}`);
    await goTo(page, one.number);
    await option(page, 0).click();
    await page.getByRole('alert').getByText(`did not accept the change to question ${one.number}`, { exact: false }).waitFor();
    await goTo(page, two.number);
    await option(page, 0).click();
    await expectSaved(env.api, session.id, two.q.id, picked(two.q, 0));
    await page.getByRole('button', { name: 'Finish exam' }).click();
    await page.getByRole('button', { name: 'Submit without that change' }).click();
    await page.getByText('1 change was not saved on the server and was not scored.').waitFor();

    await page.unroute(`**/items/${one.q.id}`);
    const gone = await choiceSession(env);
    await page.goto(`/exam/${gone.session.id}`);
    await goTo(page, gone.singles[0].number);
    await env.api('DELETE', `/attempts/${gone.session.id}`);
    await option(page, 0).click();
    await page.getByRole('heading', { name: 'This exam no longer exists' }).waitFor();
    await page.getByRole('link', { name: 'Go to the dashboard' }).click();
    await page.getByRole('heading', { level: 1, name: 'Dashboard' }).waitFor();
  });

  scenario('one minute limit: submits by itself at zero, and says what arrived too late', async ({ allow }) => {
    allow(OFFLINE);
    allow(/status of 409/);
    const online = await env.open();
    const offline = await env.open();

    // One session is configured by hand, with a one minute limit.
    await online.page.goto('/certifications/AI-200?mode=custom');
    await online.page.getByRole('checkbox', { name: 'Untimed' }).uncheck();
    await online.page.getByRole('spinbutton', { name: 'Time limit in minutes' }).fill('1');
    await online.page.getByRole('spinbutton', { name: 'Questions' }).fill('5');
    await online.page.getByRole('button', { name: 'Start exam' }).click();
    await online.page.waitForURL(/\/exam\//);
    const onlineId = attemptIdOf(online.page);
    const first = (await env.api('GET', `/attempts/${onlineId}`)).data.questions[0];
    const answer = await correctAnswer(env.api, first);
    await clickAnswer(online.page, first, answer);
    await expectSaved(env.api, onlineId, first.id, answer);

    const { session, singles } = await choiceSession(env, { timeLimitMinutes: 1 });
    const [one, two] = singles;
    await offline.page.goto(`/exam/${session.id}`);
    await goTo(offline.page, one.number);
    await option(offline.page, 0).click();
    await expectSaved(env.api, session.id, one.q.id, picked(one.q, 0));
    await goTo(offline.page, two.number);
    await offline.context.setOffline(true);
    await option(offline.page, 0).click();
    await offline.page.getByText('sent again automatically', { exact: false }).waitFor();

    const deadline = Date.parse(session.deadlineAt);
    await offline.page.getByText('Time is up.', { exact: false }).waitFor({ timeout: 75_000 });
    assert.ok(await option(offline.page, 0).locator('input').isDisabled());
    assert.ok(await offline.page.getByRole('button', { name: 'Mark for Review' }).isDisabled());
    assert.equal(await offline.page.getByText('sent again automatically', { exact: false }).count(), 0);
    await offline.page.getByText('1 change had not reached the server when time ran out', { exact: false }).waitFor();

    await online.page.getByRole('heading', { name: 'Your score' }).waitFor({ timeout: 30_000 });
    await online.page.getByText('Time ran out, so this exam was submitted automatically', { exact: false }).waitFor();
    const result = (await env.api('GET', `/attempts/${onlineId}/result`)).data;
    assert.equal(result.autoSubmitted, true);
    assert.equal(result.summary.submittedAt, result.summary.deadlineAt);
    assert.equal(result.correct, 1);

    // Back online only after the server has stopped taking saves.
    await sleep(Math.max(0, deadline + 4500 - Date.now()));
    await offline.context.setOffline(false);
    await offline.page.getByText('1 change did not reach the server in time and was not scored.').waitFor({ timeout: 30_000 });
    const late = (await env.api('GET', `/attempts/${session.id}/result`)).data;
    const item = (id) => late.items.find((i) => i.question.id === id);
    assert.equal(canonical(item(one.q.id).answer), canonical(picked(one.q, 0)));
    assert.equal(item(two.q.id).answer, null);
    await offline.page.reload();
    await offline.page.getByText('1 change did not reach the server in time', { exact: false }).waitFor();
  }, { timeout: 200_000 });
}
