import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { assessNative } from '../tools/verification/release-native.js';
import { REQUIRED_V3_PAYMENT_ACTIONS } from '../tools/verification/cloud-cpu.js';

const first = '11111111-1111-4111-8111-111111111111', second = '22222222-2222-4222-8222-222222222222';
const trace = '33333333-3333-4333-8333-333333333333';
const proof = { scriptEtag: 'a'.repeat(64), runtimeBindingsSha256: 'b'.repeat(64) };
const otherProof = { ...proof, scriptEtag: 'c'.repeat(64) };
function capture(id = first, label = 'current') {
  return { formatVersion: 1, apiVersion: 3, source: 'cloudflare-native', environment: 'staging', worker: 'coliving-calculator-v3-staging',
    deploymentId: id, deploymentIds: [id], events: ['gateway', 'object'].map(kind => ({ id: `${kind}-${label}`, kind, deploymentId: id,
      phase: 'warm', activationId: id, traceId: trace, cpuTime: 1, wallTime: 20, outcome: 'ok', status: 200, path: '/api/v3/commands', action: 'confirmTransfer' })),
    capture: { invocationRecords: 2, missingVersion: 0 } };
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'release-native-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(path, value) {
    const file = join(root, path); mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify(value)); return file;
  }
  function attempt(run, native = capture(), artifact = proof) {
    write(`.private/verification/releases/${run}/run.json`, { runId: run });
    const directory = `.private/verification/releases/${run}/attempt-0001`;
    write(`${directory}/artifacts.json`, { [native.deploymentId]: artifact });
    const file = write(`${directory}/native.json`, native);
    return { directory: join(root, directory), file, artifacts: join(root, `${directory}/artifacts.json`) };
  }
  const current = attempt('current');
  return { root, write, attempt, current, observation: { deploymentId: first, artifact: proof } };
}

test('native assessment retains hashes and complete paths for current sources', t => {
  const f = fixture(t), result = assessNative([f.current.directory], f.observation, { root: f.root });
  assert.equal(result.merged.events.length, 2); assert.equal(result.report.status, 'pending');
  assert.equal(result.merged.merge.inputSources[0].path, relative(f.root, f.current.file).replaceAll('\\', '/'));
  assert.equal(result.merged.merge.inputSources[0].sha256, createHash('sha256').update(readFileSync(f.current.file)).digest('hex'));
  assert(result.outputs.includes(f.current.file)); assert(result.outputs.includes(f.current.artifacts));
});

test('a fresh run automatically inherits earlier same-artifact slow samples and failed collection diagnostics', t => {
  const f = fixture(t), slow = capture(second, 'older-failed'); slow.events[0].cpuTime = 999;
  slow.capture.stopReason = 'child-error'; slow.capture.childExitCode = 1;
  const previous = f.attempt('previous-failed', slow);
  const result = assessNative([f.current.directory], f.observation, { root: f.root });
  assert.equal(result.merged.events.length, 4); assert.equal(result.report.status, 'failed');
  assert.equal(result.report.retained.measurements.gateway.all.cpuMs.max, 999);
  assert.equal(result.merged.capture.collectionFailures, 1); assert(result.outputs.includes(previous.file));
});

test('only prior captures proven to be a different artifact are excluded; current-run mismatches fail', t => {
  const f = fixture(t); f.attempt('different-candidate', capture(second, 'other'), otherProof);
  assert.equal(assessNative([f.current.directory], f.observation, { root: f.root }).merged.events.length, 2);
  f.write(relative(f.root, f.current.artifacts), { [first]: otherProof });
  assert.throws(() => assessNative([f.current.directory], f.observation, { root: f.root }), /artifact proof/i);
});

