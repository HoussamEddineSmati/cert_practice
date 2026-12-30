/** Turns word/document.xml into an ordered list of paragraphs and tables. */
import { readZipEntry } from './zip.js';

interface XmlNode {
  name: string;
  attrs: string;
  children: (XmlNode | string)[];
}

export type Block =
  | { kind: 'paragraph'; text: string }
  | { kind: 'table'; rows: string[][] };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (match, body: string) => {
    if (body.startsWith('#x')) return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    if (body.startsWith('#')) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    return ENTITIES[body] ?? match;
  });
}

function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: '#root', attrs: '', children: [] };
  const stack: XmlNode[] = [root];
  const token = /<\?[^>]*\?>|<!--[\s\S]*?-->|<(\/?)([\w:.-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  for (const match of xml.matchAll(token)) {
    const [, closing, name, attrs, selfClosing, text] = match;
    const parent = stack[stack.length - 1]!;
    if (text !== undefined) {
      parent.children.push(text);
    } else if (name !== undefined) {
      if (closing) {
        stack.pop();
      } else {
        const node: XmlNode = { name, attrs: attrs ?? '', children: [] };
        parent.children.push(node);
        if (!selfClosing) stack.push(node);
      }
    }
  }
  return root;
}

const elements = (node: XmlNode): XmlNode[] => node.children.filter((c): c is XmlNode => typeof c !== 'string');

function find(node: XmlNode, name: string): XmlNode | undefined {
  for (const child of elements(node)) {
    if (child.name === name) return child;
    const nested = find(child, name);
    if (nested) return nested;
  }
  return undefined;
}

const child = (node: XmlNode | undefined, name: string): XmlNode | undefined => node && elements(node).find((c) => c.name === name);
const attribute = (node: XmlNode | undefined, name: string): string | undefined =>
  node && new RegExp(`\\b${name}="([^"]*)"`).exec(node.attrs)?.[1];

/** Markers without content that Word may put between any two elements. */
const MARKERS = new Set(['w:bookmarkStart', 'w:bookmarkEnd', 'w:proofErr']);

/** Content that would be dropped or changed without notice if it were read as plain text. */
const UNSUPPORTED = new Map([
  ['m:oMath', 'equation'],
  ['m:oMathPara', 'equation'],
  ['w:drawing', 'drawing'],
  ['w:pict', 'drawing'],
  ['w:object', 'embedded object'],
  ['mc:AlternateContent', 'drawing or text box'],
  ['w:sym', 'symbol character'],
]);

/** The elements among a node's children; anything not listed is an error, never skipped silently. */
function expectChildren(node: XmlNode, allowed: readonly string[]): XmlNode[] {
  return elements(node).filter((c) => {
    if (MARKERS.has(c.name)) return false;
    if (!allowed.includes(c.name)) {
      throw new Error(`Unsupported ${UNSUPPORTED.get(c.name) ?? 'element'} (${c.name}) in ${node.name}; text would be lost`);
    }
    return true;
  });
}

/** "0" is Word's way of saying that a paragraph is not numbered. */
const numberingOf = (properties: XmlNode | undefined): string | undefined =>
  attribute(child(child(properties, 'w:numPr'), 'w:numId'), 'w:val');

/** Whether a paragraph gets a number or bullet that Word generates, from itself or from its style. */
type IsNumbered = (paragraph: XmlNode) => boolean;

function numberingRule(stylesXml: string | null): IsNumbered {
  const styles = new Map<string, XmlNode>();
  let fallback: string | undefined;
  const root = stylesXml === null ? undefined : find(parseXml(stylesXml), 'w:styles');
  for (const style of root ? elements(root).filter((s) => s.name === 'w:style') : []) {
    const id = attribute(style, 'w:styleId');
    if (id === undefined) continue;
    styles.set(id, style);
    if (attribute(style, 'w:type') === 'paragraph' && attribute(style, 'w:default') === '1') fallback = id;
  }
  const fromStyle = (id: string | undefined, seen: Set<string>): string | undefined => {
    const style = id === undefined || seen.has(id) ? undefined : styles.get(id);
    if (!style) return undefined;
    seen.add(id!);
    return numberingOf(child(style, 'w:pPr')) ?? fromStyle(attribute(child(style, 'w:basedOn'), 'w:val'), seen);
  };
  return (paragraph) => {
    const properties = child(paragraph, 'w:pPr');
    const styleId = attribute(child(properties, 'w:pStyle'), 'w:val') ?? fallback;
    const numId = numberingOf(properties) ?? fromStyle(styleId, new Set());
    return numId !== undefined && numId !== '0';
  };
}

/** Text of a paragraph exactly as typed, including manual line breaks and tabs. */
function paragraphText(paragraph: XmlNode, isNumbered: IsNumbered): string {
  if (isNumbered(paragraph)) throw new Error('Unsupported automatic numbering or bullets in document; the numbers would be lost');
  let out = '';
  const walk = (node: XmlNode): void => {
    for (const child of elements(node)) {
      switch (child.name) {
        case 'w:pPr':
        case 'w:rPr':
          break;
        case 'w:t':
          out += decodeEntities(child.children.filter((c): c is string => typeof c === 'string').join(''));
          break;
        case 'w:br':
          if (!/w:type="(page|column)"/.test(child.attrs)) out += '\n';
          break;
        case 'w:cr':
          out += '\n';
          break;
        case 'w:tab':
          out += '\t';
          break;
        case 'w:noBreakHyphen':
          out += '\u2011';
          break;
        default: {
          const unsupported = UNSUPPORTED.get(child.name);
          if (unsupported) throw new Error(`Unsupported ${unsupported} (${child.name}) in document; text would be lost`);
          walk(child);
        }
      }
    }
  };
  walk(paragraph);
  return out;
}

function optionalEntry(file: Buffer, name: string): string | null {
  try {
    return readZipEntry(file, name).toString('utf8');
  } catch (error) {
    if ((error as Error).message.startsWith('ZIP entry not found')) return null;
    throw error;
  }
}

export function readDocxBlocks(file: Buffer): Block[] {
  const root = parseXml(readZipEntry(file, 'word/document.xml').toString('utf8'));
  const body = find(root, 'w:body');
  if (!body) throw new Error('word/document.xml has no body');
  const isNumbered = numberingRule(optionalEntry(file, 'word/styles.xml'));
  const text = (paragraph: XmlNode) => paragraphText(paragraph, isNumbered);

  const cellText = (cell: XmlNode) =>
    expectChildren(cell, ['w:tcPr', 'w:p'])
      .filter((c) => c.name === 'w:p')
      .map(text)
      .join('\n');
  const rowCells = (row: XmlNode) =>
    expectChildren(row, ['w:trPr', 'w:tblPrEx', 'w:tc'])
      .filter((c) => c.name === 'w:tc')
      .map(cellText);

  const blocks: Block[] = [];
  for (const node of expectChildren(body, ['w:p', 'w:tbl', 'w:sectPr'])) {
    if (node.name === 'w:p') {
      blocks.push({ kind: 'paragraph', text: text(node) });
    } else if (node.name === 'w:tbl') {
      const rows = expectChildren(node, ['w:tblPr', 'w:tblGrid', 'w:tr'])
        .filter((row) => row.name === 'w:tr')
        .map(rowCells);
      blocks.push({ kind: 'table', rows });
    }
  }
  return blocks;
}
