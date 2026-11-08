import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { runColdChecks, verifyColdCapture, assertReleaseVariables, withColdCapture } from '../tools/verification/release-cold.js';
import { installHostedDiagnostics, DIAGNOSTIC_HEADER } from '../tools/verification/hosted-diagnostics.js';
import { artifactManifestFromVersions } from '../tools/verification/merge-cloud-cpu.js';

const worker = 'coliving-calculator-v3-staging';
const uuid = n => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const config = JSON.parse(readFileSync(new URL('../wrangler.billing-v3-staging.jsonc', import.meta.url), 'utf8'));
const firebase = { projectId: config.vars.FIREBASE_PROJECT_ID, appOrigin: config.vars.APP_ORIGIN,
  authDomain: `${config.vars.FIREBASE_PROJECT_ID}.firebaseapp.com`, appId: '1:123:web:abc', apiKey: 'synthetic-cold-public-api-key' };
const selected = { ...config, vars: { ...config.vars, FIREBASE_API_KEY: firebase.apiKey } };
const version = n => ({ id: uuid(n), resources: { script: { etag: 'a'.repeat(64) }, script_runtime: { compatibility_date: '2026-10-12' },
  bindings: Object.entries(selected.vars).map(([name, text]) => ({ type: 'plain_text', name, text })) } });
const artifact = artifactManifestFromVersions([version(0)])[uuid(0)];
const native = (id, traceId) => ({ formatVersion: 1, apiVersion: 3, source: 'cloudflare-native', environment: 'staging', worker,
  deploymentId: id, events: ['gateway', 'object'].map((kind, n) => ({ id: `native-${kind}`, kind, phase: 'cold', activationId: `activation-${kind}`,
    traceId, deploymentId: id, cpuTime: n + 1, wallTime: 10, status: 200, outcome: 'ok', path: '/api/v3/startup', action: 'read' })),
  unmarkedInvocations: [], capture: { stopReason: 'manual', malformedObjects: 0 } });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'coliving-release-cold-'));
  t.after(() => { assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'coliving-release-cold-')); rmSync(root, { recursive: true, force: true }); });
  const directory = join(root, '.private', 'run', 'cold'); mkdirSync(directory, { recursive: true });
  const calls = [], observations = []; let active = 0;
  const observation = () => ({ deploymentId: uuid(active), artifact, stateSha256: 'b'.repeat(64), revision: 2 });
  const context = { root, env: {}, firebase, config: selected, target: { worker, origin: config.vars.APP_ORIGIN },
    async observe() { calls.push('observe'); const value = observation(); observations.push(value); return value; },
    async api(path) { calls.push('version'); assert.equal(path, `/workers/scripts/${worker}/versions/${uuid(active)}`); return version(active); } };
  const dependencies = {
    freezeConfig: async () => { const path = join(directory, 'frozen.jsonc'); writeFileSync(path, '{}', { flag: 'wx' }); return path; },
    signIn: async () => { calls.push('sign-in'); return 'synthetic-owner-token-never-save'; },
    upload: async () => { calls.push('upload'); return uuid(++active); },
    readStartup: async () => { calls.push('startup'); return { value: { apiVersion: 3, environment: 'staging', household: { revision: 2 } }, traceId: uuid(90 + active) }; },
    withCapture: async options => { calls.push('capture-open'); const result = await options.work(); writeFileSync(options.output, JSON.stringify(native(uuid(active), result.traceId)), { flag: 'wx' }); calls.push('capture-close'); return result; },
  };
  return { root, directory, calls, context, dependencies, observations, options: { context, directory, expected: observation(), assertUnchanged: async () => { calls.push('source'); }, log: () => {} } };
}

test('five frozen staging uploads require identical artifacts, unchanged state and exact first startup native proof', async t => {
  const f = fixture(t), result = await runColdChecks(f.options, f.dependencies);
  assert.equal(result.exitCode, 0); assert.equal(result.report.status, 'passed'); assert.equal(result.report.deployments.length, 5);
  assert.equal(result.finalObservation.deploymentId, uuid(5)); assert.equal(result.finalObservation.stateSha256, 'b'.repeat(64));
  assert.equal(f.calls.filter(value => value === 'upload').length, 5);
  const first = f.calls.indexOf('upload'); assert.ok(f.calls.indexOf('sign-in') < first);
  assert.deepEqual(f.calls.slice(first, first + 4), ['upload', 'version', 'capture-open', 'startup']);
  assert.ok(result.outputs.every(path => path.startsWith(f.root) && existsSync(path)));
  assert.doesNotMatch(JSON.stringify(result.report), /synthetic-owner-token|synthetic-cold-public-api-key/);
  assert.equal(JSON.parse(readFileSync(join(f.directory, 'cold-report.json'), 'utf8')).status, 'passed');
});

