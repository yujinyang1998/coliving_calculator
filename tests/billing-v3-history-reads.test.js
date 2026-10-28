import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Miniflare, convertV4MiniflareOptions, Log, LogLevel } from 'miniflare';
import { createBillingV3Api } from '../apps/api/billing-v3.js';
import { createBillingV3Repository, modelInsert } from '../packages/billing-v3/repository.js';
import { COLLECTIONS, MODEL_CONTRACT, encodeRecord, modelSchemaSQL } from '../packages/billing-v3/storage-schema.js';
import { fictionalModel, importedModel, nativeD1 } from './helpers/billing-v3.js';

const issuer = 'https://securetoken.google.com/fictional-history-reads';
const claims = actor => ({ issuer, subject: `subject-${actor}`, email: `${actor.toLowerCase()}@example.test` });
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const origin = 'https://fictional.example.test';
function identities(model, actors) {
  model.loginIdentities = actors.map(memberId => ({ id: `login-${memberId}`, memberId, provider: 'firebase', active: true, ...claims(memberId) }));
}
function api({ fullFieldReference = false } = {}) {
  const referenceCache = {};
  return createBillingV3Api({ verifyIdentity: async request => claims(request.headers.get('x-test-actor')),
    ...(fullFieldReference ? { repository: (binding, options) => {
      const repository = createBillingV3Repository(binding, { ...options, cacheBinding: referenceCache });
      return { ...repository, readScope(session, selections, readOptions) {
        // Reproduce the previous read plan: every field plus the unused startup
        // Balances settlements. Financial computation and wire projection stay real.
        const original = selections.map(({ fields: _fields, ...selection }) => selection);
        if (original.some(row => row.collection === 'obligations') && !original.some(row => row.collection === 'settlements')) original.push({ collection: 'settlements' });
        return repository.readScope(session, original, readOptions);
      } };
    } } : {}) });
}
async function read(application, db, path, actor) {
  let metrics; const originalLog = console.info;
  console.info = text => { const event = JSON.parse(text); if (event.event === 'billing-v3-storage') metrics = event; };
  try {
    const response = await application.fetch(new Request(origin + path, { headers: { 'x-test-actor': actor,
      'X-Coliving-Trace': randomUUID(), 'X-Coliving-Request': '1', Origin: origin } }), { DB: db, APP_ORIGIN: origin, APP_ENV: 'staging', AUTH_PROVIDER: 'firebase' });
    const value = await response.json(); assert.equal(response.status, 200, JSON.stringify(value));
    return { value, metrics };
  } finally { console.info = originalLog; }
}

test('projected startup and notification reads preserve imported owner/resident responses and full detailed contracts', async t => {
  const db = nativeD1(); db.sqlite.exec(modelSchemaSQL()); t.after(() => db.sqlite.close());
  const model = importedModel(), owner = model.household.primaryOwnerId;
  const resident = model.members.find(row => row.active && row.role === 'resident').id;
  identities(model, [owner, resident]);
  const repository = createBillingV3Repository(db); await repository.importModel(model);
  const candidate = api(), reference = api({ fullFieldReference: true }), period = model.billingPeriods[0].id;
  for (const actor of [owner, resident]) {
    for (const path of ['/api/v3/periods', `/api/v3/period?periodId=${period}`,
      '/api/v3/balances', '/api/v3/notifications', '/api/v3/startup?section=home', '/api/v3/startup?section=bills',
      '/api/v3/startup?section=balances', '/api/v3/startup?section=notifications',
      `/api/v3/startup?section=attendance&periodId=${period}&memberId=${actor}&start=2024-01-01&end=2024-12-31`]) {
      assert.deepEqual((await read(candidate, db, path, actor)).value, (await read(reference, db, path, actor)).value, `${actor}: ${path}`);
    }
  }
  const before = await read(reference, db, '/api/backup', owner), after = await read(candidate, db, '/api/backup', owner);
  assert.deepEqual(after.value.state, before.value.state);
});

