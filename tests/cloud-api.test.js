import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { createWorker } from '../apps/api/index.js';
import { createAccessVerifier } from '../apps/api/access.js';
import { createHouseholdDemo, execute } from '../packages/application/household.js';
import { createWorkbookDataset, createWorkbookHousehold } from '../packages/application/workbook-history.js';
import { seedD1Household } from '../packages/persistence-d1/repository.js';
import { memoryD1 } from './helpers/d1.js';

const issuer = 'https://household-test.cloudflareaccess.com', audience = 'test-application-audience';
const now = Date.parse('2026-10-23T00:00:00Z'), second = now / 1000;
const key = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const publicKey = { ...await crypto.subtle.exportKey('jwk', key.publicKey), kid: 'key-one', alg: 'RS256', use: 'sig' };
const base64 = bytes => Buffer.from(bytes).toString('base64url');
async function token(id = 'A', changes = {}, headerChanges = {}) {
  const header = base64(JSON.stringify({ alg: 'RS256', kid: 'key-one', ...headerChanges }));
  const payload = base64(JSON.stringify({ iss: issuer, aud: [audience], sub: `subject-${id}`, email: `${id.toLowerCase()}@example.test`, type: 'app', iat: second - 10, exp: second + 3600, ...changes }));
  return `${header}.${payload}.${base64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, new TextEncoder().encode(`${header}.${payload}`)))}`;
}
async function setup(state = createHouseholdDemo()) {
  const DB = memoryD1();
  await seedD1Household(DB, { state, identities: state.members.map(({ id: memberId }) => ({ memberId, email: `${memberId.toLowerCase()}@example.test`, issuer })),
    migrationId: 'initial-migration', sourceChecksum: 'a'.repeat(64), importedAt: new Date(now).toISOString() });
  const env = { DB, ACCESS_ISSUER: issuer, ACCESS_AUD: audience, APP_ORIGIN: 'https://household.example.test' };
  const app = createWorker({ verifyIdentity: createAccessVerifier({ fetchKeys: async url => { assert.equal(url, `${issuer}/cdn-cgi/access/certs`); return Response.json({ keys: [publicKey] }); }, now: () => now }) });
  async function request(path, { id = 'A', method = 'GET', body, headers = {}, jwt, rawBody } = {}) {
    const response = await app.fetch(new Request(`https://household.example.test${path}`, { method,
      headers: { 'Cf-Access-Jwt-Assertion': jwt ?? await token(id), 'X-Coliving-Request': '1', 'X-Coliving-Actor': id, Origin: env.APP_ORIGIN, 'Content-Type': 'application/json', ...headers },
      ...(method !== 'GET' ? { body: rawBody ?? JSON.stringify(body) } : {}) }), env);
    return { response, data: await response.json() };
  }
  return { DB, app, env, request };
}
const command = (state, fields = {}) => ({ householdId: state.id, expectedRevision: state.revision, commandId: 'one-command', type: 'editBill', billId: 'water', patch: { amount: '101' }, ...fields });

test('verified allowlisted identity loads a safe server projection and binds its stable Access subject', async () => {
  const { DB, request } = await setup(); const { response, data } = await request('/api/session');
  assert.equal(response.status, 200); assert.equal(data.actor, 'A'); assert.equal(data.view.role, 'owner'); assert.equal(data.state.revision, 0);
  assert.deepEqual(Object.keys(data.state).sort(), ['id', 'revision', 'householdName', 'primaryOwnerId', 'members', 'residents', 'roomNames'].sort());
  assert.equal(data.state.bills, undefined); assert.equal(data.state.appliedCommands, undefined); assert.equal(data.state.history, undefined);
  assert.equal(DB.sqlite.prepare('SELECT subject FROM identity_memberships WHERE member_id = ?').get('A').subject, 'subject-A');
  assert.equal(response.headers.get('cache-control'), 'no-store'); assert.equal(response.headers.get('access-control-allow-origin'), null);
});

test('production handler denies simulated actor headers and no token without querying storage', async () => {
  let queried = false;
  const response = await worker.fetch(new Request('https://household.example.test/api/session', { headers: { 'X-Demo-Actor': 'A', 'Cf-Access-Authenticated-User-Email': 'a@example.test' } }), { DB: { prepare() { queried = true; } } });
  assert.equal(response.status, 401); assert.equal(queried, false);
});

