import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { reportFreePlatformCapacity, runFreePlatformCapacity, PLATFORM_LIMITS, D1_DATABASE_LIMIT_BYTES } from '../tools/verification/free-platform-capacity.js';
import { reportFreeCapacity } from '../tools/verification/free-capacity.js';
import { REQUIRED_V3_PAYMENT_ACTIONS } from '../tools/verification/cloud-cpu.js';

const observedAt = '2026-10-25T04:00:00.000Z', now = () => '2026-10-25T04:05:00.000Z';
const hash = text => createHash('sha256').update(text).digest('hex');
const report = input => reportFreePlatformCapacity(input, { now });
function fixture() {
  const events = [], paths = ['startup-home','startup-bills','startup-attendance','startup-balances','startup-household','startup-notifications','period','preview'];
  for (const kind of ['gateway','object']) for (let n = 0; n < 65; n++) events.push({
    kind, id: `${kind}-${n}`, phase: n < 5 ? 'cold' : 'warm', activationId: `${kind}-activation-${n < 5 ? n : 5}`,
    cpuTime: kind === 'gateway' ? 1 : 20, wallTime: 100, status: 200, outcome: 'ok',
    path: '/api/v3/' + (n < 35 ? paths[n % paths.length].split('-')[0] : 'commands'),
    action: n < 35 ? 'read' : REQUIRED_V3_PAYMENT_ACTIONS[(n - 35) % REQUIRED_V3_PAYMENT_ACTIONS.length],
    d1: { statements: 5, rowsRead: 20, rowsWritten: n < 35 ? 0 : 1, metadataComplete: true,
      ...(n < 35 && paths[n % paths.length].startsWith('startup-') ? { startupSection: paths[n % paths.length].slice('startup-'.length), startupPeriodMonthMax: 2 } : {}) },
  });
  const cpuEvidenceText = JSON.stringify({ formatVersion: 1, source: 'cloudflare-native', apiVersion: 3,
    environment: 'staging', worker: 'test-worker', deploymentId: 'test-deployment', events });
  const capacityReport = reportFreeCapacity({ events, apiVersion: 3, observedAt, freePlanConfirmed: true,
    accountUsage: ['workerRequests','durableObjectRequests','d1RowsRead','d1RowsWritten'].map(resource => ({ resource, used: 100, period: '2026-10-25' })) }, { now });
  assert.equal(capacityReport.status, 'passed');
  capacityReport.evidence = { cpuSha256: hash(cpuEvidenceText) };
  const platformUsage = { formatVersion: 1, observedAt, plans: { workersFree: true, firebaseSpark: true, firebaseIdentityPlatform: false },
    scope: { cloudflareAccountComplete: true, firebaseProjectMatchesDeployment: true, projectQuotasReviewed: true,
      otherUsageReviewed: true, passwordProviderOnly: true, hibernationEligible: true, noObjectStorageCalls: true },
    workload: { peakApiRequestsPerMinute: 60, peakAdditionalIdentityQueriesPerMinute: 4, peakTokenExchangesPerMinute: 4,
      dailyResetEmails: 1, dailyVerificationEmails: 1, dailyActiveUsers: 4, monthlyActiveUsers: 4 },
    d1DatabaseInventory: { observedAt, measurement: 'complete-inventory', completeAccount: true, databases: [{ id: 'private-database-a', usedBytes: 100000 }] },
    storageGrowth: { reviewed: true, horizonDays: 30, d1BytesPerDay: 100, objectBytesPerDay: 0, plannedD1Bytes: 10000, plannedObjectBytes: 12000,
      d1Databases: [{ id: 'private-database-a', plannedBytes: 10000, bytesPerDay: 100, otherReserved: 0 }] },
    resources: Object.entries(PLATFORM_LIMITS).filter(([resource]) => !['firebaseDailyActiveUsers','firebaseMonthlyActiveUsers'].includes(resource)).map(([resource, limit]) => ({
      resource, used: resource.startsWith('firebase') ? 0 : resource.endsWith('StorageBytes') ? 100000 : 100,
      otherReserved: 0, measurement: 'platform-meter', period: '2026-10-25',
      window: resource.endsWith('StorageBytes') ? 'stored' : resource.endsWith('PerMinute') ? 'minute' : 'day',
      ...(resource.startsWith('firebase') ? { limit, quotaConfirmed: true } : {}),
    })) };
  return { cpuEvidenceText, capacityReport, platformUsage };
}
const resource = (input, name) => input.platformUsage.resources.find(row => row.resource === name);