test('changed initial variables stop before an upload and retain a sanitized failure', async t => {
  const f = fixture(t); f.context.api = async () => { const value = version(0); value.resources.bindings[0].text = 'changed-private-value'; return value; };
  const result = await runColdChecks(f.options, f.dependencies);
  assert.equal(result.exitCode, 1); assert.equal(result.report.failure, 'DEPLOYMENT_VARIABLES_CHANGED');
  assert.equal(f.calls.includes('upload'), false); assert.doesNotMatch(JSON.stringify(result.report), /changed-private-value/);
});

test('a changed artifact or data baseline stops subsequent uploads and preserves the failed attempt', async t => {
  for (const changed of ['artifact', 'state']) {
    const f = fixture(t);
    if (changed === 'artifact') { const original = f.context.api; f.context.api = async path => { const value = await original(path); if (f.calls.includes('upload')) value.resources.script.etag = 'c'.repeat(64); return value; }; }
    else { const original = f.context.observe; f.context.observe = async () => { const value = await original(); if (f.calls.includes('startup')) value.stateSha256 = 'c'.repeat(64); return value; }; }
    const result = await runColdChecks(f.options, f.dependencies);
    assert.equal(result.exitCode, 1); assert.equal(result.report.failure, changed === 'artifact' ? 'ARTIFACT_CHANGED' : 'STATE_CHANGED');
    assert.equal(f.calls.filter(value => value === 'upload').length, 1);
    assert.equal(result.report.deployments.length, 1); assert.equal(existsSync(join(f.directory, 'cold-report.json')), true);
  }
});

test('missing native proof fails without retrying and an existing report is never overwritten', async t => {
  const f = fixture(t);
  f.dependencies.withCapture = async options => { const result = await options.work(); writeFileSync(options.output, JSON.stringify({ ...native(uuid(1), result.traceId), events: [] }), { flag: 'wx' }); return result; };
  const result = await runColdChecks(f.options, f.dependencies);
  assert.equal(result.exitCode, 1); assert.equal(result.report.failure, 'NATIVE_COLD_PROOF_REQUIRED');
  assert.equal(f.calls.filter(value => value === 'upload').length, 1);
  const saved = readFileSync(join(f.directory, 'cold-report.json'), 'utf8');
  await assert.rejects(runColdChecks(f.options, f.dependencies), /new private/);
  assert.equal(readFileSync(join(f.directory, 'cold-report.json'), 'utf8'), saved);
});

test('a stale first startup cannot pass from a matching trace and an unchanged direct database snapshot', async t => {
  const f = fixture(t);
  f.dependencies.readStartup = async () => ({ value: { household: { revision: 1 } }, traceId: uuid(91) });
  const result = await runColdChecks(f.options, f.dependencies);
  assert.equal(result.exitCode, 1); assert.equal(result.report.failure, 'STARTUP_REVISION_CHANGED');
  assert.equal(f.calls.filter(value => value === 'upload').length, 1);
});

test('cancellation before work and uploader errors cannot expose secrets or trigger a retry', async t => {
  const canceled = fixture(t), controller = new AbortController(); controller.abort(); canceled.options.signal = controller.signal;
  const stopped = await runColdChecks(canceled.options, canceled.dependencies);
  assert.equal(stopped.report.failure, 'CANCELED'); assert.equal(canceled.calls.includes('upload'), false);
  const failed = fixture(t); failed.dependencies.upload = async () => { failed.calls.push('upload'); throw Error('private-user@example.test Bearer secret-owner-token'); };
  const result = await runColdChecks(failed.options, failed.dependencies);
  assert.equal(result.report.failure, 'UPLOAD_FAILED'); assert.equal(failed.calls.filter(value => value === 'upload').length, 1);
  assert.doesNotMatch(JSON.stringify(result.report), /private-user|secret-owner-token/);
});

