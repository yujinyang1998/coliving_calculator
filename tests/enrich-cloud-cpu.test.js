import test from 'node:test';
import assert from 'node:assert/strict';
import { enrichCpuEvidence } from '../tools/verification/enrich-cloud-cpu.js';
import { reportCpuEvidence } from '../tools/verification/cloud-cpu.js';
const time = Date.parse('2026-10-24T04:30:00Z');
function fixture() {
  const events = ['gateway', 'object'].map(kind => ({ id: `${kind}-one`, kind, phase: 'warm', action: 'read', path: '/api/v3/session',
    eventTimestamp: time + 250, deploymentId: 'version-one', status: 200, outcome: 'ok', cpuTime: null, wallTime: null }));
  const row = { dimensions: { datetime: new Date(time).toISOString(), scriptVersion: 'version-one', status: 'success' },
    avg: { sampleInterval: 1 }, sum: { requests: 1 }, max: { cpuTime: 1234, wallTime: 100000 }, quantiles: { cpuTimeP50: 1234, cpuTimeP95: 1234, cpuTimeP99: 1234 } };
  return { capture: { formatVersion: 1, source: 'cloudflare-native', worker: 'stage', environment: 'staging', deploymentId: 'version-one', events },
    analytics: { source: 'cloudflare-graphql-native', available: true, units: { cpu: 'microseconds', wall: 'microseconds' }, metrics: [{ gateway: [structuredClone(row)], object: [structuredClone(row)] }] } };
}
test('exact single-request native groups fill missing metrics with explicit provenance and correct units', () => {
  const { capture, analytics } = fixture(), enriched = enrichCpuEvidence(capture, analytics);
  assert.equal(enriched.nativeEnrichment.matched, 2);
  for (const event of enriched.events) { assert.equal(event.cpuTime, 1.234); assert.equal(event.wallTime, 100); assert.equal(event.metricSource, 'cloudflare-graphql-single-request'); }
  assert.equal(capture.events[0].cpuTime, null);
});
test('native values already captured are preserved', () => {
  const { capture, analytics } = fixture(); capture.events[0].cpuTime = 1; capture.events[0].wallTime = 80;
  const enriched = enrichCpuEvidence(capture, analytics); assert.equal(enriched.events[0].cpuTime, 1); assert.equal(enriched.events[0].wallTime, 80);
  assert.equal(enriched.nativeEnrichment.matched, 1);
});

test('partial native timings cannot be completed from a contradictory analytics group', () => {
  const { capture, analytics } = fixture(); capture.events[0].cpuTime = 1; capture.events[1].wallTime = 80;
  const enriched = enrichCpuEvidence(capture, analytics);
  assert.equal(enriched.nativeEnrichment.conflictingNativeMetrics, 2);
  assert.equal(enriched.events[0].cpuTime, 1); assert.equal(enriched.events[0].wallTime, null);
  assert.equal(enriched.events[1].wallTime, 80); assert.equal(enriched.events[1].cpuTime, null);
});
test('missing timestamps and wrong versions are not guessed from surrounding events', () => {
  const { capture, analytics } = fixture(); delete capture.events[0].eventTimestamp; capture.events[1].deploymentId = 'another-version';
  const enriched = enrichCpuEvidence(capture, analytics); assert.equal(enriched.nativeEnrichment.unmatched, 2);
  assert.ok(enriched.events.every(value => value.cpuTime === null));
});
test('multiple captured invocations or multiple native rows in the same second remain ambiguous', () => {
  const { capture, analytics } = fixture(); capture.events.push({ ...capture.events[0], id: 'another-one' }); analytics.metrics[0].object.push(structuredClone(analytics.metrics[0].object[0]));
  const enriched = enrichCpuEvidence(capture, analytics); assert.equal(enriched.nativeEnrichment.ambiguous, 3);
  assert.ok(enriched.events.every(value => value.cpuTime === null));
});
test('sampled data and groups containing multiple requests cannot supply individual CPU timings', () => {
  const { capture, analytics } = fixture(); analytics.metrics[0].gateway[0].sum.requests = 2; analytics.metrics[0].object[0].avg.sampleInterval = 2;
  const enriched = enrichCpuEvidence(capture, analytics); assert.equal(enriched.nativeEnrichment.groupedOrSampled, 2);
  assert.ok(enriched.events.every(value => value.cpuTime === null));
});
test('contradictory quantiles or outcomes do not become successful timing evidence', () => {
  const { capture, analytics } = fixture(); analytics.metrics[0].gateway[0].quantiles.cpuTimeP95 = 2000; analytics.metrics[0].object[0].dimensions.status = 'exception';
  const enriched = enrichCpuEvidence(capture, analytics); assert.equal(enriched.nativeEnrichment.conflictingNativeMetrics, 2);
});
test('untrusted analytics fields never flow into enriched output', () => {
  const { capture, analytics } = fixture(); analytics.secret = 'private-token'; analytics.metrics[0].gateway[0].sql = 'private-financial';
  capture.secret = 'private-token'; capture.events[0].headers = { Authorization: 'private-financial' }; capture.capture = { missingVersion: 0, secret: 'private-token' };
  assert.doesNotMatch(JSON.stringify(enrichCpuEvidence(capture, analytics)), /private-token|private-financial/);
  analytics.units.cpu = 'milliseconds'; assert.throws(() => enrichCpuEvidence(capture, analytics), /explicit microsecond/);
});

