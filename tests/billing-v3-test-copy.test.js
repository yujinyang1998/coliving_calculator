import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { importedModel } from './helpers/billing-v3.js';
import { modelSchemaSQL } from '../packages/billing-v3/storage-schema.js';
import { modelInsert } from '../packages/billing-v3/repository.js';
import { BILLING_V3_TARGET, BILLING_V3_CAPTURE_SQL, collectionNames, encodeModel } from '../tools/migration/billing-v3-operator.js';
import { prepareImportedTestCopy, validateImportedTestPlan, verifyImportedTestCopy, importedTestCopyStatements, applyImportedTestCopy } from '../tools/migration/billing-v3-test-copy.js';

function setup(t, extendModel = () => {}) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close()); db.exec('PRAGMA foreign_keys=ON'); db.exec(modelSchemaSQL());
  const model = importedModel();
  extendModel(model);
  db.exec('BEGIN');
  for (const [name, rows] of Object.entries(encodeModel(model))) if (rows.length) { const query = modelInsert(name, rows); db.prepare(query.sql).run(...query.params); }
  db.exec('COMMIT');
  const capture = () => JSON.parse(db.prepare(BILLING_V3_CAPTURE_SQL).get().capture);
  const plan = prepareImportedTestCopy(capture(), { runId: 'test-copy-1' }, 'v3-staging', '2026-10-25T00:00:00Z');
  return { db, capture, plan };
}
function transact(db, statements) { db.exec('BEGIN'); try { statements.forEach(sql => db.exec(sql)); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } }
const config = () => ({ name: BILLING_V3_TARGET.worker, account_id: BILLING_V3_TARGET.accountId,
  vars: { APP_ENV: 'staging', APP_ORIGIN: BILLING_V3_TARGET.origin, AUTH_PROVIDER: 'firebase', BILLING_MODEL: 'v3', FIREBASE_PROJECT_ID: 'coliving-auth-staging' },
  d1_databases: [{ binding: 'DB', database_name: BILLING_V3_TARGET.databaseName, database_id: BILLING_V3_TARGET.databaseId }] });

function addRetainedHistory(model, count) {
  const longEvidence = { note: "Repeated quote '; UNION ALL SELECT 0; -- Unicode 🏠 家. ".repeat(1900) };
  for (let index = 0; index < count; index++) model.commandHistory.push({ id: `large-history-${index}`, kind: 'command', actorId: model.household.primaryOwnerId,
    commandId: `large-command-${index}`, type: 'syntheticHistory', revision: model.household.revision, beforeJson: longEvidence, afterJson: { ...longEvidence, suffix: `end-${index}` } });
}

test('growing retained history packs every exact guard within one bounded atomic operation', t => {
  const { db, capture, plan } = setup(t, model => addRetainedHistory(model, 8)), before = capture();
  const statements = importedTestCopyStatements(plan), guards = statements.filter(sql => sql.startsWith('SELECT'));
  assert.ok(statements.length <= 40); assert.ok(statements.every(sql => Buffer.byteLength(sql) <= 90000));
  assert.ok(guards.some(sql => sql.includes('\nUNION ALL\n')));
  for (const sql of guards) {
    assert.ok(sql.split('\nUNION ALL\n').length <= 5, 'respect the stricter native workerd compound limit');
    const rows = db.prepare(sql).all();
    assert.equal(rows.length, sql.split('\nUNION ALL\n').length, 'every compound branch is evaluated');
    assert.ok(rows.every(row => row.checked === 1));
  }
  for (const index of [0, 3, 7]) {
    const changed = structuredClone(before), row = changed.tables.commandHistory.find(value => value.id === `large-history-${index}`);
    row.after_json = index === 3 ? row.after_json.replace('家', '房') : row.after_json.replace(`end-${index}`, 'end-X');
    const wrongPlan = prepareImportedTestCopy(changed, plan.input, 'v3-staging', plan.preparedAt);
    assert.throws(() => transact(db, importedTestCopyStatements(wrongPlan)), /malformed JSON/);
    assert.deepEqual(capture(), before, 'same-length early/middle/late field changes preserve the whole baseline on failure');
  }
  const missing = structuredClone(before); missing.tables.commandHistory.pop();
  assert.throws(() => transact(db, importedTestCopyStatements(prepareImportedTestCopy(missing, plan.input, 'v3-staging', plan.preparedAt))), /malformed JSON/);
  assert.deepEqual(capture(), before, 'the original table-count guard is retained');
  assert.throws(() => transact(db, [...statements, "SELECT json('late-failure')"])); assert.deepEqual(capture(), before);
  transact(db, statements); assert.equal(verifyImportedTestCopy(plan, capture()).exactSeed, true);
  assert.throws(() => transact(db, statements)); assert.equal(verifyImportedTestCopy(plan, capture()).exactSeed, true);
});

