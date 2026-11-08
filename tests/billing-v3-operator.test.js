import test from 'node:test';
import './billing-v3-large-maintenance.test.js';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { modelInsert } from '../packages/billing-v3/repository.js';
import { importedModel, nativeD1 } from './helpers/billing-v3.js';
import { canonicalJSON } from '../tools/migration/billing-v3-operator.js';
import { digest } from '../tools/verification/release-runner.js';
import { MAINTENANCE_TARGETS, BILLING_V3_CAPTURE_SQL, MAINTENANCE_CAPTURE_SQL, SCHEMA_SQL, schemaStatements, verifyCurrentSchema,
  createV3Backup, verifyV3Backup, restoreBackupInMemory, restoreIntoEmptyLocalD1, restoreDataStatements, decodeBillingV3Capture, encodeModel, hash,
  BASE_MIGRATIONS, CURRENT_MIGRATIONS, LEGACY_MIGRATIONS, LEGACY_TABLES, MIGRATIONS_TABLE_SQL, splitSQL, adoptionStatements, maintenanceStatements,
  applyMaintenance, assertMaintenanceTarget, queryMaintenance, privateOutput, verifyNativeRecoveryProof, runMaintenanceCLI } from '../tools/migration/billing-v3-maintenance.js';

test('canonical evidence JSON and SHA-256 retain known nested bytes', () => {
  const value = { z: 1, a: [3, { z: 2, a: 1 }], b: null };
  assert.equal(canonicalJSON(value), '{"a":[3,{"a":1,"z":2}],"b":null,"z":1}');
  assert.equal(hash(value), 'f348ea1d2e284bbd6d26fbe821291cc1ae64dd0fb931d2c5901d1fbef50ff313');
});

test('canonical evidence ignores object insertion order and preserves array order', () => {
  const first = { z: 1, a: [3, { z: 2, a: 1 }], b: null };
  const reordered = { b: null, a: [3, { a: 1, z: 2 }], z: 1 };
  assert.equal(canonicalJSON(first), canonicalJSON(reordered));
  assert.equal(hash(first), hash(reordered));
  assert.notEqual(hash(first), hash({ ...first, a: [{ a: 1, z: 2 }, 3] }));
});

test('raw artifact digests remain distinct from canonical JSON value hashes', () => {
  const expectedRaw = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  assert.equal(digest('abc'), expectedRaw);
  assert.equal(digest(Buffer.from('abc')), expectedRaw);
  assert.equal(canonicalJSON('abc'), '"abc"');
  assert.equal(hash('abc'), '6cc43f858fbb763301637b5af970e2a46b46f461f27e5a0f41e009c59b827b25');
  assert.notEqual(hash('abc'), digest('abc'));
});

