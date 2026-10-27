import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeInvocation, parseCpuArguments, parseCpuEvidence, reportCpuEvidence, runCpuReport, measuredRead, REQUIRED_PAYMENT_ACTIONS, REQUIRED_V3_PAYMENT_ACTIONS } from '../tools/verification/cloud-cpu.js';
import { safeApiAction, safeApiPath } from '../apps/api/telemetry.js';

const event = (kind, id, extra = {}) => ({ id: `${kind}-${id}`, kind, phase: 'warm', activationId: `${kind}-activation`,
  cpuTime: kind === 'gateway' ? 0.5 : 20, wallTime: 100, status: 200, outcome: 'ok', path: '/api/v3/session', action: 'read', ...extra });
function evidence() {
  const events = [];
  for (const kind of ['gateway', 'object']) {
    for (let n = 0; n < 5; n++) events.push(event(kind, `cold-${n}`, { phase: 'cold', activationId: `${kind}-activation-${n}` }));
    for (let n = 0; n < 30; n++) events.push(event(kind, `read-${n}`));
    for (let n = 0; n < 30; n++) events.push(event(kind, `write-${n}`, { path: '/api/v3/commands', action: REQUIRED_PAYMENT_ACTIONS[n % REQUIRED_PAYMENT_ACTIONS.length] }));
  }
  return { formatVersion: 1, source: 'cloudflare-native', environment: 'staging', worker: 'test-worker', deploymentId: 'deployment-one', events };
}

test('complete native invocation evidence passes separate gateway/object counts and action coverage', () => {
  const report = reportCpuEvidence(evidence());
  assert.equal(report.status, 'passed'); assert.equal(report.sampleCount, 130);
  for (const kind of ['gateway', 'object']) {
    assert.equal(report.measurements[kind].cold.distinctActivations, 5);
    assert.equal(report.measurements[kind].warmReads.count, 30);
    assert.equal(report.measurements[kind].warmWrites.count, 30);
    assert.deepEqual(report.measurements[kind].paymentActionsCovered, REQUIRED_PAYMENT_ACTIONS);
  }
  assert.equal(report.measurements.gateway.all.cpuMs.p95, 0.5);
  assert.equal(report.measurements.object.all.cpuMs.p95, 20);
  assert.equal(report.quota.status, 'unavailable');
});

test('CPU evidence defaults to v3, rejects explicit v2 and gives retired routes/actions no coverage', () => {
  const current = evidence();
  assert.equal(parseCpuEvidence(JSON.stringify(current)).apiVersion, 3);
  assert.equal(reportCpuEvidence(current).apiVersion, 3);
  assert.throws(() => parseCpuEvidence(JSON.stringify({ ...current, apiVersion: 2 })));
  for (const path of ['/api/session', '/api/household', '/api/commands', '/api/health', '/api/v2/periods', '/api/v2/commands/private-id']) {
    assert.equal(safeApiPath(path), '/api/other');
    assert.equal(normalizeInvocation({ path, action: 'read' }).path, '/api/other');
    assert.equal(measuredRead({ path, action: 'read' }), false);
  }
  for (const action of ['recordInvoicePayment', 'submitReimbursement', 'finalizeBills', 'memberRole', 'recordHistoricalReconciliation']) assert.equal(safeApiAction(action), undefined);
  for (const action of ['confirmHistoricalCount', 'recordHistoricalTransfer', 'recordHistoricalEvidence', 'reviewImportedInvoice', 'correctProviderPayment', 'reverseProviderPayment']) assert.equal(safeApiAction(action), action);
  const retired = evidence(); retired.events[0].path = '/api/v2/session';
  assert.notEqual(reportCpuEvidence(retired).status, 'passed');
});

test('missing CPU, wall time, cold identity or classification remains pending; missing is never zero', () => {
  for (const key of ['cpuTime', 'wallTime', 'phase', 'activationId', 'id', 'kind', 'action', 'status', 'outcome']) {
    const input = evidence(); delete input.events[0][key];
    const report = reportCpuEvidence(input);
    assert.equal(report.status, 'pending', key); assert.ok(report.incompleteSamples > 0, key);
  }
  const input = evidence(); input.events.forEach(value => { delete value.cpuTime; });
  const report = reportCpuEvidence(input);
  assert.equal(report.measurements.gateway.all.cpuMs.max, null);
  assert.equal(report.measurements.object.all.cpuMs.p95, null);
});