test('native verification rejects unknown, duplicate-conflicting, failed and incomplete cold pairs', () => {
  const options = { versionId: uuid(1), traceId: uuid(91) };
  assert.equal(verifyColdCapture(native(options.versionId, options.traceId), options).successfulColdPair, true);
  for (const mutate of [value => { value.events[1].phase = 'warm'; }, value => { value.events[0].cpuTime = null; },
    value => { value.events[1].deploymentId = uuid(2); }, value => { value.capture.missingVersion = 1; },
    value => { value.events.push({ ...value.events[0], cpuTime: 99 }); }, value => { value.unmarkedInvocations = [{}]; }]) {
    const value = native(options.versionId, options.traceId); mutate(value); assert.throws(() => verifyColdCapture(value, options));
  }
});

test('native variable proof checks the complete named string set without publishing values', () => {
  const proof = assertReleaseVariables(selected, firebase, version(0)); assert.equal(proof.versionId, uuid(0)); assert.ok(proof.variableNames.includes('FIREBASE_API_KEY'));
  assert.doesNotMatch(JSON.stringify(proof), /synthetic-cold-public-api-key/);
  for (const mutate of [value => value.resources.bindings.push({ type: 'plain_text', name: 'EXTRA', text: 'private' }),
    value => value.resources.bindings.push(value.resources.bindings[0]), value => { value.resources.bindings[0].text = 'different'; }]) {
    const value = version(0); mutate(value); assert.throws(() => assertReleaseVariables(selected, firebase, value));
  }
});

test('native capture closes after work failure and refuses to start work when attachment has failed', async () => {
  let stopped = 0, worked = 0; const events = [];
  const capture = ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => { stopped++; events.push('cleanup'); resolve({ exitCode: 0 }); }, { once: true }));
  const options = { context: { root: 'synthetic', env: {} }, output: 'unused', artifacts: 'unused', log: () => {}, work: async () => { worked++; throw Error('work failed'); } };
  await assert.rejects(withColdCapture(options, { capture, waitForAttach: async () => {}, waitForFlush: async () => {},
    recordFailure: (code, phase) => events.push({ code, phase }) }), /work failed/);
  assert.equal(stopped, 1); assert.equal(worked, 1);
  assert.deepEqual(events, [{ code: 'HOSTED_WORK_FAILED', phase: 'cold-capture-work' }, 'cleanup']);
  await assert.rejects(withColdCapture({ ...options, work: async () => { worked++; } }, { capture: async () => ({ exitCode: 1 }),
    waitForAttach: async () => { await new Promise(resolve => setImmediate(resolve)); }, waitForFlush: async () => {} }), /COLLECTOR_FAILED/);
  assert.equal(worked, 1);
});

test('a cold collector that ignores cancellation cannot leave cleanup waiting indefinitely', async () => {
  let timer;
  const testDeadline = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(Error('Test watchdog'), { code: 'TEST_WATCHDOG' })), 200); });
  const execution = withColdCapture({ context: {}, output: 'unused', artifacts: 'unused', work: async () => 7, log() {} }, {
    capture: () => new Promise(() => {}), waitForAttach: async () => {}, waitForFlush: async () => {}, cleanupMs: 20,
  });
  try { await assert.rejects(Promise.race([execution, testDeadline]), error => error.code !== 'TEST_WATCHDOG' && error.evidenceFinalized === false); }
  finally { clearTimeout(timer); }
});

test('cold collector failure stays primary when the evidence flush also stalls', async () => {
  let timer;
  const testDeadline = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Test watchdog')), 200); });
  const execution = withColdCapture({ context: {}, output: 'unused', artifacts: 'unused', work: () => new Promise(() => {}), log() {} }, {
    capture: async () => { await new Promise(resolve => setTimeout(resolve, 3)); throw Error('Private collector details'); },
    waitForAttach: async () => {}, waitForFlush: () => new Promise(() => {}), cleanupMs: 20,
  });
  try { await assert.rejects(Promise.race([execution, testDeadline]), /COLLECTOR_FAILED/); }
  finally { clearTimeout(timer); }
});

