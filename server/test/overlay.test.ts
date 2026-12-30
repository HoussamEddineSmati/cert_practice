/** Strictness of validation overlays, evidence addresses and authoring warnings. */
import { afterAll, describe, expect, it } from 'vitest';
import { markdownUrl } from '../src/content/evidence.js';
import { loadContent } from '../src/content/loader.js';
import {
  generated,
  imported,
  overlayEntry,
  removeTempDirs,
  typedQuestions,
  writeContent,
  writeJson,
  type Fixture,
} from './helpers.js';

afterAll(removeTempDirs);

const load = (fixture: Fixture) => {
  const content = loadContent(writeContent(fixture));
  const question = (id: string) => content.questions.find((q) => q.question.id === id)!.question;
  const errors = content.issues.filter((i) => i.level === 'error').map((i) => i.message);
  return { content, question, errors };
};

const base = imported(1);
const text = (id: string) => base.options.find((o) => o.id === id)!.text;
const withOptions = (changes: Record<string, string>) => base.options.map((o) => ({ ...o, text: changes[o.id] ?? o.text }));
const correction = (field: string, from: string, to: string) => ({ field, from, to, reason: 'docs' });
const review = (extra: Record<string, unknown>) => load({ imported: [base], overlay: [overlayEntry(1, extra)] });
const corrected = (patch: Record<string, unknown>, corrections: unknown[]) => review({ status: 'corrected', patch, corrections });