test('v3 optional auth wall stages survive enrichment separately from native CPU and collection failures',()=>{
  const {capture,analytics}=fixture(); capture.apiVersion=3;
  capture.events.forEach(row=>row.path='/api/v3/session');
  capture.events[1].authStages=[{stage:'firebase-account-lookup',wallTimeMs:40,outcome:'ok',token:'private-token'}];
  capture.capture={conflictingStorage:1,collectionFailures:1,stopReason:'child-error',childExitCode:1};
  const result=enrichCpuEvidence(capture,analytics);
  assert.equal(result.apiVersion,3); assert.equal(result.events[1].cpuTime,1.234);
  assert.deepEqual(result.events[1].authStages,[{stage:'firebase-account-lookup',wallTimeMs:40,outcome:'ok'}]);
  assert.equal(result.capture.conflictingStorage,1); assert.equal(result.capture.collectionFailures,1); assert.equal(result.capture.stopReason,'child-error');
  assert.doesNotMatch(JSON.stringify(result),/private-token/);
  analytics.metrics=[];
  assert.equal(enrichCpuEvidence(capture,analytics).events[1].cpuTime,null);
});

test('enrichment cannot erase unmarked13ms/canceled evidence or its blocking counters and never fills missing correlation/status', () => {
  const { capture, analytics } = fixture();
  capture.unmarkedInvocations = [{ id: null, kind: 'gateway', cpuTime: 13, wallTime: 501, status: null, outcome: 'canceled', deploymentId: 'version-one',
    eventTimestamp: time + 250, executionModel: 'stateless', entrypoint: 'default', method: 'GET', path: '/api/v3/startup', truncated: true,
    reason: 'missing-request-marker', traceId: null, headers: { Authorization: 'private-token' }, body: 'private-financial' }];
  capture.capture = { unmarkedApiInvocations: 1, truncatedInvocations: 1 };
  const enriched = enrichCpuEvidence(capture, analytics), native = enriched.unmarkedInvocations[0], report = reportCpuEvidence(enriched);
  assert.equal(enriched.capture.unmarkedApiInvocations, 1); assert.equal(enriched.capture.truncatedInvocations, 1);
  assert.equal(native.cpuTime, 13); assert.equal(native.wallTime, 501); assert.equal(native.status, null); assert.equal(native.outcome, 'canceled');
  assert.equal(native.id, null); assert.equal(native.traceId, null); assert.equal(native.activationId, null); assert.equal(native.phase, null);
  assert.equal(native.executionModel, 'stateless'); assert.equal(native.entrypoint, 'default'); assert.equal(native.truncated, true);
  assert.equal(enriched.events[0].cpuTime, null, 'an unmarked request in the same native group prevents a false single-request timing match');
  assert.equal(enriched.nativeEnrichment.ambiguous, 1); assert.equal(report.status, 'failed'); assert.equal(report.measurements.gateway.all.cpuMs.max, 13);
  assert.ok(report.pending.some(message => message.includes('usable request marker')));
  assert.doesNotMatch(JSON.stringify(enriched), /private-token|private-financial|Authorization/);
  const repeated = enrichCpuEvidence(enriched, analytics); assert.deepEqual(repeated.unmarkedInvocations, enriched.unmarkedInvocations);
  const counterOnly = fixture(); counterOnly.capture.capture = { unmarkedApiInvocations: 2, truncatedInvocations: 1 };
  assert.equal(enrichCpuEvidence(counterOnly.capture, counterOnly.analytics).capture.unmarkedApiInvocations, 2);
  const unknown = fixture(); unknown.capture.unmarkedInvocations = [{ ...capture.unmarkedInvocations[0], kind: null, executionModel: null, entrypoint: null }];
  const blocked = enrichCpuEvidence(unknown.capture, unknown.analytics);
  assert.equal(blocked.nativeEnrichment.ambiguous, 2, 'unknown native kind competes with both execution kinds in the same version/second');
  assert.ok(blocked.events.every(event => event.cpuTime === null));
  for (const missing of ['deploymentId', 'eventTimestamp']) {
    const unresolved = fixture(); unresolved.capture.unmarkedInvocations = [{ ...capture.unmarkedInvocations[0], [missing]: null }];
    assert.ok(enrichCpuEvidence(unresolved.capture, unresolved.analytics).events.every(event => event.cpuTime === null), missing);
  }
});
