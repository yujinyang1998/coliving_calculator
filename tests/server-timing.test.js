import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerTiming } from '../apps/api/server-timing.js';
import { createBillingV3Api } from '../apps/api/billing-v3.js';
import { measuredD1 } from '../apps/api/storage-metrics.js';

test('server timing has fixed labels, independent request state, and explicit inclusive spans', async () => {
  let time = 0;
  const first = createServerTiming({ now: () => time }), second = createServerTiming({ now: () => time });
  const done = first.start('auth'); time = 12.125; done(); done();
  second.sync('projection', () => { time += 2; });
  await first.measure('d1', async () => { time += 3; });
  first.sync('d1', () => { time += 4; });
  assert.equal(first.header(), 'auth;dur=12.13;desc="inclusive", d1;dur=7.00');
  assert.equal(second.header(), 'projection;dur=2.00');
  assert.throws(() => first.start('member-id-A'), /Unknown/);
});

test('failed operations retain finite timings and invalid clocks cannot emit invalid headers', async () => {
  let time = 0; const timing = createServerTiming({ now: () => time });
  await assert.rejects(timing.measure('auth', async () => { time = 8; throw new Error('private failure'); }), /private/);
  assert.equal(timing.header(), 'auth;dur=8.00;desc="inclusive"');
  const invalid = createServerTiming({ now: () => NaN }); invalid.sync('d1', () => {});
  assert.equal(invalid.header(), '');
});

test('D1 timing preserves operations, row counters and failure accounting', async () => {
  let time = 0, calls = 0;
  const result = { results: [{ value: 4 }], meta: { rows_read: 2, rows_written: 0 } };
  const raw = { bind() { return this; }, async all() { calls++; time += 5; return result; }, async run() { throw new Error('failed SQL'); } };
  const binding = { prepare: () => raw, async batch(rows) { calls += rows.length; time += 9; return rows.map(() => result); } };
  const timing = createServerTiming({ now: () => time }), measured = measuredD1(binding, { timing });
  assert.deepEqual(await measured.db.prepare('synthetic SQL').first(), { value: 4 });
  assert.deepEqual(await measured.db.batch([measured.db.prepare('other synthetic SQL')]), [result]);
  assert.deepEqual(measured.metrics, { statements: 2, rowsRead: 4, rowsWritten: 0, metadataComplete: true });
  assert.equal(calls, 2); assert.equal(timing.header(), 'd1;dur=14.00');
  await assert.rejects(measured.db.prepare('failure').run(), /failed/);
  assert.equal(measured.metrics.statements, 3); assert.equal(measured.metrics.metadataComplete, false);
});

test('API instrumentation leaves response data, authentication and read behavior unchanged', async () => {
  const state = { household: { id: 'home', name: 'Synthetic', revision: 7, primaryOwnerId: 'A', currency: 'SGD', writesPaused: false, policies: {}, entryPresets: [], checklistTemplate: [], roomNames: { r: 'Room' } },
    members: [{ id: 'A', name: 'Owner', role: 'owner', active: true, current: true, roomId: 'r' }] };
  const calls = [];
  const api = createBillingV3Api({ verifyIdentity: async (_request, _env, timing) => {
    calls.push('auth'); return timing.measure('firebase_account', async () => ({ subject: 'private-user' }));
  }, repository: () => ({ identity: async () => { calls.push('identity'); return { actor: 'A', householdId: 'home' }; },
    readScope: async (_session, selections) => { calls.push(['read', selections]); return { state }; } }) });
  const response = await api.fetch(new Request('https://example.test/api/v3/session'), { DB: {}, AUTH_PROVIDER: 'firebase', APP_ENV: 'staging' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { apiVersion: 3, actor: 'A', environment: 'staging', scope: 'session', household: state.household, members: state.members, data: {} });
  assert.deepEqual(calls, ['auth', 'identity', ['read', []]]);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('content-type'), 'application/json');
  const header = response.headers.get('server-timing');
  assert.match(header, /app;dur=\d+\.\d{2};desc="inclusive"/);
  assert.match(header, /firebase_account;dur=\d+\.\d{2}/);
  assert.match(header, /repo_identity;dur=\d+\.\d{2};desc="inclusive"/);
  assert.match(header, /projection;dur=\d+\.\d{2}/);
  assert.match(header, /serialization;dur=\d+\.\d{2}/);
  assert.doesNotMatch(header, /private-user|Owner|home|SELECT|Synthetic/);
});