test('a separate imported copy preserves signed inputs, zero counts, roster, baseline and all original history', t => {
  const { db, capture, plan } = setup(t), before = capture(); validateImportedTestPlan(plan);
  const statements = importedTestCopyStatements(plan); assert.ok(statements.length <= 40); assert.ok(statements.every(sql => Buffer.byteLength(sql) < 100000)); transact(db, statements);
  assert.equal(verifyImportedTestCopy(plan, capture()).exactSeed, true); assert.equal(verifyImportedTestCopy(plan, plan.seedModel).exactSeed, true);
  const source = plan.baseline.billingPeriods.find(row => row.id === plan.manifest.sourcePeriodId), copied = plan.seedModel.billingPeriods.find(row => row.id === plan.manifest.periodId);
  assert.deepEqual(copied.sourceEvidence.baseline, source.sourceEvidence.baseline); assert.equal(copied.start, source.start); assert.equal(copied.end, source.end); assert.ok(copied.order < source.order); assert.match(copied.label, /STAGING TEST COPY/);
  assert.deepEqual(plan.seedModel.payments, plan.baseline.payments); assert.deepEqual(plan.seedModel.obligations, plan.baseline.obligations); assert.deepEqual(plan.seedModel.settlements, plan.baseline.settlements);
  const clonedBills = plan.seedModel.bills.filter(row => plan.manifest.billIds.includes(row.id)); assert.ok(clonedBills.some(row => Number(row.amount) < 0)); assert.ok(clonedBills.every(row => row.status === 'draft' && !row.snapshot));
  const copiedCounts = plan.seedModel.attendance.filter(row => plan.manifest.attendanceIds.includes(row.id)); assert.ok(copiedCounts.some(row => row.days === 0)); assert.ok(copiedCounts.every(row => row.mode === 'count' && row.status === 'review' && !row.date));
  assert.ok(plan.seedModel.invoices.filter(row => plan.manifest.invoiceIds.includes(row.id)).every(row => row.reviewed === false && !row.reviewedFingerprint && Object.keys(row.roomSplits).length === 0));
  for (const [name, rows] of Object.entries(before.tables)) if (name !== 'household') for (const row of rows) assert.deepEqual(capture().tables[name].find(current => current.id === row.id), row);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('stable plans reject tampering, wrong target, reused run IDs, later source and earlier unresolved periods', t => {
  const { capture, plan } = setup(t);
  assert.deepEqual(prepareImportedTestCopy(capture(), plan.input, 'v3-staging', plan.preparedAt), plan);
  assert.throws(() => prepareImportedTestCopy(capture(), plan.input, 'production'), /restricted/);
  const later = plan.baseline.billingPeriods.find(row => row.sourceEvidence?.baseline && row.id !== plan.manifest.sourcePeriodId);
  assert.throws(() => prepareImportedTestCopy(capture(), { ...plan.input, sourcePeriodId: later.id }, 'v3-staging'), /earliest/);
  const changed = structuredClone(plan); changed.seedModel.bills[0].amount = '999'; assert.throws(() => validateImportedTestPlan(changed), /changed/);
  assert.throws(() => prepareImportedTestCopy(plan.expectedCapture, plan.input, 'v3-staging'), /already exists|collides/);
  const earlier = capture(); earlier.tables.billingPeriods[1].start = '2000-01-01'; earlier.tables.billingPeriods[1].status = 'open'; earlier.tables.billingPeriods[1].source_evidence = '{}';
  assert.throws(() => prepareImportedTestCopy(earlier, plan.input, 'v3-staging'), /earlier unresolved/);
});

test('exact baseline checks, stale revision and a late failure atomically reject without altering originals', t => {
  const { db, capture, plan } = setup(t), before = capture();
  assert.throws(() => transact(db, [...importedTestCopyStatements(plan), "SELECT json('late-failure');"])); assert.deepEqual(capture(), before);
  db.prepare('UPDATE bv3_households SET revision=revision+1').run(); assert.throws(() => transact(db, importedTestCopyStatements(plan))); assert.equal(capture().tables.billingPeriods.length, before.tables.billingPeriods.length);
  db.prepare('UPDATE bv3_households SET revision=revision-1').run();
  db.prepare('UPDATE bv3_attendance SET days=days+1 WHERE id=?').run(plan.baseline.attendance[0].id);
  assert.throws(() => transact(db, importedTestCopyStatements(plan)), /malformed JSON/); assert.equal(capture().tables.billingPeriods.length, before.tables.billingPeriods.length);
});

test('operator uses frozen staging config, recovers lost response and never writes duplicate test rows', async t => {
  const { db, capture, plan } = setup(t), files = new Map(); let writes = 0;
  const options = { plan, target: 'v3-staging', env: {}, readText: async () => JSON.stringify(config()), token: async () => 'synthetic-token',
    query: async () => collectionNames.map(name => ({ success: true, results: capture().tables[name] })), writePrivate: async (path, value) => { assert.match(path, /\.private/); files.set(path, value); },
    run: async command => {
      writes++; const pinned = JSON.parse(files.get(command.args[command.args.indexOf('--config') + 1])); assert.equal(pinned.d1_databases[0].database_id, BILLING_V3_TARGET.databaseId);
      transact(db, [files.get(command.args[command.args.indexOf('--file') + 1])]); throw new Error('lost committed response');
    } };
  assert.equal((await applyImportedTestCopy(options)).recoveredResponse, true); assert.equal(writes, 1);
  assert.equal((await applyImportedTestCopy(options)).replayed, true); assert.equal(writes, 1);
  db.prepare('UPDATE bv3_attendance SET status=? WHERE id=?').run('confirmed', plan.manifest.attendanceIds[0]); db.prepare('UPDATE bv3_households SET revision=revision+1').run();
  assert.throws(() => verifyImportedTestCopy(plan, capture()), /fresh seed/);
  const retry = await applyImportedTestCopy(options); assert.equal(retry.replayed, true); assert.equal(retry.exactSeed, false); assert.equal(writes, 1);
});

test('wrong production config and changed current baseline stop before an operator write', async t => {
  const { capture, plan } = setup(t); let credentials = 0;
  const wrong = config(); wrong.d1_databases[0].database_id = '6e2c8baf-8468-4bfa-83e2-08313d52f41d';
  await assert.rejects(applyImportedTestCopy({ plan, target: 'v3-staging', env: {}, readText: async () => JSON.stringify(wrong), token: async () => { credentials++; } }), /target/); assert.equal(credentials, 0);
  const changed = capture(); changed.tables.household[0].revision++;
  await assert.rejects(applyImportedTestCopy({ plan, target: 'v3-staging', env: {}, readText: async () => JSON.stringify(config()), token: async () => 'synthetic-token',
    query: async () => collectionNames.map(name => ({ success: true, results: changed.tables[name] })), run: async () => assert.fail('must not write') }), /changed since preparation/);
});

test('test-copy operator captures more than 2 MB with exact preservation inside its unchanged atomic limits', async t => {
  const { db, capture, plan } = setup(t, model => {
    for (let index = 0; index < 16; index++) model.commandHistory.push({ id: `retained-large-${index}`, kind: 'command',
      actorId: model.household.primaryOwnerId, commandId: `retained-command-${index}`, revision: model.household.revision,
      beforeJson: { text: 'x'.repeat(75000), index }, afterJson: { text: 'x'.repeat(75000), index, retained: true } });
  });
  const before = capture(); assert.ok(Buffer.byteLength(JSON.stringify(before)) > 2_000_000);
  const sql = importedTestCopyStatements(plan);
  assert.ok(sql.length <= 40); assert.ok(sql.every(statement => Buffer.byteLength(statement) <= 90000));
  const batches = [], files = new Map(); let writes = 0;
  const result = await applyImportedTestCopy({ plan, target: 'v3-staging', env: {}, readText: async () => JSON.stringify(config()), token: async () => 'fictional-token',
    query: async (_target, _token, statements) => {
      const batch = typeof statements === 'string' ? [{ sql: statements, params: [] }] : statements;
      batches.push(batch);
      return batch.map(({ sql, params = [] }) => {
        const rows = db.prepare(sql).all(...params).map(row => ({ ...row }));
        for (const row of rows) for (const value of Object.values(row)) if (typeof value === 'string')
          assert.ok(Buffer.byteLength(value) <= 2_000_000, 'a remote capture must respect the D1 value limit');
        return { success: true, results: rows };
      });
    },
    writePrivate: async (path, text) => files.set(path, text),
    run: async command => { writes++; transact(db, [files.get(command.args[command.args.indexOf('--file') + 1])]); } });
  assert.equal(result.originalRecordsPreserved, true); assert.equal(result.exactSeed, true); assert.equal(writes, 1);
  assert.deepEqual(capture().tables.commandHistory.filter(row => row.id.startsWith('retained-large-')), before.tables.commandHistory.filter(row => row.id.startsWith('retained-large-')));
  assert.equal(batches.length, 2);
  assert.ok(batches.every(batch => batch.length === collectionNames.length && batch.every(row => row.sql.startsWith('SELECT ') && !row.sql.includes('json_group_array'))));
});

test('actual workerd D1 executes the complete test-copy transaction with foreign keys and failure rollback', async t => {
  const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'v3-test-copy-native', compatibilityDate: '2026-10-12', modules: true, script: 'export default {fetch(){return new Response("test")}}', d1Databases: { DB: 'v3-test-copy-native-db' } }));
  t.after(() => runtime.dispose()); const db = await runtime.getD1Database('DB'), ddl = []; let buffer = '';
  for (const line of modelSchemaSQL().split(/\r?\n/)) { if (/^\s*--/.test(line) || !line.trim()) continue; buffer += `${line}\n`; if (/^\s*CREATE TRIGGER/.test(buffer) ? /END;\s*$/.test(buffer) : /;\s*$/.test(buffer)) { ddl.push(buffer.trim()); buffer = ''; } }
  await db.batch(ddl.map(sql => db.prepare(sql)));
  const model = importedModel();
  // Existing immutable audit rows can exceed one SQL literal. The operator
  // must compare every byte without raising the statement or batch limits.
  addRetainedHistory(model, 8);
  await db.batch(Object.entries(encodeModel(model)).filter(([, rows]) => rows.length).map(([name, rows]) => { const query = modelInsert(name, rows); return db.prepare(query.sql).bind(...query.params); }));
  const capture = async () => JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture), before = await capture();
  const plan = prepareImportedTestCopy(before, { runId: 'native-copy' }, 'v3-staging');
  const sql = importedTestCopyStatements(plan); assert.ok(sql.length <= 40); assert.ok(sql.every(value => Buffer.byteLength(value) < 100000)); assert.ok(sql.some(value => value.includes('substr(CAST(')));
  const statements = sql.map(value => db.prepare(value));
  const mismatched = structuredClone(before), record = mismatched.tables.commandHistory.find(row => row.id === 'large-history-1');
  record.after_json = record.after_json.replace('end-1', 'end-2');
  const wrongPlan = prepareImportedTestCopy(mismatched, { runId: 'native-copy' }, 'v3-staging');
  await assert.rejects(db.batch(importedTestCopyStatements(wrongPlan).map(value => db.prepare(value))), /D1_ERROR/);
  assert.deepEqual(await capture(), before, 'a same-length change at the end of a large field is rejected atomically');
  await assert.rejects(db.batch([...statements, db.prepare("SELECT json('late-failure')")])); assert.deepEqual(await capture(), before);
  await db.batch(statements); assert.equal(verifyImportedTestCopy(plan, await capture()).originalRecordsPreserved, true);
  await assert.rejects(db.batch(statements)); assert.equal(verifyImportedTestCopy(plan, await capture()).exactSeed, true);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
});