test('empty, short, duplicate and repeated-activation captures cannot satisfy sample requirements', () => {
  const empty = evidence(); empty.events = [];
  assert.equal(reportCpuEvidence(empty).status, 'pending');
  const short = evidence(); short.events = short.events.filter(value => !value.id.endsWith('read-29'));
  assert.equal(reportCpuEvidence(short).status, 'pending');
  const duplicates = evidence(); duplicates.events.push(...structuredClone(duplicates.events));
  const report = reportCpuEvidence(duplicates);
  assert.equal(report.status, 'passed'); assert.equal(report.sampleCount, 130); assert.equal(report.duplicateSamples, 130);
  const repeated = evidence(); repeated.events.forEach(value => { if (value.phase === 'cold') value.activationId = 'one-activation'; });
  assert.equal(reportCpuEvidence(repeated).status, 'pending');
  assert.equal(reportCpuEvidence(repeated).measurements.gateway.cold.distinctActivations, 1);
});

test('conflicting duplicate invocations fail without hiding their ambiguity', () => {
  const input = evidence(); input.events.push({ ...input.events[0], cpuTime: 15 });
  const report = reportCpuEvidence(input);
  assert.equal(report.status, 'failed'); assert.equal(report.conflictingSamples, 1);
});

test('gateway CPU must be strictly below 10 ms; p95 target is strictly below 5 ms', () => {
  const input = evidence(); input.events[0].cpuTime = 9.999;
  assert.equal(reportCpuEvidence(input).status, 'passed');
  input.events[0].cpuTime = 10;
  assert.equal(reportCpuEvidence(input).status, 'failed');
  input.events.filter(value => value.kind === 'gateway').forEach(value => { value.cpuTime = 5; });
  const report = reportCpuEvidence(input);
  assert.equal(report.status, 'target-missed'); assert.equal(report.targets.length, 1);
});

test('unmarked native13ms/canceled records block acceptance and retain CPU limits without earning successful coverage', () => {
  const input = evidence(); input.unmarkedInvocations = [{ id: null, kind: 'gateway', traceId: null, cpuTime: 13, wallTime: 501,
    outcome: 'ok', status: 200, path: '/api/v3/startup', deploymentId: 'deployment-one', executionModel: 'stateless', reason: 'missing-request-marker' }];
  input.capture = { unmarkedApiInvocations: 0 };
  const report = reportCpuEvidence(input); assert.equal(report.status, 'failed'); assert.equal(report.unmarkedSamples, 1);
  assert.equal(report.measurements.gateway.all.cpuMs.max, 13); assert.equal(report.measurements.gateway.unmarked.cpuMs.max, 13);
  assert.equal(report.measurements.gateway.warmReads.count, 30); assert.equal(report.measurements.gateway.cold.distinctActivations, 5);
  assert.ok(report.pending.some(message => message.includes('usable request marker'))); assert.ok(report.failed.some(message => message.includes('at or above 10')));
  input.unmarkedInvocations[0].cpuTime = null; input.unmarkedInvocations[0].status = null; input.unmarkedInvocations[0].outcome = 'canceled';
  assert.equal(reportCpuEvidence(input).status, 'failed');
  input.unmarkedInvocations[0].kind = null; delete input.unmarkedInvocations[0].executionModel;
  assert.notEqual(reportCpuEvidence(input).status, 'passed', 'unknown classification never creates success');
});

test('counter-only missing markers, truncated invocations and malformed record budgets cannot pass a complete sample set', () => {
  for (const capture of [{ unmarkedApiInvocations: 1 }, { truncatedInvocations: 1 }]) {
    const input = evidence(); input.capture = capture; assert.equal(reportCpuEvidence(input).status, 'pending');
  }
  const input = evidence(); input.unmarkedInvocations = {}; assert.throws(() => reportCpuEvidence(input));
  input.unmarkedInvocations = Array(10001).fill({}); assert.throws(() => reportCpuEvidence(input));
  delete input.unmarkedInvocations; input.capture = { unmarkedApiInvocations: -1 }; assert.throws(() => reportCpuEvidence(input));
  input.capture = { truncatedInvocations: -1 }; assert.throws(() => reportCpuEvidence(input));
});

