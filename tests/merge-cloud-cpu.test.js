import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactManifestFromVersions, mergeCpuEvidence, parseMergeArguments, runMerge } from '../tools/verification/merge-cloud-cpu.js';
import { reportCpuEvidence } from '../tools/verification/cloud-cpu.js';

const first = '11111111-1111-4111-8111-111111111111', second = '22222222-2222-4222-8222-222222222222';
const trace = '33333333-3333-4333-8333-333333333333';
const proof = { scriptEtag: 'a'.repeat(64), runtimeBindingsSha256: 'b'.repeat(64) };
function capture(version = first, status = 200) {
  return { formatVersion: 1, source: 'cloudflare-native', environment: 'staging', worker: 'coliving-calculator-v3-staging', deploymentId: version,
    deploymentIds: [version], events: ['gateway', 'object'].map(kind => ({ id: `${kind}-${version}`, kind, deploymentId: version, phase: 'warm', traceId: trace,
      activationId: version, cpuTime: 1, wallTime: 20, outcome: 'ok', status, path: '/api/v3/commands', action: 'confirmTransfer',
      eventTimestamp: Date.parse('2026-10-25T01:00:00Z'), d1: kind === 'object' ? { statements: 20, rowsRead: 50, rowsWritten: 2, metadataComplete: true } : undefined })),
    capture: { invocationRecords: 2, missingVersion: 0 } };
}
const input = (value, name = 'capture.json') => ({ name, text: JSON.stringify(value) });
const options = values => ({ captures: values.map(value => input(value)), artifactManifest: { [first]: proof, [second]: proof } });

test('merge retains every native event and exact source hash with same-artifact provenance', () => {
  const values = [capture(), capture(second)], settings = options(values), merged = mergeCpuEvidence(settings);
  assert.equal(merged.events.length, 4); assert.equal(merged.deploymentId, 'mixed');
  assert.deepEqual(merged.events[1].d1, values[0].events[1].d1);
  assert.equal(merged.capture.invocationRecords, 4);
  assert.equal(merged.merge.inputSources[0].sha256, createHash('sha256').update(settings.captures[0].text).digest('hex'));
  assert.equal(reportCpuEvidence(merged).status, 'pending');
});

test('merge retains a complete 64-capture study including the final slow sample and every source hash', () => {
  const captures = Array.from({ length: 64 }, (_, index) => {
    const value = capture();
    value.events.forEach(event => {
      event.id = `${event.kind}-capture-${index}`;
      event.traceId = `33333333-3333-4333-8333-${String(index).padStart(12, '0')}`;
    });
    if (index === 63) value.events[0].cpuTime = 11;
    return input(value, `capture-${index}.json`);
  });
  const settings = { captures, artifactManifest: { [first]: proof } }, merged = mergeCpuEvidence(settings);
  assert.equal(merged.capture.mergedFiles, 64);
  assert.equal(merged.capture.invocationRecords, 128);
  assert.equal(merged.merge.retainedEvents, 128);
  assert.deepEqual(merged.merge.inputSources.map(source => [source.file, source.sha256, source.events]),
    captures.map(source => [source.name, createHash('sha256').update(source.text).digest('hex'), 2]));
  const fields = event => [event.id, event.traceId, event.cpuTime, event.status, event.outcome];
  assert.deepEqual(merged.events.map(fields), captures.flatMap(source => JSON.parse(source.text).events.map(fields)));
  const report = reportCpuEvidence(merged);
  assert.equal(report.duplicateSamples, 0);
  assert.equal(report.measurements.gateway.all.cpuMs.max, 11);
  assert.equal(report.status, 'failed', 'more input capacity must not relax the existing strict CPU gate');
  assert.throws(() => mergeCpuEvidence({ ...settings, captures: [...captures, captures[0]] }), /one to sixty-four/);
});

test('merge refuses production, other Workers, absent native versions and different artifacts', () => {
  for (const change of [v => v.environment = 'production', v => v.worker = 'another-staging', v => delete v.events[0].deploymentId]) {
    const value = capture(); change(value); assert.throws(() => mergeCpuEvidence(options([value])));
  }
  const settings = options([capture(), capture(second)]);
  settings.artifactManifest[second] = { ...proof, scriptEtag: 'c'.repeat(64) };
  assert.throws(() => mergeCpuEvidence(settings), /different artifacts/);
  delete settings.artifactManifest[first]; assert.throws(() => mergeCpuEvidence(settings), /every captured/);
});