test('explicit retained sources require matching proofs and cannot inject additional annotations', t => {
  const f = fixture(t), old = f.write('.private/legacy/native.json', capture(second, 'declared'));
  const artifacts = f.write('.private/legacy/artifacts.json', { [second]: proof });
  const retainedEvidence = [{ captures: [old], artifacts, reports: [] }];
  const result = assessNative([f.current.directory], f.observation, { root: f.root, retainedEvidence });
  assert.equal(result.merged.events.length, 4); assert(result.outputs.includes(old));
  f.write('.private/legacy/artifacts.json', { [second]: otherProof });
  assert.throws(() => assessNative([f.current.directory], f.observation, { root: f.root, retainedEvidence }), /artifact proof/i);
  f.write('.private/legacy/artifacts.json', {});
  assert.throws(() => assessNative([f.current.directory], f.observation, { root: f.root, retainedEvidence }), /nonempty/);
  assert.throws(() => assessNative([f.current.directory], f.observation, { root: f.root,
    retainedEvidence: [{ captures: [old], artifacts, reports: [], expectations: [] }] }), /Extra annotations/);
});

test('passed genuine runner reports explain exact rejections, while failed reports cannot hide native errors', t => {
  const f = fixture(t), rejected = capture(); rejected.events.forEach(event => { event.status = 403; });
  f.write(relative(f.root, f.current.file), rejected);
  const path = `.private/verification/releases/current/attempt-0001/financial.json`;
  const report = { kind: 'billing-v3-genuine-auth-api', status: 'passed', requests: [
    { traceId: trace, path: '/api/v3/commands', action: 'confirmTransfer', status: 403, expectedStatus: 403 },
  ] };
  const original = f.write(path, report);
  const explained = assessNative([f.current.directory], f.observation, { root: f.root });
  assert(explained.merged.events.every(event => event.expectedStatus === 403));
  assert.equal(explained.report.measurements.gateway.unexpectedErrors, 0); assert(explained.outputs.includes(original));
  f.write(path, { ...report, status: 'failed' });
  assert.equal(assessNative([f.current.directory], f.observation, { root: f.root }).report.measurements.gateway.unexpectedErrors, 1);
});

test('managed incomplete captures with unresolved artifact proof cannot silently disappear', t => {
  const f = fixture(t), unknown = capture(second, 'unknown');
  const prior = f.attempt('incomplete', unknown);
  f.write(relative(f.root, prior.artifacts), { [first]: proof });
  assert.throws(() => assessNative([f.current.directory], f.observation, { root: f.root }), /missing, mixed or different artifact proof/);
});

test('automatic reuse verifies older managed sources against their original checkpoint hashes', t => {
  const f = fixture(t), prior = f.attempt('previous-pinned', capture(second, 'previous'));
  const outputs = [prior.file, prior.artifacts].map(file => ({ path: relative(f.root, file),
    sha256: createHash('sha256').update(readFileSync(file)).digest('hex') }));
  f.write('.private/verification/releases/previous-pinned/attempt-0001/completed.json', { status: 'failed', outputs });
  assert.equal(assessNative([f.current.directory], f.observation, { root: f.root }).merged.events.length, 4);
  const changed = capture(second, 'previous'); changed.events[0].cpuTime = 0;
  f.write(relative(f.root, prior.file), changed);
  assert.throws(() => assessNative([f.current.directory], f.observation, { root: f.root }), /changed since its original checkpoint/);
});

test('the existing 64-capture bound fails explicitly rather than dropping earlier evidence', t => {
  const f = fixture(t);
  for (let n = 2; n <= 65; n++) f.write(`.private/verification/releases/current/attempt-0001/native-${n}.json`, capture(first, `capture-${n}`));
  assert.throws(() => assessNative([f.current.directory], f.observation, { root: f.root }), /one to sixty-four/);
});

