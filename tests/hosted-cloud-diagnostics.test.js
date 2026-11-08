import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import WebSocket from 'ws';
import { startHostedCloudDiagnostics, readHostedDiagnosticTarget, readHostedObservabilityToken } from '../tools/verification/hosted-cloud-diagnostics.js';
import { createInvocationCapture, diagnosticCorrelation } from '../tools/verification/capture-cloud-cpu.js';
import { runSupervisedChild } from '../tools/verification/hosted-runtime.js';

const trace = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', activation = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const other = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', version = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const token = 'private-cloudflare-token-never-save';
const raw = (worker, id, status = 401, path = '/api/v3/session') => ({ scriptName: worker, scriptVersion: { id: version }, requestId: 'abcd0123456789ef',
  eventTimestamp: Date.now(), outcome: 'ok', cpuTime: 1, wallTime: 12, executionModel: 'stateless', entrypoint: 'default',
  event: { request: { url: 'https://private.invalid' + path + '?private-query', method: 'GET', headers: {
    'X-Coliving-Diagnostic-ID': id, 'cf-ray': 'abcd0123456789ef-SIN', Authorization: 'Bearer private-identity', cookie: 'private-cookie',
  } }, response: { status } }, logs: [{ message: [JSON.stringify({ event: 'household-api-request', kind: 'gateway', activationId: activation,
    cold: false, traceId: trace, path, method: 'GET' })] }], exceptions: [{ message: 'private-exception' }] });

