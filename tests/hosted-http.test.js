import test from 'node:test';
import assert from 'node:assert/strict';
import { readHostedJson, fetchHosted } from '../tools/verification/hosted-http.js';

test('complete JSON body is bounded by size and validated', async () => {
  assert.deepEqual(await readHostedJson(Response.json({ ok: true })), { ok: true });
  await assert.rejects(readHostedJson(new Response('123456'), { maxBytes: 5 }), /RESPONSE_TOO_LARGE/);
  await assert.rejects(readHostedJson(new Response('{')), /INVALID_JSON_RESPONSE/);
});

test('headers followed by a hung body and hung cancellation cannot hold a report', async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({ pull() { return new Promise(() => {}); }, cancel() {
    cancelled = true; return new Promise(() => {});
  } }));
  const began = performance.now();
  await assert.rejects(readHostedJson(response, { timeoutMs: 30 }));
  assert.equal(cancelled, true);
  assert.ok(performance.now() - began < 1000);
});

test('Node fetch cause codes survive without URLs, addresses or raw exception text', async () => {
  const error = await fetchHosted(async () => {
    throw Object.assign(new TypeError('private URL and identity'), {
      cause: Object.assign(new Error('private IP address'), { code: 'ECONNRESET' }),
    });
  }, 'https://example.test/private', {}).catch(error => error);
  assert.equal(error.code, 'HTTP_ECONNRESET');
  assert.equal(error.cause, undefined);
  assert.doesNotMatch(String(error) + JSON.stringify(error), /private|identity|address/);
});

test('body socket failures and unknown fetch failures have fixed sanitized codes', async () => {
  const body = new ReadableStream({ pull(controller) {
    controller.error(Object.assign(new TypeError('secret body failure'), { cause: { code: 'UND_ERR_SOCKET' } }));
  } });
  await assert.rejects(readHostedJson(new Response(body)), { code: 'HTTP_UND_ERR_SOCKET' });
  await assert.rejects(fetchHosted(async () => { throw Error('untrusted remote text'); }, 'https://example.test', {}), { code: 'HTTP_FETCH_FAILED' });
});