test('JWT rejects tampering, wrong issuer/audience/algorithm, expiration, not-before and unverified email', async () => {
  const { request } = await setup();
  for (const claims of [{ aud: ['other-app'] }, { iss: 'https://other.cloudflareaccess.com' }, { exp: second }, { nbf: second + 1000 }, { iat: second + 1000 }, { email_verified: false }, { type: 'service' }]) {
    assert.equal((await request('/api/session', { jwt: await token('A', claims) })).response.status, 401);
  }
  assert.equal((await request('/api/session', { jwt: await token('A', {}, { alg: 'none' }) })).response.status, 401);
  const valid = await token(); const [head, payload, signature] = valid.split('.');
  const altered = base64(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), email: 'c@example.test' }));
  assert.equal((await request('/api/session', { jwt: `${head}.${altered}.${signature}` })).response.status, 401);
  assert.equal((await request('/api/session', { jwt: await token('A', {}, { kid: 'attacker-key', jku: 'https://attacker.test/keys' }) })).response.status, 401);
});

test('unknown email and changed verified subject cannot acquire a resident identity', async () => {
  const { request } = await setup(); await request('/api/session');
  assert.equal((await request('/api/session', { jwt: await token('E') })).response.status, 403);
  assert.equal((await request('/api/session', { jwt: await token('A', { sub: 'new-account' }) })).response.status, 403);
});

test('missing Access config and failed signing-key refresh fail closed without private errors', async () => {
  const { env } = await setup(); const jwt = await token();
  const request = new Request('https://household.example.test/api/session', { headers: { 'Cf-Access-Jwt-Assertion': jwt } });
  assert.equal((await worker.fetch(request, { DB: env.DB })).status, 503);
  const app = createWorker({ verifyIdentity: createAccessVerifier({ fetchKeys: async () => { throw new Error('Secret network details'); }, now: () => now }) });
  const failed = await app.fetch(request, env); assert.equal(failed.status, 503); assert.doesNotMatch(await failed.text(), /Secret/);
});

test('Access key fetching uses edge-compatible manual redirects and never follows a redirect', async () => {
  const jwt = await token(), request = new Request('https://household.example.test/api/session', { headers: { 'Cf-Access-Jwt-Assertion': jwt } });
  let calls = 0;
  const verify = createAccessVerifier({ fetchKeys: async (url, options) => {
    calls++; assert.equal(url, `${issuer}/cdn-cgi/access/certs`); assert.equal(options.redirect, 'manual');
    return new Response(null, { status: 302, headers: { Location: 'https://untrusted.example.test/keys' } });
  }, now: () => now });
  await assert.rejects(verify(request, { ACCESS_ISSUER: issuer, ACCESS_AUD: audience }), error => error.code === 'AUTH_UNAVAILABLE');
  assert.equal(calls, 1);
});

test('the actual workerd runtime verifies a signed Access token through the native fetch API', async () => {
  const { Miniflare, convertV4MiniflareOptions } = await import('miniflare');
  let keyRequests = 0;
  const runtime = new Miniflare(convertV4MiniflareOptions({ compatibilityDate: '2026-10-12',
    modules: [
      { type: 'ESModule', path: 'access-smoke-worker.js', contents: `import {createAccessVerifier} from './access.js'; const verify=createAccessVerifier({now:()=>${now}}); export default {async fetch(request,env){try{return Response.json(await verify(request,env))}catch(error){return Response.json({code:error.code,message:error.message},{status:error.status||503})}}};` },
      { type: 'ESModule', path: 'access.js', contents: readFileSync(new URL('../apps/api/access.js', import.meta.url), 'utf8') },
      { type: 'ESModule', path: 'errors.js', contents: readFileSync(new URL('../apps/api/errors.js', import.meta.url), 'utf8') },
    ], bindings: { ACCESS_ISSUER: issuer, ACCESS_AUD: audience },
    outboundService: async request => { keyRequests++; assert.equal(request.url, `${issuer}/cdn-cgi/access/certs`); return Response.json({ keys: [publicKey] }); },
  }));
  try {
    const response = await runtime.dispatchFetch('https://household.example.test/api/session', { headers: { 'Cf-Access-Jwt-Assertion': await token() } });
    const result = await response.json(); assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.email, 'a@example.test'); assert.equal(keyRequests, 1);
  } finally { await runtime.dispose(); }
});