class Socket extends EventEmitter {
  readyState = 0;
  send(value, options, done) { assert.deepEqual(JSON.parse(value), { debug: false }); assert.deepEqual(options,{binary:false,compress:false,mask:false,fin:true}); done(); }
  ping(value) { this.emit('pong', value); }
  close(code) { this.lastCloseCode = code; this.readyState = 3; queueMicrotask(() => this.emit('close', 1000)); }
  terminate() { this.terminated = true; this.readyState = 3; queueMicrotask(() => this.emit('close', 1006)); }
}
function fixture(t, environment = 'staging') {
  const root = mkdtempSync(join(tmpdir(), 'cloud-diagnostics-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const config of ['wrangler.billing-v3-staging.jsonc', 'wrangler.billing-v3-production.jsonc']) writeFileSync(join(root, config), readFileSync(new URL('../' + config, import.meta.url)));
  const f = { root, environment, calls: [], sockets: [], drains: [], probeStatus: 401, echo: true };
  f.target = readHostedDiagnosticTarget(root, environment);
  f.options = { root, env: {}, target: environment, output: '.private/cloud.json', log() {} };
  f.dependencies = {
    getToken: async () => { f.calls.push('token'); return token; },
    socketFactory(url, protocol, options) {
      assert.equal(protocol, 'trace-v1'); assert.equal(options.maxPayload, 1024 * 1024);
      assert.equal(options.perMessageDeflate, false); assert(!JSON.stringify(options).includes(token));
      f.calls.push('socket'); const socket = new Socket(); f.sockets.push(socket);
      queueMicrotask(() => { socket.readyState = 1; socket.emit('open'); }); return socket;
    },
    async fetcher(url, options) {
      assert.equal(options.redirect, 'error'); f.calls.push(options.method);
      if (url.startsWith('https://api.cloudflare.com/')) {
        assert.equal(options.headers.Authorization, 'Bearer ' + token);
        if (options.method === 'POST') return Response.json({ success: true, result: { id: 'a'.repeat(32), expires_at: new Date(Date.now() + 600000).toISOString(), url: 'wss://private-tail.invalid/session?private-secret' } });
        return Response.json({ success: !f.deleteFails, result: {} });
      }
      assert.equal(url, f.target.origin + '/api/v3/session'); assert.equal(options.method, 'GET');
      assert.equal(options.headers.has('authorization'), false);
      f.probeId = options.headers.get('X-Coliving-Diagnostic-ID'); assert.match(f.probeId, /^[a-f\d-]{36}$/);
      if (f.echo) queueMicrotask(() => f.sockets[0].emit('message', Buffer.from(JSON.stringify(raw(f.target.worker, f.probeId)))));
      return Response.json({ code: 'AUTH' }, { status: f.probeStatus, headers: { 'X-Coliving-Trace': trace } });
    },
    wait: async milliseconds => { f.drains.push(milliseconds); await f.onDrain?.(); },
    attachmentMs: 0, readinessMs: 1000, operationMs: 100, confirmationMs: 25, closeMs: 25, pingMs: 10000,
  };
  f.start = () => f.handle = startHostedCloudDiagnostics(f.options, f.dependencies);
  f.saved = () => readFileSync(join(root, f.options.output), 'utf8');
  return f;
}

test('native correlation retains only registered UUIDs and safe Ray IDs, including unmarked failures', () => {
  const capture = createInvocationCapture({ worker: 'pinned-worker', diagnosticIds: new Set([other]) });
  const value = raw('pinned-worker', other); capture.add(value);
  const unmarked = structuredClone(value); unmarked.logs = []; unmarked.outcome = 'canceled'; capture.add(unmarked);
  capture.add(raw('pinned-worker', trace));
  const snapshot = capture.snapshot();
  assert.equal(snapshot.events.length, 1); assert.equal(snapshot.unmarkedInvocations.length, 1);
  for (const event of [...snapshot.events, ...snapshot.unmarkedInvocations]) {
    assert.equal(event.diagnosticId, other); assert.equal(event.cfRay, 'abcd0123456789ef-SIN');
  }
  assert.doesNotMatch(JSON.stringify(snapshot), /private-|Authorization|headers|cookie/);
  value.event.request.headers['x-coliving-diagnostic-id'] = other;
  assert.equal(diagnosticCorrelation(value).diagnosticId, null, 'duplicate case variants cannot choose a nonce');
  value.event.request.headers['cf-ray'] = 'private-value'; assert.equal(diagnosticCorrelation(value).cfRay, null);
});

test('strict readiness is lazy, uses one anonymous nonce probe, and validates both pinned targets', async t => {
  for (const environment of ['staging', 'production']) await t.test(environment, async t => {
    const f = fixture(t, environment), handle = f.start();
    assert.deepEqual(f.calls, []); assert.equal(handle.snapshot().ready, false);
    await handle.ready(); await handle.ready();
    assert.deepEqual(f.calls, ['token', 'POST', 'socket', 'GET']); assert.equal(handle.snapshot().ready, true);
    const first = handle.finalize(), second = handle.finalize(); assert.equal(first, second);
    const result = await first;
    assert.equal(result.exitCode, 0); assert.equal(result.report.complete, true); assert.equal(result.evidenceFinalized, true);
    assert.deepEqual(f.drains, [5000]); assert.deepEqual(f.calls, ['token', 'POST', 'socket', 'GET', 'DELETE']);
    assert.equal(f.sockets[0].lastCloseCode, undefined);
    assert.equal(f.sockets[0].terminated, true);
    assert.equal(result.report.shutdownMode, 'verified-provider-stop');
    assert.equal(result.report.drainComplete, true);
    assert.equal(result.report.attachmentWaitMs, 0);
    assert.equal(result.report.tailIdentitySha256, createHash('sha256').update('a'.repeat(32)).digest('hex'));
    assert(!f.saved().includes('a'.repeat(32)), 'the provider session ID stays in memory');
    assert.deepEqual(result.report.nativeCoverage, { registered: 1, matched: 1, missing: 0 });
    assert.equal(result.report.transport.find(event => event.stage === 'socket-closed').closeCode, 1006);
    assert.equal(statSync(join(f.root, f.options.output)).mode & 0o777, 0o600);
    assert.doesNotMatch(f.saved(), /private-|Bearer|Authorization|https:|wss:|headers|cookie/);
    assert.throws(() => f.start(), /EEXIST/);
  });
});

test('configured tails finish propagation before the single readiness probe', async t => {
  const f = fixture(t); let releaseAttachment;
  f.dependencies.attachmentMs = 12000;
  f.dependencies.attachWait = (milliseconds, _value, { signal }) => {
    assert.equal(milliseconds, 12000); assert.equal(signal.aborted, false);
    assert.deepEqual(f.calls, ['token', 'POST', 'socket']);
    assert(f.handle.snapshot().connection.some(row => row.state === 'configured'));
    return new Promise(done => { releaseAttachment = done; });
  };
  const handle = f.start(), readiness = handle.ready();
  while (!releaseAttachment) await pause(1);
  assert.equal(handle.snapshot().ready, false); assert.equal(handle.snapshot().requestsRegistered, 0);
  assert.equal(f.calls.includes('GET'), false); releaseAttachment(); await readiness;
  const result = await handle.finalize(); assert.equal(result.exitCode, 0);
  assert.equal(result.report.attachmentWaitMs, 12000); assert.equal(f.calls.filter(value => value === 'GET').length, 1);
  assert.deepEqual(f.drains, [5000]);
  const states = result.report.connection.map(row => row.state);
  assert(states.indexOf('configured') < states.indexOf('propagating'));
  assert(states.indexOf('propagated') < states.indexOf('ready'));
});

test('every received tail frame has a private bounded disposition even without a registered nonce', async t => {
  const f = fixture(t), handle = f.start(); await handle.ready();
  f.sockets[0].emit('message', Buffer.from(JSON.stringify(raw(f.target.worker, other))));
  const missing = raw(f.target.worker, other); delete missing.event.request.headers['X-Coliving-Diagnostic-ID'];
  f.sockets[0].emit('message', Buffer.from(JSON.stringify(missing)));
  const result = await handle.finalize(), ingress = result.report.ingress;
  assert.equal(ingress.frames, 3); assert(ingress.bytes > 0);
  assert.equal(ingress.registered, 1); assert.equal(ingress.unregistered, 1); assert.equal(ingress.missingNonce, 1);
  assert.equal(ingress.acceptedNative, 1); assert.equal(ingress.ignored, 2);
  assert(Number.isFinite(Date.parse(ingress.firstReceivedAt))); assert(Number.isFinite(Date.parse(ingress.lastReceivedAt)));
  assert.doesNotMatch(f.saved(), /private-|Authorization|headers|cookie/);
});

test('persisted native proof recovers a silent live miss with explicit provenance and unchanged cleanup', async t => {
  const f = fixture(t); f.options.reconcilePersisted = true;
  f.dependencies.checkPersistedAccess = async () => ({ authorized: true });
  let queries = 0;
  f.dependencies.readPersistedProof = async ({ request, expectedDeploymentId }) => {
    queries++; assert.equal(request.id, other); assert.equal(expectedDeploymentId, version);
    const capture = createInvocationCapture({ worker: f.target.worker });
    const event = capture.add(raw(f.target.worker, other, 200, '/api/v3/startup'));
    return { event: { ...event, source: 'persisted-native', nonceObserved: false }, provenance: { traceMatched: true, rayMatched: true } };
  };
  const handle = f.start(); await handle.ready(); handle.registerRequest({ id: other, target: 'staging' });
  assert.deepEqual(handle.missingRequestIds(), [other]);
  await handle.reconcile(new Map([[other, { id: other, target: 'staging', complete: true }]]));
  await handle.reconcile(new Map()); assert.equal(queries, 1, 'a resolved request is not queried again');
  const result = await handle.finalize();
  assert.equal(result.exitCode, 0); assert.equal(result.evidenceFinalized, true);
  assert.deepEqual(result.report.liveTailCoverage, { registered: 2, matched: 1, missing: 1 });
  assert.deepEqual(result.report.nativeCoverage, { registered: 2, matched: 2, missing: 0 });
  assert.equal(result.report.persistedNative.events[0].source, 'persisted-native');
  assert.equal(result.report.persistedNative.events[0].nonceObserved, false);
  assert.equal(result.report.reconciliation.recovered, 1);
  assert.deepEqual(f.drains, [5000]); assert.equal(result.report.shutdownMode, 'verified-provider-stop');
});

test('persisted permission failure prevents readiness and retains the primary failure through cleanup', async t => {
  const f = fixture(t); f.options.reconcilePersisted = true;
  f.dependencies.checkPersistedAccess = async () => { throw Object.assign(Error('private-denial'), { code: 'HOSTED_PERSISTED_ACCESS_UNAVAILABLE' }); };
  const handle = f.start(); await assert.rejects(handle.ready(), { code: 'HOSTED_PERSISTED_ACCESS_UNAVAILABLE' });
  const result = await handle.finalize(); assert.equal(result.exitCode, 1); assert.equal(result.report.ready, false);
  assert.equal(result.report.failureCode, 'HOSTED_PERSISTED_ACCESS_UNAVAILABLE'); assert.doesNotMatch(f.saved(), /private-denial/);
});

test('a separate private observability token stays in memory and out of evidence', async t => {
  const f = fixture(t), path = join(f.root, 'private-token'), secret = 'private-observability-token-sentinel';
  writeFileSync(path, secret + '\n', { mode: 0o600 }); f.options.env.COLIVING_HOSTED_OBSERVABILITY_TOKEN_FILE = path;
  f.options.reconcilePersisted = true;
  f.dependencies.checkPersistedAccess = async ({ token }) => { assert.equal(token, secret); return { authorized: true }; };
  const handle = f.start(); await handle.ready(); assert.equal((await handle.finalize()).exitCode, 0);
  assert(!f.saved().includes(secret)); assert(!f.saved().includes(path));
  if (process.platform !== 'win32') {
    chmodSync(path, 0o644);
    assert.throws(() => readHostedObservabilityToken(f.options.env, token), { code: 'HOSTED_PERSISTED_AUTH_UNAVAILABLE' });
  }
  assert.equal(readHostedObservabilityToken({}, token), token);
  assert.throws(() => readHostedObservabilityToken({ COLIVING_HOSTED_OBSERVABILITY_TOKEN_FILE: path + '-missing' }, token), { code: 'HOSTED_PERSISTED_AUTH_UNAVAILABLE' });
});

test('a late conflicting native frame during the drain cannot coexist with passing persisted proof', async t => {
  for (const kind of ['gateway', 'object']) await t.test(kind, async t => {
  const f = fixture(t); f.options.reconcilePersisted = true;
  f.dependencies.checkPersistedAccess = async () => ({ authorized: true });
  const capture = createInvocationCapture({ worker: f.target.worker });
  const event = capture.add(raw(f.target.worker, other, 200, '/api/v3/startup'));
  f.dependencies.readPersistedProof = async () => ({ event: { ...event, source: 'persisted-native', nonceObserved: false }, provenance: {} });
  const handle = f.start(); await handle.ready(); handle.registerRequest({ id: other, target: 'staging' });
  await handle.reconcile(new Map([[other, { complete: true, target: 'staging' }]]));
  f.onDrain = () => {
    const conflicting = raw(f.target.worker, other, 200, '/api/v3/startup');
    if (kind === 'object') { conflicting.executionModel = 'durableObject'; conflicting.entrypoint = 'HouseholdApi'; }
    conflicting.logs[0].message = [JSON.stringify({ event: 'household-api-request', kind, activationId: activation,
      cold: false, traceId: version, method: 'GET', path: '/api/v3/startup' })];
    f.sockets[0].emit('message', Buffer.from(JSON.stringify(conflicting)));
  };
  const result = await handle.finalize(); assert.equal(result.exitCode, 1); assert.equal(result.report.failureCode, 'HOSTED_PERSISTED_CONFLICT');
  });
});

test('unknown live fields remain unknown when complete persisted proof supplies the missing metadata', async t => {
  const f = fixture(t); f.options.reconcilePersisted = true;
  f.dependencies.checkPersistedAccess = async () => ({ authorized: true });
  const capture = createInvocationCapture({ worker: f.target.worker });
  const event = capture.add(raw(f.target.worker, other, 200, '/api/v3/startup'));
  f.dependencies.readPersistedProof = async () => ({ event: { ...event, source: 'persisted-native', nonceObserved: false }, provenance: {} });
  const handle = f.start(); await handle.ready(); handle.registerRequest({ id: other, target: 'staging' });
  const partial = raw(f.target.worker, other, 200, '/api/v3/startup');
  delete partial.scriptVersion; delete partial.cpuTime; delete partial.event.response.status;
  f.sockets[0].emit('message', Buffer.from(JSON.stringify(partial)));
  await handle.reconcile(new Map([[other, { complete: true, target: 'staging' }]]));
  assert.equal((await handle.finalize()).exitCode, 0);
});

test('persisted reconciliation cannot erase stream gaps or query missing client metadata', async t => {
  for (const reason of ['gap', 'client']) await t.test(reason, async t => {
    const f = fixture(t); f.options.reconcilePersisted = true; let queries = 0;
    f.dependencies.checkPersistedAccess = async () => ({ authorized: true });
    f.dependencies.readPersistedProof = async () => { queries++; assert.fail('No query permitted'); };
    const handle = f.start(); await handle.ready(); handle.registerRequest({ id: other, target: 'staging' });
    if (reason === 'gap') f.sockets[0].emit('message', Buffer.from(JSON.stringify({ event: { type: 'overload' } })));
    await assert.rejects(handle.reconcile(new Map())); assert.equal(queries, 0);
    const result = await handle.finalize(); assert.equal(result.exitCode, 1);
    assert.equal(result.report.failureCode, reason === 'gap' ? 'HOSTED_CLOUD_STREAM_GAP' : 'HOSTED_PERSISTED_CLIENT_INCOMPLETE');
  });
});

test('canceling tail propagation prevents the probe and preserves bounded owned cleanup', async t => {
  const f = fixture(t), controller = new AbortController(); let attaching = false;
  f.options.signal = controller.signal; f.dependencies.attachmentMs = 12000;
  f.dependencies.attachWait = (milliseconds, value, options) => { attaching = true; return pause(milliseconds, value, options); };
  const handle = f.start(), readiness = handle.ready(); readiness.catch(() => {});
  while (!attaching) await pause(1);
  controller.abort(Object.assign(Error('private-propagation-cancel'), { code: 'HOSTED_CANCELLED' }));
  await assert.rejects(readiness); const result = await handle.finalize({ failed: true });
  assert.equal(result.exitCode, 1); assert.equal(result.report.ready, false); assert.equal(result.report.remoteCleanup, 'deleted');
  assert.equal(f.calls.includes('GET'), false); assert.equal(result.report.requestsRegistered, 0);
  assert.doesNotMatch(f.saved(), /private-propagation-cancel/);
});

test('missing native nonce echo blocks readiness and preserves a sanitized failed capture', async t => {
  const f = fixture(t); f.echo = false; const handle = f.start();
  await assert.rejects(handle.ready(), { code: 'HOSTED_CLOUD_ATTACH_FAILED' });
  assert.equal(handle.signal.aborted, true); assert.equal(handle.snapshot().ready, false);
  const result = await handle.finalize({ failed: true });
  assert.equal(result.exitCode, 1); assert.deepEqual(f.drains, [5000]); assert.equal(f.calls.filter(value => value === 'GET').length, 1);
  assert.doesNotMatch(f.saved(), /private-|Bearer/);
});

test('failed readiness still drains late native evidence without replacing the primary transport failure', async t => {
  const f = fixture(t), fetcher = f.dependencies.fetcher;
  f.dependencies.fetcher = async (url, options) => {
    if (url.startsWith('https://api.cloudflare.com/')) return fetcher(url, options);
    f.probeId = options.headers.get('X-Coliving-Diagnostic-ID');
    throw Object.assign(Error('private-readiness-reset'), { code: 'ECONNRESET' });
  };
  const handle = f.start(); await assert.rejects(handle.ready(), { code: 'HOSTED_CLOUD_PROBE_FAILED' });
  const primary = handle.snapshot();
  f.onDrain = () => {
    assert.equal(JSON.parse(f.saved()).failureCode, primary.failureCode);
    f.sockets[0].emit('message', Buffer.from(JSON.stringify(raw(f.target.worker, f.probeId))));
  };
  const result = await handle.finalize({ failed: true });
  assert.deepEqual(f.drains, [5000]); assert.equal(result.report.drainComplete, true);
  assert.deepEqual(result.report.nativeCoverage, { registered: 1, matched: 1, missing: 0 });
  assert.equal(result.report.native.events.length, 1); assert.equal(result.exitCode, 1); assert.equal(result.report.ready, false);
  assert.equal(result.report.failureCode, primary.failureCode); assert.deepEqual(result.report.failureDetails, primary.failureDetails);
  assert.equal(result.report.shutdownMode, 'graceful'); assert.equal(f.sockets[0].terminated, undefined);
  assert.doesNotMatch(f.saved(), /private-readiness-reset/);
});

test('HTTP401 plus an incomplete native marker cannot establish positive readiness', async t => {
  const f = fixture(t), fetcher = f.dependencies.fetcher; f.echo = false;
  f.dependencies.fetcher = async (url, options) => {
    const response = await fetcher(url, options);
    if (!url.startsWith('https://api.cloudflare.com/')) {
      const value = raw(f.target.worker, f.probeId); delete value.cpuTime; delete value.wallTime;
      f.sockets[0].emit('message', Buffer.from(JSON.stringify(value)));
    }
    return response;
  };
  const handle = f.start(); await assert.rejects(handle.ready(), { code: 'HOSTED_CLOUD_ATTACH_FAILED' });
  assert.equal(handle.snapshot().ready, false); assert.equal(f.calls.filter(value => value === 'GET').length, 1);
  const result = await handle.finalize(); assert.equal(result.exitCode, 1);
  assert.deepEqual(result.report.nativeCoverage, { registered: 1, matched: 0, missing: 1 });
  assert.equal(result.report.shutdownMode, 'graceful'); assert.equal(f.sockets[0].terminated, undefined);
});

test('zero timings and trace-correlated complete native metadata establish readiness', async t => {
  const f = fixture(t), fetcher = f.dependencies.fetcher; f.echo = false;
  f.dependencies.fetcher = async (url, options) => {
    const response = await fetcher(url, options);
    if (!url.startsWith('https://api.cloudflare.com/')) {
      const value = raw(f.target.worker, f.probeId); delete value.requestId; value.cpuTime = 0; value.wallTime = 0;
      f.sockets[0].emit('message', Buffer.from(JSON.stringify(value)));
    }
    return response;
  };
  const handle = f.start(); await handle.ready(); assert.equal(handle.snapshot().ready, true);
  const result = await handle.finalize(); assert.equal(result.exitCode, 0);
  assert.equal(result.report.shutdownMode, 'verified-provider-stop');
  assert.deepEqual(result.report.nativeCoverage, { registered: 1, matched: 1, missing: 0 });
});

test('an unexpected close or malformed event is terminal and never reconnects', async t => {
  for (const event of ['close', 'invalid']) await t.test(event, async t => {
    const f = fixture(t), handle = f.start(); await handle.ready();
    if (event === 'close') f.sockets[0].emit('close', 1006, Buffer.from('private-close-reason'));
    else f.sockets[0].emit('message', Buffer.from('private-malformed-event'));
    assert.equal(handle.signal.aborted, true); assert.equal(handle.snapshot().status, 'failed');
    const result = await handle.finalize(); assert.equal(result.exitCode, 1); assert.equal(f.sockets.length, 1);
    assert.doesNotMatch(f.saved(), /private-/);
  });
});

test('failed application work still receives one bounded observational drain and late native evidence', async t => {
  const f = fixture(t), handle = f.start(); await handle.ready();
  handle.registerRequest({ id: other, target: 'staging' });
  f.onDrain = () => f.sockets[0].emit('message', Buffer.from(JSON.stringify(raw(f.target.worker, other, 200, '/api/backup'))));
  const result = await handle.finalize({ failed: true });
  assert.equal(result.report.journeyFailed, true); assert.equal(result.exitCode, 0, 'collection succeeds independently of application failure');
  assert.equal(result.report.native.events.filter(event => event.diagnosticId === other).length, 1);
  assert.deepEqual(f.drains, [5000]);
});

test('unrelated request UUIDs are not retained and mismatched targets fail closed', async t => {
  const f = fixture(t), handle = f.start(); await handle.ready();
  f.sockets[0].emit('message', Buffer.from(JSON.stringify(raw(f.target.worker, other))));
  assert(!JSON.stringify(handle.snapshot()).includes(other));
  assert.throws(() => handle.registerRequest({ id: other, target: 'production' }), { code: 'HOSTED_CLOUD_REQUEST_INVALID' });
  await handle.finalize();
  assert.throws(() => startHostedCloudDiagnostics({ ...f.options, target: { ...f.target, worker: 'wrong-worker' } }, f.dependencies), { code: 'HOSTED_CLOUD_TARGET_INVALID' });
});

test('socket close and session deletion failures are bounded and never receive completed evidence credit', async t => {
  const f = fixture(t), handle = f.start(); await handle.ready();
  f.sockets[0].close = () => {}; f.deleteFails = true;
  const began = Date.now(), result = await handle.finalize();
  assert(Date.now() - began < 300); assert.equal(f.sockets[0].terminated, true);
  assert.equal(result.exitCode, 1); assert.equal(result.evidenceFinalized, false); assert.equal(result.report.complete, false);
  assert.equal(result.report.failureCode, 'HOSTED_CLOUD_DELETE_FAILED'); assert.equal(result.report.shutdownMode, 'forced');
});

test('a registered request requires a valid marked native event before verified shutdown', async t => {
  for (const evidence of ['missing', 'unmarked', 'marker-only', 'missing-status']) await t.test(evidence, async t => {
    const f = fixture(t), handle = f.start(); await handle.ready();
    handle.registerRequest({ id: other, target: 'staging' });
    if (evidence === 'unmarked') { const value = raw(f.target.worker, other); value.logs = []; f.sockets[0].emit('message', Buffer.from(JSON.stringify(value))); }
    if (evidence === 'marker-only') {
      const value = raw(f.target.worker, other);
      for (const key of ['requestId', 'scriptVersion', 'eventTimestamp', 'outcome', 'cpuTime', 'wallTime', 'executionModel', 'entrypoint']) delete value[key];
      delete value.event.response; f.sockets[0].emit('message', Buffer.from(JSON.stringify(value)));
    }
    if (evidence === 'missing-status') { const value = raw(f.target.worker, other); delete value.event.response; f.sockets[0].emit('message', Buffer.from(JSON.stringify(value))); }
    const result = await handle.finalize();
    assert.equal(result.exitCode, 1); assert.equal(result.report.complete, false);
    assert.equal(result.report.failureCode, 'HOSTED_CLOUD_CORRELATION_INCOMPLETE');
    assert.deepEqual(result.report.nativeCoverage, { registered: 2, matched: 1, missing: 1 });
    assert.equal(result.report.shutdownMode, 'graceful'); assert.equal(f.sockets[0].lastCloseCode, 1000);
    assert.equal(f.sockets[0].terminated, undefined); assert.equal(result.report.remoteCleanup, 'deleted');
    assert.doesNotMatch(f.saved(), /private-|Bearer|Authorization|https:|wss:|headers|cookie/);
  });
});

test('complete native metadata with trace correlation qualifies when the provider omits its invocation ID', async t => {
  const f = fixture(t), handle = f.start(); await handle.ready(); handle.registerRequest({ id: other, target: 'staging' });
  const value = raw(f.target.worker, other, 200, '/api/backup'); delete value.requestId; value.cpuTime = 0; value.wallTime = 0;
  f.sockets[0].emit('message', Buffer.from(JSON.stringify(value)));
  const result = await handle.finalize(); assert.equal(result.exitCode, 0);
  assert.deepEqual(result.report.nativeCoverage, { registered: 2, matched: 2, missing: 0 });
  assert.equal(result.report.native.events.find(event => event.diagnosticId === other).idSource, 'trace-correlation');
  assert.equal(result.report.shutdownMode, 'verified-provider-stop');
});

test('an unresolved tail DELETE cannot authorize verified shutdown', async t => {
  const f = fixture(t), fetcher = f.dependencies.fetcher;
  f.dependencies.fetcher = (url, options) => options.method === 'DELETE' ? new Promise(() => {}) : fetcher(url, options);
  const handle = f.start(); await handle.ready(); const result = await handle.finalize();
  assert.equal(result.exitCode, 1); assert.equal(result.report.failureCode, 'HOSTED_CLOUD_DELETE_FAILED');
  assert.equal(result.report.remoteCleanup, 'unknown'); assert.equal(result.report.shutdownMode, 'graceful');
  assert.equal(f.sockets[0].terminated, undefined); assert.equal(result.evidenceFinalized, false);
});

test('verified transport termination requires its close event within the bounded allowance', async t => {
  const f = fixture(t), handle = f.start(); await handle.ready(); let stops = 0;
  f.sockets[0].terminate = () => { stops++; f.sockets[0].readyState = 3; };
  const began = Date.now(), result = await handle.finalize();
  assert(Date.now() - began < 300); assert.equal(result.exitCode, 1); assert.equal(result.evidenceFinalized, false);
  assert.equal(result.report.complete, false); assert.equal(result.report.failureCode, 'HOSTED_CLOUD_CLOSE_FAILED');
  assert.equal(result.report.shutdownMode, 'forced'); assert.equal(stops, 2);
  assert(!result.report.transport.some(event => event.stage === 'socket-closed'));
});

test('a provider gap while DELETE is in flight invalidates the verified stop', async t => {
  const f = fixture(t), fetcher = f.dependencies.fetcher;
  f.dependencies.fetcher = async (url, options) => {
    if (options.method === 'DELETE') f.sockets[0].emit('message', Buffer.from(JSON.stringify({ type: 'logs-dropped', message: 'private-gap' })));
    return fetcher(url, options);
  };
  const handle = f.start(); await handle.ready(); const result = await handle.finalize();
  assert.equal(result.exitCode, 1); assert.equal(result.report.failureCode, 'HOSTED_CLOUD_STREAM_GAP');
  assert.equal(result.report.shutdownMode, 'graceful'); assert.equal(f.sockets[0].terminated, undefined);
  assert.equal(result.report.remoteCleanup, 'deleted'); assert.doesNotMatch(f.saved(), /private-gap/);
});

test('failed tail authorization cannot start a socket or application request', async t => {
  const f = fixture(t); f.dependencies.fetcher = async () => Response.json({ success: false, errors: [{ message: 'private-provider-error' }] }, { status: 403 });
  const handle = f.start(); await assert.rejects(handle.ready(), { code: 'HOSTED_CLOUD_API_FAILED' });
  assert.equal(f.sockets.length, 0); assert.deepEqual(f.calls, ['token']);
  const result = await handle.finalize(); assert.equal(result.exitCode, 1); assert.doesNotMatch(f.saved(), /private-/);
  assert.deepEqual(f.drains, []);
});

test('an uncertain tail creation keeps remote cleanup unknown without replaying creation or deleting unrelated tails',async t=>{
  const f=fixture(t);let attempts=0;
  f.dependencies.fetcher=async()=>{attempts++;throw Object.assign(Error('private-provider-message'),{code:'ECONNRESET'});};
  const handle=f.start();await assert.rejects(handle.ready());
  const result=await handle.finalize();assert.equal(attempts,1);assert.equal(result.report.remoteCleanup,'unknown');
  assert.equal(result.evidenceFinalized,false);assert.equal(result.report.complete,false);assert.equal(f.sockets.length,0);
  assert.doesNotMatch(f.saved(),/private-provider-message/);
});

test('tail API transport failures persist sanitized create/delete causes before bounded wrapping', async t => {
  for (const method of ['POST', 'DELETE']) await t.test(method, async t => {
    const f = fixture(t), fetcher = f.dependencies.fetcher; let attempts = 0;
    f.dependencies.fetcher = async (url, options) => {
      if (options.method !== method) return fetcher(url, options);
      attempts++;
      throw new TypeError('https://private-api.invalid/?private-secret', { cause: Object.assign(Error('Bearer private-credential'), { code: 'ECONNRESET' }) });
    };
    const handle = f.start(), code = method === 'POST' ? 'HOSTED_CLOUD_CREATE_FAILED' : 'HOSTED_CLOUD_DELETE_FAILED';
    if (method === 'POST') await assert.rejects(handle.ready(), { code }); else await handle.ready();
    const result = await handle.finalize(), details = result.report.failureDetails;
    assert.equal(attempts, 1); assert.equal(result.exitCode, 1); assert.equal(result.report.failureCode, code);
    assert.equal(details.failurePhase, method === 'POST' ? 'tail-create' : 'tail-delete'); assert(details.elapsedMs >= 0);
    assert.equal(details.errorName, 'TypeError'); assert.equal(details.errorCode, 'ECONNRESET'); assert.deepEqual(details.causeCodes, ['ECONNRESET']);
    assert.equal(details.headersObserved, false); assert.equal(details.bodyComplete, false); assert.equal(details.bodyBytes, 0);
    assert.equal(result.report.remoteCleanup, 'unknown'); assert.equal(result.evidenceFinalized, false);
    assert.doesNotMatch(f.saved(), /private-|Bearer|https:|wss:|headers\"|cookie/);
  });
});

test('tail API body failures preserve observed response metadata without retaining content', async t => {
  const f = fixture(t); let reads = 0;
  f.dependencies.fetcher = async () => new Response(new ReadableStream({ pull(controller) {
    if (!reads++) controller.enqueue(new TextEncoder().encode('private-body'));
    else controller.error(Object.assign(Error('private-stream-error'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }));
  } }), { status: 200 });
  const handle = f.start(); await assert.rejects(handle.ready(), { code: 'HOSTED_CLOUD_CREATE_FAILED' });
  const result = await handle.finalize(), details = result.report.failureDetails;
  assert.equal(details.status, 200); assert.equal(details.headersObserved, true); assert.equal(details.bodyComplete, false);
  assert.equal(details.bodyBytes, 12); assert.equal(details.errorCode, 'ERR_STREAM_PREMATURE_CLOSE');
  assert.equal(result.report.remoteCleanup, 'unknown'); assert.doesNotMatch(f.saved(), /private-|headers\"|cookie/);
});

test('DELETE transport failure cannot replace an earlier collector failure', async t => {
  const f = fixture(t), fetcher = f.dependencies.fetcher;
  f.dependencies.fetcher = async (url, options) => {
    if (options.method === 'DELETE') throw Object.assign(Error('private-delete'), { code: 'ECONNRESET' });
    return fetcher(url, options);
  };
  const handle = f.start(); await handle.ready();
  f.sockets[0].emit('error', Object.assign(Error('private-first'), { code: 'EPIPE' }));
  const first = handle.snapshot();
  const result = await handle.finalize({ failed: true });
  assert.equal(result.report.failureCode, first.failureCode); assert.deepEqual(result.report.failureDetails, first.failureDetails);
  assert.equal(result.report.remoteCleanup, 'unknown'); assert.equal(result.exitCode, 1);
});

test('a supervised tail create reset records its specific primary failure before generic operation handling', { timeout: 5000 }, async t => {
  const f = fixture(t), file = join(f.root, 'api-failure.mjs');
  writeFileSync(file, `import {writeFileSync} from 'node:fs';
import {superviseHostedCli,hostedRuntime} from ${JSON.stringify(new URL('../tools/verification/hosted-runtime.js', import.meta.url).href)};
import {startHostedCloudDiagnostics} from ${JSON.stringify(new URL('../tools/verification/hosted-cloud-diagnostics.js', import.meta.url).href)};
await superviseHostedCli({root:process.cwd()},async()=>{
const handle=startHostedCloudDiagnostics({root:process.cwd(),env:{},target:'staging',output:'.private/collector.json',log(){}},
{getToken:async()=> 'private-test-token',fetcher:async()=>{throw new TypeError('private-fetch-error',{cause:Object.assign(Error('private-reset'),{code:'ECONNRESET'})});}});
try{await handle.ready();}catch{}
await handle.finalize();writeFileSync('.private/primary.json',JSON.stringify(hostedRuntime().primaryFailure));return {exitCode:1};});`);
  const result = await runSupervisedChild({ root: f.root, env: process.env }, [file], join(f.root, '.private/process.log'), undefined,
    { acquirePower: async () => ({ onLost() {}, async close() {} }), discoveryMs: 2000, cleanupMs: 1000, log() {} });
  assert.equal(result.reason, 'HOSTED_CLOUD_CREATE_FAILED');
  assert.equal(JSON.parse(readFileSync(join(f.root, '.private/primary.json'))).code, 'HOSTED_CLOUD_CREATE_FAILED');
});

test('Wrangler token stdout stays in memory with raw disk logging disabled', async t => {
  const f = fixture(t); delete f.dependencies.getToken;
  f.dependencies.spawnImpl = (command, args, options) => {
    assert.equal(command, process.execPath); assert.deepEqual(args.slice(-3), ['auth', 'token', '--json']);
    assert.equal(options.env.WRANGLER_WRITE_LOGS, 'false'); assert.deepEqual(options.stdio, ['ignore', 'pipe', 'ignore']);
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.kill = () => true;
    queueMicrotask(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'oauth', token }))); child.emit('close', 0); });
    return child;
  };
  const handle = f.start(); await handle.ready(); assert.equal((await handle.finalize()).exitCode, 0);
  assert(!f.saved().includes(token));
});

