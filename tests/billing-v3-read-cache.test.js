import test from 'node:test';
import assert from 'node:assert/strict';
import { createBillingReadCache } from '../apps/client/src/billing-v3-read-cache.js';

const response = (scope, revision = 4, extra = {}) => ({ apiVersion: 3, scope, environment: 'staging', actor: 'A',
  household: { id: 'home', revision, primaryOwnerId: 'A' },
  members: [{ id: 'A', role: 'owner', active: true, current: true }], data: { value: scope }, ...extra });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const code = expected => error => error.code === expected;
const bound = options => { const cache = createBillingReadCache(options); cache.bindUser('firebase-user-A'); return cache; };

test('startup snapshots alias resolved selectors without becoming detailed-period data', async () => {
  const cache = bound();
  const value = response('startup', 4, { data: { section: 'home', billingPeriods: [{ id: 'first' }], selectedPeriodId: 'first', page: { chargeCount: 2 } } });
  await cache.read('startup', { section: 'home' }, async () => value);
  assert.equal(cache.peek('startup', { section: 'home', periodId: 'first' }).response.data.page.chargeCount, 2);
  assert.equal(cache.peek('startup', { section: 'bills', periodId: 'first' }), undefined);
  assert.equal(cache.peek('period', { periodId: 'first' }), undefined);
  await assert.rejects(cache.read('startup', { section: 'balances' }, async () => value), code('RESPONSE'));
});

test('cache revalidates reads and returns detached, parameter-specific previews with timestamps', async () => {
  let now = 100, calls = 0;
  const cache = bound({ now: () => now });
  const fetch = async () => { calls++; return response('attendance'); };
  const entry = await cache.read('attendance', { memberId: 'A', start: '2026-10-01', end: '2026-10-26' }, fetch);
  entry.response.data.value = 'mutated';
  const preview = cache.peek('attendance', { end: '2026-10-26', memberId: 'A', start: '2026-10-01', ignored: undefined });
  assert.equal(preview.response.data.value, 'attendance'); assert.equal(preview.fetchedAt, 100); assert.equal(preview.stale, false);
  preview.response.members[0].role = 'resident';
  assert.equal(cache.context().members[0].role, 'owner');
  assert.equal(cache.peek('attendance', { memberId: 'B', start: '2026-10-01', end: '2026-10-26' }), undefined);
  now = 200;
  await cache.read('attendance', { memberId: 'A', start: '2026-10-01', end: '2026-10-26' }, fetch);
  assert.equal(calls, 2); assert.equal(cache.peek('attendance', { memberId: 'A', start: '2026-10-01', end: '2026-10-26' }).fetchedAt, 200);
});

test('identical in-flight reads are deduplicated but callers receive detached values', async () => {
  const cache = bound(), gate = deferred(); let calls = 0;
  const fetch = () => { calls++; return gate.promise; };
  const one = cache.read('period', { periodId: 'october' }, fetch), two = cache.read('period', { periodId: 'october' }, fetch);
  await Promise.resolve(); assert.equal(calls, 1);
  gate.resolve(response('period')); const [left, right] = await Promise.all([one, two]);
  left.response.data.value = 'changed'; assert.equal(right.response.data.value, 'period');
});

test('a failed refresh keeps its last value stale and permits a new retry', async () => {
  const cache = bound(); await cache.read('balances', {}, async () => response('balances'));
  await assert.rejects(cache.read('balances', {}, async () => { throw Object.assign(new Error('Offline'), { code: 'NETWORK' }); }), code('NETWORK'));
  assert.equal(cache.peek('balances').response.data.value, 'balances'); assert.equal(cache.peek('balances').stale, true);
  const recovered = await cache.read('balances', {}, async () => response('balances'));
  assert.equal(recovered.stale, false);
});

test('newer revisions invalidate older previews and late lower revisions cannot replace them', async () => {
  const cache = bound(); await cache.read('period', { periodId: 'october' }, async () => response('period'));
  const gate = deferred(), old = cache.read('notifications', {}, () => gate.promise);
  await cache.read('balances', {}, async () => response('balances', 5));
  assert.equal(cache.peek('period', { periodId: 'october' }).stale, true);
  assert.equal(cache.peek('balances').stale, false);
  gate.resolve(response('notifications', 4)); await assert.rejects(old, code('STALE_RESPONSE'));
  assert.equal(cache.peek('notifications'), undefined); assert.equal(cache.context().household.revision, 5);
});