const target = MAINTENANCE_TARGETS['v3-staging'];
const config = () => ({ name: target.worker, account_id: target.accountId, vars: { APP_ENV: 'staging', APP_ORIGIN: target.origin, AUTH_PROVIDER: 'firebase', FIREBASE_PROJECT_ID: target.firebaseProjectId, BILLING_MODEL: 'v3' }, d1_databases: [{ binding: 'DB', database_id: target.databaseId, database_name: target.databaseName }] });
const capture = db => JSON.parse(db.prepare(BILLING_V3_CAPTURE_SQL).get().capture);
function inspect(db) {
  const result = JSON.parse(db.prepare(MAINTENANCE_CAPTURE_SQL).get().inspection);
  result.foreignKeyErrors = db.prepare('PRAGMA foreign_key_check').all().map(row => ({ ...row }));
  result.receipts = result.schema.some(row => row.name === 'd1_migrations') ? db.prepare('SELECT name FROM d1_migrations ORDER BY name').all().map(row => row.name) : [];
  return result;
}
const backupOf = db => { const before = inspect(db); return createV3Backup(before, target, { formatVersion: 3, source: 'shared-d1', state: decodeBillingV3Capture(before.billing) }); };
let proofSequence = 0;
async function nativeProof(t, backup) {
  const name = `maintenance-proof-${++proofSequence}`, runtime = new Miniflare(convertV4MiniflareOptions({ name, compatibilityDate: '2026-10-12', modules: true, script: 'export default{fetch(){return new Response("test")}}', d1Databases: { DB: name } }));
  t.after(() => runtime.dispose());
  return restoreIntoEmptyLocalD1(await runtime.getD1Database('DB'), backup);
}
function transact(db, statements) {
  db.exec('BEGIN');
  try { for (const statement of statements) typeof statement === 'string' ? db.exec(statement) : db.prepare(statement.sql).run(...statement.params); db.exec('COMMIT'); }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function fixture(t, extendModel = () => {}) {
  const db = new DatabaseSync(':memory:', { allowExtension: false }); t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON'); schemaStatements().forEach(sql => db.exec(sql));
  const model = importedModel();
  model.loginIdentities = [{ id: 'firebase-owner', memberId: model.household.primaryOwnerId, provider: 'firebase', issuer: `https://securetoken.google.com/${target.firebaseProjectId}`, subject: 'fictional-owner-uid', email: 'owner@example.test', active: true }];
  extendModel(model);
  const encoded = encodeModel(model);
  for (const rows of Object.values(encoded)) for (const row of rows) if (row.ordinal !== undefined) row.ordinal = 5 + row.ordinal * 17;
  encoded.household[0].source_evidence = JSON.stringify(JSON.parse(encoded.household[0].source_evidence), null, 2);
  transact(db, Object.entries(encoded).filter(([, rows]) => rows.length).map(([name, rows]) => modelInsert(name, rows)));
  return { db, backup: backupOf(db) };
}
function adapterQuery(adapter) {
  return async (_target, _bearer, input) => adapter.batch((typeof input === 'string' ? [{ sql: input, params: [] }] : input).map(({ sql, params }) => adapter.prepare(sql).bind(...params)));
}

test('current backup contains only current schema/data and reproduces all raw JSON, nulls, ordinals and login mappings', t => {
  const { db, backup } = fixture(t);
  assert.equal(backup.schema.length, 47); assert.equal(verifyV3Backup(backup).loginIdentities[0].subject, 'fictional-owner-uid');
  assert.equal(backup.capture.tables.bills[0].ordinal, 5); assert.equal(backup.capture.tables.bills[1].ordinal, 22);
  assert.match(backup.capture.tables.household[0].source_evidence, /\n/);
  const proof = restoreBackupInMemory(backup); assert.equal(proof.exactRows, true); assert.equal(proof.exactModel, true);
  assert.equal(proof.rowsChecksum, hash(capture(db))); assert.ok(backup.schema.every(row => row.name.startsWith('bv3_')));
  const otherRevision = structuredClone(backup); otherRevision.capture.tables.household[0].revision++;
  assert.throws(() => verifyV3Backup(otherRevision), /integrity/);
  const owner = { formatVersion: 3, source: 'shared-d1', state: decodeBillingV3Capture(capture(db)) }; owner.state.household.revision++;
  assert.throws(() => createV3Backup(inspect(db), target, owner), /differ/);
});

test('schema adoption checks exact definitions and rejects changed/missing/extra objects and unknown receipts', t => {
  const { db } = fixture(t), before = inspect(db);
  assert.equal(verifyCurrentSchema(before.schema).currentObjects, 47);
  const altered = structuredClone(before.schema); altered[0].sql += ' WHERE 1'; assert.throws(() => verifyCurrentSchema(altered), /differs/);
  assert.throws(() => verifyCurrentSchema(before.schema.slice(1)), /differs/);
  assert.throws(() => verifyCurrentSchema([...before.schema, { type: 'index', name: 'unexpected', tbl_name: 'bv3_bills', sql: 'CREATE INDEX unexpected ON bv3_bills(id)' }]), /differs/);
  const forged = { ...before, receipts: ['unreviewed.sql'] }; assert.throws(() => adoptionStatements(forged), /Unknown migration/);
  const original = capture(db); transact(db, adoptionStatements(before));
  assert.deepEqual(capture(db), original); assert.deepEqual(inspect(db).receipts, BASE_MIGRATIONS);
  transact(db, adoptionStatements(inspect(db))); assert.deepEqual(inspect(db).receipts, BASE_MIGRATIONS);
  const stale = adoptionStatements(inspect(db)); db.exec('CREATE INDEX unauthorized ON bv3_bills(id)');
  assert.throws(() => transact(db, stale), /malformed JSON/); assert.deepEqual(capture(db), original);
});

test('adopt, revision-guarded pause, cleanup, and resume preserve every current row and are retry-safe', async t => {
  const { db, backup } = fixture(t), adapter = nativeD1(); t.after(() => adapter.sqlite.close());
  schemaStatements().forEach(sql => adapter.sqlite.exec(sql)); adapter.sqlite.exec(MIGRATIONS_TABLE_SQL);
  transact(adapter.sqlite, restoreDataStatements(backup)); adapter.sqlite.exec('DELETE FROM d1_migrations');
  const options = { environment: 'v3-staging', backup, env: {}, readText: async () => JSON.stringify(config()), token: async () => 'synthetic-token', query: adapterQuery(adapter) };
  assert.equal((await applyMaintenance({ ...options, phase: 'adopt' })).verified, true);
  assert.equal((await applyMaintenance({ ...options, phase: 'adopt' })).replayed, true);
  adapter.loseResponse = true;
  assert.equal((await applyMaintenance({ ...options, phase: 'pause' })).recoveredResponse, true);
  assert.equal((await applyMaintenance({ ...options, phase: 'pause' })).replayed, true);
  adapter.loseResponse = false;
  const paused = backupOf(adapter.sqlite), pausedRows = capture(adapter.sqlite);
  assert.equal((await applyMaintenance({ ...options, backup: paused, phase: 'cleanup' })).verified, true);
  assert.deepEqual(capture(adapter.sqlite), pausedRows);
  assert.deepEqual(inspect(adapter.sqlite).receipts, CURRENT_MIGRATIONS);
  assert.equal((await applyMaintenance({ ...options, backup: paused, phase: 'cleanup' })).replayed, true);
  const recoveryProof = await nativeProof(t, paused);
  assert.equal((await applyMaintenance({ ...options, backup: paused, phase: 'resume', recoveryProof })).verified, true);
  assert.deepEqual(capture(adapter.sqlite), capture(db));
  assert.equal((await applyMaintenance({ ...options, backup: paused, phase: 'resume', recoveryProof })).replayed, true);
  await assert.rejects(applyMaintenance({ ...options, phase: 'invalid' }), /Choose/);
});

test('stale writes, late failures, wrong targets and premature resume do not modify current records', async t => {
  const { db, backup } = fixture(t);
  transact(db, adoptionStatements(inspect(db)));
  const before = capture(db), pause = maintenanceStatements('pause', inspect(db), backup);
  assert.throws(() => transact(db, [...pause, { sql: "SELECT json('injected failure')", params: [] }])); assert.deepEqual(capture(db), before);
  db.exec('UPDATE bv3_households SET revision=revision+1'); assert.throws(() => transact(db, pause)); assert.equal(capture(db).tables.household[0].writes_paused, 0);
  const latest = backupOf(db); transact(db, maintenanceStatements('pause', inspect(db), latest));
  const paused = backupOf(db); assert.throws(() => maintenanceStatements('resume', inspect(db), paused), /complete cleanup/);
  const wrong = config(); wrong.d1_databases[0].database_id = MAINTENANCE_TARGETS.production.databaseId;
  let tokens = 0;
  await assert.rejects(applyMaintenance({ phase: 'pause', environment: 'v3-staging', backup, env: {}, readText: async () => JSON.stringify(wrong), token: async () => { tokens++; } }), /pinned/);
  assert.equal(tokens, 0);
  assert.throws(() => assertMaintenanceTarget('staging', config(), {}), /pinned/);
  assert.throws(() => privateOutput('../not-private.json'), /inside/);
});

test('native abort-pause rolls back a late fault, resolves a lost response and changes only the pause flag before cleanup', async t => {
  const { db: source, backup: unpaused } = fixture(t);
  transact(source, adoptionStatements(inspect(source)));
  transact(source, maintenanceStatements('pause', inspect(source), unpaused));
  const paused = backupOf(source), runtime = new Miniflare(convertV4MiniflareOptions({ name: 'current-v3-abort-pause', compatibilityDate: '2026-10-12', modules: true,
    script: 'export default{fetch(){return new Response("test")}}', d1Databases: { DB: 'current-v3-abort-pause' } }));
  t.after(() => runtime.dispose()); const db = await runtime.getD1Database('DB');
  const recoveryProof = await restoreIntoEmptyLocalD1(db, paused);
  await db.prepare('DELETE FROM d1_migrations WHERE name=?').bind(CURRENT_MIGRATIONS[3]).run();
  let mutationCalls = 0, lateFault = true, loseResponse = false;
  const query = async (_target, _bearer, input) => {
    const statements = typeof input === 'string' ? [{ sql: input, params: [] }] : input;
    const mutation = statements.some(({ sql }) => /^UPDATE bv3_households/.test(sql));
    if (mutation) mutationCalls++;
    const bound = statements.map(({ sql, params }) => db.prepare(sql).bind(...params));
    if (mutation && lateFault) bound.push(db.prepare("SELECT json('abort late fault')"));
    const result = await db.batch(bound);
    if (mutation && loseResponse) throw new Error('fictional response lost after commit');
    return result;
  };
  const options = { environment: 'v3-staging', backup: paused, recoveryProof, env: {}, readText: async () => JSON.stringify(config()), token: async () => 'synthetic-token', query };
  await assert.rejects(applyMaintenance({ ...options, phase: 'resume' }), /complete cleanup/);
  assert.equal(mutationCalls, 0, 'ordinary resume cannot unlock pre-cleanup storage');
  await assert.rejects(applyMaintenance({ ...options, phase: 'abort-pause' }), /did not reach/);
  assert.deepEqual(JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture), paused.capture, 'native D1 rolls back pause changes with a late guard failure');
  lateFault = false; loseResponse = true;
  const result = await applyMaintenance({ ...options, phase: 'abort-pause' });
  assert.equal(result.verified, true); assert.equal(result.recoveredResponse, true);
  assert.equal(result.revision, unpaused.revision); assert.deepEqual(result.migrationNames, BASE_MIGRATIONS);
  assert.deepEqual(JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture), unpaused.capture, 'all raw financial, identity and historical values survive unchanged');
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
  assert.equal((await applyMaintenance({ ...options, phase: 'abort-pause' })).replayed, true);
  assert.equal(mutationCalls, 2, 'idempotent replay does not submit another UPDATE');
});

