import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HOSTED_V3_TARGET } from '../tools/verification/billing-v3-hosted.js';
import { parseHostedUiArguments, hostedUiRequestAllowed, residentProjectionIsPrivate, hostedUiJourney, runHostedUi } from './e2e/billing-v3-hosted-ui.mjs';

function configs() {
  const production = { account_id: 'c9d3f72f5fb5c3a9a49c36259bfb50ae', name: 'coliving-calculator', main: 'apps/api/worker.js', workers_dev: true, preview_urls: false,
    vars: { APP_ORIGIN: 'https://coliving-calculator.yujinyang1998.workers.dev', AUTH_PROVIDER: 'firebase', BILLING_MODEL: 'v3', FIREBASE_PROJECT_ID: 'coliving-auth-production' },
    assets: { directory: 'apps/client/dist/build/h5', binding: 'ASSETS', not_found_handling: 'single-page-application', run_worker_first: ['/api', '/api/*'] },
    durable_objects: { bindings: [{ name: 'HOUSEHOLD_API', class_name: 'HouseholdApi' }] }, migrations: [{ tag: 'household-api-v1', new_sqlite_classes: ['HouseholdApi'] }],
    d1_databases: [{ binding: 'DB', database_name: 'production-database', database_id: '6e2c8baf-8468-4bfa-83e2-08313d52f41d' }] };
  const staging = structuredClone(production); staging.name = HOSTED_V3_TARGET.worker;
  Object.assign(staging.vars, { APP_ORIGIN: HOSTED_V3_TARGET.origin, APP_ENV: 'staging', AUTH_PROVIDER: 'firebase', FIREBASE_PROJECT_ID: HOSTED_V3_TARGET.projectId, BILLING_MODEL: 'v3' });
  staging.d1_databases = [{ binding: 'DB', migrations_dir: 'database/billing-v3', database_name: 'coliving-calculator-billing-v3-staging', database_id: HOSTED_V3_TARGET.databaseId }];
  const firebase = { projectId: HOSTED_V3_TARGET.projectId, apiKey: 'synthetic-firebase-test-api-key', appOrigin: HOSTED_V3_TARGET.origin, authDomain: `${HOSTED_V3_TARGET.projectId}.firebaseapp.com`, appId: '1:123:web:abc' };
  return { production, staging, firebase };
}
test('hosted UI accepts only a new private output option and never accepts a URL or write mode', () => {
  assert.deepEqual(parseHostedUiArguments(['--output', '.private/new.json'], {}), { output: '.private/new.json', headed: false, playwrightModuleDir: undefined, executablePath: undefined });
  assert.equal(parseHostedUiArguments(['--output', '.private/new.json', '--headed'], { BILLING_UI_BROWSER_EXECUTABLE: 'C:\\Browser Files\\edge.exe' }).headed, true);
  for (const args of [[], ['--writes'], ['--url', HOSTED_V3_TARGET.origin], ['--output', 'a', '--output', 'b'], ['--output']]) assert.throws(() => parseHostedUiArguments(args));
});

test('explicit response evidence drains before browser disposal and incomplete proof fails closed', async t => {
  const original = globalThis.__capacityObserveBrowserContext;
  t.after(() => { if (original === undefined) delete globalThis.__capacityObserveBrowserContext; else globalThis.__capacityObserveBrowserContext = original; });
  for (const complete of [true, false]) {
    const order = [];
    globalThis.__capacityObserveBrowserContext = (_context, { role }) => {
      order.push(`observe-${role}`); return { async drain() { order.push('proof-drained'); return { complete }; } };
    };
    const runtime = { chromium: { async launch() { return {
      async newContext() { return { async route() { throw new Error('Stop this isolated probe before sign-in'); } }; },
      async close() { order.push('browser-closed'); },
    }; } } };
    const report = await hostedUiJourney({ settings: { ...HOSTED_V3_TARGET, apiKey: configs().firebase.apiKey },
      credentials: { owner: { email: 'owner@example.test', password: 'fictional' }, resident: { email: 'resident@example.test', password: 'fictional' } },
      runtime, screenshotDir: tmpdir() });
    assert.deepEqual(order, ['observe-owner', 'proof-drained', 'browser-closed']);
    assert.equal(report.status, 'failed'); assert.equal(report.failure, 'BROWSER_CHECK_FAILED');
    assert.equal(report.counters.failedApiReads, Number(!complete));
  }
});

