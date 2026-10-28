import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { modelInsert } from '../packages/billing-v3/repository.js';
import { importedModel } from './helpers/billing-v3.js';
import { MAINTENANCE_TARGETS, BILLING_V3_CAPTURE_SQL, MAINTENANCE_CAPTURE_SQL, SCHEMA_SQL,
  BASE_MIGRATIONS, CLEANUP_MIGRATION, MIGRATIONS_TABLE_SQL, collectionNames, schemaStatements,
  encodeModel, decodeBillingV3Capture, hash, readBillingV3Capture, readRemoteInspection, createV3Backup,
  adoptionStatements, maintenanceStatements, restoreIntoEmptyLocalD1 } from '../tools/migration/billing-v3-maintenance.js';

const D1_VALUE_BYTES = 2_000_000, target = MAINTENANCE_TARGETS['v3-staging'];
const plain = rows => rows.map(row => ({ ...row }));
const rawText = "Fictional 家 🏠 e\u0301 é\u2028\u2029 \" ' \\ /\b\f\n\r\t\u0000\u0001\u001f";

// Enforce the documented hosted value boundary independently; SQL still runs
// against real SQLite/Miniflare, whose local limits may differ from hosted D1.
function checkResultRows(rows) {
  for (const row of rows) {
    for (const value of Object.values(row)) if (typeof value === 'string') {
      assert.ok(Buffer.byteLength(value) <= D1_VALUE_BYTES, 'D1 result string exceeds its documented 2 MB value limit');
    }
  }
  return rows;
}