test('abort-pause rejects receipt, schema, raw-data and pause-state drift and guards the final atomic baseline', t => {
  const { db, backup: unpaused } = fixture(t);
  transact(db, adoptionStatements(inspect(db))); transact(db, maintenanceStatements('pause', inspect(db), unpaused));
  const paused = backupOf(db), before = inspect(db), abort = maintenanceStatements('abort-pause', before, paused);
  for (const receipts of [[], BASE_MIGRATIONS.slice(1), [...CURRENT_MIGRATIONS], [...BASE_MIGRATIONS, LEGACY_MIGRATIONS[0]], [...BASE_MIGRATIONS, 'unreviewed.sql']]) {
    assert.throws(() => maintenanceStatements('abort-pause', { ...before, receipts }, paused), /receipt|migration/i);
  }
  const drifted = structuredClone(before); drifted.schema.push({ type: 'table', name: 'households', tbl_name: 'households', sql: 'CREATE TABLE households(id TEXT PRIMARY KEY)' });
  assert.throws(() => maintenanceStatements('abort-pause', drifted, paused), /Unexpected or changed legacy schema/);
  const empty = structuredClone(before); empty.billing.tables.household = [];
  assert.throws(() => maintenanceStatements('abort-pause', empty, paused));
  assert.throws(() => maintenanceStatements('abort-pause', { ...before, billing: unpaused.capture }, paused), /data changed/);
  db.exec('UPDATE bv3_households SET revision=revision+1');
  assert.throws(() => transact(db, abort), /malformed JSON/);
  assert.equal(capture(db).tables.household[0].writes_paused, 1);
  db.exec('UPDATE bv3_households SET revision=revision-1');
  const householdName = capture(db).tables.household[0].name;
  db.prepare('UPDATE bv3_households SET name=?').run('changed without a revision');
  assert.throws(() => transact(db, abort), /malformed JSON/);
  db.prepare('UPDATE bv3_households SET name=?').run(householdName);
  db.exec('CREATE INDEX abort_schema_drift ON bv3_households(name)');
  assert.throws(() => transact(db, abort), /malformed JSON/);
  db.exec('DROP INDEX abort_schema_drift');
  db.prepare('DELETE FROM d1_migrations WHERE name=?').run(BASE_MIGRATIONS[0]);
  assert.throws(() => transact(db, abort), /malformed JSON/);
  assert.deepEqual(capture(db), paused.capture);
});