test('supervisor cancellation during cold cleanup preserves the already recorded work failure', async () => {
  const controller = new AbortController(); const recorded = [];
  await assert.rejects(withColdCapture({ context: {}, output: 'unused', artifacts: 'unused', signal: controller.signal,
    work: async () => { throw Error('Original work failure'); }, log() {},
  }, { capture: ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => resolve({ exitCode: 0 }), { once: true })),
    waitForAttach: async () => {}, waitForFlush: () => new Promise(() => {}), cleanupMs: 20,
    recordFailure: code => { recorded.push(code); controller.abort(); },
  }), error => /Original work failure/.test(error.message) && error.evidenceFinalized === false);
  assert.deepEqual(recorded, ['HOSTED_WORK_FAILED']);
});

test('sanitized cold failures retain unfinished evidence status and never start another upload', async t => {
  const f = fixture(t);
  f.dependencies.withCapture = async () => { throw Object.assign(Error('Private collector details'), { evidenceFinalized: false }); };
  const result = await runColdChecks(f.options, f.dependencies);
  assert.equal(result.report.status, 'failed'); assert.equal(result.report.failure, 'COLLECTOR_FAILED');
  assert.equal(result.evidenceFinalized, false); assert.equal(result.report.evidenceFinalized, false);
  assert.equal(f.calls.filter(call => call === 'upload').length, 1);
  assert(!JSON.stringify(result.report).includes('Private collector details'));
});

test('rejected authentication is reported even when its body cancellation never finishes', async t => {
  const f = fixture(t); let release, timer;
  const cancellation = new Promise(resolve => { release = resolve; });
  f.context.env = { COLIVING_STAGING_OWNER_EMAIL: 'synthetic-owner@example.test', COLIVING_STAGING_OWNER_PASSWORD: 'synthetic-password' };
  delete f.dependencies.signIn;
  t.mock.method(globalThis, 'fetch', async () => ({ status: 401, body: { cancel: () => cancellation } }));
  const execution = runColdChecks(f.options, f.dependencies);
  const testDeadline = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Test watchdog')), 200); });
  try {
    const result = await Promise.race([execution, testDeadline]);
    assert.equal(result.report.failure, 'OWNER_AUTH_FAILED');
    assert.equal(f.calls.includes('upload'), false);
  } finally { clearTimeout(timer); release(); await execution; }
});

