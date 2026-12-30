/** The stored bank across restarts: approvals, admin imports, duplicates and migration. */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { AttemptResult, AttemptSession, ImportReport } from '../../shared/contract.js';
import { MIGRATIONS } from '../src/db/database.js';
import { BankRepository } from '../src/repo/bank.js';
import {
  catalog,
  choose,
  EXAM,
  FakeClock,
  generated,
  group,
  harness,
  reload,
  removeTempDirs,
  tempDir,
  writeContent,
  type Fixture,
  type Harness,
} from './helpers.js';
import { hosted, openTestDatabase } from './driver.js';

const open: Harness[] = [];
const start = async (fixture: Fixture): Promise<Harness> => {
  const h = await harness(fixture);
  open.push(h);
  return h;
};
const again = async (h: Harness, fixture: Fixture): Promise<Harness> => {
  const next = await reload(h, fixture);
  open.splice(open.indexOf(h), 1, next);
  return next;
};

afterEach(async () => {
  for (const h of open.splice(0)) await h.app.close();
});
afterAll(removeTempDirs);

const detail = async (h: Harness, id: string) => (await h.request('GET', `/admin/questions/${id}`)).body.question;
const review = (h: Harness, id: string, status: string, note = 'note') =>
  h.request('POST', `/admin/questions/${id}/review`, { status, note });
const send = (h: Harness, questions: unknown[], groups: unknown[] = [], dryRun = false) =>
  h.request<ImportReport>('POST', `/admin/import?dryRun=${dryRun}`, { examCode: EXAM, groups, questions });
const eligible = async (h: Harness) => (await h.request('GET', `/certifications/${EXAM}`)).body.eligibleQuestions as number;

const unapproved = (extra: Parameters<typeof generated>[1] = {}) =>
  generated(1, { validation: { status: 'needs-review', note: 'seeded', checkedAt: null, corrections: [], evidence: [], history: [] }, ...extra });

describe('approvals are tied to the content', () => {
  it.each<[string, Parameters<typeof generated>[1]]>([
    ['stem', { stem: 'Another stem' }],
    ['key', { key: { type: 'choice', optionIds: ['c'] } }],
    ['options', { options: generated(2).options as never }],
    ['type and selectCount', { type: 'multiple', selectCount: 2, key: { type: 'choice', optionIds: ['a', 'b'] } }],
  ])('a verified decision stops applying when the %s changes', async (_label, change) => {
    const h = await start({ questions: [unapproved()] });
    await review(h, 'ai-200-g001', 'verified', 'Checked');
    expect(await eligible(h)).toBe(1);

    const next = await again(h, { questions: [unapproved(change)] });
    expect(await eligible(next)).toBe(0);
    const question = await detail(next, 'ai-200-g001');
    expect(question.validation).toMatchObject({ status: 'needs-review', note: 'seeded' });
    expect(question.validation.history).toEqual([expect.objectContaining({ status: 'verified', note: 'Checked', superseded: true })]);
  });

  it('keeps applying when only other fields change, and always for needs-review and outdated', async () => {
    const h = await start({ questions: [unapproved(), generated(2), generated(3)] });
    await review(h, 'ai-200-g001', 'corrected');
    await review(h, 'ai-200-g002', 'needs-review');
    await review(h, 'ai-200-g003', 'outdated');
    const next = await again(h, {
      questions: [unapproved({ explanation: 'Reworded' }), generated(2, { stem: 'New 2' }), generated(3, { stem: 'New 3' })],
    });
    for (const [id, status] of [['ai-200-g001', 'corrected'], ['ai-200-g002', 'needs-review'], ['ai-200-g003', 'outdated']]) {
      const { validation } = await detail(next, id!);
      expect(validation.status, id).toBe(status);
      expect(validation.history[0].superseded, id).toBeUndefined();
    }
  });
});

