import { afterAll, describe, expect, it } from 'vitest';
import { checkEvidence, markdownUrl, quoteFound } from '../src/content/evidence.js';
import { loadContent } from '../src/content/loader.js';
import { generated, imported, overlayEntry, removeTempDirs, tempDir, writeContent, writeJson } from './helpers.js';

afterAll(removeTempDirs);

const load = (fixture: Parameters<typeof writeContent>[0]) => {
  const content = loadContent(writeContent(fixture));
  const get = (id: string) => content.questions.find((q) => q.question.id === id)!;
  const errors = content.issues.filter((i) => i.level === 'error').map((i) => `${i.id}: ${i.message}`);
  return { content, get, errors };
};

describe('content loader', () => {
  it('merges overlays and leaves unreviewed imports unreviewed, without errors', () => {
    const { get, errors } = load({
      imported: [imported(1), imported(2)],
      overlay: [
        overlayEntry(1, {
          status: 'corrected',
          patch: { key: { type: 'choice', optionIds: ['c'] }, stem: 'Fixed stem' },
          corrections: [
            { field: 'key', from: 'a', to: 'c', reason: 'docs' },
            { field: 'stem', from: 'Imported stem 1\n    indented code line', to: 'Fixed stem', reason: 'typo' },
          ],
        }),
      ],
    });
    expect(errors).toEqual([]);
    expect(get('ai-200-q001').question).toMatchObject({
      stem: 'Fixed stem',
      key: { optionIds: ['c'] },
      validation: { status: 'corrected' },
      source: { file: 'q.docx', number: 1 },
    });
    expect(get('ai-200-q002').question).toMatchObject({
      domainId: 'ai-200-d2',
      validation: { status: 'unreviewed' },
      stem: 'Imported stem 2\n    indented code line',
    });
  });

  it('rejects a patch without a matching correction and keeps the original text', () => {
    const { get, errors } = load({
      imported: [imported(1), imported(2)],
      overlay: [
        overlayEntry(1, { status: 'corrected', patch: { key: { type: 'choice', optionIds: ['c'] } } }),
        overlayEntry(2, {
          status: 'needs-review',
          patch: { stem: 'Changed' },
          corrections: [{ field: 'stem', from: 'a', to: 'b', reason: 'r' }],
        }),
      ],
    });
    expect(errors).toHaveLength(2);
    for (const id of ['ai-200-q001', 'ai-200-q002']) {
      expect(get(id).question.validation.status).toBe('unreviewed');
      expect(get(id).question.key).toEqual({ type: 'choice', optionIds: ['a'] });
      expect(get(id).problems.length).toBeGreaterThan(0);
    }
    expect(get('ai-200-q002').question.stem).toContain('Imported stem 2');
  });

  it('holds back bad entries one by one and reports each', () => {
    const { content, get, errors } = load({
      imported: [imported(1)],
      overlay: [overlayEntry(1, { objectiveId: 'ai-200-d1-o1' }), overlayEntry(99)],
      questions: [
        generated(1),
        generated(2, { key: { type: 'choice', optionIds: ['z'] } }),
        generated(3, { domainId: 'ai-200-d9' }),
        generated(4, { groupId: 'missing' }),
        generated(1, { stem: 'same id again' }),
        { ...generated(5), stem: 'Stem of ai-200-g001', options: (generated(1) as any).options },
        { ...generated(6), difficulty: 'impossible' },
        { ...generated(7), references: [{ title: 'x', url: 'javascript:alert(1)' }] },
        { id: 'broken' },
      ],
    });
    expect(get('ai-200-g001').question.validation.status).toBe('verified');
    for (const id of ['ai-200-q001', 'ai-200-g002', 'ai-200-g003', 'ai-200-g004', 'ai-200-g005', 'ai-200-g006', 'ai-200-g007']) {
      expect(get(id).question.validation.status, id).toBe('unreviewed');
    }
    expect(content.questions).toHaveLength(8);
    expect(errors).toHaveLength(10);
    expect(errors.join('\n')).toContain('duplicate of ai-200-g001');
    expect(errors.join('\n')).toContain('does not exist');
  });

  it('survives a file that is not valid JSON', () => {
    const dir = writeContent({ questions: [generated(1)] });
    writeJson(dir, 'generated/ai-200-b.json', '{ half written');
    const content = loadContent(dir);
    expect(content.questions).toHaveLength(1);
    expect(content.issues.some((i) => i.file === 'generated/ai-200-b.json')).toBe(true);
  });

  it('starts empty when there is no content at all', () => {
    const content = loadContent(tempDir());
    expect(content.questions).toEqual([]);
    expect(content.certifications).toEqual([]);
  });
});

describe('evidence check', () => {
  it('asks Learn for markdown and refuses other hosts', () => {
    expect(markdownUrl('https://learn.microsoft.com/azure/x#section')).toBe(
      'https://learn.microsoft.com/azure/x?accept=text/markdown',
    );
    expect(() => markdownUrl('https://example.com/')).toThrow();
    expect(() => markdownUrl('http://learn.microsoft.com/')).toThrow();
  });

  it('matches quotes regardless of whitespace and inline markdown', () => {
    const page = 'Use the **az acr build**\ncommand to [build images](/x) in the `cloud`.';
    expect(quoteFound(page, 'az acr build command to build images in the cloud.')).toBe(true);
    expect(quoteFound(page, 'command to delete images')).toBe(false);
  });

  it('reports missing quotes and caches pages', async () => {
    const { content } = load({ questions: [generated(1), generated(2)] });
    const cache = tempDir();
    let fetched = 0;
    const fetcher = async () => {
      fetched += 1;
      return 'nothing relevant';
    };
    const report = await checkEvidence(content.questions, cache, fetcher);
    expect(report).toMatchObject({ checked: 2, pages: 1 });
    expect(report.failures).toHaveLength(2);
    await checkEvidence(content.questions, cache, fetcher);
    expect(fetched).toBe(1);
  });
});