test('object CPU targets stay separate from gateway CPU and native object allowance', () => {
  const input = evidence(), object = input.events.find(value => value.kind === 'object');
  object.cpuTime = 999.9; assert.equal(reportCpuEvidence(input).status, 'passed');
  object.cpuTime = 1000; assert.equal(reportCpuEvidence(input).status, 'target-missed');
  object.cpuTime = 30000; assert.equal(reportCpuEvidence(input).status, 'failed');
});

test('nearest-rank p95 preserves millisecond values rather than inventing finer precision', () => {
  const input = evidence(); input.events = input.events.slice(0, 20);
  input.events.forEach((value, index) => { value.cpuTime = index + 1; });
  const report = reportCpuEvidence(input);
  assert.equal(report.measurements.gateway.all.cpuMs.p95, 19);
  assert.equal(report.measurements.gateway.all.cpuMs.mean, 10.5);
});

test('HTTP success alone does not pass; unexpected failures fail and expected denials stay separate', () => {
  const input = evidence(); input.events[0].outcome = 'exceededCpu';
  assert.equal(reportCpuEvidence(input).status, 'failed');
  input.events[0].outcome = 'ok'; input.events[0].status = 503;
  assert.equal(reportCpuEvidence(input).status, 'failed');
  input.events[0].expectedStatus = 503; assert.equal(reportCpuEvidence(input).status, 'failed');
  input.events[0].status = 429; input.events[0].expectedStatus = 429; assert.equal(reportCpuEvidence(input).status, 'failed');
  const denial = event('gateway', 'permission-rejection', { path: '/api/v3/commands', action: 'confirmTransfer', status: 403, expectedStatus: 403 });
  const passing = evidence(); passing.events.push(denial);
  const report = reportCpuEvidence(passing);
  assert.equal(report.status, 'passed'); assert.equal(report.measurements.gateway.expectedRejections, 1);
  assert.equal(report.measurements.gateway.warmWrites.count, 30);
});

test('thirty generic writes cannot replace payment action samples or authenticated reads', () => {
  const input = evidence(); input.events.forEach(value => { if (value.path === '/api/v3/commands') value.action = 'updateBill'; });
  const report = reportCpuEvidence(input);
  assert.equal(report.measurements.object.warmWrites.count, 30); assert.equal(report.status, 'pending');
  const health = evidence(); health.events.filter(value => value.phase === 'warm' && value.action === 'read').forEach(value => { value.path = '/api/health'; value.action = 'health'; });
  assert.equal(reportCpuEvidence(health).status, 'pending');
  const coldHealth = evidence(); coldHealth.events.filter(value => value.phase === 'cold').forEach(value => { value.path = '/api/health'; value.action = 'health'; });
  assert.equal(reportCpuEvidence(coldHealth).measurements.object.cold.distinctActivations, 0);
});

test('native span attributes and activation markers normalize without inferring cold starts', () => {
  const normalized = normalizeInvocation({ action: 'read', activationId: 'object-activation-one', cold: true, attributes: {
    'faas.invocation_id': 'native-id', 'cloudflare.execution_model': 'stateful', 'cloudflare.cpu_time_ms': 3,
    'cloudflare.wall_time_ms': 20, 'http.response.status_code': 200, 'cloudflare.outcome': 'ok', 'url.path': '/api/v3/session'
  } });
  assert.equal(normalized.kind, 'object'); assert.equal(normalized.phase, 'cold'); assert.equal(normalized.cpuTime, 3);
  assert.equal(normalizeInvocation({ id: 'first-in-file', executionModel: 'stateless' }).phase, null);
  for (const value of [-1, Infinity, '0', undefined]) assert.equal(normalizeInvocation({ cpuTime: value }).cpuTime, null);
  assert.equal(normalizeInvocation({ cpuTime: 0 }).cpuTime, 0);
  assert.equal(normalizeInvocation({ kind: 'gateway', executionModel: 'stateful' }).kind, null);
  assert.equal(normalizeInvocation({ phase: 'warm', cold: true }).phase, null);
  assert.equal(normalizeInvocation({ cpuTime: 1, attributes: { 'cloudflare.cpu_time_ms': 20 } }).cpuTime, null);
});

