import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { generateKeyPair, SignJWT } from 'jose';
import { emptyModel, modelSchemaSQL } from '../packages/billing-v3/storage-schema.js';
import { createBillingV3Repository } from '../packages/billing-v3/repository.js';
import { createBillingV3Api } from '../apps/api/billing-v3.js';
import { executeWorkflow, previewSettlement, outstandingObligations } from '../packages/billing-v3/workflow.js';
import { importedMoneyFingerprint } from '../packages/billing-v3/calculations.js';
import { measuredD1 } from '../apps/api/storage-metrics.js';

const root = fileURLToPath(new URL('../', import.meta.url)), project = 'billing-native-test', apiKey = 'synthetic-native-firebase-key';
const origin = 'https://billing-v3.example.test', issuer = `https://securetoken.google.com/${project}`;
const keysUrl = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const lookupUrl = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`;
const pair = await generateKeyPair('RS256', { extractable: true });
const concat = (...values) => Buffer.concat(values.map(value => Buffer.from(value)));
function der(tag, value) { const bytes = Buffer.from(value), size = bytes.length; return concat([tag], size < 128 ? [size] : size < 256 ? [0x81, size] : [0x82, size >> 8, size & 255], bytes); }
const sequence = (...values) => der(0x30, concat(...values));
const signatureAlgorithm = Buffer.from('300d06092a864886f70d01010b0500', 'hex');
const certName = sequence(der(0x31, sequence(Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('Synthetic Billing Test')))));
const tbs = sequence(Buffer.from('a003020102020101', 'hex'), signatureAlgorithm, certName,
  sequence(der(0x17, Buffer.from('200101000000Z')), der(0x17, Buffer.from('491231235959Z'))), certName, await crypto.subtle.exportKey('spki', pair.publicKey));
const certificate = `-----BEGIN CERTIFICATE-----\n${sequence(tbs, signatureAlgorithm, der(0x03, concat([0], await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, tbs)))).toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----`;
async function token(actor = 'A', overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iss: issuer, aud: project, sub: `uid-${actor}`, email: `${actor.toLowerCase()}@example.test`, email_verified: true, iat: now - 1, exp: now + 3600, auth_time: now - 10, ...overrides }).setProtectedHeader({ alg: 'RS256', kid: 'native-test' }).sign(pair.privateKey);
}
const bundle = await build({ entryPoints: [fileURLToPath(new URL('../apps/api/worker.js', import.meta.url))], bundle: true, write: false, format: 'esm', platform: 'neutral', target: 'es2022', external: ['cloudflare:workers'], logLevel: 'silent' });
function model() {
  const state = emptyModel({ id: 'native-home', revision: 0, primaryOwnerId: 'A', name: 'Synthetic native household', currency: 'SGD', writesPaused: false,
    policies: { internet: { method: 'equal-people' }, water: { method: 'person-days' } }, roomNames: { shared: 'Shared room' }, entryPresets: [], checklistTemplate: ['internet'] });
  state.members = ['A', 'B', 'C'].map(id => ({ id, name: `Person ${id}`, role: id === 'A' ? 'owner' : 'resident', active: true, current: true, roomId: 'shared' }));
  state.loginIdentities = state.members.map(({ id }) => ({ id: `firebase-${id}`, memberId: id, provider: 'firebase', issuer, subject: `uid-${id}`, email: `${id.toLowerCase()}@example.test`, active: true }));
  return state;
}
const invoice = name => ({ id: `invoice-${name}`, billingMonth: '2028-02', paidOn: '2028-03-01', bills: [{ id: name, category: 'internet', amount: '20.00', taxBasis: 'inclusive', start: '2028-02-01', end: '2028-02-29', participantIds: ['A', 'B'] }] });
function ddlStatements(sql) { const result = []; let buffer = ''; for (const line of sql.split(/\r?\n/)) { if (/^\s*--/.test(line) || !line.trim()) continue; buffer += `${line}\n`; if (/^\s*CREATE TRIGGER/.test(buffer) ? /END;\s*$/.test(buffer) : /;\s*$/.test(buffer)) { result.push(buffer.trim()); buffer = ''; } } if (buffer.trim()) throw new Error('Incomplete SQL'); return result; }
const readIndexes = readFileSync(new URL('../database/billing-v3/0002_read_indexes.sql', import.meta.url), 'utf8');
const previewIndex = readFileSync(new URL('../database/billing-v3/0003_preview_payment_index.sql', import.meta.url), 'utf8');
async function setup(t, { seed = model(), indexes = true } = {}) {
  const logs = [], auth = { unavailable: false, disabled: new Set(), calls: 0 };
  const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'native-billing-v3', compatibilityDate: '2026-10-12', modules: true, script: bundle.outputFiles[0].text,
    bindings: { BILLING_MODEL: 'v3', AUTH_PROVIDER: 'firebase', FIREBASE_PROJECT_ID: project, FIREBASE_API_KEY: apiKey, APP_ORIGIN: origin, APP_ENV: 'staging' },
    durableObjects: { HOUSEHOLD_API: { className: 'HouseholdApi', useSQLite: true } }, unsafeInspectDurableObjects: true, d1Databases: { DB: 'native-billing-v3-db' }, handleStructuredLogs: log => logs.push(log),
    outboundService: async request => {
      if (request.url === keysUrl) return Response.json({ 'native-test': certificate }, { headers: { 'Cache-Control': 'max-age=3600' } });
      assert.equal(request.url, lookupUrl); auth.calls++;
      if (auth.unavailable) return Response.json({ error: 'Synthetic outage' }, { status: 503 });
      const body = await request.json(), payload = JSON.parse(Buffer.from(body.idToken.split('.')[1], 'base64url').toString());
      return Response.json({ users: [{ localId: payload.sub, email: payload.email, emailVerified: true, disabled: auth.disabled.has(payload.sub), validSince: '0' }] });
    },
  }));
  t.after(() => runtime.dispose()); const DB = await runtime.getD1Database('DB'); await DB.batch(ddlStatements(modelSchemaSQL()).map(sql => DB.prepare(sql)));
  await createBillingV3Repository(DB).importModel(seed);
  if (indexes) await DB.batch(ddlStatements(readIndexes + previewIndex).map(sql => DB.prepare(sql)));
  async function request(path, { actor = 'A', method = 'GET', command, rawBody, headers = {}, jwt } = {}) {
    const response = await runtime.dispatchFetch(`${origin}${path}`, { method, headers: { Connection: 'close', Authorization: `Bearer ${jwt ?? await token(actor)}`, Origin: origin, 'X-Coliving-Request': '1', 'X-Coliving-Actor': actor, 'Content-Type': 'application/json', ...headers }, ...(method !== 'GET' ? { body: rawBody ?? JSON.stringify(command) } : {}) });
    return { response, data: await response.json() };
  }
  let sequence = 0;
  async function submit(type, fields = {}, actor = 'A', expectedStatus = 200) {
    const revision = (await DB.prepare('SELECT revision FROM bv3_households').first()).revision;
    const command = { householdId: 'native-home', expectedRevision: revision, commandId: `native-command-${++sequence}`, type, ...fields };
    const result = await request('/api/v3/commands', { method: 'POST', actor, command }); assert.equal(result.response.status, expectedStatus, JSON.stringify(result.data)); return { ...result, command };
  }
  async function backup() { const result = await request('/api/backup'); assert.equal(result.response.status, 200, JSON.stringify(result.data)); return result.data.state; }
  return { runtime, DB, request, submit, backup, logs, auth };
}

test('native Firebase-authenticated gateway/object reads share D1 state after object restart and do not persist a second ledger', async t => {
  const app = await setup(t);
  const session = await app.request('/api/v3/session'); assert.equal(session.response.status, 200); assert.equal(session.data.actor, 'A'); assert.equal(session.data.apiVersion, 3);
  await app.submit('createInvoice', { invoice: invoice('saved') });
  const before = await app.backup();
  await app.runtime.unsafeEvictDurableObject('native-billing-v3', 'HouseholdApi', { name: 'household-api' });
  const resident = await app.request('/api/v3/period?periodId=month-2028-02', { actor: 'B' }); assert.equal(resident.response.status, 200); assert.equal(resident.data.household.revision, 1); assert.equal(resident.data.data.bills[0].amountCents, 2000);
  assert.deepEqual(await app.backup(), before);
  const storage = await app.runtime.unsafeGetDurableObjectStorage('native-billing-v3', 'HouseholdApi', { name: 'household-api' });
  assert.deepEqual(await storage.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_cf_%' AND name NOT LIKE '__miniflare_%'"), []); assert.ok(app.auth.calls >= 4);
});

test('native revisions serialize concurrent commands, exact retries and client-lost successful responses', async t => {
  const app = await setup(t), base = { householdId: 'native-home', expectedRevision: 0, type: 'createInvoice' };
  const commands = ['first', 'second'].map(name => ({ ...base, commandId: `race-${name}`, invoice: invoice(name) }));
  const results = await Promise.all(commands.map(command => app.request('/api/v3/commands', { method: 'POST', command })));
  assert.deepEqual(results.map(row => row.response.status).sort(), [200, 409]);
  const winning = results.findIndex(row => row.response.status === 200), command = commands[winning];
  const retries = await Promise.all([0, 1].map(() => app.request('/api/v3/commands', { method: 'POST', command })));
  for (const row of retries) { assert.equal(row.response.status, 200); assert.deepEqual(row.data.data.result, results[winning].data.data.result); assert.equal(row.data.receipt.revision, 1); }
  const state = await app.backup(); assert.equal(state.bills.length, 1); assert.equal(state.payments.length, 1); assert.equal(state.commandHistory.length, 1);
  const lost = { householdId: 'native-home', expectedRevision: 1, commandId: 'lost-client-response', type: 'createInvoice', invoice: invoice('lost') };
  const response = await app.runtime.dispatchFetch(`${origin}/api/v3/commands`, { method: 'POST', headers: { Authorization: `Bearer ${await token()}`, Origin: origin, 'X-Coliving-Request': '1', 'X-Coliving-Actor': 'A', 'Content-Type': 'application/json' }, body: JSON.stringify(lost) });
  assert.equal(response.status, 200); await response.body.cancel();
  const retry = await app.request('/api/v3/commands', { method: 'POST', command: lost }); assert.equal(retry.response.status, 200); assert.equal(retry.data.receipt.revision, 2);
  assert.equal((await app.backup()).bills.length, 2);
  const forged = await app.request('/api/v3/commands', { method: 'POST', command: { ...lost, invoice: invoice('forged') } }); assert.equal(forged.response.status, 409);
});

test('native payment commands preserve snapshots, pending debt, receipt privacy and exact reversal history', async t => {
  const app = await setup(t); await app.submit('createInvoice', { invoice: invoice('payment') });
  const preview = await app.request('/api/v3/preview', { method: 'POST', command: { householdId: 'native-home', throughPeriodId: 'month-2028-02' } });
  assert.equal(preview.response.status, 200); assert.deepEqual(preview.data.data.review.blockers, []);
  await app.submit('publishSettlement', { review: preview.data.data.review }); const baseline = await app.backup(), debt = baseline.obligations[0];
  const pending = await app.submit('recordTransfer', { toId: 'A', amountCents: 400, paidOn: '2028-03-02', allocations: [{ obligationId: debt.id, amountCents: 400 }] }, 'B');
  const paymentId = pending.data.data.result.paymentId;
  assert.equal((await app.request('/api/v3/balances', { actor: 'B' })).data.data.obligations[0].remainingCents, 1000);
  await app.submit('confirmTransfer', { paymentId }, 'B', 403); await app.submit('confirmTransfer', { paymentId }, 'C', 403);
  const hidden = await app.request('/api/v3/balances', { actor: 'C' }); assert.deepEqual(hidden.data.data.payments, []); assert.deepEqual(hidden.data.data.paymentAllocations, []);
  await app.submit('confirmTransfer', { paymentId }); assert.equal((await app.request('/api/v3/balances', { actor: 'B' })).data.data.obligations[0].remainingCents, 600);
  await app.submit('recordTransfer', { toId: 'A', amountCents: 601, paidOn: '2028-03-02', allocations: [{ obligationId: debt.id, amountCents: 601 }] }, 'B', 422);
  await app.submit('reverseTransfer', { paymentId, reason: 'Synthetic native receipt correction' });
  assert.equal((await app.request('/api/v3/balances', { actor: 'B' })).data.data.obligations[0].remainingCents, 1000);
  const saved = await app.backup(); assert.deepEqual(saved.settlements[0].snapshot, baseline.settlements[0].snapshot); assert.equal(saved.payments.find(row => row.id === paymentId).history.length, 3);
  const foreignNotices = await app.request('/api/v3/notifications', { actor: 'C' }); assert.equal(foreignNotices.data.data.notifications.some(row => row.targetPaymentId === paymentId), false);
});

test('native late storage failure rolls back every row and the same retained command succeeds after recovery', async t => {
  const app = await setup(t), command = { householdId: 'native-home', expectedRevision: 0, commandId: 'storage-failure', type: 'createInvoice', invoice: invoice('failed') };
  await app.DB.prepare("CREATE TRIGGER native_fail_write BEFORE INSERT ON bv3_command_history WHEN NEW.command_id='storage-failure' BEGIN SELECT RAISE(ABORT,'synthetic storage failure'); END").run();
  const failure = await app.request('/api/v3/commands', { method: 'POST', command }); assert.equal(failure.response.status, 503); assert.equal(failure.data.code, 'STORAGE');
  let state = await app.backup(); assert.equal(state.household.revision, 0); assert.equal(state.bills.length, 0); assert.equal(state.payments.length, 0); assert.equal(state.commandHistory.length, 0);
  await app.DB.prepare('DROP TRIGGER native_fail_write').run(); const success = await app.request('/api/v3/commands', { method: 'POST', command }); assert.equal(success.response.status, 200);
  state = await app.backup(); assert.equal(state.household.revision, 1); assert.equal(state.bills.length, 1); assert.equal(state.payments.length, 1);
});

test('native Firebase rejects wrong UID, revoked user, unauthorized actions, forged actors, cross-origin requests and oversized payloads', async t => {
  const app = await setup(t);
  const wrong = await app.request('/api/v3/session', { jwt: await token('A', { sub: 'other-uid' }) }); assert.equal(wrong.response.status, 403);
  app.auth.disabled.add('uid-A'); const revoked = await app.request('/api/v3/session'); assert.equal(revoked.response.status, 401); app.auth.disabled.clear();
  await app.submit('createInvoice', { invoice: invoice('resident-denied') }, 'B', 403);
  const command = { householdId: 'native-home', commandId: 'bad-actor', expectedRevision: 0, type: 'createInvoice', invoice: invoice('forbidden') };
  assert.equal((await app.request('/api/v3/commands', { method: 'POST', actor: 'B', headers: { 'X-Coliving-Actor': 'A' }, command })).response.status, 409);
  assert.equal((await app.request('/api/v3/commands', { method: 'POST', headers: { Origin: 'https://unrelated.example.test' }, command })).response.status, 403);
  assert.equal((await app.request('/api/v3/commands', { method: 'POST', rawBody: ' '.repeat(128001) })).response.status, 413);
  assert.equal((await app.request('/api/backup', { actor: 'B' })).response.status, 403);
  assert.equal((await app.request('/api/v3/attendance?memberId=A&start=2028-02-01&end=2028-02-29', { actor: 'B' })).response.status, 403);
  assert.equal((await app.backup()).household.revision, 0);
});

test('retired and unknown API routes require Firebase authentication then return 404 without touching records', async t => {
  const app = await setup(t), before = await app.backup();
  for (const path of ['/api/session', '/api/household', '/api/commands', '/api/v2/session', '/api/v3/unknown']) {
    assert.equal((await app.request(path, { headers: { Authorization: '' } })).response.status, 401);
    const authenticated = await app.request(path);
    assert.equal(authenticated.response.status, 404, path);
    assert.equal(authenticated.data.code, 'NOT_FOUND');
  }
  assert.equal((await app.request('/api/commands', { method: 'POST', headers: { Origin: '' }, rawBody: '{}' })).response.status, 404);
  assert.deepEqual(await app.backup(), before);
});

test('native storage telemetry is complete and bounded and contains no identity, token or household payload', async t => {
  const app = await setup(t), callerTrace = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const command = await app.request('/api/v3/commands', { method: 'POST', headers: { 'X-Coliving-Trace': callerTrace },
    command: { householdId: 'native-home', expectedRevision: 0, commandId: 'native-metric-command', type: 'createInvoice', invoice: invoice('metric') } });
  assert.equal(command.response.status, 200);
  const read = await app.request('/api/v3/period?periodId=month-2028-02', { headers: { 'X-Coliving-Trace': callerTrace } }); assert.equal(read.response.status, 200);
  const traces = [command, read].map(result => result.response.headers.get('x-coliving-trace'));
  assert.ok(traces.every(trace => /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(trace) && trace !== callerTrace)); assert.equal(new Set(traces).size, 2);
  const text = JSON.stringify(app.logs), events = [...text.matchAll(/billing-v3-storage/g)]; assert.ok(events.length >= 2, 'actual request path emits storage measurements');
  const eventsByKind = [];
  function inspect(value) { if (typeof value === 'string') { try { const row = JSON.parse(value); if (row.event) eventsByKind.push(row); } catch {} } else if (Array.isArray(value)) value.forEach(inspect); else if (value && typeof value === 'object') Object.values(value).forEach(inspect); }
  inspect(app.logs); const parsed = eventsByKind.filter(row => row.event === 'billing-v3-storage'); assert.ok(parsed.length >= 2);
  const markers = eventsByKind.filter(row => row.event === 'household-api-request');
  for (const trace of traces) assert.deepEqual(markers.filter(row => row.traceId === trace).map(row => row.kind).sort(), ['gateway', 'object']);
  assert.ok(markers.every(row => row.traceId !== callerTrace));
  for (const row of parsed) { assert.equal(row.metadataComplete, true); assert.ok(row.statements <= 40); assert.ok(Number.isSafeInteger(row.rowsRead)); assert.ok(Number.isSafeInteger(row.rowsWritten)); assert.deepEqual(Object.keys(row).sort(), ['event', 'metadataComplete', 'rowsRead', 'rowsWritten', 'statements', 'traceId'].sort()); }
  const actions = eventsByKind.filter(row => row.event === 'household-api-action');
  assert.equal(actions.length, 1); assert.equal(actions[0].action, 'createInvoice'); assert.deepEqual(Object.keys(actions[0]).sort(), ['event', 'action', 'traceId'].sort());
  assert.equal(actions[0].traceId, traces[0]);
  const authStages = eventsByKind.filter(row => row.event === 'household-api-auth-stage'); assert.equal(authStages.length, 2);
  for (const row of authStages) { assert.equal(row.stage, 'firebase-account-lookup'); assert.equal(row.outcome, 'ok'); assert.ok(Number.isFinite(row.wallTimeMs) && row.wallTimeMs >= 0); assert.deepEqual(Object.keys(row).sort(), ['event', 'traceId', 'stage', 'outcome', 'wallTimeMs'].sort()); }
  assert.ok(authStages.some(row => row.traceId === actions[0].traceId)); assert.ok(parsed.some(row => row.traceId === actions[0].traceId));
  assert.equal(/@example\.test|uid-A|native-home|participantIds|Bearer /.test(text), false);
});

test('native commands preserve unselected notices, scope dismissals and reject unseen notice collisions atomically', async t => {
  const seed = model();
  seed.notifications = Array.from({ length: 240 }, (_, index) => ({ id: `retained-notice-${index}`, recipientId: index % 2 ? 'B' : 'A', type: 'attendance-amended', status: 'active', payload: { synthetic: index }, createdRevision: 0 }));
  const app = await setup(t, { seed }), original = await app.backup();
  const claims = { issuer, subject: 'uid-A', email: 'a@example.test' };
  async function commandReadCost(command, previous = false) {
    const measurement = measuredD1(app.DB);
    const api = createBillingV3Api({ verifyIdentity: async () => claims, ...(previous ? { repository: binding => {
      const repo = createBillingV3Repository(binding);
      return { ...repo, readScope(session, selected) { return repo.readScope(session, selected.some(row => row.collection === 'commandHistory') ? [...selected, { collection: 'notifications' }] : selected); } };
    } } : {}) });
    const response = await api.fetch(new Request(`${origin}/api/v3/commands`, { method: 'POST', headers: { Origin: origin, 'X-Coliving-Request': '1', 'X-Coliving-Actor': 'A', 'Content-Type': 'application/json' }, body: JSON.stringify(command) }), { DB: measurement.db, AUTH_PROVIDER: 'firebase', APP_ORIGIN: origin });
    return { status: response.status, body: await response.json(), ...measurement.metrics };
  }
  const base = { householdId: seed.household.id, type: 'setExpectedBills', categories: ['internet'] };
  const prior = await commandReadCost({ ...base, commandId: 'notice-cost-before', expectedRevision: 0 }, true);
  const current = await commandReadCost({ ...base, commandId: 'notice-cost-after', expectedRevision: 1 });
  assert.equal(prior.status, 200); assert.equal(current.status, 200);
  assert.ok(prior.rowsRead - current.rowsRead >= 240, `saved notice scan: ${prior.rowsRead} -> ${current.rowsRead}`);
  assert.deepEqual((await app.backup()).notifications, original.notifications);
  await app.submit('createInvoice', { invoice: invoice('notice-ledger') });
  const review = await app.request('/api/v3/preview', { method: 'POST', command: { householdId: seed.household.id, throughPeriodId: 'month-2028-02' } });
  const published = await app.submit('publishSettlement', { review: review.data.data.review });
  const withNew = await app.backup(), added = withNew.notifications.filter(row => !original.notifications.some(old => old.id === row.id));
  assert.ok(added.length > 0); assert.deepEqual(withNew.notifications.filter(row => original.notifications.some(old => old.id === row.id)), original.notifications);
  const retried = await app.request('/api/v3/commands', { method: 'POST', command: published.command });
  assert.equal(retried.response.status, 200); assert.deepEqual((await app.backup()).notifications, withNew.notifications);
  await app.submit('dismissNotification', { notificationId: 'retained-notice-1' }, 'A', 403);
  await app.submit('dismissNotification', { notificationId: 'retained-notice-1' }, 'B');
  const dismissed = await app.backup();
  assert.equal(dismissed.notifications.find(row => row.id === 'retained-notice-1').status, 'dismissed');
  assert.deepEqual(dismissed.notifications.filter(row => row.id !== 'retained-notice-1'), withNew.notifications.filter(row => row.id !== 'retained-notice-1'));
  // The omitted row is never an upsert: an unexpected ID collision must roll
  // back the command, its new attendance and revision together.
  await app.DB.prepare("INSERT INTO bv3_notifications (household_id,ordinal,id,recipient_id,type,status,created_revision) VALUES (?,?,?,?,?,?,?)").bind(seed.household.id, 99999999, 'notice-collision-command-0', 'B', 'attendance-amended', 'active', 0).run();
  await app.submit('confirmAttendance', { memberId: 'B', start: '2028-02-01', end: '2028-02-01', absentDates: [], reason: 'Synthetic initial attendance' });
  const beforeCollision = await app.backup();
  const collision = await app.request('/api/v3/commands', { method: 'POST', command: { householdId: seed.household.id, commandId: 'collision-command', expectedRevision: beforeCollision.household.revision, type: 'confirmAttendance', memberId: 'B', start: '2028-02-01', end: '2028-02-01', absentDates: ['2028-02-01'], reason: 'Synthetic changed attendance' } });
  assert.equal(collision.response.status, 422); assert.deepEqual(await app.backup(), beforeCollision);
});

test('native preview cash scope retains active historical receipts and refund roots with exact amendment reviews', async t => {
  let seed = model(); seed.members[2].roomId = 'other';
  const categories = ['electricity', 'water', 'gas', 'refuse', 'internet'];
  seed.household.policies = Object.fromEntries(categories.map(category => [category, { method: 'person-days' }]));
  const roster = seed.members.map(row => ({ id: row.id, name: row.name, roomId: row.roomId, roomName: row.roomId }));
  seed.billingPeriods = [{ id: 'source-period', month: '2024-02', start: '2024-02-01', end: '2024-02-29', order: 1, status: 'open', sourceEvidence: { baseline: { roster } }, checklist: categories.map(category => ({ id: category, category, status: 'bill', billIds: [`source-${category}`] })) }];
  seed.bills = categories.map((category, position) => ({ id: `source-${category}`, category, amount: ['10', '5', '-2', '3', '4'][position], multiplier: '1', position, periodId: 'source-period', invoiceId: 'source-invoice', sourceKind: 'workbook', status: 'draft' }));
  seed.attendance = roster.map(person => ({ id: `count-${person.id}`, memberId: person.id, mode: 'count', periodId: 'source-period', days: person.id === 'B' ? 0 : 29, status: 'confirmed' }));
  seed.invoices = [{ id: 'source-invoice', periodId: 'source-period', kind: 'imported', amountSource: 'provider', amountCents: 2000, reviewed: true, roomSplits: { shared: { A: 1, B: 1 } } }];
  seed.invoices[0].reviewedFingerprint = importedMoneyFingerprint(seed, seed.invoices[0]);
  seed.payments = [{ id: 'source-funding', kind: 'provider', invoiceId: 'source-invoice', fromId: 'A', toId: null, amountCents: 2000, paidOn: '2024-03-01', recordedBy: 'A', status: 'confirmed' }];
  let sequence = 0;
  function run(type, fields, actor = 'A') { const result = executeWorkflow(seed, actor, { householdId: seed.household.id, commandId: `preview-cash-${++sequence}`, expectedRevision: seed.household.revision, type, ...fields }); seed = result.state; return result.result; }
  const first = run('publishSettlement', { review: previewSettlement(seed, 'A', { throughPeriodId: 'source-period' }) });
  const originalDebt = seed.obligations.find(row => row.fromId === 'B');
  const paid = run('recordTransfer', { toId: 'A', amountCents: 500, paidOn: '2024-03-02', allocations: [{ obligationId: originalDebt.id, amountCents: 500 }] }, 'B'); run('confirmTransfer', { paymentId: paid.paymentId });
  run('reviewImportedInvoice', { invoiceId: 'source-invoice', amountCents: 1200, roomSplits: { shared: { A: 1, B: 1 } }, reason: 'Synthetic corrected provider total' });
  run('correctProviderPayment', { paymentId: 'source-funding', payerId: 'A', paidOn: '2024-03-01', reason: 'Synthetic funding correction' });
  const corrected = run('publishSettlement', { review: previewSettlement(seed, 'A', { settlementId: first.settlementId }), reason: 'Synthetic charge correction' });
  const refund = outstandingObligations(seed).find(row => row.kind === 'refund'); assert.ok(refund.remainingCents >= 100);
  const refundPaid = run('recordTransfer', { toId: 'B', amountCents: 100, paidOn: '2024-03-03', allocations: [{ obligationId: refund.id, amountCents: 100 }] }); run('confirmTransfer', { paymentId: refundPaid.paymentId }, 'B');
  run('recordHistoricalEvidence', { reason: 'Synthetic existing repayment evidence', entries: [{ kind: 'resident-repaid', memberId: 'B', recipientId: 'A', periodIds: ['source-period'] }] });
  const expected = previewSettlement(seed, 'A', { settlementId: corrected.settlementId });
  assert.equal(expected.historicalReconciliationTasks.length, 1); assert.equal(expected.historicalReconciliationTasks[0].existingReceipts[0].allocatedCents, 500);
  const app = await setup(t, { seed }), before = await app.backup();
  await app.DB.batch(ddlStatements(previewIndex).map(sql => app.DB.prepare(sql)));
  let optimized = false, observed;
  async function review(command) {
    const api = createBillingV3Api({ verifyIdentity: async () => ({ issuer, subject: 'uid-A', email: 'a@example.test' }), repository: binding => {
      const repo = createBillingV3Repository(binding); return { ...repo, async readScope(session, selections) {
        if (!optimized && selections.some(row => row.collection === 'obligations')) selections = selections.filter(row => !['payments', 'paymentAllocations', 'obligations'].includes(row.collection)).concat(['payments', 'paymentAllocations', 'obligations'].map(collection => ({ collection })));
        const result = await repo.readScope(session, selections); observed = result.state; return result;
      } };
    } });
    const response = await api.fetch(new Request(`${origin}/api/v3/preview`, { method: 'POST', headers: { Origin: origin, 'X-Coliving-Request': '1', 'X-Coliving-Actor': 'A', 'Content-Type': 'application/json' }, body: JSON.stringify({ householdId: seed.household.id, ...command }) }), { DB: app.DB, AUTH_PROVIDER: 'firebase', APP_ORIGIN: origin }); assert.equal(response.status, 200); return response.json();
  }
  const commands = [{ throughPeriodId: 'source-period' }, ...seed.settlements.map(row => ({ settlementId: row.id }))];
  const prior = []; for (const command of commands) prior.push(await review(command));
  optimized = true;
  for (const [index, command] of commands.entries()) {
    assert.deepEqual(await review(command), prior[index]);
    assert.ok(observed.obligations.some(row => row.id === refund.id)); assert.ok(observed.obligations.some(row => row.id === refund.rootId));
    assert.ok(observed.paymentAllocations.some(row => row.paymentId === paid.paymentId)); assert.ok(observed.paymentAllocations.some(row => row.paymentId === refundPaid.paymentId));
    assert.equal(observed.payments.some(row => row.id === 'source-funding'), false, 'reversed provider record not used by preview');
  }
  assert.deepEqual(await app.backup(), before, 'new index and scoped reviews do not change any saved record');
});

test('native notification context reads preserve recipient DTOs and never expose internal payments or snapshots', async t => {
  const seed = model();
  seed.settlements = [
    { id: 'notice-original', version: 1, billIds: [], periodIds: [], status: 'published', kind: 'original', snapshot: { secret: 'DO_NOT_EXPOSE_SNAPSHOT' } },
    { id: 'notice-scheduled', version: 2, correctsId: 'notice-original', billIds: [], periodIds: [], status: 'scheduled', kind: 'correction', snapshot: { secret: 'DO_NOT_EXPOSE_CORRECTION' } },
  ];
  seed.payments = [
    { id: 'notice-paid', kind: 'repayment', fromId: 'B', toId: 'A', amountCents: 100, status: 'reversed', reference: 'DO_NOT_EXPOSE_REFERENCE' },
    { id: 'unrelated-payment', kind: 'repayment', fromId: 'B', toId: 'C', amountCents: 200, status: 'confirmed', reference: 'DO_NOT_EXPOSE_UNRELATED' },
  ];
  seed.notifications = Array.from({ length: 240 }, (_, index) => ({ id: `notice-status-${index}`, recipientId: index % 2 ? 'B' : 'A', type: index % 3 ? 'settlement-published' : 'transfer-recorded', status: index % 5 ? 'active' : 'dismissed', createdRevision: 0,
    ...(index % 3 ? { targetSettlementId: 'notice-original' } : { targetPaymentId: 'notice-paid' }), payload: { synthetic: index } }));
  const app = await setup(t, { seed }), before = await app.backup();
  async function read(actor, previous) {
    const measurement = measuredD1(app.DB), api = createBillingV3Api({ verifyIdentity: async () => ({ issuer, subject: `uid-${actor}`, email: `${actor.toLowerCase()}@example.test` }), repository: binding => {
      const repo = createBillingV3Repository(binding); return { ...repo, readScope(session, selections) {
        if (previous && selections.some(row => row.collection === 'notifications')) selections = selections.map(row => row.collection === 'payments'
          ? { collection: 'payments', whereSQL: 'id IN (SELECT target_payment_id FROM bv3_notifications WHERE household_id=? AND recipient_id=?)', params: [session.householdId, actor] }
          : row.collection === 'settlements' ? { collection: 'settlements', whereSQL: 'id IN (SELECT target_settlement_id FROM bv3_notifications WHERE household_id=? AND recipient_id=?) OR supersedes_id IN (SELECT target_settlement_id FROM bv3_notifications WHERE household_id=? AND recipient_id=?) OR corrects_id IN (SELECT target_settlement_id FROM bv3_notifications WHERE household_id=? AND recipient_id=?)', params: [session.householdId, actor, session.householdId, actor, session.householdId, actor] } : row);
        return repo.readScope(session, selections);
      } };
    } });
    const response = await api.fetch(new Request(`${origin}/api/v3/notifications`), { DB: measurement.db, AUTH_PROVIDER: 'firebase', APP_ORIGIN: origin }); assert.equal(response.status, 200); return { value: await response.json(), ...measurement.metrics };
  }
  for (const actor of ['A', 'B', 'C']) {
    const previous = await read(actor, true), current = await read(actor, false);
    assert.deepEqual(current.value, previous.value); assert.equal(current.rowsWritten, 0); assert.equal(current.metadataComplete, true);
    if (actor !== 'C') assert.ok(previous.rowsRead - current.rowsRead >= 100, 'recipient history no longer scanned repeatedly');
    const notices = current.value.data.notifications;
    assert.equal(notices.length, actor === 'C' ? 0 : 120);
    assert.ok(notices.every(row => row.targetSettlementId ? row.currentStatus === 'correction-scheduled' : row.currentStatus === 'reversed'));
    assert.equal(/DO_NOT_EXPOSE|unrelated-payment|"snapshot"|"payments"/.test(JSON.stringify(current.value)), false);
  }
  assert.deepEqual(await app.backup(), before);
});

// Keep the earlier read predicates only as a behavioral/cost baseline. Expected
// financial calculations still come from the existing command/calculation tests.
function previousReadRepository(binding) {
  const repo = createBillingV3Repository(binding);
  return { ...repo, readScope(session, selected) {
    const target = selected.find(row => row.collection === 'bills' && row.whereSQL === 'period_id=?');
    if (target) {
      const periodId = target.params[0], householdId = session.householdId;
      selected = selected.filter(row => !['attendance', 'payments'].includes(row.collection)).concat([
        { collection: 'attendance', whereSQL: "period_id=? OR source_bill_id IN (SELECT id FROM bv3_bills WHERE household_id=? AND period_id=?) OR (mode='calendar' AND date BETWEEN (SELECT MIN(start) FROM bv3_bills WHERE household_id=? AND period_id=?) AND (SELECT MAX(end) FROM bv3_bills WHERE household_id=? AND period_id=?))", params: [periodId, householdId, periodId, householdId, periodId, householdId, periodId] },
        { collection: 'payments', whereSQL: 'bill_id IN (SELECT id FROM bv3_bills WHERE household_id=? AND period_id=?) OR invoice_id IN (SELECT id FROM bv3_invoices WHERE household_id=? AND period_id=?)', params: [householdId, periodId, householdId, periodId] },
      ]);
    } else if (selected.some(row => row.collection === 'bills') && selected.some(row => row.collection === 'obligations') && !selected.some(row => row.collection === 'notifications')) selected = selected.filter(row => !['payments', 'paymentAllocations', 'obligations'].includes(row.collection)).concat(['payments', 'paymentAllocations', 'obligations', 'notifications'].map(collection => ({ collection })));
    return repo.readScope(session, selected);
  } };
}

test('native additive read indexes preserve populated state and all 25 period projections while reducing scans', async t => {
  let seed = model();
  for (let index = 0; index < 25; index++) {
    const month = `${2024 + Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`, start = `${month}-01`, end = `${month}-02`;
    seed = executeWorkflow(seed, 'A', { householdId: seed.household.id, expectedRevision: seed.household.revision, commandId: `seed-${index}`, type: 'createInvoice', invoice: {
      id: `seed-invoice-${index}`, billingMonth: month, paidOn: end,
      bills: ['internet', 'water'].map(category => ({ id: `seed-${index}-${category}`, category, amount: '20', taxBasis: 'inclusive', start, end, participantIds: ['A', 'B'] })),
    } }).state;
    for (const memberId of ['A', 'B']) for (const date of [start, end]) seed.attendance.push({ id: `seed-${memberId}-${date}`, memberId, mode: 'calendar', date, present: true, status: 'confirmed', revision: 1 });
    // This row matches both legacy per-bill and calendar branches. It must remain
    // a single retained record; a zero count must also remain distinguishable.
    seed.attendance.push({ id: `legacy-calendar-${index}`, memberId: 'A', mode: 'calendar', sourceBillId: `seed-${index}-water`, date: start, present: true, status: 'confirmed', revision: 1 });
    seed.attendance.push({ id: `legacy-count-${index}`, memberId: 'B', mode: 'count', sourceBillId: `seed-${index}-internet`, start, end, days: 0, status: 'confirmed', revision: 1 });
    for (let n = 0; n < 4; n++) seed.notifications.push({ id: `notice-${index}-${n}`, recipientId: n % 2 ? 'B' : 'A', type: 'attendance-amended', status: 'active', payload: { synthetic: true }, createdRevision: seed.household.revision });
  }
  const app = await setup(t, { seed, indexes: false }), before = await app.backup();
  const claims = { issuer, subject: 'uid-A', email: 'a@example.test' };
  async function read(path, { previous = false, actor = 'A', command } = {}) {
    const measurement = measuredD1(app.DB);
    const api = createBillingV3Api({ verifyIdentity: async () => ({ ...claims, subject: `uid-${actor}`, email: `${actor.toLowerCase()}@example.test` }), ...(previous ? { repository: previousReadRepository } : {}) });
    const response = await api.fetch(new Request(origin + path, { method: command ? 'POST' : 'GET', headers: { Origin: origin, 'X-Coliving-Request': '1', 'X-Coliving-Actor': actor, 'Content-Type': 'application/json' }, ...(command ? { body: JSON.stringify(command) } : {}) }), { DB: measurement.db, APP_ORIGIN: origin, APP_ENV: 'staging', AUTH_PROVIDER: 'firebase' });
    assert.equal(response.status, 200); return { value: await response.json(), ...measurement.metrics };
  }
  const old = new Map();
  for (const period of seed.billingPeriods) old.set(period.id, await read(`/api/v3/period?periodId=${period.id}`, { previous: true }));
  const target = seed.billingPeriods.at(-1).id, previewInput = { householdId: seed.household.id, throughPeriodId: target };
  const oldPreview = await read('/api/v3/preview', { previous: true, command: previewInput });
  assert.deepEqual(oldPreview.value.data.review.blockers, []);
  assert.equal(oldPreview.value.data.review.calculation.length, 50);
  assert.equal(oldPreview.value.data.review.totalCents, 100000);
  const oldResident = await read(`/api/v3/period?periodId=${target}`, { previous: true, actor: 'B' });
  await app.DB.batch(ddlStatements(readIndexes + previewIndex).map(sql => app.DB.prepare(sql)));
  await app.DB.batch(ddlStatements(readIndexes + previewIndex).map(sql => app.DB.prepare(sql)));
  assert.deepEqual(await app.backup(), before, 'index installation and exact retry leave every saved record/revision unchanged');
  for (const [sql, params, expected] of [
    ['SELECT * FROM bv3_invoices WHERE household_id=? AND period_id=?', [seed.household.id, target], 'bv3_invoices_period'],
    ["SELECT * FROM bv3_attendance WHERE household_id=? AND mode='calendar' AND date BETWEEN ? AND ?", [seed.household.id, '2024-01-01', '2024-01-02'], 'bv3_attendance_dates'],
    ['SELECT * FROM bv3_payments WHERE household_id=? AND bill_id=?', [seed.household.id, 'seed-0-internet'], 'bv3_payments_bill'],
    ['SELECT * FROM bv3_payments WHERE household_id=? AND invoice_id=?', [seed.household.id, 'seed-invoice-0'], 'bv3_payments_invoice'],
    ["SELECT * FROM bv3_payments WHERE household_id=? AND kind IN ('repayment','owner-reconciled') AND status='confirmed'", [seed.household.id], 'bv3_payments_preview_cash'],
  ]) {
    const plan = await app.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...params).all();
    assert.ok(plan.results.some(row => row.detail.includes(expected)), `missing index in actual native query plan: ${expected}`);
  }
  const costs = [];
  for (const period of seed.billingPeriods) {
    const current = await read(`/api/v3/period?periodId=${period.id}`), baseline = old.get(period.id);
    assert.deepEqual(current.value, baseline.value, 'same totals, privacy, duplicate elimination and ordinal order');
    assert.equal(current.metadataComplete, true); assert.ok(current.statements <= 40);
    assert.ok(current.rowsRead < baseline.rowsRead / 2, `native row scan was not reduced: ${baseline.rowsRead} -> ${current.rowsRead}`);
    costs.push({ before: baseline.rowsRead, after: current.rowsRead });
  }
  const currentPreview = await read('/api/v3/preview', { command: previewInput });
  assert.deepEqual(currentPreview.value, oldPreview.value, 'notifications and inactive cash are not inputs to preview');
  assert.ok(currentPreview.rowsRead < oldPreview.rowsRead, 'bounded cash-context queries still improve the complete 50-charge ready review');
  assert.deepEqual((await read(`/api/v3/period?periodId=${target}`, { actor: 'B' })).value, oldResident.value);
  assert.deepEqual(await app.backup(), before, 'all projections and previews remain read-only');
  const saved = await app.submit('createInvoice', { invoice: { ...invoice('after-read-index'), billingMonth: '2028-03' } });
  const retried = await app.request('/api/v3/commands', { method: 'POST', command: saved.command });
  assert.equal(retried.response.status, 200); assert.deepEqual(retried.data.data.result, saved.data.data.result);
  const after = await app.backup();
  assert.equal(after.bills.length, before.bills.length + 1); assert.equal(after.payments.length, before.payments.length + 1);
  for (const collection of ['attendance', 'bills', 'invoices', 'payments', 'settlements', 'paymentAllocations', 'commandHistory']) for (const row of before[collection]) assert.deepEqual(after[collection].find(item => item.id === row.id), row);
  t.diagnostic(`25 populated periods: native maximum rows ${Math.max(...costs.map(row => row.before))} -> ${Math.max(...costs.map(row => row.after))}; preview ${oldPreview.rowsRead} -> ${currentPreview.rowsRead}; all DTOs and existing records equal.`);
});