test('releasing either maintenance pause requires an exact fresh native recovery proof before auth or network', async t => {
  const { db, backup: unpaused } = fixture(t);
  transact(db, adoptionStatements(inspect(db))); transact(db, maintenanceStatements('pause', inspect(db), unpaused));
  const paused = backupOf(db), proof = await nativeProof(t, paused);
  assert.equal(verifyNativeRecoveryProof(proof, paused), true);
  assert.throws(() => verifyNativeRecoveryProof(proof, paused, Date.parse(paused.capturedAt) + 30 * 60000 + 1), /fresh/);
  assert.throws(() => verifyNativeRecoveryProof(proof, paused, Date.parse(paused.capturedAt) - 120001), /fresh/);
  let calls = 0;
  const forbidden = async () => { calls++; throw new Error('must not read config, authenticate or access network'); };
  for (const phase of ['resume', 'abort-pause']) {
    for (const recoveryProof of [undefined, { ...proof, engine: 'sqlite-memory' }, { ...proof, exactRows: false }, { ...proof, revision: proof.revision + 1 }, { ...proof, backupChecksum: 'different' }, { ...proof, rowsChecksum: 'different' }, { ...proof, schemaChecksum: 'different' }]) {
      await assert.rejects(applyMaintenance({ phase, environment: 'v3-staging', backup: paused, recoveryProof, readText: forbidden, token: forbidden, query: forbidden }), /native D1 recovery proof/);
    }
    await assert.rejects(applyMaintenance({ phase, environment: 'v3-staging', backup: unpaused, recoveryProof: proof, readText: forbidden, token: forbidden, query: forbidden }), /required pause state/);
    await assert.rejects(runMaintenanceCLI(['apply', 'v3-staging', phase, 'missing-backup.json', '.private/current-v3/unused.json']), /--recovery-proof/);
  }
  assert.equal(calls, 0);
});

