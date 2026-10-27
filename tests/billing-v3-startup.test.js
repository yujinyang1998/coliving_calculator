import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeD1, importedModel } from './helpers/billing-v3.js';
import { createBillingV3Api } from '../apps/api/billing-v3.js';
import { ApiError } from '../apps/api/errors.js';
import { createBillingV3Repository } from '../packages/billing-v3/repository.js';
import { emptyModel, modelSchemaSQL } from '../packages/billing-v3/storage-schema.js';
import { executeWorkflow } from '../packages/billing-v3/workflow.js';

const issuer = 'https://securetoken.google.com/startup-test';
const claims = actor => ({ email: `${actor.toLowerCase()}@example.test`, issuer, subject: `subject-${actor}` });
function model() {
  let state = emptyModel({ id: 'home', name: 'Synthetic', revision: 0, primaryOwnerId: 'A', currency: 'SGD', writesPaused: false,
    roomNames: { room: 'Room' }, policies: { internet: { method: 'equal-people' } }, entryPresets: [], checklistTemplate: ['internet'] });
  state.members = ['A', 'B', 'C'].map(id => ({ id, name: `Member ${id}`, role: id === 'A' ? 'owner' : 'resident', active: true, current: true, roomId: 'room' }));
  for (const [suffix, month, amount] of [['jan', '2024-01', '20'], ['feb', '2024-02', '30']]) {
    state = executeWorkflow(state, 'A', { commandId: `create-${suffix}`, expectedRevision: state.household.revision, type: 'createInvoice',
      invoice: { id: `invoice-${suffix}`, billingMonth: month, paidOn: '2024-03-01', bills: [{ id: `bill-${suffix}`, category: 'internet', amount, taxBasis: 'inclusive', start: month + '-01', end: month + '-28', participantIds: ['A', 'B'] }] } }).state;
  }
  return state;
}
async function fixture(state = model(), { beforeScope } = {}) {
  const db = nativeD1(); db.sqlite.exec(modelSchemaSQL());
  state.loginIdentities = state.members.filter(row => ['owner', 'resident'].includes(row.role) && row.active).map(row => ({ id: `login-${row.id}`, memberId: row.id, provider: 'firebase', active: true, ...claims(row.id) }));
  const repository = createBillingV3Repository(db); await repository.importModel(state);
  let authentications = 0;
  const api = createBillingV3Api({ ...(beforeScope ? { repository: (...args) => {
    const repo = createBillingV3Repository(...args);
    return { ...repo, async readScope(...scopeArgs) { await beforeScope(...scopeArgs); return repo.readScope(...scopeArgs); } };
  } } : {}), verifyIdentity: async request => {
    authentications++; const actor = request.headers.get('x-test-actor');
    if (!state.loginIdentities.some(row => row.memberId === actor)) throw new ApiError('Sign in.', 401, 'AUTH');
    return claims(actor);
  } });
  async function read(path, actor = 'A', traceId) {
    const response = await api.fetch(new Request('https://example.test' + path, { headers: { 'x-test-actor': actor, ...(traceId ? { 'X-Coliving-Trace': traceId } : {}) } }), { DB: db, AUTH_PROVIDER: 'firebase', APP_ENV: 'staging' });
    return { status: response.status, data: await response.json(), timing: response.headers.get('server-timing') };
  }
  db.batches.length = 0;
  return { db, read, state, authentications: () => authentications };
}

test('one startup authentication returns chronological selection, compact Home and complete safe context', async () => {
  const { db, read, state, authentications } = await fixture();
  try {
    const response = await read('/api/v3/startup?section=home');
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(response.data.scope, 'startup'); assert.equal(authentications(), 1);
    assert.deepEqual(response.data.data.billingPeriods.map(row => row.id), [...state.billingPeriods].sort((a, b) => a.start.localeCompare(b.start)).map(row => row.id));
    assert.equal(response.data.data.selectedPeriodId, state.billingPeriods[0].id);
    assert.equal(response.data.data.page.chargeCount, 1); assert.equal(response.data.data.page.invoiceCount, 1);
    for (const absent of ['bills', 'invoices', 'payments', 'settlements', 'calculations']) assert.equal(response.data.data.page[absent], undefined);
    assert.deepEqual(response.data.household.policies, state.household.policies);
    assert.equal(response.data.members.length, 3); assert.match(response.timing, /auth;dur=/);
    assert.equal(db.batches.length, 2);
  } finally { db.sqlite.close(); }
});

test('startup honors explicit details over period hints and retains existing detailed Bills projection', async () => {
  const { db, read, state } = await fixture();
  try {
    const first = state.billingPeriods[0].id, second = state.billingPeriods[1].id;
    for (const detail of ['billId=bill-feb', 'invoiceId=invoice-feb']) {
      const response = await read(`/api/v3/startup?section=bills&periodId=${first}&${detail}`);
      const legacy = await read('/api/v3/period?periodId=' + second);
      assert.equal(response.status, 200); assert.equal(response.data.data.selectedPeriodId, second);
      assert.deepEqual(response.data.data.page, legacy.data.data);
    }
    assert.equal((await read('/api/v3/startup?section=bills&invoiceId=unknown')).status, 404);
    assert.equal((await read('/api/v3/startup?section=bills&periodId=not-in-this-household')).data.data.selectedPeriodId, first);
    assert.equal((await read('/api/v3/startup?section=bills&billId=bill-jan&invoiceId=invoice-feb')).status, 422);
  } finally { db.sqlite.close(); }
});

