/**
 * The server under load, started by run.ts in a process of its own: the built server in its hosted,
 * public configuration, on the hosted database driver. The database is an embedded libSQL file, or the
 * server at LIBSQL_TEST_URL, which is emptied (see ../driver.ts). Every request to it is counted here.
 */
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import type { Client, InStatement, ResultSet, Transaction } from '@libsql/client/http';
import { connect } from '../driver.js';
import { delayer } from './delay.js';
import { rowMeter, type Rows } from './rows.js';

export interface ServerSettings {
  dbPath: string;
  webDist: string;
  /** The round trip to the database that every request to it takes. */
  latencyMs: number;
  /** Estimate rows read and written, which costs extra queries: only for measuring one user. */
  rows: boolean;
}

export interface Stats extends Rows {
  /** Requests to the database: statements, batches, commits and rollbacks. */
  requests: number;
  /** The share of the time the server's one thread was busy, the embedded database's work included. */
  busy: number;
  peakMemoryMB: number;
  errors: string[];
  unmodelled: string[];
}

export const SITE = 'https://practice.example';

const settings = JSON.parse(process.argv[2]!) as ServerSettings;
const root = path.resolve(import.meta.dirname, '..', '..', '..');
const built = (file: string) => pathToFileURL(path.join(root, 'server', 'dist', 'server', 'src', file)).href;
const { buildApp } = (await import(built('app.js'))) as typeof import('../../src/app.js');
const { libsqlDatabase } = (await import(built('db/hosted.js'))) as typeof import('../../src/db/hosted.js');

let requests = 0;
let rows: Rows = { read: 0, written: 0 };
const errors: string[] = [];
let latency = 0;

const delay = delayer();
const wire = async (): Promise<void> => {
  if (latency > 0) await delay(latency / 2);
};

const client = await connect(settings.dbPath);
// As on Turso: readers do not wait for the writer.
if (!process.env.LIBSQL_TEST_URL) await client.execute('PRAGMA journal_mode = WAL');
const meter = settings.rows ? await rowMeter(client.execute.bind(client) as (s: InStatement) => Promise<ResultSet>) : null;

async function measure(statements: InStatement[], results: ResultSet[]): Promise<void> {
  if (!meter) return;
  for (const [i, statement] of statements.entries()) {
    const { read, written } = await meter.measure(statement, results[i]!);
    rows = { read: rows.read + read, written: rows.written + written };
  }
}

async function request<T>(work: () => Promise<T>): Promise<T> {
  requests += 1;
  await wire();
  try {
    return await work();
  } finally {
    await wire();
  }
}

/** Counts what goes to the database. A batch is one request, as is a commit; see src/db/hosted.ts. */
function counted(inner: Client): Client {
  const execute = inner.execute.bind(inner) as (statement: InStatement) => Promise<ResultSet>;
  const batch = inner.batch.bind(inner);
  const transaction = inner.transaction.bind(inner);
  inner.execute = (statement: InStatement) =>
    request(async () => {
      const result = await execute(statement);
      await measure([statement], [result]);
      return result;
    });
  inner.batch = (statements, mode) =>
    request(async () => {
      const results = await batch(statements, mode);
      await measure(statements as InStatement[], results);
      return results;
    });
  inner.transaction = (async (mode) => {
    // BEGIN travels with the first statement, and the write lock is held from its arrival to the commit's.
    await wire();
    const tx = await transaction(mode);
    let first = true;
    const inside = async <T>(work: () => Promise<T>): Promise<T> => {
      requests += 1;
      if (!first) await wire();
      first = false;
      const result = await work();
      await wire();
      return result;
    };
    const end = async (finish: () => Promise<void>): Promise<void> => {
      requests += 1;
      await wire();
      await finish();
      tx.close();
      await wire();
    };
    return {
      execute: (statement: InStatement) =>
        inside(async () => {
          const result = await tx.execute(statement);
          await measure([statement], [result]);
          return result;
        }),
      batch: (statements: InStatement[]) =>
        inside(async () => {
          const results = await tx.batch(statements);
          await measure(statements, results);
          return results;
        }),
      executeMultiple: (text: string) => tx.executeMultiple(text),
      commit: () => end(() => tx.commit()),
      rollback: () => (tx.closed ? Promise.resolve() : end(() => tx.rollback())),
      close: () => tx.close(),
    } as unknown as Transaction;
  }) as Client['transaction'];
  return inner;
}

const app = await buildApp({
  config: {
    contentDir: path.join(root, 'content'),
    dbPath: settings.dbPath,
    webDist: settings.webDist,
    publicUrl: SITE,
  },
  hosted: true,
  publicMode: true,
  bankUpdates: 'by-command',
  database: () => libsqlDatabase(counted(client)),
  logger: {
    write: (line) => {
      // Levels 50 and up are errors.
      if (/"level":[56]0/.test(line) && errors.length < 10) errors.push(line.slice(0, 600));
    },
  },
});
await app.listen({ host: '127.0.0.1', port: 0 });
latency = settings.latencyMs;
requests = 0;
rows = { read: 0, written: 0 };
meter?.unmodelled.clear();

let loop = performance.eventLoopUtilization();
let peak = 0;
setInterval(() => (peak = Math.max(peak, process.memoryUsage.rss())), 100).unref();

process.on('message', (message: 'stats' | 'stop') => {
  if (message === 'stop') {
    void app.close().then(() => process.exit(0));
    return;
  }
  const stats: Stats = {
    requests,
    ...rows,
    busy: performance.eventLoopUtilization(loop).utilization,
    peakMemoryMB: Math.round(peak / 1024 / 1024),
    errors: errors.splice(0),
    unmodelled: meter ? [...meter.unmodelled] : [],
  };
  requests = 0;
  rows = { read: 0, written: 0 };
  loop = performance.eventLoopUtilization();
  process.send!(stats);
});
// Ends with whoever started it.
process.on('disconnect', () => process.exit(0));
process.send!({ port: (app.server.address() as { port: number }).port });