test('native local D1 restores full current records, enforces immutable history and rolls back failed restores', async t => {
  const { backup } = fixture(t);
  const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'current-v3-recovery-test', compatibilityDate: '2026-10-12', modules: true, script: 'export default{fetch(){return new Response("test")}}', d1Databases: { DB: 'current-v3-recovery-test', FAILED: 'current-v3-recovery-failure-test' } }));
  t.after(() => runtime.dispose()); const db = await runtime.getD1Database('DB');
  assert.equal((await restoreIntoEmptyLocalD1(db, backup)).engine, 'native-local-d1');
  assert.equal(hash(JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture)), backup.integrity.rows);
  await assert.rejects(restoreIntoEmptyLocalD1(db, backup), /empty/);
  const payment = backup.capture.tables.payments[0];
  await assert.rejects(db.prepare('DELETE FROM bv3_payments WHERE id=?').bind(payment.id).run(), /IMMUTABLE/);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
  const failed = await runtime.getD1Database('FAILED');
  await failed.batch([...schemaStatements(), MIGRATIONS_TABLE_SQL].map(sql => failed.prepare(sql)));
  await assert.rejects(failed.batch([...restoreDataStatements(backup).map(({ sql, params }) => failed.prepare(sql).bind(...params)), failed.prepare("SELECT json('late restore failure')")]));
  assert.ok(Object.values(JSON.parse((await failed.prepare(BILLING_V3_CAPTURE_SQL).first()).capture).tables).every(rows => rows.length === 0), 'all financial rows and identities roll back together');
  assert.equal(hash(JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture)), backup.integrity.rows, 'isolated failed restore cannot change the source');
});

