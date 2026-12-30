import path from 'node:path';
import { loadConfig } from '../config.js';
import { importDocx } from '../importer/import.js';

const config = loadConfig();
try {
  const { files, skipped, errors } = importDocx(config.rootDir, path.join(config.contentDir, 'questions'));
  if (skipped.length > 0) console.log(`Skipped, no documents: ${skipped.join(', ')}`);
  if (errors.length > 0) {
    console.error(`Import FAILED with ${errors.length} error(s); nothing was written:`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exitCode = 1;
  } else {
    for (const file of files) {
      const multiple = file.questions.filter((q) => q.type === 'multiple').length;
      console.log(`${file.examCode}: ${file.questions.length} questions (${multiple} with two answers) written`);
    }
  }
} catch (error) {
  console.error(`Import FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
