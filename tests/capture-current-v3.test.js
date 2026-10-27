import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { captureCurrentV3 } from '../tools/migration/capture-current-v3.js';
import { MAINTENANCE_TARGETS, BILLING_V3_CAPTURE_SQL, MAINTENANCE_CAPTURE_SQL, schemaStatements, encodeModel, decodeBillingV3Capture, verifyV3Backup } from '../tools/migration/billing-v3-maintenance.js';
import { modelInsert } from '../packages/billing-v3/repository.js';
import { fictionalModel } from './helpers/billing-v3.js';

const owner = {
  production: { email: 'production-owner@example.test', password: 'capture-test-production-password' },
  'v3-staging': { email: 'staging-owner@example.test', password: 'capture-test-staging-password' },
};
const cloudflareToken = 'capture-test-cloudflare-bearer';
const refreshToken = 'capture-test-refresh-token';
const dotenv = `COLIVING_PRODUCTION_OWNER_EMAIL=${owner.production.email}\nCOLIVING_PRODUCTION_OWNER_PASSWORD=${owner.production.password}\nCOLIVING_STAGING_OWNER_EMAIL=${owner['v3-staging'].email}\nCOLIVING_STAGING_OWNER_PASSWORD=${owner['v3-staging'].password}\n`;
const config = target => ({ name: target.worker, account_id: target.accountId, vars: { APP_ENV: target.environment === 'production' ? 'production' : 'staging', APP_ORIGIN: target.origin, AUTH_PROVIDER: 'firebase', BILLING_MODEL: 'v3', FIREBASE_PROJECT_ID: target.firebaseProjectId },
  d1_databases: [{ binding: 'DB', database_id: target.databaseId, database_name: target.databaseName }] });
const firebase = target => ({ projectId: target.firebaseProjectId, appOrigin: target.origin, authDomain: `${target.firebaseProjectId}.firebaseapp.com`, apiKey: 'synthetic-public-firebase-web-key', appId: '1:123:web:synthetic' });

async function fixture(t, environment = 'v3-staging') {
  const root = await mkdtemp(join(tmpdir(), 'coliving-current-capture-test-'));
  await mkdir(join(root, '.private'));
  t.after(async () => {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'coliving-current-capture-test-'));
    await rm(root, { recursive: true, force: true });
  });
  const target = MAINTENANCE_TARGETS[environment], selected = owner[environment];
  const claims = { iss: `https://securetoken.google.com/${target.firebaseProjectId}`, aud: target.firebaseProjectId, sub: 'capture-test-owner-uid', email: selected.email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 };
  const idToken = `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.capture-test-signature`;
  const db = new DatabaseSync(':memory:', { allowExtension: false }); t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON'); schemaStatements().forEach(sql => db.exec(sql));
  const model = fictionalModel();
  model.loginIdentities = [{ id: 'current-owner-login', memberId: model.household.primaryOwnerId, provider: 'firebase', issuer: claims.iss, subject: claims.sub, email: selected.email, active: true }];
  db.exec('BEGIN');
  for (const [name, rows] of Object.entries(encodeModel(model))) if (rows.length) { const statement = modelInsert(name, rows); db.prepare(statement.sql).run(...statement.params); }
  db.exec('COMMIT');
  const inspection = JSON.parse(db.prepare(MAINTENANCE_CAPTURE_SQL).get().inspection);
  inspection.foreignKeyErrors = []; inspection.receipts = [];
  const ownerBackup = { formatVersion: 3, source: 'shared-d1', savedAt: '2026-10-26T00:00:00.000Z', state: decodeBillingV3Capture(JSON.parse(db.prepare(BILLING_V3_CAPTURE_SQL).get().capture)) };
  const reads = [], calls = [], tokens = [], inspections = [], logs = [];
  t.mock.method(console, 'log', value => logs.push(String(value)));
  t.mock.method(console, 'error', value => logs.push(String(value)));
  const values = { configuration: config(target), firebase: firebase(target) };
  const options = { environment, output: '.private/result', root, env: {},
    readText: async path => {
      reads.push(path);
      if (path === resolve(root, target.config)) return JSON.stringify(values.configuration);
      if (path === resolve(root, `.private/firebase/firebase-${environment === 'production' ? 'production' : 'staging'}.json`)) return JSON.stringify(values.firebase);
      if (path === resolve(root, '.env')) return dotenv;
      throw new Error('Unexpected private file read.');
    },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.startsWith('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?')) return Response.json({ idToken, refreshToken, localId: claims.sub });
      if (url.startsWith('https://identitytoolkit.googleapis.com/v1/accounts:lookup?')) return Response.json({ users: [{ localId: claims.sub, email: selected.email, emailVerified: true, disabled: false }] });
      if (url === `${target.origin}/api/backup`) return Response.json(ownerBackup);
      throw new Error('Unexpected network target.');
    },
    token: async input => { tokens.push(input); return cloudflareToken; },
    inspect: async (pinned, bearer) => { inspections.push({ pinned, bearer }); return structuredClone(inspection); },
  };
  return { root, target, selected, idToken, inspection, ownerBackup, values, reads, calls, tokens, inspections, logs, options };
}

