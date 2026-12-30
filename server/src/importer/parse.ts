/** Parses the two supplied document layouts and cross-checks them against each other. */
import type { Answer, Option, QuestionType } from '../../../shared/contract.js';
import type { Block } from './docx.js';

export interface ImportedQuestion {
  id: string;
  number: number;
  topic: string;
  type: QuestionType;
  stem: string;
  options: Option[];
  selectCount: number | null;
  domainHeading: string;
  key: Answer;
  explanation: string;
}

export interface ImportedFile {
  examCode: string;
  sourceFiles: { questions: string; answers: string };
  questions: ImportedQuestion[];
}

interface RawQuestion {
  number: number;
  topic: string;
  domainHeading: string;
  stem: string[];
  options: { letter: string; text: string }[];
}

interface RawAnswer {
  number: number;
  topic: string;
  domainHeading: string;
  heading: string[];
  ticked: { letter: string; text: string }[];
  explanation: string[];
}

const QUESTION_HEADER = /^Question\s+(\d+)\s+\|\s+(.+?)\s*$/;
const ANSWER_HEADER = /^Question\s+(\d+)\s+—\s+Correct Answer:\s+([A-Z](?:\s*,\s*[A-Z])*)\s+\((.+)\)\s*$/;
const OPTION_LINE = /^☐\s+([A-Z])\.\s+([\s\S]*?)\s*$/;
const TICKED_LINE = /^✔\s+([A-Z])\.\s+([\s\S]*?)\s*$/;
const EXPLANATION_LINE = /^Explanation:\s*([\s\S]*?)\s*$/;
const DOMAIN_HEADING = /^(Domain\s+\d+:.+?)\s+\(Questions\s+(\d+)\s*[–-]\s*(\d+)(?:\s*\|[^)]*)?\)\s*$/;

interface DomainRange {
  heading: string;
  from: number;
  to: number;
}

function domainRange(block: Block): DomainRange | null {
  if (block.kind !== 'table' || block.rows.length !== 1 || block.rows[0]!.length !== 1) return null;
  const match = DOMAIN_HEADING.exec(block.rows[0]![0]!.trim());
  return match ? { heading: match[1]!, from: Number(match[2]), to: Number(match[3]) } : null;
}

function checkRange(number: number, range: DomainRange | null, errors: string[], file: string): void {
  if (!range) errors.push(`${file}: question ${number} appears before any domain heading`);
  else if (number < range.from || number > range.to) {
    errors.push(`${file}: question ${number} is outside the range of "${range.heading}" (${range.from}-${range.to})`);
  }
}

export function parseQuestionBlocks(blocks: Block[], errors: string[]): RawQuestion[] {
  const questions: RawQuestion[] = [];
  let current: RawQuestion | null = null;
  let range: DomainRange | null = null;
  // Blank paragraphs are held until more stem text shows that they are inside the stem.
  let blanks = 0;
  for (const block of blocks) {
    const heading = domainRange(block);
    if (heading) {
      range = heading;
      current = null;
      continue;
    }
    if (block.kind === 'table') {
      if (current) errors.push(`questions file: unexpected table inside question ${current.number}`);
      continue;
    }
    const text = block.text;
    if (text.trim() === '') {
      if (current && current.stem.length > 0 && current.options.length === 0) blanks += 1;
      continue;
    }
    const header = QUESTION_HEADER.exec(text);
    if (header) {
      current = { number: Number(header[1]), topic: header[2]!, domainHeading: range?.heading ?? '', stem: [], options: [] };
      checkRange(current.number, range, errors, 'questions file');
      questions.push(current);
      blanks = 0;
      continue;
    }
    if (!current) continue;
    const option = OPTION_LINE.exec(text);
    if (option) current.options.push({ letter: option[1]!, text: option[2]! });
    else if (current.options.length === 0) {
      current.stem.push(...Array<string>(blanks).fill(''), text.replace(/\s+$/, ''));
      blanks = 0;
    } else errors.push(`questions file: unexpected text after the options of question ${current.number}: ${text.slice(0, 80)}`);
  }
  return questions;
}

export function parseAnswerBlocks(blocks: Block[], errors: string[]): { summary: Map<number, string[]>; answers: RawAnswer[] } {
  const summary = new Map<number, string[]>();
  const answers: RawAnswer[] = [];
  let current: RawAnswer | null = null;
  let range: DomainRange | null = null;
  let blanks = 0;

  for (const block of blocks) {
    const heading = domainRange(block);
    if (heading) {
      range = heading;
      current = null;
      continue;
    }
    if (block.kind === 'table') {
      if (block.rows[0]?.[0]?.trim() === 'Q#') readSummaryTable(block.rows.slice(1), summary, errors);
      else if (current) errors.push(`answers file: unexpected table inside question ${current.number}`);
      continue;
    }
    const text = block.text;
    if (text.trim() === '') {
      if (current?.explanation.some((line) => line !== '')) blanks += 1;
      continue;
    }
    const header = ANSWER_HEADER.exec(text);
    if (header) {
      current = {
        number: Number(header[1]),
        topic: header[3]!.trim(),
        domainHeading: range?.heading ?? '',
        heading: header[2]!.split(',').map((s) => s.trim()),
        ticked: [],
        explanation: [],
      };
      checkRange(current.number, range, errors, 'answers file');
      answers.push(current);
      blanks = 0;
      continue;
    }
    if (/^Question\s+\d+/.test(text)) {
      errors.push(`answers file: unrecognised question heading: ${text.slice(0, 100)}`);
      current = null;
      continue;
    }
    if (!current) continue;
    const ticked = TICKED_LINE.exec(text);
    const explanation = EXPLANATION_LINE.exec(text);
    if (ticked) current.ticked.push({ letter: ticked[1]!, text: ticked[2]! });
    else if (explanation) current.explanation.push(explanation[1]!);
    else if (current.explanation.length > 0) {
      current.explanation.push(...Array<string>(blanks).fill(''), text.replace(/\s+$/, ''));
      blanks = 0;
    } else errors.push(`answers file: unexpected text in question ${current.number}: ${text.slice(0, 80)}`);
  }
  return { summary, answers };
}