function completeCapture(id = first, prefix = 'current', tracePrefix = '44444444') {
  const source = capture(id, prefix); source.events = [];
  for (let n = 0; n < 65; n++) for (const kind of ['gateway', 'object']) source.events.push({
    id: `${kind}-${prefix}-${n}`, kind, deploymentId: id, traceId: `${tracePrefix}-3333-4333-8333-${String(n).padStart(12, '0')}`,
    phase: n < 5 ? 'cold' : 'warm', activationId: `${kind}-${prefix}-${n < 5 ? n : 'warm'}`, cpuTime: 1, wallTime: 20,
    outcome: 'ok', status: 200, path: n < 35 ? '/api/v3/session' : '/api/v3/commands',
    action: n < 35 ? 'read' : REQUIRED_V3_PAYMENT_ACTIONS[(n - 35) % REQUIRED_V3_PAYMENT_ACTIONS.length],
  });
  source.capture.invocationRecords = source.events.length; return source;
}
function networkFixture(f, source, extra = []) {
  const path = join(f.current.directory, 'network.jsonl');
  const rows = source.events.filter(event => event.kind === 'gateway').map(event => ({ kind: 'application', traceId: event.traceId,
    path: event.path, method: event.path === '/api/v3/commands' ? 'POST' : 'GET', status: event.status, complete: true, source: 'node' }));
  writeFileSync(path, [...rows, ...extra].map(row => JSON.stringify(row)).join('\n') + '\n'); return path;
}

test('complete current native samples and a reconciled request ledger can pass without historical coverage', t => {
  const f = fixture(t), source = completeCapture(); f.write(relative(f.root, f.current.file), source);
  const ledger = networkFixture(f, source), result = assessNative([f.current.directory], f.observation, { root: f.root });
  assert.equal(result.report.current.status, 'passed'); assert.equal(result.report.retained.status, 'passed');
  assert.equal(result.report.traceCoverage.status, 'passed'); assert.equal(result.report.traceCoverage.successfulTraces, 65);
  assert.equal(result.report.status, 'passed'); assert(result.outputs.includes(ledger));
});

test('a successful request omitted from live tail keeps acceptance pending even when minimum sample counts pass', t => {
  const f = fixture(t), source = completeCapture(); f.write(relative(f.root, f.current.file), source);
  networkFixture(f, source, [{ kind: 'application', traceId: trace, path: '/api/v3/startup', status: 200, complete: true }]);
  const result = assessNative([f.current.directory], f.observation, { root: f.root });
  assert.equal(result.report.current.status, 'passed'); assert.equal(result.report.status, 'pending');
  assert.deepEqual(result.report.traceCoverage.missingPairs, [{ traceId: trace, path: '/api/v3/startup', missing: ['gateway', 'object'] }]);
});

test('older successful samples provide zero new-release coverage while older failures still block current success', async t => {
  await t.test('older success cannot fill missing current samples', t => {
    const f = fixture(t); f.attempt('older-complete', completeCapture(second, 'older', '55555555'));
    networkFixture(f, capture());
    const result = assessNative([f.current.directory], f.observation, { root: f.root });
    assert.equal(result.report.retained.status, 'passed'); assert.equal(result.report.current.status, 'pending');
    assert.equal(result.report.measurements.gateway.warmReads.count, 0); assert.equal(result.report.status, 'pending');
  });
  await t.test('older slow samples block otherwise complete current acceptance', t => {
    const f = fixture(t), source = completeCapture(); f.write(relative(f.root, f.current.file), source); networkFixture(f, source);
    const old = capture(second, 'older-slow'); old.events[0].cpuTime = 999; f.attempt('older-slow', old);
    const result = assessNative([f.current.directory], f.observation, { root: f.root });
    assert.equal(result.report.current.status, 'passed'); assert.equal(result.report.retained.status, 'failed');
    assert.equal(result.report.status, 'failed');
  });
});

