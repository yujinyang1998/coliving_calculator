import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readSetupTargets, validateSetupFirebase, discoverSetupFirebase,
  verifySetupAccount, verifySetupCloudflare,
} from '../tools/setup-cloud.js';

const source = fileURLToPath(new URL('../', import.meta.url));
const targets = readSetupTargets(source, {});
const [staging, production] = targets;
const config = target => ({ projectId: target.projectId, appId: '1:123456:web:abc123',
  apiKey: 'synthetic-firebase-public-api-key', authDomain: target.projectId + '.firebaseapp.com', appOrigin: target.origin });
const cli = value => ({ status: 0, stdout: JSON.stringify({ status: 'success', result: value }) });
const app = (target, appId = '1:123456:web:abc123') => ({ projectId: target.projectId, appId, platform: 'WEB', displayName: 'Synthetic app' });

test('setup reads and validates both existing pinned targets before any provider work', t => {
  assert.deepEqual(targets.map(target => target.environment), ['staging', 'production']);
  assert.equal(staging.accountId, production.accountId);
  assert.notEqual(staging.databaseId, production.databaseId);
  const directory = mkdtempSync(join(tmpdir(), 'coliving-setup-targets-'));
  t.after(() => { assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep + 'coliving-setup-targets-')); rmSync(directory, { recursive: true }); });
  for (const name of ['wrangler.billing-v3-staging.jsonc', 'wrangler.billing-v3-production.jsonc']) {
    writeFileSync(join(directory, name), readFileSync(join(source, name)));
  }
  const changed = JSON.parse(readFileSync(join(directory, 'wrangler.billing-v3-staging.jsonc')));
  changed.vars.APP_ORIGIN = 'https://wrong.example.invalid';
  writeFileSync(join(directory, 'wrangler.billing-v3-staging.jsonc'), JSON.stringify(changed));
  assert.throws(() => readSetupTargets(directory, {}), /pinned/i);
  assert.throws(() => readSetupTargets(source, { CLOUDFLARE_ENV: 'different' }), /pinned/i);
});

test('Firebase configuration accepts official SDK fields, derives the origin and rejects a mismatched app', () => {
  const { appOrigin, ...sdk } = config(staging);
  assert.deepEqual(validateSetupFirebase(staging, { ...sdk, extra: 'discard' }), config(staging));
  for (const changed of [{ ...sdk, projectId: production.projectId }, { ...sdk, authDomain: 'wrong.invalid' },
    { ...sdk, apiKey: '' }, { ...sdk, apiKey: 123456789012345678901234 }, { ...sdk, appId: 'not-an-app' }, { ...sdk, appOrigin: production.origin }]) {
    assert.throws(() => validateSetupFirebase(staging, changed), /Firebase configuration/i);
  }
  assert.throws(() => validateSetupFirebase({ ...staging, origin: 'https://wrong.invalid' }, sdk), /pinned/i);
});

test('Firebase discovery uses explicit projects and parses the SDK object without evaluating fileContents', async () => {
  const calls = [];
  const found = await discoverSetupFirebase(staging, { run: async (command, args) => {
    calls.push({ command, args });
    return args[0] === 'apps:list' ? cli([app(staging)]) : cli({ sdkConfig: config(staging), fileContents: 'throw new Error("must not execute")' });
  } });
  assert.deepEqual(found, config(staging));
  assert.deepEqual(calls, [
    { command: 'firebase', args: ['apps:list', 'WEB', '--project', staging.projectId, '--json'] },
    { command: 'firebase', args: ['apps:sdkconfig', 'WEB', config(staging).appId, '--project', staging.projectId, '--json'] },
  ]);
});

test('Firebase discovery reuses the existing app or requires an explicit choice for multiple apps', async () => {
  const first = app(staging), second = app(staging, '1:123456:web:def456');
  let chosen = 0;
  const run = async (_command, args) => args[0] === 'apps:list' ? cli([first, second]) : cli({ sdkConfig: { ...config(staging), appId: args[2] } });
  const reused = await discoverSetupFirebase(staging, { run, existing: { appId: second.appId }, choose: () => { throw Error('Unexpected prompt'); } });
  assert.equal(reused.appId, second.appId);
  const selected = await discoverSetupFirebase(staging, { run, choose: async (candidates, target) => {
    assert.equal(target.projectId, staging.projectId); assert.equal(candidates.length, 2); chosen++; return second.appId;
  } });
  assert.equal(selected.appId, second.appId); assert.equal(chosen, 1);
  await assert.rejects(discoverSetupFirebase(staging, { run }), /Choose/i);
  await assert.rejects(discoverSetupFirebase(staging, { run, choose: () => 'invalid-app-id' }), /Choose/i);
});