test('supplement conservatively reserves current usage plus fivefold workload, duration and horizon growth', () => {
  const result = report(fixture()); assert.equal(result.status, 'passed', JSON.stringify(result));
  assert.equal(result.dailyApiRequests, 4500); assert.equal(result.fivefoldDailyAccountLookups, 22500);
  assert.equal(result.resources.durableObjectDurationGbSeconds.forecast, 57.6);
  assert.equal(result.resources.durableObjectDurationGbSeconds.requiredReserve, 288);
  assert.equal(result.resources.durableObjectDurationGbSeconds.remaining, 12900);
  assert.equal(result.resources.d1StorageBytes.forecast, 13000); assert.equal(result.resources.d1StorageBytes.requiredReserve, 65000);
  assert.equal(result.resources.firebaseIdentityQueriesPerMinute.forecast, 64);
  assert.equal(result.resources.firebaseUserQueriesPerMinute.forecast, 64);
  assert.equal(result.d1Databases.forecasts[0].requiredReserve, 65000);
  assert.equal(result.d1Databases.limit, 500000000);
});

test('a database can fail its 500MB Free budget while the 5GB account forecast still fits', () => {
  const input = fixture(), growth = input.platformUsage.storageGrowth;
  growth.d1BytesPerDay = 131072 * 100; growth.d1Databases[0].bytesPerDay = growth.d1BytesPerDay;
  const result = report(input);
  assert.equal(result.status, 'failed');
  assert.ok(result.resources.d1StorageBytes.requiredReserve < result.resources.d1StorageBytes.remaining);
  assert.ok(result.d1Databases.forecasts[0].requiredReserve > D1_DATABASE_LIMIT_BYTES);
  assert.ok(result.failed.some(message => message.startsWith('D1 database 1:')));
  assert.equal(result.storageHorizonDays, 30);
});

test('measured representative growth retains separate explicit planned copy and other-reserve budgets', () => {
  const input = fixture(), growth = input.platformUsage.storageGrowth;
  growth.d1BytesPerDay = 24576 * 100; growth.plannedD1Bytes = 2000000;
  Object.assign(growth.d1Databases[0], { bytesPerDay: growth.d1BytesPerDay, plannedBytes: growth.plannedD1Bytes, otherReserved: 10000000 });
  resource(input, 'd1StorageBytes').otherReserved = 10000000;
  const result = report(input), database = result.d1Databases.forecasts[0];
  assert.equal(result.status, 'passed');
  assert.equal(database.requiredReserve, 368640000 + 5 * 2000000);
  assert.equal(database.remaining, D1_DATABASE_LIMIT_BYTES - 100000 - 10000000);
  assert.equal(result.resources.d1StorageBytes.requiredReserve, database.requiredReserve, 'database budget is checked separately, never added a second time to account storage');
});

test('missing inventory, unreviewed scope, stale bytes and implicit zero forecasts remain pending', () => {
  for (const change of [
    x => delete x.platformUsage.d1DatabaseInventory,
    x => x.platformUsage.d1DatabaseInventory.completeAccount = false,
    x => x.platformUsage.d1DatabaseInventory.measurement = 'partial-inventory',
    x => x.platformUsage.d1DatabaseInventory.observedAt = '2026-10-24T04:00:00Z',
    x => x.platformUsage.d1DatabaseInventory.observedAt = '2026-10-25T04:06:00Z',
    x => delete x.platformUsage.d1DatabaseInventory.databases[0].usedBytes,
    x => delete x.platformUsage.storageGrowth.d1Databases,
    x => delete x.platformUsage.storageGrowth.d1Databases[0].plannedBytes,
    x => delete x.platformUsage.storageGrowth.d1Databases[0].bytesPerDay,
    x => delete x.platformUsage.storageGrowth.d1Databases[0].otherReserved,
    x => x.platformUsage.storageGrowth.d1Databases[0].otherReserved = null,
  ]) {
    const input = fixture(); change(input); assert.equal(report(input).status, 'pending');
  }
});

