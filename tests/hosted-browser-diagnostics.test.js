import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readHostedBrowserJson, observeHostedApiReads } from '../tools/verification/hosted-browser.mjs';
import { installHostedDiagnostics, DIAGNOSTIC_HEADER } from '../tools/verification/hosted-diagnostics.js';
import { resolveBrowserRuntime } from '../tools/browser-runtime.js';

const serverTrace = '11111111-1111-4111-8111-111111111111';
const secret = 'private-identity-password-body-cookie-token';
function diagnostics(t, origin) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hosted-browser-diagnostics-')));
  const output = join(root, '.private/events.jsonl');
  const session = installHostedDiagnostics({ root, output, origins: new Map([[origin, 'staging']]), env: {} });
  t.after(() => { session.close(); rmSync(root, { recursive: true, force: true }); });
  return { output, session, events() { return readFileSync(output, 'utf8').trim().split('\n').filter(Boolean).map(row => JSON.parse(row)); } };
}
const counts = () => ({ attempted: 0, completed: 0, failed: 0 });

test('API backup transport rejection is recorded once without inventing headers or exposing error text', async t => {
  const origin = 'https://staging.example.test', d = diagnostics(t, origin), reads = counts();
  let attempts = 0, failures = 0;
  const cause = Object.assign(Error(secret), { code: 'ECONNRESET' });
  await assert.rejects(readHostedBrowserJson({ origin, counts: reads, onFailure() { failures++; },
    headers: { Authorization: 'Bearer ' + secret }, request: { async get(url, options) {
      attempts++; assert.equal(url, origin + '/api/backup'); assert.equal(options.maxRetries, 0); assert.ok(options.signal instanceof AbortSignal);
      assert.equal(options.headers.authorization, 'Bearer ' + secret); assert.match(options.headers[DIAGNOSTIC_HEADER.toLowerCase()], /^[a-f\d-]{36}$/);
      throw cause;
    } } }), { code: 'ECONNRESET' });
  assert.equal(attempts, 1); assert.equal(failures, 1); assert.deepEqual(reads, { attempted: 1, completed: 0, failed: 1 });
  const events = d.events(), last = events.filter(row => row.kind === 'request').at(-1);
  assert.equal(last.stage, 'failure'); assert.equal(last.apiResponseReturned, false); assert.equal(last.failurePhase, 'api-get-start');
  assert.equal(events.some(row => row.headersObserved === true), false);
  assert.doesNotMatch(readFileSync(d.output, 'utf8'), new RegExp(secret));
});

test('HTTP denial, JSON parsing and projection failures retain distinct backup stages and exact counters', async t => {
  const origin = 'https://staging.example.test', d = diagnostics(t, origin);
  for (const [kind, expectedStage] of [['denied', 'api-response-returned'], ['json', 'json-parse'], ['projection', 'projection']]) {
    const reads = counts(); let disposed = 0, failures = 0;
    const response = { status: () => kind === 'denied' ? 403 : 200, headers: () => ({ 'x-coliving-trace': serverTrace, 'set-cookie': secret }),
      body: async () => Buffer.from(kind === 'json' ? '{' : JSON.stringify({ private: secret })), dispose: async () => { disposed++; } };
    await assert.rejects(readHostedBrowserJson({ origin, counts: reads, request: { get: async () => response }, onFailure() { failures++; },
      onResponse(value) { if (value.status() !== 200) throw Object.assign(Error(secret), { code: 'HTTP_STATUS' }); },
      validate() { throw Object.assign(Error(secret), { code: 'HTTP_PROJECTION_FAILED' }); } }));
    const last = d.events().filter(row => row.kind === 'request').at(-1);
    assert.equal(last.stage, 'failure'); assert.equal(last.failurePhase, expectedStage); assert.equal(last.apiResponseReturned, true);
    assert.equal(disposed, 1); assert.equal(failures, 1); assert.deepEqual(reads, { attempted: 1, completed: 0, failed: 1 });
  }
  assert.doesNotMatch(readFileSync(d.output, 'utf8'), new RegExp(secret));
});