test('the observation lease spans startup and drain, releases once, and sealed handles cannot restart work', async t => {
  const f = fixture(t); let lease = 0;
  f.dependencies.acquireDrain = () => { lease++; return () => { lease--; }; };
  const handle = f.start(); assert.equal(lease, 1);
  await handle.ready(); f.onDrain = () => assert.equal(lease, 1);
  await handle.finalize(); await handle.finalize(); assert.equal(lease, 0);
  const calls = [...f.calls]; await assert.rejects(handle.ready(), { code: 'HOSTED_CLOUD_FINALIZED' });
  assert.throws(() => handle.registerRequest({ id: other, target: 'staging' }), { code: 'HOSTED_CLOUD_FINALIZED' });
  assert.deepEqual(f.calls, calls);
});

test('an expired cleanup grace cancels the drain, closes its lease, and seals failure before returning', async t => {
  const f = fixture(t); let lease = 0;
  f.dependencies.acquireDrain = () => { lease++; return () => { lease--; }; };
  f.dependencies.cleanupMs = 20; f.dependencies.wait = pause;
  const handle = f.start(); await handle.ready();
  const began = Date.now(), result = await handle.finalize({ failed: true });
  assert(Date.now() - began < 300); assert.equal(result.exitCode, 1); assert.equal(result.evidenceFinalized, false);
  assert.equal(lease, 0); assert.equal(f.sockets[0].terminated, true); assert.equal(JSON.parse(f.saved()).status, 'failed');
  assert.equal(JSON.parse(f.saved()).evidenceFinalized, false);
  assert.equal(result.report.drainComplete, false); assert.equal(result.report.shutdownMode, 'forced');
});

