import test from 'node:test';
import assert from 'node:assert/strict';
import { fixedWindow, conservativeValue, stableMeterFingerprint, settleMeter, buildMeterQuery, parseMeterResponse, networkSummary, retainedGrowth, assessCohortTraffic } from '../tools/verification/capacity-meter.js';
import { conservativeMeterValue } from '../tools/verification/development-capacity.js';

const window = { start: '2026-10-26T10:00:00.000Z', end: '2026-10-26T10:04:00.000Z' };
const point = (sum = 2) => ({ units: 'GB*s', sum, sampleInterval: 1, confidence95: { estimate: sum, lower: 0, upper: 0, isValid: false, sampleSize: 2 }, minutes: [{ start: window.start, end: '2026-10-26T10:01:00.000Z', present: true, sum }], window, minutesComplete: true });
test('fixed cohort bounds include setup and at least two quiet minutes and never slide', () => {
  assert.deepEqual(fixedWindow('2026-10-26T10:00:12Z', '2026-10-26T10:01:05Z'), window);
  assert.throws(() => fixedWindow('2026-10-26T10:01:05Z', '2026-10-26T10:00:12Z'));
});
test('duration GB*s is not converted from active-time microseconds', () => {
  assert.equal(conservativeValue(point(2.5)), 2.5);
  assert.equal(conservativeValue({ ...point(), sampleInterval: 2 }), null);
  assert.equal(conservativeValue({ ...point(), sampleInterval: 2, confidence95: { estimate: 2, lower: 1, upper: 3.2, isValid: true, sampleSize: 20 } }), 3.2);
  assert.equal(conservativeValue({ ...point(), sampleInterval: null }), null);
});
test('stable fingerprints include confidence and per-minute values', () => {
  const a = point(); assert.notEqual(stableMeterFingerprint(a), stableMeterFingerprint({ ...a, minutes: [{ sum: 3 }] }));
  assert.equal(stableMeterFingerprint(a), stableMeterFingerprint({ ...a, units: 'different auxiliary label' }));
});
test('lagging fixed-window metrics need two unchanged complete reads at least sixty seconds apart', async () => {
  let time = Date.parse(window.end), calls = 0; const saved = [];
  const result = await settleMeter({ window, now: () => time, sleep: async ms => { time += ms; }, query: async () => ({ x: point(++calls < 2 ? 1 : 2) }), save: async value => saved.push(value), maxWaitMs: 180000 });
  assert.equal(result.status, 'passed'); assert.equal(calls, 3); assert.equal(saved.length, 3);
  assert.ok(Date.parse(result.meters.x.stableReads[1].observedAt) - Date.parse(result.meters.x.stableReads[0].observedAt) >= 60000);
});
test('invalid sampled confidence remains pending after the bounded settlement timeout', async () => {
  let time = Date.parse(window.end);
  const result = await settleMeter({ window, now: () => time, sleep: async ms => { time += ms; }, query: async () => ({ x: { ...point(), sampleInterval: 2 } }), save: async () => {}, maxWaitMs: 60000 });
  assert.equal(result.status, 'pending'); assert.equal(result.resources.x, null);
});
test('queries scope cohort meters and keep account-wide observations separate', () => {
  const q = buildMeterQuery(window); assert.match(q, /namespaceId:"b883c8954acf43beaa19f2ce1dac4498"/); assert.match(q, /databaseId:"a715fda2-e2a5-4f2e-aa7b-ceeb8a9e1ebc"/); assert.match(q, /datetime_lt:/); assert.match(q, /confidence\(level:0\.95\)/);
  assert.doesNotMatch(buildMeterQuery(window, { accountWide: true }), /namespaceId:|databaseId:|scriptName:/);
  assert.throws(() => buildMeterQuery({ ...window, end: '2026-10-26T10:04:01Z' }));
});
test('network peaks charge intervals to every intersecting UTC minute and retain failed traffic', () => {
  const events = [{ kind: 'application', authenticated: true, startedAt: '2026-10-26T10:00:59Z', endedAt: '2026-10-26T10:01:01Z', status: 500 }, { kind: 'identity', method: 'signInWithPassword', startedAt: '2026-10-26T10:01:02Z', endedAt: '2026-10-26T10:01:03Z', status: 200 }];
  const value = networkSummary(events); assert.equal(value.auth.authenticatedApiRequests, 1); assert.equal(value.auth.passwordLogins, 1); assert.equal(value.peaks.firebaseIdentityQueriesPerMinute, 2);
});
test('unchanged physical size after writes cannot assert zero retained growth', () => {
  const before = { databaseId: 'x', bytes: 4096, observedAt: window.start }, after = { databaseId: 'x', bytes: 4096, observedAt: window.end };
  assert.equal(retainedGrowth(before, after, { rowsWritten: 2 }).complete, false);
  assert.equal(retainedGrowth(before, after, { rowsWritten: 0, stateHashBefore: 'same', stateHashAfter: 'same' }).bytes, 0);
  assert.equal(retainedGrowth(before, { ...after, bytes: 8192 }, { rowsWritten: 2 }).bytes, 4096);
});