test('the real owner authentication and startup adapters use verified staging credentials and retain no token', async t => {
  const f = fixture(t), email = 'cold-owner@example.test';
  f.context.env = { COLIVING_STAGING_OWNER_EMAIL: email, COLIVING_STAGING_OWNER_PASSWORD: 'synthetic-owner-password' };
  delete f.dependencies.signIn; delete f.dependencies.readStartup;
  const claims = { iss: `https://securetoken.google.com/${firebase.projectId}`, aud: firebase.projectId, sub: 'synthetic-owner-uid',
    email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 };
  const token = `synthetic.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
  let reads = 0, authentications = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.startsWith('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?')) {
      authentications++; assert.equal(JSON.parse(init.body).password, 'synthetic-owner-password'); return Response.json({ idToken: token, localId: claims.sub });
    }
    if (url.startsWith('https://identitytoolkit.googleapis.com/v1/accounts:lookup?')) return Response.json({ users: [{ localId: claims.sub, email, emailVerified: true, disabled: false }] });
    assert.equal(url, config.vars.APP_ORIGIN + '/api/v3/startup?section=home'); assert.equal(init.method, 'GET'); assert.equal(init.headers.Authorization, `Bearer ${token}`);
    reads++; return Response.json({ apiVersion: 3, environment: 'staging', household: { revision: 2 } }, { headers: { 'X-Coliving-Trace': uuid(90 + reads) } });
  });
  const result = await runColdChecks(f.options, f.dependencies);
  assert.equal(result.exitCode, 0); assert.equal(authentications, 5); assert.equal(reads, 5);
  assert.doesNotMatch(JSON.stringify(result.report), /synthetic-owner-password|synthetic-owner-uid|cold-owner@example|signature/);
});

test('the actual uploader invokes the local Wrangler CLI without building and saves redacted logs', async t => {
  const f = fixture(t), cli = join(f.root, 'node_modules/wrangler/bin/wrangler.js'), counter = join(f.root, 'upload-counter.json');
  mkdirSync(join(f.root, 'node_modules/wrangler/bin'), { recursive: true });
  writeFileSync(counter, '0');
  writeFileSync(cli, `const fs=require('node:fs'),path=require('node:path');
    if(process.argv[2]!=='deploy'||process.argv[4]!=='--config'||process.argv[6]!=='--no-autoconfig'||!path.isAbsolute(process.argv[3])||!path.isAbsolute(process.argv[5]))process.exit(2);
    const file=path.join(process.cwd(),'upload-counter.json'),n=JSON.parse(fs.readFileSync(file,'utf8'))+1;fs.writeFileSync(file,JSON.stringify(n));
    console.log('FIREBASE_API_KEY ("'+process.env.VITE_FIREBASE_API_KEY+'")');console.log('Current Version ID: 11111111-1111-4111-8111-'+String(n).padStart(12,'0'));`);
  const active = () => JSON.parse(readFileSync(counter, 'utf8'));
  f.context.observe = async () => ({ deploymentId: uuid(active()), artifact, stateSha256: 'b'.repeat(64), revision: 2 });
  f.context.api = async path => { assert.equal(path, `/workers/scripts/${worker}/versions/${uuid(active())}`); return version(active()); };
  f.dependencies.readStartup = async () => ({ value: { apiVersion: 3, environment: 'staging', household: { revision: 2 } }, traceId: uuid(90 + active()) });
  f.dependencies.withCapture = async options => { const result = await options.work(); writeFileSync(options.output, JSON.stringify(native(uuid(active()), result.traceId)), { flag: 'wx' }); return { result, outputs: [options.output] }; };
  delete f.dependencies.upload;
  const result = await runColdChecks(f.options, f.dependencies);
  assert.equal(result.exitCode, 0); assert.equal(active(), 5);
  assert.equal(result.outputs.filter(path => path.endsWith('.log')).length, 5);
  const log = readFileSync(join(f.directory, 'cold-1.log'), 'utf8'); assert.match(log, /\[redacted\]/); assert.doesNotMatch(log, /synthetic-cold-public-api-key/);
});


test('cold authentication and startup calls share private request diagnostics without changing transport or authorization', async t => {
  const f = fixture(t), email = 'synthetic-cold-owner@example.test';
  f.context.env = { COLIVING_STAGING_OWNER_EMAIL: email, COLIVING_STAGING_OWNER_PASSWORD: 'synthetic-cold-password' };
  delete f.dependencies.signIn; delete f.dependencies.readStartup;
  const claims = { iss: `https://securetoken.google.com/${firebase.projectId}`, aud: firebase.projectId, sub: 'synthetic-cold-subject',
    email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 };
  const token = `synthetic.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
  const output = join(f.directory, 'adapter-events.jsonl'), diagnostics = installHostedDiagnostics({ root: f.root, output, env: {} });
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const headers = new Headers(init.headers);
    if (url.startsWith('https://identitytoolkit.googleapis.com')) {
      assert.equal(init.method, 'POST'); assert.equal(headers.has(DIAGNOSTIC_HEADER), false);
      return url.includes('signInWithPassword') ? Response.json({ idToken: token, localId: claims.sub })
        : Response.json({ users: [{ localId: claims.sub, email, emailVerified: true, disabled: false }] });
    }
    assert.equal(url, config.vars.APP_ORIGIN + '/api/v3/startup?section=home'); assert.equal(init.method, 'GET');
    assert.equal(headers.get('Authorization'), `Bearer ${token}`); assert.equal(headers.get('Connection'), 'close');
    assert.match(headers.get(DIAGNOSTIC_HEADER), /^[a-f\d-]{36}$/); reads++;
    return Response.json({ apiVersion: 3, environment: 'staging', household: { revision: 2 } }, { headers: { 'X-Coliving-Trace': uuid(90 + reads) } });
  });
  let summary;
  try { const result = await runColdChecks(f.options, f.dependencies); assert.equal(result.exitCode, 0); }
  finally { summary = diagnostics.close(); }
  assert.equal(reads, 5); assert.equal(summary.complete, true); assert.equal(summary.counts.requests, 15);
  const text = readFileSync(output, 'utf8'), events = text.trim().split('\n').map(row => JSON.parse(row));
  assert.equal(events.filter(row => row.kind === 'request' && row.stage === 'end' && row.operation === 'cold-startup' && row.role === 'owner').length, 5);
  assert.equal(events.filter(row => row.kind === 'request' && row.stage === 'end' && row.target === 'identity').length, 10);
  assert.doesNotMatch(text, /synthetic-cold-password|synthetic-cold-subject|synthetic-cold-owner@example|signature|Bearer/);
});