test('unknown or drifted targets and hidden environments are rejected before dotenv, Firebase configuration or network', async t => {
  const f = await fixture(t);
  await assert.rejects(captureCurrentV3({ ...f.options, environment: 'staging' }), /explicitly/);
  assert.equal(f.reads.length, 0);
  for (const change of [value => { value.name = MAINTENANCE_TARGETS.production.worker; }, value => { value.d1_databases[0].database_id = MAINTENANCE_TARGETS.production.databaseId; }, value => { value.account_id = 'f'.repeat(32); }]) {
    f.values.configuration = config(f.target); change(f.values.configuration);
    await assert.rejects(captureCurrentV3(f.options), /pinned/);
  }
  f.values.configuration = config(f.target);
  await assert.rejects(captureCurrentV3({ ...f.options, env: { CLOUDFLARE_ENV: 'hidden' } }), /pinned/);
  assert.ok(f.reads.every(path => path === resolve(f.root, f.target.config)));
  assert.equal(f.calls.length, 0); assert.equal(f.tokens.length, 0); assert.equal(f.inspections.length, 0);
  assert.deepEqual(await readdir(join(f.root, '.private')), []);
});

test('cross-target Firebase metadata is rejected before reading passwords or attempting password authentication', async t => {
  const f = await fixture(t);
  for (const change of [value => { value.projectId = MAINTENANCE_TARGETS.production.firebaseProjectId; }, value => { value.appOrigin = MAINTENANCE_TARGETS.production.origin; }, value => { value.authDomain = `${MAINTENANCE_TARGETS.production.firebaseProjectId}.firebaseapp.com`; }]) {
    f.values.firebase = firebase(f.target); change(f.values.firebase);
    await assert.rejects(captureCurrentV3(f.options), /Firebase configuration does not match/);
  }
  assert.ok(!f.reads.includes(resolve(f.root, '.env')));
  assert.equal(f.calls.length, 0); assert.equal(f.tokens.length, 0); assert.equal(f.inspections.length, 0);
  assert.deepEqual(await readdir(join(f.root, '.private')), []);
});

for (const environment of ['production', 'v3-staging']) test(`${environment} capture independently compares current v3 SQL/API, writes only current recovery records and retains no password or token`, async t => {
  const f = await fixture(t, environment), result = await captureCurrentV3(f.options);
  assert.equal(result.captured, true); assert.equal(result.environment, environment); assert.equal(result.recovery.exactRows, true);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { email: f.selected.email, password: f.selected.password, returnSecureToken: true });
  assert.deepEqual(JSON.parse(f.calls[1].init.body), { idToken: f.idToken });
  assert.equal(f.calls[2].url, `${f.target.origin}/api/backup`);
  assert.equal(f.calls[2].init.headers.authorization, `Bearer ${f.idToken}`);
  assert.equal(f.calls[2].init.headers.Origin, f.target.origin);
  assert.ok(f.calls.every(call => call.init.redirect === 'error' && call.init.credentials === 'omit'));
  assert.deepEqual(f.inspections, [{ pinned: f.target, bearer: cloudflareToken }]);
  const directory = join(f.root, '.private/result'), files = await readdir(directory);
  assert.deepEqual(files.sort(), ['backup.json', 'owner-api.json', 'sqlite-recovery.json']);
  const saved = JSON.parse(await readFile(join(directory, 'backup.json'), 'utf8'));
  assert.equal(verifyV3Backup(saved).household.id, f.ownerBackup.state.household.id);
  assert.equal(saved.schema.length, 47); assert.ok(saved.schema.every(row => row.name.startsWith('bv3_')));
  assert.equal(Object.keys(saved.capture.tables).length, 13);
  assert.equal(saved.capture.tables.loginIdentities[0].subject, 'capture-test-owner-uid', 'current identity mappings are recovery data');
  const serialized = JSON.stringify(result) + f.logs.join('') + (await Promise.all(files.map(name => readFile(join(directory, name), 'utf8')))).join('');
  for (const secret of [owner.production.password, owner['v3-staging'].password, f.idToken, refreshToken, cloudflareToken]) assert.equal(serialized.includes(secret), false);
  assert.deepEqual(f.logs, []);
});

