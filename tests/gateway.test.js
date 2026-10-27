import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

// Load the real gateway in Node. Only the Cloudflare base class is replaced;
// the native integration suite separately exercises the actual Worker/object.
const bundle = await build({ entryPoints: [fileURLToPath(new URL('../apps/api/worker.js', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent', plugins: [{ name: 'gateway-node-test', setup(context) {
    context.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'workers', namespace: 'test-runtime' }));
    context.onLoad({ filter: /.*/, namespace: 'test-runtime' }, () => ({ contents: 'export class DurableObject { constructor(_ctx, env) { this.env = env; } }', loader: 'js' }));
    context.onResolve({ filter: /^\.\/billing-v3\.js$/ }, () => ({ path: 'api', namespace: 'test-api' }));
    context.onLoad({ filter: /.*/, namespace: 'test-api' }, () => ({ contents: 'export default { fetch(request, env) { return globalThis.__gatewayTestBillingApi(request, env); } }', loader: 'js' }));
  } }] });
const moduleURL = 'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64');
const gateway = async t => {
  const markers = []; t.mock.method(console, 'info', line => markers.push(JSON.parse(line)));
  const loaded = await import(moduleURL + '#' + crypto.randomUUID());
  return { worker: loaded.default, HouseholdApi: loaded.HouseholdApi, markers };
};
function namespace(stubs) {
  const calls = { ids: [], gets: [], fetches: [] };
  const binding = { idFromName(name) { calls.ids.push(name); return 'server-owned-object'; }, get(id) {
    calls.gets.push(id); const stub = stubs[Math.min(calls.gets.length - 1, stubs.length - 1)];
    return { fetch(request) { calls.fetches.push(request); return stub(request); } };
  } };
  return { binding, calls };
}
const request = (path = '/api/v3/startup', options) => new Request('https://gateway.example.test' + path, options);
const objectReply = (body, options = {}) => new Response(body, { ...options, headers: { ...options.headers, 'X-Coliving-Trace': crypto.randomUUID() } });
globalThis.__gatewayTestBillingApi = () => { throw Error('Test billing API must be supplied explicitly.'); };

test('warm gateway reuses only the namespace object ID while preserving authentication, unique traces and response streaming', async t => {
  const { worker, markers } = await gateway(t), replies = [], seen = [];
  const ns = namespace([async forwarded => {
    assert.equal(forwarded.bodyUsed, false); assert.equal(forwarded.headers.get('authorization'), 'Bearer synthetic-token');
    assert.equal(forwarded.headers.get('x-coliving-actor'), 'owner');
    assert.equal(forwarded.method, 'POST'); assert.equal(await forwarded.text(), '{"commandId":"retained-id"}');
    assert.equal(forwarded.headers.get('x-coliving-trace'), '11111111-1111-4111-8111-111111111111');
    const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('streamed')); controller.close(); } });
    const reply = objectReply(body, { status: 202, statusText: 'Accepted', headers: { 'X-Object-Response': 'retained' } });
    seen.push(reply.headers.get('x-coliving-trace')); replies.push(reply); return reply;
  }]);
  for (let n = 0; n < 3; n++) {
    const incoming = request('/api/v3/commands', { method: 'POST', headers: { Authorization: 'Bearer synthetic-token', 'X-Coliving-Actor': 'owner',
      'X-Coliving-Trace': '11111111-1111-4111-8111-111111111111' }, body: '{"commandId":"retained-id"}' });
    const response = await worker.fetch(incoming, { HOUSEHOLD_API: ns.binding });
    assert.equal(ns.calls.fetches[n], incoming, 'the gateway forwards the original Request object');
    assert.equal(response, replies[n]); assert.equal(response.bodyUsed, false); assert.equal(response.headers.get('x-object-response'), 'retained');
    assert.equal(await response.text(), 'streamed');
  }
  assert.deepEqual(ns.calls.ids, ['household-api']); assert.deepEqual(ns.calls.gets, Array(3).fill('server-owned-object'));
  assert.equal(ns.calls.fetches.length, 3); assert.equal(new Set(seen).size, 3);
  assert.ok(seen.every(trace => /^[a-f\d-]{36}$/.test(trace) && trace !== '11111111-1111-4111-8111-111111111111'));
  assert.deepEqual(markers.map(row => row.cold), [true, false, false]); assert.equal(new Set(markers.map(row => row.activationId)).size, 1);
  assert.deepEqual(markers.map(row => row.traceId), seen);
});

test('namespace identity isolates cached IDs even when object names and IDs match across environments', async t => {
  const { worker } = await gateway(t), a = namespace([async () => objectReply('A')]), b = namespace([async () => objectReply('B')]);
  for (const [ns, expected] of [[a, 'A'], [b, 'B'], [a, 'A'], [b, 'B']]) assert.equal(await (await worker.fetch(request(), { HOUSEHOLD_API: ns.binding })).text(), expected);
  for (const ns of [a, b]) { assert.equal(ns.calls.ids.length, 1); assert.equal(ns.calls.gets.length, 2); assert.equal(ns.calls.fetches.length, 2); }
});