test('write firewall allows pinned household reads and rejects every mutation or alternative target', () => {
  for (const path of ['/api', '/api/v3/session', '/api/backup', '/api/v3/attendance?start=2025-01-01']) assert.equal(hostedUiRequestAllowed(HOSTED_V3_TARGET.origin + path, 'GET'), true);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal(hostedUiRequestAllowed(HOSTED_V3_TARGET.origin + '/api/v3/commands', method), false);
  for (const url of ['https://coliving-calculator.yujinyang1998.workers.dev/api/backup', 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword', HOSTED_V3_TARGET.origin + '/api-elsewhere']) assert.equal(hostedUiRequestAllowed(url, 'GET'), false);
});

test('resident read validator rejects another resident attendance, unrelated transfers and nested private source evidence', () => {
  const value = { apiVersion: 3, environment: 'staging', actor: 'B', scope: 'period', data: { attendance: [{ memberId: 'B', days: 0 }], historicalBreakdown: { rooms: [{ name: 'Synthetic shared room', total: 100 }] } } };
  assert.equal(residentProjectionIsPrivate(value), true);
  for (const changed of [
    { ...value, data: { attendance: [{ memberId: 'A', date: '2025-01-01' }] } },
    { ...value, data: { invoices: [{ sourceEvidence: { baseline: 'private' } }] } },
    { ...value, scope: 'balances', data: { payments: [{ fromId: 'A', toId: 'C' }] } },
    { ...value, data: { commandHistory: [] } },
  ]) assert.equal(residentProjectionIsPrivate(changed), false);
  assert.equal(residentProjectionIsPrivate({ ...value, scope: 'balances', data: { payments: [{ fromId: 'B', toId: 'A' }] } }), true);
});

test('wrong environment and missing independent credentials stop before a browser can open', async () => {
  let launched = 0; const runtime = { chromium: { launch: async () => { launched++; throw new Error('must not open'); } } };
  assert.equal((await hostedUiJourney({ settings: { ...HOSTED_V3_TARGET, origin: 'https://example.test' }, runtime })).failure, 'PINNED_STAGING_TARGET_REQUIRED');
  assert.equal((await hostedUiJourney({ settings: HOSTED_V3_TARGET, runtime, screenshotDir: 'unused', credentials: { owner: { email: 'same@example.test', password: 'private' }, resident: { email: 'same@example.test', password: 'private' } } })).failure, 'DISTINCT_STAGING_CREDENTIALS_REQUIRED');
  assert.equal(launched, 0);
});

test('runner validates target and private output before loading .env, and never overwrites evidence', async t => {
  const root = mkdtempSync(join(tmpdir(), 'billing v3 hosted ui ')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const { production, staging, firebase } = configs(), env = {}, logs = []; let loaded = 0, browserLoaded = 0;
  const dependencies = { root, env, read: name => name === 'wrangler.billing-v3-production.jsonc' ? production : name === 'wrangler.billing-v3-staging.jsonc' ? staging : firebase,
    loadEnv: path => { assert.equal(path, resolve(root, '.env')); loaded++; Object.assign(env, { COLIVING_STAGING_OWNER_EMAIL: 'owner@example.test', COLIVING_STAGING_OWNER_PASSWORD: 'private-owner-password', COLIVING_STAGING_RESIDENT_EMAIL: 'resident@example.test', COLIVING_STAGING_RESIDENT_PASSWORD: 'private-resident-password' }); },
    loadRuntime: () => { browserLoaded++; return {}; }, log: value => logs.push(value),
    journey: async options => {
      assert.equal(options.credentials.owner.password, 'private-owner-password'); assert.equal(options.settings.origin, HOSTED_V3_TARGET.origin); assert.match(options.screenshotDir, /\.private/);
      return { status: 'passed', counters: { checks: 1, passedChecks: 1 }, scope: 'Synthetic wrapper test only; no browser or hosted evidence.' };
    } };
  const options = parseHostedUiArguments(['--output', '.private/ui/once.json']);
  assert.equal((await runHostedUi(options, dependencies)).exitCode, 0); assert.equal(loaded, 1); assert.equal(browserLoaded, 1);
  const saved = readFileSync(join(root, '.private/ui/once.json'), 'utf8'); assert.doesNotMatch(saved + logs.join(''), /owner@example|resident@example|private-owner-password|private-resident-password|Bearer|idToken/);
  await assert.rejects(runHostedUi(options, dependencies)); assert.equal(loaded, 1);
  await assert.rejects(runHostedUi({ ...options, output: '../outside.json' }, dependencies)); assert.equal(loaded, 1);
  staging.d1_databases[0].database_id = production.d1_databases[0].database_id;
  await assert.rejects(runHostedUi({ ...options, output: '.private/ui/refused.json' }, dependencies)); assert.equal(loaded, 1);
});

test('raw setup and browser failures produce only sanitized private evidence and log summaries', async t => {
  const root = mkdtempSync(join(tmpdir(), 'billing v3 hosted ui failure ')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const { production, staging, firebase } = configs(), logs = [];
  const result = await runHostedUi({ output: '.private/failure.json' }, { root, env: {}, read: name => name === 'wrangler.billing-v3-production.jsonc' ? production : name === 'wrangler.billing-v3-staging.jsonc' ? staging : firebase,
    loadEnv: () => {}, loadRuntime: () => { throw new Error('private-owner-password bearer-token household raw details'); }, log: value => logs.push(value) });
  assert.equal(result.exitCode, 1); const saved = readFileSync(join(root, '.private/failure.json'), 'utf8');
  assert.match(saved, /LOCAL_HOSTED_UI_SETUP_FAILED/); assert.doesNotMatch(saved + logs.join(''), /private-owner-password|bearer-token|household raw/);
});