test('restore orders linked corrections before insertion without changing their saved ordinals', t => {
  const { db, backup } = fixture(t, model => {
    const original = model.settlements[0], root = model.obligations[0];
    model.settlements.unshift({ ...structuredClone(original), id: 'later-correction', supersedesId: original.id, version: original.version + 1 });
    model.obligations.unshift({ ...structuredClone(root), id: 'later-obligation', rootId: root.id, settlementId: 'later-correction' });
  });
  assert.equal(capture(db).tables.settlements[0].id, 'later-correction');
  assert.equal(restoreBackupInMemory(backup).exactRows, true);
});

function representativeLegacySchema() {
  const references = { residents: 'households', bills: 'households', attendance_submissions: 'bills', attendance_dates: 'attendance_submissions', reimbursements: 'households', reimbursement_allocations: 'reimbursements', imported_periods: 'households', imported_invoices: 'imported_periods', imported_claims: 'imported_invoices', historical_reconciliations: 'households', historical_allocations: 'historical_reconciliations', imported_provider_payments: 'imported_claims' };
  const ordered = ['households', 'residents', 'bills', 'attendance_submissions', 'attendance_dates', 'reimbursements', 'reimbursement_allocations', 'imported_periods', 'imported_invoices', 'imported_claims', 'historical_reconciliations', 'historical_allocations', 'imported_provider_payments', ...LEGACY_TABLES.filter(name => !['households', 'residents', 'bills', 'attendance_submissions', 'attendance_dates', 'reimbursements', 'reimbursement_allocations', 'imported_periods', 'imported_invoices', 'imported_claims', 'historical_reconciliations', 'historical_allocations', 'imported_provider_payments'].includes(name))];
  return ordered.flatMap(name => [{ sql: `CREATE TABLE ${name}(id TEXT PRIMARY KEY${references[name] ? `,parent TEXT REFERENCES ${references[name]}(id)` : ''})`, params: [] }, { sql: `INSERT INTO ${name} VALUES(${references[name] ? '?,?' : '?'})`, params: references[name] ? ['retained-test', 'retained-test'] : ['retained-test'] }]);
}
test('native cleanup SQL removes all 34 old tables with foreign keys on; late failure rolls back DDL and current rows', async t => {
  const { backup } = fixture(t);
  const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'current-v3-cleanup-test', compatibilityDate: '2026-10-12', modules: true, script: 'export default{fetch(){return new Response("test")}}', d1Databases: { DB: 'current-v3-cleanup-test' } }));
  t.after(() => runtime.dispose()); const db = await runtime.getD1Database('DB'); await restoreIntoEmptyLocalD1(db, backup);
  const legacy = representativeLegacySchema();
  for (let start = 0; start < legacy.length; start += 40) await db.batch(legacy.slice(start, start + 40).map(({ sql, params }) => db.prepare(sql).bind(...params)));
  await db.batch(LEGACY_MIGRATIONS.map(name => db.prepare('INSERT INTO d1_migrations(name) VALUES(?)').bind(name)));
  const sql = splitSQL(readFileSync(new URL('../database/billing-v3/0004_remove_legacy_storage.sql', import.meta.url), 'utf8'));
  assert.equal(LEGACY_TABLES.length, 34); assert.ok(sql.every(statement => !/foreign_keys\s*=\s*(?:OFF|0)/i.test(statement)));
  await assert.rejects(db.batch(sql.map(value => db.prepare(value))), /malformed JSON/);
  await db.prepare('UPDATE bv3_households SET writes_paused=1').run();
  const before = JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture);
  await assert.rejects(db.batch([...sql.map(value => db.prepare(value)), db.prepare("SELECT json('late failure')")]));
  assert.equal((await db.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE type='table' AND name='households'").first()).n, 1);
  assert.deepEqual(JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture), before);
  await db.batch(sql.map(value => db.prepare(value)));
  const schema = (await db.prepare(SCHEMA_SQL).all()).results; assert.equal(verifyCurrentSchema(schema, { allowLegacy: false }).legacyTables, 0);
  assert.deepEqual(JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture), before);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
  assert.deepEqual((await db.prepare('SELECT name FROM d1_migrations ORDER BY name').all()).results.map(row => row.name), CURRENT_MIGRATIONS);
});

