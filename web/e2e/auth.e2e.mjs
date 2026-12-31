/** Accounts: guards, both forms, a session that ends mid-exam, and two people who must not meet. */
import assert from 'node:assert/strict';
import { PASSWORD } from './harness.mjs';
import { config, expectSaved, goTo, questionCard, savedItem, canonical } from './helpers.mjs';

const title = (page, name) => page.getByRole('heading', { level: 1, name });
const field = (page, label) => page.getByLabel(label, { exact: true });
const navigation = (page) => page.getByRole('navigation', { name: 'Main' });
const option = (page, index) => questionCard(page).locator('label.option').nth(index);
const picked = (question, index) => ({ type: 'choice', optionIds: [question.options[index].id] });

async function signIn(page, email, password = PASSWORD) {
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

export default function auth(scenario, env) {
  scenario('signed out: guard, sign-up, no admin access, sign-out and sign-in again', async ({ allow }) => {
    allow(/status of 401/);
    const { page } = await env.open({ account: null });
    await page.goto('/history');
    await page.waitForURL(/\/login\?next=%2Fhistory$/);
    await title(page, 'Sign in').waitFor();
    assert.equal(await page.getByRole('link', { name: 'Continue with Google' }).count(), 0, 'Google is not configured');
    assert.equal(await navigation(page).getByRole('link', { name: 'Dashboard' }).count(), 0);

    await page.getByRole('main').getByRole('link', { name: 'Create an account' }).click();
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByText('Enter your name.').waitFor();
    await field(page, 'Name').fill('Grace Hopper');
    await field(page, 'Email').fill('grace@example.test');
    await field(page, 'Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await title(page, 'History').waitFor();
    await navigation(page).getByText('Grace Hopper').waitFor();
    assert.equal(await navigation(page).getByRole('link', { name: 'Question bank' }).count(), 0);
    await page.goto('/admin');
    await title(page, 'No access').waitFor();

    await navigation(page).getByRole('button', { name: 'Sign out' }).click();
    await title(page, 'Sign in').waitFor();
    assert.equal(new URL(page.url()).search, '');
    await signIn(page, 'grace@example.test', 'not the password');
    await page.getByRole('alert').getByText('do not match', { exact: false }).waitFor();
    await signIn(page, 'grace@example.test');
    await title(page, 'Dashboard').waitFor();
  });

  scenario('blocked cookies: signing up says why it cannot keep you signed in', async () => {
    const { page } = await env.openBlocked();
    await page.goto('/signup');
    await field(page, 'Name').fill('No Cookies');
    await field(page, 'Email').fill('no.cookies@example.test');
    await field(page, 'Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByRole('alert').getByText('blocking cookies', { exact: false }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/signup');
  });

  scenario('a session lost mid-exam keeps the answer; another account finds nothing of it', async ({ allow }) => {
    allow(/status of (401|404)/);
    const first = await env.account('First Person');
    const second = await env.account('Second Person');
    const session = (await first.api('POST', '/attempts', config('AI-200', { objectiveIds: ['ai-200-d1-o1'], questionCount: 150 }))).data;
    const singles = session.questions.map((q, i) => ({ q, number: i + 1 })).filter(({ q }) => q.type === 'single');
    const [one, two] = singles;
    const stored = (page) => page.evaluate(() => Object.keys(localStorage).filter((key) => /^azp:(unsaved|pos):/.test(key)));

    // The server keeps them apart.
    assert.equal((await fetch(`${env.base}/api/attempts`)).status, 401);
    assert.equal((await second.api('GET', `/attempts/${session.id}`)).status, 404);
    const change = { answer: picked(one.q, 1), flagged: false };
    assert.equal((await second.api('PUT', `/attempts/${session.id}/items/${one.q.id}`, change)).status, 404);
    assert.deepEqual((await second.api('GET', '/attempts')).data, []);
    assert.equal((await second.api('GET', '/admin/summary')).status, 403);

    const { page, context } = await env.open({ account: first });
    await page.goto(`/exam/${session.id}`);
    await goTo(page, one.number);
    await context.clearCookies();
    await option(page, 0).click();
    await page.getByText('Your session ended', { exact: false }).waitFor();
    assert.ok((await stored(page)).includes(`azp:unsaved:${session.id}`));
    await signIn(page, first.email);
    await goTo(page, one.number);
    assert.ok(await option(page, 0).locator('input').isChecked());
    await expectSaved(first.api, session.id, one.q.id, picked(one.q, 0));

    // Then someone else signs in to the same browser.
    await goTo(page, two.number);
    await context.clearCookies();
    await option(page, 0).click();
    await page.getByText('Your session ended', { exact: false }).waitFor();
    await signIn(page, second.email);
    await page.getByRole('heading', { name: 'This exam no longer exists' }).waitFor();
    assert.deepEqual(await stored(page), []);
    await page.goto('/dashboard');
    await page.getByRole('heading', { name: 'No attempts yet' }).waitFor();
    assert.equal(canonical((await savedItem(first.api, session.id, two.q.id)).answer), 'null');
  });

  scenario('the account page changes the password; the old one is then refused', async ({ allow }) => {
    allow(/status of 401/);
    const person = await env.account('Password Changer');
    const next = 'another e2e passphrase';
    const { page, context } = await env.open({ account: person });
    await page.goto('/dashboard');
    await navigation(page).getByRole('link', { name: 'Account' }).click();
    await title(page, 'Account').waitFor();
    const other = await context.newPage();
    await other.goto('/history');
    await title(other, 'History').waitFor();

    await field(page, 'Current password').fill('not the password');
    await field(page, 'New password').fill(next);
    await page.getByRole('button', { name: 'Change password' }).click();
    await page.getByText('That is not your current password.').waitFor();
    assert.equal(new URL(page.url()).pathname, '/account');

    await field(page, 'Current password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Change password' }).click();
    await page.getByText('Your password was changed.', { exact: false }).waitFor();
    assert.equal(await field(page, 'Current password').inputValue(), '');

    // This tab and the other one of the same browser stay signed in; the old session does not.
    await page.reload();
    await title(page, 'Account').waitFor();
    await other.reload();
    await title(other, 'History').waitFor();
    assert.equal((await person.api('GET', '/attempts')).status, 401);

    await navigation(page).getByRole('button', { name: 'Sign out' }).click();
    await title(page, 'Sign in').waitFor();
    await signIn(page, person.email);
    await page.getByRole('alert').getByText('do not match', { exact: false }).waitFor();
    await signIn(page, person.email, next);
    await title(page, 'Dashboard').waitFor();
  });

  scenario('with emails off: nothing is offered by mail, and a link leads to a page that says so', async () => {
    const { page } = await env.open({ account: null });
    await page.goto('/login');
    await title(page, 'Sign in').waitFor();
    assert.equal(await page.getByRole('link', { name: 'Forgot your password?' }).count(), 0);

    for (const path of ['/reset-password', '/reset-password#token=made-up', '/verify-email#token=made-up']) {
      await page.goto('/certifications');
      await page.goto(path);
      await title(page, 'This link does not work').waitFor();
      await page.waitForURL((url) => url.hash === '');
      assert.equal(await page.getByRole('link', { name: 'Send a new link' }).count(), 0, path);
    }

    const signedIn = await env.open({ account: await env.account('Not Verified') });
    await signedIn.page.goto('/dashboard');
    await title(signedIn.page, 'Dashboard').waitFor();
    assert.equal(await signedIn.page.getByRole('button', { name: 'Send the email again' }).count(), 0);
  });

  scenario('signing out in one tab signs out the other', async ({ allow }) => {
    allow(/status of 401/);
    const person = await env.account('Two Tabs');
    const { page, context } = await env.open({ account: person });
    await page.goto('/history');
    await title(page, 'History').waitFor();
    const other = await context.newPage();
    await other.goto('/dashboard');
    await navigation(other).getByRole('button', { name: 'Sign out' }).click();
    await title(other, 'Sign in').waitFor();
    await title(page, 'Sign in').waitFor();
  });
}
