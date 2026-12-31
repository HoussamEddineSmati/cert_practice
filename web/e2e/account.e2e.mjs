/** The account page's name and sessions, study plans, unsubscribing and two-step sign-in. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PASSWORD } from './harness.mjs';
import { becomes, inDays, signIn, totp } from './helpers.mjs';

export default function account(scenario, env) {
  const titled = (page, name) => page.getByRole('heading', { name }).first().waitFor();

  scenario('account: a new name is kept; one session is ended, then all the others', async ({ allow }) => {
    allow(/status of 401/);
    const person = await env.account('Device Owner');
    const second = await signIn(env.base, person.email, PASSWORD);
    const third = await signIn(env.base, person.email, PASSWORD);
    const { page } = await env.open({ account: person });
    await page.goto('/account');

    const name = page.getByRole('textbox', { name: 'Name' });
    await name.fill('A New Name');
    await page.getByRole('button', { name: 'Save name' }).click();
    await page.getByText('Your name was saved.').waitFor();
    await page.reload();
    await becomes(() => name.inputValue(), 'A New Name', 'the name after a reload');

    const rows = page.locator('.session-list li');
    await becomes(() => rows.count(), 3, 'three sessions');
    assert.equal(await rows.filter({ hasText: 'This device' }).count(), 1);
    await rows.filter({ hasNotText: 'This device' }).first().getByRole('button', { name: /^Sign out/ }).click();
    const dialog = page.getByRole('dialog', { name: /^Sign out .+\?$/ });
    await dialog.getByRole('button', { name: 'Sign it out' }).click();
    await page.getByText(/^Signed out .+\.$/).waitFor();
    await becomes(() => rows.count(), 2, 'two sessions');
    const statuses = async () => [
      (await second.api('GET', '/attempts')).status,
      (await third.api('GET', '/attempts')).status,
    ];
    assert.deepEqual((await statuses()).sort(), [200, 401], 'exactly one has ended');

    await page.getByRole('button', { name: 'Sign out all other devices' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Sign them out' }).click();
    await page.getByText('Signed out 1 other device.').waitFor();
    await page.getByText('You are not signed in anywhere else.').waitFor();
    assert.deepEqual(await statuses(), [401, 401]);
    assert.equal((await person.api('GET', '/attempts')).status, 200, 'this device stays');
  });

  scenario('study plan: made from the certification page, shown on the dashboard, changed and deleted', async () => {
    const person = await env.account('Plan Maker');
    const { page } = await env.open({ account: person });
    await page.goto('/certifications/AI-200');
    await page.getByRole('link', { name: /Plan your study/ }).click();
    await titled(page, 'Study plan for AI-200');

    // This server sends no mail.
    await page.getByText('Reminders are not available on this site yet.').waitFor();
    assert.equal(await page.getByRole('switch').count(), 0);
    await page.getByRole('button', { name: 'Save plan' }).click();
    await page.getByText('Choose the date of your exam.').waitFor();
    await page.getByLabel('Exam date').fill(inDays(30));
    await page.getByLabel('Questions per day').fill('15');
    await page.getByRole('button', { name: 'Save plan' }).click();
    await page.getByText('Plan saved.').waitFor();
    const [saved] = (await person.api('GET', '/plans')).data;
    assert.deepEqual([saved.targetDate, saved.questionsPerDay, saved.days], [inDays(30), 15, [1, 2, 3, 4, 5]]);

    await page.goto('/dashboard');
    const week = page.getByRole('list', { name: 'AI-200: this week' });
    await becomes(() => week.getByRole('listitem').count(), 7, 'a week');
    await page.getByText(/0 of \d+ questions seen/).waitFor();
    await page.getByRole('link', { name: /^Study now/ }).click();
    await titled(page, 'Your practice session');
    assert.ok(await page.getByRole('radio', { name: /^Study/ }).isChecked());
    assert.equal(await page.getByRole('spinbutton', { name: 'Questions' }).inputValue(), '15');

    await page.goto('/plans/AI-200');
    await page.getByRole('checkbox', { name: 'Saturday' }).check();
    await page.getByLabel('Questions per day').fill('25');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText('Plan saved.').waitFor();
    await page.reload();
    await becomes(() => page.getByLabel('Questions per day').inputValue(), '25', 'the goal after a reload');
    assert.ok(await page.getByRole('checkbox', { name: 'Saturday' }).isChecked());

    // A date can only pass with time, so the answer is changed on its way to the page.
    await page.route('**/api/plans', async (route) => {
      const response = await route.fetch();
      const plans = await response.json();
      await route.fulfill({ response, json: plans.map((plan) => ({ ...plan, targetDate: inDays(-2), daysLeft: -2 })) });
    });
    await page.goto('/dashboard');
    await page.getByRole('link', { name: /^Choose a new date/ }).click();
    await page.getByText('has passed. Choose a new date.', { exact: false }).waitFor();
    assert.equal(await page.getByLabel('Exam date').inputValue(), '');
    await page.unroute('**/api/plans');

    await page.reload();
    await page.getByRole('button', { name: 'Delete plan' }).click();
    await page.getByRole('dialog', { name: 'Delete this plan?' }).getByRole('button', { name: 'Delete plan' }).click();
    await page.getByText('Plan deleted.').waitFor();
    assert.deepEqual((await person.api('GET', '/plans')).data, []);
  });

  scenario('unsubscribe: nothing happens before the click, and the token leaves the address', async ({ allow }) => {
    allow(/status of 400/);
    const { page } = await env.open({ account: null });
    const posted = [];
    page.on('request', (request) => request.url().endsWith('/api/reminders/unsubscribe') && posted.push(request.postDataJSON()));
    await page.goto('/unsubscribe#token=made-up-token');
    const button = page.getByRole('button', { name: 'Stop reminder emails' });
    await button.waitFor();
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(posted.length, 0);
    await button.click();
    await titled(page, 'This link does not work');
    assert.deepEqual(posted, [{ token: 'made-up-token' }]);

    // No mail is sent here, so no real token exists: the server's yes is stood in for.
    await page.route('**/api/reminders/unsubscribe', (route) => route.fulfill({ status: 204 }));
    await page.goto('/unsubscribe#token=another-token');
    await button.click();
    await page.getByText('You will get no more reminder emails.', { exact: false }).waitFor();
  });

  scenario('two-step: set up, asked for in a new session, new codes, and turned off', async ({ allow }) => {
    allow(/status of (401|403)/);
    const { data: me } = await env.api('GET', '/auth/session');
    const { page } = await env.open();
    await page.goto('/admin');
    await page.getByRole('link', { name: 'Set it up on your account page' }).click();
    await titled(page, 'Two-step sign-in');
    await page.getByLabel('Your password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Set up two-step sign-in' }).click();
    await page.getByRole('img', { name: /^QR code/ }).waitFor();
    const key = (await page.getByTestId('two-step-key').innerText()).replace(/\s/g, '');
    assert.match(key, /^[A-Z2-7]{32}$/);

    const code = page.getByLabel('Code', { exact: true });
    const near = [totp(key, -1), totp(key), totp(key, 1)];
    await code.fill(['000000', '111111', '222222', '333333'].find((wrong) => !near.includes(wrong)));
    await page.getByRole('button', { name: 'Turn on' }).click();
    await page.getByText('That code is not right.', { exact: false }).waitFor();
    await code.fill(totp(key));
    await page.getByRole('button', { name: 'Turn on' }).click();

    await titled(page, 'Your recovery codes');
    const list = page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem');
    const codes = await list.allInnerTexts();
    assert.equal(codes.length, 10);
    for (const one of codes) assert.match(one, /^([A-Z2-7]{4}-){3}[A-Z2-7]{4}$/);
    /** As someone copying from paper might type it. */
    const spaced = (one) => one.toLowerCase().replaceAll('-', ' ');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download' }).click();
    const file = await download;
    assert.equal(file.suggestedFilename(), 'championcert-recovery-codes.txt');
    assert.deepEqual((await readFile(await file.path(), 'utf8')).trim().split('\n'), codes);
    const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
    assert.ok(!kept.includes(key) && !kept.includes(codes[0]), 'no secret is stored in the browser');
    await page.getByRole('button', { name: 'I have saved them' }).click();
    await page.getByText('Two-step sign-in is on.').waitFor();

    // A new session is asked for a code, and then shown what it asked for.
    const fresh = await signIn(env.base, me.user.email, PASSWORD);
    assert.equal((await fresh.api('GET', '/admin/summary')).data.error.code, 'TWO_FACTOR_REQUIRED');
    const other = await env.open({ account: fresh });
    await other.page.goto('/admin?tab=log');
    await titled(other.page, 'Confirm it is you');
    // The step used to turn it on is spent; the next one is within the window.
    await other.page.getByLabel('Code', { exact: true }).fill(totp(key, 1));
    await other.page.getByRole('button', { name: 'Confirm' }).click();
    await other.page.getByRole('table', { name: 'Admin log' }).getByText('Two-step sign-in turned on').first().waitFor();
    assert.equal(new URL(other.page.url()).search, '?tab=log');

    // The confirmation running out in the middle of work loses nothing. It lasts 12 hours, so the refusal is stood in for.
    await other.page.goto('/admin');
    const bundle = other.page.getByLabel('Bundle');
    await bundle.fill('{"examCode":"AI-200"}');
    let refused = false;
    await other.page.route('**/api/admin/import**', (route) => {
      const first = !refused;
      refused = true;
      return route.fulfill(
        first
          ? { status: 403, json: { error: { code: 'TWO_FACTOR_REQUIRED', message: 'Enter a code first' } } }
          : { json: { ok: true, added: 0, updated: 0, unchanged: 0, errors: [] } },
      );
    });
    const check = other.page.getByRole('button', { name: 'Check without saving' });
    await check.click();
    const confirmation = other.page.getByRole('dialog', { name: 'Confirm it is you' });
    await confirmation.getByLabel('Code', { exact: true }).fill(spaced(codes[1]));
    await confirmation.getByRole('button', { name: 'Confirm' }).click();
    await confirmation.waitFor({ state: 'hidden' });
    assert.equal(await bundle.inputValue(), '{"examCode":"AI-200"}');
    await check.click();
    await other.page.getByText('Check passed.', { exact: false }).waitFor();

    await page.goto('/account');
    await page.getByRole('button', { name: 'New recovery codes' }).click();
    await code.fill(spaced(codes[0]));
    await page.getByRole('button', { name: 'Make new codes' }).click();
    await titled(page, 'Your recovery codes');
    const next = await list.allInnerTexts();
    assert.notDeepEqual(next, codes);
    await page.getByRole('button', { name: 'I have saved them' }).click();

    await page.getByRole('button', { name: 'Turn off' }).click();
    await code.fill(next[0]);
    await page.getByRole('button', { name: 'Turn off two-step sign-in' }).click();
    await page.getByText('Two-step sign-in is off.').waitFor();
    assert.equal((await fresh.api('GET', '/admin/summary')).status, 200);
  });
}
