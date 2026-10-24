import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHouseholdDemo, execute } from '../packages/application/household.js';
import { createHostedBackup, verifyHostedBackup, prepareStagingRestore, stagingRestoreSQL, verifyStagingCopy,
  hostedBackupSummary, validateStagingTarget, PRODUCTION_ACCOUNT_ID, PRODUCTION_DATABASE_ID } from '../tools/migration/hosted-backup.js';
import { privateOutput } from '../tools/migration/hosted-backup-cli.js';
import { restoreStaging } from '../tools/migration/restore-staging.js';
import { exportHosted, inspectHostedSQL, validateProductionExportConfig, HOSTED_CAPTURE_SQL } from '../tools/migration/export-hosted.js';

const source = { accountId: PRODUCTION_ACCOUNT_ID, databaseId: PRODUCTION_DATABASE_ID,
  databaseName: 'coliving-calculator-household', worker: 'coliving-calculator', origin: 'https://coliving-calculator.yujinyang1998.workers.dev' };
const target = { environment: 'staging', accountId: PRODUCTION_ACCOUNT_ID, databaseId: '11111111-1111-4111-8111-111111111111',
  databaseName: 'coliving-calculator-household-staging', worker: 'coliving-calculator-staging', origin: 'https://coliving-calculator-staging.yujinyang1998.workers.dev' };