describe('overlay corrections', () => {
  const two = { options: withOptions({ b: 'New b', c: 'New c' }) };
  const one = { options: withOptions({ b: 'New b' }) };

  it.each([
    ['segments', two, [correction('options', `b: ${text('b')} | c: ${text('c')}`, 'b: New b | c: New c')]],
    ['one segment', one, [correction('options', `b: ${text('b')}`, 'b: New b')]],
    ['the bare text', one, [correction('options', text('b'), 'New b')]],
    ['the whole array', one, [correction('options', JSON.stringify(base.options), JSON.stringify(one.options))]],
    ['bracketed ids', two, [correction('options[b]', text('b'), 'New b'), correction('options.c.text', `c: ${text('c')}`, 'c: New c')]],
  ])('accepts options quoted as %s', (_label, patch, corrections) => {
    const { question, errors } = corrected(patch, corrections);
    expect(errors).toEqual([]);
    expect(question('ai-200-q001').validation.status).toBe('corrected');
  });

  it('matches option texts that contain the separator', () => {
    const piped = { ...base, options: withOptions({ b: 'Logs | where x | take 1' }) };
    const { errors } = load({
      imported: [piped],
      overlay: [
        overlayEntry(1, {
          status: 'corrected',
          patch: { options: withOptions({ b: 'Logs | take 1' }) },
          corrections: [correction('options', 'b: Logs | where x | take 1', 'b: Logs | take 1')],
        }),
      ],
    });
    expect(errors).toEqual([]);
  });

  it.each([
    ['key', { key: { type: 'choice', optionIds: ['c'] } }, 'a', 'C'],
    ['selectCount', { selectCount: 1 }, 'null', '1'],
  ])('accepts a %s correction that states both values', (field, patch, from, to) => {
    expect(corrected(patch, [correction(field, from, to)]).errors).toEqual([]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['an unknown entry field', { dificulty: 'hard' }, 'dificulty'],
    ['"corrected" without a patch', { status: 'corrected' }, 'requires a patch'],
    ['a correction without a patched field', { corrections: [correction('stem', 'a', 'b')] }, 'not patched'],
    ['an unknown correction field', { corrections: [correction('topic', 'a', 'b')] }, 'not patched'],
    ['a wrong "from"', { status: 'corrected', patch: { stem: 'S' }, corrections: [correction('stem', 'other', 'S')] }, '"from" differs'],
    ['a wrong "to"', { status: 'corrected', patch: { stem: 'S' }, corrections: [correction('stem', base.stem, 'T')] }, '"to" differs'],
    ['a wrong key', { status: 'corrected', patch: { key: { type: 'choice', optionIds: ['c'] } }, corrections: [correction('key', 'b', 'c')] }, '"from" differs'],
    ['a changed option left out', { status: 'corrected', patch: two, corrections: [correction('options', `b: ${text('b')}`, 'b: New b')] }, 'changed option(s) c'],
    ['a changed option left out, by id', { status: 'corrected', patch: two, corrections: [correction('options[b]', text('b'), 'New b')] }, 'changed option(s) c'],
    ['a misquoted option', { status: 'corrected', patch: one, corrections: [correction('options', `b: ${text('a')}`, 'b: New b')] }, '"from" differs'],
    ['different options on each side', { status: 'corrected', patch: two, corrections: [correction('options', `b: ${text('b')}`, 'c: New c')] }, 'same options'],
  ])('rejects %s', (_label, extra, message) => {
    const { question, errors } = review(extra);
    expect(errors.join('\n')).toContain(message);
    expect(question('ai-200-q001').validation.status).toBe('unreviewed');
    expect(question('ai-200-q001').stem).toBe(base.stem);
    expect(question('ai-200-q001').options).toEqual(base.options);
  });
});

describe('misfiled reviews', () => {
  const patched = overlayEntry(1, {
    status: 'corrected',
    patch: { stem: 'Patched stem' },
    corrections: [correction('stem', base.stem, 'Patched stem')],
  });

  it('leave the base question when the exam code is wrong', () => {
    const dir = writeContent({ imported: [base] });
    writeJson(dir, 'validation/az-900.json', { examCode: 'AZ-900', entries: [patched] });
    const [loaded] = loadContent(dir).questions;
    expect(loaded!.question).toMatchObject({ stem: base.stem, validation: { status: 'unreviewed' } });
    expect(loaded!.problems).toContain('reviewed under exam AZ-900');
  });

  it('leave the base question when it is reviewed twice', () => {
    const { question, errors } = load({ imported: [base], overlay: [patched, overlayEntry(1)] });
    expect(question('ai-200-q001')).toMatchObject({ stem: base.stem, validation: { status: 'unreviewed' } });
    expect(errors.join('\n')).toContain('reviewed more than once');
  });
});

describe('evidence addresses', () => {
  it('accepts the listed repositories as they are', () => {
    for (const owner of ['Azure', 'Azure-Samples', 'microsoft', 'MicrosoftDocs', 'pgvector']) {
      const url = `https://raw.githubusercontent.com/${owner}/repo/main/README.md`;
      expect(markdownUrl(`${url}#part`)).toBe(url);
    }
  });

  it.each([
    'https://raw.githubusercontent.com/someone/repo/main/x.md',
    'https://raw.githubusercontent.com/Azure/../someone/x.md',
    'https://raw.githubusercontent.com/Azure-Evil/repo/x.md',
    'http://raw.githubusercontent.com/Azure/repo/x.md',
    'https://github.com/Azure/repo',
  ])('refuses %s', (url) => {
    expect(() => markdownUrl(url)).toThrow();
  });
});

describe('authoring warnings', () => {
  const warnings = (questions: unknown[]) =>
    load({ questions })
      .content.issues.filter((i) => i.level === 'warning')
      .map((i) => `${i.id}: ${i.message}`);
  const matching = (id: number, p1: string, p2: string) =>
    generated(id, {
      type: 'matching',
      prompts: (typedQuestions.matching as { prompts: never[] }).prompts,
      key: { type: 'matching', pairs: { p1, p2 } },
    });
  const ordering = (id: number, order: string[]) => generated(id, { type: 'ordering', selectCount: order.length, key: { type: 'ordering', order } });

  it('flag keys that follow the authored order', () => {
    expect(warnings([ordering(1, ['a', 'b', 'd']), matching(2, 'a', 'c')])).toEqual([
      'ai-200-g001: the ordering key is in alphabetical id order',
      'ai-200-g002: the matching key pairs prompts and choices in order',
    ]);
  });

  it('accept mixed keys', () => {
    expect(warnings([ordering(1, ['b', 'a', 'd']), matching(2, 'c', 'a')])).toEqual([]);
  });
});
