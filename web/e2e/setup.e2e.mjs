/** Catalog and session configuration. */
import assert from 'node:assert/strict';
import { attemptIdOf, becomes, emptyExams, sleep, tabTo } from './helpers.mjs';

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
    // The glass thumb comes to rest under the pressed button.
    const thumb = page.locator('.segmented-thumb');
    const pressed = page.getByRole('button', { name: 'Fundamentals' });
    await becomes(async () => {
      const [under, button] = [await thumb.boundingBox(), await pressed.boundingBox()];
      return ['x', 'y', 'width', 'height'].every((side) => Math.abs(under[side] - button[side]) <= 1);
    }, true, 'the thumb is under Fundamentals');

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

  scenario('library: on a narrow phone the pressed level is in view, on arrival and after a change', async () => {
    for (const width of [320, 360, 372, 390, 412, 430]) {
      const { page } = await env.open({ viewport: { width, height: 700 }, hasTouch: true });
      await page.goto('/certifications?level=Specialty');
      await page.locator('.cert').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const group = page.getByRole('group', { name: 'Level' });
      /** What is wrong with where the buttons are: nothing may be cut off or left to be scrolled to. */
      const wrong = () =>
        group.evaluate((box) => {
          const out = box.getBoundingClientRect();
          const pressed = box.querySelector('[aria-pressed="true"]').getBoundingClientRect();
          if (box.scrollWidth > box.clientWidth) return 'the buttons run past their container';
          if (pressed.left < out.left || pressed.right > out.right || pressed.right > document.documentElement.clientWidth) {
            return 'the pressed button is out of view';
          }
          const rows = [...box.querySelectorAll('button')].reduce((all, b) => all.set(b.offsetTop, (all.get(b.offsetTop) ?? 0) + 1), new Map());
          return rows.size > 1 && [...rows.values()].includes(1) ? 'one button is alone on its row' : '';
        });
      await becomes(wrong, '', `on arrival at ${width}`);
      for (const name of ['All', 'Associate', 'Specialty']) {
        await group.getByRole('button', { name, exact: true }).click();
        await becomes(wrong, '', `${name} pressed at ${width}`);
      }
      if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) {
        const { height } = await group.getByRole('button', { name: 'All', exact: true }).boundingBox();
        assert.ok(height >= 44, `a level is ${height}px high to the finger`);
      }
      await env.closeAll();
    }
  });

  scenario('start panel: after a refused start, Tab and Shift+Tab never leave the focus under it', async ({ allow }) => {
    allow(/status of 500/);
    allow(/500 \(Internal Server Error\)/);
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 700 }, { width: 320, height: 640 }]) {
      const { page } = await env.open({ viewport });
      await page.route('**/api/attempts', (route) =>
        route.request().method() === 'POST'
          ? route.fulfill({
              status: 500,
              contentType: 'application/json',
              body: JSON.stringify({ error: { code: 'INTERNAL', message: 'The server could not start the exam. Nothing was saved. Try again in a moment, or choose a shorter session.' } }),
            })
          : route.continue(),
      );
      await page.goto('/certifications/AI-200');
      const startButton = page.getByRole('button', { name: 'Start exam' });
      const panel = page.locator('.config-start');
      // The height to compare with is the one in the page's own font.
      await startButton.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const before = (await panel.boundingBox()).height;
      await startButton.click();
      await page.getByRole('alert').waitFor();
      assert.ok((await panel.boundingBox()).height > before, 'the refusal makes the panel taller');

      /** How far the focused control, with its words, lies under the panel. */
      const covered = () =>
        page.evaluate(() => {
          const bar = document.querySelector('.config-start');
          const active = document.activeElement;
          if (!active.closest('.config-form') || bar.contains(active)) return '';
          const box = (active.closest('label') ?? active).getBoundingClientRect();
          const over = bar.getBoundingClientRect();
          const by = Math.min(box.bottom, over.bottom) - Math.max(box.top, over.top);
          return by > 1 ? `${active.closest('label, .field')?.textContent.slice(0, 30)}: ${Math.round(by)}px under the panel` : '';
        });
      const inPanel = () => panel.evaluate((bar) => bar.contains(document.activeElement));
      const focused = () => page.evaluate(() => document.activeElement.closest('.config-form') !== null);

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.getByRole('radio', { name: /^Exam/ }).focus();
      let stops = 0;
      // Checked after each key press: only the keyboard's own focus is what is asked about.
      for (; !(await inPanel()) && stops < 40; stops++) {
        await page.keyboard.press('Tab');
        await becomes(covered, '', `Tab, ${viewport.width}x${viewport.height}`);
      }
      assert.ok(await inPanel(), 'Tab reaches the panel');
      assert.ok(stops >= 5, `${stops} stops on the way`);
      for (; (await focused()) && stops > 0; stops--) {
        await page.keyboard.press('Shift+Tab');
        await becomes(covered, '', `Shift+Tab, ${viewport.width}x${viewport.height}`);
      }
      await env.closeAll();
    }
  });

  scenario('start panel: clicking a control partly under it toggles it and the page stays put', async () => {
    const { page } = await env.open({ viewport: { width: 1440, height: 900 } });
    await page.goto('/certifications/AI-200?mode=custom');
    const easy = page.getByRole('checkbox', { name: 'Easy' });
    await easy.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const choice = page.locator('label', { has: easy });
    // Only the top of the choice is left showing above the panel.
    const showing = 14;
    await choice.evaluate((label, showing) => {
      const bar = document.querySelector('.config-start');
      const by = label.getBoundingClientRect().top + showing - bar.getBoundingClientRect().top;
      window.scrollBy({ top: by, behavior: 'instant' });
    }, showing);
    const before = await choice.boundingBox();
    const under = before.y + before.height - (await page.locator('.config-start').boundingBox()).y;
    assert.ok(under > 2, `the choice reaches under the panel (${under}px)`);

    // By position: a locator's own click would scroll the control into view first.
    await page.mouse.click(before.x + before.width / 2, before.y + showing / 2);
    await becomes(() => easy.isChecked(), true, 'the click reaches the control');
    // Time for any scrolling that follows the click.
    await sleep(500);
    const moved = Math.abs((await choice.boundingBox()).y - before.y);
    assert.ok(moved <= 4, `the page moved ${moved}px`);
  });

  scenario('switches: keyboard, touch and name, and on or off without colour', async ({ skip }) => {
    const { page } = await env.open({ hasTouch: true, reducedMotion: 'reduce' });
    await page.goto('/certifications/AI-200');
    const shuffle = page.getByRole('switch', { name: 'Shuffle questions' });
    await shuffle.waitFor();
    /** Where the thumb rests and whether it carries the check mark: the two signs that are not colour. */
    const look = () =>
      shuffle.evaluate((input) => {
        const thumb = input.nextElementSibling;
        const [track, knob] = [input.getBoundingClientRect(), thumb.getBoundingClientRect()];
        const side = knob.x + knob.width / 2 > track.x + track.width / 2 ? 'end' : 'start';
        return `${side}${getComputedStyle(thumb).backgroundImage === 'none' ? '' : ' marked'}`;
      });
    const announced = (checked) => page.getByRole('switch', { name: 'Shuffle questions', checked }).count();

    await becomes(look, 'end marked', 'on');
    assert.equal(await announced(true), 1);
    await tabTo(page, shuffle);
    assert.notEqual(await shuffle.evaluate((node) => getComputedStyle(node).outlineStyle), 'none', 'a focus ring on the track');
    await page.keyboard.press('Space');
    await becomes(look, 'start', 'off after Space');
    assert.equal(await announced(false), 1);

    // The whole label is the target.
    const label = page.locator('.switch', { hasText: 'Shuffle questions' });
    const box = await label.boundingBox();
    assert.ok(box.height >= 24, `the label is ${box.height}px high`);
    await label.getByText('Shuffle questions').tap();
    await becomes(look, 'end marked', 'on after a tap on the words');

    await page.emulateMedia({ forcedColors: 'active' });
    if (!(await page.evaluate(() => matchMedia('(forced-colors: active)').matches))) {
      return skip('forced colours: the engine does not emulate them');
    }
    const colours = () =>
      shuffle.evaluate((input) => [getComputedStyle(input).backgroundColor, getComputedStyle(input.nextElementSibling).backgroundColor]);
    for (const checked of [true, false]) {
      await shuffle.setChecked(checked);
      const [track, thumb] = await colours();
      assert.notEqual(track, thumb, `the thumb shows on the track when ${checked ? 'on' : 'off'}`);
      // The thumb takes a frame to arrive, even with no motion asked for.
      await becomes(async () => (await look()).split(' ')[0], checked ? 'end' : 'start', 'the thumb follows in forced colours');
    }
  });

  scenario('configuration: validation, untimed, custom filters and the live count', async () => {
    const { page } = await env.open();
    await page.goto('/certifications/AI-200');
    const startButton = page.getByRole('button', { name: 'Start exam' });
    const count = page.getByRole('spinbutton', { name: 'Questions' });
    const minutes = page.getByRole('spinbutton', { name: 'Time limit in minutes' });
    const untimed = page.getByRole('switch', { name: 'Untimed' });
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
    assert.ok(gap >= 0 && gap < 32, `the switch follows the field (${gap}px)`);
    assert.ok((await untimed.boundingBox()).height <= 24, 'a switch is not stretched to the height of a field');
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

    await page.getByRole('switch', { name: 'Shuffle questions' }).uncheck();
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