const issuer = 'https://example-team.cloudflareaccess.com', at = '2026-10-24T00:00:00.000Z';
function fixture() {
  let state = createHouseholdDemo();
  state = execute(state, 'A', { type: 'finalize', billId: 'water', householdId: state.id, expectedRevision: state.revision, commandId: 'hosted-finalize' });
  const household = { id: state.id, revision: state.revision, state_json: JSON.stringify(state), created_at: '2026-10-23T00:00:00.000Z', updated_at: at };
  const identities = [{ email: 'owner@example.test', household_id: state.id, member_id: 'A', issuer, subject: 'real-subject-from-export', active: 1 }];
  const migrationReceipts = [{ household_id: state.id, migration_id: 'browser-original', source_checksum: 'a'.repeat(64), imported_revision: 0, imported_at: household.created_at }];
  const input = { source, household, identities, migrationReceipts, exportedAt: at, databaseExport: { sha256: 'b'.repeat(64), bytes: 20000 } };
  const backup = createHostedBackup(input);
  const mapping = { issuer, identities: [{ memberId: 'A', email: 'owner@example.test' }, { memberId: 'C', email: 'owner+coliving-test@example.test' }] };
  const plan = prepareStagingRestore(backup, mapping, { target, importedAt: at });
  return { state, input, backup, mapping, plan };
}
async function database() {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys=ON');
  for (const file of ['0001_schema_metadata.sql', '0002_shared_households.sql']) db.exec(await readFile(new URL(`../database/migrations/${file}`, import.meta.url), 'utf8'));
  return db;
}
function transaction(db, sql) {
  db.exec('BEGIN'); try { db.exec(sql); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
}

test('hosted backup preserves exact saved state, identities, source receipt and database-export evidence', () => {
  const { state, input, backup, plan } = fixture(), before = structuredClone(input);
  assert.deepEqual(verifyHostedBackup(backup), state); assert.deepEqual(input, before);
  assert.deepEqual(plan.state, state); assert.deepEqual(plan.sourceBackup.identities, input.identities);
  assert.deepEqual(plan.sourceBackup.migrationReceipts, input.migrationReceipts);
  assert.deepEqual(plan.sourceBackup.databaseExport, input.databaseExport);
  assert.equal(plan.sourceBackup.format, 'coliving-hosted-backup'); assert.match(plan.migrationId, /^hosted-/);
  assert.ok(plan.identities.every(row => row.subject === null)); assert.equal(plan.evidence.collections.appliedCommands.count, 1);
  assert.deepEqual(plan.state.bills[0].snapshot, state.bills[0].snapshot);
  assert.equal(hostedBackupSummary(backup).stateBytes, Buffer.byteLength(input.household.state_json));
  assert.ok(!JSON.stringify(hostedBackupSummary(backup)).includes('owner@example.test'));
});

test('hosted backup rejects tampered financial data, provenance, identities, evidence and false browser provenance', () => {
  const { backup } = fixture();
  for (const change of [value => value.household.state_json += ' ', value => value.identities[0].email = 'stranger@example.test',
    value => value.source.databaseId = target.databaseId, value => value.migrationReceipts[0].source_checksum = 'f'.repeat(64),
    value => value.databaseExport.bytes++, value => value.evidence.revision++]) {
    const changed = structuredClone(backup); change(changed); assert.throws(() => verifyHostedBackup(changed), /integrity/);
  }
  assert.throws(() => verifyHostedBackup({ ...backup, format: 'coliving-browser-backup' }), /Unsupported/);
  const { input } = fixture(); input.household.revision++; assert.throws(() => createHostedBackup(input), /revision/);
});

test('capture validates records even when checksum would be freshly generated', () => {
  const { input } = fixture();
  for (const change of [value => value.identities[0].household_id = 'other', value => value.identities[0].member_id = 'missing',
    value => value.identities[0].active = 0, value => value.identities[0].subject = '',
    value => value.migrationReceipts[0].imported_revision = 100, value => value.source.origin += '/api/backup',
    value => value.identities.push({ ...value.identities[0] })]) {
    const changed = structuredClone(input); change(changed); assert.throws(() => createHostedBackup(changed));
  }
});

test('staging preparation and verification reject production/source targets and unreviewed mappings', () => {
  const { backup, mapping } = fixture();
  for (const change of [{ databaseId: PRODUCTION_DATABASE_ID }, { worker: source.worker, origin: source.origin },
    { accountId: 'f'.repeat(32) }, { environment: 'production' }, { databaseName: source.databaseName }]) {
    assert.throws(() => prepareStagingRestore(backup, mapping, { target: { ...target, ...change } }), /Staging tools reject/);
    assert.throws(() => validateStagingTarget({ ...target, ...change }, source), /Staging tools reject/);
  }
  assert.throws(() => prepareStagingRestore(backup, { ...mapping, identities: mapping.identities.slice(0, 1) }, { target }), /exactly/);
  assert.throws(() => prepareStagingRestore(backup, { ...mapping, identities: mapping.identities.map(row => ({ ...row, memberId: row.memberId === 'C' ? 'B' : row.memberId })) }, { target }), /current resident/);
});

test('atomic hosted restore preserves exact original timestamps/state and retries never replace newer saved work', async () => {
  const { plan, backup, state } = fixture(), db = await database(), sql = stagingRestoreSQL(plan);
  transaction(db, sql);
  const row = db.prepare('SELECT * FROM households').get();
  assert.deepEqual({ ...row }, backup.household);
  assert.deepEqual(verifyStagingCopy(backup, { source: target, household: row }, target).evidence, plan.evidence);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM identity_memberships WHERE subject IS NULL').get().n, 2);
  assert.match(db.prepare('SELECT migration_id FROM migration_receipts').get().migration_id, /^hosted-/);
  transaction(db, sql);
  const changed = execute(state, 'A', { type: 'addBill', bill: { id: 'later-electricity', category: 'electricity', amount: '111',
    billingMonth: '2026-10', taxBasis: 'inclusive', start: '2026-10-01', end: '2026-10-31', participantIds: ['A', 'C'], paid: false },
    householdId: state.id, expectedRevision: state.revision, commandId: 'later-save' });
  db.prepare('UPDATE households SET revision=?,state_json=?').run(changed.revision, JSON.stringify(changed));
  db.prepare('UPDATE identity_memberships SET subject=? WHERE member_id=?').run('staging-verified-subject', 'A');
  transaction(db, sql);
  assert.deepEqual(JSON.parse(db.prepare('SELECT state_json FROM households').get().state_json), changed);
  assert.throws(() => verifyStagingCopy(backup, { source: target, household: db.prepare('SELECT * FROM households').get() }, target), /differs/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM migration_receipts').get().n, 1); db.close();
});

test('nonempty targets, storage failures and altered plans cannot overwrite or partially import', async () => {
  const { plan } = fixture(), db = await database(), sql = stagingRestoreSQL(plan);
  db.exec("CREATE TRIGGER fail_identity BEFORE INSERT ON identity_memberships BEGIN SELECT RAISE(ABORT,'simulated write failure'); END");
  assert.throws(() => transaction(db, sql), /simulated write failure/);
  for (const table of ['households', 'identity_memberships', 'migration_receipts']) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'hosted_restore_%'").get().n, 0);
  db.exec('DROP TRIGGER fail_identity');
  const state = createHouseholdDemo(); state.id = 'unrelated-household';
  db.prepare('INSERT INTO households VALUES(?,?,?,?,?)').run(state.id, state.revision, JSON.stringify(state), at, at);
  assert.throws(() => transaction(db, sql), /malformed JSON/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM households').get().n, 1);
  const altered = structuredClone(plan); altered.identities[1].email = 'unreviewed@example.test';
  assert.throws(() => stagingRestoreSQL(altered), /provenance changed/);
  db.close();
});

test('verification requires the exact staging read source and detects changed snapshots or receipts', () => {
  const { backup, input } = fixture(), capture = { ...input, source: target };
  assert.equal(verifyStagingCopy(backup, capture, target).equal, true);
  assert.throws(() => verifyStagingCopy(backup, { ...capture, source }, target), /Staging tools reject/);
  assert.throws(() => verifyStagingCopy(backup, { ...capture, source: { ...target, databaseId: '22222222-2222-4222-8222-222222222222' } }, target), /different resource/);
  const changed = structuredClone(capture), state = JSON.parse(changed.household.state_json);
  state.appliedCommands = []; changed.household.state_json = JSON.stringify(state);
  assert.throws(() => verifyStagingCopy(backup, changed, target), /differs/);
});

test('large Unicode state chunks stay within D1 statement limits and round-trip exact source text', async () => {
  const { input, mapping } = fixture(), state = JSON.parse(input.household.state_json);
  state.extraNotes = "中🙂 owner's private note\n".repeat(5000); input.household.state_json = JSON.stringify(state, null, 2);
  const backup = createHostedBackup(input), plan = prepareStagingRestore(backup, mapping, { target, importedAt: at });
  const sql = stagingRestoreSQL(plan), db = await database();
  assert.ok(sql.split(';\n').every(statement => Buffer.byteLength(statement) < 100000));
  transaction(db, sql); assert.equal(db.prepare('SELECT state_json FROM households').get().state_json, input.household.state_json); db.close();
});

function configs() {
  const production = { account_id: PRODUCTION_ACCOUNT_ID, name: source.worker, main: 'apps/api/worker.js', workers_dev: true, preview_urls: false,
    durable_objects: { bindings: [{ name: 'HOUSEHOLD_API', class_name: 'HouseholdApi' }] }, migrations: [{ tag: 'household-api-v1', new_sqlite_classes: ['HouseholdApi'] }],
    assets: { directory: 'apps/client/dist/build/h5', binding: 'ASSETS', not_found_handling: 'single-page-application', run_worker_first: ['/api', '/api/*'] },
    vars: { APP_ORIGIN: source.origin, ACCESS_ISSUER: issuer, ACCESS_AUD: 'a'.repeat(64) },
    d1_databases: [{ binding: 'DB', database_name: source.databaseName, database_id: source.databaseId }] };
  const staging = { ...structuredClone(production), name: target.worker, vars: { APP_ENV: 'staging', APP_ORIGIN: target.origin, ACCESS_ISSUER: issuer, ACCESS_AUD: 'b'.repeat(64) },
    d1_databases: [{ binding: 'DB', database_name: target.databaseName, database_id: target.databaseId }] };
  return { production, staging };
}
function wrapperHarness() {
  const config = configs(), calls = [], rootPath = resolve('test root with spaces');
  return { config, calls, rootPath, options: { rootPath, env: {}, fileExists: () => true,
    readText: async path => JSON.stringify(path.endsWith('wrangler.staging.jsonc') ? config.staging : config.production),
    fetchImpl: async url => { calls.push({ type: 'probe', path: url.pathname }); return new Response(null, { status: 302, headers: { location: `${issuer}/cdn-cgi/access/login/example?token=never-log` } }); },
    writeConfig: async (path, text) => { calls.push({ type: 'writeConfig', path, config: JSON.parse(text) }); },
    writeSQL: async (path, sql) => { calls.push({ type: 'writeSQL', path, sql }); }, run: async input => { calls.push({ type: 'run', input }); } } };
}

test('restore wrapper probes protected paths before one argument-based staging import, including paths with spaces', async () => {
  const { plan } = fixture(), { options, calls, rootPath } = wrapperHarness();
  const result = await restoreStaging(plan, options);
  assert.equal(result.importedOrRetried, true);
  assert.deepEqual(calls.map(row => row.type), ['probe', 'probe', 'probe', 'probe', 'writeConfig', 'writeSQL', 'run']);
  assert.deepEqual(calls.slice(0, 4).map(row => row.path), ['/', '/api/session', '/api/household', '/api/backup']);
  const args = calls.at(-1).input.args;
  assert.ok(args.includes(calls[4].path)); assert.ok(args.includes(calls[5].path));
  assert.ok(!args.includes(resolve(rootPath, 'wrangler.staging.jsonc')));
  assert.equal(calls[4].config.d1_databases[0].database_id, target.databaseId);
  assert.ok(args.includes('--remote')); assert.ok(!args.includes(source.databaseId));
});

test('restore wrapper refuses production config, target mismatch, missing tools or unprotected sites before writes', async () => {
  const { plan } = fixture();
  for (const change of [h => { h.config.staging.d1_databases[0].database_id = PRODUCTION_DATABASE_ID; },
    h => { h.config.staging.d1_databases[0].database_id = '22222222-2222-4222-8222-222222222222'; },
    h => { h.options.fileExists = () => false; }, h => { h.options.fetchImpl = async () => new Response('unprotected', { status: 200 }); }]) {
    const harness = wrapperHarness(); change(harness);
    await assert.rejects(restoreStaging(plan, harness.options)); assert.ok(!harness.calls.some(row => ['run', 'writeSQL', 'writeConfig'].includes(row.type)));
  }
  const h = wrapperHarness(); h.options.run = async () => { throw new Error('simulated storage failure'); };
  await assert.rejects(restoreStaging(plan, h.options), /simulated storage failure/);
});

test('private output paths reject public files and traversal without discarding prior work', () => {
  assert.ok(privateOutput('.private/backup with spaces.json').endsWith('backup with spaces.json'));
  for (const path of ['README.md', '.private/../../outside.json', '.private']) assert.throws(() => privateOutput(path), /inside .private/);
});

test('restore freezes reviewed staging target despite a concurrent repository-config edit during protection probes', async () => {
  const { plan } = fixture(), h = wrapperHarness(), probe = h.options.fetchImpl;
  h.options.fetchImpl = async (...args) => {
    h.config.staging.d1_databases[0].database_id = PRODUCTION_DATABASE_ID;
    h.config.staging.account_id = 'f'.repeat(32);
    return probe(...args);
  };
  await restoreStaging(plan, h.options);
  const saved = h.calls.find(row => row.type === 'writeConfig');
  assert.equal(saved.config.account_id, PRODUCTION_ACCOUNT_ID);
  assert.equal(saved.config.d1_databases[0].database_id, target.databaseId);
  assert.ok(h.calls.at(-1).input.args.includes(saved.path));
});

async function exportSQLFixture() {
  const { input } = fixture();
  const schema = await readFile(new URL('../database/migrations/0002_shared_households.sql', import.meta.url), 'utf8');
  const quote = value => "'" + String(value).replace(/'/g, "''") + "'";
  const sql = ['PRAGMA defer_foreign_keys=TRUE;', 'CREATE TABLE schema_metadata(id INTEGER PRIMARY KEY,version INTEGER);', 'INSERT INTO schema_metadata VALUES(1,2);',
    schema.replace('UPDATE schema_metadata SET version = 2 WHERE id = 1;', ''),
    `INSERT INTO households VALUES(${Object.values(input.household).map(quote).join(',')});`,
    ...input.identities.map(row => `INSERT INTO identity_memberships VALUES(${Object.values(row).map(value => value === null ? 'NULL' : quote(value)).join(',')});`),
    ...input.migrationReceipts.map(row => `INSERT INTO migration_receipts VALUES(${Object.values(row).map(quote).join(',')});`)].join('\n');
  return { input, sql };
}

test('hosted SQL verification proves actual export scope and denies filesystem escapes and unrelated objects', async () => {
  const { input, sql } = await exportSQLFixture(), capture = inspectHostedSQL(sql);
  assert.equal(capture.databaseSchemaVersion, 2); assert.equal(capture.householdCount, 1);
  assert.deepEqual(capture.household, input.household); assert.deepEqual(capture.identities, input.identities);
  assert.deepEqual(capture.migrationReceipts, input.migrationReceipts);
  for (const suffix of ["ATTACH DATABASE 'should-never-be-created.db' AS escaped;", 'CREATE TABLE unrelated(value TEXT);',
    "SELECT load_extension('untrusted');", 'CREATE TRIGGER untrusted AFTER INSERT ON households BEGIN SELECT 1; END;']) {
    assert.throws(() => inspectHostedSQL(sql + '\n' + suffix), /scope or integrity/);
  }
  assert.throws(() => inspectHostedSQL(sql.replace('VALUES(1,2)', 'VALUES(1,999)')), /scope or integrity/);
  assert.throws(() => inspectHostedSQL('CREATE TABLE households(value TEXT);'), /scope or integrity/);
});

async function exportHarness() {
  const { sql } = await exportSQLFixture(), capture = inspectHostedSQL(sql), config = configs().production;
  const calls = [], files = new Map(), rootPath = resolve('export root with spaces');
  return { capture, config, calls, files, options: { rootPath, env: {}, outputDirectory: '.private/new backup', fileExists: () => true,
    readText: async path => path.endsWith('wrangler.jsonc') ? JSON.stringify(config) : sql,
    createDirectory: async path => { calls.push({ type: 'mkdir', path }); },
    writePrivate: async (path, text) => { calls.push({ type: 'write', path }); assert.ok(!files.has(path)); files.set(path, text); },
    run: async input => { calls.push({ type: 'run', input }); return input.captureOutput ? JSON.stringify({ token: 'private-test-token' }) : ''; },
    fetchImpl: async (url, options) => {
      calls.push({ type: 'fetch' }); assert.ok(url.includes(PRODUCTION_DATABASE_ID));
      assert.equal(options.headers.authorization, 'Bearer private-test-token'); assert.equal(options.redirect, 'error');
      assert.equal(JSON.parse(options.body).sql, HOSTED_CAPTURE_SQL);
      return Response.json({ success: true, result: [{ results: [{ capture: JSON.stringify(capture) }] }] });
    }, now: () => at } };
}

test('production exporter performs read-only export plus one consistent query and stores only private exclusive artifacts', async () => {
  const { options, calls, files } = await exportHarness(), result = await exportHosted(options);
  assert.equal(result.sqlMatchesHostedRead, true); assert.equal(result.databaseSchemaVersion, 2);
  assert.equal(result.databaseExport.sha256.length, 64);
  assert.deepEqual(calls.map(row => row.type), ['mkdir', 'write', 'run', 'run', 'fetch', 'write', 'write', 'write']);
  const processes = calls.filter(row => row.type === 'run').map(row => row.input);
  assert.ok(processes[0].args.includes('export')); assert.ok(processes[0].args.includes('--remote'));
  assert.ok(processes[0].args.includes(resolve(options.rootPath, '.private/new backup/production-d1.sql')));
  assert.ok(processes[0].args.includes(resolve(options.rootPath, '.private/new backup/production-target.jsonc')));
  assert.ok(!processes[0].args.includes(resolve(options.rootPath, 'wrangler.jsonc')));
  assert.deepEqual(processes[1].args.slice(-3), ['auth', 'token', '--json']);
  assert.ok(!JSON.stringify(result).includes('private-test-token')); assert.ok(!JSON.stringify(result).includes('owner@example.test'));
  const backup = JSON.parse([...files.entries()].find(([path]) => path.endsWith('production-backup.json'))[1]);
  assert.deepEqual(verifyHostedBackup(backup), JSON.parse(backup.household.state_json));
  assert.equal(backup.databaseSchemaVersion, 2);
});

test('exporter rejects wrong production configuration, repeated directories and unsafe authentication output before reads', async () => {
  for (const change of [h => { h.config.d1_databases[0].database_id = target.databaseId; }, h => { h.config.vars.APP_ORIGIN = target.origin; },
    h => { h.options.fileExists = () => false; }]) {
    const h = await exportHarness(); change(h); await assert.rejects(exportHosted(h.options)); assert.equal(h.calls.length, 0);
  }
  assert.throws(() => validateProductionExportConfig(configs().staging), /pinned/);
  assert.throws(() => validateProductionExportConfig(configs().production, { CLOUDFLARE_ENV: 'alternate' }), /pinned/);
  const duplicate = await exportHarness(); duplicate.options.createDirectory = async () => { throw new Error('already exists'); };
  await assert.rejects(exportHosted(duplicate.options), /already exists/); assert.ok(!duplicate.calls.some(row => row.type === 'run'));
  const auth = await exportHarness(); auth.options.run = async input => input.captureOutput ? 'private-broken-auth-output' : '';
  await assert.rejects(exportHosted(auth.options), error => /token could not be obtained/.test(error.message) && !error.message.includes('private-broken'));
  assert.ok(!auth.calls.some(row => row.type === 'fetch'));
});

test('exporter preserves both captures and refuses a verified backup if production changes during export', async () => {
  const h = await exportHarness(); h.capture.household.updated_at = '2026-10-24T01:00:00.000Z';
  await assert.rejects(exportHosted(h.options), /Production changed/);
  assert.equal(h.files.size, 2); assert.ok([...h.files.keys()].some(path => path.endsWith('production-rows.json')));
  const offline = await exportHarness(); offline.options.fetchImpl = async () => { throw new Error('private network details'); };
  await assert.rejects(exportHosted(offline.options), error => /Consistent production read failed/.test(error.message) && !error.message.includes('private network details'));
  assert.equal(offline.files.size, 1); assert.ok([...offline.files.keys()][0].endsWith('production-target.jsonc'));
});

test('export freezes production resource provenance before asynchronous subprocess execution', async () => {
  const h = await exportHarness(), write = h.options.writePrivate;
  h.options.writePrivate = async (path, text) => {
    h.config.d1_databases[0].database_id = target.databaseId;
    return write(path, text);
  };
  await exportHosted(h.options);
  const [path, text] = [...h.files.entries()].find(([key]) => key.endsWith('production-target.jsonc'));
  assert.equal(JSON.parse(text).d1_databases[0].database_id, PRODUCTION_DATABASE_ID);
  assert.ok(h.calls.find(row => row.type === 'run').input.args.includes(path));
});
