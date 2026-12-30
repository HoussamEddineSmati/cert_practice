import path from 'node:path';
import { loadConfig } from '../config.js';
import { checkEvidence } from '../content/evidence.js';
import { formatIssue, loadContent } from '../content/loader.js';

const args = process.argv.slice(2);
const unknown = args.filter((a) => a !== '--evidence');
if (unknown.length > 0) {
  console.error(`Unknown argument(s): ${unknown.join(' ')}. Usage: npm run check:content [-- --evidence]`);
  process.exit(2);
}

const config = loadConfig();
const { certifications, questions, groups, samples, issues } = loadContent(config.contentDir);

console.log(`Content directory: ${config.contentDir}`);
console.log(`${certifications.length} certification(s), ${questions.length} question(s), ${groups.length} group(s)\n`);

const count = <T>(items: T[], key: (item: T) => string): string => {
  const totals = new Map<string, number>();
  for (const item of items) totals.set(key(item), (totals.get(key(item)) ?? 0) + 1);
  return [...totals].sort().map(([name, n]) => `${name} ${n}`).join(', ');
};

for (const examCode of [...new Set(questions.map((q) => q.question.examCode))].sort()) {
  const bank = questions.map((q) => q.question).filter((q) => q.examCode === examCode);
  const eligible = bank.filter((q) => q.validation.status === 'verified' || q.validation.status === 'corrected');
  console.log(`${examCode}: ${bank.length} questions, ${eligible.length} eligible for exams`);
  console.log(`  status: ${count(bank, (q) => q.validation.status)}`);
  console.log(`  origin: ${count(bank, (q) => q.origin)}`);
  console.log(`  type:   ${count(bank, (q) => q.type)}`);
  if (eligible.length > 0) console.log(`  eligible by domain: ${count(eligible, (q) => q.domainId)}`);
  const unreviewed = bank.filter((q) => q.origin === 'imported' && q.validation.note === 'Not yet reviewed').length;
  if (unreviewed > 0) console.log(`  imported without a validation entry: ${unreviewed}`);
  console.log(`  free sample: ${samples.get(examCode)?.length ?? 0} question(s)`);
}

const errors = issues.filter((i) => i.level === 'error');
const warnings = issues.filter((i) => i.level === 'warning');
if (warnings.length > 0) console.log(`\n${warnings.length} warning(s):\n${warnings.map(formatIssue).join('\n')}`);
if (errors.length > 0) console.log(`\n${errors.length} error(s):\n${errors.map(formatIssue).join('\n')}`);

let evidenceFailures = 0;
if (args.includes('--evidence')) {
  const report = await checkEvidence(questions, path.join(config.rootDir, 'data', 'evidence-cache'));
  evidenceFailures = report.failures.length;
  console.log(`\nEvidence: ${report.checked} quote(s) on ${report.pages} page(s), ${evidenceFailures} problem(s)`);
  for (const failure of report.failures) console.log(`  [${failure.questionId}] ${failure.url}\n      ${failure.reason}`);
}

const failed = errors.length + evidenceFailures > 0;
const evidenceSummary = args.includes('--evidence') ? `, ${evidenceFailures} evidence problem(s)` : '';
console.log(`\n${failed ? 'FAILED' : 'OK'}: ${errors.length} error(s), ${warnings.length} warning(s)${evidenceSummary}`);
process.exitCode = failed ? 1 : 0;