function readSummaryTable(rows: string[][], summary: Map<number, string[]>, errors: string[]): void {
  for (const row of rows) {
    for (let i = 0; i < row.length; i += 2) {
      const numberText = row[i]!.trim();
      const answerText = (row[i + 1] ?? '').trim();
      if (numberText === '' && answerText === '') continue;
      const number = Number(numberText);
      if (!Number.isInteger(number) || !/^[A-Z](\s*,\s*[A-Z])*$/.test(answerText)) {
        errors.push(`answers file: unreadable summary table cell "${numberText}" / "${answerText}"`);
      } else if (summary.has(number)) {
        errors.push(`answers file: question ${number} is listed twice in the summary table`);
      } else {
        summary.set(number, answerText.split(',').map((s) => s.trim()));
      }
    }
  }
}

const sameLetters = (a: string[], b: string[]): boolean => [...a].sort().join() === [...b].sort().join();

export interface ImportSource {
  examCode: string;
  expectedCount: number;
  questionsFile: string;
  answersFile: string;
}

/** Returns the merged file plus every mismatch found. The caller must not write anything if `errors` is non-empty. */
export function buildImport(source: ImportSource, questionBlocks: Block[], answerBlocks: Block[]): { file: ImportedFile; errors: string[] } {
  const errors: string[] = [];
  const questions = parseQuestionBlocks(questionBlocks, errors);
  const { summary, answers } = parseAnswerBlocks(answerBlocks, errors);
  const { expectedCount } = source;

  for (const [label, count] of [
    ['questions file', questions.length],
    ['answers file', answers.length],
    ['summary table', summary.size],
  ] as const) {
    if (count !== expectedCount) errors.push(`${label}: expected ${expectedCount} questions, found ${count}`);
  }

  const answerByNumber = new Map(answers.map((a) => [a.number, a]));
  if (answerByNumber.size !== answers.length) errors.push('answers file: duplicate question numbers');

  const merged: ImportedQuestion[] = [];
  questions.forEach((question, index) => {
    const n = question.number;
    const fail = (message: string): void => void errors.push(`Q${n}: ${message}`);
    if (n !== index + 1) fail(`out of sequence (position ${index + 1})`);

    const answer = answerByNumber.get(n);
    const fromSummary = summary.get(n);
    if (!answer) return fail('missing from the answers file');
    if (!fromSummary) return fail('missing from the summary table');

    const letters = question.options.map((o) => o.letter).join('');
    if (letters !== 'ABCD') fail(`expected options A-D, found "${letters}"`);
    if (question.stem.length === 0) fail('empty stem');

    const ticked = answer.ticked.map((t) => t.letter);
    if (!sameLetters(fromSummary, answer.heading)) fail(`summary table says ${fromSummary}, heading says ${answer.heading}`);
    if (!sameLetters(fromSummary, ticked)) fail(`summary table says ${fromSummary}, tick marks say ${ticked}`);
    if (new Set(fromSummary).size !== fromSummary.length) fail('a correct answer is listed twice');

    for (const tick of answer.ticked) {
      const option = question.options.find((o) => o.letter === tick.letter);
      if (!option) fail(`ticked option ${tick.letter} does not exist`);
      else if (option.text !== tick.text) fail(`text of option ${tick.letter} differs between the two files`);
    }
    if (question.topic !== answer.topic) fail(`topic differs: "${question.topic}" / "${answer.topic}"`);
    if (question.domainHeading !== answer.domainHeading) fail('domain heading differs between the two files');

    const stem = question.stem.join('\n');
    const chooseTwo = /\(Choose two\.?\)/i.test(stem);
    if (chooseTwo !== (fromSummary.length === 2) || fromSummary.length > 2) {
      fail(`"(Choose two.)" ${chooseTwo ? 'present' : 'absent'} but the key has ${fromSummary.length} answer(s)`);
    }
    const explanation = answer.explanation.join('\n');
    if (explanation === '') fail('missing explanation');

    const multiple = fromSummary.length > 1;
    merged.push({
      id: `${source.examCode.toLowerCase()}-q${String(n).padStart(3, '0')}`,
      number: n,
      topic: question.topic,
      type: multiple ? 'multiple' : 'single',
      stem,
      options: question.options.map((o) => ({ id: o.letter.toLowerCase(), text: o.text })),
      selectCount: multiple ? fromSummary.length : null,
      domainHeading: question.domainHeading,
      key: { type: 'choice', optionIds: [...fromSummary].sort().map((l) => l.toLowerCase()) },
      explanation,
    });
  });

  return {
    file: {
      examCode: source.examCode,
      sourceFiles: { questions: source.questionsFile, answers: source.answersFile },
      questions: merged,
    },
    errors,
  };
}