test('inventory and every database budget reconcile exactly without duplicates or invented databases', () => {
  for (const change of [
    x => x.platformUsage.d1DatabaseInventory.databases.push({ ...x.platformUsage.d1DatabaseInventory.databases[0] }),
    x => x.platformUsage.storageGrowth.d1Databases.push({ ...x.platformUsage.storageGrowth.d1Databases[0] }),
    x => x.platformUsage.storageGrowth.d1Databases[0].id = 'unknown-database',
    x => x.platformUsage.d1DatabaseInventory.databases[0].usedBytes++,
    x => x.platformUsage.storageGrowth.d1Databases[0].plannedBytes++,
    x => x.platformUsage.storageGrowth.d1Databases[0].bytesPerDay++,
    x => x.platformUsage.storageGrowth.d1Databases[0].otherReserved++,
  ]) {
    const input = fixture(); change(input); assert.equal(report(input).status, 'failed');
  }
  const input = fixture();
  input.platformUsage.d1DatabaseInventory.databases.push({ id: 'private-database-b', usedBytes: 200000 });
  resource(input, 'd1StorageBytes').used += 200000;
  assert.equal(report(input).status, 'pending', 'every retained database requires explicit future-use assumptions');
  input.platformUsage.storageGrowth.d1Databases.push({ id: 'private-database-b', plannedBytes: 0, bytesPerDay: 0, otherReserved: 0 });
  const result = report(input); assert.equal(result.status, 'passed'); assert.equal(result.d1Databases.forecasts.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /private-database/);
});

test('a known full database fails even when its future growth is unavailable', () => {
  const input = fixture(); input.platformUsage.d1DatabaseInventory.databases[0].usedBytes = D1_DATABASE_LIMIT_BYTES;
  resource(input, 'd1StorageBytes').used = D1_DATABASE_LIMIT_BYTES;
  delete input.platformUsage.storageGrowth.d1Databases;
  const result = report(input); assert.equal(result.status, 'failed');
  assert.ok(result.failed.some(message => message.includes('measured storage')));
  assert.ok(result.pending.some(message => message.includes('explicit planned')));
});

test('current usage and future other activity cannot be ignored by a passing per-app row report', () => {
  for (const [name, used, other] of [['durableObjectDurationGbSeconds', 12800, 20], ['d1RowsRead', 4990000, 0], ['workerRequests', 100, 80000]]) {
    const input = fixture(), row = resource(input, name); row.used = used; row.otherReserved = other;
    assert.equal(input.capacityReport.status, 'passed');
    const result = report(input); assert.equal(result.status, 'failed'); assert.ok(result.failed.some(message => message.startsWith(name)));
  }
});

test('no storage meter, empty aggregates, unknown growth and incomplete inventories remain pending', () => {
  for (const change of [
    input => input.platformUsage.resources.splice(input.platformUsage.resources.findIndex(row => row.resource === 'durableObjectStorageBytes'),1),
    input => resource(input,'durableObjectStorageBytes').measurement = 'empty-aggregate',
    input => delete input.platformUsage.storageGrowth.d1BytesPerDay,
    input => input.platformUsage.storageGrowth.reviewed = false,
    input => input.platformUsage.storageGrowth.horizonDays = 0,
    input => input.platformUsage.scope.cloudflareAccountComplete = false,
    input => input.platformUsage.scope.hibernationEligible = false,
    input => input.platformUsage.scope.noObjectStorageCalls = false,
  ]) { const input = fixture(); change(input); assert.equal(report(input).status, 'pending'); }
  const observedZero = fixture(); resource(observedZero,'durableObjectStorageBytes').used = 0;
  assert.equal(report(observedZero).status, 'passed', 'a genuine measured zero differs from a missing aggregate');
});

test('native wall time includes I/O and cannot be replaced by low CPU', () => {
  const input = fixture(), evidence = JSON.parse(input.cpuEvidenceText);
  evidence.events.filter(row => row.kind === 'object').forEach(row => { row.wallTime = 30000; row.cpuTime = 20; });
  input.cpuEvidenceText = JSON.stringify(evidence); input.capacityReport.evidence.cpuSha256 = hash(input.cpuEvidenceText);
  const result = report(input); assert.equal(result.duration.maxNativeObjectWallMs, 30000);
  assert.equal(result.resources.durableObjectDurationGbSeconds.forecast, 17280); assert.equal(result.status, 'failed');
});

test('stale, future, missing plan, wrong project and unreviewed quota evidence never pass', () => {
  for (const change of [input => input.platformUsage.observedAt = '2026-10-24T04:00:00Z',
    input => input.platformUsage.observedAt = '2026-10-25T04:06:00Z',
    input => resource(input,'firebaseResetEmails').period = '2026-10-24',
    input => input.platformUsage.plans.firebaseSpark = false,
    input => delete input.platformUsage.plans.firebaseIdentityPlatform,
    input => input.platformUsage.scope.firebaseProjectMatchesDeployment = false,
    input => resource(input,'firebaseIdentityQueriesPerMinute').quotaConfirmed = false,
    input => delete input.platformUsage.workload.peakTokenExchangesPerMinute]) {
    const input = fixture(); change(input); assert.equal(report(input).status, 'pending');
  }
});

