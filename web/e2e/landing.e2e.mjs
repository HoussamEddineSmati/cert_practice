/** The landing page and the site header: widths, the example picture, section links and hover colours. */
import assert from 'node:assert/strict';
import { becomes, contrast, expectNoOverflow } from './helpers.mjs';

const WIDTHS = [360, 390, 768, 1024, 1153, 1280, 1440, 1920];

/** Text or controls of the picture, or its caption, under a floating card, and cards lying on each other. */
const covered = (page) =>
  page.evaluate(() => {
    const meet = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    const textRects = (root) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const found = [];
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(walker.currentNode);
        for (const rect of range.getClientRects()) found.push({ rect, text: walker.currentNode.textContent.trim() });
      }
      return found;
    };
    const under = [...textRects(document.querySelector('.mock')), ...textRects(document.querySelector('.exam-figure figcaption'))];
    // The drawn buttons and answers count as whole boxes: a clipped edge looks broken with its words clear.
    for (const node of document.querySelectorAll('.mock-question, .mock-option, .mock-button')) {
      under.push({ rect: node.getBoundingClientRect(), text: node.textContent.trim() });
    }
    const floats = [...document.querySelectorAll('.float')];
    const found = [];
    // The caption keeps clear air under the cards, not merely no contact: they cast a shadow.
    const caption = document.querySelector('.exam-figure figcaption').getBoundingClientRect();
    const lowest = Math.max(...floats.map((float) => float.getBoundingClientRect().bottom));
    if (caption.top - lowest < 16) found.push(`only ${(caption.top - lowest).toFixed(1)}px above the caption`);
    floats.forEach((float, index) => {
      const box = float.getBoundingClientRect();
      for (const { rect, text } of under) if (meet(box, rect)) found.push(`${float.classList[1]} covers "${text}"`);
      for (const other of floats.slice(index + 1)) {
        if (meet(box, other.getBoundingClientRect())) found.push(`${float.classList[1]} covers ${other.classList[1]}`);
      }
      // Its own words must stay inside it.
      for (const { rect, text } of textRects(float)) {
        if (rect.left < box.left - 1 || rect.right > box.right + 1 || rect.bottom > box.bottom + 1) {
          found.push(`"${text}" spills out of ${float.classList[1]}`);
        }
      }
    });
    return found;
  });