test('direct native cleanup refuses populated legacy data with an empty v3 namespace and permits a truly fresh database', async t => {
  const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'current-v3-empty-namespace-guard', compatibilityDate: '2026-10-12', modules: true, script: 'export default{fetch(){return new Response("test")}}',
    d1Databases: { NOT_MIGRATED: 'current-v3-not-migrated', FRESH: 'current-v3-fresh-local' } }));
  t.after(() => runtime.dispose());
  const sql = splitSQL(readFileSync(new URL('../database/billing-v3/0004_remove_legacy_storage.sql', import.meta.url), 'utf8'));
  const old = await runtime.getD1Database('NOT_MIGRATED');
  await old.batch([...schemaStatements(), MIGRATIONS_TABLE_SQL].map(statement => old.prepare(statement)));
  await old.batch([old.prepare('CREATE TABLE households(id TEXT PRIMARY KEY,state_json TEXT NOT NULL)'), old.prepare('INSERT INTO households(id,state_json) VALUES(?,?)').bind('not-migrated-household', '{"saved":"must survive"}')]);
  const before = (await old.prepare('SELECT id,state_json FROM households').all()).results;
  await assert.rejects(old.batch(sql.map(statement => old.prepare(statement))), /malformed JSON/);
  assert.deepEqual((await old.prepare('SELECT id,state_json FROM households').all()).results, before, 'unmigrated records are retained exactly');
  assert.equal((await old.prepare('SELECT COUNT(*) count FROM bv3_households').first()).count, 0);
  assert.equal((await old.prepare("SELECT COUNT(*) count FROM sqlite_schema WHERE type='table' AND name='households'").first()).count, 1);
  const fresh = await runtime.getD1Database('FRESH');
  await fresh.batch([...schemaStatements(), MIGRATIONS_TABLE_SQL].map(statement => fresh.prepare(statement)));
  await fresh.batch(sql.map(statement => fresh.prepare(statement)));
  assert.equal(verifyCurrentSchema((await fresh.prepare(SCHEMA_SQL).all()).results, { allowLegacy: false }).legacyTables, 0);
  assert.ok(Object.values(JSON.parse((await fresh.prepare(BILLING_V3_CAPTURE_SQL).first()).capture).tables).every(rows => rows.length === 0));
  assert.deepEqual((await fresh.prepare('PRAGMA foreign_key_check').all()).results, []);
});

