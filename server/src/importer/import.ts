import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readDocxBlocks } from './docx.js';
import { buildImport, type ImportedFile, type ImportSource } from './parse.js';

export const SOURCES: ImportSource[] = [
  {
    examCode: 'AI-200',
    expectedCount: 150,
    questionsFile: 'Azure_AI-200_Practice_Exam_Questions.docx',
    answersFile: 'Azure_AI-200_Practice_Exam_Answers.docx',
  },
  {
    examCode: 'AI-901',
    expectedCount: 160,
    questionsFile: 'Azure_AI-901_Practice_Exam_Questions.docx',
    answersFile: 'Azure_AI-901_Practice_Exam_Answers.docx',
  },
];

/** Reads every source, validates everything, and only then writes. */
export function importDocx(sourceDir: string, outputDir: string): { files: ImportedFile[]; errors: string[] } {
  const files: ImportedFile[] = [];
  const errors: string[] = [];
  for (const source of SOURCES) {
    const read = (name: string) => readDocxBlocks(readFileSync(path.join(sourceDir, name)));
    const result = buildImport(source, read(source.questionsFile), read(source.answersFile));
    files.push(result.file);
    errors.push(...result.errors.map((e) => `${source.examCode} ${e}`));
  }
  if (errors.length === 0) {
    mkdirSync(outputDir, { recursive: true });
    for (const file of files) {
      const target = path.join(outputDir, `${file.examCode.toLowerCase()}.imported.json`);
      writeFileSync(`${target}.tmp`, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
      renameSync(`${target}.tmp`, target);
    }
  }
  return { files, errors };
}
