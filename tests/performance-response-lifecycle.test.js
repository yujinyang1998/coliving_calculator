import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { observeHostedApiReads, recordHostedTeardownFailure } from './e2e/performance-pass-hosted.mjs';
import { runtimeDirectory, browserExecutable } from './e2e/performance-pass-shared.mjs';

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const value = { apiVersion: 3, actor: 'fictional-owner', environment: 'staging', data: {} };
function fixture(options = {}) {
  const page = new EventEmitter(), counters = { apiErrors: 0 }, errors = [], accepted = [];
  let closed = false, dropped = 0;
  const request = { url: () => 'https://staging.example.test/api/v3/startup?memberId=private-person', method: () => 'GET',
    allHeaders: options.headers || (async () => ({ authorization: 'Bearer private-token' })), failure: () => ({ errorText: 'net::ERR_ABORTED' }) };
  const context = { async close() { closed = true; await options.closing?.(page, request); } };
  const observer = observeHostedApiReads({ page, context, origin: 'https://staging.example.test', role: 'owner', width: 1280,
    counters, errors, accept: (...args) => accepted.push(args), onDetailDropped: () => { dropped++; }, closeQuietMs: 0, timeoutMs: options.timeoutMs || 1000,
    settleBackground: options.settleBackground || (async () => {}), afterSettle: options.afterSettle });
  const respond = (json = async () => value, status = 200) => page.emit('response', { request: () => request, status: () => status, json });
  return { page, request, observer, counters, errors, accepted, respond, get closed() { return closed; }, get dropped() { return dropped; } };
}

test('context teardown waits for a late response, its full JSON body and asynchronous request headers', async () => {
  const body = deferred(), headers = deferred(), h = fixture({ headers: () => headers.promise });
  h.page.emit('request', h.request);
  const closing = h.observer.close();
  await pause(10); assert.equal(h.closed, false, 'an in-flight request is tracked before response headers exist');
  h.respond(() => body.promise);
  await pause(10); assert.equal(h.closed, false, 'JSON parsing is still pending');
  body.resolve(value); h.page.emit('requestfinished', h.request);
  await pause(10); assert.equal(h.closed, false, 'network completion does not mean observer header collection has finished');
  headers.resolve({ authorization: 'Bearer private-token' }); await closing;
  assert.equal(h.closed, true); assert.equal(h.accepted.length, 1); assert.equal(h.counters.apiErrors, 0); assert.deepEqual(h.errors, []);
});

test('context teardown also waits for complete auxiliary response-body evidence', async () => {
  const proof = deferred(), h = fixture({ afterSettle: () => proof.promise });
  const closing = h.observer.close();
  await pause(10); assert.equal(h.closed, false);
  proof.resolve(); await closing; assert.equal(h.closed, true);
});

test('JSON and header observer failures retain their exact stage without exposing private content', async () => {
  const json = fixture(); json.page.emit('request', json.request);
  json.respond(async () => { throw new SyntaxError('Unexpected private-email@example.test / body content / private-token'); });
  json.page.emit('requestfinished', json.request); await json.observer.close();
  assert.equal(json.counters.apiErrors, 1); assert.equal(json.errors[0].stage, 'response-json'); assert.equal(json.errors[0].errorKind, 'INVALID_JSON');
  const headers = fixture({ headers: async () => { throw new Error('request.allHeaders: Target page, context or browser has been closed'); } });
  headers.page.emit('request', headers.request); headers.respond(); headers.page.emit('requestfinished', headers.request);
  await headers.observer.close();
  assert.equal(headers.counters.apiErrors, 1); assert.equal(headers.errors[0].stage, 'request-headers'); assert.equal(headers.errors[0].errorKind, 'TARGET_CLOSED');
  assert.equal(headers.errors[0].duringContextClose, false);
  const details = JSON.stringify([...json.errors, ...headers.errors]);
  assert.doesNotMatch(details, /private-email|private-person|private-token|body content/);
});

test('real cancellation, non-200 responses and a drain timeout remain failing outcomes', async () => {
  const cancelled = fixture(); cancelled.page.emit('request', cancelled.request); cancelled.page.emit('requestfailed', cancelled.request);
  await cancelled.observer.close(); assert.equal(cancelled.counters.apiErrors, 1); assert.equal(cancelled.errors[0].errorKind, 'REQUEST_CANCELLED');
  const http = fixture(); http.page.emit('request', http.request); http.respond(async () => value, 503); http.page.emit('requestfinished', http.request);
  await http.observer.close(); assert.equal(http.counters.apiErrors, 1); assert.equal(http.errors[0].status, 503); assert.equal(http.errors[0].errorKind, 'HTTP_STATUS');
  const timeout = fixture({ timeoutMs: 30, closing: (page, request) => page.emit('requestfailed', request) });
  timeout.page.emit('request', timeout.request);
  await assert.rejects(timeout.observer.close(), /did not settle/);
  assert.equal(timeout.counters.apiErrors, 1); assert.equal(timeout.errors[0].stage, 'context-drain'); assert.equal(timeout.errors[0].errorKind, 'TIMEOUT');
});

