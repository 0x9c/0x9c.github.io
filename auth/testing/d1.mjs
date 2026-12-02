import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const schema = readFileSync(new URL('../drafts.sql', import.meta.url), 'utf8');

// Exercise the real schema, queries, constraints, triggers and atomic D1 batch semantics with SQLite.
export function makeDatabase(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(schema);
  function statement(sql, bindings = []) {
    return {
      bind: (...values) => statement(sql, values),
      run() {
        const prepared = sqlite.prepare(sql);
        if (prepared.columns().length) return { results: prepared.all(...bindings), meta: { changes: 0 } };
        return { results: [], meta: { changes: prepared.run(...bindings).changes } };
      },
      all() { return this.run(); },
    };
  }
  const db = {
    prepare: statement,
    batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const result = statements.map(item => item.run());
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { db, sqlite };
}
