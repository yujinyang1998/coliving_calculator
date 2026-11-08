import test from 'node:test';
import assert from 'node:assert/strict';
import { MAINTENANCE_TARGETS } from '../tools/migration/billing-v3-operator.js';
import { checkPersistedNativeAccess, normalizePersistedNativeProof, readPersistedNativeProof } from '../tools/verification/hosted-persisted-evidence.js';

const secret = 'SECRET_PERSISTED_EVIDENCE', id = '1a076d99-053f-4ba3-a214-0fc74c7a0f3a', trace = 'cd7f8a8e-0ad7-4bbc-b94a-8db01db78b3b';
const deployment = 'f0d82301-7acd-4c6c-9a23-85a149ad84c3', activation = '902185d9-3ce1-4cff-a74a-184db340dfc3';
const selected = { ...MAINTENANCE_TARGETS['v3-staging'], environment: 'staging' };
const request = { id, target: 'staging', method: 'GET', path: '/api/v3/startup', status: 200, serverTrace: trace,
  cfRay: 'a56d1e536f57c26b-SIN', startedAt: '2026-11-07T14:44:52.379Z', endedAt: '2026-11-07T14:44:52.823Z' };
const marker = { event: 'household-api-request', kind: 'gateway', traceId: trace, activationId: activation, cold: false,
  method: 'GET', path: '/api/v3/startup', private: secret };
function fixture() {
  const base = { dataset: 'cloudflare-workers', timestamp: Date.parse('2026-11-07T14:44:52.727Z'),
    $metadata: { service: selected.worker, requestId: '80c63f8cd3928e5cba10e740e883f83e', rayId: 'a56d1e536f57c26b' } };
  const native = { ...structuredClone(base), source: secret, $metadata: { ...base.$metadata, type: 'cf-worker-event', message: secret, statusCode: 200 },
    $workers: { scriptName: selected.worker, requestId: base.$metadata.requestId, cpuTimeMs: 0, wallTimeMs: 331,
      outcome: 'ok', executionModel: 'stateless', scriptVersion: { id: deployment },
      event: { request: { method: 'GET', path: '/api/v3/startup', url: 'https://' + secret + '.invalid/api/v3/startup?token=' + secret }, response: { status: 200 } } } };
  const custom = { ...structuredClone(base), source: { ...marker }, $metadata: { ...base.$metadata, type: 'cf-worker' } };
  const payload = { success: true, result: { run: { status: 'COMPLETED' }, statistics: { abr_level: 1 }, events: { count: 2, events: [native, custom] } } };
  return { selected, request, expectedDeploymentId: deployment, payload, native, custom };
}
const normalize = f => normalizePersistedNativeProof(f);

test('native proof needs exact trace, Ray and native invocation join, preserving redacted nonce provenance', () => {
  const f = fixture(), result = normalize(f);
  assert.equal(result.event.source, 'persisted-native'); assert.equal(result.event.nonceObserved, false);
  assert.equal(result.event.id, '80c63f8cd3928e5cba10e740e883f83e'); assert.equal(result.event.idSource, 'native');
  assert.equal(result.event.diagnosticId, id); assert.equal(result.event.traceId, trace); assert.equal(result.event.cpuTime, 0);
  assert.equal(result.event.wallTime, 331); assert.equal(result.event.entrypoint, null); assert.equal(result.event.deploymentId, deployment);
  assert.equal(result.provenance.nativeInvocationJoined, true); assert.equal(result.provenance.nonceObserved, false);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(secret + '|https:|headers|source.*SECRET'));
  f.custom.source = JSON.stringify(marker); assert.deepEqual(normalize(f), result);
});

test('observed nonce must match exactly and cannot be fabricated from a malformed or duplicated header', () => {
  const f = fixture(); f.native.$workers.event.request.headers = { 'X-Coliving-Diagnostic-ID': id, Authorization: secret, 'cf-ray': request.cfRay };
  assert.equal(normalize(f).event.nonceObserved, true);
  for (const headers of [{ 'x-coliving-diagnostic-id': secret }, { 'cf-ray': secret }, { 'x-coliving-diagnostic-id': id, 'X-Coliving-Diagnostic-ID': id }, []]) {
    f.native.$workers.event.request.headers = headers;
    assert.throws(() => normalize(f), { code: 'HOSTED_PERSISTED_PROOF_INVALID' });
  }
});