test('save invalidation retains previews and retires already-started requests', async () => {
  const cache = bound(); await cache.read('balances', {}, async () => response('balances'));
  const gate = deferred(), old = cache.read('periods', {}, () => gate.promise);
  await Promise.resolve();
  cache.invalidate(); assert.equal(cache.peek('balances').stale, true);
  const next = await cache.read('periods', {}, async () => response('periods', 5));
  gate.resolve(response('periods')); await assert.rejects(old, code('OBSOLETE'));
  assert.equal(next.response.household.revision, 5); assert.equal(cache.peek('periods').response.household.revision, 5);
});

test('same UID preserves memory across remounts; another user or sign-out removes it', async () => {
  const cache = bound(); await cache.read('periods', {}, async () => response('periods'));
  cache.bindUser('firebase-user-A'); assert.ok(cache.peek('periods'));
  const gate = deferred(), old = cache.read('balances', {}, () => gate.promise);
  await Promise.resolve();
  cache.bindUser('firebase-user-B'); assert.equal(cache.context(), null); assert.equal(cache.peek('periods'), undefined);
  await cache.read('periods', {}, async () => response('periods', 1, { actor: 'B', members: [{ id: 'B', role: 'resident', active: true, current: true }] }));
  gate.reject(Object.assign(new Error('Old session expired'), { status: 401 })); await assert.rejects(old, code('OBSOLETE'));
  assert.equal(cache.context().actor, 'B');
  cache.clear(); assert.equal(cache.peek('periods'), undefined); assert.equal(cache.context(), null);
  await assert.rejects(cache.read('periods', {}, async () => response('periods')), code('UNAUTHENTICATED'));
});

test('environment, household, actor, and authorization changes clear previous private values', async () => {
  for (const extra of [{ environment: 'production' }, { household: { id: 'other', revision: 4, primaryOwnerId: 'A' } },
    { actor: 'B', members: [{ id: 'B', role: 'resident', active: true }] },
    { members: [{ id: 'A', role: 'resident', active: true, current: true }] },
    { members: [{ id: 'A', role: 'owner', active: false, current: true }] },
    { household: { id: 'home', revision: 4, primaryOwnerId: 'B' } }]) {
    const cache = bound(); await cache.read('periods', {}, async () => response('periods'));
    await assert.rejects(cache.read('balances', {}, async () => response('balances', 4, extra)), code('SCOPE_CHANGED'));
    assert.equal(cache.peek('periods'), undefined); assert.equal(cache.context(), null);
  }
});

test('current authorization failures clear private values, while other errors preserve stale previews', async () => {
  for (const status of [401, 403]) {
    const cache = bound(); await cache.read('balances', {}, async () => response('balances'));
    await assert.rejects(cache.read('balances', {}, async () => { throw Object.assign(new Error('Denied'), { status }); }), error => error.status === status);
    assert.equal(cache.peek('balances'), undefined); assert.equal(cache.context(), null);
  }
});

test('cache is bounded by recently used resources and does not evict active read promises', async () => {
  const cache = bound({ limit: 2 });
  await cache.read('period', { periodId: 'a' }, async () => response('period'));
  await cache.read('period', { periodId: 'b' }, async () => response('period'));
  cache.peek('period', { periodId: 'a' });
  await cache.read('period', { periodId: 'c' }, async () => response('period'));
  assert.ok(cache.peek('period', { periodId: 'a' })); assert.equal(cache.peek('period', { periodId: 'b' }), undefined);
  assert.ok(cache.peek('period', { periodId: 'c' }));
});

test('cache accepts only known reads and validated response envelopes', async () => {
  const cache = bound(); let called = false;
  await assert.rejects(cache.read('commands', {}, async () => { called = true; return response('commands'); }), code('RESPONSE'));
  assert.equal(called, false);
  for (const invalid of [{}, response('period'), response('balances', -1), response('balances', 4, { members: [] })]) {
    await assert.rejects(cache.read('balances', {}, async () => invalid), code('RESPONSE'));
    assert.equal(cache.peek('balances'), undefined);
  }
});
