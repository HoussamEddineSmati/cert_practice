/**
 * The hosted driver: Turso (libSQL) over plain HTTP, so no native binary is loaded. Every statement,
 * batch, commit and rollback is one request.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient, type Client, type ResultSet } from '@libsql/client/http';
import { Database, MIGRATIONS, type Connection, type Driver, type Result, type Statement } from './database.js';

export interface TursoSettings {
  url: string;
  authToken: string;
}

export function tursoSettings(env: NodeJS.ProcessEnv): TursoSettings {
  const url = env.TURSO_DATABASE_URL?.trim();
  const authToken = env.TURSO_AUTH_TOKEN?.trim();
  if (!url || !authToken) {
    throw new Error('TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must both be set (see "Hosting on Vercel" in the README)');
  }
  return { url, authToken };
}

const REQUEST_TIMEOUT_MS = 30_000;
/** A hosted transaction may hold the write lock for 5 seconds, so a writer waits longer than that. */
const BUSY_DEADLINE_MS = 7_000;
const BUSY_DELAY_CAP_MS = 640;

/** The passing of time, which the tests fake. */
export interface Time {
  now(): number;
  sleep(ms: number): Promise<unknown>;
}

const realTime: Time = { now: () => performance.now(), sleep: (ms) => sleep(ms) };

/** Without `upgrade`, the database is opened as it is: nothing is created or migrated. */
export async function openHostedDatabase({ url, authToken }: TursoSettings, { upgrade = true } = {}): Promise<Database> {
  const hide = redactor(authToken);
  let client: Client;
  try {
    client = createClient({
      url,
      authToken,
      fetch: (request: Request) => fetch(request, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    });
  } catch (error) {
    throw hide(error);
  }
  return libsqlDatabase(client, hide, realTime, upgrade);
}

/** A database on any libSQL client, brought up to the current schema unless `upgrade` is off. */
export async function libsqlDatabase(
  client: Client,
  hide: Redactor = redactor(''),
  time = realTime,
  upgrade = true,
): Promise<Database> {
  const driver = libsqlDriver(client, hide, time);
  try {
    if (upgrade) await migrate(client, time);
  } catch (error) {
    client.close();
    throw hide(error);
  }
  return new Database(driver);
}

type Redactor = (error: unknown) => Error;

/**
 * Keeps only the text of a client error and the code of its cause ("fetch failed" alone says little),
 * without the token or credentials in an address: it can quote what the server answered, and it ends
 * up in the log.
 */
function redactor(token: string): Redactor {
  return (error) => {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof Error ? (error.cause as { code?: unknown } | undefined)?.code : undefined;
    const text = typeof code === 'string' && !message.includes(code) ? `${message} (${code})` : message;
    const safe = (token ? text.replaceAll(token, '[redacted]') : text)
      .replace(/(authToken=)[^&\s"']+/gi, '$1[redacted]')
      .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/?#\s"]*@/gi, '$1[redacted]@');
    return new Error(`Database: ${safe}`);
  };
}

/**
 * Another writer holds the database, a transaction ran out of time, or the server would not take another
 * one. In each case nothing was applied.
 */
const isBusy = (error: unknown): boolean =>
  error instanceof Error && /SQLITE_BUSY|database is locked|TRANSACTION_TIMEOUT|TRANSACTION_BUSY/i.test(error.message);

/** Runs `work` again while the database is busy, backing off, until the deadline has passed. */
async function retryWhenBusy<T>(time: Time, work: () => Promise<T>): Promise<T> {
  const deadline = time.now() + BUSY_DEADLINE_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const left = deadline - time.now();
      if (left <= 0 || !isBusy(error)) throw error;
      const delay = Math.min(20 * 2 ** attempt, BUSY_DELAY_CAP_MS) * (0.5 + Math.random());
      await time.sleep(Math.min(delay, left));
    }
  }
}

/** Plain objects keyed by column, as the local driver returns them. */
const toResult = ({ columns, rows, rowsAffected }: ResultSet): Result => ({
  rows: rows.map((row) => Object.fromEntries(columns.map((column, i) => [column, row[i]]))),
  changes: columns.length === 0 ? rowsAffected : 0,
});

const modeFor = (statements: Statement[]) => (statements.every((s) => /^\s*SELECT\b/i.test(s.sql)) ? 'deferred' : 'write');

function libsqlDriver(client: Client, hide: Redactor, time: Time): Driver {
  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw hide(error);
    }
  };

  return {
    execute: (statement) => retryWhenBusy(time, () => guard(async () => toResult(await client.execute(statement)))),
    batch: (statements) =>
      retryWhenBusy(time, () => guard(async () => (await client.batch(statements, modeFor(statements))).map(toResult))),
    transaction: (work) =>
      retryWhenBusy(time, async () => {
        const transaction = await guard(() => client.transaction('write'));
        const inside: Connection = {
          execute: (statement) => guard(async () => toResult(await transaction.execute(statement))),
          batch: (statements) => guard(async () => (await transaction.batch(statements)).map(toResult)),
        };
        try {
          const result = await work(inside);
          await guard(() => transaction.commit());
          return result;
        } catch (error) {
          // The first error is the one worth reporting.
          await transaction.rollback().catch(() => undefined);
          throw error;
        } finally {
          transaction.close();
        }
      }),
    close: async () => client.close(),
  };
}

/**
 * The version is kept in a table, since PRAGMA user_version is not promised over HTTP. Each step runs
 * in its own write transaction and reads the version again there, so that servers starting together
 * apply it once.
 */
async function migrate(client: Client, time: Time): Promise<void> {
  const known = (version: number): number => {
    if (version > MIGRATIONS.length) throw new Error(`Database version ${version} is newer than this server understands`);
    return version;
  };
  const read = 'SELECT MAX(version) AS version FROM schema_version';
  try {
    if (known(Number((await client.execute(read)).rows[0]?.version ?? 0)) === MIGRATIONS.length) return;
  } catch (error) {
    if (!(error instanceof Error && error.message.includes('no such table'))) throw error;
  }

  for (let done = false; !done; ) {
    done = await retryWhenBusy(time, async () => {
      const transaction = await client.transaction('write');
      try {
        await transaction.execute('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
        const version = known(Number((await transaction.execute(read)).rows[0]?.version ?? 0));
        const migration = MIGRATIONS[version];
        if (migration === undefined) return true;
        await transaction.executeMultiple(
          `${typeof migration === 'string' ? migration : migration.schema}
           DELETE FROM schema_version;
           INSERT INTO schema_version (version) VALUES (${version + 1});`,
        );
        await transaction.commit();
        return false;
      } finally {
        // Rolls back whatever was not committed.
        transaction.close();
      }
    });
  }
}
