import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readDocxBlocks } from './docx.js';
import { buildImport, type ImportedFile, type ImportSource } from './parse.js';

const pair = (examCode: string, expectedCount = 150): ImportSource => ({
  examCode,
  expectedCount,
  questionsFile: `Azure_${examCode}_Practice_Exam_Questions.docx`,
  answersFile: `Azure_${examCode}_Practice_Exam_Answers.docx`,
});

export const SOURCES: ImportSource[] = [
  pair('AI-200', 150),
  pair('AI-901', 160),
  pair('AZ-900', 150),
  pair('DP-900', 150),
  pair('AZ-104', 150),
  pair('AI-103', 150),
  pair('AI-300', 150),
  pair('AZ-700', 150),
  pair('DP-300', 150),
  pair('DP-420', 150),
  pair('DP-750', 150),
  pair('DP-800', 150),
  pair('SC-500', 150),
  pair('AZ-802', 150),
];

/**
 * Reads every present source pair, validates everything, and only then writes. An exam with neither
 * document is skipped; one with only one of them is an error, and so is finding no document at all.
 */
export function importDocx(sourceDir: string, outputDir: string): { files: ImportedFile[]; skipped: string[]; errors: string[] } {
  const files: ImportedFile[] = [];
  const skipped: string[] = [];
  const errors: string[] = [];
  for (const source of SOURCES) {
    const qPath = path.join(sourceDir, source.questionsFile);
    const aPath = path.join(sourceDir, source.answersFile);
    const missing = [source.questionsFile, source.answersFile].filter((name) => !existsSync(path.join(sourceDir, name)));
    if (missing.length === 2) {
      skipped.push(source.examCode);
      continue;
    }
    if (missing.length === 1) {
      errors.push(`${source.examCode} ${missing[0]} is missing, although the other document of the pair is there`);
      continue;
    }
    const read = (p: string) => readDocxBlocks(readFileSync(p));
    const result = buildImport(source, read(qPath), read(aPath));
    files.push(result.file);
    errors.push(...result.errors.map((e) => `${source.examCode} ${e}`));
  }
  if (skipped.length === SOURCES.length) errors.push(`no source documents found in ${sourceDir}`);
  if (errors.length === 0) {
    mkdirSync(outputDir, { recursive: true });
    for (const file of files) {
      const target = path.join(outputDir, `${file.examCode.toLowerCase()}.imported.json`);
      writeFileSync(`${target}.tmp`, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
      renameSync(`${target}.tmp`, target);
    }
  }
  return { files, skipped, errors };
}
