import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
const present = SOURCES.filter(
  (s) => existsSync(path.join(root, s.questionsFile)) && existsSync(path.join(root, s.answersFile)),
);
const skipped = present.length === 0 ? ' - SKIPPED, no source documents in the project root' : '';
if (skipped) console.warn('Import test skipped, no source documents in the project root');

describe.skipIf(skipped)(`import of the supplied documents (read only, output to a temp directory)${skipped}`, () => {
  let out: string;
  let imported: ReturnType<typeof importDocx>;
  beforeAll(() => {
    out = tempDir();
    imported = importDocx(root, out);
  });

  it('yields cross-checked questions for every present docx pair', () => {
    const { files, errors } = imported;
    expect(errors).toEqual([]);
    expect(files.map((f) => [f.examCode, f.questions.length])).toEqual(
      present.map((s) => [s.examCode, s.expectedCount]),
    );
    for (const file of files) {
      for (const q of file.questions) {
        expect(q.options.map((o) => o.id)).toEqual(['a', 'b', 'c', 'd']);
        expect(q.stem.includes('(Choose two.)')).toBe(q.type === 'multiple');
        expect((q.key as { optionIds: string[] }).optionIds).toHaveLength(q.type === 'multiple' ? 2 : 1);
      }
    }
  });

  it('writes the files', () => {
    const code = present[0]!.examCode.toLowerCase();
    const written = JSON.parse(readFileSync(path.join(out, `${code}.imported.json`), 'utf8'));
    expect(written).toEqual(imported.files[0]);
    expect(written.questions[0]).toMatchObject({ id: `${code}-q001`, number: 1 });
    for (const source of present) {
      expect(existsSync(path.join(out, `${source.examCode.toLowerCase()}.imported.json`))).toBe(true);
    }
  });
});

describe('incomplete sets of documents', () => {
  /** Never read: a lone document is reported by its name. */
  const directory = (...names: string[]) => {
    const dir = tempDir();
    for (const name of names) writeFileSync(path.join(dir, name), 'not read');
    return dir;
  };

  it('names the missing document of each half pair, goes on, and writes nothing', () => {
    const [first, last] = [SOURCES[0]!, SOURCES.at(-1)!];
    const out = path.join(tempDir(), 'questions');
    const result = importDocx(directory(first.questionsFile, last.answersFile), out);
    expect(result.errors).toEqual([
      expect.stringContaining(`${first.examCode} ${first.answersFile} is missing`),
      expect.stringContaining(`${last.examCode} ${last.questionsFile} is missing`),
    ]);
    expect(result.skipped).toEqual(SOURCES.slice(1, -1).map((s) => s.examCode));
    expect(existsSync(out)).toBe(false);
  });

  it('fails when there is no document at all', () => {
    const out = path.join(tempDir(), 'questions');
    const result = importDocx(directory(), out);
    expect(result.errors).toEqual([expect.stringContaining('no source documents found')]);
    expect(result.skipped).toEqual(SOURCES.map((s) => s.examCode));
    expect(existsSync(out)).toBe(false);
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