test('Firebase burst and email forecasts respect effective lower project quotas and standard Spark boundaries', () => {
  for (const change of [input => input.platformUsage.workload.dailyResetEmails = 31,
    input => resource(input,'firebaseIdentityQueriesPerMinute').limit = 300,
    input => input.platformUsage.workload.peakApiRequestsPerMinute = 6001,
    input => input.platformUsage.workload.peakApiRequestsPerMinute = 0]) {
    const input = fixture(); change(input); assert.equal(report(input).status, 'failed');
  }
  const input = fixture(); resource(input,'firebaseResetEmails').limit = 999999;
  assert.equal(report(input).resources.firebaseResetEmails.limit, 150, 'project evidence cannot raise the published Spark bound');
  assert.equal(report(input).resources.firebaseDailyActiveUsers, undefined, 'Identity Platform-only limits are not assigned to standard Firebase');
});

test('Identity Platform projects require separate daily and monthly active-user evidence', () => {
  const input = fixture(); input.platformUsage.plans.firebaseIdentityPlatform = true;
  assert.equal(report(input).status, 'pending');
  for (const [name, window, period] of [['firebaseDailyActiveUsers','day','2026-10-25'],['firebaseMonthlyActiveUsers','month','2026-10']]) input.platformUsage.resources.push({
    resource: name, used: 4, otherReserved: 0, measurement: 'platform-meter', window, period, quotaConfirmed: true, limit: PLATFORM_LIMITS[name],
  });
  assert.equal(report(input).status, 'passed');
  input.platformUsage.workload.dailyActiveUsers = 1000; assert.equal(report(input).status, 'failed');
});

test('unknown Firebase upgrade status applies both standard Spark and stricter active-user limits', () => {
  const input = fixture(); input.platformUsage.plans.firebaseIdentityPlatform = 'unknown-conservative';
  assert.equal(report(input).status, 'pending', 'unknown mode cannot bypass missing active-user usage');
  for (const [name, window, period] of [['firebaseDailyActiveUsers','day','2026-10-25'],['firebaseMonthlyActiveUsers','month','2026-10']]) input.platformUsage.resources.push({
    resource: name, used: 2, otherReserved: 0, measurement: 'platform-meter', window, period, quotaConfirmed: true, limit: PLATFORM_LIMITS[name],
  });
  const passed = report(input); assert.equal(passed.status, 'passed', JSON.stringify(passed));
  assert.equal(passed.firebaseLimitMode, 'unknown-conservative');
  assert.equal(passed.resources.firebaseDailyActiveUsers.requiredReserve, 20);
  assert.equal(passed.resources.firebaseResetEmails.limit, 150);
  input.platformUsage.workload.monthlyActiveUsers = 10001;
  assert.equal(report(input).status, 'failed', 'the stricter user cap remains enforced despite unknown upgrade status');
  input.platformUsage.workload.monthlyActiveUsers = 4; input.platformUsage.workload.dailyResetEmails = 31;
  assert.equal(report(input).status, 'failed', 'standard Spark limits remain enforced too');
  input.platformUsage.plans.firebaseIdentityPlatform = 'unknown';
  assert.equal(report(input).status, 'failed', 'an unrecognized mode is not accepted and does not hide the email failure');
  input.platformUsage.workload.dailyResetEmails = 1;
  assert.equal(report(input).status, 'pending');
});

function useSharedEmailObservation(input) {
  input.platformUsage.scope.firebaseEmailFlowReviewed = true;
  input.platformUsage.firebaseOobCodeObservation = {
    service: 'identitytoolkit.googleapis.com', method: 'accounts:sendOobCode',
    measurement: 'platform-meter', completeProject: true, window: 'day', period: '2026-10-25', used: 7,
  };
  for (const name of ['firebaseResetEmails','firebaseVerificationEmails','firebaseResetLinks','firebaseVerificationLinks']) {
    const row = resource(input, name); row.measurement = 'send-oob-code-upper-bound'; delete row.used;
  }
  return input;
}

