import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createBodyVerifier, parseBodyBytes, readBoundedBytes, MAX_BODY_BYTES, MAX_BACKUP_BYTES, bodyLimitForPath } from '../tools/verification/response-proof.js';
import { COLLECTIONS } from '../packages/billing-v3/storage-schema.js';

import { fictionalModel, nativeD1 } from './helpers/billing-v3.js';
import { modelSchemaSQL } from '../packages/billing-v3/storage-schema.js';
import { createBillingV3Repository } from '../packages/billing-v3/repository.js';
import { createBillingV3Api } from '../apps/api/billing-v3.js';

const origin = 'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev';
const encode = value => Buffer.from(JSON.stringify(value));
const actor = { id: 'private-actor', active: true, role: 'owner' };
const envelope = (scope = 'session', data = {}, rev = 7) => ({ apiVersion: 3, actor: actor.id, environment: 'staging', scope, household: { id: 'private-household', revision: rev }, members: [actor], data });
const startup = () => envelope('startup', { section: 'home', selectedPeriodId: 'private-period', billingPeriods: [{ id: 'private-period' }], page: { period: { id: 'private-period' }, chargeCount: 1, invoiceCount: 1, historicalBreakdown: null } });
const backup = () => ({ formatVersion: 3, source: 'shared-d1', savedAt: '2026-10-27T01:00:00.000Z', state: { modelVersion: 3, household: { id: 'private-household', revision: 7, primaryOwnerId: actor.id }, ...Object.fromEntries(COLLECTIONS.map(key => [key, key === 'members' ? [actor] : []])) } });
const context = (path = '/api/v3/session', extra = {}) => ({ url: origin + path, role: 'owner', ...extra });

test('direct bytes are fully decoded as fatal UTF8 and JSON, with exact raw-byte hash', () => {
  const bytes = encode({ unicode: '你好☃', value: 123 });
  const parsed = parseBodyBytes(bytes);
  assert.deepEqual(parsed.data, { unicode: '你好☃', value: 123 });
  assert.equal(parsed.bytes, bytes.length); assert.equal(parsed.bodySha256, createHash('sha256').update(bytes).digest('hex'));
  assert.throws(() => parseBodyBytes(Buffer.from([123, 34, 120, 34, 58, 34, 0xc3, 0x28, 34, 125])), { code: 'BODY_UTF8' });
  assert.throws(() => parseBodyBytes(Buffer.from('{"unfinished":')), { code: 'BODY_JSON' });
  assert.throws(() => parseBodyBytes(Buffer.alloc(0)), { code: 'BODY_SIZE' });
  assert.throws(() => parseBodyBytes(Buffer.alloc(MAX_BODY_BYTES + 1)), { code: 'BODY_SIZE' });
});

test('stream reader enforces the original8MiB bound and cancels overrun, preserving stream rejection', async () => {
  assert.deepEqual(await readBoundedBytes(new Response(encode({ complete: true }))), encode({ complete: true }));
  let canceled = false;
  const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(MAX_BODY_BYTES)); controller.enqueue(new Uint8Array(1)); }, cancel() { canceled = true; } });
  await assert.rejects(readBoundedBytes({ body }), { code: 'BODY_SIZE' }); assert.equal(canceled, true);
  const original = Error('private-error');
  await assert.rejects(readBoundedBytes({ body: new ReadableStream({ start(controller) { controller.error(original); } }) }), error => error === original);
  const originalResponse = new Response(new Uint8Array(MAX_BODY_BYTES + 1));
  await assert.rejects(Promise.race([readBoundedBytes(originalResponse.clone()), new Promise((_, reject) => setTimeout(() => reject(Error('Tee cancellation blocked observer')), 200))]), { code: 'BODY_SIZE' });
  await originalResponse.arrayBuffer();
});

test('current route, role, actor, collection and scope mismatches cannot create success proof', () => {
  const verify = createBodyVerifier();
  const valid = startup();
  assert.equal(verify(encode(valid), context('/api/v3/startup')).routeShapeValidated, true);
  for (const [value, request] of [
    [valid, context('/api/v3/period')], [valid, context('/api/v3/startup?section=bills')],
    [valid, context('/api/v3/startup', { role: 'resident' })],
    [{ ...valid, actor: 'unknown' }, context('/api/v3/startup')],
    [{ ...valid, data: { ...valid.data, billingPeriods: {} } }, context('/api/v3/startup')],
    [{ ...valid, environment: 'production' }, context('/api/v3/startup')],
    [valid, context('/api/unknown')], [valid, { url: 'https://unrelated.example/api/v3/startup' }],
  ]) assert.throws(() => verify(encode(value), request), { code: 'BODY_SHAPE' });
});