test('Firebase discovery failures are safe for the file-import fallback and suppress provider output', async () => {
  for (const run of [async () => ({ status: 1, stdout: 'private-provider-response' }), async () => { throw Error('private-provider-response'); },
    async () => cli([]), async () => cli([app(production)]), async () => ({ status: 0, stdout: 'not json private-provider-response' })]) {
    await assert.rejects(discoverSetupFirebase(staging, { run }), error => !!error.code && !error.message.includes('private-provider-response'));
  }
  const run = async (_command, args) => args[0] === 'apps:list' ? cli([app(staging)]) : cli({ sdkConfig: config(production) });
  await assert.rejects(discoverSetupFirebase(staging, { run }), /Firebase configuration/i);
});

const instant = Date.parse('2026-11-05T00:00:00Z');
test('Firebase discovery preserves cancellation instead of prompting for alternate authorization', async () => {
  const cancellation = Object.assign(Error('cancelled'), { code: 'SETUP_CANCELLED' });
  await assert.rejects(discoverSetupFirebase(staging, { run: async () => { throw cancellation; } }), error => error === cancellation);
});

function authentication(target = staging, expectedRole = 'owner', changes = {}) {
  const email = expectedRole + '@example.invalid', subject = 'synthetic-' + expectedRole;
  const claims = { iss: 'https://securetoken.google.com/' + target.projectId, aud: target.projectId, sub: subject,
    email_verified: true, email, exp: Math.floor(instant / 1000) + 3600, ...changes.claims };
  const token = Buffer.from('{}').toString('base64url') + '.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.synthetic';
  const user = { localId: subject, email, emailVerified: true, disabled: false, ...changes.user };
  const session = { apiVersion: 3, environment: target.environment, actor: 'member-' + expectedRole,
    household: { id: 'synthetic-home', primaryOwnerId: 'member-owner', revision: 1 },
    members: [{ id: 'member-' + expectedRole, role: expectedRole, active: true, current: true }], ...changes.session };
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    if (url.includes('accounts:signInWithPassword')) return Response.json({ idToken: token, localId: subject });
    if (url.includes('accounts:lookup')) return Response.json({ users: [user] });
    if (url === target.origin + '/api/v3/session') return Response.json(session);
    throw Error('Unexpected URL');
  };
  return { email, password: 'synthetic-private-password', subject, token, session, requests, fetchImpl };
}

test('account verification uses genuine password auth and only the pinned read-only app session', async () => {
  for (const [target, expectedRole] of [[staging, 'owner'], [staging, 'resident'], [production, 'owner']]) {
    const f = authentication(target, expectedRole);
    const result = await verifySetupAccount(target, config(target), f, { expectedRole, fetchImpl: f.fetchImpl, now: () => instant });
    assert.deepEqual(result, { actor: 'member-' + expectedRole, householdId: 'synthetic-home', role: expectedRole, subject: f.subject });
    assert.equal(f.requests.length, 3);
    assert.deepEqual(f.requests.map(row => row.init.method), ['POST', 'POST', 'GET']);
    assert.equal(f.requests[2].url, target.origin + '/api/v3/session');
    assert.equal(f.requests[2].init.headers.Authorization, 'Bearer ' + f.token);
    assert.equal(f.requests[2].init.headers.Origin, target.origin);
    assert.equal(f.requests[2].init.headers['X-Coliving-Request'], '1');
    assert.ok(f.requests.every(row => row.init.redirect === 'manual' && row.init.credentials === 'omit'));
    assert.doesNotMatch(JSON.stringify(result), /synthetic-private-password|idToken|Bearer|refreshToken/);
  }
});