test('merge has one current target, accepts the v3 alias and rejects old API/Worker modes', () => {
  const current = capture(), merged = mergeCpuEvidence(options([current]));
  assert.equal(merged.apiVersion, 3); assert.equal(merged.worker, 'coliving-calculator-v3-staging');
  assert.deepEqual(mergeCpuEvidence({ ...options([current]), billingV3: true }), merged);
  assert.throws(() => mergeCpuEvidence({ ...options([current]), billingV3: false }));
  assert.throws(() => mergeCpuEvidence(options([{ ...current, apiVersion: 2 }])));
  assert.throws(() => mergeCpuEvidence(options([{ ...current, worker: 'coliving-calculator-staging' }])));
});

test('all duplicate records, slow events and collection diagnostics survive merging', () => {
  const value = capture(); value.events[0].cpuTime = 10; value.capture.droppedRecords = 2;
  const merged = mergeCpuEvidence(options([value, value])), report = reportCpuEvidence(merged);
  assert.equal(merged.events.length, 4); assert.equal(merged.capture.droppedRecords, 4);
  assert.equal(report.duplicateSamples, 2); assert.equal(report.status, 'failed');
  assert.ok(report.pending.some(message => message.includes('discarded')));
  const conflicting = capture(); conflicting.events[0].cpuTime = 11;
  assert.equal(reportCpuEvidence(mergeCpuEvidence(options([value, conflicting]))).conflictingSamples, 1);
});

test('failed collection and native field diagnostics cannot disappear during merge', () => {
  const value = capture(); Object.assign(value.capture, { stopReason: 'child-error', childExitCode: 1, nativeFieldPresence: { cpuTime: 2, private: 'do-not-copy' } });
  const merged = mergeCpuEvidence(options([value]));
  assert.equal(merged.capture.collectionFailures, 1);
  assert.deepEqual(merged.merge.inputSources[0].capture.nativeFieldPresence, { cpuTime: 2 });
  assert.equal(merged.merge.inputSources[0].capture.childExitCode, 1);
  assert.ok(reportCpuEvidence(merged).pending.some(message => message.includes('discarded')));
});

test('only exact intentional 4xx traces can be annotated and both execution kinds remain present', () => {
  const settings = options([capture(first, 403)]);
  settings.expectations = [{ traceId: trace, status: 403, path: '/api/v3/commands', action: 'confirmTransfer', reason: 'permission-check' }];
  const merged = mergeCpuEvidence(settings);
  assert.ok(merged.events.every(row => row.status === 403 && row.expectedStatus === 403));
  assert.equal(merged.merge.expectedRejections[0].eventCount, 2);
  assert.equal(reportCpuEvidence(merged).measurements.gateway.unexpectedErrors, 0);
  for (const change of [v => v.status = 429, v => v.status = 503, v => v.status = 422, v => v.action = 'editBill', v => v.action = null, v => v.path = null, v => v.traceId = second, v => v.reason = 'unreviewed']) {
    const invalid = structuredClone(settings); change(invalid.expectations[0]); assert.throws(() => mergeCpuEvidence(invalid));
  }
  const failed = options([capture(first, 503)]);
  assert.equal(reportCpuEvidence(mergeCpuEvidence(failed)).status, 'failed');
  const unreviewed = capture(first, 403); unreviewed.events.forEach(row => row.expectedStatus = 403);
  assert.equal(reportCpuEvidence(mergeCpuEvidence(options([unreviewed]))).status, 'failed', 'prior annotations cannot replace an explicit reviewed expectation file');
});