test('GET comparisons are explicit after the first baseline and key exact privateURL, role, actor and revision', () => {
  const verify = createBodyVerifier(), request = context('/api/v3/session?private-query=one');
  const first = verify(encode(envelope()), request), second = verify(encode(envelope()), request);
  assert.deepEqual([first.stableGet, first.stableBaseline, first.stableCompared, first.stableMatched], [true, true, false, null]);
  assert.deepEqual([second.stableGet, second.stableBaseline, second.stableCompared, second.stableMatched], [true, false, true, true]);
  assert.throws(() => verify(encode(envelope('session', { changed: true })), request), { code: 'BODY_SHAPE' });
  assert.equal(verify(encode(envelope('session', { changed: true }, 8)), request).stableBaseline, true);
  assert.equal(verify(encode(envelope('session', { changed: true })), context('/api/v3/session?private-query=two')).stableBaseline, true);
  const privateSerialization = JSON.stringify(first);
  assert.doesNotMatch(privateSerialization, /private-actor|private-household|private-query|one|Bearer|savedAt/);
  assert.equal(first.jsonParsed, true); assert.equal(first.strictUtf8, true); assert.equal(first.actorShapeValidated, true); assert.equal(first.actorSource, 'response-actor-record');
});

test('backup omits only canonical top-level savedAt from stable projection and keeps complete nested state bound', () => {
  const verify = createBodyVerifier(), first = backup(), second = { ...first, savedAt: '2026-10-27T02:00:00.000Z' };
  const a = verify(encode(first), context('/api/backup')), b = verify(encode(second), context('/api/backup'));
  assert.notEqual(a.bodySha256, b.bodySha256); assert.equal(a.projectionSha256, b.projectionSha256); assert.equal(b.stableMatched, true);
  const changed = structuredClone(second); changed.state.household.savedAt = 'nested-private-value';
  assert.throws(() => verify(encode(changed), context('/api/backup')), { code: 'BODY_SHAPE' });
  assert.throws(() => verify(encode({ ...second, savedAt: '2026-10-27' }), context('/api/backup')), { code: 'BODY_SHAPE' });
  assert.throws(() => verify(encode(second), context('/api/backup', { role: 'resident' })), { code: 'BODY_SHAPE' });
  const missing = backup(); delete missing.state.commandHistory;
  assert.throws(() => verify(encode(missing), context('/api/backup')), { code: 'BODY_SHAPE' });
});

test('every current projected route has declared collection shapes; POSTs receive no stableGET credit', () => {
  const verify = createBodyVerifier();
  const period = { period: { id: 'p1' }, bills: [], invoices: [], attendance: [], payments: [], settlements: [], calculations: [], historicalBreakdown: null };
  for (const [path, scope, data] of [
    ['/api/v3/period?periodId=p1', 'period', period], ['/api/v3/periods', 'periods', { billingPeriods: [] }],
    ['/api/v3/attendance?start=2026-01-01&end=2026-01-02', 'attendance', { attendance: [] }],
    ['/api/v3/balances', 'balances', { obligations: [], payments: [], paymentAllocations: [], settlements: [] }],
    ['/api/v3/notifications', 'notifications', { notifications: [] }],
  ]) assert.equal(verify(encode(envelope(scope, data)), context(path)).routeShapeValidated, true);
  assert.throws(() => verify(encode(envelope('period', period)), context('/api/v3/period?periodId=wrong')), { code: 'BODY_SHAPE' });
  const preview = verify(encode(envelope('preview', { review: {} })), context('/api/v3/preview', { method: 'POST' }));
  assert.deepEqual([preview.stableGet, preview.stableCompared, preview.stableMatched], [false, false, null]);
  const command = { ...envelope('command', { result: {} }), receipt: { id: 'receipt', revision: 7 } };
  assert.equal(verify(encode(command), context('/api/v3/commands', { method: 'POST' })).routeShapeValidated, true);
  const empty = startup(); empty.data.billingPeriods = []; empty.data.selectedPeriodId = null; empty.data.page.period = null;
  assert.equal(verify(encode(empty), context('/api/v3/startup')).routeShapeValidated, true);
  const absent = startup(); absent.data.selectedPeriodId = 'not-in-index';
  assert.throws(() => verify(encode(absent), context('/api/v3/startup')), { code: 'BODY_SHAPE' });
  assert.throws(() => verify(encode(envelope('period', period)), context('/api/v3/period?billId=missing')), { code: 'BODY_SHAPE' });
  const attendance = envelope('attendance', { attendance: [{id:'a',memberId:'someone-else',mode:'calendar',date:'2026-01-01'}] });
  assert.throws(() => verify(encode(attendance), context('/api/v3/attendance?start=2026-01-01&end=2026-01-02')), { code: 'BODY_SHAPE' });
});

