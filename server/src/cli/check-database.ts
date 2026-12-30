/**
 * Prepares the Turso database named by TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (environment or root
 * .env) and checks that it works. Safe to repeat: the only rows it adds it removes again, and it never
 * touches accounts or attempts.
 */
import { randomUUID } from 'node:crypto';
import { loadConfig, loadEnvFile } from '../config.js';
import { loadContent } from '../content/loader.js';
import { MIGRATIONS } from '../db/database.js';
import { openHostedDatabase, tursoSettings } from '../db/hosted.js';
import { BankRepository } from '../repo/bank.js';

const ensure = (passed: boolean, what: string): void => {
  if (!passed) throw new Error(`Check failed: ${what}`);
};

try {
  loadEnvFile();
  const turso = tursoSettings(process.env);
  const db = await openHostedDatabase(turso);
  try {
    console.log(`Connected to ${URL.parse(turso.url)?.host ?? 'the database'}; schema version ${MIGRATIONS.length}`);

    const content = loadContent(loadConfig().contentDir);
    const { written } = await new BankRepository(db).seed(content);
    console.log(`Question bank: ${content.questions.length} questions, ${written ? 'written' : 'already up to date'}`);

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
