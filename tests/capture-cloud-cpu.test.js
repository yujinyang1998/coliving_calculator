import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, sep } from 'node:path';
import { captureCloudCpu, createInvocationCapture, createJsonObjectStream, parseCaptureArguments } from '../tools/verification/capture-cloud-cpu.js';

const worker = 'coliving-calculator-v3-staging';
const traceId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', activationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const version = '33333333-4444-4444-8444-555555555555';
const command = action => ({ event: 'household-api-action', traceId, action });
function invocation(kind = 'gateway', extra = {}) {
  return { scriptName: worker, scriptVersion: { id: version }, requestId: 'abcdef0123456789', eventTimestamp: 1792816200000, outcome: 'ok',
    cpuTime: 1, wallTime: 80, executionModel: kind === 'gateway' ? 'stateless' : 'stateful', entrypoint: kind === 'gateway' ? 'default' : 'HouseholdApi',
    event: { request: { url: 'https://private.invalid/api/v3/commands?secret=never-retain', headers: { Authorization: 'Bearer never-retain', Cookie: 'private-cookie' }, body: 'private-financial-data' }, response: { status: 200 } },
    logs: [{ message: [JSON.stringify({ event: 'household-api-request', kind, activationId, cold: false, traceId, path: '/api/v3/commands', method: 'POST' })] }],
    exceptions: [{ message: 'private-exception' }], ...extra };
}

test('pretty JSON stream handles tiny chunks, escaped strings, nesting and startup text', () => {
  const values = [], parser = createJsonObjectStream(value => values.push(value));
  const records = [invocation(), { nested: { escaped: 'quote " and slash \\ and } {' } }];
  const input = 'Wrangler startup\n' + records.map(value => JSON.stringify(value, null, 2)).join('\n');
  for (let n = 0; n < input.length; n += 3) parser.write(input.slice(n, n + 3));
  parser.end(); assert.deepEqual(values, records); assert.equal(parser.diagnostics.parsedObjects, 2);
});

test('malformed, oversized and incomplete JSON are counted without retaining or echoing input', () => {
  const values = [], parser = createJsonObjectStream(value => values.push(value), { maxObjectBytes: 24 });
  parser.write('{bad}\n{"secret":"' + 'private'.repeat(100) + '"}\n{"ok":true}\n{"unfinished":'); parser.end();
  assert.deepEqual(values, [{ ok: true }]);
  assert.equal(parser.diagnostics.malformedObjects, 1); assert.equal(parser.diagnostics.oversizedObjects, 1); assert.equal(parser.diagnostics.incompleteObjects, 1);
  assert.doesNotMatch(JSON.stringify(parser.diagnostics), /private|secret/);
});

test('capture keeps native metrics only and joins commands onto gateway and object samples in either order', () => {
  for (const reverse of [false, true]) {
    const capture = createInvocationCapture({ worker }), gateway = invocation(), object = invocation('object');
    object.logs.push({ message: [JSON.stringify(command('recordTransfer'))] });
    (reverse ? [object, gateway] : [gateway, object]).forEach(value => capture.add(value));
    const result = capture.snapshot();
    assert.equal(result.events.length, 2); assert.ok(result.events.every(value => value.action === 'recordTransfer'));
    assert.ok(result.events.every(value => value.cpuTime === 1 && value.wallTime === 80 && value.deploymentId === version));
    assert.ok(result.events.every(value => value.eventTimestamp === 1792816200000));
    assert.deepEqual(result.deploymentIds, [version]);
    assert.doesNotMatch(JSON.stringify(result), /never-retain|private-cookie|private-financial|private-exception|https:|headers|Authorization/);
  }
});

test('missing native timings stay missing even if console messages claim CPU measurements', () => {
  const capture = createInvocationCapture({ worker }), raw = invocation();
  delete raw.cpuTime; delete raw.wallTime; delete raw.scriptVersion;
  raw.logs.push({ message: [JSON.stringify({ cpuTime: 0.1, wallTime: 1 })] });
  capture.add(raw); const result = capture.snapshot();
  assert.equal(result.events[0].cpuTime, null); assert.equal(result.events[0].wallTime, null);
  assert.equal(result.events[0].deploymentId, null); assert.deepEqual(result.deploymentIds, []);
  assert.equal(result.diagnostics.missingCpuTime, 1); assert.equal(result.diagnostics.missingVersion, 1);
});