function largeFictionalHistory() {
  const model = fictionalModel(), padding = 'Fictional inert evidence. '.repeat(28400);
  identities(model, ['A', 'B', 'C']);
  model.billingPeriods = Array.from({ length: 12 }, (_, index) => ({ id: `period-${index}`, month: '2024-01', start: '2024-01-01', end: '2024-01-31',
    order: index, label: `Fictional period ${index}`, status: 'published', checklist: [], sourceEvidence: { padding } }));
  model.bills = model.billingPeriods.map((period, index) => ({ id: `bill-${index}`, periodId: model.billingPeriods[0].id, category: 'internet', amount: '1',
    start: '2024-01-01', end: '2024-01-31', participantIds: ['A', 'B'], method: 'equal-people', status: 'finalized', sourceKind: 'ordinary', sourceEvidence: { padding } }));
  model.settlements = model.billingPeriods.map((period, index) => ({ id: `statement-${index}`, version: 1, kind: index === 1 ? 'correction' : 'settlement',
    ...(index === 1 ? { correctsId: 'statement-0' } : {}), periodIds: [period.id], billIds: [`bill-${index}`], status: index === 1 ? 'scheduled' : 'published',
    snapshot: { calculation: [{ billId: `bill-${index}`, amountCents: 100, shares: { B: 100 }, sourceInput: { privateFictional: true } }] }, sourceEvidence: { padding } }));
  model.obligations = [
    { id: 'charge', settlementId: 'statement-0', billId: 'bill-0', kind: 'charge', fromId: 'B', toId: 'A', status: 'active', amountCents: 100, originalChargeCents: 100, correctedChargeCents: 60 },
    { id: 'refund', rootId: 'charge', settlementId: 'statement-0', billId: 'bill-0', kind: 'refund', fromId: 'A', toId: 'B', status: 'active', amountCents: 20 },
  ];
  model.payments = [['received', 'B', 'A', 80, 'confirmed'], ['refunded', 'A', 'B', 5, 'confirmed'],
    ['reversed', 'B', 'A', 10, 'reversed'], ['pending-refund', 'A', 'B', 5, 'pending']].map(([id, fromId, toId, amountCents, status]) => ({
    id, kind: 'repayment', fromId, toId, amountCents, status, paidOn: '2024-02-01', reason: 'Fictional receipt', history: [{ status, at: '2024-02-01T00:00:00Z' }] }));
  model.paymentAllocations = model.payments.map(payment => ({ id: `allocation-${payment.id}`, paymentId: payment.id, obligationId: payment.fromId === 'B' ? 'charge' : 'refund', amountCents: payment.amountCents }));
  model.attendance = [
    { id: 'absent', memberId: 'B', mode: 'calendar', date: '2024-01-01', present: false, status: 'confirmed' },
    { id: 'zero-count', memberId: 'B', mode: 'count', periodId: 'period-0', days: 0, start: '2024-01-01', end: '2024-01-31', status: 'confirmed' },
  ];
  model.notifications = ['A', 'B'].flatMap(recipientId => [
    { id: `payment-notice-${recipientId}`, recipientId, type: 'payment-confirmed', targetPaymentId: 'received', payload: {}, status: 'active', history: [{ at: '2024-02-01T00:00:00Z' }] },
    { id: `statement-notice-${recipientId}`, recipientId, type: 'settlement-published', targetSettlementId: 'statement-0', payload: {}, status: 'active', history: [] },
  ]);
  return model;
}
function schemaStatements(sql) {
  const statements = []; let pending = '';
  for (const line of sql.split(/\r?\n/)) {
    if (/^\s*--/.test(line) || !line.trim()) continue;
    pending += line + '\n';
    if (/^\s*CREATE TRIGGER/.test(pending) ? /END;\s*$/.test(pending) : /;\s*$/.test(pending)) { statements.push(pending); pending = ''; }
  }
  assert.equal(pending.trim(), ''); return statements;
}
async function seed(db, model) {
  // Each fixture parameter stays below D1's value limit, unlike one giant
  // collection JSON parameter. The fictional fixture never contacts a provider.
  for (const collection of ['household', 'members', 'billingPeriods', 'invoices', 'bills', 'attendance', 'settlements', 'obligations', 'payments', 'paymentAllocations', 'loginIdentities', 'notifications', 'commandHistory']) {
    const rows = collection === 'household' ? [model.household] : model[collection];
    for (let index = 0; index < rows.length; index++) {
      const statement = modelInsert(collection, [encodeRecord(collection, rows[index], model.household.id, index)]);
      await db.batch([db.prepare(statement.sql).bind(...statement.params)]);
    }
  }
}
async function rawDigest(db) {
  const rows = await db.batch(['household', ...COLLECTIONS].map(collection => db.prepare(`SELECT * FROM ${MODEL_CONTRACT[collection].table} ORDER BY ${collection === 'household' ? 'id' : 'household_id,ordinal,id'}`)));
  return hash(rows.map(row => row.results));
}