test('a request that starts during context closure remains an observed failure', async () => {
  const h = fixture({ closing: (page, request) => {
    page.emit('request', request);
    page.emit('response', { request: () => request, status: () => 200, json: async () => { throw new Error('Target page, context or browser has been closed'); } });
    page.emit('requestfailed', request);
  } });
  await h.observer.close();
  assert.equal(h.counters.apiErrors, 1); assert.equal(h.errors[0].duringContextClose, true);
  assert.equal(h.errors[0].errorKind, 'REQUEST_CANCELLED'); assert.equal(h.accepted.length, 0);
});

test('diagnostic storage is bounded while all failed requests remain counted', async () => {
  const h = fixture();
  for (let index = 0; index < 113; index++) {
    const request = { ...h.request };
    h.page.emit('request', request);
    h.page.emit('response', { request: () => request, status: () => 503, json: async () => value });
    h.page.emit('requestfinished', request);
  }
  await h.observer.close();
  assert.equal(h.counters.apiErrors, 113); assert.equal(h.errors.length, 100); assert.equal(h.dropped, 13);
});

test('a context-close failure fails the run without replacing its primary failure classification', async () => {
  const h = fixture({ closing: () => { throw new Error('Synthetic context close failure'); } });
  await assert.rejects(h.observer.close(), /Synthetic context close failure/);
  const report = { status: 'failed', failure: 'HOSTED_TIMING_FAILED' };
  recordHostedTeardownFailure(report);
  assert.equal(report.failure, 'HOSTED_TIMING_FAILED'); assert.equal(report.teardownFailures, 1);
  const otherwisePassed = { status: 'passed' }; recordHostedTeardownFailure(otherwisePassed);
  assert.equal(otherwisePassed.status, 'failed'); assert.equal(otherwisePassed.failure, 'HOSTED_TEARDOWN_FAILED');
});

test('a background scheduling barrier must finish before context closure and a timeout remains a failure', async () => {
  const boundary = deferred(), h = fixture({ settleBackground: () => boundary.promise });
  const settling = h.observer.settle(); await pause(20); assert.equal(h.closed, false);
  boundary.resolve(); await settling; assert.equal(h.closed, false, 'settlement can prepare a reload without closing the context');
  await h.observer.close(); assert.equal(h.closed, true);
  const blocked = fixture({ settleBackground: () => new Promise(() => {}), timeoutMs: 30 });
  await assert.rejects(blocked.observer.close(), { code: 'HOSTED_BACKGROUND_TIMEOUT' });
  assert.equal(blocked.closed, true, 'failed settlement still closes resources, while the caller retains the failure');
});