test('a hung API backup remains bounded and cleanup cannot replace the first failure or double-count it', async t => {
  const origin = 'https://staging.example.test', d = diagnostics(t, origin), reads = counts(); let failures = 0;
  const response = { status: () => 200, headers: () => ({}), body: () => new Promise(() => {}), dispose: async () => {} };
  await assert.rejects(readHostedBrowserJson({ origin, counts: reads, timeoutMs: 30, request: { get: async () => response }, onFailure() { failures++; } }), { code: 'HOSTED_OPERATION_TIMEOUT' });
  assert.equal(failures, 1); assert.deepEqual(reads, { attempted: 1, completed: 0, failed: 1 });
  const last = d.events().filter(row => row.kind === 'request').at(-1); assert.equal(last.failurePhase, 'body-buffer-start');
});

test('browser spans cover Firebase status without reading tokens and app nonce injection preserves authoritative trace', async t => {
  const origin = 'https://staging.example.test', d = diagnostics(t, origin), page = new EventEmitter();
  const counters = { apiErrors: 0 }, errors = []; let accepted = 0, authBodyReads = 0;
  const observer = observeHostedApiReads({ page, context: { close: async () => {} }, origin, role: 'owner', width: 1280, counters, errors,
    accept() { accepted++; }, closeQuietMs: 0, settleBackground: async () => {} });
  const app = { url: () => origin + '/api/v3/startup?private=' + secret, method: () => 'GET', allHeaders: async () => ({ authorization: 'Bearer ' + secret }) };
  const auth = { url: () => 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + secret, method: () => 'POST' };
  const headers = await observer.requestHeaders(app, { Authorization: 'Bearer ' + secret, 'X-Coliving-Trace': serverTrace });
  assert.equal(headers['x-coliving-trace'], serverTrace); assert.ok(headers[DIAGNOSTIC_HEADER.toLowerCase()]);
  const authHeaders = { 'Content-Type': 'application/json' }; assert.equal(await observer.requestHeaders(auth, authHeaders), authHeaders);
  page.emit('request', auth); page.emit('response', { request: () => auth, status: () => 400, headers: () => ({}), json: async () => { authBodyReads++; return { idToken: secret }; } }); page.emit('requestfinished', auth);
  page.emit('request', app); page.emit('response', { request: () => app, status: () => 200, headers: () => ({ 'x-coliving-trace': serverTrace }), json: async () => ({ apiVersion: 3, data: {} }) }); page.emit('requestfinished', app);
  await observer.close();
  assert.equal(accepted, 1); assert.equal(authBodyReads, 0); assert.equal(counters.apiErrors, 0);
  const events = d.events(); assert.ok(events.some(row => row.transport === 'firebase-browser' && row.status === 400));
  assert.equal(events.filter(row => row.kind === 'request' && ['end','failure'].includes(row.stage)).length, 2);
  assert.doesNotMatch(readFileSync(d.output, 'utf8'), new RegExp(secret));
});