test('unknown actions, mismatched traces, ambiguous request logs and wrong workers cannot create evidence', () => {
  const capture = createInvocationCapture({ worker }), raw = invocation('object');
  raw.logs.push({ message: [JSON.stringify(command('private-action')), JSON.stringify({ ...command('recordProviderPayment'), traceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' })] });
  capture.add(raw); assert.equal(capture.snapshot().events[0].action, null);
  capture.add(invocation('gateway', { scriptName: 'other-worker' }));
  capture.add(invocation('gateway', { executionModel: 'stateful' }));
  const ambiguous = invocation(); ambiguous.logs.push(...invocation('object').logs); capture.add(ambiguous);
  assert.equal(capture.snapshot().events.length, 1); assert.equal(capture.diagnostics.ambiguousMarkers, 2);
});

test('trace identity fallback is labelled and conflicting actions remain unresolved', () => {
  const capture = createInvocationCapture({ worker }), raw = invocation('object'); delete raw.requestId;
  raw.logs.push({ message: [JSON.stringify(command('recordTransfer')), JSON.stringify(command('recordProviderPayment'))] });
  capture.add(raw); const result = capture.snapshot();
  assert.equal(result.events[0].idSource, 'trace-correlation'); assert.equal(result.events[0].id, `trace-${traceId}`);
  assert.equal(result.events[0].action, null); assert.equal(result.diagnostics.conflictingActions, 1);
});

test('sample cap is bounded and exact GET route markers classify reads without parsing URLs', () => {
  const capture = createInvocationCapture({ worker, maxEvents: 1 }), raw = invocation();
  raw.logs = [{ message: [JSON.stringify({ event: 'household-api-request', kind: 'gateway', activationId, cold: true, traceId, path: '/api/v3/session', method: 'GET' })] }];
  capture.add(raw); capture.add(raw);
  assert.equal(capture.snapshot().events[0].action, 'read'); assert.equal(capture.snapshot().events[0].phase, 'cold');
  assert.equal(capture.diagnostics.droppedRecords, 1);
});

test('retired route markers sanitize to other without receiving read or command coverage', () => {
  const capture = createInvocationCapture({ worker }), raw = invocation();
  raw.logs = [{ message: [JSON.stringify({ event: 'household-api-request', kind: 'gateway', activationId, cold: false, traceId, path: '/api/v2/periods', method: 'GET' })] }];
  capture.add(raw);
  assert.equal(capture.snapshot().events[0].path, '/api/other');
  assert.equal(capture.snapshot().events[0].action, null);
});

test('retired storage markers cannot supply D1 costs or conflict with current v3 storage evidence', () => {
  const oldStorage = { event: 'household-api-storage', traceId, statements: 999, rowsRead: 999, rowsWritten: 999, metadataComplete: true };
  const oldOnly = createInvocationCapture({ worker }), raw = invocation('object');
  raw.logs.push({ message: [JSON.stringify(oldStorage)] }); oldOnly.add(raw);
  assert.equal(oldOnly.snapshot().events[0].d1, undefined);
  const current = createInvocationCapture({ worker });
  raw.logs.push({ message: [JSON.stringify({ event: 'billing-v3-storage', traceId, statements: 7, rowsRead: 25, rowsWritten: 4, metadataComplete: true })] }); current.add(raw);
  assert.deepEqual(current.snapshot().events[0].d1, { statements: 7, rowsRead: 25, rowsWritten: 4, metadataComplete: true });
  assert.equal(current.snapshot().diagnostics.conflictingStorage, 0);
});

test('missing late gateway marker retains actual13ms native HTTP evidence without generating correlation fields or secrets', () => {
  const capture = createInvocationCapture({ worker }), raw = invocation('gateway', { logs: [], cpuTime: 13, wallTime: 501, entrypoint: null });
  delete raw.requestId; raw.event.request.url = 'https://example.invalid/api/v3/startup?section=household&secret=never-retain'; raw.event.request.method = 'GET';
  capture.add(raw); const result = capture.snapshot(), event = result.unmarkedInvocations[0];
  assert.equal(result.events.length, 0); assert.equal(result.diagnostics.unmarkedApiInvocations, 1); assert.equal(result.diagnostics.ignoredRecords, 0);
  assert.deepEqual(result.deploymentIds, [version]);
  assert.equal(event.cpuTime, 13); assert.equal(event.wallTime, 501); assert.equal(event.status, 200); assert.equal(event.outcome, 'ok');
  assert.equal(event.kind, 'gateway'); assert.equal(event.executionModel, 'stateless'); assert.equal(event.entrypoint, null); assert.equal(event.path, '/api/v3/startup');
  assert.equal(event.deploymentId, version); assert.equal(event.reason, 'missing-request-marker');
  for (const field of ['id', 'idSource', 'traceId', 'activationId', 'phase', 'action']) assert.equal(event[field], null, field);
  assert.doesNotMatch(JSON.stringify(result), /never-retain|secret|household&|private-cookie|private-financial|private-exception|headers|Authorization/);
});

test('canceled or terminated unknown API invocations survive missing URL/status/CPU and attributes-only native metadata', () => {
  const capture = createInvocationCapture({ worker }), canceled = invocation('gateway', { logs: [], event: null, outcome: 'canceled' });
  delete canceled.requestId; delete canceled.cpuTime;
  capture.add(canceled);
  capture.add({ scriptName: worker, attributes: { 'cloudflare.entrypoint': 'HouseholdApi', 'cloudflare.outcome': 'exception', 'cloudflare.wall_time_ms': 37, 'cloudflare.script_version.id': version } });
  capture.add(invocation('gateway', { logs: [], event: 'unavailable native request metadata', outcome: 'exception' }));
  const result = capture.snapshot(); assert.equal(result.unmarkedInvocations.length, 3); assert.equal(result.diagnostics.unmarkedApiInvocations, 3);
  assert.equal(result.unmarkedInvocations[0].status, null); assert.equal(result.unmarkedInvocations[0].cpuTime, null); assert.equal(result.unmarkedInvocations[0].outcome, 'canceled');
  assert.equal(result.unmarkedInvocations[1].kind, 'object'); assert.equal(result.unmarkedInvocations[1].entrypoint, 'HouseholdApi'); assert.equal(result.unmarkedInvocations[1].wallTime, 37);
  assert.equal(result.unmarkedInvocations[1].status, null); assert.equal(result.unmarkedInvocations[1].id, null); assert.equal(result.unmarkedInvocations[1].outcome, 'exception');
});

test('known static/control/other-worker events stay excluded while ambiguous native API records and truncation stay blocking', () => {
  const capture = createInvocationCapture({ worker });
  const staticRequest = invocation('gateway', { logs: [] }); staticRequest.event.request.url = 'https://example.invalid/assets/logo.png?private-query'; capture.add(staticRequest);
  capture.add(invocation('gateway', { logs: [], eventType: 'scheduled', event: { cron: '* * * * *' } }));
  capture.add(invocation('gateway', { logs: [], scriptName: 'other-worker' }));
  const ambiguous = invocation('gateway', { cpuTime: 13, truncated: true }); ambiguous.logs.push(...invocation('object').logs); capture.add(ambiguous);
  const invalid = invocation('object'); invalid.logs[0].message = [JSON.stringify({ event: 'household-api-request', traceId: 'untrusted-value' })]; capture.add(invalid);
  const result = capture.snapshot(); assert.equal(result.diagnostics.ignoredRecords, 3); assert.equal(result.diagnostics.ambiguousMarkers, 2);
  assert.equal(result.unmarkedInvocations.length, 2); assert.equal(result.unmarkedInvocations[0].cpuTime, 13); assert.equal(result.unmarkedInvocations[0].truncated, true);
  assert.equal(result.diagnostics.truncatedInvocations, 1); assert.equal(result.unmarkedInvocations[1].reason, 'invalid-request-marker');
});

test('unmarked retention is bounded and dropped native records remain explicit failures', () => {
  const capture = createInvocationCapture({ worker, maxEvents: 1 }), raw = invocation('gateway', { logs: [] });
  capture.add(raw); capture.add(raw); const result = capture.snapshot();
  assert.equal(result.unmarkedInvocations.length, 1); assert.equal(result.diagnostics.unmarkedApiInvocations, 2); assert.equal(result.diagnostics.droppedRecords, 1);
  result.unmarkedInvocations[0].cpuTime = 0; assert.equal(capture.snapshot().unmarkedInvocations[0].cpuTime, 1);
});

test('CLI accepts only a bounded staging capture with explicit output and optional artifact manifest', () => {
  assert.deepEqual(parseCaptureArguments(['--output', '.private/cpu.json']), { seconds: 600, output: '.private/cpu.json' });
  assert.deepEqual(parseCaptureArguments(['--seconds', '30', '--output', '.private/cpu.json', '--artifacts', '.private/versions.json']), { seconds: 30, output: '.private/cpu.json', artifacts: '.private/versions.json' });
  assert.deepEqual(parseCaptureArguments(['--billing-v3','--output','.private/cpu.json']),{seconds:600,billingV3:true,output:'.private/cpu.json'});
  assert.throws(()=>parseCaptureArguments(['--billing-v3','--billing-v3','--output','.private/cpu.json']));
  for (const args of [[], ['--output', 'x', '--seconds', '601'], ['--output', 'x', '--seconds', '0'], ['--output', 'x', '--seconds', '1.5'], ['--output', 'x', '--config', 'production'], ['--output', 'x', '--output', 'y']]) assert.throws(() => parseCaptureArguments(args));
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cpu capture spaces '));
  const production = JSON.parse(readFileSync(new URL('../wrangler.billing-v3-production.jsonc', import.meta.url), 'utf8'));
  const staging = JSON.parse(readFileSync(new URL('../wrangler.billing-v3-staging.jsonc', import.meta.url), 'utf8'));
  writeFileSync(join(root, 'wrangler.billing-v3-production.jsonc'), JSON.stringify(production));
  writeFileSync(join(root, 'wrangler.billing-v3-staging.jsonc'), JSON.stringify(staging));
  mkdirSync(join(root, '.private/firebase'), { recursive: true });
  writeFileSync(join(root, '.private/firebase/firebase-staging.json'), JSON.stringify({ projectId: 'coliving-auth-staging', apiKey: 'synthetic-public-api-key', appId: '1:123:web:abc', authDomain: 'coliving-auth-staging.firebaseapp.com', appOrigin: staging.vars.APP_ORIGIN }));
  mkdirSync(join(root, 'node_modules/wrangler/wrangler-dist'), { recursive: true }); writeFileSync(join(root, 'node_modules/wrangler/wrangler-dist/cli.js'), '');
  return { root, cleanup() { assert.ok(root.startsWith(resolve(tmpdir()) + sep)); rmSync(root, { recursive: true, force: true }); } };
}

test('runner uses fixed local tooling, disables raw disk logs, saves privately and never overwrites evidence', async () => {
  const setup = fixture(), logs = [], input = new PassThrough();
  try {
    let spawnCount = 0;
    const spawnChild = (command, args, options) => {
      spawnCount++; assert.equal(command, process.execPath); assert.equal(options.shell, false); assert.equal(options.windowsHide, true);
      assert.deepEqual(args, [join(setup.root, 'node_modules/wrangler/wrangler-dist/cli.js'), 'tail', '--config', join(setup.root, 'wrangler.billing-v3-staging.jsonc'), '--format', 'json']);
      assert.equal(options.env.WRANGLER_WRITE_LOGS, 'false'); assert.equal(options.env.WRANGLER_LOG_SANITIZE, 'true');
      assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.kill = () => { queueMicrotask(() => child.emit('close', null)); return true; };
      queueMicrotask(() => { child.stdout.write(JSON.stringify(invocation(), null, 4)); child.stdout.write(JSON.stringify(invocation('gateway', { logs: [], cpuTime: 13 }))); child.stderr.write('private-auth-error'); input.write('stop\n'); });
      return child;
    };
    const options = { root: setup.root, output: '.private/nested spaces/cpu.json', seconds: 30, spawnChild, stdin: input, env: {}, log: value => logs.push(value) };
    assert.equal((await captureCloudCpu(options)).exitCode, 0);
    const saved = JSON.parse(readFileSync(join(setup.root, options.output), 'utf8'));
    assert.equal(saved.events.length, 1); assert.equal(saved.capture.stopReason, 'manual'); assert.equal(saved.deploymentId, version);
    assert.equal(saved.apiVersion, 3, 'the default capture is the current API without requiring an alias');
    assert.equal(saved.unmarkedInvocations.length, 1); assert.equal(saved.unmarkedInvocations[0].cpuTime, 13); assert.equal(saved.capture.unmarkedApiInvocations, 1);
    assert.ok(saved.capture.stderrBytes > 0); assert.doesNotMatch(JSON.stringify(saved) + logs.join('\n'), /private-auth-error|never-retain|private-financial/);
    await assert.rejects(captureCloudCpu(options), /Existing evidence was not overwritten/); assert.equal(spawnCount, 1);
    await assert.rejects(captureCloudCpu({ ...options, output: '../outside.json' }), /inside this repository/); assert.equal(spawnCount, 1);
    await assert.rejects(captureCloudCpu({ ...options, billingV3: false }), /Only current v3/); assert.equal(spawnCount, 1);
  } finally { input.destroy(); setup.cleanup(); }
});

test('tail errors finalize a sanitized diagnostic file without exposing subprocess errors', async () => {
  const setup = fixture(), logs = [];
  try {
    const spawnChild = () => {
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => true;
      queueMicrotask(() => child.emit('error', new Error('Bearer private-token'))); return child;
    };
    const result = await captureCloudCpu({ root: setup.root, output: '.private/error.json', spawnChild, stdin: null, env: {}, log: value => logs.push(value) });
    assert.equal(result.exitCode, 1); const saved = readFileSync(join(setup.root, '.private/error.json'), 'utf8');
    assert.doesNotMatch(saved + logs.join('\n'), /private-token|Bearer/); assert.equal(JSON.parse(saved).capture.stopReason, 'child-error');
  } finally { setup.cleanup(); }
});

test('v3 tail joins command, D1 and optional auth stages without retaining secrets or replacing native timings',()=>{
  const capture=createInvocationCapture({worker}), gateway=invocation(), object=invocation('object');
  for(const raw of [gateway,object]) raw.logs[0].message=[JSON.stringify({event:'household-api-request',kind:raw.entrypoint==='HouseholdApi'?'object':'gateway',activationId,cold:false,traceId,path:'/api/v3/commands',method:'POST'})];
  object.logs.push({message:[JSON.stringify(command('recordTransfer')),
    JSON.stringify({event:'billing-v3-storage',traceId,statements:7,rowsRead:25,rowsWritten:4,metadataComplete:true,sql:'private-sql'}),
    JSON.stringify({event:'household-api-auth-stage',traceId,stage:'firebase-account-lookup',wallTimeMs:24,outcome:'ok',token:'private-token'})]});
  capture.add(gateway);capture.add(object);const result=capture.snapshot();
  assert.ok(result.events.every(row=>row.action==='recordTransfer'));
  assert.deepEqual(result.events[1].d1,{statements:7,rowsRead:25,rowsWritten:4,metadataComplete:true});
  assert.deepEqual(result.events[1].authStages,[{stage:'firebase-account-lookup',wallTimeMs:24,outcome:'ok'}]);
  assert.equal(result.events[0].authStages,undefined);assert.equal(result.events[1].cpuTime,1);
  assert.doesNotMatch(JSON.stringify(result),/private-sql|private-token/);
  object.logs.push({message:[JSON.stringify({event:'billing-v3-storage',traceId,statements:8,rowsRead:25,rowsWritten:4,metadataComplete:true})]});
  const conflict=createInvocationCapture({worker});conflict.add(object);
  assert.equal(conflict.snapshot().events[0].d1,undefined);assert.equal(conflict.snapshot().diagnostics.conflictingStorage,1);
});

test('v3 read-only POST preview is a read and auth wall time cannot fill absent CPU',()=>{
  const raw=invocation('object');delete raw.cpuTime;
  raw.logs[0].message=[JSON.stringify({event:'household-api-request',kind:'object',activationId,cold:false,traceId,path:'/api/v3/preview',method:'POST'})];
  raw.logs.push({message:[JSON.stringify({event:'household-api-auth-stage',traceId,stage:'firebase-account-lookup',wallTimeMs:20,outcome:'ok'})]});
  const capture=createInvocationCapture({worker});capture.add(raw);const result=capture.snapshot().events[0];
  assert.equal(result.action,'read');assert.equal(result.cpuTime,null);assert.equal(result.wallTime,80);
});

test('startup capture preserves allowlisted page cost tags and discards request and storage secrets',()=>{
  const raw=invocation('object');
  raw.logs[0].message=[JSON.stringify({event:'household-api-request',kind:'object',activationId,cold:false,traceId,path:'/api/v3/startup',method:'GET'})];
  raw.logs.push({message:[JSON.stringify({event:'billing-v3-storage',traceId,statements:15,rowsRead:25,rowsWritten:0,metadataComplete:true,
    startupSection:'home',startupPeriodMonthMax:2,memberId:'private-member',month:'private-month',sql:'private-sql'})]});
  const capture=createInvocationCapture({worker});capture.add(raw);const result=capture.snapshot().events[0];
  assert.equal(result.path,'/api/v3/startup');assert.equal(result.action,'read');
  assert.deepEqual(result.d1,{statements:15,rowsRead:25,rowsWritten:0,metadataComplete:true,startupSection:'home',startupPeriodMonthMax:2});
  assert.doesNotMatch(JSON.stringify(result),/private-member|private-month|private-sql|never-retain/);
});

test('explicit v3 capture uses only its pinned isolated target and private Firebase config',async()=>{
  const setup=fixture(),input=new PassThrough();let spawned=0;
  try {
    const production=JSON.parse(readFileSync(join(setup.root,'wrangler.billing-v3-production.jsonc'),'utf8'));
    production.account_id='c9d3f72f5fb5c3a9a49c36259bfb50ae';
    writeFileSync(join(setup.root,'wrangler.billing-v3-production.jsonc'),JSON.stringify(production));
    const staging=structuredClone(production);staging.name='coliving-calculator-v3-staging';
    Object.assign(staging.vars,{APP_ENV:'staging',AUTH_PROVIDER:'firebase',BILLING_MODEL:'v3',FIREBASE_PROJECT_ID:'coliving-auth-staging',APP_ORIGIN:'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev'});
    staging.d1_databases=[{binding:'DB',migrations_dir:'database/billing-v3',database_name:'coliving-calculator-billing-v3-staging',database_id:'a715fda2-e2a5-4f2e-aa7b-ceeb8a9e1ebc'}];
    writeFileSync(join(setup.root,'wrangler.billing-v3-staging.jsonc'),JSON.stringify(staging));
    mkdirSync(join(setup.root,'.private/firebase'),{recursive:true});
    writeFileSync(join(setup.root,'.private/firebase/firebase-staging.json'),JSON.stringify({projectId:'coliving-auth-staging',apiKey:'private-synthetic-firebase-key',appId:'1:123:web:abc',authDomain:'coliving-auth-staging.firebaseapp.com',appOrigin:staging.vars.APP_ORIGIN}));
    const spawnChild=(_,args)=>{
      spawned++;assert.equal(args[3],join(setup.root,'wrangler.billing-v3-staging.jsonc'));
      const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();
      child.kill=()=>{queueMicrotask(()=>child.emit('close',null));return true;};
      queueMicrotask(()=>{child.stdout.write(JSON.stringify(invocation('gateway',{scriptName:staging.name})));input.write('stop\n');});return child;
    };
    const options={root:setup.root,output:'.private/v3.json',billingV3:true,spawnChild,stdin:input,env:{},log(){}};
    assert.equal((await captureCloudCpu(options)).exitCode,0);
    const saved=readFileSync(join(setup.root,'.private/v3.json'),'utf8');
    assert.equal(JSON.parse(saved).apiVersion,3);assert.equal(JSON.parse(saved).worker,staging.name);
    assert.doesNotMatch(saved,/private-synthetic/);
    staging.d1_databases[0].database_id=production.d1_databases[0].database_id;
    writeFileSync(join(setup.root,'wrangler.billing-v3-staging.jsonc'),JSON.stringify(staging));
    await assert.rejects(captureCloudCpu({...options,output:'.private/rejected.json'}),/pinned isolated/);
    assert.equal(spawned,1);
  } finally {input.destroy();setup.cleanup();}
});
