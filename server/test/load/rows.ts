/**
 * An estimate of what Turso bills for a statement; an embedded database does not report it. After
 * https://docs.turso.tech/help/usage-and-billing: every row looked at is a row read, at least one a
 * statement; every row inserted, updated or deleted is a row written, and so is each index entry that
 * changes with it. The counts follow the query plans the statements have now, so a new statement is
 * listed as unmodelled until it is added here.
 */
import type { InStatement, ResultSet } from '@libsql/client/http';

export interface Rows {
  read: number;
  written: number;
}

type Execute = (statement: InStatement) => Promise<ResultSet>;

export async function rowMeter(execute: Execute) {
  /** Table -> the columns of each of its indexes. Read before the server creates the schema. */
  const indexes = new Map<string, string[][]>();
  const unmodelled = new Set<string>();

  const indexesOf = async (table: string): Promise<string[][]> => {
    let found = indexes.get(table);
    if (!found) {
      const list = await execute(`SELECT il.name AS name, ii.name AS col FROM pragma_index_list('${table}') il, pragma_index_info(il.name) ii`);
      const byName = new Map<string, string[]>();
      for (const row of list.rows) byName.set(String(row.name), [...(byName.get(String(row.name)) ?? []), String(row.col)]);
      found = [...byName.values()];
      indexes.set(table, found);
    }
    return found;
  };

  const count = async (from: string, ...args: (string | number)[]): Promise<number> =>
    Number((await execute({ sql: `SELECT COUNT(*) AS n FROM ${from}`, args })).rows[0]!.n);

  async function read(sql: string, args: unknown[], result: ResultSet, changed: number): Promise<number> {
    const rows = result.rows.length;
    const first = String(args[0]);
    const purged = /^DELETE FROM (user_sessions|oauth_flows|pending_links|email_tokens) WHERE expires_at/.exec(sql);
    // No index on the expiry: every row is looked at.
    if (purged) return (await count(purged[1]!)) + changed;
    if (/^DELETE FROM rate_limits/.test(sql)) return changed;
    if (/^WITH wanted/.test(sql)) return args.length / 3;
    if (/FROM question_view WHERE exam_code = \?/.test(sql)) return count('questions WHERE exam_code = ?', first);
    if (/FROM question_view WHERE id IN/.test(sql)) return rows;
    if (/FROM question_view WHERE exam_code IN/.test(sql)) return count('questions WHERE exam_code IN (SELECT value FROM json_each(?))', first);
    // Without an exam or ids: the whole bank.
    if (/FROM question_view WHERE/.test(sql)) return count('questions');
    if (/FROM question_groups WHERE id IN \(SELECT group_id/.test(sql)) return (JSON.parse(first) as unknown[]).length + rows;
    if (/FROM question_groups$/.test(sql)) return rows;
    if (/FROM reviews WHERE question_id/.test(sql)) return rows;
    if (/COUNT\(\*\) FROM attempt_items/.test(sql)) return result.rows.reduce((sum, r) => sum + 1 + 2 * Number(r.total), 0);
    if (/FROM attempt_items i JOIN attempts a/.test(sql)) return rows + (await count('attempts WHERE user_id = ?', first));
    if (/^SELECT id, deadline_at FROM attempts/.test(sql)) return count('attempts WHERE user_id = ?', first);
    if (/^INSERT INTO attempts .* SELECT/.test(sql)) {
      return 1 + (await count('attempts WHERE user_id = (SELECT user_id FROM attempts WHERE id = ?)', first));
    }
    if (/^INSERT INTO (attempt_items|user_sessions) .* (WHERE EXISTS|FROM users)/.test(sql)) return 1;
    if (/^UPDATE attempt_items SET answer/.test(sql)) return 2;
    if (/^SELECT u\.\* FROM user_sessions/.test(sql)) return 2 * rows;
    // One row, or a few, found by an index.
    if (/^SELECT \* FROM (users|attempts|attempt_items) WHERE/.test(sql)) return rows;
    if (/^SELECT (key, hits|EXISTS|1 AS)/.test(sql)) return rows;
    if (/^SELECT \* FROM users|FROM bank_state|FROM admin_/.test(sql)) return rows;
    if (/^(UPDATE|DELETE)/.test(sql)) return changed;
    if (/^INSERT INTO \w+ (\([^)]*\) )?VALUES/.test(sql)) return 0;
    if (/^INSERT INTO rate_limits/.test(sql)) return 1;
    unmodelled.add(sql.slice(0, 120));
    return rows;
  }

  async function written(sql: string, changed: number): Promise<number> {
    const statement = /^(?:WITH .*? )?(INSERT INTO|UPDATE|DELETE FROM) (\w+)/.exec(sql);
    if (!statement || changed === 0) return 0;
    const [, verb, table] = statement;
    const all = await indexesOf(table!);
    if (verb !== 'UPDATE') return changed * (1 + all.length);
    const set = / SET (.*?) WHERE /.exec(sql)?.[1] ?? '';
    const columns = [...set.matchAll(/(\w+) =/g)].map((m) => m[1]!);
    return changed * (1 + all.filter((index) => index.some((column) => columns.includes(column))).length);
  }

  return {
    unmodelled,
    async measure(statement: InStatement, result: ResultSet): Promise<Rows> {
      const { sql: text, args } = typeof statement === 'string' ? { sql: statement, args: [] } : statement;
      const sql = text.replace(/\s+/g, ' ').trim();
      const changes = /^(SELECT|PRAGMA)/i.test(sql) ? 0 : result.rowsAffected || result.rows.length;
      return {
        read: Math.max(1, await read(sql, (args ?? []) as unknown[], result, changes)),
        written: await written(sql, changes),
      };
    },
  };
}
