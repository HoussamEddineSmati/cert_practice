import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check, { timeout = 10_000, message = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${message}`);
    await sleep(100);
  }
}

/** assert.equal for what the page may take a frame or two to show. */
export async function becomes(read, expected, message) {
  let actual;
  const matches = async () => {
    actual = await read();
    return actual === expected;
  };
  await until(matches, { message }).catch(() => assert.equal(actual, expected, message));
}

/**
 * The exams with no question to practise, as the server reports them now. The content changes, and
 * a scenario may import into one of these, so none is named in the tests.
 */
export async function emptyExams(api) {
  const { data } = await api('GET', '/certifications');
  const codes = data.filter((c) => c.eligibleQuestions === 0).map((c) => c.examCode);
  assert.ok(codes.length, 'these scenarios need an exam with no questions');
  return codes;
}

export const attemptIdOf = (page) => /\/exam\/([^/?#]+)/.exec(page.url())?.[1];

/** The exam has arrived in the page, so the test may change it behind its back. */
export const loaded = (page) => page.getByRole('button', { name: 'Question list' }).waitFor();

/** A second sign-in of an account: its own cookie, and `api` speaking with it. */
export async function signIn(base, email, password) {
  const send = async (cookie, method, route, body) => {
    const response = await fetch(`${base}/api${route}`, {
      method,
      headers: {
        ...(cookie && { Cookie: `${cookie.name}=${cookie.value}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = response.status === 204 ? undefined : await response.json();
    return { status: response.status, data, setCookie: response.headers.getSetCookie() };
  };
  const { status, data, setCookie } = await send(null, 'POST', '/auth/login', { email, password });
  assert.equal(status, 200, `signing in ${email}: ${JSON.stringify(data)}`);
  const [, name, value] = /^([^=]+)=([^;]+)/.exec(setCookie[0]);
  const cookie = { name, value };
  return { cookie, api: (method, route, body) => send(cookie, method, route, body) };
}