test('operator HTTP batch binds private values and rejects unknown targets and oversized statements before network', async () => {
  const seen = [];
  const result = await queryMaintenance(target, 'synthetic-secret', [{ sql: 'SELECT ? value', params: ['private-value'] }, { sql: 'SELECT 1', params: [] }], { fetchImpl: async (_url, init) => { seen.push(JSON.parse(init.body)); return Response.json({ success: true, result: [{ success: true, results: [{ value: 'private-value' }] }, { success: true, results: [{ value: 1 }] }] }); } });
  assert.equal(result.length, 2); assert.equal(seen[0].batch[0].params[0], 'private-value'); assert.ok(!seen[0].batch[0].sql.includes('private-value'));
  let calls = 0; const fetchImpl = async () => { calls++; };
  await assert.rejects(queryMaintenance({ ...target, databaseId: 'wrong' }, 'synthetic-secret', 'SELECT 1', { fetchImpl }), /Unpinned/);
  await assert.rejects(queryMaintenance(target, 'synthetic-secret', 'x'.repeat(100001), { fetchImpl }), /budget/); assert.equal(calls, 0);
});

test('actual native D1 executes parameterized adoption and exact multi-piece pause/cleanup/resume guards', async t => {
  const { backup } = fixture(t, model => {
    for (let index = 0; index < 3; index++) model.commandHistory.push({ id: `retained-evidence-${index}`, kind: 'command', actorId: model.household.primaryOwnerId, commandId: `retained-command-${index}`, type: 'retainedFictionalEvidence', revision: model.household.revision,
      beforeJson: { note: "Unicode 🏠 家 ' \u0000 ".repeat(12000) }, afterJson: { note: "Unicode 🏠 家 ' \u0000 ".repeat(12000), final: index } });
  });
  assert.ok(Buffer.byteLength(JSON.stringify(backup.capture)) > 750000);
  const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'current-v3-maintenance-native', compatibilityDate: '2026-10-12', modules: true, script: 'export default{fetch(){return new Response("test")}}', d1Databases: { DB: 'current-v3-maintenance-native' } }));
  t.after(() => runtime.dispose()); const db = await runtime.getD1Database('DB'); await restoreIntoEmptyLocalD1(db, backup);
  await db.prepare('DELETE FROM d1_migrations').run();
  const query = async (_target, _bearer, input) => db.batch((typeof input === 'string' ? [{ sql: input, params: [] }] : input).map(({ sql, params }) => db.prepare(sql).bind(...params)));
  const options = { environment: 'v3-staging', backup, env: {}, readText: async () => JSON.stringify(config()), token: async () => 'synthetic-token', query };
  assert.equal((await applyMaintenance({ ...options, phase: 'adopt' })).verified, true);
  assert.equal((await applyMaintenance({ ...options, phase: 'pause' })).verified, true);
  const pausedCapture = JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture), currentSchema = (await db.prepare(SCHEMA_SQL).all()).results;
  const paused = createV3Backup({ schema: currentSchema, billing: pausedCapture, foreignKeyErrors: [], receipts: BASE_MIGRATIONS }, target, { formatVersion: 3, source: 'shared-d1', state: decodeBillingV3Capture(pausedCapture) });
  assert.equal((await applyMaintenance({ ...options, backup: paused, phase: 'cleanup' })).verified, true);
  assert.equal((await applyMaintenance({ ...options, backup: paused, phase: 'resume', recoveryProof: await nativeProof(t, paused) })).verified, true);
  assert.equal(hash(JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture)), backup.integrity.rows);
});
