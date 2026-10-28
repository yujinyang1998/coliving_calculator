import test from 'node:test';
import assert from 'node:assert/strict';
import { collectDevelopmentWindow } from '../tools/verification/development-collection.js';
import { DEVELOPMENT_SCOPE } from '../tools/verification/capacity-meter.js';

const minute = 60000;
const window = { start: '2026-10-28T10:00:00.000Z', end: '2026-10-28T10:01:00.000Z' };
const end = Date.parse(window.end), deadline = end + 15 * minute;
const event = { kind: 'application', authenticated: true, complete: true, role: 'owner', status: 200,
  startedAt: '2026-10-28T10:00:10.000Z', endedAt: '2026-10-28T10:00:11.000Z' };
const inventory = bytes => ({ databaseId: DEVELOPMENT_SCOPE.databaseId, bytes, complete: true });
function meters(overrides = {}) {
  return Object.fromEntries(Object.entries({ workerRequests: 1, durableObjectRequests: 1, d1RowsRead: 10, d1RowsWritten: 0,
    durableObjectDurationGbSeconds: 0.1 }).map(([key, sum]) => [key, { sum, sampleInterval: 1,
      confidence95: { estimate: sum, lower: sum, upper: sum, isValid: true, sampleSize: 1 },
      units: key === 'durableObjectDurationGbSeconds' ? 'GB*s' : key.startsWith('d1') ? 'rows' : 'requests',
      window: { ...window }, minutesComplete: true, minutes: [{ ...window, present: true, sum }], ...overrides[key] }]));
}

// One shared scheduler advances concurrent collectors by actual completion time.
function clock(start = end) {
  let time = start;
  const waiting = [];
  function sleep(ms, { signal } = {}) {
    return new Promise((resolve, reject) => {
      const task = { at: time + ms, done: false };
      const abort = () => { if (!task.done) { task.done = true; reject(signal.reason); } };
      task.finish = () => { task.done = true; signal?.removeEventListener('abort', abort); resolve(); };
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true }); waiting.push(task);
    });
  }
  async function run(promise) {
    let done = false, result, failure;
    promise.then(value => { done = true; result = value; }, error => { done = true; failure = error; });
    for (let step = 0; step < 200; step++) {
      for (let flush = 0; flush < 40; flush++) await Promise.resolve();
      if (done) { if (failure) throw failure; return result; }
      const pending = waiting.filter(task => !task.done);
      assert.ok(pending.length, 'a pending collector must have a scheduled operation');
      time = Math.min(...pending.map(task => task.at));
      pending.filter(task => task.at <= time).forEach(task => task.finish());
    }
    throw Error('Deterministic collection did not finish.');
  }
  return { now: () => time, sleep, run };
}
function fixture(options = {}, start) {
  const timer = clock(start), observations = [];
  const promise = collectDevelopmentWindow({ window, events: [event], workerFirstPaths: ['/api', '/api/*'],
    readMeters: async () => meters(), readInventory: async () => inventory(4096),
    saveObservation: async value => { observations.push(value); }, now: timer.now, sleep: timer.sleep, ...options });
  return { timer, observations, result: () => timer.run(promise) };
}

test('a slow meter cannot delay the independent inventory or extend the fixed deadline', async () => {
  const timer = clock(end - 5000), calls = [], observations = [];
  const result = await timer.run(collectDevelopmentWindow({ window, events: [event], workerFirstPaths: ['/api', '/api/*'],
    now: timer.now, sleep: timer.sleep, saveObservation: async row => { observations.push(row); },
    readInventory: async () => { calls.push(timer.now()); return inventory(4096); },
    readMeters: async ({ signal }) => { await timer.sleep(14.5 * minute, { signal }); return meters(); } }));
  assert.deepEqual(calls, [end, end + minute]);
  assert.equal(result.inventory.status, 'passed'); assert.equal(result.meter.status, 'pending');
  assert.equal(result.status, 'pending');
  assert.ok(observations.every(row => Date.parse(row.observedAt) <= deadline));
});

test('failed meter observations retain independent early storage proof and later recover', async () => {
  let attempts = 0;
  const f = fixture({ readMeters: async () => { if (++attempts <= 2) throw Error('provider unavailable'); return meters(); } });
  const result = await f.result();
  assert.equal(result.status, 'passed'); assert.equal(attempts, 4);
  assert.deepEqual(result.inventory.stableReads.map(row => Date.parse(row.observedAt)), [end, end + minute]);
  assert.equal(result.meter.observations.filter(row => row.status === 'read-failed').length, 2);
});