test('report output never copies tokens, URLs, payloads, arbitrary actions or identifiers', () => {
  const input = evidence(); Object.assign(input, { ownerEmail: 'private@example.test', token: 'do-not-output' });
  Object.assign(input.events[0], { headers: { Authorization: 'Bearer do-not-output' }, payload: { amount: 'private-money' }, exception: 'private-error', url: 'https://private.test/?token=secret' });
  input.events.push(event('object', 'private-id', { action: 'private-action', path: '/api/v3/session?token=secret' }));
  const output = JSON.stringify(reportCpuEvidence(input));
  assert.doesNotMatch(output, /do-not-output|private@example|private-money|private-error|private-id|private-action|token=secret|private\.test/);
  assert.equal(normalizeInvocation({ action: 'private-action', path: '/api/v3/session?token=secret' }).path, '/api/other');
});

test('quota evidence is optional and reported explicitly without extrapolating usage', () => {
  const input = evidence(); input.quota = [
    { resource: 'workerRequests', used: 123, limit: 100000, period: '2026-10-24', account: 'private-account' },
    { resource: 'private-resource', used: 20, limit: 100, period: '2026-10-24' }
  ];
  const report = reportCpuEvidence(input);
  assert.equal(report.quota.status, 'reported'); assert.deepEqual(report.quota.observations, [
    { resource: 'workerRequests', used: 123, limit: 100000, period: '2026-10-24', remaining: 99877 }
  ]);
});

test('mixed native versions retain actual identities and require equal script and runtime/binding evidence', () => {
  const input = evidence(); input.deploymentId = 'mixed'; input.deploymentIds = ['version-one', 'version-two'];
  input.events.forEach((value, index) => { value.deploymentId = index % 2 ? 'version-one' : 'version-two'; });
  const missing = reportCpuEvidence(input); assert.equal(missing.status, 'pending');
  assert.deepEqual(missing.deploymentSamples, { 'version-one': 65, 'version-two': 65 });
  input.artifactByDeployment = Object.fromEntries(input.deploymentIds.map(id => [id, { scriptEtag: 'a'.repeat(64), runtimeBindingsSha256: 'b'.repeat(64), privateToken: 'never-output' }]));
  assert.equal(reportCpuEvidence(input).status, 'passed');
  assert.doesNotMatch(JSON.stringify(reportCpuEvidence(input)), /privateToken|never-output/);
  input.artifactByDeployment['version-two'].runtimeBindingsSha256 = 'c'.repeat(64);
  assert.equal(reportCpuEvidence(input).status, 'pending');
  input.deploymentIds = ['version-one'];
  assert.deepEqual(reportCpuEvidence(input).deploymentIds, ['version-one', 'version-two']);
});

test('native collection gaps keep a superficially sufficient capture pending', () => {
  for (const gap of ['missingVersion', 'malformedObjects', 'oversizedObjects', 'incompleteObjects', 'ambiguousMarkers', 'conflictingActions', 'droppedRecords', 'collectionFailures']) {
    const input = evidence(); input.capture = { [gap]: 1 };
    assert.equal(reportCpuEvidence(input).status, 'pending', gap);
  }
  for (const failure of [{ stopReason: 'child-error' }, { stopReason: 'child-exit', childExitCode: 1 }]) {
    const input = evidence(); input.capture = failure; assert.equal(reportCpuEvidence(input).status, 'pending');
  }
});

test('CLI supports literal paths, reports pending with exit 2 and failed with exit 1', () => {
  assert.deepEqual(parseCpuArguments(['C:/private folder/cpu.json']), { path: 'C:/private folder/cpu.json' });
  assert.deepEqual(parseCpuArguments(['--help']), { help: true });
  for (const args of [[], ['--force'], ['one', 'two']]) assert.throws(() => parseCpuArguments(args));
  const output = [], input = evidence();
  const options = { path: 'C:/private folder/cpu.json', read: path => { assert.equal(path, 'C:/private folder/cpu.json'); return JSON.stringify(input); }, log: text => output.push(text) };
  assert.equal(runCpuReport(options).exitCode, 0);
  input.events.pop(); assert.equal(runCpuReport(options).exitCode, 2);
  input.events[0].cpuTime = 10; assert.equal(runCpuReport(options).exitCode, 1);
  assert.equal(output.length, 3);
});

