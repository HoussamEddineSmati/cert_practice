/**
 * The main journey by touch on an emulated phone: a small iPhone (320 px) in the WebKit run and an
 * Android phone in the Chrome run. Every stop is checked for sideways scrolling, controls under
 * 24 by 24 px, fields that would make iOS zoom, covered controls and clipped text.
 *
 * Emulation only: no real phone, no on-screen keyboard, no native picker and no dragging by finger
 * (matching and ordering are done with their selects and buttons). `PHONE_SHOTS=<folder>` keeps a
 * picture of every stop.
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { devices } from 'playwright-core';
import { PASSWORD } from './harness.mjs';
import { correctAnswer, expectSaved, heading, inDays, overflow, questionCard, signIn, sleep, totp } from './helpers.mjs';

const PHONES = { chrome: 'Pixel 7', webkit: 'iPhone SE' };
const SHOTS = process.env.PHONE_SHOTS;

/** What is wrong with the page as it stands. With a dialog or the menu open, only that is asked: it lies over the page. */
const problems = (page) =>
  page.evaluate(() => {
    const found = [];
    const root =
      document.querySelector('dialog[open]') ?? (document.querySelector('.nav-links.is-open') ? document.querySelector('.nav') : document.body);
    const name = (node) =>
      `${node.tagName.toLowerCase()}.${node.getAttribute('class') ?? ''} "${(node.getAttribute('aria-label') ?? node.textContent ?? '').trim().slice(0, 30)}"`;
    const shown = (node) =>
      node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !node.closest('.sr-only, .skip-link');
    /** A link among the words of a sentence, which WCAG 2.5.8 leaves at the size of its text. */
    const inline = (node) =>
      node.tagName === 'A' &&
      getComputedStyle(node).display === 'inline' &&
      [...node.parentElement.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent.trim().length > 1);

    for (const field of root.querySelectorAll('input:not([type=checkbox], [type=radio], [type=hidden]), select, textarea')) {
      const size = parseFloat(getComputedStyle(field).fontSize);
      if (shown(field) && size < 16) found.push(`iOS would zoom into ${name(field)}: ${size}px`);
    }

    const controls = [...root.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=tab]')]
      .filter((node) => shown(node) && !node.disabled)
      // A tick box or radio is pressed through its label.
      .map((node) => (node.matches('[type=checkbox], [type=radio]') ? (node.closest('label') ?? node) : node));
    for (const control of controls) {
      const box = control.getBoundingClientRect();
      if (!inline(control) && (box.width < 23.5 || box.height < 23.5)) {
        found.push(`small target ${name(control)}: ${box.width.toFixed(0)}x${box.height.toFixed(0)}`);
      }
      if (inline(control)) continue;
      control.scrollIntoView({ block: 'center', inline: 'nearest' });
      const at = control.getBoundingClientRect();
      const top = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
      if (top && !control.contains(top) && !top.closest('label')?.contains(control)) found.push(`${name(control)} is under ${name(top)}`);
    }

    for (const node of root.querySelectorAll('*')) {
      if (!shown(node) || node.closest('select, textarea, input, svg, .mock, progress')) continue;
      const style = getComputedStyle(node);
      const words = [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent.trim());
      const cut =
        (style.overflowX !== 'visible' && style.overflowX !== 'auto' && style.overflowX !== 'scroll' && node.scrollWidth > node.clientWidth + 1) ||
        (style.overflowY !== 'visible' && style.overflowY !== 'auto' && style.overflowY !== 'scroll' && node.scrollHeight > node.clientHeight + 1);
      // A name too long for the menu ends in an ellipsis, on purpose.
      if (words && cut && style.textOverflow !== 'ellipsis') found.push(`clipped: ${name(node)}`);
    }
    window.scrollTo(0, 0);
    return [...new Set(found)].slice(0, 12);
  });