test('one complete sendOobCode meter conservatively bounds both email types and their generated links', () => {
  const input = useSharedEmailObservation(fixture()), result = report(input);
  assert.equal(result.status, 'passed', JSON.stringify(result));
  for (const name of ['firebaseResetEmails','firebaseVerificationEmails','firebaseResetLinks','firebaseVerificationLinks']) {
    assert.equal(result.resources[name].used, 7);
    assert.equal(result.resources[name].measurement, 'send-oob-code-upper-bound');
  }
  resource(input, 'firebaseResetEmails').used = 0;
  assert.equal(report(input).resources.firebaseResetEmails.used, 7, 'a lower local row cannot replace the measured shared bound');
  resource(input, 'firebaseResetLinks').used = 9;
  assert.equal(report(input).resources.firebaseResetLinks.used, 9, 'an independently observed higher count is preserved');
  resource(input, 'firebaseResetEmails').limit = 10;
  assert.equal(report(input).status, 'failed', 'the lower effective quota still governs all seven conservatively assigned requests');
});

test('shared email evidence cannot turn absent, partial, stale or wrong-method measurements into zero', () => {
  for (const change of [
    input => delete input.platformUsage.firebaseOobCodeObservation,
    input => delete input.platformUsage.firebaseOobCodeObservation.used,
    input => input.platformUsage.firebaseOobCodeObservation.completeProject = false,
    input => input.platformUsage.firebaseOobCodeObservation.measurement = 'empty-aggregate',
    input => input.platformUsage.firebaseOobCodeObservation.period = '2026-10-24',
    input => input.platformUsage.firebaseOobCodeObservation.service = 'securetoken.googleapis.com',
    input => input.platformUsage.firebaseOobCodeObservation.method = 'accounts:lookup',
    input => input.platformUsage.scope.firebaseEmailFlowReviewed = false,
    input => resource(input, 'firebaseResetLinks').quotaConfirmed = false,
    input => resource(input, 'firebaseResetLinks').used = '7',
  ]) {
    const input = useSharedEmailObservation(fixture()); change(input);
    assert.equal(report(input).status, 'pending');
  }
  const input = useSharedEmailObservation(fixture());
  resource(input, 'firebaseTokenExchangesPerMinute').measurement = 'send-oob-code-upper-bound';
  assert.equal(report(input).status, 'pending', 'email observations cannot stand in for token-service usage');
});

test('linked capture mismatches, duplicate observations and decreasing account counters are rejected', () => {
  for (const change of [input => input.capacityReport.evidence.cpuSha256 = '0'.repeat(64),
    input => input.platformUsage.resources.push({ ...input.platformUsage.resources[0] }),
    input => resource(input,'workerRequests').used = 99]) {
    const input = fixture(); change(input); assert.equal(report(input).status, 'failed');
  }
});

test('missing native coverage and incomplete request forecast keep the combined gate pending', () => {
  const input = fixture(), native = JSON.parse(input.cpuEvidenceText); native.events.pop();
  input.cpuEvidenceText = JSON.stringify(native); input.capacityReport.evidence.cpuSha256 = hash(input.cpuEvidenceText);
  assert.equal(report(input).status, 'pending');
  const rows = fixture(); rows.capacityReport.status = 'pending'; assert.equal(report(rows).status, 'pending');
});

test('offline CLI preserves paths with spaces, returns distinct outcomes and never echoes private input fields', () => {
  for (const expected of [0,2,1]) {
    const input = fixture(); input.platformUsage.privateToken = 'must-not-print';
    if (expected === 2) input.platformUsage.scope.otherUsageReviewed = false;
    if (expected === 1) resource(input,'workerRequests').used = 100000;
    const sources = { 'private/cpu capture.json': input.cpuEvidenceText, 'private/row report.json': JSON.stringify(input.capacityReport), 'private/platform usage.json': JSON.stringify(input.platformUsage) };
    const logs = [], paths = [];
    const result = runFreePlatformCapacity(Object.keys(sources), { now, readText: path => { paths.push(path); return sources[path]; }, log: text => logs.push(text) });
    assert.equal(result.exitCode, expected); assert.deepEqual(paths, Object.keys(sources));
    assert.match(result.report.evidence.platformUsageSha256, /^[a-f\d]{64}$/); assert.doesNotMatch(logs.join(''), /must-not-print|privateToken/);
  }
  assert.throws(() => runFreePlatformCapacity(['--remote']), /native-cpu/);
  assert.throws(() => runFreePlatformCapacity(['one','two','three'], { readText: () => { throw new Error('must-not-print'); } }), error => !error.message.includes('must-not-print'));
});