/** What an authenticator app shows for a base32 key (RFC 6238), `ahead` 30-second steps from now. */
export function totp(key, ahead = 0) {
  const bits = [...key.replace(/\s/g, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const secret = Buffer.from(bits.match(/.{8}/g).map((byte) => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + ahead));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const number = mac.readUInt32BE(mac.at(-1) & 15) & 0x7fffffff;
  return String(number % 1_000_000).padStart(6, '0');
}

/** A date `days` from now, as a date input takes it. */
export const inDays = (days) => new Date(Date.now() + days * 86_400_000).toLocaleDateString('en-CA');

export function config(examCode, overrides = {}) {
  return {
    examCode,
    mode: 'custom',
    domainIds: [],
    objectiveIds: [],
    difficulties: [],
    questionCount: 10,
    timeLimitMinutes: null,
    shuffleQuestions: false,
    shuffleOptions: true,
    ...overrides,
  };
}

/** Answer keys come from the admin API. Matching and ordering ids differ per attempt, so map by text. */
export async function correctAnswer(api, question) {
  const { data } = await api('GET', `/admin/questions/${question.id}`);
  const bank = data.question;
  const textIn = (list, id) => list.find((o) => o.id === id).text;
  const idFor = (list, text) => {
    const found = list.find((o) => o.text === text);
    assert.ok(found, `"${text}" is not offered by ${question.id}`);
    return found.id;
  };
  if (bank.key.type === 'choice') {
    return { type: 'choice', optionIds: bank.key.optionIds.map((id) => idFor(question.options, textIn(bank.options, id))) };
  }
  if (bank.key.type === 'ordering') {
    return { type: 'ordering', order: bank.key.order.map((id) => idFor(question.options, textIn(bank.options, id))) };
  }
  const pairs = Object.entries(bank.key.pairs).map(([promptId, optionId]) => [
    idFor(question.prompts, textIn(bank.prompts, promptId)),
    idFor(question.options, textIn(bank.options, optionId)),
  ]);
  return { type: 'matching', pairs: Object.fromEntries(pairs) };
}

/** A complete answer that is not the key. */
export function wrongAnswer(question, right) {
  if (right.type === 'choice') {
    const others = question.options.filter((o) => !right.optionIds.includes(o.id)).map((o) => o.id);
    return { type: 'choice', optionIds: [...others, ...right.optionIds].slice(0, right.optionIds.length) };
  }
  if (right.type === 'ordering') return { type: 'ordering', order: [...right.order].reverse() };
  const [promptId] = Object.keys(right.pairs);
  const other = question.options.find((o) => o.id !== right.pairs[promptId]).id;
  return { type: 'matching', pairs: { ...right.pairs, [promptId]: other } };
}

export const canonical = (answer) => {
  if (!answer) return 'null';
  if (answer.type === 'choice') return JSON.stringify([...answer.optionIds].sort());
  if (answer.type === 'matching') return JSON.stringify(Object.entries(answer.pairs).sort());
  return JSON.stringify(answer.order);
};

export async function savedItem(api, attemptId, questionId) {
  const { data } = await api('GET', `/attempts/${attemptId}`);
  return data.items.find((i) => i.questionId === questionId);
}

export async function expectSaved(api, attemptId, questionId, answer) {
  await until(async () => canonical((await savedItem(api, attemptId, questionId)).answer) === canonical(answer), {
    message: `${questionId} saved as ${canonical(answer)}`,
  });
}

export const questionCard = (page) => page.locator('article.exam-question');
export const heading = (page, number) => page.getByRole('heading', { level: 1, name: new RegExp(`^Question ${number} of `) });

export async function goTo(page, number) {
  await page.getByRole('button', { name: 'Question list' }).click();
  await page.getByRole('dialog').getByRole('button', { name: new RegExp(`^Question ${number}, `) }).click();
  await heading(page, number).waitFor();
}

/**
 * Reach an element with the Tab key alone, backwards if it is behind the focus: headless Firefox does
 * not wrap round from the end of the page.
 */
export async function tabTo(page, locator) {
  const target = await locator.elementHandle();
  for (let presses = 0; presses < 200; presses++) {
    const where = await target.evaluate((node) => {
      if (node === document.activeElement) return 'there';
      return node.compareDocumentPosition(document.activeElement) & Node.DOCUMENT_POSITION_FOLLOWING ? 'behind' : 'ahead';
    });
    if (where === 'there') return;
    await page.keyboard.press(where === 'behind' ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`Tab never reached ${locator}`);
}

export async function clickAnswer(page, question, answer) {
  const card = questionCard(page);
  if (answer.type === 'choice') {
    for (const id of answer.optionIds) await card.locator('label.option', { has: page.locator(`input[value="${id}"]`) }).click();
  } else if (answer.type === 'matching') {
    // Drag each value onto its item.
    for (const [promptId, optionId] of Object.entries(answer.pairs)) {
      const index = question.options.findIndex((o) => o.id === optionId);
      const row = card.locator('.match-row', { has: page.locator(`[id="${question.id}-${promptId}"]`) });
      await card.locator('.chip').nth(index).dragTo(row);
    }
  } else {
    // The first item is dragged, the rest use the Add buttons.
    const [first, ...rest] = answer.order;
    const add = (id) => card.locator(`[data-focus="add-${id}"]`);
    await card.locator('.order-source li', { has: page.locator(`[data-focus="add-${first}"]`) }).dragTo(card.locator('.order-answer'));
    await card.locator(`[data-focus="remove-${first}"]`).waitFor();
    for (const id of rest) await add(id).click();
  }
}

export async function typeAnswer(page, question, answer) {
  const card = questionCard(page);
  await heading(page, '\\d+').focus();
  if (answer.type === 'choice') {
    if (question.type === 'multiple') {
      for (const id of answer.optionIds) {
        await tabTo(page, card.locator(`input[value="${id}"]`));
        await page.keyboard.press('Space');
      }
    } else {
      // Tab enters a radio group once; the arrows move within it.
      const target = card.locator(`input[value="${answer.optionIds[0]}"]`);
      await tabTo(page, card.locator('input[type="radio"]').first());
      for (let presses = 0; presses < question.options.length && !(await target.isChecked()); presses++) {
        await page.keyboard.press(presses === 0 && answer.optionIds[0] === question.options[0].id ? 'Space' : 'ArrowDown');
      }
      assert.ok(await target.isChecked(), 'the radio was checked from the keyboard');
    }
  } else if (answer.type === 'matching') {
    for (const [promptId, optionId] of Object.entries(answer.pairs)) {
      const select = card.locator(`[id="${question.id}-${promptId}"]`);
      await tabTo(page, select);
      await page.keyboard.press('Home');
      for (let presses = 0; presses < question.options.length && (await select.inputValue()) !== optionId; presses++) {
        await page.keyboard.press('ArrowDown');
      }
      assert.equal(await select.inputValue(), optionId);
    }
  } else {
    // Add the last two the wrong way round, then put them right with the move button.
    const order = [...answer.order];
    const swapped = [...order.slice(0, -2), order.at(-1), order.at(-2)];
    for (const [index, id] of swapped.entries()) {
      // Focus moves on to the next Add button by itself; Tab only when it is not the one wanted.
      await tabTo(page, card.locator(`[data-focus="add-${id}"]`));
      await page.keyboard.press('Enter');
      await card.locator('.order-answer li').nth(index).waitFor();
    }
    await tabTo(page, card.locator(`[data-focus="up-${order.at(-2)}"]`));
    await page.keyboard.press('Enter');
  }
}

/** Anything, text included, that sticks out of the viewport sideways without a scroller of its own. */
export async function overflow(page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const outside = (r) => r.width > 0 && r.height > 0 && (r.right > width + 1 || r.left < -1);
    const excused = (element) => {
      for (let node = element; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.visibility === 'hidden' || style.clipPath === 'inset(50%)' || node.classList.contains('skip-link')) return true;
        if (node !== element && style.overflowX !== 'visible' && !outside(node.getBoundingClientRect())) return true;
      }
      return false;
    };
    const found = [];
    for (const element of document.querySelectorAll('body *')) {
      const rects = [element.getBoundingClientRect()];
      for (const child of element.childNodes) {
        if (child.nodeType !== Node.TEXT_NODE || !child.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(child);
        rects.push(...range.getClientRects());
      }
      const rect = rects.find(outside);
      // A select's options are drawn by the browser.
      if (rect && element.tagName !== 'OPTION' && !excused(element)) {
        found.push(`${element.tagName}.${element.className} ${Math.round(rect.left)}..${Math.round(rect.right)} of ${width}`);
      }
    }
    if (document.documentElement.scrollWidth > width) found.push(`page scrolls to ${document.documentElement.scrollWidth}`);
    return found.slice(0, 6);
  });
}

export async function expectNoOverflow(page, where) {
  assert.deepEqual(await overflow(page), [], `horizontal overflow on ${where}`);
}

/** WCAG contrast of an element's text against the backgrounds stacked behind it. */
export async function contrast(locator) {
  return locator.evaluate((element) => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (colour) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = colour;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const layers = [];
    for (let node = element; node; node = node.parentElement) layers.unshift(rgba(getComputedStyle(node).backgroundColor));
    const behind = layers.reduce(
      (under, [r, g, b, a]) => [r * a + under[0] * (1 - a), g * a + under[1] * (1 - a), b * a + under[2] * (1 - a)],
      [255, 255, 255],
    );
    const luminance = (channels) => {
      const [r, g, b] = channels.slice(0, 3).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [light, dark] = [luminance(rgba(getComputedStyle(element).color)), luminance(behind)].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
  });
}