describe('admin imports across restarts', () => {
  const imported = generated(50, { stem: 'Admin version' });
  const fromContent = generated(50, { stem: 'Content version' });
  const broken = generated(50, { stem: 'Broken content', key: { type: 'choice', optionIds: ['z'] } });

  it('are shadowed by content with the same id and come back when it goes', async () => {
    const h = await start({ questions: [generated(1)] });
    expect((await send(h, [imported])).status).toBe(200);
    const shadowed = await again(h, { questions: [generated(1), fromContent] });
    expect((await detail(shadowed, 'ai-200-g050')).stem).toBe('Content version');
    const restored = await again(shadowed, { questions: [generated(1)] });
    expect((await detail(restored, 'ai-200-g050')).stem).toBe('Admin version');
    expect(await eligible(restored)).toBe(2);
  });

  it('are not replaced by a content entry with problems', async () => {
    const h = await start({ questions: [generated(1)] });
    await send(h, [imported]);
    const next = await again(h, { questions: [generated(1), broken] });
    expect(await detail(next, 'ai-200-g050')).toMatchObject({ stem: 'Admin version', validation: { status: 'verified' } });
    expect(await eligible(next)).toBe(2);
    const fixed = await again(next, { questions: [generated(1), fromContent] });
    expect((await detail(fixed, 'ai-200-g050')).stem).toBe('Content version');
  });

  it('are checked against the catalog again at boot', async () => {
    const h = await start({ questions: [generated(1)] });
    await send(h, [generated(50, { domain: 3 })]);
    const smaller = { ...catalog[0]!, domains: catalog[0]!.domains.slice(0, 2) };
    const next = await again(h, { certifications: [smaller], questions: [generated(1)] });
    expect(await eligible(next)).toBe(1);
    const question = await detail(next, 'ai-200-g050');
    expect(question.validation.status).toBe('unreviewed');
    expect(question.validation.note).toContain('unknown domainId');
    expect((await review(next, 'ai-200-g050', 'verified')).status).toBe(422);
    expect(await eligible(await again(next, { questions: [generated(1)] }))).toBe(2);
  });

  it('keep their groups, also behind a content group with the same id', async () => {
    const h = await start({ questions: [generated(1)] });
    await send(h, [generated(50, { groupId: 'ai-200-scn-9' })], [group('ai-200-scn-9')]);
    const contentGroup = { ...group('ai-200-scn-9'), title: 'From content' };
    const shadowed = await again(h, { groups: [contentGroup], questions: [generated(1, { groupId: 'ai-200-scn-9' })] });
    expect((await shadowed.request('GET', '/admin/questions/ai-200-g050')).body.group.title).toBe('From content');
    const restored = await again(shadowed, { questions: [generated(1)] });
    expect((await restored.request('GET', '/admin/questions/ai-200-g050')).body.group.title).toBe('ai-200-scn-9');
    expect(await eligible(restored)).toBe(2);
  });
});

describe('admin import report', () => {
  it('refuses an update that turns a question into a copy of another', async () => {
    const h = await start({ questions: [generated(1)] });
    await send(h, [generated(50)]);
    const copy = generated(50, { stem: 'Stem of ai-200-g001', options: generated(1).options as never });
    for (const dryRun of [true, false]) {
      const response = await send(h, [copy], [], dryRun);
      expect(response.status).toBe(422);
      expect(response.body.errors).toEqual([{ path: 'ai-200-g050', message: 'duplicate of ai-200-g001' }]);
    }
    expect((await detail(h, 'ai-200-g050')).stem).toBe('Stem of ai-200-g050');
  });

  it('allows a new question to take over what an update gave up', async () => {
    const h = await start({ questions: [generated(1)] });
    await send(h, [generated(50)]);
    const old = generated(51, { stem: 'Stem of ai-200-g050', options: generated(50).options as never });
    const response = await send(h, [generated(50, { stem: 'Rewritten' }), old]);
    expect(response.body).toMatchObject({ ok: true, added: 1, updated: 1 });
  });

  it('counts changed groups as updated', async () => {
    const h = await start({ questions: [generated(1)] });
    const question = generated(50, { groupId: 'ai-200-scn-9' });
    await send(h, [question], [group('ai-200-scn-9')]);
    const renamed = { ...group('ai-200-scn-9'), title: 'Renamed' };
    expect((await send(h, [question], [renamed])).body).toEqual({ ok: true, added: 0, updated: 1, unchanged: 1, errors: [] });
    expect((await send(h, [question], [renamed])).body).toMatchObject({ updated: 0, unchanged: 1 });
  });
});