test('fetch failure returns one retryable response without retrying a write and the next request obtains a fresh stub', async t => {
  const { worker, markers } = await gateway(t), ns = namespace([async request => { await request.text(); throw Error('private storage failure'); }, async () => objectReply('recovered')]);
  const failed = await worker.fetch(request('/api/v3/commands', { method: 'POST', body: 'uncertain-commit' }), { HOUSEHOLD_API: ns.binding });
  assert.equal(failed.status, 503); assert.equal(failed.headers.get('retry-after'), '1'); assert.equal(failed.headers.get('x-coliving-trace'), markers[0].traceId);
  assert.equal((await failed.json()).code, 'UNAVAILABLE'); assert.equal(ns.calls.fetches.length, 1);
  assert.equal(await (await worker.fetch(request(), { HOUSEHOLD_API: ns.binding })).text(), 'recovered');
  assert.equal(await (await worker.fetch(request(), { HOUSEHOLD_API: ns.binding })).text(), 'recovered');
  assert.equal(ns.calls.ids.length, 2); assert.equal(ns.calls.gets.length, 3); assert.equal(ns.calls.fetches.length, 3);
});

test('a late failure from an old in-flight request does not evict a replacement ID entry', async t => {
  const { worker } = await gateway(t), rejects = [];
  const pending = () => new Promise((resolve, reject) => rejects.push(reject));
  const ns = namespace([pending, pending, async () => objectReply('replacement')]);
  const first = worker.fetch(request(), { HOUSEHOLD_API: ns.binding }), second = worker.fetch(request(), { HOUSEHOLD_API: ns.binding });
  assert.equal(rejects.length, 2); rejects[1](Error('first observed failure')); assert.equal((await second).status, 503);
  assert.equal(await (await worker.fetch(request(), { HOUSEHOLD_API: ns.binding })).text(), 'replacement');
  rejects[0](Error('late old failure')); assert.equal((await first).status, 503);
  assert.equal(await (await worker.fetch(request(), { HOUSEHOLD_API: ns.binding })).text(), 'replacement');
  assert.equal(ns.calls.ids.length, 2); assert.equal(ns.calls.gets.length, 4); assert.equal(ns.calls.fetches.length, 4);
});

test('binding lookup failures are not cached and static assets never initialize a stub', async t => {
  const { worker, markers } = await gateway(t);
  let ids = 0, gets = 0;
  const binding = { idFromName() { if (++ids === 1) throw Error('transient lookup failure'); return 'id'; }, get() { gets++; return { fetch: async () => objectReply('ready') }; } };
  assert.equal((await worker.fetch(request(), { HOUSEHOLD_API: binding })).status, 503);
  assert.equal(await (await worker.fetch(request(), { HOUSEHOLD_API: binding })).text(), 'ready'); assert.equal(ids, 2); assert.equal(gets, 1);
  const logs = markers.length, asset = new Response('asset'); let forwarded;
  const incoming = request('/apiary'); assert.equal(await worker.fetch(incoming, { ASSETS: { fetch(value) { forwarded = value; return asset; } } }), asset);
  assert.equal(forwarded, incoming); assert.equal(markers.length, logs); assert.equal((await worker.fetch(request('/missing'), {})).status, 404);
  assert.equal((await worker.fetch(request(), {})).status, 503);
});

test('a fresh-stub lookup failure evicts its cached ID without retrying within the same request', async t => {
  const { worker } = await gateway(t); let ids = 0, gets = 0, fetches = 0;
  const binding = { idFromName() { ids++; return 'same-immutable-id'; }, get() {
    if (++gets === 1) throw Error('transient stub factory failure');
    return { fetch: async () => { fetches++; return objectReply('ready'); } };
  } };
  assert.equal((await worker.fetch(request(), { HOUSEHOLD_API: binding })).status, 503);
  assert.equal(ids, 1); assert.equal(gets, 1); assert.equal(fetches, 0);
  for (let n = 0; n < 2; n++) assert.equal(await (await worker.fetch(request(), { HOUSEHOLD_API: binding })).text(), 'ready');
  assert.equal(ids, 2); assert.equal(gets, 3); assert.equal(fetches, 2);
});