test('lagging size observations require two matching immutable receipts sixty seconds apart', async () => {
  let attempt = 0; const reused = inventory(4096);
  const f = fixture({ readInventory: async () => { reused.bytes = ++attempt === 1 ? 4096 : 8192; return reused; } });
  const result = await f.result();
  assert.equal(result.status, 'passed'); assert.equal(attempt, 3);
  assert.equal(result.inventory.bytes, 8192);
  assert.deepEqual(result.inventory.stableReads.map(row => Date.parse(row.observedAt)), [end + minute, end + 2 * minute]);
  const first = f.observations.find(row => row.kind === 'inventory');
  assert.equal(first.value.bytes, 4096); assert.ok(Object.isFrozen(first)); assert.ok(Object.isFrozen(first.value));
  assert.throws(() => { first.value.bytes = 99; }, TypeError);
});

test('a collector started with less than sixty seconds left cannot invent a stable pair', async () => {
  const f = fixture({}, deadline - 30000), result = await f.result();
  assert.equal(result.status, 'pending'); assert.equal(result.inventory.status, 'pending');
  assert.equal(result.inventory.observations.length, 1); assert.equal(result.meter.observations.length, 1);
  assert.equal(result.inventory.stableReads.length, 0);
});

test('an observation that cannot finish inside the deadline is aborted and never accepted', async () => {
  const timer = clock(), observations = [];
  const result = await timer.run(collectDevelopmentWindow({ window, events: [event], workerFirstPaths: ['/api', '/api/*'],
    now: timer.now, sleep: timer.sleep, saveObservation: async row => { observations.push(row); }, readMeters: async () => meters(),
    readInventory: async ({ signal }) => { await timer.sleep(15 * minute + 1, { signal }); return inventory(4096); } }));
  assert.equal(result.inventory.status, 'pending'); assert.equal(result.inventory.stableReads.length, 0);
  assert.equal(result.inventory.observations[0].error, 'DEADLINE');
  assert.equal(timer.now(), deadline);
});

test('two genuine receipts exactly sixty seconds apart at the deadline still qualify', async () => {
  const f = fixture({}, deadline - minute), result = await f.result();
  assert.equal(result.status, 'passed');
  assert.deepEqual(result.inventory.stableReads.map(row => Date.parse(row.observedAt)), [deadline - minute, deadline]);
});

test('stable raw costs survive failed traffic attribution and expose an independent quota violation', async () => {
  const raw = meters({ workerRequests: { sum: 2 }, d1RowsRead: { sum: 1100000 } });
  const f = fixture({ readMeters: async () => raw }), result = await f.result();
  assert.equal(result.meter.status, 'passed'); assert.equal(result.inventory.status, 'passed');
  assert.equal(result.traffic.status, 'pending'); assert.equal(result.status, 'pending');
  assert.equal(result.meter.resources.d1RowsRead, 1100000);
  assert.ok(result.meter.resources.d1RowsRead * 5 > 5000000, 'a separate numerical check must see the original measured cost');
  assert.equal(result.meter.resources.workerRequests, 2); assert.equal(raw.workerRequests.complete, undefined);
  assert.ok(result.meter.observations[0].value.workerRequests); assert.equal(result.releaseApproved, false);
});

test('sampled meters retain the existing confidence rules and use the conservative upper bound', async () => {
  const valid = { sum: 1, sampleInterval: 2, confidence95: { estimate: 1, lower: 0, upper: 2, isValid: true, sampleSize: 10 } };
  const passed = await fixture({ readMeters: async () => meters({ workerRequests: valid }) }).result();
  assert.equal(passed.status, 'passed'); assert.equal(passed.meter.resources.workerRequests, 2);
  const pending = await fixture({ readMeters: async () => meters({ workerRequests: { ...valid, confidence95: { ...valid.confidence95, isValid: false } } }) }).result();
  assert.equal(pending.status, 'pending'); assert.equal(pending.meter.resources.workerRequests, null);
});