describe('eligibility', () => {
  it('excludes a question whose group is not there', async () => {
    const db = await openTestDatabase(path.join(tempDir(), 'eligibility.db'));
    const bank = new BankRepository(db);
    await bank.saveQuestion(generated(1, { groupId: 'gone' }) as never, false, 'content', 0);
    await bank.saveQuestion(generated(2) as never, false, 'content', 1);
    expect((await bank.eligible(EXAM)).map((c) => c.id)).toEqual(['ai-200-g002']);
    expect((await bank.eligibleCounts()).get(EXAM)).toBe(1);
    await db.close();
  });
});

describe.skipIf(hosted)('upgrading a database from the first version', () => {
  /** An ordering attempt stored before ids became random. */
  const ordering = generated(2, { type: 'ordering', selectCount: 3, key: { type: 'ordering', order: ['c', 'a', 'd'] } });

  function firstVersion(dbPath: string): void {
    const db = new DatabaseSync(dbPath);
    db.exec(MIGRATIONS[0] as string);
    db.exec('PRAGMA user_version = 1');
    const question = db.prepare(
      `INSERT INTO questions (id, exam_code, seq, type, origin, seed_status, has_problems, domain_id, objective_id, difficulty,
         topic, stem, group_id, corrections, managed_by, data)
       VALUES (?, ?, ?, 'single', 'generated', ?, 0, 'ai-200-d1', 'ai-200-d1-o1', 'medium', '', '', NULL, 0, ?, ?)`,
    );
    question.run('ai-200-g001', EXAM, 0, 'needs-review', 'content', JSON.stringify(unapproved()));
    question.run('ai-200-g050', EXAM, 7, 'verified', 'admin', JSON.stringify(generated(50)));
    db.prepare(`INSERT INTO reviews (question_id, status, note, at) VALUES ('ai-200-g001', 'verified', 'old', ?)`).run(
      '2026-12-01T00:00:00.000Z',
    );
    db.prepare(
      `INSERT INTO attempts (id, exam_code, certification_title, mode, config, status, started_at, total, groups)
       VALUES ('old', ?, 'T', 'custom', ?, 'in-progress', '2026-12-29T09:00:00.000Z', 1, '[]')`,
    ).run(EXAM, JSON.stringify({ examCode: EXAM, mode: 'custom' }));
    db.prepare(
      `INSERT INTO attempt_items (attempt_id, position, question_id, domain_id, domain_name, objective_id, objective_name, snapshot)
       VALUES ('old', 0, 'ai-200-g002', 'ai-200-d1', 'D', 'ai-200-d1-o1', 'O', ?)`,
    ).run(JSON.stringify(ordering));
    db.close();
  }

  it('keeps decisions, admin imports and attempts', async () => {
    const dbPath = path.join(tempDir(), 'v1.db');
    firstVersion(dbPath);
    const fixture = { questions: [unapproved(), ordering] };
    let h = await harness(fixture, { contentDir: writeContent(fixture), dbPath, clock: new FakeClock() });
    open.push(h);

    const { validation } = await detail(h, 'ai-200-g001');
    expect(validation.status).toBe('verified');
    expect(validation.history[0].superseded).toBeUndefined();
    expect((await detail(h, 'ai-200-g050')).validation.status).toBe('verified');

    const session = (await h.request<AttemptSession>('GET', '/attempts/old')).body;
    expect(session.questions[0]!.options.map((o) => o.id)).toEqual(['a', 'b', 'c', 'd']);
    expect((await h.answer('old', 'ai-200-g002', { type: 'ordering', order: ['c', 'a', 'd'] })).status).toBe(200);
    expect((await h.request<AttemptResult>('POST', '/attempts/old/submit', {})).body.correct).toBe(1);

    h = await again(h, { questions: [unapproved({ key: choose('c') as never }), ordering] });
    expect((await detail(h, 'ai-200-g001')).validation.status).toBe('needs-review');
    expect(await eligible(h)).toBe(2); // the ordering question and the admin import
  });
});
