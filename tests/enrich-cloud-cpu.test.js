import test from 'node:test';
import assert from 'node:assert/strict';
import { enrichCpuEvidence } from '../tools/verification/enrich-cloud-cpu.js';
const time = Date.parse('2026-10-24T04:30:00Z');
function fixture() {
  const events = ['gateway', 'object'].map(kind => ({ id: `${kind}-one`, kind, phase: 'warm', action: 'read', path: '/api/session',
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