test('wrong units or incomplete minute coverage cannot pass and retain raw diagnostic costs', async () => {
  for (const wrong of [{ units: 'WRONG' }, { minutes: [] }]) {
    const raw = meters({ d1RowsRead: wrong });
    const result = await fixture({ readMeters: async () => raw }).result();
    assert.equal(result.status, 'pending'); assert.equal(result.meter.status, 'pending');
    assert.equal(result.meter.resources.d1RowsRead, 10);
    assert.equal(result.meter.meters.d1RowsRead.complete, false);
    assert.deepEqual(result.meter.observations[0].value, raw);
    assert.ok(result.meter.observations.every(row => row.status === 'invalid'));
  }
  const account = meters(); account['account.workerRequests'] = { ...account.workerRequests, units: 'WRONG' };
  assert.equal((await fixture({ readMeters: async () => account }).result()).meter.status, 'pending');
});

test('duplicate, out-of-window and malformed minute series never qualify as stable costs', async () => {
  const row = { ...window, present: true, sum: 10 };
  const invalid = [[row, row], [{ ...row, start: window.end }], [{ ...row, present: 'true' }],
    [{ ...row, sum: -1 }], [{ ...row, present: false, sum: 0 }], [null]];
  for (const minutes of invalid) {
    const result = await fixture({ readMeters: async () => meters({ d1RowsRead: { minutes } }) }).result();
    assert.equal(result.status, 'pending'); assert.equal(result.meter.status, 'pending');
    assert.equal(result.meter.resources.d1RowsRead, 10);
    assert.deepEqual(result.meter.observations[0].value.d1RowsRead.minutes, minutes);
  }
  const quiet = await fixture({ readMeters: async () => meters({ d1RowsRead: { minutes: [{ ...row, present: false, sum: null }] } }) }).result();
  assert.equal(quiet.status, 'passed', 'a genuinely absent minute retains null without inventing usage');
  const longer = { ...window, end: '2026-10-28T10:02:00.000Z' }, duplicated = meters();
  for (const point of Object.values(duplicated)) {
    point.window = longer;
    point.minutes = [{ ...row, sum: point.sum }, { start: window.end, end: longer.end, present: true, sum: point.sum }];
  }
  const good = await fixture({ window: longer, readMeters: async () => duplicated }).result();
  assert.equal(good.status, 'passed', 'a complete ordered two-minute series is accepted');
  duplicated.d1RowsRead.minutes[1] = duplicated.d1RowsRead.minutes[0];
  const bad = await fixture({ window: longer, readMeters: async () => duplicated }).result();
  assert.equal(bad.meter.status, 'pending', 'duplicate coverage fails even when the expected series length matches');
});

test('unexpected inventory identities and incomplete SDK evidence remain pending', async () => {
  const wrong = await fixture({ readInventory: async () => ({ ...inventory(4096), databaseId: 'unexpected' }) }).result();
  assert.equal(wrong.inventory.status, 'pending'); assert.equal(wrong.inventory.stableReads.length, 0);
  const sdk = { kind: 'identity', complete: false, status: 200, method: 'signInWithPassword',
    startedAt: event.startedAt, endedAt: event.endedAt };
  const incomplete = await fixture({ events: [event, sdk] }).result();
  assert.equal(incomplete.meter.status, 'passed'); assert.equal(incomplete.status, 'pending');
  assert.ok(incomplete.pending.includes('NETWORK_INCOMPLETE'));
});

test('saving evidence is mandatory and a persistence failure rejects collection', async () => {
  assert.throws(() => collectDevelopmentWindow({ window }), /read.*save/i);
  await assert.rejects(fixture({ saveObservation: async () => { throw Error('exclusive evidence write failed'); } }).result(), /exclusive evidence write failed/);
});

test('an evidence write failure closes the other channel before collection rejects', async () => {
  const timer = clock(); let inventoryClosed = false;
  const promise = collectDevelopmentWindow({ window, events: [event], workerFirstPaths: ['/api', '/api/*'],
    now: timer.now, sleep: timer.sleep, readMeters: async () => meters(),
    readInventory: async ({ signal }) => { try { await timer.sleep(10 * minute, { signal }); return inventory(4096); } finally { inventoryClosed = true; } },
    saveObservation: async () => { throw Error('exclusive evidence write failed'); } });
  await assert.rejects(timer.run(promise), /exclusive evidence write failed/);
  assert.equal(inventoryClosed, true); assert.equal(timer.now(), end);
});
