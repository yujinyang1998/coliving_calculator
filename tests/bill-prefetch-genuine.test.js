import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { localProxy, parseGenuineServerTiming } from './e2e/bill-prefetch-genuine.mjs';
import { HOSTED_V3_TARGET } from '../tools/verification/billing-v3-hosted.js';

test('genuine timing evidence retains numeric stage names such as D1', () => {
  assert.deepEqual(parseGenuineServerTiming('auth;dur=240, d1;dur=18.75, repo_identity;dur=2, app;dur=275'), [
    { name: 'auth', duration: 240 }, { name: 'd1', duration: 18.75 }, { name: 'repo_identity', duration: 2 }, { name: 'app', duration: 275 },
  ]);
});

test('genuine timing evidence ignores unknown labels and malformed durations', () => {
  assert.deepEqual(parseGenuineServerTiming('unknown;dur=5, app;dur=-1, auth;dur=NaN, d1;dur=., projection;dur=Infinity'), []);
  assert.deepEqual(parseGenuineServerTiming(null), []);
});

async function proxyFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'prefetch-body-budget-')), assets = join(root, 'assets'), preservation = join(root, 'preservation');
  mkdirSync(assets); mkdirSync(preservation);
  const firebase = { apiKey: 'synthetic-test-firebase-api-key', projectId: HOSTED_V3_TARGET.projectId, appId: '1:123:web:synthetic' };
  writeFileSync(join(assets, 'index.html'), '<script src="/app.js"></script>'); writeFileSync(join(assets, 'app.js'), JSON.stringify(firebase));
  const credentials = { email: 'synthetic-owner@example.test', password: 'synthetic-unused-password' };
  const claims = { aud: firebase.projectId, iss: 'https://securetoken.google.com/' + firebase.projectId, email: credentials.email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 };
  const authorization = 'Bearer header.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.synthetic-signature';
  const startup = { apiVersion: 3, environment: 'staging', actor: 'synthetic-owner', household: { id: 'synthetic-household', primaryOwnerId: 'synthetic-owner', revision: 7 }, members: [{ id: 'synthetic-owner', role: 'owner', active: true }], data: {} };
  const payloads = { startup: Buffer.from(JSON.stringify(startup)), backup: Buffer.from(JSON.stringify({ formatVersion: 3, source: 'shared-d1', state: { household: { id: 'synthetic-household', revision: 7 } } })) };
  const report = { proxyRequests: [], counters: { apiErrors: 0, proxyFailures: 0, blockedAppRequests: 0 } }, requests = [];
  let proxy;
  t.after(async () => { await proxy?.close(); assert.ok(root.startsWith(resolve(tmpdir()) + sep)); rmSync(root, { recursive: true, force: true }); });
  // The actual loopback relay runs; upstream HTTP/authentication are synthetic
  // injected boundaries and supply no genuine hosted-verification evidence.
  const configuration = { settings: HOSTED_V3_TARGET, firebase, credentials };
  proxy = await localProxy(assets, configuration, 'candidate', report, preservation, { fetcher: async (url, options) => {
    assert.equal(url.origin, HOSTED_V3_TARGET.origin); assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'manual');
    requests.push(url.pathname);
    return new Response(payloads[url.pathname === '/api/backup' ? 'backup' : 'startup'], { headers: { 'content-type': 'application/json' } });
  } });
  const read = path => fetch(proxy.origin + path, { headers: { authorization }, signal: AbortSignal.timeout(10000) });
  const signedIn = await read('/api/v3/startup'); assert.equal(signedIn.status, 200); await signedIn.arrayBuffer();
  return { proxy, payloads, report, requests, read, preservation, assets, configuration };
}

test('prefetch relay and preservation consumer retain the exact complete 8–16MiB backup bytes', async t => {
  const fixture = await proxyFixture(t);
  const value = { formatVersion: 3, source: 'shared-d1', state: { household: { id: 'synthetic-household', revision: 7, sourceEvidence: { padding: 'x'.repeat(8 * 1024 * 1024), tail: 'preserved你好' } } } };
  const bytes = Buffer.from(JSON.stringify(value)); fixture.payloads.backup = bytes;
  assert.ok(bytes.length > 8 * 1024 * 1024 && bytes.length < 16 * 1024 * 1024);
  const preserved = await fixture.proxy.backup('preservation-before'); assert.equal(preserved.revision, 7);
  assert.deepEqual(readFileSync(join(fixture.preservation, 'preservation-before.json')), bytes);
  const response = await fixture.read('/api/backup'); assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal(fixture.report.counters.proxyFailures, 0); assert.equal(fixture.report.proxyRequests.at(-1).bytes, bytes.length);
});

test('prefetch actual backup consumer rejects >16MiB and nonbackup relay responses retain the8MiB cap', async t => {
  const fixture = await proxyFixture(t);
  fixture.payloads.backup = Buffer.from(JSON.stringify({ padding: 'x'.repeat(16 * 1024 * 1024) }));
  await assert.rejects(fixture.proxy.backup('preservation-before'), /PINNED_STAGING_READ_FAILED/);
  fixture.payloads.startup = Buffer.from(JSON.stringify({ padding: 'x'.repeat(8 * 1024 * 1024) }));
  const response = await fixture.read('/api/v3/startup'); assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'Read-only staging probe failed', code: 'PROBE_FAILED' });
  assert.equal(fixture.report.counters.proxyFailures, 2);
});

test('prefetch preservation JSON rejects malformed UTF8 and the relay still blocks nonGET backup calls', async t => {
  const fixture = await proxyFixture(t);
  await assert.rejects(localProxy(fixture.assets, { ...fixture.configuration, settings: { ...HOSTED_V3_TARGET, origin: 'https://other.example.test' } }, 'rejected', fixture.report, undefined,
    { fetcher: () => assert.fail('Unpinned upstream must not be contacted') }), /PINNED_STAGING_REQUIRED/);
  fixture.payloads.backup = Buffer.from([0xc3, 0x28]);
  await assert.rejects(fixture.proxy.backup('preservation-before'));
  const response = await fetch(fixture.proxy.origin + '/api/backup', { method: 'POST', signal: AbortSignal.timeout(10000) });
  assert.equal(response.status, 405); assert.equal(fixture.requests.filter(path => path === '/api/backup').length, 1);
});