test('a pending observational drain cannot authorize deletion or transport termination', async t => {
  const f = fixture(t); let finishDrain;
  f.dependencies.wait = () => new Promise(done => { finishDrain = done; });
  const handle = f.start(); await handle.ready(); const finalizing = handle.finalize();
  await pause(0); assert.equal(handle.snapshot().drainComplete, false);
  assert.equal(f.calls.includes('DELETE'), false); assert.equal(f.sockets[0].terminated, undefined);
  finishDrain(); const result = await finalizing;
  assert.equal(result.exitCode, 0); assert.equal(result.report.drainComplete, true);
  assert.equal(result.report.shutdownMode, 'verified-provider-stop');
});

test('missed WebSocket pongs fail capture without any reconnect attempt', async t => {
  const f = fixture(t); f.dependencies.pingMs = 5;
  const handle = f.start(); await handle.ready(); f.sockets[0].ping = () => {};
  await new Promise(resolve => handle.signal.addEventListener('abort', resolve, { once: true }));
  assert.equal(handle.snapshot().failureCode, 'HOSTED_CLOUD_PONG_TIMEOUT');
  assert.equal((await handle.finalize()).exitCode, 1); assert.equal(f.sockets.length, 1);
});

test('provider sampling, dropped-message and truncation notices fail coverage without retaining warning text', async t => {
  for (const notice of [
    { event: { type: 'overload', message: 'private-provider-sampling-warning' } },
    { event: { type: 'overload-stop', message: 'private-provider-recovery-warning' } },
    { type: 'logs-dropped', message: 'private-provider-drop-warning' },
    { truncated: true, logs: [{ message: ['private-provider-truncation'] }] },
    { $workers: { truncated: true } },
  ]) await t.test(JSON.stringify(Object.keys(notice)), async t => {
    const f = fixture(t), handle = f.start(); await handle.ready();
    f.sockets[0].emit('message', Buffer.from(JSON.stringify(notice)));
    assert.equal(handle.signal.aborted, true); assert.equal(handle.snapshot().failureCode, 'HOSTED_CLOUD_STREAM_GAP');
    const result = await handle.finalize(); assert.equal(result.exitCode, 1); assert.equal(result.report.complete, false);
    assert.deepEqual(f.drains, [5000]);
    assert.doesNotMatch(f.saved(), /private-provider/); assert.equal(f.sockets.length, 1);
  });
});

