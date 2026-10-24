import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { createHouseholdDemo } from '../packages/application/household.js';
import { seedD1Household } from '../packages/persistence-d1/repository.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const issuer = 'https://durable-test.cloudflareaccess.com';
const origin = 'https://durable-household.example.test';
const audience = 'durable-test-audience';
const key = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const publicKey = { ...await crypto.subtle.exportKey('jwk', key.publicKey), kid: 'native-test-key', alg: 'RS256', use: 'sig' };
const encoded = value => Buffer.from(value).toString('base64url');
async function token(actor = 'A', overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = encoded(JSON.stringify({ alg: 'RS256', kid: publicKey.kid }));
  const payload = encoded(JSON.stringify({ iss: issuer, aud: [audience], sub: `subject-${actor}`, email: `${actor.toLowerCase()}@example.test`, type: 'app', iat: now - 10, exp: now + 3600, ...overrides }));
  const signed = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${encoded(signed)}`;
}
async function bundle(contents) {
  const result = await build({ ...(contents ? { stdin: { contents, resolveDir: root, sourcefile: 'native-test-entry.js' } } : { entryPoints: [join(root, 'apps/api/worker.js')] }),
    bundle: true, write: false, format: 'esm', platform: 'neutral', target: 'es2022', external: ['cloudflare:workers'], logLevel: 'silent' });
  return result.outputFiles[0].text;
}
const script = await bundle();
const migrations = await Promise.all(['0001_schema_metadata.sql', '0002_shared_households.sql'].map(name => readFile(join(root, 'database/migrations', name), 'utf8')));

async function setup(t, { staging = false, persist = false } = {}) {
  const directory = persist ? await mkdtemp(join(tmpdir(), 'coliving-native-d1-')) : undefined;
  let keyRequests = 0; const logs = [];
  const options = convertV4MiniflareOptions({ name: 'native-household', compatibilityDate: '2026-10-12', modules: true, script,
    bindings: { ACCESS_ISSUER: issuer, ACCESS_AUD: audience, APP_ORIGIN: origin, ...(staging ? { APP_ENV: 'staging' } : {}) },
    durableObjects: { HOUSEHOLD_API: { className: 'HouseholdApi', useSQLite: true } }, unsafeInspectDurableObjects: true,
    d1Databases: { DB: 'native-household-database' }, ...(directory ? { resourcePersistencePath: directory } : {}),
    handleStructuredLogs: log => logs.push(log),
    outboundService: async request => { keyRequests++; assert.equal(request.url, `${issuer}/cdn-cgi/access/certs`); return Response.json({ keys: [publicKey] }); },
  });
  let runtime = new Miniflare(options), DB;
  t.after(async () => {
    await runtime.dispose();
    // Only the exact temporary directory created above is removed.
    if (directory) { assert.equal(resolve(directory).startsWith(resolve(tmpdir()) + '\\') || resolve(directory).startsWith(resolve(tmpdir()) + '/'), true); await rm(directory, { recursive: true, force: true }); }
  });
  DB = await runtime.getD1Database('DB');
  for (const sql of migrations) {
    const statements = sql.replace(/^--.*$/gm, '').split(';').map(value => value.trim()).filter(Boolean);
    await DB.batch(statements.map(statement => DB.prepare(statement)));
  }
  const state = createHouseholdDemo();
  await seedD1Household(DB, { state, identities: state.members.map(({ id }) => ({ memberId: id, email: `${id.toLowerCase()}@example.test`, issuer })), migrationId: 'native-initial', sourceChecksum: '1'.repeat(64), importedAt: new Date().toISOString() });
  async function request(path, { actor = 'A', method = 'GET', body, rawBody, headers = {}, jwt } = {}) {
    const response = await runtime.dispatchFetch(`${origin}${path}`, { method,
      // Early body/CSRF rejection closes the local workerd HTTP socket. Avoid
      // Undici reusing that socket between otherwise independent test requests.
      headers: { Connection: 'close', 'Cf-Access-Jwt-Assertion': jwt ?? await token(actor), Origin: origin, 'X-Coliving-Request': '1', 'X-Coliving-Actor': actor, 'Content-Type': 'application/json', ...headers },
      ...(method !== 'GET' ? { body: rawBody ?? JSON.stringify(body), ...(rawBody instanceof ReadableStream ? { duplex: 'half' } : {}) } : {}) });
    return { response, data: await response.json() };
  }
  return { state, request, logs, get DB() { return DB; }, get runtime() { return runtime; }, get keyRequests() { return keyRequests; },
    async restart() { await runtime.dispose(); runtime = new Miniflare(options); DB = await runtime.getD1Database('DB'); },
    async stored() { return JSON.parse((await DB.prepare('SELECT state_json FROM households WHERE id = ?').bind(state.id).first()).state_json); },
    command(fields = {}) { return { type: 'editBill', billId: 'water', patch: { amount: '101.00' }, householdId: state.id, expectedRevision: 0, commandId: 'native-edit', ...fields }; },
  };
}

test('native gateway → SQLite DO → signed Access verification → D1 preserves the API contract', async t => {
  const app = await setup(t, { staging: true });
  const first = await app.request('/api/session');
  assert.equal(first.response.status, 200); assert.equal(first.data.actor, 'A'); assert.equal(first.data.environment, 'staging');
  assert.equal(first.data.state.revision, 0); assert.equal(first.data.view.role, 'owner'); assert.equal(app.keyRequests, 1);
  assert.equal((await app.request('/api/household')).data.state.revision, 0); assert.equal(app.keyRequests, 1);
  const resident = await app.request('/api/session', { actor: 'C' });
  assert.equal(resident.data.view.role, 'resident'); assert.deepEqual(Object.keys(resident.data.view.bills[0].attendance), ['C']);
  assert.deepEqual(Object.keys(resident.data.view.bills[0].calculation.shares), ['A', 'B', 'C', 'D']);
  assert.equal((await app.request('/api/session', { jwt: '' })).response.status, 401);
  assert.equal((await app.request('/api/session', { jwt: await token('A', { aud: ['different'] }) })).response.status, 401);
  assert.equal((await app.request('/api/session', { actor: 'Unknown' })).response.status, 403);
  assert.equal((await app.request('/api/backup', { actor: 'C' })).response.status, 403);
  assert.deepEqual((await app.request('/api/backup')).data.state, app.state);
  assert.equal((await app.request('/api')).response.status, 404);
});

test('native correlation markers separate activations and actions without logging credentials or financial inputs', async t => {
  const app = await setup(t);
  const jwt = await token();
  await app.request('/api/session?private-query=do-not-log', { jwt, headers: { 'X-Coliving-Trace': 'caller-secret-trace', Cookie: 'private-cookie=do-not-log' } });
  await app.request('/api/private-person-name?secret=do-not-log');
  await app.request('/api/commands', { method: 'POST', body: app.command({ patch: { amount: '107.31' } }) });
  const captured = app.logs.map(row => JSON.parse(row.message));
  const requests = captured.filter(row => row.event === 'household-api-request');
  assert.equal(requests.length, 6); assert.equal(captured.filter(row => row.event === 'household-api-action').length, 1);
  assert.equal(captured.find(row => row.event === 'household-api-action').action, 'editBill');
  const gateway = requests.filter(row => row.kind === 'gateway'), object = requests.filter(row => row.kind === 'object');
  assert.deepEqual(gateway.map(row => row.cold), [true, false, false]); assert.deepEqual(object.map(row => row.cold), [true, false, false]);
  assert.equal(new Set(gateway.map(row => row.activationId)).size, 1); assert.equal(new Set(object.map(row => row.activationId)).size, 1);
  assert.notEqual(gateway[0].activationId, object[0].activationId);
  assert.deepEqual(gateway.map(row => row.traceId), object.map(row => row.traceId)); assert.equal(new Set(gateway.map(row => row.traceId)).size, 3);
  assert.equal(gateway[1].path, '/api/other');
  const serialized = JSON.stringify(captured);
  for (const secret of [jwt, 'private-cookie', 'caller-secret-trace', 'private-person-name', 'do-not-log', '107.31', 'a@example.test']) assert.equal(serialized.includes(secret), false);
  await app.runtime.unsafeEvictDurableObject('native-household', 'HouseholdApi', { name: 'household-api' });
  await app.request('/api/session');
  const after = app.logs.map(row => JSON.parse(row.message)).filter(row => row.event === 'household-api-request');
  const afterObject = after.filter(row => row.kind === 'object').at(-1), afterGateway = after.filter(row => row.kind === 'gateway').at(-1);
  assert.equal(afterObject.cold, true); assert.notEqual(afterObject.activationId, object[0].activationId);
  assert.equal(afterGateway.cold, false); assert.equal(afterGateway.activationId, gateway[0].activationId);
});

test('native object enforces command limits, CSRF, identity and authority before writing', async t => {
  const app = await setup(t);
  for (const [options, status] of [
    [{ rawBody: new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(' '.repeat(128001))); controller.close(); } }) }, 413], [{ rawBody: '{invalid' }, 400],
    [{ headers: { 'Content-Type': 'text/plain' } }, 415], [{ headers: { Origin: 'https://attacker.example.test' } }, 403],
    [{ headers: { 'X-Coliving-Actor': 'C' } }, 409], [{ actor: 'C' }, 403],
    [{ body: app.command({ actor: 'A' }) }, 403], [{ body: app.command({ householdId: 'foreign-household' }) }, 403],
  ]) {
    let result;
    try { result = await app.request('/api/commands', { method: 'POST', body: app.command(), ...options }); }
    catch (error) { throw new Error(`Native command expected status ${status} failed`, { cause: error }); }
    assert.equal(result.response.status, status, JSON.stringify(result.data));
  }
  assert.deepEqual(await app.stored(), app.state);
});

test('native concurrent commands retain D1 CAS, retry receipts and a committed lost response', async t => {
  const app = await setup(t); await app.request('/api/session');
  const commands = [app.command({ commandId: 'concurrent-one', patch: { amount: '102.00' } }), app.command({ commandId: 'concurrent-two', patch: { amount: '103.00' } })];
  const results = await Promise.all(commands.map(body => app.request('/api/commands', { method: 'POST', body })));
  assert.deepEqual(results.map(result => result.response.status).sort(), [200, 409]);
  const winner = commands[results.findIndex(result => result.response.status === 200)], stored = await app.stored();
  assert.equal(stored.revision, 1); assert.equal(stored.appliedCommands.length, 1);
  // A browser that lost the successful HTTP response sends exactly the same
  // command and receives its already-committed result, without a second write.
  const retry = await app.request('/api/commands', { method: 'POST', body: winner });
  assert.equal(retry.response.status, 200); assert.equal(retry.data.state.revision, 1); assert.deepEqual(await app.stored(), stored);
  const reused = await app.request('/api/commands', { method: 'POST', body: { ...winner, patch: { amount: '109.00' } } });
  assert.equal(reused.response.status, 409); assert.deepEqual(await app.stored(), stored);
});

test('native object eviction and runtime restart reload D1; the object holds no financial tables', async t => {
  const app = await setup(t, { persist: true });
  assert.equal((await app.request('/api/commands', { method: 'POST', body: app.command() })).response.status, 200);
  const saved = await app.stored();
  const objectStorage = await app.runtime.unsafeGetDurableObjectStorage('native-household', 'HouseholdApi', { name: 'household-api' });
  const tables = await objectStorage.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' AND name NOT LIKE '__miniflare_%'");
  assert.deepEqual(tables, []);
  await app.runtime.unsafeEvictDurableObject('native-household', 'HouseholdApi', { name: 'household-api' });
  assert.equal((await app.request('/api/household')).data.state.revision, 1); assert.deepEqual(await app.stored(), saved);
  await app.restart();
  const restarted = await app.request('/api/session'); assert.equal(restarted.response.status, 200, JSON.stringify(restarted.data));
  assert.equal(restarted.data.state.revision, 1); assert.deepEqual(await app.stored(), saved);
  const retry = await app.request('/api/commands', { method: 'POST', body: app.command() });
  assert.equal(retry.response.status, 200); assert.deepEqual(await app.stored(), saved);
});

test('native D1 write failure returns retryable failure and leaves the household unchanged', async t => {
  const app = await setup(t); await app.request('/api/session');
  await app.DB.prepare("CREATE TRIGGER test_block_write BEFORE UPDATE ON households BEGIN SELECT RAISE(ABORT, 'private storage details'); END").run();
  const failed = await app.request('/api/commands', { method: 'POST', body: app.command() });
  assert.equal(failed.response.status, 503); assert.doesNotMatch(JSON.stringify(failed.data), /private storage details/);
  assert.deepEqual(await app.stored(), app.state);
  await app.DB.prepare('DROP TRIGGER test_block_write').run();
  assert.equal((await app.request('/api/commands', { method: 'POST', body: app.command() })).response.status, 200);
});

test('native fixed-charge payment journey retains exact cents, recipient authority and immutable snapshots', async t => {
  const app = await setup(t); let revision = 0, sequence = 0;
  async function submit(type, fields, actor = 'A', expected = 200) {
    const body = { householdId: app.state.id, expectedRevision: revision, commandId: `journey-${++sequence}`, type, ...fields };
    const result = await app.request('/api/commands', { method: 'POST', actor, body });
    assert.equal(result.response.status, expected, JSON.stringify(result.data));
    if (expected === 200) revision = result.data.state.revision;
    return result;
  }
  await submit('createInvoice', { invoice: { id: 'test-invoice', billingMonth: '2026-10', paid: false, bills: [{ id: 'twenty-test', category: 'internet', amount: '20.00', taxBasis: 'inclusive', start: '2026-10-01', end: '2026-10-31', participantIds: ['A', 'C'] }] } });
  await submit('finalizeBills', { billIds: ['twenty-test'] });
  const snapshot = (await app.stored()).bills.find(bill => bill.id === 'twenty-test').snapshot;
  assert.deepEqual(snapshot.calculation.shares, { A: 1000, C: 1000 });
  assert.equal((await app.request('/api/session', { actor: 'C' })).data.view.settlement.obligations.length, 0);
  await submit('recordInvoicePayment', { invoiceId: 'test-invoice', billIds: ['twenty-test'], expectedTotalCents: 2000, paidOn: '2026-10-24' });
  const outstanding = async () => (await app.request('/api/session', { actor: 'C' })).data.view.settlement.obligations.find(row => row.billId === 'twenty-test').remainingCents;
  assert.equal(await outstanding(), 1000);
  await submit('submitReimbursement', { id: 'test-partial', toId: 'A', paidOn: '2026-10-24', allocations: [{ billId: 'twenty-test', amountCents: 400 }] }, 'C');
  assert.equal(await outstanding(), 1000);
  await submit('confirmReimbursement', { reimbursementId: 'test-partial' }, 'C', 403);
  await submit('confirmReimbursement', { reimbursementId: 'test-partial' }, 'B', 403);
  await submit('confirmReimbursement', { reimbursementId: 'test-partial' });
  assert.equal(await outstanding(), 600);
  await submit('submitReimbursement', { id: 'test-overpayment', toId: 'A', paidOn: '2026-10-24', allocations: [{ billId: 'twenty-test', amountCents: 601 }] }, 'C', 422);
  await submit('recordHistoricalReconciliation', { id: 'wrong-authority', fromId: 'C', toId: 'A', paidOn: '2026-10-24', reason: 'Test ordinary authority boundary', allocations: [{ billId: 'twenty-test', amountCents: 100 }] }, 'A', 422);
  await submit('reverseReimbursement', { reimbursementId: 'test-partial', reason: 'Test receipt correction' });
  assert.equal(await outstanding(), 1000);
  const saved = await app.stored();
  assert.deepEqual(saved.bills.find(bill => bill.id === 'twenty-test').snapshot, snapshot);
  assert.deepEqual(saved.reimbursements[0].history.map(row => row.status), ['pending', 'confirmed', 'reversed']);
  assert.equal(saved.billPayments.filter(row => row.billId === 'twenty-test').length, 1);
});

test('native gateway streams unchanged requests/responses to one fixed object and leaves other routes to assets', async t => {
  const probeScript = await bundle(`import gateway from './apps/api/worker.js'; export default { fetch(request) { return gateway.fetch(request, { HOUSEHOLD_API: { idFromName(name) { if (name !== 'household-api') throw new Error('unstable object name'); return name; }, get(id) { if(id !== 'household-api') throw new Error('wrong object'); return { fetch(forwarded) { if (forwarded.bodyUsed || forwarded.url !== request.url || forwarded.method !== request.method) throw new Error('request was consumed or changed'); return new Response(forwarded.body, {status: 202, headers: {'X-Stream-Probe': forwarded.headers.get('X-Stream-Probe'), 'Content-Type':'text/plain'}}); } }; } }, ASSETS: { fetch() { return new Response('asset route', {status: 203}); } } }); } };`);
  const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'native-gateway-probe', compatibilityDate: '2026-10-12', modules: true, script: probeScript, handleStructuredLogs() {} })); t.after(() => runtime.dispose());
  for (const path of ['/api', '/api/commands?object=untrusted']) {
    const response = await runtime.dispatchFetch(`${origin}${path}`, { method: 'POST', body: 'untouched streamed bytes', headers: { 'X-Stream-Probe': 'preserved' } });
    assert.equal(response.status, 202); assert.equal(response.headers.get('X-Stream-Probe'), 'preserved'); assert.equal(await response.text(), 'untouched streamed bytes');
  }
  assert.equal((await runtime.dispatchFetch(`${origin}/apiary`)).status, 203);
  assert.equal((await runtime.dispatchFetch(`${origin}/`)).status, 203);
});

test('native missing/failing object bindings fail closed without running the API or leaking details', async t => {
  const probeScript = await bundle(`import gateway from './apps/api/worker.js'; import {DurableObject} from 'cloudflare:workers'; export class Failure extends DurableObject { fetch() { throw new Error('internal object failure'); } } export default { fetch(request,env) { return gateway.fetch(request, new URL(request.url).pathname === '/api/missing' ? {} : env); } };`);
  const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'native-gateway-failure', compatibilityDate: '2026-10-12', modules: true, script: probeScript,
    durableObjects: { HOUSEHOLD_API: { className: 'Failure', useSQLite: true } }, handleStructuredLogs() {} })); t.after(() => runtime.dispose());
  for (const path of ['/api/missing', '/api/session']) {
    const response = await runtime.dispatchFetch(`${origin}${path}`), payload = await response.json();
    assert.equal(response.status, 503); assert.equal(response.headers.get('Retry-After'), '1');
    assert.equal(response.headers.get('Cache-Control'), 'no-store'); assert.equal(payload.code, 'UNAVAILABLE'); assert.doesNotMatch(JSON.stringify(payload), /internal object failure/);
  }
});