test('Home summary counts an ungrouped bill as its own displayed invoice', async () => {
  const state = model(), bill = state.bills[0];
  state.bills.push({ ...bill, id: 'standalone-charge', invoiceId: null, position: null });
  const { db, read } = await fixture(state);
  try {
    const response = await read('/api/v3/startup?section=home');
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(response.data.data.page.chargeCount, 2); assert.equal(response.data.data.page.invoiceCount, 2);
  } finally { db.sqlite.close(); }
});

test('compact empty startup is truthful on every page and invalid selectors/ranges fail safely', async () => {
  const state = model(); state.billingPeriods = []; state.bills = []; state.invoices = []; state.payments = []; state.commandHistory = [];
  const { db, read } = await fixture(state);
  try {
    for (const section of ['home', 'bills', 'household', 'notifications', 'balances', 'attendance&start=2024-02-01&end=2024-02-29']) {
      const response = await read('/api/v3/startup?section=' + section);
      assert.equal(response.status, 200, JSON.stringify(response.data)); assert.deepEqual(response.data.data.billingPeriods, []); assert.equal(response.data.data.selectedPeriodId, '');
    }
    assert.equal((await read('/api/v3/startup?section=home')).data.data.page.period, null);
    for (const query of ['section=unknown', 'section=bills&periodId=bad%20id', 'section=attendance', 'section=attendance&start=2024-02-30&end=2024-03-01', 'section=attendance&start=2020-01-01&end=2024-01-01']) assert.equal((await read('/api/v3/startup?' + query)).status, 422);
    assert.equal((await read('/api/v3/startup', 'unknown')).status, 401);
  } finally { db.sqlite.close(); }
});

test('startup attendance and historical counts retain owner/resident visibility without private evidence', async () => {
  const state = model(), periodId = state.billingPeriods[0].id;
  state.attendance = [
    { id: 'absent-a', memberId: 'A', mode: 'calendar', date: '2024-02-20', present: false, status: 'confirmed', sourceEvidence: { secret: 'private-calendar' } },
    { id: 'absent-b', memberId: 'B', mode: 'calendar', date: '2024-02-21', present: false, status: 'confirmed', sourceEvidence: { secret: 'private-calendar' } },
    { id: 'count-a', memberId: 'A', mode: 'count', periodId, days: 5, start: '2024-01-01', end: '2024-01-28', status: 'confirmed' },
    { id: 'count-b', memberId: 'B', mode: 'count', periodId, days: 6, start: '2024-01-01', end: '2024-01-28', status: 'confirmed' },
    { id: 'other-count', memberId: 'B', mode: 'count', sourceBillId: 'bill-feb', days: 7, start: '2024-02-01', end: '2024-02-28', status: 'confirmed' },
  ];
  const { db, read } = await fixture(state);
  try {
    const path = `/api/v3/startup?section=attendance&periodId=${periodId}&memberId=B&start=2024-02-01&end=2024-02-29`;
    const owner = await read(path), resident = await read(path, 'B');
    assert.equal(owner.status, 200); assert.equal(resident.status, 200);
    assert.deepEqual(owner.data.data.page.historicalCounts.map(row => row.id), ['count-a', 'count-b']);
    assert.deepEqual(resident.data.data.page.historicalCounts.map(row => row.id), ['count-b']);
    assert.equal(resident.data.data.page.attendance.some(row => row.id === 'absent-a'), false);
    assert.doesNotMatch(JSON.stringify(resident.data), /sourceEvidence|private-calendar/);
    assert.equal((await read(path.replace('memberId=B', 'memberId=A'), 'B')).status, 403);
  } finally { db.sqlite.close(); }
});

test('startup historical Home breakdown exactly matches the existing period view', async () => {
  const state = importedModel();
  const { db, read } = await fixture(state);
  try {
    const actor = state.household.primaryOwnerId, periodId = state.billingPeriods[0].id;
    const compact = await read(`/api/v3/startup?section=home&periodId=${periodId}`, actor), legacy = await read('/api/v3/period?periodId=' + periodId, actor);
    assert.equal(compact.status, 200, JSON.stringify(compact.data));
    assert.deepEqual(compact.data.data.page.historicalBreakdown, legacy.data.data.historicalBreakdown);
    assert.ok(JSON.stringify(compact.data).length < JSON.stringify(legacy.data).length);
  } finally { db.sqlite.close(); }
});

