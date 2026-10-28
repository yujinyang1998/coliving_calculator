import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { ordinaryModel } from './helpers/billing-v3.js';
import { modelSchemaSQL } from '../packages/billing-v3/storage-schema.js';
import { modelInsert } from '../packages/billing-v3/repository.js';
import { BILLING_V3_TARGET, BILLING_V3_CAPTURE_SQL, collectionNames, encodeModel } from '../tools/migration/billing-v3-operator.js';
import { prepareIdentityProvision, validateIdentityProvision, identityProvisionStatements, verifyIdentityProvision, applyIdentityProvision } from '../tools/migration/provision-billing-v3-identities.js';

const input = { projectId: 'coliving-auth-staging', identities: [{ email: 'owner@example.test', subject: 'firebase-owner-exact', memberId: 'A' }, { email: 'resident@example.test', subject: 'firebase-resident-exact', memberId: 'B' }] };
function identityModel() {
  const model = ordinaryModel();
  model.loginIdentities = [{ id: 'retained-login', memberId: 'A', provider: 'cloudflare-access', issuer: 'https://example.cloudflareaccess.com', subject: 'old-access-subject', email: 'owner@example.test', active: true }];
  return model;
}
function setup(t, extendModel = () => {}) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close()); db.exec('PRAGMA foreign_keys=ON'); db.exec(modelSchemaSQL());
  const model = identityModel();
  extendModel(model);
  db.exec('BEGIN');
  for (const [collection, rows] of Object.entries(encodeModel(model))) if (rows.length) { const statement = modelInsert(collection, rows); db.prepare(statement.sql).run(...statement.params); }
  db.exec('COMMIT');
  const capture = () => JSON.parse(db.prepare(BILLING_V3_CAPTURE_SQL).get().capture);
  const plan = prepareIdentityProvision(capture(), input, 'v3-staging', '2026-10-25T00:00:00Z');
  return { db, capture, plan };
}
function transact(db, statements) { db.exec('BEGIN'); try { statements.forEach(sql => db.exec(sql)); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } }
const config = () => ({ name: BILLING_V3_TARGET.worker, account_id: BILLING_V3_TARGET.accountId,
  vars: { APP_ENV: 'staging', APP_ORIGIN: BILLING_V3_TARGET.origin, AUTH_PROVIDER: 'firebase', FIREBASE_PROJECT_ID: input.projectId, BILLING_MODEL: 'v3' },
  d1_databases: [{ binding: 'DB', database_name: BILLING_V3_TARGET.databaseName, database_id: BILLING_V3_TARGET.databaseId }] });

