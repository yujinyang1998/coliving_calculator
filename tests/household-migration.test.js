import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { savedEnvelope } from '../apps/client/src/preview-repository.js';
import { createWorkbookDataset, createWorkbookHousehold } from '../packages/application/workbook-history.js';
import { execute } from '../packages/application/household.js';
import { createBrowserBackup, verifyBackupIntegrity, collectRecoveryStorage, readSavedHousehold } from '../tools/migration/backup-format.js';
import { prepareHouseholdMigration, initialImportSQL, safeMigrationSummary, stateEvidence } from '../tools/migration/household-migration.js';

function household() {
  const input = { bills: Object.fromEntries(['electricity', 'water', 'gas', 'refuse', 'internet'].map(category => [category, { amount: '10', multiplier: '1' }])),
    rooms: [{ id: 'suite', residents: [{ id: 'p2', days: '20' }, { id: 'p3', days: '20' }] }] };
  const dataset = createWorkbookDataset({ sourceHash: 'e'.repeat(64), primaryOwnerName: 'Example Owner', rows: [{ sheet: 2, label: '14Jan-13Feb', input,
    roster: [{ slot: 'p2', name: 'Example Owner', room: 'Example Suite' }, { slot: 'p3', name: 'Example Resident', room: 'Example Suite' }],
    corrected: { input: structuredClone(input), invoices: [{ categories: ['electricity'], amountCents: 1000 }], changes: [], warnings: [] } }] });
  let state = createWorkbookHousehold(dataset.profile);
  const run = (type, payload) => { state = execute(state, state.primaryOwnerId, { type, ...payload, householdId: state.id, expectedRevision: state.revision, commandId: `migration-test-${state.revision}` }); };
  run('importWorkbook', { dataset });
  run('addBill', { bill: { id: 'saved-before-migration', billingMonth: '2026-10', category: 'internet', amount: '22.00', taxBasis: 'inclusive',
    start: '2026-10-01', end: '2026-10-31', participantIds: state.residents.map(person => person.id), paid: true, paidOn: '2026-10-22' } });
  run('finalize', { billId: 'saved-before-migration' });
  return state;
}
const mapping = state => ({ issuer: 'https://example-team.cloudflareaccess.com', identities: state.members.filter(member => member.active).map((member, index) => ({ memberId: member.id, email: `member${index}@example.test` })) });
const options = { expectedPeriods: 1, expectedCategories: 5, importedAt: '2026-10-23T00:00:00.000Z' };
async function fixture() {
  const state = household(), envelope = savedEnvelope(state, '2026-10-22T00:00:00.000Z', 'retained-generation');
  const recovery = [{ key: `coliving-unsubmitted-v1:workbook:${state.id}:${state.primaryOwnerId}`, value: '{"unfinished":"input preserved verbatim"}' }];
  const backup = await createBrowserBackup(envelope, recovery, { origin: 'http://127.0.0.1:5173', exportedAt: '2026-10-23T00:00:00.000Z' });
  return { state, backup, plan: await prepareHouseholdMigration(backup, mapping(state), options) };
}
async function database() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  db.exec(await readFile(new URL('../database/migrations/0001_schema_metadata.sql', import.meta.url), 'utf8'));
  db.exec(await readFile(new URL('../database/migrations/0002_shared_households.sql', import.meta.url), 'utf8'));
  return db;
}
function transaction(db, sql) {
  db.exec('BEGIN');
  try { db.exec(sql); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
}

test('backup captures full saved work, original envelope, snapshots and command receipts without mutation', async () => {
  const { state, backup, plan } = await fixture(), before = structuredClone(backup);
  assert.deepEqual(plan.state, state); assert.deepEqual(plan.originalEnvelope, backup.envelope); assert.deepEqual(plan.recoveryEntries, backup.recoveryEntries);
  assert.deepEqual(plan.evidence, stateEvidence(state)); assert.equal(plan.state.bills[0].snapshot.calculation.amountCents, 2200);
  assert.equal(plan.evidence.ledgerTotals.billPayments.confirmed, 2200); assert.equal(plan.state.appliedCommands.length, 3);
  assert.deepEqual(backup, before); assert.equal(safeMigrationSummary(plan).localDraftCopies, 1);
  const second = await prepareHouseholdMigration(backup, mapping(state), options);
  assert.equal(second.migrationId, plan.migrationId); assert.equal(initialImportSQL(second), initialImportSQL(plan));
});

test('backup checksum detects altered amounts, drafts, provenance and malformed envelopes', async () => {
  const { backup, state } = await fixture();
  for (const change of [copy => { copy.envelope.state.bills[0].amount = '999'; }, copy => { copy.recoveryEntries[0].value = '{}'; },
    copy => { copy.source.origin = 'https://unrelated.example'; }, copy => { copy.version = 999; }]) {
    const changed = structuredClone(backup); change(changed); await assert.rejects(prepareHouseholdMigration(changed, mapping(state), options), /integrity|malformed/);
  }
  const damaged = await createBrowserBackup({ ...backup.envelope, state: { ...state, bills: null } }, [], { origin: backup.source.origin });
  await assert.rejects(prepareHouseholdMigration(damaged, mapping(state), options), /damaged/);
});

test('counts, identity changes, duplicate emails and missing owner are rejected before producing SQL', async () => {
  const { backup, state, plan } = await fixture();
  await assert.rejects(prepareHouseholdMigration(backup, mapping(state)), /period\/category counts/);
  const missing = mapping(state); missing.identities = missing.identities.filter(row => row.memberId !== state.primaryOwnerId);
  await assert.rejects(prepareHouseholdMigration(backup, missing, options), /primary owner/);
  const duplicate = mapping(state); duplicate.identities[1].email = duplicate.identities[0].email;
  await assert.rejects(prepareHouseholdMigration(backup, duplicate, options), /duplicate/);
  const altered = structuredClone(plan); altered.identities[0].email = 'different@example.test';
  assert.throws(() => initialImportSQL(altered), /provenance/);
});

test('owner-only initial login mapping preserves every resident without granting unmapped sign-in', async () => {
  const { backup, state } = await fixture(), owner = mapping(state);
  owner.identities = owner.identities.filter(row => row.memberId === state.primaryOwnerId);
  const plan = await prepareHouseholdMigration(backup, owner, options), db = await database();
  transaction(db, initialImportSQL(plan));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM identity_memberships').get().n, 1);
  assert.deepEqual(JSON.parse(db.prepare('SELECT state_json FROM households').get().state_json).members, state.members);
  assert.equal(safeMigrationSummary(plan).unmappedAccounts, state.members.length - 1); db.close();
});

test('read-only draft collection excludes login, workbook responses, synthetic and other-household keys', () => {
  const values = new Map([['coliving-unsubmitted-v1:workbook:home:owner', 'unfinished'], ['coliving-unsubmitted-v1:synthetic:home:owner', 'fake'],
    ['coliving-unsubmitted-v1:workbook:other:owner', 'elsewhere'], ['coliving-preview-login', 'secret'], ['private-workbook', 'response']]);
  const storage = { length: values.size, key: index => [...values.keys()][index], getItem: key => values.get(key), removeItem() { assert.fail('never delete'); }, setItem() { assert.fail('never write'); } };
  assert.deepEqual(collectRecoveryStorage(storage, 'home'), [{ key: 'coliving-unsubmitted-v1:workbook:home:owner', value: 'unfinished' }]);
});

test('browser export opens only a read-only transaction and never creates absent storage', async () => {
  const { backup } = await fixture(); let closed = 0, opened = 0;
  const indexedDB = { databases: async () => [{ name: 'coliving-workbook-household' }], open(name) {
    opened++; assert.equal(name, 'coliving-workbook-household'); const request = {};
    queueMicrotask(() => { request.result = { close() { closed++; }, transaction(store, mode) {
      assert.equal(store, 'households'); assert.equal(mode, 'readonly'); const tx = { objectStore() { return { get(key) {
        assert.equal(key, 'current'); const get = {}; queueMicrotask(() => { get.result = backup.envelope; get.onsuccess(); tx.oncomplete(); }); return get;
      } }; } }; return tx;
    } }; request.onsuccess(); }); return request;
  } };
  assert.deepEqual(await readSavedHousehold(indexedDB), backup.envelope); assert.equal(opened, 1); assert.equal(closed, 1);
  await assert.rejects(readSavedHousehold({ databases: async () => [], open() { assert.fail('must not create missing DB'); } }), /No saved Excel household/);
  await assert.rejects(readSavedHousehold(null), /unavailable/);
  let aborted = false;
  await assert.rejects(readSavedHousehold({ open() { const request = { transaction: { abort() { aborted = true; request.onerror(); } } }; queueMicrotask(() => request.onupgradeneeded()); return request; } }), /could not be opened/);
  assert.equal(aborted, true);
});

test('initial import commits exact household, mappings and receipt; retries preserve later saved work', async () => {
  const { plan } = await fixture(), db = await database(), sql = initialImportSQL(plan);
  transaction(db, sql);
  assert.deepEqual(JSON.parse(db.prepare('SELECT state_json FROM households').get().state_json), plan.state);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM migration_receipts').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM identity_memberships').get().n, plan.identities.length);
  transaction(db, sql);
  const later = structuredClone(plan.state); later.revision++;
  db.prepare('UPDATE households SET revision=?,state_json=?').run(later.revision, JSON.stringify(later));
  transaction(db, sql);
  assert.deepEqual(JSON.parse(db.prepare('SELECT state_json FROM households').get().state_json), later);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM migration_receipts').get().n, 1); db.close();
});