test('native exports derive reproducible artifact hashes without retaining author or binding values', () => {
  const native = { id: first, metadata: { author_email: 'private@example.test' }, resources: { script: { etag: proof.scriptEtag },
    script_runtime: { compatibility_date: '2026-10-12', compatibility_flags: [] }, bindings: [{ name: 'DB', type: 'd1', id: 'synthetic-db' }, { name: 'SECRET', type: 'plain_text', text: 'private-binding' }] } };
  const reordered = structuredClone(native); reordered.id = second; reordered.resources.bindings.reverse();
  const manifest = artifactManifestFromVersions([native, { result: reordered }]);
  assert.deepEqual(manifest[first], manifest[second]); assert.match(manifest[first].runtimeBindingsSha256, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(manifest), /private@example|private-binding|synthetic-db/);
  reordered.resources.script_runtime.compatibility_date = '2026-10-13';
  assert.notEqual(artifactManifestFromVersions([reordered])[second].runtimeBindingsSha256, manifest[first].runtimeBindingsSha256);
  assert.throws(() => artifactManifestFromVersions([{}]), /complete bindings/);
  assert.throws(() => parseMergeArguments(['--output', '.private/out.json', '--artifacts', '.private/a.json', '--native-versions', '.private/b.json', '.private/in.json']));
});

test('normalization drops payloads and SQL while retaining incomplete native timings', () => {
  const value = capture(); value.events[0].payload = 'private-financial'; value.events[1].d1.sql = 'private-sql'; value.events[0].cpuTime = null;
  const merged = mergeCpuEvidence(options([value]));
  assert.doesNotMatch(JSON.stringify(merged), /private-financial|private-sql/);
  assert.equal(merged.events[0].cpuTime, null); assert.equal(reportCpuEvidence(merged).status, 'pending');
});

test('unmarked native timing/status/classification and count provenance survive repeated merges without invented IDs or secrets', () => {
  const value = capture(); value.unmarkedInvocations = [{ id: null, idSource: null, kind: 'gateway', cpuTime: 13, wallTime: 501, status: 200, outcome: 'ok',
    deploymentId: first, path: '/api/v3/periods', executionModel: 'stateless', entrypoint: 'default', eventTimestamp: 1792816200000, method: 'GET',
    reason: 'missing-request-marker', traceId: null, headers: { authorization: 'private-token' }, body: 'private-financial', query: 'private-query' }];
  value.capture.unmarkedApiInvocations = 0;
  const merged = mergeCpuEvidence(options([value])); assert.equal(merged.unmarkedInvocations.length, 1);
  const native = merged.unmarkedInvocations[0]; assert.equal(native.id, null); assert.equal(native.traceId, null); assert.equal(native.activationId, null);
  assert.equal(native.cpuTime, 13); assert.equal(native.status, 200); assert.equal(native.outcome, 'ok'); assert.equal(native.executionModel, 'stateless'); assert.equal(native.entrypoint, 'default');
  assert.equal(merged.capture.unmarkedApiInvocations, 1); assert.equal(merged.merge.inputSources[0].capture.unmarkedApiInvocations, 1);
  assert.equal(merged.merge.inputSources[0].unmarkedInvocations, 1); assert.equal(merged.merge.retainedUnmarkedInvocations, 1);
  assert.doesNotMatch(JSON.stringify(merged), /private-token|private-financial|private-query|authorization/);
  assert.equal(reportCpuEvidence(merged).status, 'failed');
  const repeated = mergeCpuEvidence(options([merged])); assert.deepEqual(repeated.unmarkedInvocations, merged.unmarkedInvocations); assert.equal(repeated.capture.unmarkedApiInvocations, 1);
});

test('missing native versions and statuses remain missing in retained unknown API failures and cannot earn acceptance', () => {
  const value = capture(); value.events = []; value.deploymentId = 'unknown'; value.deploymentIds = [];
  value.unmarkedInvocations = [{ id: null, kind: 'object', cpuTime: null, wallTime: 37, status: null, outcome: 'exception', deploymentId: null,
    path: null, entrypoint: 'HouseholdApi', executionModel: null, reason: 'missing-request-marker' }];
  value.capture = { unmarkedApiInvocations: 1 };
  const merged = mergeCpuEvidence(options([value])); assert.equal(merged.deploymentId, 'unknown'); assert.deepEqual(merged.deploymentIds, []);
  assert.equal(merged.unmarkedInvocations[0].deploymentId, null); assert.equal(merged.unmarkedInvocations[0].status, null); assert.equal(merged.unmarkedInvocations[0].cpuTime, null);
  assert.equal(merged.capture.missingVersion, 1); assert.notEqual(reportCpuEvidence(merged).status, 'passed');
  const counterOnly = capture(); counterOnly.capture.unmarkedApiInvocations = 2;
  assert.equal(mergeCpuEvidence(options([counterOnly])).capture.unmarkedApiInvocations, 2);
});

