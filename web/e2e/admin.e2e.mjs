/** Resetting progress, reviewing questions and importing new ones. */
import assert from 'node:assert/strict';
import { emptyExams, until } from './helpers.mjs';

/** One new question for an exam that has none, filed under its first objective. */
const bundle = ({ examCode, id, domainId, objectiveId }, stem) => ({
  examCode,
  groups: [],
  questions: [
    {
      id,
      examCode,
      origin: 'generated',
      source: null,
      type: 'single',
      stem,
      options: [
        { id: 'a', text: 'Infrastructure as a service' },
        { id: 'b', text: 'Software as a service' },
      ],
      selectCount: null,
      groupId: null,
      domainId,
      objectiveId,
      difficulty: 'easy',
      topic: 'End-to-end import',
      key: { type: 'choice', optionIds: ['a'] },
      explanation: 'With infrastructure as a service you manage the operating system.',
      optionNotes: {},
      references: [{ title: 'Cloud service types', url: 'https://learn.microsoft.com/en-us/azure/' }],
      validation: {
        status: 'verified',
        note: 'Written by the end-to-end test.',
        checkedAt: '2026-12-29',
        corrections: [],
        evidence: [{ url: 'https://learn.microsoft.com/en-us/azure/', quote: 'A sentence long enough to be quoted as evidence.' }],
      },
    },
  ],
});

export default function admin(scenario, env) {
  scenario('reset needs the word RESET, deletes attempts and clears what the browser kept', async () => {
    const { page } = await env.open();
    await page.goto('/dashboard');
    await page.evaluate(() => localStorage.setItem('azp:pos:left-over', '3'));
    const before = (await env.api('GET', '/attempts')).data.length;
    assert.ok(before > 0);
    await page.getByRole('button', { name: 'Reset progress' }).click();
    const dialog = page.getByRole('dialog', { name: 'Reset progress?' });
    const remove = dialog.getByRole('button', { name: 'Delete attempts' });
    assert.ok(await remove.isDisabled());
    await dialog.getByRole('textbox').fill('reset');
    assert.ok(await remove.isDisabled());
    await dialog.getByRole('textbox').fill('RESET');
    await remove.click();
    await page.getByRole('heading', { name: 'No attempts yet' }).waitFor();
    assert.equal((await env.api('GET', '/attempts')).data.length, 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('azp:pos:left-over')), null);
  });

  scenario('admin: review a question, import a bundle, and see an approval lapse', async ({ allow }) => {
    // The rejected bundle answers 422, on purpose.
    allow(/status of 422/);
    const [examCode] = await emptyExams(env.api);
    const [domain] = (await env.api('GET', `/certifications/${examCode}`)).data.domains;
    const target = { examCode, id: `${examCode.toLowerCase()}-g900`, domainId: domain.id, objectiveId: domain.objectives[0].id };
    const { page } = await env.open();
    const decide = async (status, note) => {
      await page.getByRole('combobox', { name: 'Status' }).selectOption(status);
      await page.getByRole('textbox', { name: /Note/ }).fill(note);
      await page.getByRole('button', { name: 'Save decision' }).click();
      await page.getByText('Decision saved.').waitFor();
    };

    await page.goto('/admin');
    await page.getByRole('searchbox', { name: 'Search text' }).fill('blue-green');
    await page.getByRole('button', { name: 'Search' }).click();
    await page.getByRole('button', { name: 'ai-200-g008' }).click();
    await page.getByRole('heading', { name: 'Correct sequence' }).waitFor();
    assert.equal(await page.getByText(/^Your (answer|sequence)$/).count(), 0, 'the key is not shown as an answer');
    await page.getByRole('button', { name: 'Save decision' }).click();
    await page.getByText('Write what you checked before saving.').waitFor();
    await decide('needs-review', 'Checking the order again.');
    assert.equal((await env.api('GET', '/admin/questions/ai-200-g008')).data.question.validation.status, 'needs-review');
    await page.getByRole('listitem').filter({ hasText: 'Checking the order again.' }).waitFor();
    await decide('verified', 'The order is right.');
    assert.equal((await env.api('GET', '/admin/questions/ai-200-g008')).data.question.validation.status, 'verified');

    const importText = async (data) => {
      await page.goto('/admin');
      await page.getByRole('textbox', { name: 'Bundle' }).fill(JSON.stringify(data));
      await page.getByRole('button', { name: 'Check without saving' }).click();
    };

    await importText({ examCode, questions: [{ id: 'broken' }] });
    await page.getByText(/The bundle was rejected with \d+ errors?\./).waitFor();
    assert.ok(await page.getByRole('button', { name: 'Import', exact: true }).isDisabled());

    await importText(bundle(target, 'Which cloud service type leaves the operating system to you?'));
    await page.getByText('Check passed. Would add 1, update 0, unchanged 0.').waitFor();
    assert.equal((await env.api('GET', `/admin/questions/${target.id}`)).status, 404, 'a check writes nothing');
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByText('Imported. Added 1, updated 0, unchanged 0.').waitFor();
    await page.getByRole('row', { name: new RegExp(examCode) }).first().waitFor();

    await page.goto('/certifications');
    await page.locator('.cert', { has: page.locator(`.code:text-is("${examCode}")`) }).getByText('1 question', { exact: true }).waitFor();

    await page.goto(`/admin?question=${target.id}`);
    await decide('verified', 'Approved as imported.');
    await importText(bundle(target, 'With which cloud service type do you maintain the operating system yourself?'));
    await page.getByText('Check passed. Would add 0, update 1, unchanged 0.').waitFor();
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await page.getByText('Imported. Added 0, updated 1, unchanged 0.').waitFor();
    await page.goto(`/admin?question=${target.id}`);
    const old = page.locator('li', { hasText: 'Approved as imported.' });
    await old.getByText('No longer applies').waitFor();
    await until(async () => (await old.textContent()).includes('content changed'), { message: 'the reason' });
  });
}