test('startup Balances supplies labels and exact obligations while removing unused wire collections', async () => {
  let state = model();
  const preview = (await import('../packages/billing-v3/workflow.js')).previewSettlement(state, 'A', { throughPeriodId: state.billingPeriods[1].id });
  state = executeWorkflow(state, 'A', { type: 'publishSettlement', expectedRevision: state.household.revision, commandId: 'publish', review: preview }).state;
  const { db, read } = await fixture(state);
  try {
    const compact = await read('/api/v3/startup?section=balances', 'B'), legacy = await read('/api/v3/balances', 'B');
    assert.equal(compact.status, 200, JSON.stringify(compact.data));
    assert.deepEqual(compact.data.data.page.obligations.map(({ billLabel, ...row }) => row), legacy.data.data.obligations);
    assert.ok(compact.data.data.page.obligations.every(row => row.billLabel === 'Internet'));
    assert.equal(compact.data.data.page.paymentAllocations, undefined); assert.equal(compact.data.data.page.settlements, undefined);
    assert.deepEqual(compact.data.data.page.payments, legacy.data.data.payments);
    assert.deepEqual((await read('/api/v3/startup?section=balances', 'C')).data.data.page.obligations, []);
  } finally { db.sqlite.close(); }
});

test('startup retries one changed snapshot under the query budget without repeating authentication', async () => {
  let scopes = 0, changes = 0, keepChanging = false;
  const { db, read, state, authentications } = await fixture(model(), { beforeScope: (session, selections) => {
    scopes++;
    if (selections.some(row => row.collection === 'bills') && (keepChanging || changes === 0)) {
      changes++; db.sqlite.exec('UPDATE bv3_households SET revision=revision+1');
    }
  } });
  try {
    const response = await read('/api/v3/startup?section=bills');
    assert.equal(response.status, 200, JSON.stringify(response.data)); assert.equal(response.data.household.revision, state.household.revision + 1);
    assert.equal(authentications(), 1); assert.equal(scopes, 4); assert.equal(changes, 1);
    assert.ok(1 + db.batches.reduce((sum, statements) => sum + statements.length, 0) <= 40);
    db.batches.length = 0; scopes = 0; changes = 0; keepChanging = true;
    const raced = await read('/api/v3/startup?section=bills');
    assert.equal(raced.status, 409); assert.equal(raced.data.code, 'SNAPSHOT_CHANGED'); assert.equal(raced.data.data, undefined);
    assert.equal(authentications(), 2); assert.equal(scopes, 4); assert.equal(changes, 2);
    assert.ok(1 + db.batches.reduce((sum, statements) => sum + statements.length, 0) <= 40);
  } finally { db.sqlite.close(); }
});

test('membership loss between startup batches prevents a partial response', async () => {
  const { db, read } = await fixture();
  try {
    let batches = 0;
    db.beforeBatch = () => { if (++batches === 2) db.sqlite.exec("UPDATE bv3_members SET active=0 WHERE id='B'"); };
    const response = await read('/api/v3/startup?section=bills', 'B');
    assert.equal(response.status, 403); assert.equal(response.data.data, undefined);
  } finally { db.sqlite.close(); }
});

test('startup Notifications matches the recipient-scoped statuses without exposing other notices', async () => {
  const state = model();
  state.notifications = [
    { id: 'notice-a', recipientId: 'A', type: 'settlement-published', payload: { harmless: 'owner notice' }, status: 'active', createdRevision: state.household.revision, history: [{ at: '2024-03-01T00:00:00Z' }] },
    { id: 'notice-b', recipientId: 'B', type: 'settlement-published', payload: { harmless: 'resident notice' }, status: 'active', createdRevision: state.household.revision, history: [{ at: '2024-03-01T00:00:00Z' }] },
  ];
  const { db, read } = await fixture(state);
  try {
    const response = await read('/api/v3/startup?section=notifications', 'B'), legacy = await read('/api/v3/notifications', 'B');
    assert.equal(response.status, 200); assert.deepEqual(response.data.data.page.notifications, legacy.data.data.notifications);
    assert.deepEqual(response.data.data.page.notifications.map(row => row.id), ['notice-b']);
    assert.doesNotMatch(JSON.stringify(response.data), /owner notice/);
    assert.deepEqual((await read('/api/v3/startup?section=household', 'B')).data.data.page, {});
  } finally { db.sqlite.close(); }
});

test('startup storage diagnostic records fixed page and aggregate month bound without exposing selection values', async () => {
  const { db, read } = await fixture(), logs = [], original = console.info;
  try {
    console.info = value => logs.push(JSON.parse(value));
    const response = await read('/api/v3/startup?section=home', 'A', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    assert.equal(response.status, 200);
    const metrics = logs.find(row => row.event === 'billing-v3-storage');
    assert.equal(metrics.startupSection, 'home'); assert.equal(metrics.startupPeriodMonthMax, 1);
    assert.ok(metrics.statements <= 40);
    assert.doesNotMatch(JSON.stringify(metrics), /subject-|example\.test|Member|2024-01|2024-02/);
    assert.equal(response.data.data.startupPeriodMonthMax, undefined);
  } finally { console.info = original; db.sqlite.close(); }
});
