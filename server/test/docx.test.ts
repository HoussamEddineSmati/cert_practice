/** The importer on small documents built here, so that each rule has a case of its own. */
import { describe, expect, it } from 'vitest';
import { readDocxBlocks, type Block } from '../src/importer/docx.js';
import { buildImport } from '../src/importer/parse.js';

/** A ZIP with stored (uncompressed) entries, which is all the reader needs. */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const file = Buffer.from(name);
    const data = Buffer.from(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(file.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(file.length, 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, file, data);
    central.push(header, file);
    offset += 30 + file.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const docx = (body: string, styles?: string): Buffer =>
  zip({
    'word/document.xml': `<?xml version="1.0"?><w:document><w:body>${body}<w:sectPr/></w:body></w:document>`,
    ...(styles === undefined ? {} : { 'word/styles.xml': `<w:styles>${styles}</w:styles>` }),
  });

const run = (inner: string) => `<w:p><w:r>${inner}</w:r></w:p>`;
const t = (text: string) => `<w:t xml:space="preserve">${text}</w:t>`;
const numbering = (id: number) => `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr>`;
const style = (id: string, inner: string, extra = '') => `<w:style w:type="paragraph" w:styleId="${id}"${extra}>${inner}</w:style>`;
const styled = (id: string, properties = '') => `<w:p><w:pPr><w:pStyle w:val="${id}"/>${properties}</w:pPr><w:r>${t('x')}</w:r></w:p>`;
const styles = [
  style('Normal', '', ' w:default="1"'),
  style('List', `<w:pPr>${numbering(3)}</w:pPr>`),
  style('Child', '<w:basedOn w:val="List"/>'),
].join('');

describe('reading document text', () => {
  it('keeps tabs', () => {
    expect(readDocxBlocks(docx(run(`${t('a')}<w:tab/>${t('b')}`)))).toEqual([{ kind: 'paragraph', text: 'a\tb' }]);
  });

  it('keeps manual line breaks', () => {
    expect(readDocxBlocks(docx(run(`${t('a')}<w:br/>${t('b')}`)))).toEqual([{ kind: 'paragraph', text: 'a\nb' }]);
  });

  it('allows markers, unused list styles and numbering switched off', () => {
    const body = `<w:bookmarkStart w:id="1"/>${styled('Normal')}<w:bookmarkEnd w:id="1"/>${styled('List', numbering(0))}`;
    expect(readDocxBlocks(docx(body, styles))).toHaveLength(2);
  });

  const table = (cell: string) => `<w:tbl><w:tblPr/><w:tr><w:tc><w:tcPr/>${cell}</w:tc></w:tr></w:tbl>`;

  it.each<[string, string, RegExp]>([
    ['an unknown body element', `<w:sdt><w:sdtContent>${run(t('x'))}</w:sdtContent></w:sdt>`, /element \(w:sdt\)/],
    ['a table inside a cell', table(table('<w:p/>')), /element \(w:tbl\)/],
    ['an equation', '<w:p><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></w:p>', /equation/],
    ['an equation block in the body', '<m:oMathPara/>', /equation/],
    ['a drawing', run('<w:drawing><wp:inline/></w:drawing>'), /drawing/],
    ['a picture in a table', table(run('<w:pict/>')), /drawing/],
    ['a text box', run('<mc:AlternateContent/>'), /drawing or text box/],
    ['direct numbering', `<w:p><w:pPr>${numbering(1)}</w:pPr><w:r>${t('x')}</w:r></w:p>`, /numbering/],
    ['a numbered style', styled('List'), /numbering/],
    ['a style based on a numbered one', styled('Child'), /numbering/],
  ])('fails on %s', (_label, body, message) => {
    expect(() => readDocxBlocks(docx(body, styles))).toThrow(message);
  });
});

describe('blank paragraphs', () => {
  const p = (text: string): Block => ({ kind: 'paragraph', text });
  const heading: Block = { kind: 'table', rows: [['Domain 1: Things  (Questions 1–1)']] };
  const options = ['A. one', 'B. two', 'C. three', 'D. four'].map((o) => p(`☐  ${o}`));

  it('are kept inside stems and explanations, and only there', () => {
    const questions = [heading, p('Question 1   |   Topic'), p(''), p('First'), p(''), p(' '), p('Second'), p(''), ...options, p('')];
    const answers: Block[] = [
      { kind: 'table', rows: [['Q#', 'Ans'], ['1', 'B']] },
      heading,
      p('Question 1  —  Correct Answer: B   (Topic)'),
      p(''),
      p('✔ B. two'),
      p(''),
      p('Explanation: because'),
      p(''),
      p('and also'),
      p(''),
    ];
    const { file, errors } = buildImport({ examCode: 'AI-200', expectedCount: 1, questionsFile: 'q', answersFile: 'a' }, questions, answers);
    expect(errors).toEqual([]);
    expect(file.questions[0]).toMatchObject({ stem: 'First\n\n\nSecond', explanation: 'because\n\nand also' });
  });
});