test('identity conflicts and mid-import storage failures roll back all financial writes', async () => {
  const { plan } = await fixture(), db = await database(), sql = initialImportSQL(plan);
  db.exec("CREATE TRIGGER reject_mapping BEFORE INSERT ON identity_memberships BEGIN SELECT RAISE(ABORT,'simulated storage failure'); END");
  assert.throws(() => transaction(db, sql), /simulated storage failure/);
  for (const table of ['households', 'identity_memberships', 'migration_receipts']) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
  db.exec('DROP TRIGGER reject_mapping'); transaction(db, sql);
  db.prepare('UPDATE identity_memberships SET issuer=? WHERE email=?').run('https://other-team.cloudflareaccess.com', plan.identities[0].email);
  const before = db.prepare('SELECT state_json FROM households').get().state_json;
  assert.throws(() => transaction(db, sql), /malformed JSON/);
  assert.equal(db.prepare('SELECT state_json FROM households').get().state_json, before); db.close();
});

test('an existing unreceipted household is never replaced even with the same household ID', async () => {
  const { plan } = await fixture(), db = await database();
  db.prepare('INSERT INTO households(id,revision,state_json,created_at,updated_at) VALUES(?,?,?,?,?)').run(plan.state.id, plan.state.revision, JSON.stringify(plan.state), plan.importedAt, plan.importedAt);
  assert.throws(() => transaction(db, initialImportSQL(plan)), /malformed JSON/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM migration_receipts').get().n, 0); db.close();
});

test('large Unicode households stay below D1 statement limits and reassemble without losing exact strings', async () => {
  const { backup, state } = await fixture();
  // Unknown metadata is preserved rather than discarded by the migration.
  state.migrationTestNotes = "Unicode 中🙂 and an owner's apostrophe; ".repeat(5000);
  const large = await createBrowserBackup({ ...backup.envelope, state }, backup.recoveryEntries, { origin: backup.source.origin });
  const plan = await prepareHouseholdMigration(large, mapping(state), options), sql = initialImportSQL(plan), db = await database();
  assert.ok(Buffer.byteLength(JSON.stringify(state)) > 100000);
  assert.ok(sql.split('\n').every(statement => Buffer.byteLength(statement) < 100000));
  transaction(db, sql);
  assert.deepEqual(JSON.parse(db.prepare('SELECT state_json FROM households').get().state_json), state);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'migration_payload_%'").get().n, 0); db.close();
});

test('backup verification rejects recovery copies belonging to another household even with a valid checksum', async () => {
  const { backup } = await fixture();
  const wrong = await createBrowserBackup(backup.envelope, [{ key: 'coliving-unsubmitted-v1:workbook:another:owner', value: '{}' }], { origin: backup.source.origin });
  await assert.rejects(verifyBackupIntegrity(wrong), /draft recovery scope/);
});

test('v4 upgrade adds empty import collections while retaining original state and financial identities', async () => {
  const state = household(); state.schemaVersion = 4;
  for (const key of ['importedPeriods', 'importedClaims', 'importedProviderPayments', 'historicalReconciliations', 'importedSourceFingerprint']) delete state[key];
  // An old household may still contain an import command receipt; preserving it
  // is intentional, even though migration is blocked by default source counts.
  const backup = await createBrowserBackup(savedEnvelope(state), [], { origin: 'http://127.0.0.1:5173' });
  const plan = await prepareHouseholdMigration(backup, mapping(state), { ...options, expectedPeriods: 0, expectedCategories: 0 });
  assert.equal(plan.state.schemaVersion, 5); assert.deepEqual(plan.state.bills, state.bills);
  assert.deepEqual(plan.state.appliedCommands, state.appliedCommands); assert.deepEqual(plan.originalEnvelope.state, state);
});