test('real Playwright APIRequestContext exposes early headers through the existing Node transport, with no retry', { timeout: 20000 }, async t => {
  const config = resolveBrowserRuntime({ allowMissing: true });
  if (!existsSync(config.executablePath)) return t.skip('Pinned Chromium is unavailable.');
  const runtime = createRequire(join(config.moduleDir, 'package.json'))('playwright');
  let mode = 'complete', requests = 0;
  const server = createServer((request, response) => {
    requests++;
    if (mode === 'before-headers') { request.socket.resetAndDestroy(); return; }
    if (mode === 'after-headers') {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '10000', 'X-Coliving-Trace': serverTrace }); response.flushHeaders(); response.write('{"private":"' + secret + '"');
      setTimeout(() => request.socket.resetAndDestroy(), 10); return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json', 'X-Coliving-Trace': serverTrace }); response.end(JSON.stringify({ ok: true, private: secret }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`, d = diagnostics(t, origin);
  const browserServer = await runtime.chromium.launchServer({ headless: true, executablePath: config.executablePath, host: '127.0.0.1' });
  const browser = await runtime.chromium.connect(browserServer.wsEndpoint()), context = await browser.newContext();
  t.after(async () => { await browser.close(); await browserServer.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const invoke = () => readHostedBrowserJson({ origin, request: context.request, headers: { Authorization: 'Bearer ' + secret }, timeoutMs: 3000 });
  const complete = await invoke(); assert.equal(complete.ok, true);
  mode = 'before-headers'; const beforeRequestCount = requests; await assert.rejects(invoke()); assert.equal(requests - beforeRequestCount, 1);
  let events = d.events(), requestIds = [...new Set(events.filter(row => row.kind === 'request').map(row => row.id))], id = requestIds.at(-1);
  const before = events.filter(row => row.id === id);
  assert.ok(before.some(row => row.stage === 'socket' && row.socketReused === true), 'the successful first GET left a reusable socket');
  assert.equal(before.some(row => row.headersObserved === true), false); assert.equal(before.at(-1).apiResponseReturned, false);
  mode = 'after-headers'; const afterRequestCount = requests; await assert.rejects(invoke()); assert.equal(requests - afterRequestCount, 1);
  events = d.events(); requestIds = [...new Set(events.filter(row => row.kind === 'request').map(row => row.id))]; id = requestIds.at(-1);
  const after = events.filter(row => row.id === id);
  assert.ok(after.some(row => row.stage === 'response-headers' && row.status === 200 && row.headersObserved === true && row.serverTrace === serverTrace));
  assert.ok(after.some(row => row.bodyComplete === false)); assert.equal(after.at(-1).apiResponseReturned, false);
  assert.doesNotMatch(readFileSync(d.output, 'utf8'), new RegExp(secret));
});

test('real Chromium route injection correlates app reads without changing authentication or server trace', { timeout: 10000 }, async t => {
  const config = resolveBrowserRuntime({ allowMissing: true });
  if (!existsSync(config.executablePath)) return t.skip('Pinned Chromium is unavailable.');
  const runtime = createRequire(join(config.moduleDir, 'package.json'))('playwright');
  let received;
  const server = createServer((request, response) => {
    if (request.url.startsWith('/api/')) {
      received = request.headers;
      response.writeHead(200, { 'Content-Type': 'application/json', 'X-Coliving-Trace': serverTrace }); response.end('{"apiVersion":3,"data":{}}'); return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' }); response.end(`<script>fetch('/api/v3/startup',{headers:{Authorization:'Bearer ${secret}','X-Coliving-Trace':'${serverTrace}'}}).then(r=>r.json())</script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`, d = diagnostics(t, origin);
  const browser = await runtime.chromium.launch({ headless: true, executablePath: config.executablePath }), context = await browser.newContext();
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  let observer, accepted = 0;
  await context.route(url => url.pathname.startsWith('/api/'), async route => route.continue({ headers: await observer.requestHeaders(route.request(), await route.request().allHeaders()) }));
  const page = await context.newPage(), counters = { apiErrors: 0 }, errors = [];
  observer = observeHostedApiReads({ page, context, origin, role: 'owner', width: 1280, counters, errors, accept() { accepted++; }, closeQuietMs: 0, settleBackground: async () => {} });
  await page.goto(origin); await page.waitForFunction(() => document.readyState === 'complete'); await observer.close();
  assert.equal(accepted, 1); assert.equal(counters.apiErrors, 0); assert.equal(received.authorization, 'Bearer ' + secret); assert.equal(received['x-coliving-trace'], serverTrace);
  assert.match(received[DIAGNOSTIC_HEADER.toLowerCase()], /^[a-f\d-]{36}$/);
  const events = d.events(); assert.ok(events.some(row => row.id === received[DIAGNOSTIC_HEADER.toLowerCase()] && row.transport === 'chromium' && row.serverTrace === serverTrace));
  assert.doesNotMatch(readFileSync(d.output, 'utf8'), new RegExp(secret));
});

test('backup disposal failure cannot replace its HTTP failure or count the read twice', async t => {
  const origin = 'https://staging.example.test', d = diagnostics(t, origin), reads = counts();
  const primary = Object.assign(Error('HTTP_STATUS'), { code: 'HTTP_STATUS' });
  await assert.rejects(readHostedBrowserJson({ origin, counts: reads, request: { get: async () => ({
    status: () => 403, headers: () => ({}), dispose: async () => { throw Object.assign(Error('ECONNRESET'), { code: 'ECONNRESET' }); },
  }) }, onResponse() { throw primary; } }), error => error === primary);
  assert.deepEqual(reads, { attempted: 1, completed: 0, failed: 1 });
  const last = d.events().filter(row => row.kind === 'request').at(-1); assert.equal(last.failurePhase, 'api-response-returned'); assert.equal(last.errorCode, 'HTTP_STATUS');
});