test('parsed platform aggregates integrate with the gate and preserve quiet-minute absence', async () => {
  const row = (sum, dimensions) => ({ sum, avg: { sampleInterval: 1 }, confidence: { sum: Object.fromEntries(Object.entries(sum).map(([field, value]) => [field, { estimate: value, lower: 0, upper: 0, isValid: false, sampleSize: 1 }])) }, ...(dimensions ? { dimensions } : {}) });
  const data = {};
  for (const [alias, sums] of Object.entries({ workers: { requests: 10 }, objects: { requests: 10 }, duration: { duration: 1.25, rowsRead: 0, rowsWritten: 0, activeTime: 9999999, cpuTime: 1000 }, d1: { rowsRead: 20, rowsWritten: 2 } })) {
    data[alias + '_aggregate'] = [row(sums)]; data[alias + '_minutes'] = [row(sums, { datetimeMinute: window.start })];
  }
  let time = Date.parse(window.end);
  const result = await settleMeter({ window, now: () => time, sleep: async ms => { time += ms; }, query: async () => parseMeterResponse({ status: 200, data: { viewer: { accounts: [data] } } }, window) });
  assert.equal(result.status, 'passed');
  const duration = result.meters.durableObjectDurationGbSeconds;
  assert.equal(duration.units, 'GB*s'); assert.equal(duration.auxiliary.activeTime.units, 'microseconds');
  assert.equal(duration.minutes[1].present, false); assert.equal(duration.minutes[1].sum, null);
  assert.equal(conservativeMeterValue(duration, window, '2026-10-26T10:06:00.000Z').value, 1.25);
  assert.equal(conservativeMeterValue(result.meters.d1RowsRead, window, '2026-10-26T10:06:00.000Z').value, 20);
  assert.throws(() => parseMeterResponse({ status: 200, errors: [{ message: 'partial query' }], data: { viewer: { accounts: [data] } } }, window));
});

test('account-day queries permit a complete UTC day while cohort windows remain bounded', () => {
  const day = { start: '2026-10-26T00:00:00.000Z', end: '2026-10-26T12:00:00.000Z' };
  assert.throws(() => buildMeterQuery(day)); assert.match(buildMeterQuery(day, { accountWide: true }), /2026-10-26T00:00/);
});

test('extra Worker traffic is pending and lost delivery needs explicit physical response proof', () => {
  const event = { kind: 'application', status: 200, role: 'owner', startedAt: window.start, endedAt: '2026-10-26T10:00:01.000Z' };
  const input = { events: [event], meters: { workerRequests: point(1), durableObjectRequests: point(0) }, workerFirstPaths: ['/api', '/api/*'] };
  assert.equal(assessCohortTraffic(input).status, 'passed');
  assert.equal(assessCohortTraffic({ ...input, meters: { ...input.meters, workerRequests: point(2) } }).status, 'pending');
  const lost = { ...event, status: 0 }; assert.equal(assessCohortTraffic({ ...input, events: [lost] }).status, 'pending');
  const proof = { ...lost, status: 200, traceId: '11111111-1111-4111-8111-111111111111', reportSha256: 'a'.repeat(64) };
  assert.equal(assessCohortTraffic({ ...input, events: [lost], deliveredFailureProofs: [proof] }).status, 'passed');
});