test('unverified, disabled, expired, mismatched and wrong-role accounts never pass setup', async () => {
  const invalid = [
    { claims: { email_verified: false } }, { claims: { iss: 'https://wrong.invalid' } },
    { claims: { aud: production.projectId } }, { claims: { email: 'other@example.invalid' } },
    { claims: { exp: Math.floor(instant / 1000) - 1 } }, { user: { disabled: true } },
    { user: { emailVerified: false } }, { user: { localId: 'different' } },
    { session: { environment: 'production' } }, { session: { apiVersion: 2 } },
    { session: { actor: 'someone-else' } }, { session: { members: 'malformed' } },
    { session: { members: [{ id: 'member-owner', role: 'owner', active: false }] } },
    { session: { members: [{ id: 'member-owner', role: 'resident', active: true, current: true }] } },
    { session: { household: { id: 'synthetic-home', primaryOwnerId: 'different-owner', revision: 1 } } },
  ];
  for (const changes of invalid) {
    const f = authentication(staging, 'owner', changes);
    await assert.rejects(verifySetupAccount(staging, config(staging), f, { expectedRole: 'owner', fetchImpl: f.fetchImpl, now: () => instant }), error => !!error.code && !error.message.includes(f.password));
  }
  const resident = authentication(staging, 'resident', { session: { members: [{ id: 'member-resident', role: 'owner', active: true, current: true }] } });
  await assert.rejects(verifySetupAccount(staging, config(staging), resident, { expectedRole: 'resident', fetchImpl: resident.fetchImpl, now: () => instant }), /role|resident/i);
});

test('invalid targets and malformed credentials fail before requests, and remote errors disclose no secrets', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response('synthetic-private-password and provider details', { status: 403 }); };
  await assert.rejects(verifySetupAccount({ ...staging, origin: 'https://wrong.invalid' }, config(staging), { email: 'owner@example.invalid', password: 'secret' }, { expectedRole: 'owner', fetchImpl }), /pinned/i);
  await assert.rejects(verifySetupAccount(staging, config(staging), { email: 'not-email', password: 'secret' }, { expectedRole: 'owner', fetchImpl }), /email/i);
  assert.equal(calls, 0);
  await assert.rejects(verifySetupAccount(staging, config(staging), { email: 'owner@example.invalid', password: 'synthetic-private-password' }, { expectedRole: 'owner', fetchImpl }), error => !error.message.includes('synthetic-private-password') && !error.message.includes('provider details'));
  assert.equal(calls, 1);
  for (const body of ['null', '[]', '"provider-secret"', 'invalid-json-provider-secret']) {
    await assert.rejects(verifySetupAccount(staging, config(staging), { email: 'owner@example.invalid', password: 'synthetic-private-password' },
      { expectedRole: 'owner', fetchImpl: async () => new Response(body, { status: 200 }) }), error => !!error.code && !error.message.includes('provider-secret'));
  }
});

test('Cloudflare access checks both exact workers and database metadata using GET only', async () => {
  const requests = [];
  await verifySetupCloudflare(targets, { token: 'synthetic-private-cloud-token', fetchImpl: async (url, init) => {
    requests.push({ url, init });
    const target = targets.find(candidate => url.endsWith('/' + candidate.databaseId));
    return Response.json({ success: true, result: target ? { uuid: target.databaseId, name: target.databaseName } : { bindings: [] } });
  } });
  assert.equal(requests.length, 4);
  assert.ok(requests.every(row => row.init.method === 'GET' && row.init.redirect === 'error' && row.init.headers.authorization === 'Bearer synthetic-private-cloud-token'));
  assert.deepEqual(requests.map(row => row.url), targets.flatMap(target => [
    `https://api.cloudflare.com/client/v4/accounts/${target.accountId}/workers/scripts/${target.worker}/settings`,
    `https://api.cloudflare.com/client/v4/accounts/${target.accountId}/d1/database/${target.databaseId}`,
  ]));
});

test('Cloudflare rejects wrong targets, denied access and mismatched database metadata safely', async () => {
  let calls = 0;
  const denied = async () => { calls++; return new Response('private-provider-body', { status: 403 }); };
  await assert.rejects(verifySetupCloudflare([{ ...staging, accountId: 'different' }], { token: 'private-cloud-token', fetchImpl: denied }), /pinned/i);
  assert.equal(calls, 0);
  await assert.rejects(verifySetupCloudflare(targets, { token: 'private-cloud-token', fetchImpl: denied }), error => !error.message.includes('private-cloud-token') && !error.message.includes('private-provider-body'));
  await assert.rejects(verifySetupCloudflare(targets, { token: 'private-cloud-token', fetchImpl: async url => Response.json({ success: true,
    result: url.includes('/d1/') ? { uuid: 'wrong', name: 'wrong' } : { bindings: [] } }) }), /Cloudflare/i);
});