test('current journey reports and browser counters cannot substitute for missing network or native trace evidence', t => {
  const f = fixture(t), source = completeCapture(); f.write(relative(f.root, f.current.file), source);
  const originalReport = f.write('.private/verification/releases/current/attempt-0001/ui.json', {
    kind: 'billing-v3-genuine-hosted-ui-read-only', status: 'passed', counters: { apiReads: 66 },
  });
  let result = assessNative([f.current.directory], f.observation, { root: f.root });
  assert.equal(result.report.traceCoverage.status, 'pending'); assert(result.report.traceCoverage.pending.some(item => item.includes('browser journey')));
  networkFixture(f, source); result = assessNative([f.current.directory], f.observation, { root: f.root });
  assert(result.report.traceCoverage.pending.some(item => item.includes('smaller'))); assert(result.outputs.includes(originalReport));
  f.write('.private/verification/releases/current/attempt-0001/auth.json', { kind: 'billing-v3-genuine-auth-api', status: 'passed', requests: [
    { traceId: trace, path: '/api/v3/startup', status: 200, expectedStatus: 200 },
  ] });
  result = assessNative([f.current.directory], f.observation, { root: f.root });
  assert(result.report.traceCoverage.missingPairs.some(row => row.traceId === trace));
});

test('archived deliberate rejections with missing native action return unresolved findings without inventing a classification', t => {
  const f = fixture(t), old = capture(second, 'unclassified-rejection');
  old.events.forEach(event => { event.status = 403; event.action = null; });
  const prior = f.attempt('older-unclassified', old);
  f.write('.private/verification/releases/older-unclassified/attempt-0001/financial.json', {
    kind: 'billing-v3-genuine-auth-api', status: 'passed', requests: [
      { traceId: trace, path: '/api/v3/commands', action: 'confirmTransfer', status: 403, expectedStatus: 403 },
    ],
  });
  const before = readFileSync(prior.file), result = assessNative([f.current.directory], f.observation, { root: f.root });
  assert.equal(result.report.status, 'failed'); assert.equal(result.report.retained.status, 'failed');
  assert(result.report.retained.incompleteSamples > 0);
  assert(result.merged.events.filter(event => event.deploymentId === second).every(event => event.action === null && event.expectedStatus === null));
  assert.equal(result.report.annotationFindings[0].code, 'NATIVE_REJECTION_CLASSIFICATION_UNAVAILABLE');
  assert.equal(Buffer.compare(before, readFileSync(prior.file)), 0);
});

test('a rejection trace missing from otherwise complete native evidence stays pending instead of throwing or disappearing', t => {
  const f = fixture(t), source = completeCapture(); f.write(relative(f.root, f.current.file), source); networkFixture(f, source);
  f.write('.private/verification/releases/current/attempt-0001/auth.json', { kind: 'billing-v3-genuine-auth-api', status: 'passed', requests: [
    { traceId: trace, path: '/api/v3/commands', action: 'confirmTransfer', status: 403, expectedStatus: 403 },
  ] });
  const result = assessNative([f.current.directory], f.observation, { root: f.root });
  assert.equal(result.report.current.status, 'passed'); assert.equal(result.report.retained.status, 'passed');
  assert.equal(result.report.status, 'pending'); assert.equal(result.report.annotationCoverage.status, 'pending');
  assert.equal(result.report.annotationFindings[0].code, 'NATIVE_REJECTION_TRACE_MISSING');
  assert.equal(result.merged.events.length, source.events.length);
});

test('conflicting or exceptional native rows remain failed when their expected-rejection annotation is unsupported', t => {
  const f = fixture(t), source = capture(); source.events.forEach(event => { event.status = 403; });
  source.events.push({ ...source.events[0], action: null, outcome: 'exception' });
  f.write(relative(f.root, f.current.file), source);
  f.write('.private/verification/releases/current/attempt-0001/auth.json', { kind: 'billing-v3-genuine-auth-api', status: 'passed', requests: [
    { traceId: trace, path: '/api/v3/commands', action: 'confirmTransfer', status: 403, expectedStatus: 403 },
  ] });
  const result = assessNative([f.current.directory], f.observation, { root: f.root });
  assert.equal(result.report.status, 'failed'); assert(result.report.retained.conflictingSamples > 0);
  assert.equal(result.merged.events.length, 3); assert(result.merged.events.some(event => event.outcome === 'exception'));
});