test('each native evidence mismatch and ambiguous query fails closed', () => {
  const mutations = [
    f => { f.custom.source.traceId = activation; }, f => { f.custom.source.method = 'POST'; }, f => { f.custom.source.path = '/api/backup'; },
    f => { f.custom.$metadata.requestId = 'different'; }, f => { f.custom.$metadata.rayId = '0000000000000000'; },
    f => { f.custom.source.activationId = secret; }, f => { delete f.custom.source.cold; },
    f => { f.native.$workers.cpuTimeMs = null; }, f => { f.native.$workers.wallTimeMs = -1; }, f => { f.native.$workers.outcome = 'canceled'; },
    f => { f.native.$workers.scriptVersion.id = activation; }, f => { f.native.$workers.executionModel = 'durableObject'; },
    f => { f.native.$workers.event.request.method = 'POST'; }, f => { f.native.$workers.event.request.path = '/api/backup'; },
    f => { f.native.$workers.event.request.url = 'https://invalid/api/backup'; },
    f => { f.native.$workers.event.response.status = 401; }, f => { f.native.$metadata.statusCode = 401; },
    f => { f.native.timestamp += 10000; }, f => { f.native.$workers.requestId = 'conflict'; },
    f => { f.native.$workers.truncated = true; }, f => { f.native.$metadata.service = secret; },
    f => { f.payload.result.statistics.abr_level = 2; }, f => { f.payload.result.events.series = [{ data: [{ sampleInterval: 2 }] }]; },
    f => { f.payload.result.events.count = 3; }, f => { f.payload.result.run.status = 'STARTED'; },
    f => { f.payload.result.events.events.push(structuredClone(f.native)); f.payload.result.events.count++; },
    f => { f.payload.result.events.events.push(structuredClone(f.custom)); f.payload.result.events.count++; },
    f => { f.payload.result.events.events = Array.from({ length: 100 }, () => structuredClone(f.native)); f.payload.result.events.count = 100; },
  ];
  for (const mutate of mutations) { const f = fixture(); mutate(f); assert.throws(() => normalize(f), { code: 'HOSTED_PERSISTED_PROOF_INVALID' }); }
});

test('reader sends one scoped dry query and retains no raw response or authentication content', async () => {
  const f = fixture(), calls = [];
  const result = await readPersistedNativeProof({ ...f, token: secret, fetcher: async (url, options) => {
    calls.push({ url, options }); return Response.json(f.payload);
  } });
  assert.equal(calls.length, 1); assert.equal(result.event.cpuTime, 0);
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.limit, 100); assert.equal(body.dry, true);
  assert.equal(body.timeframe.from, Date.parse(request.startedAt) - 5000); assert.equal(body.timeframe.to, Date.parse(request.endedAt) + 5000);
  assert.deepEqual(body.parameters.filters, [{ key: '$metadata.service', type: 'string', operation: 'eq', value: selected.worker },
    { key: '$metadata.rayId', type: 'string', operation: 'eq', value: 'a56d1e536f57c26b' }]);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(secret));
});

test('permission preflight grants no evidence credit, even with an empty valid result', async () => {
  let calls = 0;
  assert.deepEqual(await checkPersistedNativeAccess({ selected, token: secret, fetcher: async (_url, options) => {
    calls++; const body = JSON.parse(options.body); assert.equal(body.limit, 1); assert.equal(body.dry, true);
    assert.equal(body.parameters.filters[0].value, selected.worker); assert.match(body.parameters.filters[1].value, /^[a-f\d]{16}$/);
    return Response.json({ success: true, result: { run: { status: 'COMPLETED' }, events: { events: [] } } });
  } }), { authorized: true });
  assert.equal(calls, 1);
});