test('real Chromium keeps delayed response-body collection alive until the local request finishes', async t => {
  if (!existsSync(path.join(runtimeDirectory, 'package.json')) || !existsSync(browserExecutable)) return t.skip('Configured Playwright/Chromium runtime is unavailable.');
  const playwright = createRequire(path.join(runtimeDirectory, 'package.json'))('playwright');
  const requested = deferred(); let heldResponse;
  const server = createServer((request, response) => {
    if (request.url === '/api/v3/startup') { heldResponse = response; requested.resolve(); return; }
    response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<script>fetch("/api/v3/startup").then(response=>response.json())</script>Local fixture');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await playwright.chromium.launch({ headless: true, executablePath: browserExecutable });
  t.after(async () => { heldResponse?.destroy(); await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const context = await browser.newContext(), page = await context.newPage();
  const counters = { apiErrors: 0 }, errors = [], accepted = [];
  let closed = false; context.on('close', () => { closed = true; });
  const observer = observeHostedApiReads({ page, context, origin, role: 'owner', width: 1280, counters, errors,
    accept: response => accepted.push(response), closeQuietMs: 0, timeoutMs: 5000 });
  await page.goto(origin); await requested.promise;
  const closing = observer.close(); await pause(30); assert.equal(closed, false);
  heldResponse.writeHead(200, { 'Content-Type': 'application/json' }); heldResponse.write('{"apiVersion":3,"data":');
  await pause(30); assert.equal(closed, false);
  heldResponse.end('{}}'); await closing;
  assert.equal(closed, true); assert.equal(accepted.length, 1); assert.equal(counters.apiErrors, 0); assert.deepEqual(errors, []);
});

test('real Chromium settles frame/idle and 1500ms fallback warmups without losing late sequential reads', async t => {
  if (!existsSync(path.join(runtimeDirectory, 'package.json')) || !existsSync(browserExecutable)) return t.skip('Configured Playwright/Chromium runtime is unavailable.');
  const playwright = createRequire(path.join(runtimeDirectory, 'package.json'))('playwright');
  let reads = 0;
  const server = createServer((request, response) => {
    if (request.url.startsWith('/api/v3/period')) {
      reads++; response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"apiVersion":3,"data":{}}'); return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(request.url === '/idle'
      ? '<script>requestAnimationFrame(()=>requestIdleCallback(async()=>{await new Promise(resolve=>setTimeout(resolve,250));await fetch("/api/v3/period?part=first").then(response=>response.json());await fetch("/api/v3/period?part=second").then(response=>response.json())},{timeout:1500}))</script>Ready before idle work'
      : '<script>window.requestIdleCallback=undefined;requestAnimationFrame(()=>setTimeout(()=>fetch("/api/v3/period").then(response=>response.json()),1500))</script>Ready before fallback warmup');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await playwright.chromium.launch({ headless: true, executablePath: browserExecutable });
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  for (const mode of ['fallback', 'idle']) {
    reads = 0;
    const context = await browser.newContext(), page = await context.newPage(), counters = { apiErrors: 0 }, errors = [], accepted = [];
    let closed = false; context.on('close', () => { closed = true; });
    const observer = observeHostedApiReads({ page, context, origin, role: 'owner', width: 1280, counters, errors,
      accept: response => accepted.push(response), timeoutMs: 5000 });
    await page.goto(origin + '/' + mode); const closing = observer.close();
    await pause(150); assert.equal(closed, false); assert.equal(reads, 0, 'the app is ready while its scheduled read has not started');
    await closing;
    const expected = mode === 'fallback' ? 1 : 2;
    assert.equal(closed, true); assert.equal(reads, expected); assert.equal(accepted.length, expected);
    assert.equal(counters.apiErrors, 0); assert.deepEqual(errors, []);
  }
});

test('real Chromium finishes scheduled Home reads before an immediately requested document reload', async t => {
  if (!existsSync(path.join(runtimeDirectory, 'package.json')) || !existsSync(browserExecutable)) return t.skip('Configured Playwright/Chromium runtime is unavailable.');
  const playwright = createRequire(path.join(runtimeDirectory, 'package.json'))('playwright');
  let reads = 0, documents = 0;
  const server = createServer((request, response) => {
    if (request.url.startsWith('/api/v3/period')) {
      reads++; response.writeHead(200, { 'Content-Type': 'application/json' }); response.write('{"apiVersion":3,"data":');
      setTimeout(() => response.end('{}}'), 100); return;
    }
    if (request.url !== '/') { response.writeHead(204); response.end(); return; }
    documents++; response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(`<body>Ready<script>
      if (!sessionStorage.getItem('performance-pass-reload')) {
        window.requestIdleCallback=undefined;
        window.homeWarmupFinished=false;
        window.addEventListener('pagehide',()=>sessionStorage.setItem('warmup-before-dispose',String(window.homeWarmupFinished)));
        requestAnimationFrame(()=>setTimeout(async()=>{
          await fetch('/api/v3/period?part=first').then(response=>response.json());
          await fetch('/api/v3/period?part=second').then(response=>response.json());
          window.homeWarmupFinished=true;
        },1500));
      }
    </script></body>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await playwright.chromium.launch({ headless: true, executablePath: browserExecutable });
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const context = await browser.newContext(), page = await context.newPage(), counters = { apiErrors: 0 }, errors = [], accepted = [], finished = [];
  page.on('requestfinished', request => { if (request.url().includes('/api/v3/period')) finished.push(request.url()); });
  const observer = observeHostedApiReads({ page, context, origin, role: 'owner', width: 1280, counters, errors,
    accept: response => accepted.push(response), timeoutMs: 5000 });
  await page.goto(origin);
  assert.equal(await page.locator('body').innerText(), 'Ready'); assert.equal(reads, 0);
  const reloading = (async () => {
    await observer.settle();
    assert.equal(accepted.length, 2, 'both response bodies and request headers are inspected before disposal');
    assert.equal(finished.length, 2);
    await page.evaluate(() => sessionStorage.setItem('performance-pass-reload', '1'));
    await page.reload();
  })();
  await pause(150); assert.equal(documents, 1); assert.equal(reads, 0, 'the ready page is retained for its scheduled Home work');
  await reloading;
  assert.equal(documents, 2); assert.equal(reads, 2);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('warmup-before-dispose')), 'true');
  await observer.close();
  assert.equal(counters.apiErrors, 0); assert.deepEqual(errors, []);
});


test('hung bodies, auxiliary proof and context close all finish as failures within bounded teardown', async () => {
  const body = fixture({ timeoutMs: 30 }); body.page.emit('request', body.request);
  body.respond(() => new Promise(() => {})); body.page.emit('requestfinished', body.request);
  const began = Date.now(); await assert.rejects(body.observer.close());
  assert.ok(Date.now() - began < 500); assert.equal(body.counters.apiErrors, 1);
  const proof = fixture({ timeoutMs: 30, afterSettle: () => new Promise(() => {}) });
  await assert.rejects(proof.observer.close()); assert.equal(proof.closed, true);
  const close = fixture({ timeoutMs: 30, closing: () => new Promise(() => {}) });
  await assert.rejects(close.observer.close());
});

test('an auxiliary proof failure stays primary when context cleanup also fails', async () => {
  const h = fixture({ afterSettle: async () => { throw Object.assign(new Error('Primary proof failure'), { code: 'PRIMARY' }); },
    closing: async () => { throw new Error('Secondary cleanup failure'); } });
  await assert.rejects(h.observer.close(), { code: 'PRIMARY' });
});