test('merged unmarked budget preserves truncation counts and immutable source references instead of silently dropping records', () => {
  const value = capture(); value.unmarkedInvocations = Array.from({ length: 10000 }, () => ({ id: null, kind: 'gateway', cpuTime: 1, wallTime: 5, status: null,
    outcome: 'canceled', deploymentId: first, path: '/api/v3/periods', executionModel: 'stateless', reason: 'missing-request-marker' }));
  value.capture.unmarkedApiInvocations = 10000;
  const merged = mergeCpuEvidence(options([value, value])); assert.equal(merged.unmarkedInvocations.length, 10000);
  assert.equal(merged.capture.unmarkedApiInvocations, 20000); assert.equal(merged.capture.droppedRecords, 10000);
  assert.deepEqual(merged.merge.inputSources.map(source => source.retainedUnmarkedInvocations), [10000, 0]);
  assert.equal(merged.merge.inputSources[1].unmarkedInvocations, 10000); assert.equal(reportCpuEvidence(merged).status, 'failed');
});

test('CLI accepts literal paths and writes a new private file without replacing source evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'coliving merge test '));
  try {
    mkdirSync(join(root, '.private'));
    const source = JSON.stringify(capture()), manifest = JSON.stringify({ [first]: proof });
    writeFileSync(join(root, '.private', 'source file.json'), source); writeFileSync(join(root, '.private', 'artifacts.json'), manifest);
    const args = parseMergeArguments(['--output', '.private/merged.json', '--artifacts', '.private/artifacts.json', '.private/source file.json']);
    const logs = []; runMerge({ ...args, root, log: text => logs.push(text) });
    assert.equal(readFileSync(join(root, '.private', 'source file.json'), 'utf8'), source);
    assert.equal(JSON.parse(readFileSync(join(root, '.private', 'merged.json'), 'utf8')).events.length, 2);
    assert.throws(() => runMerge({ ...args, root, log() {} }), /not overwritten/);
    assert.throws(() => runMerge({ ...args, inputs: ['outside.json'], root, log() {} }), /private directory/);
    assert.equal(logs.length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('v3 merge defaults to the isolated current worker and preserves stage diagnostics and the optional alias',()=>{
  const value=capture();value.apiVersion=3;value.worker='coliving-calculator-v3-staging';
  value.events.forEach(row=>{row.path='/api/v3/commands';row.action='confirmTransfer';});
  value.events[1].authStages=[{stage:'firebase-account-lookup',wallTimeMs:15,outcome:'ok',token:'do-not-copy'}];
  value.capture.conflictingStorage=1;
  assert.equal(mergeCpuEvidence(options([value])).apiVersion,3);
  const settings={...options([value]),billingV3:true},merged=mergeCpuEvidence(settings);
  assert.equal(merged.worker,value.worker);assert.equal(merged.apiVersion,3);assert.equal(merged.capture.conflictingStorage,1);
  assert.deepEqual(merged.events[1].authStages,[{stage:'firebase-account-lookup',wallTimeMs:15,outcome:'ok'}]);
  assert.doesNotMatch(JSON.stringify(merged),/do-not-copy/);
  const retired=capture();retired.worker='coliving-calculator-staging';
  settings.captures.push(input(retired));assert.throws(()=>mergeCpuEvidence(settings),/configured staging Worker/);
  const args=parseMergeArguments(['--billing-v3','--output','.private/out.json','--artifacts','.private/proof.json','.private/in.json']);
  assert.equal(args.billingV3,true);
  assert.throws(()=>parseMergeArguments(['--billing-v3','--billing-v3','--output','.private/out.json','--artifacts','.private/proof.json','.private/in.json']));
});

function canceledV3(reason = 'validated-response') {
  const value = capture(); value.apiVersion = 3; value.worker = 'coliving-calculator-v3-staging';
  value.events.forEach(row => { row.path = reason === 'lost-success-response' ? '/api/v3/commands' : '/api/v3/period'; row.action = reason === 'lost-success-response' ? 'createInvoice' : 'read'; });
  value.events[0].outcome = 'canceled';
  const request = { traceId: trace, phase: reason === 'lost-success-response' ? reason : 'read', method: reason === 'lost-success-response' ? 'POST' : 'GET',
    path: value.events[0].path, action: value.events[0].action, status: 200, expectedStatus: 200,
    startedAt: '2026-10-25T00:59:59Z', endedAt: '2026-10-25T01:00:01Z' };
  const report = { formatVersion: 1, kind: 'billing-v3-genuine-auth-api', environment: 'staging', mode: 'writes', status: 'passed',
    startedAt: '2026-10-25T00:59:00Z', endedAt: '2026-10-25T01:01:00Z',
    checks: [{ id: 'independent-firebase-identities', passed: true }, { id: 'staging-envelope', passed: true }], requests: [request] };
  if (reason === 'lost-success-response') {
    report.checks.push({ id: 'lost-response-no-duplicate', passed: true });
    report.requests.push(...['exact-retry-after-lost-response', 'duplicate-retry'].map((phase, i) => ({ ...request, phase, traceId: i ? first : second,
      startedAt: `2026-10-25T01:00:0${i + 2}Z`, endedAt: `2026-10-25T01:00:0${i + 3}Z` })));
  }
  report.counts = { requests: report.requests.length, checks: report.checks.length, passedChecks: report.checks.length };
  return { value, report, reason };
}
const cancellationOptions = ({ value, report, reason }) => ({ ...options([value]), billingV3: true,
  clientCancellations: [{ traceId: trace, reason, report: { name: 'genuine-runner.json', text: JSON.stringify(report) } }] });

test('exact passed genuine-runner proof classifies client cancellation without turning it into a successful sample', () => {
  for (const reason of ['validated-response', 'lost-success-response']) {
    const fixture = canceledV3(reason), merged = mergeCpuEvidence(cancellationOptions(fixture)), report = reportCpuEvidence(merged);
    assert.equal(merged.events.length, 2); assert.equal(merged.events[0].outcome, 'canceled');
    assert.equal(merged.events[0].wallTime, 20); assert.equal(report.measurements.gateway.all.count, 1);
    assert.equal(report.measurements.gateway.clientCancellations.count, 1);
    assert.equal(report.measurements.gateway.unexpectedErrors, 0);
    assert.equal(report.measurements.gateway.warmReads.count + report.measurements.gateway.warmWrites.count, 0);
    assert.equal(report.measurements.object.clientCancellations.count, 0);
    assert.equal(report.status, 'pending', 'success coverage still must be collected separately');
    assert.equal(merged.clientCancellations[0].reportSha256, createHash('sha256').update(JSON.stringify(fixture.report)).digest('hex'));
  }
});

test('cancellation classification refuses timeouts, wrong traces, missing proofs, unsuccessful objects and mismatched runner responses', () => {
  const mutations = [
    f => f.value.events[0].status = null,
    f => f.value.events[0].outcome = 'exceededCpu',
    f => f.value.events[1].outcome = 'canceled',
    f => f.value.events[1].status = 503,
    f => f.value.events.pop(),
    f => f.value.events[1].traceId = second,
    f => f.value.events[1].path = '/api/v3/balances',
    f => f.value.events[1].deploymentId = second,
    f => f.value.events[0].cpuTime = 10,
    f => f.value.events[1].cpuTime = 30000,
    f => f.value.events[0].wallTime = null,
    f => f.report.status = 'failed',
    f => f.report.kind = 'mocked-test',
    f => f.report.environment = 'production',
    f => f.report.checks[0].passed = false,
    f => f.report.requests[0].traceId = second,
    f => f.report.requests[0].status = 503,
    f => f.report.requests[0].expectedStatus = 403,
    f => f.report.requests[0].path = '/api/v3/balances',
    f => f.report.requests[0].action = 'backup',
    f => f.report.requests[0].method = 'POST',
    f => f.report.requests[0].endedAt = f.report.requests[0].startedAt.replace('00:59:59', '00:59:58'),
    f => f.report.requests.push({ ...f.report.requests[0] }),
  ];
  for (const mutate of mutations) {
    const f = canceledV3(); mutate(f); assert.throws(() => mergeCpuEvidence(cancellationOptions(f)), /cancellation|runner/i);
  }
  const lost = canceledV3('lost-success-response'); lost.report.checks = lost.report.checks.filter(row => row.id !== 'lost-response-no-duplicate');
  assert.throws(() => mergeCpuEvidence(cancellationOptions(lost)), /cancellation|runner/i);
  const mislabeled = canceledV3('lost-success-response'); mislabeled.reason = 'validated-response';
  assert.throws(() => mergeCpuEvidence(cancellationOptions(mislabeled)), /cancellation|runner/i);
  const unproven = canceledV3(); const settings = cancellationOptions(unproven); delete settings.clientCancellations;
  assert.equal(reportCpuEvidence(mergeCpuEvidence(settings)).measurements.gateway.unexpectedErrors, 1);
});

test('cancellation proofs cannot be reused silently, tampered after merge, or hide a slow sample', () => {
  const fixture = canceledV3(), settings = cancellationOptions(fixture), merged = mergeCpuEvidence(settings);
  const remerged = mergeCpuEvidence({ ...options([merged]), billingV3: true });
  assert.equal(reportCpuEvidence(remerged).measurements.gateway.unexpectedErrors, 1, 'a new merge requires the original reviewed runner again');
  for (const mutate of [
    value => value.clientCancellations[0].runner.requests[0].traceId = second,
    value => value.clientCancellations[0].runner.checks[0].passed = false,
    value => value.events[1].outcome = 'exception',
    value => value.events[0].status = null,
    value => value.environment = 'production',
    value => value.worker = 'another-staging-worker',
    value => value.clientCancellations.push(structuredClone(value.clientCancellations[0])),
  ]) {
    const changed = structuredClone(merged); mutate(changed); assert.throws(() => reportCpuEvidence(changed), /cancellation/i);
  }
  fixture.value.events[0].cpuTime = 9;
  const slow = reportCpuEvidence(mergeCpuEvidence(cancellationOptions(fixture)));
  assert.equal(slow.measurements.gateway.all.cpuMs.max, 9);
  assert.equal(slow.measurements.gateway.clientCancellations.cpuMs.max, 9);
  assert.ok(slow.targets.includes('gateway: p95 CPU is not below 5 ms.'));
  assert.equal(slow.measurements.gateway.warmReads.count, 0);
});

test('client-cancellation CLI loads only private runner proof and preserves source hashes without credentials', () => {
  const root = mkdtempSync(join(tmpdir(), 'coliving cancellation test '));
  try {
    mkdirSync(join(root, '.private'));
    const { value, report, reason } = canceledV3();
    report.credential = 'never-copy-credential'; report.checks[0].payload = 'never-copy-financial';
    const source = JSON.stringify(value), runner = JSON.stringify(report);
    writeFileSync(join(root, '.private', 'capture.json'), source);
    writeFileSync(join(root, '.private', 'runner file.json'), runner);
    writeFileSync(join(root, '.private', 'artifacts.json'), JSON.stringify({ [first]: proof }));
    writeFileSync(join(root, '.private', 'cancellations.json'), JSON.stringify([{ traceId: trace, reason, report: '.private/runner file.json' }]));
    const args = parseMergeArguments(['--billing-v3', '--output', '.private/merged.json', '--artifacts', '.private/artifacts.json',
      '--client-cancellations', '.private/cancellations.json', '.private/capture.json']);
    runMerge({ ...args, root, log() {} });
    const resultText = readFileSync(join(root, '.private', 'merged.json'), 'utf8'), result = JSON.parse(resultText);
    assert.doesNotMatch(resultText, /never-copy/);
    assert.equal(result.clientCancellations[0].reportSha256, createHash('sha256').update(runner).digest('hex'));
    assert.equal(reportCpuEvidence(result).measurements.gateway.clientCancellations.count, 1);
    assert.equal(readFileSync(join(root, '.private', 'capture.json'), 'utf8'), source);
    assert.equal(readFileSync(join(root, '.private', 'runner file.json'), 'utf8'), runner);
    writeFileSync(join(root, '.private', 'cancellations.json'), JSON.stringify([{ traceId: trace, reason, report: '../outside.json' }]));
    assert.throws(() => runMerge({ ...args, root, log() {} }), /private directory/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