test('large fictional history preserves exact responses while bounded projection caches avoid native D1 rereads', { timeout: 60000 }, async t => {
  const runtime = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', port: 0, cf: false, telemetry: { enabled: false }, log: new Log(LogLevel.NONE), logRequests: false,
    workers: [{ name: 'fictional-large-history', compatibilityDate: '2026-10-12', modules: [{ type: 'ESModule', path: 'worker.mjs', contents: 'export default { fetch() { return new Response("Fictional local history"); } };' }],
      d1Databases: { DB: 'fictional-large-history-d1' }, outboundService: () => { throw Error('No external network in fictional history test'); } }] }));
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database('DB');
  await db.batch(schemaStatements(modelSchemaSQL()).map(sql => db.prepare(sql)));
  await seed(db, largeFictionalHistory());
  const candidate = api(), reference = api({ fullFieldReference: true });
  const rawBefore = await rawDigest(db), backupBefore = hash((await read(candidate, db, '/api/backup', 'A')).value.state);
  const scenarios = ['/api/v3/startup?section=home', '/api/v3/startup?section=bills', '/api/v3/startup?section=household', '/api/v3/startup?section=balances', '/api/v3/startup?section=notifications',
    '/api/v3/startup?section=attendance&periodId=period-0&memberId=B&start=2024-01-01&end=2024-01-31'];
  const measurements = [], responses = new Map();
  for (const actor of ['A', 'B']) {
    for (const path of scenarios) {
      const section = new URL(origin + path).searchParams.get('section'), light = !['home', 'bills'].includes(section);
      const originalCold = await read(reference, db, path, actor), originalWarm = await read(reference, db, path, actor);
      const cold = await read(candidate, db, path, actor), warm = await read(candidate, db, path, actor);
      assert.deepEqual(cold.value, originalCold.value); assert.deepEqual(warm.value, originalWarm.value);
      assert.equal(warm.metrics.metadataComplete, true); assert.equal(warm.metrics.rowsWritten, 0);
      if (light) assert.ok(warm.metrics.rowsRead <= 20, JSON.stringify(warm.metrics));
      assert.ok(originalWarm.metrics.rowsRead > warm.metrics.rowsRead, JSON.stringify({ original: originalWarm.metrics, candidate: warm.metrics }));
      if (path.includes('section=balances')) assert.equal(warm.value.data.page.obligations.find(row => row.id === 'refund').remainingCents, 15);
      if (path.includes('section=notifications')) assert.deepEqual(warm.value.data.page.notifications.map(row => row.currentStatus), ['confirmed', 'correction-scheduled']);
      if (path.includes('section=attendance')) {
        assert.equal(warm.value.data.page.attendance.find(row => row.id === 'absent').present, false);
        assert.equal(warm.value.data.page.historicalCounts.find(row => row.id === 'zero-count').days, 0);
      }
      responses.set(`${actor}:${section}`, hash(warm.value));
      measurements.push({ actor, section, originalCold: originalCold.metrics.rowsRead, originalWarm: originalWarm.metrics.rowsRead, cold: cold.metrics.rowsRead, warm: warm.metrics.rowsRead, writes: warm.metrics.rowsWritten });
    }
  }
  // Repeat the whole owner/resident navigation cycle. Large full detail reads
  // must not displace the bounded lightweight entries filled earlier.
  for (const actor of ['A', 'B']) for (const path of scenarios) {
    const section = new URL(origin + path).searchParams.get('section'), repeated = await read(candidate, db, path, actor);
    assert.equal(hash(repeated.value), responses.get(`${actor}:${section}`));
    assert.equal(repeated.metrics.rowsWritten, 0);
    if (!['home', 'bills'].includes(section)) assert.ok(repeated.metrics.rowsRead <= 20, JSON.stringify(repeated.metrics));
    measurements.find(row => row.actor === actor && row.section === section).repeatedCycle = repeated.metrics.rowsRead;
  }
  assert.equal(await rawDigest(db), rawBefore, 'all thirteen raw table rowsets remain byte-identical');
  assert.equal(hash((await read(candidate, db, '/api/backup', 'A')).value.state), backupBefore, 'the full current owner backup stays identical');
  t.diagnostic(JSON.stringify({ fictionalNativeD1HistoryReads: measurements }));
});