test('concurrent requests snapshot cold state before awaiting and correlate out-of-order responses', async t => {
  const { worker, markers } = await gateway(t), resolves = [], ns = namespace([() => new Promise(resolve => resolves.push(resolve))]);
  const incomingFirst = request(), incomingSecond = request(), first = worker.fetch(incomingFirst, { HOUSEHOLD_API: ns.binding }), second = worker.fetch(incomingSecond, { HOUSEHOLD_API: ns.binding });
  assert.deepEqual(ns.calls.fetches, [incomingFirst, incomingSecond]); assert.equal(markers.length, 0);
  const secondReply = objectReply('second'); resolves[1](secondReply); assert.equal(await second, secondReply);
  const firstReply = objectReply('first'); resolves[0](firstReply); assert.equal(await first, firstReply);
  assert.deepEqual(markers.map(row => row.cold), [false, true]);
  assert.deepEqual(markers.map(row => row.traceId), [secondReply.headers.get('x-coliving-trace'), firstReply.headers.get('x-coliving-trace')]);
  assert.equal(markers[0].activationId, markers[1].activationId); assert.equal(ns.calls.ids.length, 1); assert.equal(ns.calls.gets.length, 2);
});

test('missing or invalid private response traces fail safely after one uncertain write without automatic retries', async t => {
  const { worker, markers } = await gateway(t);
  for (const value of [null, 'caller-secret', '11111111-1111-1111-8111-111111111111']) {
    const replies = [], ns = namespace([async forwarded => {
      assert.equal(await forwarded.text(), 'uncertain-write');
      const response = new Response('private-success-body', { status: 200, headers: value ? { 'X-Coliving-Trace': value } : {} }); replies.push(response); return response;
    }, async () => objectReply('recovered')]);
    const response = await worker.fetch(request('/api/v3/commands', { method: 'POST', body: 'uncertain-write' }), { HOUSEHOLD_API: ns.binding });
    assert.equal(response.status, 503); assert.equal((await response.json()).code, 'UNAVAILABLE'); assert.equal(ns.calls.fetches.length, 1);
    assert.equal(response.headers.get('x-coliving-trace'), markers.at(-1).traceId); assert.notEqual(response.headers.get('x-coliving-trace'), value);
    assert.equal(replies[0].bodyUsed, false, 'validation does not read an uncertain response body');
    assert.equal(await (await worker.fetch(request(), { HOUSEHOLD_API: ns.binding })).text(), 'recovered'); assert.equal(ns.calls.ids.length, 2); assert.equal(ns.calls.gets.length, 2);
  }
});

test('the real object entrypoint stamps its own trace before API reads while preserving incremental POST and response streams', async t => {
  const { worker, HouseholdApi, markers } = await gateway(t), env = { synthetic: true }; let entered, requestController, forwardedToApi, returnedByObject;
  const apiEntered = new Promise(resolve => { entered = resolve; });
  t.mock.method(globalThis, '__gatewayTestBillingApi', async (forwarded, actualEnv) => {
    forwardedToApi = forwarded; assert.equal(actualEnv, env); assert.equal(forwarded.headers.get('authorization'), 'Bearer synthetic-owner-token');
    assert.equal(forwarded.headers.get('x-coliving-actor'), 'owner'); assert.equal(forwarded.bodyUsed, false); entered();
    const bytes = new Uint8Array(await forwarded.arrayBuffer()); assert.deepEqual([...bytes], [0, 1, 255, 128, 10, 9]);
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }), { status: 202, statusText: 'Accepted', headers: { 'X-Object-Response': 'retained' } });
  });
  const object = new HouseholdApi({}, env), ns = namespace([async incoming => { returnedByObject = await object.fetch(incoming); return returnedByObject; }]);
  const incoming = request('/api/v3/commands', { method: 'POST', duplex: 'half', headers: { Authorization: 'Bearer synthetic-owner-token', 'X-Coliving-Actor': 'owner', 'X-Coliving-Trace': '11111111-1111-4111-8111-111111111111' },
    body: new ReadableStream({ type: 'bytes', start(controller) { requestController = controller; controller.enqueue(Uint8Array.from([0, 1, 255])); } }) });
  const pending = worker.fetch(incoming, { HOUSEHOLD_API: ns.binding }); await apiEntered;
  assert.equal(ns.calls.fetches[0], incoming); assert.notEqual(forwardedToApi, incoming);
  assert.equal(incoming.headers.get('x-coliving-trace'), '11111111-1111-4111-8111-111111111111');
  const generated = forwardedToApi.headers.get('x-coliving-trace'); assert.match(generated, /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/); assert.notEqual(generated, incoming.headers.get('x-coliving-trace'));
  assert.deepEqual(markers.map(row => row.kind), ['object']);
  requestController.enqueue(Uint8Array.from([128, 10, 9])); requestController.close(); const response = await pending;
  assert.equal(response, returnedByObject); assert.equal(response.bodyUsed, false); assert.equal(response.status, 202); assert.equal(response.statusText, 'Accepted');
  assert.equal(response.headers.get('x-object-response'), 'retained'); assert.equal(response.headers.get('x-coliving-trace'), generated);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [0, 1, 255, 128, 10, 9]);
  assert.deepEqual(markers.map(row => row.kind), ['object', 'gateway']); assert.ok(markers.every(row => row.traceId === generated && row.cold === true));
});