test('invalid files and non-native sources stop safely without printing their contents', () => {
  for (const value of ['private invalid token', JSON.stringify({ ...evidence(), source: 'performance.now' }), JSON.stringify({ ...evidence(), formatVersion: 2 })]) {
    assert.throws(() => parseCpuEvidence(value), error => !error.message.includes('private invalid token'));
  }
  assert.throws(() => runCpuReport({ path: 'missing', read: () => { throw new Error('private path'); }, log: () => assert.fail('must not log') }), /Cannot read/);
});

function v3Evidence() {
  const value = evidence(); value.apiVersion = 3;
  value.events.forEach((row,index) => {
    row.path = row.action === 'read' ? '/api/v3/period' : '/api/v3/commands';
    if (row.action !== 'read') row.action = REQUIRED_V3_PAYMENT_ACTIONS[index % REQUIRED_V3_PAYMENT_ACTIONS.length];
  });
  return value;
}

test('v3 requires native cold/read/write counts and its own payment action coverage', () => {
  const input = v3Evidence(), result = reportCpuEvidence(input);
  assert.equal(result.status,'passed'); assert.equal(result.apiVersion,3);
  assert.deepEqual(result.measurements.object.paymentActionsCovered,REQUIRED_V3_PAYMENT_ACTIONS);
  const preview = input.events.find(row=>row.id==='object-read-0'); preview.path='/api/v3/preview';
  assert.equal(reportCpuEvidence(input).measurements.object.warmReads.count,30);
  input.events.find(row=>row.id==='object-write-29').path='/api/v2/commands';
  const mixed = reportCpuEvidence(input);
  assert.equal(mixed.status,'pending'); assert.equal(mixed.measurements.object.warmWrites.count,29);
  assert.ok(mixed.pending.some(text=>text.includes('Unsupported API route labels')));
  for (const row of input.events) if(row.path==='/api/v3/commands') row.action='updateBill';
  assert.ok(reportCpuEvidence(input).measurements.object.missingPaymentActions.length);
});

test('Firebase lookup wall diagnostics are optional, sanitized and never supply CPU', () => {
  const input=v3Evidence(), sample=input.events.find(row=>row.kind==='object');
  sample.authStages=[{stage:'firebase-account-lookup',wallTimeMs:240,outcome:'ok',token:'never-print-token',email:'private@example.test'},
    {stage:'other',wallTimeMs:1,outcome:'ok'},{stage:'firebase-account-lookup',wallTimeMs:-1,outcome:'ok'}];
  const report=reportCpuEvidence(input);
  assert.equal(report.status,'passed'); assert.equal(report.measurements.object.authentication.wallMs.mean,240);
  assert.equal(report.measurements.object.all.cpuMs.max,20);
  assert.doesNotMatch(JSON.stringify(normalizeInvocation(sample)),/never-print|private@example/);
  delete sample.cpuTime;
  assert.equal(reportCpuEvidence(input).status,'pending');
  assert.equal(normalizeInvocation(sample).cpuTime,null);
  input.capture={conflictingStorage:1};
  assert.ok(reportCpuEvidence(input).pending.some(message=>message.includes('discarded')));
});

test('v3 telemetry labels are allowlisted and discard dynamic private identifiers',()=>{
  for(const route of ['session','startup','periods','period','attendance','balances','notifications','preview','commands']) assert.equal(safeApiPath('/api/v3/'+route+'/private-id'),'/api/v3/'+route);
  assert.equal(safeApiPath('/api/v3/private-member'),'/api/other');
  assert.equal(safeApiAction('confirmTransfer'),'confirmTransfer');
  assert.equal(safeApiAction('private-command'),undefined);
  assert.equal(safeApiAction({type:'confirmTransfer'}),undefined);
});

test('startup retains native read classification and cannot supply CPU from authentication timing',()=>{
  const input=v3Evidence();
  for(const row of input.events) if(row.action==='read')row.path='/api/v3/startup';
  const sample=normalizeInvocation(input.events.find(row=>row.kind==='object'&&row.action==='read'));
  assert.equal(sample.path,'/api/v3/startup');assert.equal(measuredRead(sample,3),true);assert.equal(measuredRead(sample,2),false);
  assert.equal(reportCpuEvidence(input).status,'passed');
  delete input.events[0].cpuTime;
  input.events[0].authStages=[{stage:'firebase-account-lookup',wallTimeMs:1,outcome:'ok'}];
  assert.equal(reportCpuEvidence(input).status,'pending');
});