test('mutations require same-origin custom header, JSON and bounded body; OPTIONS never enables CORS', async () => {
  const state = createHouseholdDemo(), { DB, request } = await setup(state);
  for (const headers of [{ Origin: 'https://attacker.test' }, { Origin: '' }, { 'X-Coliving-Request': '' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    assert.equal((await request('/api/commands', { method: 'POST', body: command(state), headers })).response.status, 403);
  }
  assert.equal((await request('/api/commands', { method: 'POST', body: command(state), headers: { 'Content-Type': 'text/plain' } })).response.status, 415);
  assert.equal((await request('/api/commands', { method: 'POST', rawBody: '{no json' })).response.status, 400);
  assert.equal((await request('/api/commands', { method: 'POST', rawBody: ' '.repeat(128001) })).response.status, 413);
  assert.equal((await request('/api/commands', { method: 'OPTIONS' })).response.status, 403);
  assert.equal(DB.sqlite.prepare('SELECT revision FROM households').get().revision, 0);
});

test('public API rejects arbitrary source replacement, reset and actor impersonation with no revision change', async () => {
  const state = createHouseholdDemo(), { DB, request } = await setup(state);
  for (const fields of [{ type: 'importWorkbook' }, { type: 'acceptImportedSourceUpdate' }, { type: 'dismissImportedSourceUpdate' }, { type: 'reset' }, { actor: 'B' }, { actorId: 'A' }, { state }, { dataset: {} }]) {
    assert.equal((await request('/api/commands', { method: 'POST', body: command(state, fields) })).response.status, 403);
  }
  assert.equal((await request('/api/commands', { method: 'POST', body: command(state, { commandId: undefined }) })).response.status, 422);
  assert.equal((await request('/api/commands', { method: 'POST', body: command(state, { householdId: 'someone-else' }) })).response.status, 403);
  assert.equal(DB.sqlite.prepare('SELECT revision FROM households').get().revision, 0);
});

test('server-derived owner commits once, retries once and rejects stale revision and resident edits', async () => {
  const state = createHouseholdDemo(), { request } = await setup(state);
  const first = await request('/api/commands', { method: 'POST', body: command(state) }); assert.equal(first.response.status, 200); assert.equal(first.data.view.revision, 1);
  const retry = await request('/api/commands', { method: 'POST', body: command(state) }); assert.equal(retry.response.status, 200); assert.equal(retry.data.view.history.length, 1);
  assert.equal((await request('/api/commands', { method: 'POST', body: command(state, { commandId: 'stale-action' }) })).response.status, 409);
  assert.equal((await request('/api/commands', { id: 'C', method: 'POST', body: command(state, { commandId: 'resident-edit', expectedRevision: 1 }) })).response.status, 403);
});

test('changed or missing reviewed actor blocks commands before mutation and cannot grant authority', async () => {
  const state = createHouseholdDemo(), { DB, request } = await setup(state);
  for (const [id, reviewedActor] of [['B', 'A'], ['A', 'B'], ['A', ''], ['C', 'A']]) {
    const { response, data } = await request('/api/commands', { id, method: 'POST', body: command(state), headers: { 'X-Coliving-Actor': reviewedActor } });
    assert.equal(response.status, 409); assert.equal(data.code, 'SESSION_CHANGED');
    assert.equal(DB.sqlite.prepare('SELECT revision FROM households').get().revision, 0);
  }
  assert.equal((await request('/api/commands', { id: 'C', method: 'POST', body: command(state) })).response.status, 403);
  assert.equal((await request('/api/session', { headers: { 'X-Coliving-Actor': '' } })).response.status, 200);
  assert.equal((await request('/api/commands', { method: 'POST', body: command(state) })).response.status, 200);
  assert.equal(DB.sqlite.prepare('SELECT revision FROM households').get().revision, 1);
});

test('resident response shows all charge shares but only own attendance and no private weights or audit payloads', async () => {
  const state = createHouseholdDemo(); state.policies.water.roomSplits = { shared: { A: 7, B: 3 } };
  state.billPayments[0].reference = 'Private provider bank reference';
  const { request } = await setup(state); const { data } = await request('/api/session', { id: 'C' });
  assert.deepEqual(Object.keys(data.view.bills[0].attendance), ['C']);
  assert.deepEqual(Object.keys(data.view.bills[0].calculation.shares), ['A', 'B', 'C', 'D']);
  assert.equal(data.view.bills[0].policy.roomSplits, undefined); assert.equal(data.view.policies.water.roomSplits, undefined); assert.equal(data.view.policies.electricity.splitA, undefined);
  assert.deepEqual(data.view.history, []); assert.equal(data.state.appliedCommands, undefined); assert.equal(data.view.privateInputsRestricted, true);
  assert.equal(data.view.bills[0].paymentReference, '');
  assert.equal((await request('/api/session')).data.view.bills[0].paymentReference, 'Private provider bank reference');
  assert.equal((await request('/api/backup', { id: 'C' })).response.status, 403);
  assert.equal((await request('/api/backup', { headers: { 'X-Coliving-Request': '' } })).response.status, 403);
  const backup = await request('/api/backup'); assert.deepEqual(backup.data.state, state); assert.match(backup.response.headers.get('content-disposition'), /attachment/);
});

test('projection reads and owner backups fail closed for corrupt persisted source inputs', async () => {
  const state = createHouseholdDemo(), { DB, request } = await setup(state);
  // Valid JSON and matching row revision are insufficient: the full domain
  // validation still rejects invalid private inputs before projection output.
  state.bills[0].attendance.C = -1;
  DB.sqlite.prepare('UPDATE households SET state_json = ?').run(JSON.stringify(state));
  for (const path of ['/api/session', '/api/household', '/api/backup']) {
    const { response, data } = await request(path);
    assert.equal(response.status, 503); assert.equal(data.view, undefined); assert.equal(data.state, undefined);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(JSON.parse(DB.sqlite.prepare('SELECT state_json FROM households').get().state_json).bills[0].attendance.C, -1);
});

test('ordinary reimbursements remain sender-only and recipient-only; historical owner authority cannot cover ordinary debt', async () => {
  let state = createHouseholdDemo();
  state = execute(state, 'A', { householdId: state.id, expectedRevision: 0, type: 'finalize', billId: 'water' });
  const { request } = await setup(state);
  const transfer = command(state, { commandId: 'transfer', type: 'submitReimbursement', billId: undefined, patch: undefined,
    id: 'transfer-one', fromId: 'C', toId: 'A', amountCents: 1000, paidOn: '2026-10-22', allocations: [{ billId: 'water', amountCents: 1000 }] });
  assert.equal((await request('/api/commands', { id: 'B', method: 'POST', body: transfer })).response.status, 403);
  assert.equal((await request('/api/commands', { id: 'C', method: 'POST', body: transfer })).response.status, 200);
  const confirm = { householdId: state.id, expectedRevision: 2, commandId: 'confirm', type: 'confirmReimbursement', reimbursementId: 'transfer-one' };
  assert.equal((await request('/api/commands', { id: 'B', method: 'POST', body: confirm })).response.status, 403);
  assert.equal((await request('/api/commands', { id: 'A', method: 'POST', body: confirm })).response.status, 200);
  const historical = { householdId: state.id, expectedRevision: 3, commandId: 'historical', type: 'recordHistoricalReconciliation', id: 'historical-one', fromId: 'D', toId: 'A', paidOn: '2026-10-22', reason: 'Recorded history', allocations: [{ billId: 'water', amountCents: 1000 }] };
  const rejected = await request('/api/commands', { method: 'POST', body: historical }); assert.equal(rejected.response.status, 422); assert.match(rejected.data.error, /imported|claim|allocation/i);
});

test('storage failure never returns success or its database details', async () => {
  const state = createHouseholdDemo(), { DB, request } = await setup(state); await request('/api/session'); DB.failWrites = true;
  const { response, data } = await request('/api/commands', { method: 'POST', body: command(state) }); assert.equal(response.status, 503); assert.doesNotMatch(JSON.stringify(data), /Private/);
  assert.equal(DB.sqlite.prepare('SELECT revision FROM households').get().revision, 0);
});

test('imported API journey preserves counts, immutable claims, actual payments and reversible owner reconciliation', async () => {
  const input = { bills: Object.fromEntries(['electricity', 'water', 'gas', 'refuse', 'internet'].map(category => [category, { amount: category === 'gas' ? '-1' : '30', multiplier: '1' }])),
    rooms: [[2, 3], [4], [5]].map((slots, index) => ({ id: `room-${index}`, residents: slots.map(slot => ({ id: `p${slot}`, days: slot + 15 })) })) };
  const dataset = createWorkbookDataset({ sourceHash: 'f'.repeat(64), primaryOwnerName: 'Primary', rows: [{ sheet: 2, label: '14Jan-15Feb', input,
    roster: ['Primary', 'Second', 'Third', 'Fourth'].map((name, index) => ({ slot: `p${index + 2}`, name, room: ['Shared', 'Shared', 'Room Three', 'Room Four'][index] })),
    corrected: { input: structuredClone(input), invoices: [{ categories: Object.keys(input.bills), amountCents: 11900 }], changes: [], warnings: [] } }] });
  let state = createWorkbookHousehold(dataset.profile); const owner = state.primaryOwnerId;
  state = execute(state, owner, { type: 'importWorkbook', source: dataset, householdId: state.id, expectedRevision: state.revision, commandId: 'verified-import' });
  const { request } = await setup(state), period = state.importedPeriods[0], invoice = period.invoices[0];
  let revision = state.revision, sequence = 0;
  async function submit(type, fields, id = owner) {
    const result = await request('/api/commands', { id, method: 'POST', body: { householdId: state.id, expectedRevision: revision, commandId: `imported-${++sequence}`, type, ...fields } });
    if (result.response.status === 200) revision = result.data.view.revision;
    return result;
  }
  const shared = period.baseline.roster.filter(person => person.roomId === period.baseline.roster[0].roomId);
  const weights = { [shared[0].roomId]: Object.fromEntries(shared.map(person => [person.id, 1])) };
  assert.equal((await submit('applyImportedRoomSplits', { targets: [{ periodId: period.id, invoiceId: invoice.id }], roomSplits: weights })).response.status, 200);
  const finalized = await submit('finalizeImportedInvoices', { targets: [{ periodId: period.id, invoiceId: invoice.id }] }); assert.equal(finalized.response.status, 200);
  const claim = finalized.data.view.importedClaims[0];
  assert.equal(Object.values(claim.shares).reduce((sum, value) => sum + value, 0), 11900);
  const frozen = structuredClone(claim.snapshot);
  assert.equal((await submit('correctImportedAttendance', { periodId: period.id, counts: period.current.counts, reason: 'Locked correction' })).response.status, 422);
  assert.equal((await submit('recordImportedPayment', { claimId: claim.id, payerId: owner, paidOn: '2025-02-18', id: 'provider-payment' })).response.status, 200);
  const resident = state.residents.find(person => person.id !== owner && person.roomId !== shared[0].roomId).id;
  const recorded = await submit('recordHistoricalReconciliation', { id: 'reconciled-transfer', fromId: resident, toId: owner, paidOn: '2025-02-20', reason: 'Verified transfer record', allocations: [{ billId: claim.id, amountCents: 500 }] });
  assert.equal(recorded.response.status, 200); assert.equal(recorded.data.view.historicalReconciliations[0].status, 'reconciled');
  assert.equal((await submit('reverseHistoricalReconciliation', { id: 'reconciled-transfer', reason: 'Incorrect recorded amount' })).response.status, 200);
  const residentRead = await request('/api/session', { id: resident });
  assert.equal(residentRead.data.view.importedPeriods[0].roster.filter(person => person.days !== undefined).length, 1);
  assert.equal(residentRead.data.view.importedPeriods[0].invoices[0].roomSplits, undefined);
  assert.equal(residentRead.data.view.importedClaims[0].snapshot, undefined);
  assert.equal(residentRead.data.view.importedPeriods[0].original, undefined);
  assert.equal(residentRead.data.view.historicalReconciliations[0].history, undefined);
  assert.equal((await submit('recordHistoricalReconciliation', { id: 'forbidden-transfer', fromId: resident, toId: owner, paidOn: '2025-02-20', reason: 'Attempt', allocations: [{ billId: claim.id, amountCents: 500 }] }, resident)).response.status, 403);
  const final = await request('/api/session', { id: owner }); assert.deepEqual(final.data.view.importedClaims[0].snapshot, frozen);
});
