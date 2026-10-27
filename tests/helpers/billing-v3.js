import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { emptyModel } from '../../packages/billing-v3/storage-schema.js';

const ordinary = JSON.parse(readFileSync(new URL('../fixtures/billing-v3-ordinary.json', import.meta.url), 'utf8'));
const imported = JSON.parse(readFileSync(new URL('../fixtures/billing-v3-imported.json', import.meta.url), 'utf8'));
export const ordinaryModel = () => structuredClone(ordinary);
export const importedModel = () => structuredClone(imported);
export function fictionalModel() {
  const model = emptyModel({ id: 'fictional-home', name: 'Fictional household', revision: 0, primaryOwnerId: 'A', currency: 'SGD', writesPaused: false,
    policies: { internet: { method: 'equal-people' }, water: { method: 'person-days' } }, checklistTemplate: ['internet'], entryPresets: [], roomNames: { shared: 'Shared room' } });
  model.members = ['A', 'B', 'C'].map(id => ({ id, name: `Fictional ${id}`, role: id === 'A' ? 'owner' : 'resident', roomId: 'shared', active: true, current: true }));
  return model;
}

/** Real SQLite execution with D1's atomic batch boundary. No schema is installed
 * implicitly: every caller must initialize the current v3 migrations. */
export function nativeD1() {
  const sqlite = new DatabaseSync(':memory:'); sqlite.exec('PRAGMA foreign_keys=ON');
  const db = { sqlite, failAt: -1, loseResponse: false, beforeBatch: null, batches: [],
    withSession() { return db; },
    prepare(sql) {
      const make = params => ({ sql, params, bind(...values) { return make(values); },
        async first() { return sqlite.prepare(sql).get(...params) || null; },
        async all() { return { results: sqlite.prepare(sql).all(...params), success: true }; },
        async run() { return { meta: sqlite.prepare(sql).run(...params), success: true }; },
      }); return make([]);
    },
    async batch(statements) {
      if (db.beforeBatch) await db.beforeBatch(statements);
      db.batches.push(statements.map(({ sql, params }) => ({ sql, params })));
      sqlite.exec('BEGIN'); let result;
      try {
        result = statements.map(({ sql, params }, index) => {
          if (index === db.failAt) throw new Error('injected storage failure');
          const statement = sqlite.prepare(sql), results = statement.columns().length ? statement.all(...params) : (statement.run(...params), []);
          return { results, success: true, meta: {} };
        });
        sqlite.exec('COMMIT');
      } catch (cause) { sqlite.exec('ROLLBACK'); throw cause; }
      if (db.loseResponse && statements.some(({ sql }) => sql.startsWith('UPDATE bv3_households SET'))) throw new Error('response lost after commit');
      return result;
    },
  }; return db;
}