test('exact UID provisioning retains Access identities and every financial row with one revision and attributed receipt', t => {
  const { db, capture, plan } = setup(t), before = capture(); validateIdentityProvision(plan);
  const statements = identityProvisionStatements(plan); assert.equal(statements.length, 4); transact(db, statements);
  const result = verifyIdentityProvision(plan, capture()); assert.equal(result.verified, true); assert.equal(result.addedIdentities, 2); assert.equal(result.financialUnchanged, true);
  assert.equal(result.revision, plan.expectedRevision + 1);
  assert.deepEqual(capture().tables.loginIdentities.filter(row => row.provider === 'cloudflare-access'), before.tables.loginIdentities);
  const receipt = capture().tables.commandHistory.find(row => row.command_id === plan.commandId); assert.equal(receipt.actor_id, 'A'); assert.match(receipt.reason, /Owner-authorized/);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('duplicate, inactive, unknown and mismatched UID identities or wrong targets cannot be provisioned', t => {
  const { capture } = setup(t);
  for (const changed of [{ ...input, identities: [...input.identities, input.identities[0]] }, { ...input, identities: [{ ...input.identities[0], memberId: 'absent' }] }, { ...input, identities: [{ ...input.identities[0], subject: '' }] }]) assert.throws(() => prepareIdentityProvision(capture(), changed, 'v3-staging'));
  assert.throws(() => prepareIdentityProvision(capture(), input, 'production'), /restricted/);
  const disabled = capture(); disabled.tables.members.find(row => row.id === 'B').active = 0; assert.throws(() => prepareIdentityProvision(disabled, input, 'v3-staging'), /active/);
  const changed = prepareIdentityProvision(capture(), input, 'v3-staging'); changed.identities[0].subject = 'forged'; assert.throws(() => validateIdentityProvision(changed), /changed/);
});

test('late failures and stale revision roll back all mappings and attribution', t => {
  const { db, capture, plan } = setup(t), original = capture();
  assert.throws(() => transact(db, [...identityProvisionStatements(plan), "SELECT json('late failure');"])); assert.deepEqual(capture(), original);
  db.prepare('UPDATE bv3_households SET revision=revision+1').run();
  assert.throws(() => transact(db, identityProvisionStatements(plan))); assert.equal(capture().tables.loginIdentities.length, 1);
});

test('pinned operator verifies financial equality, recovers lost response and retries without duplicating identities', async t => {
  const { db, capture, plan } = setup(t), files = new Map(); let writes = 0;
  const options = { plan, target: 'v3-staging', env: {}, readText: async () => JSON.stringify(config()), token: async () => 'test-token',
    query: async () => collectionNames.map(name => ({ success: true, results: capture().tables[name] })), writePrivate: async (path, value) => { assert.match(path, /\.private/); files.set(path, value); },
    run: async command => { writes++; const sql = files.get(command.args[command.args.indexOf('--file') + 1]); db.exec('BEGIN'); try { db.exec(sql); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } throw new Error('lost response'); } };
  assert.equal((await applyIdentityProvision(options)).recoveredResponse, true); assert.equal(writes, 1);
  const retry = await applyIdentityProvision(options); assert.equal(retry.replayed, true); assert.equal(retry.currentRevision, plan.expectedRevision + 1); assert.equal(writes, 1);
  db.prepare('UPDATE bv3_households SET revision=revision+1').run();
  const later = await applyIdentityProvision(options); assert.equal(later.replayed, true); assert.equal(later.financialUnchanged, false, 'later state is not misrepresented as original preservation proof'); assert.equal(writes, 1);
});

test('wrong deployed issuer and altered existing identity prevent operator execution', async t => {
  const { capture, plan } = setup(t); let tokenCalls = 0;
  const wrong = config(); wrong.vars.FIREBASE_PROJECT_ID = 'other-project';
  await assert.rejects(applyIdentityProvision({ plan, target: 'v3-staging', env: {}, readText: async () => JSON.stringify(wrong), token: async () => { tokenCalls++; } }), /issuer|pinned/); assert.equal(tokenCalls, 0);
  const changed = capture(); changed.tables.loginIdentities[0].subject = 'another-access-user';
  await assert.rejects(applyIdentityProvision({ plan, target: 'v3-staging', env: {}, readText: async () => JSON.stringify(config()), token: async () => 'test-token', query: async () => collectionNames.map(name => ({ success: true, results: changed.tables[name] })), run: async () => assert.fail('must not write') }), /changed since review/);
});

test('identity operator captures a household larger than 2 MB without an oversized D1 value', async t => {
  const { db, capture, plan } = setup(t, model => {
    for (let index = 0; index < 16; index++) model.commandHistory.push({ id: `retained-large-${index}`, kind: 'command',
      actorId: 'A', commandId: `retained-command-${index}`, revision: model.household.revision,
      beforeJson: { text: 'x'.repeat(75000), index }, afterJson: { text: 'x'.repeat(75000), index, retained: true } });
  });
  const before = capture(); assert.ok(Buffer.byteLength(JSON.stringify(before)) > 2_000_000);
  const batches = [], files = new Map(); let writes = 0;
  const result = await applyIdentityProvision({ plan, target: 'v3-staging', env: {}, readText: async () => JSON.stringify(config()), token: async () => 'fictional-token',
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
  assert.equal(result.financialUnchanged, true); assert.equal(writes, 1);
  assert.deepEqual(capture().tables.commandHistory.filter(row => row.id.startsWith('retained-large-')), before.tables.commandHistory.filter(row => row.id.startsWith('retained-large-')));
  assert.equal(batches.length, 2);
  assert.ok(batches.every(batch => batch.length === collectionNames.length && batch.every(row => row.sql.startsWith('SELECT ') && !row.sql.includes('json_group_array'))));
});

test('native D1 exact UID provisioning is atomic and retains the complete existing financial model', async t => {
  const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'v3-identity-native', compatibilityDate: '2026-10-12', modules: true, script: 'export default {fetch(){return new Response("test")}}', d1Databases: { DB: 'v3-identity-native-db' } }));
  t.after(() => runtime.dispose()); const db = await runtime.getD1Database('DB'), ddl = []; let buffer = '';
  for (const line of modelSchemaSQL().split(/\r?\n/)) { if (/^\s*--/.test(line) || !line.trim()) continue; buffer += `${line}\n`; if (/^\s*CREATE TRIGGER/.test(buffer) ? /END;\s*$/.test(buffer) : /;\s*$/.test(buffer)) { ddl.push(buffer.trim()); buffer = ''; } }
  await db.batch(ddl.map(sql => db.prepare(sql)));
  const model = identityModel();
  await db.batch(Object.entries(encodeModel(model)).filter(([, rows]) => rows.length).map(([name, rows]) => { const query = modelInsert(name, rows); return db.prepare(query.sql).bind(...query.params); }));
  const before = JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture), plan = prepareIdentityProvision(before, input, 'v3-staging');
  const statements = identityProvisionStatements(plan).map(sql => db.prepare(sql));
  await assert.rejects(db.batch([...statements, db.prepare("SELECT json('native injected failure')")]));
  assert.deepEqual(JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture), before);
  await db.batch(statements); assert.equal(verifyIdentityProvision(plan, JSON.parse((await db.prepare(BILLING_V3_CAPTURE_SQL).first()).capture)).financialUnchanged, true);
});