test('denied, invalid and hung responses fail exactly once with sanitized errors', async t => {
  for (const mode of ['denied', 'invalid', 'hang', 'transport', 'cancel']) await t.test(mode, async () => {
    const f = fixture(), controller = new AbortController(); let calls = 0;
    const fetcher = async () => {
      calls++;
      if (mode === 'denied') return Response.json({ success: false, errors: [{ message: secret }] }, { status: 403 });
      if (mode === 'invalid') return new Response(secret);
      if (mode === 'hang') return new Response(new ReadableStream({ start() {} }));
      if (mode === 'cancel') { controller.abort(); throw Object.assign(Error(secret), { name: 'AbortError' }); }
      throw Object.assign(Error(secret), { stack: secret, cause: Object.assign(Error(secret), { code: 'ECONNRESET' }) });
    };
    await assert.rejects(readPersistedNativeProof({ ...f, token: secret, fetcher, signal: controller.signal, timeoutMs: 15 }), error => {
      assert.doesNotMatch(JSON.stringify(error) + error.message + error.stack, new RegExp(secret)); return true;
    });
    assert.equal(calls, 1);
  });
});

test('unpinned targets and malformed client correlations fail before provider calls', async () => {
  const f = fixture(); let calls = 0;
  await assert.rejects(readPersistedNativeProof({ ...f, selected: { ...selected, worker: secret }, token: secret, fetcher: async () => { calls++; } }), { code: 'HOSTED_PERSISTED_PROOF_INVALID' });
  await assert.rejects(readPersistedNativeProof({ ...f, request: { ...request, serverTrace: secret }, token: secret, fetcher: async () => { calls++; } }), { code: 'HOSTED_PERSISTED_PROOF_INVALID' });
  assert.equal(calls, 0);
});

test('valid longer reads keep their complete interval and unsampled aliases agree', () => {
  const f = fixture(); f.request = { ...request, endedAt: '2026-11-07T14:45:22.823Z' };
  f.payload.result.events.series = [{ time: '2026-11-07T14:44:00Z', data: [{ interval: 1, sampleInterval: 1, aggregates: { _interval: 1 } }] }];
  const result = normalize(f);
  assert.equal(result.provenance.window.from, Date.parse(request.startedAt) - 5000);
  assert.equal(result.provenance.window.to, Date.parse(f.request.endedAt) + 5000);
  for (const method of ['POST', 'HEAD', 'OPTIONS', 'DELETE']) assert.throws(() => normalize({ ...f, request: { ...f.request, method } }), { code: 'HOSTED_PERSISTED_PROOF_INVALID' });
});

test('all documented sampling indicators fail closed, including nested query statistics and deprecated aliases', () => {
  const mutations = [
    f => { f.payload.result.run.statistics = { abr_level: 2 }; },
    f => { f.payload.result.events.series = [{ data: [{ interval: 2 }] }]; },
    f => { f.payload.result.events.series = [{ data: [{ sampleInterval: 1, interval: 2 }] }]; },
    f => { f.payload.result.events.series = [{ data: [{ aggregates: { _interval: 2 } }] }]; },
  ];
  for (const mutate of mutations) { const f = fixture(); mutate(f); assert.throws(() => normalize(f), { code: 'HOSTED_PERSISTED_PROOF_INVALID' }); }
});

test('all logical request markers must agree while identical source/metadata mirrors count once', () => {
  for (const change of [{ cold: true }, { traceId: activation }, { path: '/api/backup' }, { kind: 'object' }]) {
    const f = fixture(); f.custom.source = { message: [JSON.stringify(marker), JSON.stringify({ ...marker, ...change })] };
    assert.throws(() => normalize(f), { code: 'HOSTED_PERSISTED_PROOF_INVALID' });
  }
  const f = fixture(); f.custom.$metadata.message = JSON.stringify(marker);
  assert.equal(normalize(f).provenance.matchingMarkers, 1);
  f.custom.source = { message: [JSON.stringify(marker)] };
  assert.equal(normalize(f).provenance.matchingMarkers, 1);
  f.custom.$metadata.message = JSON.stringify({ ...marker, cold: true });
  assert.throws(() => normalize(f), { code: 'HOSTED_PERSISTED_PROOF_INVALID' });
});
