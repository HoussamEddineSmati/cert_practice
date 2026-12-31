/**
 * What `check:database` refuses to put into a stored bank. Always on the hosted driver, which is the only
 * one the command uses.
 */
import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { MIGRATIONS } from '../src/db/database.js';
import { libsqlDatabase } from '../src/db/hosted.js';
import { releaseBank } from '../src/services/release.js';
import { connect } from './driver.js';
import { generated, imported, many, OTHER, overlayEntry, tempDir, writeContent, writeJson, type Fixture } from './helpers.js';

// No removeTempDirs: libSQL keeps its files open, and global-setup removes them at the end.

const fixture: Fixture = { questions: many(1, 3), imported: [imported(1)], overlay: [overlayEntry(1)] };

/** `fixture` on disk, with a second exam in a file of its own. */
function content(extra: Fixture = {}): string {
  const dir = writeContent({ ...fixture, ...extra });
  const questions = [generated(1, { examCode: OTHER }), generated(2, { examCode: OTHER })];
  writeJson(dir, 'generated/az-900-a.json', { examCode: OTHER, groups: [], questions });
  return dir;
}

const database = () => path.join(tempDir(), 'release.db');

function release(contentDir: string, dbPath: string, allowRemovals = false) {
  const openStored = vi.fn(async () => libsqlDatabase(await connect(dbPath), undefined, undefined, false));
  const open = vi.fn(async () => libsqlDatabase(await connect(dbPath)));
  const run = async () => {
    const { db, report } = await releaseBank({ contentDir, openStored, open, allowRemovals });
    await db.close();
    return report;
  };
  return { run, openStored, open };
}

/** The schema and every row of the database. */
async function dump(dbPath: string) {
  const client = await connect(dbPath);
  try {
    const schema = (await client.execute('SELECT type, name FROM sqlite_master ORDER BY name')).rows;
    const tables = schema.filter((r) => r.type === 'table').map((r) => String(r.name));
    const rows: Record<string, unknown> = {};
    for (const table of tables) rows[table] = (await client.execute(`SELECT rowid, * FROM "${table}" ORDER BY rowid`)).rows;
    return JSON.stringify({ schema, rows });
  } finally {
    client.close();
  }
}

async function released() {
  const dbPath = database();
  await release(content(), dbPath).run();
  return { dbPath, before: await dump(dbPath) };
}

const ids = async (dbPath: string) => {
  const client = await connect(dbPath);
  try {
    return (await client.execute('SELECT id FROM questions ORDER BY id')).rows.map((r) => String(r.id));
  } finally {
    client.close();
  }
};

const damaged: [string, () => string, string][] = [
  ['a question file is malformed', () => withFile('questions/ai-200.imported.json', '{'), 'questions/ai-200.imported.json'],
  ['an overlay is malformed', () => withFile('validation/ai-200-001.json', '{'), 'validation/ai-200-001.json'],
  ['the catalog is malformed', () => withFile('catalog.json', '{'), 'catalog.json'],
  ['the content folder is empty', () => tempDir(), 'catalog.json'],
];

function withFile(name: string, text: string): string {
  const dir = content();
  writeJson(dir, name, text);
  return dir;
}