test('failed Firebase authentication suppresses private error bodies and creates no backup files or SQL token request', async t => {
  const f = await fixture(t);
  f.options.fetchImpl = async (url, init) => { f.calls.push({ url, init }); return Response.json({ error: { message: `${f.selected.password} ${f.idToken}` } }, { status: 400 }); };
  const error = await captureCurrentV3(f.options).then(() => assert.fail('authentication must fail'), cause => cause);
  assert.match(error.message, /Firebase authentication failed; private response suppressed/);
  assert.equal(error.message.includes(f.selected.password), false); assert.equal(error.message.includes(f.idToken), false);
  assert.equal(f.calls.length, 1); assert.equal(f.tokens.length, 0); assert.equal(f.inspections.length, 0);
  assert.deepEqual(await readdir(join(f.root, '.private/result')), []); assert.deepEqual(f.logs, []);
});

test('failed authenticated owner backup suppresses transport details and never requests SQL authorization or writes credentials', async t => {
  const f = await fixture(t), normal = f.options.fetchImpl;
  f.options.fetchImpl = async (url, init) => {
    if (url.endsWith('/api/backup')) { f.calls.push({ url, init }); throw new Error(`private transport ${f.selected.password} ${f.idToken}`); }
    return normal(url, init);
  };
  const error = await captureCurrentV3(f.options).then(() => assert.fail('owner backup must fail'), cause => cause);
  assert.match(error.message, /Authenticated current owner backup failed; private response suppressed/);
  assert.equal(error.message.includes(f.selected.password), false); assert.equal(error.message.includes(f.idToken), false);
  assert.equal(f.calls.length, 3); assert.equal(f.tokens.length, 0); assert.equal(f.inspections.length, 0);
  assert.deepEqual(await readdir(join(f.root, '.private/result')), []); assert.deepEqual(f.logs, []);
});

test('non-200 and malformed owner API responses are sanitized and never saved', async t => {
  const f = await fixture(t), normal = f.options.fetchImpl;
  for (const variant of ['forbidden', 'malformed']) {
    const fetchImpl = async (url, init) => {
      if (url.endsWith('/api/backup')) {
        f.calls.push({ url, init });
        return variant === 'forbidden' ? Response.json({ error: `${f.selected.password} ${f.idToken}` }, { status: 403 })
          : new Response(`private invalid JSON ${f.selected.password} ${f.idToken}`, { status: 200 });
      }
      return normal(url, init);
    };
    const output = `.private/${variant}`;
    const error = await captureCurrentV3({ ...f.options, output, fetchImpl }).then(() => assert.fail('invalid owner response must fail'), cause => cause);
    assert.match(error.message, /Authenticated current owner backup failed; private response suppressed/);
    assert.equal(error.message.includes(f.selected.password), false); assert.equal(error.message.includes(f.idToken), false);
    assert.deepEqual(await readdir(resolve(f.root, output)), []);
  }
  assert.equal(f.calls.length, 6); assert.equal(f.tokens.length, 0); assert.equal(f.inspections.length, 0); assert.deepEqual(f.logs, []);
});

test('a different SQL revision is rejected before writing an inconsistent recovery packet', async t => {
  const f = await fixture(t);
  f.options.inspect = async () => { const value = structuredClone(f.inspection); value.billing.tables.household[0].revision++; return value; };
  await assert.rejects(captureCurrentV3(f.options), /SQL and authenticated owner API backup differ/);
  assert.deepEqual(await readdir(join(f.root, '.private/result')), []);
});
