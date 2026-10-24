import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

/** Exercise the exact SQLite schema/SQL, without a Cloudflare account. */
export function memoryD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const path of ['0001_schema_metadata.sql', '0002_shared_households.sql']) sqlite.exec(readFileSync(new URL(`../../database/migrations/${path}`, import.meta.url), 'utf8'));
  const db = {
    sqlite, writes: 0, beforeUpdate: null, failWrites: false, failAfterWrite: false,
    withSession(constraint) { if (constraint !== 'first-primary') throw new Error('Expected primary read'); return db; },
    prepare(sql) {
      const make = params => ({ sql, params,
        async first() {
          if (sql.startsWith('UPDATE households') && db.beforeUpdate) await db.beforeUpdate();
          if (/^(UPDATE|INSERT)/.test(sql) && db.failWrites) throw new Error('Private storage failure detail');
          const result = sqlite.prepare(sql).get(...params) || null;
          if (/^(UPDATE|INSERT)/.test(sql) && result) db.writes++;
          if (sql.startsWith('UPDATE households') && result && db.failAfterWrite) throw new Error('Connection lost after commit');
          return result;
        },
        async all() { return { success: true, results: sqlite.prepare(sql).all(...params) }; },
        async run() { return { success: true, meta: sqlite.prepare(sql).run(...params) }; },
        bind(...values) { return make(values); },
      });
      return make([]);
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const result = statements.map(({ sql, params }) => ({ success: true, meta: sqlite.prepare(sql).run(...params), results: [] }));
        sqlite.exec('COMMIT'); return result;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  return db;
}