export default function phone(scenario, env) {
  scenario('phone: from the landing page to a reviewed exam and the account, by touch', async ({ allow, skip, note }) => {
    // WebKit's screenshot adds a style element, which the Content-Security-Policy rightly refuses.
    if (SHOTS) allow(/Refused to apply a stylesheet/);
    const model = PHONES[env.engine];
    if (!model) return skip('the phone journey: Playwright cannot emulate a phone in Firefox (it has no isMobile)');
    note(`emulating ${model} at ${devices[model].viewport.width} px`);

    const { page } = await env.open({ account: null, ...devices[model] });
    const wrong = [];
    let stop = 0;
    const check = async (where) => {
      await page.evaluate(() => document.fonts.ready);
      await sleep(150);
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, `${env.engine}-${String(++stop).padStart(2, '0')}-${where.replace(/\W+/g, '-')}.png`) });
      }
      wrong.push(...[...(await overflow(page)), ...(await problems(page))].map((line) => `${where}: ${line}`));
    };
    const button = (name) => page.getByRole('button', { name, exact: true });
    const link = (name) => page.getByRole('link', { name, exact: true });
    const title = (name) => page.getByRole('heading', { name }).first().waitFor();
    const menu = async (name) => {
      await button('Menu').tap();
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).tap();
    };

    assert.ok(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'the page sees a touch screen');
    await page.goto('/');
    await page.locator('.hero-chips a').first().waitFor();
    await check('landing');
    // One row for the header, the theme button included, at the narrowest width.
    for (const width of [320, devices[model].viewport.width]) {
      await page.setViewportSize({ width, height: devices[model].viewport.height });
      const boxes = await Promise.all(
        [page.locator('.wordmark'), button('Menu'), page.getByRole('button', { name: /^Switch to/ })].map((part) => part.boundingBox()),
      );
      const middles = boxes.map((box) => box.y + box.height / 2);
      assert.ok(Math.max(...middles) - Math.min(...middles) < 4, `the header is one row at ${width}: ${middles}`);
      assert.ok(boxes.at(-1).x + boxes.at(-1).width <= width, `the theme button fits at ${width}`);
    }
    await button('Menu').tap();
    await check('menu, signed out');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Exams Library' }).tap();
    await page.locator('.cert').first().waitFor();
    await check('exam list');

    await page.locator('.cert a.sample-link[href="/sample/AI-200"]').tap();
    await title(/^Question 1 of /);
    const sample = await (await fetch(`${env.base}/api/sample/AI-200`)).json();
    for (const [index, question] of sample.questions.entries()) {
      await title(`Question ${index + 1} of ${sample.questions.length}`);
      await check(`sample question ${index + 1}`);
      for (const id of question.key.optionIds) await page.locator('label.option', { has: page.locator(`input[value="${id}"]`) }).tap();
      await button('Check answer').tap();
      await page.locator('.verdict').waitFor();
      await check(`sample feedback ${index + 1}`);
      await button(index === sample.questions.length - 1 ? 'See your score' : 'Next question').tap();
    }
    await title(/^You got /);
    await check('sample score');

    await page.getByRole('main').getByRole('link', { name: 'Create a free account' }).tap();
    await title('Create an account');
    await check('sign up');
    const email = `phone.${env.engine}@example.test`;
    await page.getByLabel('Name', { exact: true }).fill('Phone Visitor With A Rather Long Name');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button('Create account').tap();
    await title('Your practice session');
    await check('session setup');

    await page.getByRole('radio', { name: /Custom session/ }).tap();
    const detail = (await env.api('GET', '/certifications/AI-200')).data;
    const details = page.locator('.domain-picker details').first();
    if (!(await details.evaluate((node) => node.open))) await details.locator('summary').tap();
    for (const objective of detail.domains[0].objectives) await page.getByRole('checkbox', { name: objective.name }).tap();
    await page.getByRole('spinbutton', { name: 'Questions' }).fill('150');
    await check('custom session');
    await button('Start exam').tap();
    await page.waitForURL(/\/exam\//);
    await page.getByRole('button', { name: 'Question list' }).waitFor();
    const id = /\/exam\/([^/?#]+)/.exec(page.url())[1];
    // Read through the visitor's own session.
    const session = await page.evaluate((attempt) => fetch(`/api/attempts/${attempt}`).then((r) => r.json()), id);
    const saved = (method, route) => page.evaluate((to) => fetch(`/api${to}`).then(async (r) => ({ data: await r.json() })), route);

    const jump = async (number) => {
      await button('Question list').tap();
      await page.getByRole('dialog').getByRole('button', { name: new RegExp(`^Question ${number}, `) }).tap();
      await heading(page, number).waitFor();
    };
    const card = questionCard(page);
    for (const type of ['single', 'multiple', 'true-false', 'yes-no', 'matching', 'ordering']) {
      const index = session.questions.findIndex((q) => q.type === type);
      const question = session.questions[index];
      const answer = await correctAnswer(env.api, question);
      await jump(index + 1);
      if (answer.type === 'choice') {
        for (const option of answer.optionIds) await card.locator('label.option', { has: page.locator(`input[value="${option}"]`) }).tap();
      } else if (answer.type === 'matching') {
        for (const [prompt, option] of Object.entries(answer.pairs)) {
          const select = card.locator(`[id="${question.id}-${prompt}"]`);
          await select.tap();
          await select.selectOption(option);
        }
      } else {
        // The last two the wrong way round, then put right with a move button.
        const order = [...answer.order.slice(0, -2), answer.order.at(-1), answer.order.at(-2)];
        for (const [at, item] of order.entries()) {
          await card.locator(`[data-focus="add-${item}"]`).tap();
          await card.locator('.order-answer li').nth(at).waitFor();
        }
        await card.locator(`[data-focus="up-${answer.order.at(-2)}"]`).tap();
      }
      await expectSaved(saved, id, question.id, answer);
      await check(`exam ${type}`);
    }
    await button('Mark for Review').tap();
    for (const [name, opener] of [['question list', 'Question list'], ['submit', 'Finish exam'], ['leave', 'Exit']]) {
      await button(opener).tap();
      await page.getByRole('dialog').waitFor();
      await check(`${name} dialog`);
      await button('Close dialog').tap();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
    }
    await button('Finish exam').tap();
    await button('Submit exam').tap();
    await title('Your score');
    await check('result');
    await page.getByRole('link', { name: 'Review every question' }).tap();
    await title('Review your answers');
    await page.locator('.review-card').first().waitFor();
    await check('review');

    await menu('Dashboard');
    await page.getByRole('heading', { level: 1, name: 'Dashboard' }).waitFor();
    await sleep(300);
    await check('dashboard');
    await menu('History');
    await page.getByRole('heading', { level: 1, name: 'History' }).waitFor();
    await page.locator('table').first().waitFor();
    await check('history');
    await menu('Account');
    await page.locator('.account-details').waitFor();
    await check('account');
    await button('Menu').tap();
    await check('menu, signed in');
    await button('Sign out').tap();
    await title('Sign in');
    await check('sign in');
    await link('Create an account').waitFor();

    // A full exam holds a case study, which is laid out its own way on a phone.
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button('Sign in').tap();
    await title('Dashboard');
    await page.goto('/certifications/AI-200');
    await button('Start exam').tap();
    await page.waitForURL(/\/exam\//);
    await page.getByRole('button', { name: 'Question list' }).waitFor();
    const full = await page.evaluate((attempt) => fetch(`/api/attempts/${attempt}`).then((r) => r.json()), /\/exam\/([^/?#]+)/.exec(page.url())[1]);
    const study = full.groups.find((g) => g.kind === 'case-study');
    await jump(full.questions.findIndex((q) => q.groupId === study.id) + 1);
    await check('case study');
    await page.getByRole('tab').nth(1).tap();
    await check('case study, second tab');
    await button('Hide case study').tap();
    await check('case study hidden');

    await page.goto('/certifications/AI-200?mode=custom&study=1&count=5');
    await title('Your practice session');
    await check('study setup');
    await button('Start studying').tap();
    await page.waitForURL(/\/exam\//);
    await page.getByRole('button', { name: 'Question list' }).waitFor();
    const studied = await page.evaluate((attempt) => fetch(`/api/attempts/${attempt}`).then((r) => r.json()), /\/exam\/([^/?#]+)/.exec(page.url())[1]);
    const [first] = studied.questions;
    await button('Check answer').tap();
    await page.getByRole('alert').waitFor();
    await check('study, nothing chosen');
    const right = await correctAnswer(env.api, first);
    if (right.type === 'choice') {
      for (const id of right.optionIds) await card.locator('label.option', { has: page.locator(`input[value="${id}"]`) }).tap();
    } else if (right.type === 'matching') {
      for (const [prompt, option] of Object.entries(right.pairs)) await card.locator(`[id="${first.id}-${prompt}"]`).selectOption(option);
    } else {
      for (const [at, item] of right.order.entries()) {
        await card.locator(`[data-focus="add-${item}"]`).tap();
        await card.locator('.order-answer li').nth(at).waitFor();
      }
    }
    await button('Check answer').tap();
    await page.locator('.verdict').waitFor();
    await check('study, checked');
    await button('Finish studying').tap();
    await page.getByRole('dialog').waitFor();
    await check('finish studying dialog');
    await button('Finish and see results').tap();
    await title('Your score');
    await check('study result');

    await page.goto('/plans/AI-200');
    await title('Study plan for AI-200');
    await page.getByRole('button', { name: 'Save plan' }).waitFor();
    await check('plan');
    await page.getByLabel('Exam date').fill(inDays(30));
    await button('Save plan').tap();
    await page.getByText('Plan saved.').waitFor();
    await check('plan saved');
    await page.goto('/dashboard');
    await page.locator('.week').waitFor();
    await check('dashboard with a plan');
    await page.goto('/unsubscribe#token=made-up');
    await title('Reminder emails');
    await check('unsubscribe');

    // The owner's pages: two-step setup, its codes at the narrowest width, and the log.
    const { data: me } = await env.api('GET', '/auth/session');
    const owner = await env.open({ ...devices[model] });
    const audit = async (target, where) => {
      await target.evaluate(() => document.fonts.ready);
      await sleep(150);
      wrong.push(...[...(await overflow(target)), ...(await problems(target))].map((line) => `${where}: ${line}`));
    };
    for (const [where, address, ready] of [
      ['two-step setup', '/account', 'Two-step sign-in'],
      ['admin log', '/admin?tab=log', 'Admin log'],
    ]) {
      await owner.page.goto(address);
      await owner.page.getByRole('heading', { name: ready }).first().waitFor();
      if (where === 'two-step setup') {
        await owner.page.getByLabel('Your password', { exact: true }).fill(PASSWORD);
        await owner.page.getByRole('button', { name: 'Set up two-step sign-in' }).tap();
        await owner.page.getByRole('img', { name: /^QR code/ }).waitFor();
      } else await owner.page.locator('table.log').or(owner.page.getByRole('heading', { name: 'Nothing logged' })).waitFor();
      await audit(owner.page, where);
      if (where === 'two-step setup') await twoStep(owner.page);
    }

    async function twoStep(account) {
      const narrow = { width: 320, height: devices[model].viewport.height };
      await account.setViewportSize(narrow);
      await account.getByLabel('Code', { exact: true }).fill(totp(await account.getByTestId('two-step-key').innerText()));
      await account.getByRole('button', { name: 'Turn on' }).tap();
      await account.getByRole('heading', { name: 'Your recovery codes' }).waitFor();
      await audit(account, 'recovery codes');
      const list = account.getByRole('list', { name: 'Recovery codes' });
      const codes = await list.getByRole('listitem').allInnerTexts();
      const lines = await list.locator('code').evaluateAll((all) => all.map((node) => node.getClientRects().length));
      assert.deepEqual(lines, codes.map(() => 1), 'no recovery code is broken over two lines');
      await account.getByRole('button', { name: 'I have saved them' }).tap();

      const fresh = await env.open({ account: await signIn(env.base, me.user.email, PASSWORD), ...devices[model] });
      await fresh.page.setViewportSize(narrow);
      await fresh.page.goto('/admin');
      const code = fresh.page.getByLabel('Code', { exact: true });
      await code.fill(codes[0].replaceAll('-', ' '));
      await audit(fresh.page, 'two-step confirm');
      assert.ok(await code.evaluate((node) => node.scrollWidth <= node.clientWidth), 'a typed recovery code is seen whole');
      await fresh.page.getByRole('button', { name: 'Confirm' }).tap();
      await fresh.page.getByRole('heading', { level: 1, name: 'Question bank' }).waitFor();

      // Left off again for the scenarios that follow.
      await account.getByRole('button', { name: 'Turn off' }).tap();
      await account.getByLabel('Code', { exact: true }).fill(codes[1]);
      await account.getByRole('button', { name: 'Turn off two-step sign-in' }).tap();
      await account.getByText('Two-step sign-in is off.').waitFor();
    }

    assert.deepEqual(wrong, []);
  }, { timeout: 300_000 });
}