test('tail expiration must cover the frozen remaining workload and cleanup before a probe can start', async t => {
  const f = fixture(t); f.dependencies.runtime = () => ({ remainingMs: () => 600000 });
  const handle = f.start(); await assert.rejects(handle.ready(), { code: 'HOSTED_CLOUD_SESSION_TOO_SHORT' });
  assert.equal(f.sockets.length, 0); assert.deepEqual(f.calls, ['token', 'POST']);
  assert.equal((await handle.finalize()).exitCode, 1);
  assert.deepEqual(f.calls, ['token', 'POST', 'DELETE']);
});

test('a matching native event is checkpointed before failure or collector teardown', async t => {
  const f = fixture(t), handle = f.start(); await handle.ready();
  handle.registerRequest({ id: other, target: 'staging' });
  f.sockets[0].emit('message', Buffer.from(JSON.stringify(raw(f.target.worker, other, 200, '/api/backup'))));
  assert.equal(JSON.parse(f.saved()).native.events.filter(event => event.diagnosticId === other).length, 1);
  await handle.finalize();
});

test('WebSocket errors retain only safe transport causes, phase and elapsed time before the first failure', async t => {
  const f = fixture(t);
  const first = Object.assign(Error('wss://private-host.invalid/?secret=private-token'), { name: 'TypeError', code: 'ECONNRESET',
    cause: Object.assign(Error('Authorization: Bearer private-credential'), { code: 'ETIMEDOUT' }) });
  f.dependencies.socketFactory = () => {
    const socket = new Socket(); f.sockets.push(socket);
    queueMicrotask(() => socket.emit('error', first)); return socket;
  };
  const handle = f.start(); await assert.rejects(handle.ready(), { code: 'HOSTED_CLOUD_STREAM_ERROR' });
  const saved = JSON.parse(f.saved());
  assert.equal(saved.failureDetails.errorCode, 'ECONNRESET');
  assert.deepEqual(saved.failureDetails.causeCodes, ['ECONNRESET', 'ETIMEDOUT']);
  assert.equal(saved.failureDetails.errorName, 'TypeError'); assert.equal(saved.failureDetails.failurePhase, 'connect');
  assert(saved.failureDetails.elapsedMs >= 0);
  f.sockets[0].emit('error', Object.assign(Error('private-second-error'), { code: 'ENOTFOUND' }));
  await handle.finalize({ failed: true });
  assert.equal(handle.snapshot().failureCode, 'HOSTED_CLOUD_STREAM_ERROR');
  assert.deepEqual(handle.snapshot().failureDetails, saved.failureDetails, 'cleanup and later errors cannot replace the first cause');
  assert.doesNotMatch(f.saved(), /private-|Authorization|Bearer|wss:|secret/);
});

