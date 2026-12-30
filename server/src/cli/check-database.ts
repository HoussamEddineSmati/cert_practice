/**
 * Prepares the Turso database named by TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (environment or root
 * .env), checks that it works, and compares every row of the question bank with the content files and
 * admin imports, repairing any difference. Safe to repeat: it never touches accounts or attempts.
 * It is the only thing that changes a hosted question bank: the hosted server only fills an empty one.
 * It writes nothing when the content has errors, nor, without --allow-removals, when an exam would lose
 * every question it has from the content.
 */
import { randomUUID } from 'node:crypto';
import { loadConfig, loadEnvFile } from '../config.js';
import { MIGRATIONS } from '../db/database.js';
import { openHostedDatabase, tursoSettings } from '../db/hosted.js';
import { describeComparison, describeImports } from '../repo/bank.js';
import { releaseBank } from '../services/release.js';

const ensure = (passed: boolean, what: string): void => {
  if (!passed) throw new Error(`Check failed: ${what}`);
};

const args = process.argv.slice(2);
const unknown = args.filter((a) => a !== '--allow-removals');
if (unknown.length > 0) {
  console.error(`Unknown argument(s): ${unknown.join(' ')}. Usage: npm run check:database [-- --allow-removals]`);
  process.exit(2);
}

try {
  loadEnvFile();
  const turso = tursoSettings(process.env);
  const { db, content, report } = await releaseBank({
    contentDir: loadConfig().contentDir,
    openStored: () => openHostedDatabase(turso, { upgrade: false }),
    open: () => openHostedDatabase(turso),
    allowRemovals: args.includes('--allow-removals'),
  });
  try {
    console.log(`Connected to ${URL.parse(turso.url)?.host ?? 'the database'}; schema version ${MIGRATIONS.length}`);
    console.log(`Question bank: ${content.questions.length} questions in the content files`);
    console.log(describeComparison(report));
    for (const { text } of describeImports(report)) console.log(text);

    const key = `check-${randomUUID()}`;
    const read = async () => (await db.get('SELECT value FROM bank_state WHERE key = ?', key))?.value;
    const write = () => db.run('INSERT INTO bank_state (key, value) VALUES (?, ?)', key, 'scratch');
    try {
      await write();
      ensure((await read()) === 'scratch', 'a written row could not be read back');
      await db.run('DELETE FROM bank_state WHERE key = ?', key);

      const stop = new Error('roll back');
      await db
        .transaction(async () => {
          await write();
          ensure((await read()) === 'scratch', 'a row written in a transaction was not visible in it');
          throw stop;
        })
        .catch((error: unknown) => {
          if (error !== stop) throw error;
        });
      ensure((await read()) === undefined, 'a rolled back row is still there');
    } finally {
      await db.run('DELETE FROM bank_state WHERE key = ?', key);
    }
    console.log('Write, read and rollback: OK');
    console.log('\nOK: the database is ready');
  } finally {
    await db.close();
  }
} catch (error) {
  console.error(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
