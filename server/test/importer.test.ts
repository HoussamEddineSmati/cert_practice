import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Block } from '../src/importer/docx.js';
import { importDocx, SOURCES } from '../src/importer/import.js';
import { buildImport } from '../src/importer/parse.js';
import { removeTempDirs, tempDir } from './helpers.js';

afterAll(removeTempDirs);

const root = fileURLToPath(new URL('../../', import.meta.url));
// The source documents are not in git, so a fresh checkout, CI included, has none.
const missing = SOURCES.flatMap((s) => [s.questionsFile, s.answersFile]).filter((name) => !existsSync(path.join(root, name)));
const skipped = missing.length > 0 ? ` - SKIPPED, not in the project root: ${missing.join(', ')}` : '';
if (skipped) console.warn(`Import test skipped, missing source documents: ${missing.join(', ')}`);

describe.skipIf(skipped)(`import of the supplied documents (read only, output to a temp directory)${skipped}`, () => {
  let out: string;
  let imported: ReturnType<typeof importDocx>;
  beforeAll(() => {
    out = tempDir();
    imported = importDocx(root, out);
  });

  it('yields 150 + 160 cross-checked questions', () => {
    const { files, errors } = imported;
    expect(errors).toEqual([]);
    expect(files.map((f) => f.questions.length)).toEqual([150, 160]);
    for (const file of files) {
      for (const q of file.questions) {
        expect(q.options.map((o) => o.id)).toEqual(['a', 'b', 'c', 'd']);
        expect(q.stem.includes('(Choose two.)')).toBe(q.type === 'multiple');
        expect((q.key as { optionIds: string[] }).optionIds).toHaveLength(q.type === 'multiple' ? 2 : 1);
      }
    }
  });

  it('writes the files', () => {
    const written = JSON.parse(readFileSync(path.join(out, 'ai-200.imported.json'), 'utf8'));
    expect(written.questions[0]).toMatchObject({ id: 'ai-200-q001', number: 1, key: { optionIds: ['b'] } });
    expect(existsSync(path.join(out, 'ai-901.imported.json'))).toBe(true);
  });
});

describe('cross-checking', () => {
  const p = (text: string): Block => ({ kind: 'paragraph', text });
  const heading: Block = { kind: 'table', rows: [['Domain 1: Things  (Questions 1–1)']] };
  const questions: Block[] = [
    heading,
    p('Question 1   |   Topic'),
    p('Code:\n    indented\tline'),
    p('☐  A. one'),
    p('☐  B. two'),
    p('☐  C. three'),
    p('☐  D. four'),
  ];
  const answers = (summary: string, headingLetter: string, tick: string): Block[] => [
    { kind: 'table', rows: [['Q#', 'Ans'], ['1', summary]] },
    heading,
    p(`Question 1  —  Correct Answer: ${headingLetter}   (Topic)`),
    p(tick),
    p('Explanation: because'),
  ];
  const run = (a: Block[]) =>
    buildImport({ examCode: 'AI-200', expectedCount: 1, questionsFile: 'q', answersFile: 'a' }, questions, a);

  it('preserves line breaks and indentation', () => {
    const result = run(answers('B', 'B', '✔ B. two'));
    expect(result.errors).toEqual([]);
    expect(result.file.questions[0]!.stem).toBe('Code:\n    indented\tline');
  });

  it.each([
    ['summary table', answers('A', 'B', '✔ B. two')],
    ['heading', answers('B', 'C', '✔ B. two')],
    ['tick mark', answers('B', 'B', '✔ C. three')],
    ['option text', answers('B', 'B', '✔ B. two!')],
  ])('fails on a mismatch in the %s', (_label, blocks) => {
    expect(run(blocks).errors.length).toBeGreaterThan(0);
  });
});