describe('releasing content with errors', () => {
  it.each(damaged)('writes nothing when %s, also if removals are allowed', async (_label, directory, file) => {
    const { dbPath, before } = await released();
    for (const allowRemovals of [false, true]) {
      const attempt = release(directory(), dbPath, allowRemovals);
      await expect(attempt.run()).rejects.toThrow(new RegExp(`Nothing was written[\\s\\S]*ERROR ${file}`));
      // Refused before the database is even opened, so before any migration.
      expect(attempt.openStored).not.toHaveBeenCalled();
      expect(attempt.open).not.toHaveBeenCalled();
    }
    expect(await dump(dbPath)).toBe(before);
  });

  it('is what the command does, without asking the database anything', async () => {
    let requests = 0;
    const server = createServer((_request, response) => {
      requests += 1;
      response.writeHead(500).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      // Set here, these win over a root .env.
      const env = {
        ...process.env,
        TURSO_DATABASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        TURSO_AUTH_TOKEN: 'test-token',
        CONTENT_DIR: withFile('catalog.json', '{'),
      };
      const cwd = fileURLToPath(new URL('..', import.meta.url));
      const { code, output } = await new Promise<{ code: unknown; output: string }>((resolve) =>
        execFile(process.execPath, ['--import', 'tsx', 'src/cli/check-database.ts'], { cwd, env }, (error, stdout, stderr) =>
          resolve({ code: error?.code, output: stdout + stderr }),
        ),
      );
      expect(code).toBe(1);
      expect(output).toContain('Nothing was written');
      expect(output).toContain('ERROR catalog.json');
      expect(requests).toBe(0);
    } finally {
      server.close();
    }
  });
});

describe('releasing content that lacks an exam', () => {
  const lacking = () => {
    const dir = content();
    rmSync(path.join(dir, 'generated/az-900-a.json'));
    return dir;
  };

  it('writes nothing and names the exam and how many questions it has', async () => {
    const { dbPath, before } = await released();
    const attempt = release(lacking(), dbPath);
    await expect(attempt.run()).rejects.toThrow(/Nothing was written.*AZ-900 \(2 stored\).*--allow-removals/);
    expect(attempt.open).not.toHaveBeenCalled();
    expect(await dump(dbPath)).toBe(before);
  });

  it('refuses before a schema upgrade', async () => {
    const { dbPath } = await released();
    const client = await connect(dbPath);
    // As the version before this one left it.
    await client.executeMultiple(
      `DROP INDEX user_sessions_id;
       DROP INDEX user_sessions_expiry;
       DROP INDEX oauth_flows_expiry;
       DROP INDEX pending_links_expiry;
       DROP INDEX email_tokens_expiry;
       DROP TABLE unsubscribe_tokens;
       DROP TABLE study_plans;
       DROP TABLE admin_log;
       DROP TABLE recovery_codes;
       ALTER TABLE attempt_items DROP COLUMN checked_at;
       ALTER TABLE users DROP COLUMN two_factor_secret;
       ALTER TABLE users DROP COLUMN two_factor_enabled_at;
       ALTER TABLE users DROP COLUMN two_factor_step;
       ALTER TABLE users DROP COLUMN reminded_on;
       ALTER TABLE user_sessions DROP COLUMN id;
       ALTER TABLE user_sessions DROP COLUMN last_seen_at;
       ALTER TABLE user_sessions DROP COLUMN device;
       ALTER TABLE user_sessions DROP COLUMN two_factor_at;
       UPDATE schema_version SET version = ${MIGRATIONS.length - 1};`,
    );
    client.close();
    const before = await dump(dbPath);
    await expect(release(lacking(), dbPath).run()).rejects.toThrow('AZ-900');
    expect(await dump(dbPath)).toBe(before);
  });

  it('goes through with --allow-removals', async () => {
    const { dbPath } = await released();
    const report = await release(lacking(), dbPath, true).run();
    expect(report.rows.removed).toBe(2);
    expect((await ids(dbPath)).filter((id) => id.startsWith('az-900'))).toEqual([]);
  });
});

describe('releasing sound content', () => {
  it('fills a database that has nothing yet', async () => {
    const dbPath = database();
    expect((await release(content(), dbPath).run()).rows.written).toBe(6);
  });

  it('updates a question and removes single ones without a flag', async () => {
    const { dbPath } = await released();
    const questions = [generated(1, { stem: 'Reworded' }), generated(2)];
    const report = await release(content({ questions }), dbPath).run();
    expect(report.rows).toMatchObject({ written: 1, removed: 1 });
    expect(await ids(dbPath)).toEqual(['ai-200-g001', 'ai-200-g002', 'ai-200-q001', 'az-900-g001', 'az-900-g002']);
  });
});
