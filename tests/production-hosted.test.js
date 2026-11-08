import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAINTENANCE_TARGETS } from '../tools/migration/billing-v3-operator.js';
import { parseProductionHostedArguments, productionHostedRequestAllowed, assertProductionHostedTarget, productionHostedJourney, runProductionHosted } from '../tools/verification/production-hosted.mjs';

const pinned = MAINTENANCE_TARGETS.production;
const settings = () => ({ environment: 'production', projectId: pinned.firebaseProjectId, origin: pinned.origin,
  accountId: pinned.accountId, worker: pinned.worker, databaseId: pinned.databaseId, databaseName: pinned.databaseName });
const firebase = () => ({ projectId: pinned.firebaseProjectId, authDomain: `${pinned.firebaseProjectId}.firebaseapp.com`, appId: '1:123:web:abc', apiKey: 'synthetic-firebase-test-api-key' });

test('production runner accepts only new private output and only pinned GET requests', () => {
  assert.deepEqual(parseProductionHostedArguments(['--output', '.private/new.json']), { output: '.private/new.json' });
  for (const args of [[], ['--writes'], ['--target', 'staging'], ['--url', pinned.origin], ['--output', 'a', '--output', 'b']]) assert.throws(() => parseProductionHostedArguments(args));
  assertProductionHostedTarget(settings());
  for (const key of ['origin', 'projectId', 'accountId', 'worker', 'databaseId', 'databaseName', 'environment']) assert.throws(() => assertProductionHostedTarget({ ...settings(), [key]: 'other' }));
  for (const path of ['/api', '/api/backup', '/api/v3/session']) assert.equal(productionHostedRequestAllowed(pinned.origin + path, 'GET'), true);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal(productionHostedRequestAllowed(pinned.origin + '/api/v3/commands', method), false);
  for (const url of ['https://example.test/api/backup', pinned.origin + '/api-other', 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword']) assert.equal(productionHostedRequestAllowed(url, 'GET'), false);
});

test('the real browser route adapter aborts production writes and other app targets', async () => {
  let routeHandler, closed = 0;
  const report = await productionHostedJourney({ settings: settings(), credential: { email: 'owner@example.test', password: 'fictional' },
    runtime: { chromium: { async launch() { return { version: () => 'fixture', async newContext() { return {
      async route(_predicate, handler) { routeHandler = handler; }, async newPage() { throw Error('stop before login'); }, async close() { closed++; },
    }; }, async close() { closed++; } }; } } } });
  assert.equal(report.status, 'failed'); assert.equal(closed, 2);
  const outcomes = [];
  for (const [url, method] of [[pinned.origin + '/api/backup', 'GET'], [pinned.origin + '/api/v3/commands', 'POST'], ['https://elsewhere.test/api/backup', 'GET']]) {
    await routeHandler({ request: () => ({ url: () => url, method: () => method }), continue: () => outcomes.push('continued'), abort: () => outcomes.push('aborted') });
  }
  assert.deepEqual(outcomes, ['continued', 'aborted', 'aborted']); assert.equal(report.counters.blockedMutations, 2);
});

test('wrong target and missing credentials stop before browser launch', async () => {
  let launches = 0; const runtime = { chromium: { launch() { launches++; throw Error(); } } };
  assert.equal((await productionHostedJourney({ settings: { ...settings(), environment: 'staging' }, runtime })).failure, 'PINNED_PRODUCTION_TARGET_REQUIRED');
  assert.equal((await productionHostedJourney({ settings: settings(), runtime })).failure, 'PRODUCTION_OWNER_CREDENTIALS_REQUIRED');
  assert.equal(launches, 0);
});

test('runner validates target/output before loading credentials and retains sanitized failure before cleanup', async t => {
  const root = mkdtempSync(join(tmpdir(), 'production-hosted-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  let loaded = 0; const logs = [], output = '.private/check.json';
  const dependencies = { root, env: {}, targets: () => [settings()], firebase, credentials: () => { loaded++; return { values: {
    COLIVING_PRODUCTION_OWNER_EMAIL: 'owner@example.test', COLIVING_PRODUCTION_OWNER_PASSWORD: 'fictional-private-password',
  } }; }, browserRuntime: () => ({ moduleDir: 'fixture', executablePath: 'fixture' }), loadRuntime: () => ({}), log: value => logs.push(value),
    journey: async ({ credential, onFailure }) => {
      assert.equal(credential.password, 'fictional-private-password'); const report = { status: 'failed', failure: 'SYNTHETIC_PRIMARY_FAILURE' };
      onFailure(report); assert.equal(JSON.parse(readFileSync(join(root, output), 'utf8')).failure, report.failure); return report;
    } };
  await assert.rejects(runProductionHosted({ output: '../outside.json' }, dependencies)); assert.equal(loaded, 0);
  const result = await runProductionHosted({ output }, dependencies); assert.equal(result.exitCode, 1); assert.equal(loaded, 1);
  await assert.rejects(runProductionHosted({ output }, dependencies)); assert.equal(loaded, 1);
  await assert.rejects(runProductionHosted({ output: '.private/wrong.json' }, { ...dependencies, targets: () => [{ ...settings(), projectId: 'other' }] })); assert.equal(loaded, 1);
  const evidence = readFileSync(join(root, output), 'utf8') + logs.join(''); assert.doesNotMatch(evidence, /fictional-private-password|owner@example|Bearer|idToken/);
});

test('raw local errors never enter production evidence', async t => {
  const root = mkdtempSync(join(tmpdir(), 'production-hosted-error-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = await runProductionHosted({ output: '.private/error.json' }, { root, env: {}, targets: () => [settings()], firebase,
    credentials: () => { throw Error('private household raw token'); }, log: () => {} });
  assert.equal(result.exitCode, 1); assert.doesNotMatch(readFileSync(join(root, '.private/error.json'), 'utf8'), /household raw token/);
});

test('a hung browser close is bounded and cannot replace an already persisted primary failure', { timeout: 5000 }, async () => {
  const order = [];
  const report = await productionHostedJourney({ settings: settings(), credential: { email: 'owner@example.test', password: 'fictional' },
    onFailure: partial => { assert.equal(partial.failure, 'PRODUCTION_BROWSER_CHECK_FAILED'); order.push('persisted-primary'); },
    runtime: { chromium: { async launch() { return { async newContext() { return {
      async route() { throw Error('synthetic journey failed'); }, async close() { order.push('context-close'); },
    }; }, async close() { order.push('browser-close'); return new Promise(() => {}); } }; } } } });
  assert.deepEqual(order, ['persisted-primary', 'context-close', 'browser-close']);
  assert.equal(report.status, 'failed'); assert.equal(report.failure, 'PRODUCTION_BROWSER_CHECK_FAILED');
  assert.equal(report.counters.teardownFailures, 1); assert.ok(report.endedAt);
});