function fixture(t) {
  const db = new DatabaseSync(':memory:', { allowExtension: false }); t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON'); schemaStatements().forEach(sql => db.exec(sql)); db.exec(MIGRATIONS_TABLE_SQL);
  const model = importedModel(), owner = model.household.primaryOwnerId;
  model.household.name = rawText; model.household.revision = Number.MAX_SAFE_INTEGER;
  model.household.sourceFingerprint = 'null'; model.household.updatedAt = '1';
  model.loginIdentities = [{ id: 'large-fixture-login', memberId: owner, provider: 'firebase', issuer: 'https://securetoken.google.com/fictional', subject: 'fictional-large-owner', email: 'large-owner@example.test', active: true }];
  model.notifications = [{ id: 'large-fixture-notice', recipientId: owner, type: 'fictional', status: 'unread', payload: { text: 'retained notice' } }];
  for (let index = 0; index < 24; index++) {
    const note = "Fictional 家 🏠 ' \u0000 ".repeat(index === 0 ? 14000 : 2600);
    model.commandHistory.push({ id: `large-evidence-${index}`, kind: 'command', commandId: `large-command-${index}`, actorId: owner,
      type: 'fictionalHistoricalEvidence', revision: [Number.MIN_SAFE_INTEGER, -1, -0, 1, Number.MAX_SAFE_INTEGER][index % 5],
      beforeJson: { note, index }, afterJson: { note, index, retained: true } });
  }
  const encoded = encodeModel(model);
  for (const [name, rows] of Object.entries(encoded)) for (const row of rows) {
    if (name !== 'household') row.ordinal = 5 + row.ordinal * 17;
    for (const key of ['source_evidence', 'before_json']) if (typeof row[key] === 'string') row[key] = JSON.stringify(JSON.parse(row[key]), null, 2);
  }
  db.exec('BEGIN');
  try {
    for (const [name, rows] of Object.entries(encoded)) if (rows.length) { const statement = modelInsert(name, rows); db.prepare(statement.sql).run(...statement.params); }
    for (const name of BASE_MIGRATIONS) db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').run(name);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  const inspection = JSON.parse(db.prepare(MAINTENANCE_CAPTURE_SQL).get().inspection);
  inspection.foreignKeyErrors = []; inspection.receipts = [...BASE_MIGRATIONS];
  const backup = createV3Backup(inspection, target, { formatVersion: 3, source: 'shared-d1', state: decodeBillingV3Capture(inspection.billing) });
  assert.ok(Buffer.byteLength(JSON.stringify(backup.capture)) > D1_VALUE_BYTES);
  assert.ok(Object.values(backup.capture.tables).flat().every(row => Buffer.byteLength(JSON.stringify(row)) < 1_800_000));
  assert.ok(Object.values(backup.capture.tables).flat().some(row => Buffer.byteLength(JSON.stringify(row)) > 750_000), 'a valid large single row needs split guard parameters');
  return { db, backup };
}

function sqliteQuery(db, batches) {
  return async (_target, _bearer, input) => {
    const statements = typeof input === 'string' ? [{ sql: input, params: [] }] : input;
    batches.push(statements);
    db.exec('BEGIN');
    try {
      const results = statements.map(({ sql, params = [] }) => ({ success: true, results: checkResultRows(plain(db.prepare(sql).all(...params))) }));
      db.exec('COMMIT'); return results;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  };
}

function boundedNative(binding) {
  const wrap = (native, sql, params = []) => ({ native, sql, params,
    bind(...values) { return wrap(binding.prepare(sql).bind(...values), sql, values); },
    async all() { const result = await native.all(); checkResultRows(result.results); return result; },
    async first(...args) { const result = await native.first(...args); if (result && typeof result === 'object') checkResultRows([result]); return result; },
    run: (...args) => native.run(...args),
  });
  return { prepare: sql => wrap(binding.prepare(sql), sql),
    async batch(statements) { const results = await binding.batch(statements.map(statement => statement.native)); results.forEach(result => checkResultRows(result.results)); return results; },
  };
}

test('large current inspection uses bounded row values and preserves the existing thirteen-table capture exactly', async t => {
  const { db, backup } = fixture(t), batches = [];
  const inspection = await readRemoteInspection(target, 'fictional-bearer', sqliteQuery(db, batches));
  assert.equal(hash(inspection.billing), backup.integrity.rows);
  assert.equal(inspection.schema.length, 48); // Current47objects plus migration bookkeeping.
  assert.deepEqual(inspection.foreignKeyErrors, []);
  assert.deepEqual(inspection.receipts, BASE_MIGRATIONS);
  assert.equal(batches[0].length, collectionNames.length + 2, 'all raw tables, schema and foreign keys share one batch');
  assert.ok(batches.flat().every(statement => Buffer.byteLength(statement.sql) < 100_000));
  assert.equal(inspection.billing.tables.commandHistory[0].ordinal, 5);
  assert.match(inspection.billing.tables.commandHistory.at(-1).before_json, /\n/);
  assert.deepEqual(inspection.billing, backup.capture);
  const captureBatches = [];
  assert.deepEqual(await readBillingV3Capture(target, 'fictional-bearer', sqliteQuery(db, captureBatches)), inspection.billing);
  assert.equal(captureBatches.length, 1); assert.equal(captureBatches[0].length, collectionNames.length);
});

test('shared remote capture rejects missing, extra, failed and malformed table results', async () => {
  const valid = collectionNames.map(() => ({ success: true, results: [] }));
  for (const results of [null, valid.slice(1), [...valid, valid[0]], valid.map((row, index) => index === 2 ? { ...row, success: false } : row), valid.map((row, index) => index === 2 ? { success: true } : row)]) {
    await assert.rejects(readBillingV3Capture(target, 'fictional-bearer', async () => results), /Incomplete current v3 row capture/);
  }
});

test('large exact guard remains one bounded statement and rejects raw JSON, ordinal, null and row-count drift', async t => {
  const { db, backup } = fixture(t), batches = [], query = sqliteQuery(db, batches);
  const inspection = await readRemoteInspection(target, 'fictional-bearer', query);
  const statements = maintenanceStatements('pause', inspection, backup), first = statements[0];
  assert.equal(statements.length, 4, 'row comparisons do not add thirteen statements to the atomic budget');
  assert.ok(first.params.length <= 90); assert.ok(first.params.every(value => Buffer.byteLength(value) <= 750_000));
  assert.ok(Buffer.byteLength(first.sql) < 100_000);
  db.prepare(first.sql).get(...first.params);
  const household = backup.capture.tables.household[0], member = backup.capture.tables.members[0], period = backup.capture.tables.billingPeriods[0];
  const mutations = [
    { sql: 'UPDATE bv3_households SET source_evidence=? WHERE id=?', params: [JSON.stringify(JSON.parse(household.source_evidence)), household.id] },
    { sql: 'UPDATE bv3_members SET room_id=NULL WHERE id=?', params: [member.id] },
    { sql: 'UPDATE bv3_billing_periods SET ordinal=ordinal+1 WHERE id=?', params: [period.id] },
    { sql: 'DELETE FROM bv3_notifications WHERE id=?', params: ['large-fixture-notice'] },
    { sql: "INSERT INTO bv3_notifications(household_id,ordinal,id,recipient_id,type,status) VALUES(?,99999,'extra-notice',?,'fictional','unread')", params: [household.id, member.id] },
  ];
  for (const mutation of mutations) {
    db.exec('SAVEPOINT drift'); db.prepare(mutation.sql).run(...mutation.params);
    assert.throws(() => db.prepare(first.sql).get(...first.params), /malformed JSON/);
    db.exec('ROLLBACK TO drift; RELEASE drift');
  }
  assert.equal(hash(JSON.parse(db.prepare(BILLING_V3_CAPTURE_SQL).get().capture)), backup.integrity.rows);
});

test('exact scalar-row guard preserves raw text, JSON encoding, nulls and safe INTEGER boundaries', async t => {
  const { db, backup } = fixture(t), inspection = await readRemoteInspection(target, 'fictional-bearer', sqliteQuery(db, []));
  assert.equal(inspection.billing.tables.household[0].name, rawText);
  assert.equal(inspection.billing.tables.household[0].source_fingerprint, 'null');
  assert.equal(db.prepare('SELECT typeof(revision) storage FROM bv3_households').get().storage, 'integer');
  const history = inspection.billing.tables.commandHistory.filter(row => row.id.startsWith('large-evidence-'));
  for (const row of history) {
    assert.ok(Number.isSafeInteger(row.revision));
    assert.equal(db.prepare('SELECT typeof(revision) storage FROM bv3_command_history WHERE id=?').get(row.id).storage, 'integer');
  }
  assert.deepEqual(new Set(history.map(row => row.revision)), new Set([Number.MIN_SAFE_INTEGER, -1, 0, 1, Number.MAX_SAFE_INTEGER]));
  const original = adoptionStatements(inspection)[0];
  assert.equal(db.prepare(original.sql).get(...original.params).checked, 1);
  const mutations = [
    tables => { tables.household[0].name = rawText.replace('\u0000', ''); },
    tables => { tables.household[0].name = rawText.replace('\u2028', '\u2029'); },
    tables => { tables.household[0].name = rawText.normalize('NFC'); },
    tables => { tables.household[0].name = rawText.replace('\\', '/'); },
    tables => { tables.household[0].source_fingerprint = null; },
    tables => { tables.household[0].updated_at = '01'; },
    tables => { tables.commandHistory.find(row => row.id === 'large-evidence-0').revision++; },
    tables => { tables.commandHistory.find(row => row.id === 'large-evidence-4').revision--; },
    tables => { tables.commandHistory.find(row => row.id === 'large-evidence-2').request_hash = 'null'; },
    tables => { const row = tables.commandHistory.find(row => row.id === 'large-evidence-1'); row.before_json = JSON.stringify(JSON.parse(row.before_json)); },
    tables => { const row = tables.commandHistory.find(row => row.id === 'large-evidence-1'); row.before_json = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(row.before_json)).reverse()), null, 2); },
    tables => { tables.notifications[0].id = 'same-count-different-identity'; },
  ];
  for (const mutate of mutations) {
    const drift = structuredClone(inspection); mutate(drift.billing.tables);
    const guard = adoptionStatements(drift)[0];
    assert.throws(() => db.prepare(guard.sql).get(...guard.params), /malformed JSON/);
  }
  assert.equal(hash(inspection.billing), backup.integrity.rows);
});