export default function landing(scenario, env) {
  scenario('landing: no overflow and nothing covered from 360 to 1920 px, signed in and out', async () => {
    const catalog = (await env.api('GET', '/certifications')).data;
    const ready = catalog.filter((c) => c.eligibleQuestions > 0);
    const total = ready.reduce((sum, c) => sum + c.eligibleQuestions, 0);
    for (const account of [undefined, null]) {
      for (const width of WIDTHS) {
        const who = `${account === null ? 'signed out' : 'signed in'} at ${width}`;
        const { page } = await env.open({ account, viewport: { width, height: 800 } });
        await page.goto('/');
        await page.getByText(`${total.toLocaleString('en-GB')} questions ready to practice`).waitFor();
        assert.equal(await page.locator('.hero-chips a').count(), ready.length);
        // One line of them: the rest are in the list further down.
        assert.equal(await page.locator('.hero-chips a:visible').count(), Math.min(ready.length, width <= 640 ? 4 : 7), who);
        await page.evaluate(() => document.fonts.ready);
        await expectNoOverflow(page, `/ ${who}`);
        if (width > 1152) {
          const lines = await page.locator('.hero h1').evaluate((h) => Math.round(h.offsetHeight / parseFloat(getComputedStyle(h).lineHeight)));
          assert.equal(lines, 2, `the headline is two lines beside the picture, ${who}`);
        }
        assert.deepEqual(await covered(page), [], `the example picture, ${who}`);
        if (width <= 1024) {
          const logo = page.getByRole('link', { name: 'ChampionCert, home' });
          const closed = await logo.boundingBox();
          assert.equal((await page.locator('.nav').boundingBox()).height, 60, `the closed bar, ${who}`);
          await page.getByRole('button', { name: 'Menu' }).click();
          assert.equal((await logo.boundingBox()).y, closed.y, `the logo stays put as the menu opens, ${who}`);
          await expectNoOverflow(page, `the menu on /, ${who}`);
        } else {
          const bar = await page.locator('.nav').boundingBox();
          assert.ok(bar.height < 80, `the header is one line ${who} (${bar.height}px)`);
        }
        await env.closeAll();
      }
    }
  }, { timeout: 300_000 });

  scenario('landing: header links reach their sections from another page, below the header', async () => {
    const { page } = await env.open({ account: null });
    const nav = page.getByRole('navigation', { name: 'Main' });
    for (const [name, id] of [['Practice Tests', 'practice-tests'], ['Performance Analytics', 'features']]) {
      await page.goto('/login');
      await nav.getByRole('link', { name }).click();
      const section = page.locator(`#${id}`);
      const bar = page.locator('.nav');
      await becomes(async () => {
        const [top, header] = [(await section.boundingBox()).y, await bar.boundingBox()];
        return top >= header.y + header.height - 1 && top < 200;
      }, true, `${name} scrolled to`);
      // And again from further down the same page.
      await page.evaluate(() => window.scrollTo(0, 0));
      await nav.getByRole('link', { name }).click();
      await becomes(async () => (await section.boundingBox()).y < 200, true, `${name} followed twice`);
    }
  });

  // Safari has no scroll anchoring: whatever closes above the target after the scroll moves it off screen.
  scenario('landing: section links in the phone menu land below the header without scroll anchoring', async () => {
    const { page } = await env.open({ account: null, viewport: { width: 390, height: 844 } });
    const nav = page.getByRole('navigation', { name: 'Main' });
    const menu = page.getByRole('button', { name: 'Menu' });
    for (const from of ['/', '/login']) {
      for (const [name, title] of [
        ['Practice Tests', 'Ready to sit now'],
        ['Performance Analytics', 'Engineered for Exam Day Success'],
      ]) {
        // Away first: an address that differs only by its hash would not load the page again.
        await page.goto('about:blank');
        await page.goto(from);
        // Not addStyleTag: the Content-Security-Policy refuses a style element.
        await page.evaluate(() => {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync('* { overflow-anchor: none !important; }');
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        });
        if (from === '/') await page.locator('.hero-chips a').first().waitFor();
        await page.evaluate(() => document.fonts.ready);
        await menu.click();
        await nav.getByRole('link', { name }).click();
        const heading = page.getByRole('heading', { name: title });
        await becomes(async () => (await menu.getAttribute('aria-expanded')) === 'false', true, `menu closed after ${name}`);
        let seen;
        await becomes(async () => {
          const [box, header] = [await heading.boundingBox(), await page.locator('.nav').boundingBox()];
          seen = `top ${box.y.toFixed(0)}, header ends ${(header.y + header.height).toFixed(0)}`;
          return box.y >= header.y + header.height - 1 && box.y + box.height <= 844 && box.y < 300;
        }, true, `${name} from ${from}: heading visible below the header`).catch((error) => {
          throw new Error(`${error.message} (${seen})`);
        });
      }
    }
  });

  scenario('landing: the logo goes back to the top from a section of the landing page', async () => {
    for (const width of [1280, 390]) {
      const { page } = await env.open({ account: null, viewport: { width, height: 800 } });
      await page.goto('/');
      await page.locator('.hero-chips a').first().waitFor();
      if (width <= 1024) await page.getByRole('button', { name: 'Menu' }).click();
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Practice Tests' }).click();
      await becomes(async () => (await page.evaluate(() => window.scrollY)) > 0, true, `scrolled down at ${width}`);
      await page.getByRole('link', { name: 'ChampionCert, home' }).click();
      await becomes(() => page.evaluate(() => `${location.pathname}${location.hash} ${window.scrollY}`), '/ 0', `top at ${width}`);
      await env.closeAll();
    }
  });

  scenario('landing: hovered header controls stay legible, and reduced transparency is opaque', async ({ skip }) => {
    for (const colorScheme of ['light', 'dark']) {
      const { page } = await env.open({ account: null, colorScheme, reducedMotion: 'reduce' });
      await page.goto('/');
      await page.locator('.hero-chips a').first().waitFor();
      for (const control of [
        page.getByRole('button', { name: /^Switch to/ }),
        page.getByRole('link', { name: 'Exams Library' }),
        page.getByRole('link', { name: 'Sign In' }),
      ]) {
        await control.hover();
        const ratio = await contrast(control);
        assert.ok(ratio >= 4.5, `${colorScheme} hovered ${await control.textContent()} ${ratio.toFixed(2)}`);
      }

      const reducible = await env.openReducible({ account: null, colorScheme });
      if (!reducible) {
        skip('reduced transparency: the engine has no prefers-reduced-transparency media query');
      } else {
        await reducible.page.goto('/');
        await reducible.page.locator('.hero-chips a').first().waitFor();
        await reducible.reduce();
        for (const selector of ['.mock', '.float-score', '.features li', '.nav']) {
          const look = () =>
            reducible.page.locator(selector).first().evaluate((node) => {
              const style = getComputedStyle(node);
              return `${style.backdropFilter} ${style.backgroundColor.startsWith('rgb(')}`;
            });
          await becomes(look, 'none true', `${colorScheme} ${selector} is opaque`);
        }
      }
      await env.closeAll();
    }
  });
}