test('only exactbackup body proof accepts8–16MiB; default/nonbackup remain8MiB and >16MiB fails', async () => {
  const value=backup();value.state.household.sourceEvidence={padding:'x'.repeat(MAX_BODY_BYTES)};
  const bytes=encode(value),verify=createBodyVerifier();assert.ok(bytes.length>MAX_BODY_BYTES&&bytes.length<MAX_BACKUP_BYTES);
  const proof=verify(bytes,context('/api/backup'));assert.equal(proof.bytes,bytes.length);assert.equal(proof.maxAcceptedBytes,MAX_BACKUP_BYTES);
  assert.throws(()=>verify(bytes,context('/api/v3/session')),{code:'BODY_SIZE'});
  assert.throws(()=>parseBodyBytes(bytes),{code:'BODY_SIZE'});
  assert.throws(()=>verify(Buffer.alloc(MAX_BACKUP_BYTES+1),context('/api/backup')),{code:'BODY_SIZE'});
  await assert.rejects(readBoundedBytes(new Response(new Uint8Array(MAX_BACKUP_BYTES+1)),{maxBytes:MAX_BACKUP_BYTES}),{code:'BODY_SIZE'});
  assert.throws(()=>parseBodyBytes(Buffer.from('{}'),{maxBytes:Infinity}),/Declared8\/16MiB/);
  assert.equal(bodyLimitForPath('/api/backup'),MAX_BACKUP_BYTES);assert.equal(bodyLimitForPath('/api/backup/'),MAX_BODY_BYTES);
  assert.equal(bodyLimitForPath('/api/backup','POST'),MAX_BODY_BYTES);
  assert.throws(()=>verify(bytes,context('/api/backup',{method:'POST'})),{code:'BODY_SIZE'});
});

for (const withPeriod of [false, true]) test(`proof accepts actual v3 API projections for both roles (${withPeriod ? 'populated' : 'empty'} period index)`, async t => {
  const db = nativeD1(); t.after(() => db.sqlite.close()); db.sqlite.exec(modelSchemaSQL());
  const model = fictionalModel(), identity = actor => ({ issuer: 'https://securetoken.google.com/synthetic-proof', subject: `subject-${actor}`, email: `${actor.toLowerCase()}@example.test` });
  model.loginIdentities = ['A','B'].map(actor => ({ id: `identity-${actor}`, memberId: actor, provider: 'firebase', active: true, ...identity(actor) }));
  if (withPeriod) model.billingPeriods = [{ id: 'proof-period', label: 'Fictional October', month: '2026-10', start: '2026-10-01', end: '2026-10-31', order: 0, status: 'open', checklist: [] }];
  await createBillingV3Repository(db).importModel(model);
  const api = createBillingV3Api({ verifyIdentity: async request => identity(request.headers.get('x-test-actor')) });
  const verify = createBodyVerifier();
  for (const [actor, role] of [['A','owner'],['B','resident']]) {
    const paths = ['/api/v3/session','/api/v3/periods','/api/v3/balances','/api/v3/notifications','/api/v3/attendance?start=2026-10-01&end=2026-10-31',
      ...['home','bills','attendance','balances','household','notifications'].map(section => '/api/v3/startup?section=' + section + (section === 'attendance' ? '&start=2026-10-01&end=2026-10-31' : '')),
      ...(withPeriod ? ['/api/v3/period?periodId=proof-period'] : []), ...(role === 'owner' ? ['/api/backup'] : [])];
    for (const path of paths) for (let repeat = 0; repeat < 2; repeat++) {
      const url = origin + path;
      const response = await api.fetch(new Request(url, { headers: { 'x-test-actor': actor, 'X-Coliving-Request': '1', Origin: origin } }),
        { DB: db, APP_ORIGIN: origin, APP_ENV: 'staging', AUTH_PROVIDER: 'firebase' });
      assert.equal(response.status, 200, `${role} ${path}`);
      const proof = verify(await response.arrayBuffer(), { url, method: 'GET', role });
      assert.equal(proof.strictUtf8, true); assert.equal(proof.jsonParsed, true);
      assert.equal(proof.stableBaseline, repeat === 0); assert.equal(proof.stableCompared, repeat === 1);
    }
  }
});
