/**
 * Which database the tests run on. TEST_DRIVER=libsql (the `libsql` project in vitest.config.ts) uses the
 * hosted driver on the real @libsql/client: an embedded file, or the server at LIBSQL_TEST_URL (with
 * `--no-file-parallelism`, since every test database is then that one server, emptied).
 */
import { createClient as createFileClient } from '@libsql/client';
import { createClient as createHttpClient, type Client, type InStatement, type ResultSet } from '@libsql/client/http';
import { openDatabase, type Database, type Row } from '../src/db/database.js';
import { libsqlDatabase } from '../src/db/hosted.js';

export const hosted = process.env.TEST_DRIVER === 'libsql';
const SERVER = process.env.LIBSQL_TEST_URL;

/** The test database the server at LIBSQL_TEST_URL currently holds. */
let held: string | undefined;

/** One queue per database file, shared by every client of it. */
const writers = new Map<string, Promise<unknown>>();

/** Resolves once the caller's turn has come, with the function that ends it. */
async function turn(file: string): Promise<() => void> {
  const before = writers.get(file);
  let done!: () => void;
  writers.set(file, new Promise<void>((resolve) => (done = resolve)));
  await before;
  return done;
}

/**
 * A server makes a writer wait while another holds the database. The embedded engine cannot (waiting
 * would block the one thread both are on) and can leave its connection unusable after SQLITE_BUSY, so
 * the stand-in queues writers itself. Reads go straight through, as they do on a server.
 */
function queuingWriters(file: string, client: Client): Client {
  const waiting = async <T>(work: () => Promise<T>): Promise<T> => {
    const done = await turn(file);
    try {
      return await work();
    } finally {
      done();
    }
  };
  const reads = (statement: InStatement) => /^\s*SELECT\b/i.test(typeof statement === 'string' ? statement : statement.sql);
  const execute = client.execute.bind(client) as (statement: InStatement) => Promise<ResultSet>;
  const batch = client.batch.bind(client);
  const transaction = client.transaction.bind(client);
  client.execute = (statement: InStatement) => (reads(statement) ? execute(statement) : waiting(() => execute(statement)));
  client.batch = (statements, mode) => (mode === 'deferred' ? batch(statements, mode) : waiting(() => batch(statements, mode)));
  client.transaction = (async (mode) => {
    const done = await turn(file);
    const opened = await transaction(mode).catch((error: unknown) => {
      done();
      throw error;
    });
    const close = opened.close.bind(opened);
    opened.close = () => {
      close();
      done();
    };
    return opened;
  }) as Client['transaction'];
  return client;
}

/** A bare client of the database a test path stands for, to prepare one as something else left it. */
export async function connect(dbPath: string): Promise<Client> {
  if (!SERVER) {
    const file = dbPath.replaceAll('\\', '/');
    return queuingWriters(file, createFileClient({ url: `file:${file}` }));
  }
  const client = createHttpClient({ url: SERVER });
  if (held !== dbPath) {
    const { rows } = await client.execute(
      `SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type DESC`,
    );
    // `migrate` turns foreign keys off, so the order of the drops does not matter.
    await client.migrate(rows.map((r) => `DROP ${String(r.type)} IF EXISTS "${String(r.name)}"`));
    held = dbPath;
  }
  return client;
}

export async function openTestDatabase(dbPath: string): Promise<Database> {
  return hosted ? libsqlDatabase(await connect(dbPath)) : openDatabase(dbPath);
}

/** Options for `buildApp`: empty for the local driver, which opens `config.dbPath` itself. */
export const databaseFor = (dbPath: string): { database?: () => Promise<Database> } =>
  hosted ? { database: () => openTestDatabase(dbPath) } : {};

/** Looks into a database from outside the app. */
export async function query<T = Row>(dbPath: string, sql: string): Promise<T[]> {
  const db = await openTestDatabase(dbPath);
  try {
    return (await db.all(sql)) as T[];
  } finally {
    await db.close();
  }
}