test('readiness request transport failures retain sanitized causes before runtime wrapping and cleanup', async t => {
  const f = fixture(t), fetcher = f.dependencies.fetcher;
  f.dependencies.fetcher = async (url, options) => {
    if (url.startsWith('https://api.cloudflare.com/')) return fetcher(url, options);
    throw Object.assign(Error('https://private-host.invalid/?private-secret'), { code: 'ECONNRESET',
      cause: Object.assign(Error('Bearer private-credential'), { code: 'ETIMEDOUT' }) });
  };
  const handle = f.start(); await assert.rejects(handle.ready(), { code: 'HOSTED_CLOUD_PROBE_FAILED' });
  const saved = JSON.parse(f.saved());
  assert.equal(saved.failureCode, 'HOSTED_CLOUD_PROBE_FAILED'); assert.equal(saved.failureDetails.failurePhase, 'readiness-request');
  assert.equal(saved.failureDetails.errorCode, 'ECONNRESET'); assert.deepEqual(saved.failureDetails.causeCodes, ['ECONNRESET', 'ETIMEDOUT']);
  assert.equal(saved.failureDetails.headersObserved, false); assert.equal(saved.failureDetails.bodyComplete, false);
  f.deleteFails = true; f.sockets[0].close = () => {};
  const result = await handle.finalize({ failed: true });
  assert.equal(result.exitCode, 1); assert.equal(result.report.failureCode, saved.failureCode);
  assert.deepEqual(result.report.failureDetails, saved.failureDetails); assert.equal(result.report.shutdownMode, 'forced');
  assert.doesNotMatch(f.saved(), /private-|Bearer|https:|wss:|headers\"|cookie/);
});

test('WebSocket proxy selection gives lowercase environment values precedence', async t => {
  for (const secure of [true, false]) await t.test(secure ? 'https' : 'http fallback', async t => {
    const f = fixture(t), factory = f.dependencies.socketFactory;
    f.options.env = secure ? { https_proxy: 'http://127.0.0.1:8123', HTTPS_PROXY: 'http://127.0.0.1:8124' }
      : { http_proxy: 'http://127.0.0.1:8125', HTTP_PROXY: 'http://127.0.0.1:8126' };
    f.dependencies.socketFactory = (url, protocols, options) => {
      assert.equal(options.agent.proxy.port, secure ? '8123' : '8125'); return factory(url, protocols, options);
    };
    const handle = f.start(); await handle.ready(); assert.equal((await handle.finalize()).exitCode, 0);
    const proxyLeak = /127\.0\.0\.1|(?<![a-f\d-])812[3-6](?![a-f\d-])|https?_proxy/i;
    assert.doesNotMatch(f.saved(), proxyLeak);
    assert.doesNotMatch('63cb99a3-1874-4d6f-9d42-e268123c0ece', proxyLeak, 'UUID digits are not a proxy port');
    for (const value of ['127.0.0.1', '"8123"', '{"port":8125}', 'https_proxy']) assert.match(value, proxyLeak);
  });
});

test('unexpected WebSocket handshake responses retain numeric HTTP status without request or response headers', async t => {
  const f = fixture(t);
  f.dependencies.socketFactory = () => {
    const socket = new Socket(); f.sockets.push(socket);
    queueMicrotask(() => socket.emit('unexpected-response', { url: 'wss://private-handshake.invalid', headers: { Authorization: 'private-token' } },
      { statusCode: 403, headers: { 'set-cookie': 'private-cookie' } }));
    return socket;
  };
  const handle = f.start(); await assert.rejects(handle.ready(), { code: 'HOSTED_CLOUD_HANDSHAKE_FAILED' });
  assert.equal(handle.snapshot().failureDetails.status, 403);
  assert.equal(handle.snapshot().failureDetails.failurePhase, 'connect');
  assert(handle.snapshot().failureDetails.elapsedMs >= 0);
  await handle.finalize(); assert.doesNotMatch(f.saved(), /private-|Authorization|headers|cookie|wss:/);
});

test('passive HTTP and socket milestones keep only timings, family and protocol and detach after cleanup', async t => {
  const f = fixture(t), request = new EventEmitter(), connection = new EventEmitter(); let ended = 0;
  request.reusedSocket = false; connection.encrypted = true; connection.getProtocol = () => 'TLSv1.3';
  request.privateHeaders = { authorization: 'private-secret-token' };
  request.end = () => {
    ended++; request.emit('socket', connection);
    connection.emit('lookup', null, 'private-address', 6, 'private-host');
    connection.emit('connect'); connection.emit('secureConnect'); request.emit('finish');
  };
  const factory = f.dependencies.socketFactory;
  f.dependencies.socketFactory = (url, protocols, options) => {
    options.finishRequest(request); const socket = factory(url, protocols, options);
    queueMicrotask(() => socket.emit('upgrade', { statusCode: 101, headers: { 'set-cookie': 'private-cookie' } })); return socket;
  };
  const handle = f.start(); await handle.ready(); assert.equal(ended, 1);
  const events = handle.snapshot().transport;
  for (const stage of ['http-request-created', 'socket-assigned', 'dns', 'tcp', 'tls', 'http-request-sent', 'upgrade']) assert(events.some(event => event.stage === stage));
  assert.equal(events.find(event => event.stage === 'dns').family, 'IPv6');
  assert.equal(events.find(event => event.stage === 'tls').tlsProtocol, 'TLSv1.3');
  assert.equal(events.find(event => event.stage === 'upgrade').status, 101);
  assert.equal(connection.listenerCount('data'), 0); assert.equal(request.listenerCount('data'), 0);
  await handle.finalize(); assert.equal(request.listenerCount('socket'), 0); assert.equal(connection.listenerCount('lookup'), 0);
  assert.doesNotMatch(f.saved(), /private-|authorization|headers|cookie/);
});

test('a reused or proxy-assigned socket does not invent completed DNS or TLS observations', async t => {
  const f = fixture(t), request = new EventEmitter(), connection = new EventEmitter();
  request.reusedSocket = true; request.socket = connection; request.end = () => request.emit('socket', connection);
  const factory = f.dependencies.socketFactory;
  f.dependencies.socketFactory = (url, protocols, options) => { options.finishRequest(request); return factory(url, protocols, options); };
  const handle = f.start(); await handle.ready();
  const events = handle.snapshot().transport;
  assert.equal(events.filter(event => event.stage === 'socket-assigned').length, 1);
  assert.equal(events.find(event => event.stage === 'socket-assigned').socketReused, true);
  assert.equal(events.some(event => ['dns', 'tcp', 'tls'].includes(event.stage)), false);
  await handle.finalize();
});

test('deletion-induced socket closure is observed before DELETE returns without forcing client closure', async t => {
  const f = fixture(t), fetcher = f.dependencies.fetcher; let closeCalls = 0;
  f.dependencies.fetcher = async (url, options) => {
    if (options.method === 'DELETE') { const socket = f.sockets[0]; socket.readyState = 3; socket.emit('close', 1000, Buffer.from('private-close-reason')); }
    return fetcher(url, options);
  };
  const handle = f.start(); await handle.ready(); f.sockets[0].close = () => { closeCalls++; };
  const result = await handle.finalize();
  assert.equal(result.exitCode, 0); assert.equal(result.report.remoteCleanup, 'deleted'); assert.equal(closeCalls, 0);
  assert.equal(f.sockets[0].terminated, undefined); assert.deepEqual(f.drains, [5000]);
  assert.equal(result.report.transport.find(event => event.stage === 'socket-closed').closeCode, 1000);
  assert.doesNotMatch(f.saved(), /private-close/);
});

test('canceling CONNECTING attachment still deletes its owned tail and late open cannot restart it', async t => {
  const f = fixture(t), controller = new AbortController(); f.options.signal = controller.signal;
  f.dependencies.socketFactory = () => { const socket = new Socket(); socket.send = () => assert.fail('Late open may not configure a finalized collector'); f.sockets.push(socket); return socket; };
  const handle = f.start(), ready = handle.ready(); ready.catch(() => {});
  while (!f.sockets.length) await pause(1);
  controller.abort(Object.assign(Error('private-cancel'), { code: 'HOSTED_CANCELLED' })); await assert.rejects(ready);
  const result = await handle.finalize({ failed: true });
  assert.equal(result.exitCode, 1); assert.equal(result.report.remoteCleanup, 'deleted'); assert.equal(f.probeId, undefined);
  f.sockets[0].emit('open'); assert.equal(f.calls.filter(value => value === 'GET').length, 0);
  assert.doesNotMatch(f.saved(), /private-cancel/);
});

test('real local WebSocket observes the unchanged HTTP request and closes from tail deletion', { timeout: 10000 }, async t => {
  const f = fixture(t), peers = new Set(), server = createServer(); let peer, deletes = 0, upgrades = 0;
  const frame = value => { const body = Buffer.from(JSON.stringify(value)); return Buffer.concat([Buffer.from([0x81, 126, body.length >> 8, body.length & 255]), body]); };
  server.on('upgrade', (request, socket) => {
    upgrades++; peer = socket; peers.add(socket); socket.on('error', () => {}); socket.on('close', () => peers.delete(socket));
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\nSec-WebSocket-Protocol: trace-v1\r\n\r\n');
    socket.on('data', () => {});
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => { for (const socket of peers) socket.destroy(); await new Promise(done => server.close(done)); });
  f.dependencies.socketFactory = (_url, protocols, options) => new WebSocket(`ws://127.0.0.1:${server.address().port}`, protocols, options);
  const fetcher = f.dependencies.fetcher;
  f.dependencies.fetcher = async (url, options) => {
    if (url.startsWith('https://api.cloudflare.com/')) {
      if (options.method === 'DELETE') { deletes++; peer.end(Buffer.from([0x88, 0x02, 0x03, 0xe8])); }
      return fetcher(url, options);
    }
    f.probeId = options.headers.get('X-Coliving-Diagnostic-ID');
    peer.write(frame(raw(f.target.worker, f.probeId))); return Response.json({ code: 'AUTH' }, { status: 401 });
  };
  f.dependencies.operationMs = 2000; f.dependencies.confirmationMs = 2000; f.dependencies.closeMs = 2000; f.dependencies.readinessMs = 5000;
  const handle = f.start(); await handle.ready(); const result = await handle.finalize();
  assert.equal(upgrades, 1); assert.equal(deletes, 1); assert.equal(result.exitCode, 0);
  assert.equal(result.report.remoteCleanup, 'deleted'); assert.equal(result.report.evidenceFinalized, true);
  for (const stage of ['http-request-created', 'socket-assigned', 'tcp', 'http-request-sent', 'upgrade', 'socket-closed']) assert(result.report.transport.some(event => event.stage === stage));
  assert.doesNotMatch(f.saved(), /127\.0\.0\.1|private-|Authorization|headers|cookie|wss?:/);
});

test('real WebSocket verified provider stop closes TCP without inventing a closing handshake', { timeout: 10000 }, async t => {
  const f = fixture(t), peers = new Set(), server = createServer(); let peer, closeCode, peerClosed;
  const closed = new Promise(done => { peerClosed = done; });
  const frame = value => { const body = Buffer.from(JSON.stringify(value)); return Buffer.concat([Buffer.from([0x81, 126, body.length >> 8, body.length & 255]), body]); };
  server.on('upgrade', (request, socket) => {
    peer = socket; peers.add(socket); socket.on('error', () => {}); socket.on('close', () => { peers.delete(socket); peerClosed(); });
    socket.on('end', () => socket.end());
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\nSec-WebSocket-Protocol: trace-v1\r\n\r\n');
    let pending = Buffer.alloc(0);
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]); assert(pending.length < 65536);
      while (pending.length >= 2) {
        const opcode = pending[0] & 15, masked = !!(pending[1] & 128); let length = pending[1] & 127, offset = 2;
        if (length === 126) { if (pending.length < 4) return; length = pending.readUInt16BE(2); offset = 4; }
        assert.notEqual(length, 127, 'Fixture does not accept large frames');
        const mask = masked ? pending.subarray(offset, offset + 4) : null; if (masked) offset += 4;
        if (pending.length < offset + length) return;
        const body = Buffer.from(pending.subarray(offset, offset + length)); pending = pending.subarray(offset + length);
        if (masked) for (let index = 0; index < body.length; index++) body[index] ^= mask[index % 4];
        if (opcode === 8) { closeCode = body.length >= 2 ? body.readUInt16BE(0) : 1005; socket.end(Buffer.concat([Buffer.from([0x88, body.length]), body])); }
      }
    });
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => { for (const socket of peers) socket.destroy(); await new Promise(done => server.close(done)); });
  f.dependencies.socketFactory = (_url, protocols, options) => new WebSocket(`ws://127.0.0.1:${server.address().port}`, protocols, options);
  const fetcher = f.dependencies.fetcher;
  f.dependencies.fetcher = async (url, options) => {
    if (url.startsWith('https://api.cloudflare.com/')) return fetcher(url, options);
    f.probeId = options.headers.get('X-Coliving-Diagnostic-ID'); peer.write(frame(raw(f.target.worker, f.probeId)));
    return Response.json({ code: 'AUTH' }, { status: 401 });
  };
  f.dependencies.operationMs = 2000; f.dependencies.confirmationMs = 2000; f.dependencies.closeMs = 2000; f.dependencies.readinessMs = 5000;
  const handle = f.start(); await handle.ready(); const result = await handle.finalize();
  await closed;
  assert.equal(closeCode, undefined); assert.equal(result.exitCode, 0); assert.equal(result.report.remoteCleanup, 'deleted');
  assert.equal(result.report.shutdownMode, 'verified-provider-stop'); assert.equal(result.report.drainComplete, true);
  assert.deepEqual(result.report.nativeCoverage, { registered: 1, matched: 1, missing: 0 });
  assert.equal(result.report.transport.find(event => event.stage === 'socket-closed').closeCode, 1006);
  assert.equal(result.report.transport.some(event => event.stage === 'close-requested'), false);
  assert.doesNotMatch(f.saved(), /127\.0\.0\.1|private-|Authorization|headers|cookie|wss?:/);
});