test('native D1 restores large raw history and the guarded pause/cleanup batch rolls back injected failures', async t => {
  const { backup } = fixture(t);
  const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'large-maintenance-regression', compatibilityDate: '2026-10-12', modules: true,
    script: 'export default{fetch(){return new Response("fictional test")}}', d1Databases: { DB: 'large-maintenance-regression' } }));
  t.after(() => runtime.dispose()); const raw = await runtime.getD1Database('DB'), binding = boundedNative(raw);
  const proof = await restoreIntoEmptyLocalD1(binding, backup);
  assert.equal(proof.engine, 'native-local-d1'); assert.equal(proof.exactRows, true); assert.equal(proof.rowsChecksum, backup.integrity.rows);
  await raw.prepare('DELETE FROM d1_migrations WHERE name=?').bind(CLEANUP_MIGRATION).run();
  const query = async (_target, _bearer, input) => binding.batch((typeof input === 'string' ? [{ sql: input, params: [] }] : input).map(({ sql, params }) => binding.prepare(sql).bind(...params)));
  const before = await readRemoteInspection(target, 'fictional-bearer', query), pause = maintenanceStatements('pause', before, backup);
  await assert.rejects(binding.batch([...pause.map(({ sql, params }) => binding.prepare(sql).bind(...params)), binding.prepare("SELECT json('late pause failure')")]), /malformed JSON/);
  assert.equal(hash((await readRemoteInspection(target, 'fictional-bearer', query)).billing), backup.integrity.rows);
  await binding.batch(pause.map(({ sql, params }) => binding.prepare(sql).bind(...params)));
  const paused = await readRemoteInspection(target, 'fictional-bearer', query);
  const pausedBackup = createV3Backup(paused, target, { formatVersion: 3, source: 'shared-d1', state: decodeBillingV3Capture(paused.billing) });
  const cleanup = maintenanceStatements('cleanup', paused, pausedBackup);
  assert.ok(cleanup.length + 1 <= 50, 'cleanup plus injected failure still fits the unchanged atomic budget');
  await assert.rejects(binding.batch([...cleanup.map(({ sql, params }) => binding.prepare(sql).bind(...params)), binding.prepare("SELECT json('late cleanup failure')")]), /malformed JSON/);
  const after = await readRemoteInspection(target, 'fictional-bearer', query);
  assert.equal(hash(after.billing), pausedBackup.integrity.rows); assert.deepEqual(after.receipts, BASE_MIGRATIONS);
  assert.deepEqual(after.foreignKeyErrors, []);
});
