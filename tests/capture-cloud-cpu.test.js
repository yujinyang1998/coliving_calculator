import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, sep } from 'node:path';
import { captureCloudCpu, createInvocationCapture, createJsonObjectStream, parseCaptureArguments } from '../tools/verification/capture-cloud-cpu.js';

const worker = 'coliving-calculator-staging';
const traceId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', activationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const version = '33333333-4444-4444-8444-555555555555';
const command = action => ({ event: 'household-api-action', traceId, action });
function invocation(kind = 'gateway', extra = {}) {
  return { scriptName: worker, scriptVersion: { id: version }, requestId: 'abcdef0123456789', eventTimestamp: 1792816200000, outcome: 'ok',
    cpuTime: 1, wallTime: 80, executionModel: kind === 'gateway' ? 'stateless' : 'stateful', entrypoint: kind === 'gateway' ? 'default' : 'HouseholdApi',
    event: { request: { url: 'https://private.invalid/api/commands?secret=never-retain', headers: { Authorization: 'Bearer never-retain', Cookie: 'private-cookie' }, body: 'private-financial-data' }, response: { status: 200 } },
    logs: [{ message: [JSON.stringify({ event: 'household-api-request', kind, activationId, cold: false, traceId, path: '/api/commands', method: 'POST' })] }],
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
    object.logs.push({ message: [JSON.stringify(command('submitReimbursement'))] });
    (reverse ? [object, gateway] : [gateway, object]).forEach(value => capture.add(value));
    const result = capture.snapshot();
    assert.equal(result.events.length, 2); assert.ok(result.events.every(value => value.action === 'submitReimbursement'));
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
  raw.logs.push({ message: [JSON.stringify(command('private-action')), JSON.stringify({ ...command('recordPayment'), traceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' })] });
  capture.add(raw); assert.equal(capture.snapshot().events[0].action, null);
  capture.add(invocation('gateway', { scriptName: 'other-worker' }));
  capture.add(invocation('gateway', { executionModel: 'stateful' }));
  const ambiguous = invocation(); ambiguous.logs.push(...invocation('object').logs); capture.add(ambiguous);
  assert.equal(capture.snapshot().events.length, 1); assert.equal(capture.diagnostics.ambiguousMarkers, 2);
});

test('trace identity fallback is labelled and conflicting actions remain unresolved', () => {
  const capture = createInvocationCapture({ worker }), raw = invocation('object'); delete raw.requestId;
  raw.logs.push({ message: [JSON.stringify(command('submitReimbursement')), JSON.stringify(command('recordPayment'))] });
  capture.add(raw); const result = capture.snapshot();
  assert.equal(result.events[0].idSource, 'trace-correlation'); assert.equal(result.events[0].id, `trace-${traceId}`);
  assert.equal(result.events[0].action, null); assert.equal(result.diagnostics.conflictingActions, 1);
});

test('sample cap is bounded and exact GET route markers classify reads without parsing URLs', () => {
  const capture = createInvocationCapture({ worker, maxEvents: 1 }), raw = invocation();
  raw.logs = [{ message: [JSON.stringify({ event: 'household-api-request', kind: 'gateway', activationId, cold: true, traceId, path: '/api/session', method: 'GET' })] }];
  capture.add(raw); capture.add(raw);
  assert.equal(capture.snapshot().events[0].action, 'read'); assert.equal(capture.snapshot().events[0].phase, 'cold');
  assert.equal(capture.diagnostics.droppedRecords, 1);
});

test('CLI accepts only a bounded staging capture with explicit output and optional artifact manifest', () => {
  assert.deepEqual(parseCaptureArguments(['--output', '.private/cpu.json']), { seconds: 600, output: '.private/cpu.json' });
  assert.deepEqual(parseCaptureArguments(['--seconds', '30', '--output', '.private/cpu.json', '--artifacts', '.private/versions.json']), { seconds: 30, output: '.private/cpu.json', artifacts: '.private/versions.json' });
  for (const args of [[], ['--output', 'x', '--seconds', '601'], ['--output', 'x', '--seconds', '0'], ['--output', 'x', '--seconds', '1.5'], ['--output', 'x', '--config', 'production'], ['--output', 'x', '--output', 'y']]) assert.throws(() => parseCaptureArguments(args));
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cpu capture spaces '));
  const production = { account_id: 'a'.repeat(32), name: 'coliving-calculator', main: 'apps/api/worker.js', workers_dev: true, preview_urls: false,
    vars: { APP_ORIGIN: 'https://coliving-calculator.yujinyang1998.workers.dev', ACCESS_ISSUER: 'https://test.cloudflareaccess.com', ACCESS_AUD: 'b'.repeat(64) },
    assets: { directory: 'apps/client/dist/build/h5', binding: 'ASSETS', not_found_handling: 'single-page-application', run_worker_first: ['/api', '/api/*'] },
    durable_objects: { bindings: [{ name: 'HOUSEHOLD_API', class_name: 'HouseholdApi' }] }, migrations: [{ tag: 'household-api-v1', new_sqlite_classes: ['HouseholdApi'] }],
    d1_databases: [{ binding: 'DB', database_name: 'production-database', database_id: '11111111-2222-3333-4444-555555555555' }] };
  const staging = structuredClone(production); staging.name = worker; staging.vars.APP_ENV = 'staging'; staging.vars.ACCESS_AUD = 'c'.repeat(64);
  staging.vars.APP_ORIGIN = 'https://coliving-calculator-staging.yujinyang1998.workers.dev';
  staging.d1_databases = [{ binding: 'DB', database_name: 'staging-database', database_id: '22222222-3333-4444-5555-666666666666' }];
  writeFileSync(join(root, 'wrangler.jsonc'), JSON.stringify(production)); writeFileSync(join(root, 'wrangler.staging.jsonc'), JSON.stringify(staging));
  mkdirSync(join(root, 'node_modules/wrangler/wrangler-dist'), { recursive: true }); writeFileSync(join(root, 'node_modules/wrangler/wrangler-dist/cli.js'), '');
  return { root, cleanup() { assert.ok(root.startsWith(resolve(tmpdir()) + sep)); rmSync(root, { recursive: true, force: true }); } };
}

test('runner uses fixed local tooling, disables raw disk logs, saves privately and never overwrites evidence', async () => {
  const setup = fixture(), logs = [], input = new PassThrough();
  try {
    let spawnCount = 0;
    const spawnChild = (command, args, options) => {
      spawnCount++; assert.equal(command, process.execPath); assert.equal(options.shell, false); assert.equal(options.windowsHide, true);
      assert.deepEqual(args, [join(setup.root, 'node_modules/wrangler/wrangler-dist/cli.js'), 'tail', '--config', join(setup.root, 'wrangler.staging.jsonc'), '--format', 'json']);
      assert.equal(options.env.WRANGLER_WRITE_LOGS, 'false'); assert.equal(options.env.WRANGLER_LOG_SANITIZE, 'true');
      assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
      const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
      child.kill = () => { queueMicrotask(() => child.emit('close', null)); return true; };
      queueMicrotask(() => { child.stdout.write(JSON.stringify(invocation(), null, 4)); child.stderr.write('private-auth-error'); input.write('stop\n'); });
      return child;
    };
    const options = { root: setup.root, output: '.private/nested spaces/cpu.json', seconds: 30, spawnChild, stdin: input, env: {}, log: value => logs.push(value) };
    assert.equal((await captureCloudCpu(options)).exitCode, 0);
    const saved = JSON.parse(readFileSync(join(setup.root, options.output), 'utf8'));
    assert.equal(saved.events.length, 1); assert.equal(saved.capture.stopReason, 'manual'); assert.equal(saved.deploymentId, version);
    assert.ok(saved.capture.stderrBytes > 0); assert.doesNotMatch(JSON.stringify(saved) + logs.join('\n'), /private-auth-error|never-retain|private-financial/);
    await assert.rejects(captureCloudCpu(options), /Existing evidence was not overwritten/); assert.equal(spawnCount, 1);
    await assert.rejects(captureCloudCpu({ ...options, output: '../outside.json' }), /inside this repository/); assert.equal(spawnCount, 1);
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
