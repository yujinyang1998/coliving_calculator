import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeD1, importedModel } from './helpers/billing-v3.js';
import { createBillingV3Api } from '../apps/api/billing-v3.js';
import { emptyModel, modelSchemaSQL } from '../packages/billing-v3/storage-schema.js';
import { createBillingV3Repository } from '../packages/billing-v3/repository.js';

const origin = 'https://billing.example.test', issuer = 'https://securetoken.google.com/test-billing';
const identity = actor => ({ issuer, subject: `subject-${actor}`, email: `${actor.toLowerCase()}@example.test` });
async function fixture(extendModel = () => {}) {
  const db = nativeD1(); db.sqlite.exec(modelSchemaSQL());
  const model = emptyModel({ id: 'home', name: 'Synthetic household', revision: 0, primaryOwnerId: 'A', currency: 'SGD', writesPaused: false,
    policies: { internet: { method: 'equal-people' }, water: { method: 'person-days' } }, checklistTemplate: ['internet'], roomNames: { room: 'Room' }, entryPresets: [] });
  model.members = ['A', 'B', 'C'].map(id => ({ id, name: `Resident ${id}`, role: id === 'A' ? 'owner' : 'resident', roomId: 'room', active: true, current: true }));
  model.loginIdentities = model.members.map(row => ({ id: `identity-${row.id}`, memberId: row.id, provider: 'firebase', ...identity(row.id), active: true }));
  model.attendance = ['A', 'B'].map(memberId => ({ id: `calendar-${memberId}-2024-02-29`, memberId, mode: 'calendar', date: '2024-02-29', present: memberId === 'A', status: 'confirmed' }));
  extendModel(model);
  const repo = createBillingV3Repository(db); await repo.importModel(model);
  const api = createBillingV3Api({ verifyIdentity: async request => {
    const actor = request.headers.get('x-test-actor'); if (!['A', 'B', 'C'].includes(actor)) throw Object.assign(new Error('test rejection'), { code: 'FORBIDDEN' });
    return identity(actor);
  } });
  let sequence = 0;
  async function request(actor, path, fields) {
    const response = await api.fetch(new Request(origin + path, { method: fields ? 'POST' : 'GET',
      headers: { 'x-test-actor': actor, 'X-Coliving-Request': '1', 'X-Coliving-Actor': actor, Origin: origin, ...(fields ? { 'Content-Type': 'application/json' } : {}) },
      ...(fields ? { body: JSON.stringify(fields) } : {}) }), { DB: db, APP_ORIGIN: origin, APP_ENV: 'staging', AUTH_PROVIDER: 'firebase' });
    return { status: response.status, value: await response.json() };
  }
  async function command(actor, type, fields = {}) {
    const current = await request(actor, '/api/v3/session');
    return request(actor, '/api/v3/commands', { householdId: 'home', commandId: `api-${++sequence}`, expectedRevision: current.value.household.revision, type, ...fields });
  }
  return { db, repo, api, request, command };
}

test('period index displays chronology and stable date ties without mutating stored order or evidence', async () => {
  const { db, request } = await fixture(model => {
    model.billingPeriods = [['later','2024-03',-10],['tie-z','2024-02',42],['earlier','2024-01',999],['tie-a','2024-02',42],['tie-low','2024-02',1]]
      .map(([id,month,order]) => ({ id,month,start:`${month}-01`,end:`${month}-28`,order,status:'open',checklist:[],sourceEvidence:{privateNote:'unchanged-private-canary'} }));
  });
  try {
    const before = db.sqlite.prepare('SELECT * FROM bv3_billing_periods ORDER BY ordinal').all();
    for (const actor of ['A','B']) {
      const response = await request(actor, '/api/v3/periods'); assert.equal(response.status, 200);
      assert.deepEqual(response.value.data.billingPeriods.map(row => row.id), ['earlier','tie-low','tie-a','tie-z','later']);
      assert.doesNotMatch(JSON.stringify(response.value), /unchanged-private-canary|sourceEvidence/);
      assert.equal(response.value.household.revision, 0);
    }
    assert.deepEqual(db.sqlite.prepare('SELECT * FROM bv3_billing_periods ORDER BY ordinal').all(), before);
  } finally { db.sqlite.close(); }
});

test('v3 scoped API protects identity, private attendance, source evidence and owner backups', async () => {
  const { db, request } = await fixture();
  try {
    const session = await request('B', '/api/v3/session'); assert.equal(session.status, 200);
    assert.equal(session.value.apiVersion, 3); assert.equal(session.value.household.policies, undefined);
    assert.equal(JSON.stringify(session.value).includes('example.test'), false);
    assert.equal((await request('B', '/api/v3/attendance?memberId=A&start=2024-02-01&end=2024-02-29')).status, 403);
    const own = await request('B', '/api/v3/attendance?memberId=B&start=2024-02-01&end=2024-02-29');
    assert.equal(own.status, 200); assert.equal(own.value.data.attendance.length, 1); assert.equal(own.value.data.attendance[0].present, false);
    assert.equal((await request('B', '/api/backup')).status, 403);
    assert.equal((await request('A', '/api/backup')).status, 200);
    assert.equal((await request('A', '/api/v2/session')).status, 404);
    for (const invalid of ['2024-13-01', '2024-02-30', 'garbage']) assert.equal((await request('A', `/api/v3/attendance?start=${invalid}&end=2024-03-01`)).status, 422);
  } finally { db.sqlite.close(); }
});

test('Firebase identities require an exact approved subject and never claim Access or unbound mappings', async () => {
  const { db } = await fixture();
  try {
    const repository = createBillingV3Repository(db), claims = identity('A');
    assert.equal((await repository.identity(claims)).actor, 'A');
    await assert.rejects(repository.identity({ ...claims, subject: 'another-uid' }), /active household/);
    db.sqlite.prepare("UPDATE bv3_login_identities SET subject=NULL WHERE member_id='A'").run();
    const unbound = db.sqlite.prepare('SELECT * FROM bv3_login_identities ORDER BY id').all();
    await assert.rejects(repository.identity(claims), /active household/);
    assert.deepEqual(db.sqlite.prepare('SELECT * FROM bv3_login_identities ORDER BY id').all(), unbound);
    db.sqlite.prepare("UPDATE bv3_login_identities SET subject=?,provider='cloudflare-access' WHERE member_id='A'").run(claims.subject);
    await assert.rejects(repository.identity(claims), /active household/);
  } finally { db.sqlite.close(); }
});

test('development is labelled explicitly and deployed API configuration has no Access fallback', async () => {
  const { db } = await fixture();
  try {
    const api = createBillingV3Api({ verifyIdentity: async () => identity('A') });
    const request = new Request(origin + '/api/v3/session');
    const response = await api.fetch(request, { DB: db, APP_ENV: 'development', AUTH_PROVIDER: 'firebase' });
    assert.equal(response.status, 200); assert.equal((await response.json()).environment, 'development');
    for (const authProvider of [undefined, 'access']) {
      const rejected = await api.fetch(request, { DB: db, AUTH_PROVIDER: authProvider });
      assert.equal(rejected.status, 503); assert.equal((await rejected.json()).code, 'CONFIGURATION');
    }
  } finally { db.sqlite.close(); }
});

test('session projects current room names from retained roster labels without exposing private evidence or changing storage', async () => {
  const { db, request } = await fixture();
  try {
    db.sqlite.prepare('UPDATE bv3_households SET room_names=?').run('{}');
    const evidence = { historical: [{ person: { roomId: 'room', roomName: 'Earlier label' } }, { person: { roomId: 'room', roomName: 'Green room', days: 17 }, privateNote: 'private-evidence-canary' }] };
    db.sqlite.prepare('UPDATE bv3_members SET source_evidence=?').run(JSON.stringify(evidence));
    const before = JSON.stringify(db.sqlite.prepare('SELECT * FROM bv3_households').all());
    for (const actor of ['A', 'B']) {
      const response = await request(actor, '/api/v3/session');
      assert.equal(response.status, 200); assert.deepEqual(response.value.household.roomNames, { room: 'Green room' });
      assert.doesNotMatch(JSON.stringify(response.value), /sourceEvidence|private-evidence-canary|Earlier label/);
    }
    assert.equal(JSON.stringify(db.sqlite.prepare('SELECT * FROM bv3_households').all()), before);
    db.sqlite.prepare('UPDATE bv3_households SET room_names=?').run('{"room":"Preferred room"}');
    assert.equal((await request('B', '/api/v3/session')).value.household.roomNames.room, 'Preferred room');
    db.sqlite.prepare('UPDATE bv3_households SET room_names=?').run('{}');
    db.sqlite.prepare('UPDATE bv3_members SET source_evidence=? WHERE id=?').run(JSON.stringify({ historical: [{ person: { roomId: 'room', roomName: 'Conflicting room' } }] }), 'B');
    assert.equal((await request('B', '/api/v3/session')).value.household.roomNames.room, undefined, 'conflicting current occupants leave naming to the safe named-occupant fallback');
  } finally { db.sqlite.close(); }
});

test('v3 HTTP commands publish, preserve pending amount, confirm partial receipt and reverse across sessions', async () => {
  const { db, request, command } = await fixture();
  try {
    const saved = await command('A', 'createInvoice', { invoice: { id: 'invoice-api', billingMonth: '2024-02', paidOn: '2024-03-01', bills: [{ id: 'bill-api', category: 'internet', amount: '20', taxBasis: 'inclusive', start: '2024-02-01', end: '2024-02-29', participantIds: ['A', 'B'] }] } });
    assert.equal(saved.status, 200, JSON.stringify(saved.value));
    const index = await request('B', '/api/v3/periods'); assert.equal(index.value.data.billingPeriods.length, 1);
    const periodId = index.value.data.billingPeriods[0].id;
    const period = await request('B', `/api/v3/period?periodId=${encodeURIComponent(periodId)}`);
    assert.equal(period.status, 200, JSON.stringify(period.value)); assert.equal(period.value.data.bills[0].sourceEvidence, undefined);
    assert.equal(period.value.data.calculations[0].shares.B, 1000);
    for (const key of ['billId=bill-api', 'invoiceId=invoice-api']) {
      const resolved = await request('B', `/api/v3/period?${key}`);
      assert.equal(resolved.status, 200); assert.equal(resolved.value.data.period.id, periodId);
    }
    assert.equal((await request('B', '/api/v3/period?billId=unknown')).status, 404);
    const preview = await request('A', '/api/v3/preview', { householdId: 'home', throughPeriodId: periodId });
    assert.equal(preview.status, 200, JSON.stringify(preview.value)); assert.deepEqual(preview.value.data.review.blockers, []);
    assert.equal((await command('A', 'publishSettlement', { review: preview.value.data.review })).status, 200);
    const balance = await request('B', '/api/v3/balances'), obligation = balance.value.data.obligations[0];
    const transfer = await command('B', 'recordTransfer', { toId: 'A', amountCents: 400, paidOn: '2024-03-02', allocations: [{ obligationId: obligation.id, amountCents: 400 }] });
    assert.equal(transfer.status, 200, JSON.stringify(transfer.value));
    const pending = await request('A', '/api/v3/balances'), paymentId = pending.value.data.payments[0].id;
    assert.equal(pending.value.data.obligations[0].remainingCents, 1000);
    assert.equal((await command('B', 'confirmTransfer', { paymentId })).status, 403);
    assert.equal((await command('A', 'confirmTransfer', { paymentId })).status, 200);
    assert.equal((await request('B', '/api/v3/balances')).value.data.obligations[0].remainingCents, 600);
    const paidNotice = (await request('B', '/api/v3/notifications')).value.data.notifications.find(row => row.type === 'payment-pending');
    assert.equal(paidNotice.currentStatus, 'confirmed'); assert.equal(paidNotice.status, 'active');
    assert.equal((await command('A', 'reverseTransfer', { paymentId, reason: 'Wrong receipt selected' })).status, 200);
    const reversedNotice = (await request('B', '/api/v3/notifications')).value.data.notifications.find(row => row.id === paidNotice.id);
    assert.equal(reversedNotice.currentStatus, 'reversed'); assert.equal(reversedNotice.status, 'active');
    assert.equal((await request('B', '/api/v3/balances')).value.data.obligations[0].remainingCents, 1000);
    const unrelated = await request('C', '/api/v3/balances'); assert.equal(unrelated.value.data.payments.length, 0);
    const serialized = JSON.stringify(unrelated.value.data.settlements); assert.equal(serialized.includes('sourceInput'), false); assert.equal(serialized.includes('attendance'), false);
  } finally { db.sqlite.close(); }
});

test('v3 API retains retry IDs and rejects changed payloads, stale revisions and oversized requests', async () => {
  const { db, request } = await fixture();
  try {
    const command = { householdId: 'home', commandId: 'same-retry', expectedRevision: 0, type: 'setExpectedBills', categories: ['water'] };
    const first = await request('A', '/api/v3/commands', command), retry = await request('A', '/api/v3/commands', command);
    assert.equal(first.status, 200); assert.equal(retry.status, 200); assert.deepEqual(retry.value.receipt, first.value.receipt);
    assert.equal((await request('A', '/api/v3/commands', { ...command, categories: ['internet'] })).status, 409);
    assert.equal((await request('A', '/api/v3/commands', { ...command, commandId: 'stale' })).status, 409);
    assert.equal((await request('A', '/api/v3/commands', { ...command, reason: 'x'.repeat(128001) })).status, 413);
    assert.equal((await request('A', '/api/v3/session')).value.household.revision, 1);
  } finally { db.sqlite.close(); }
});

test('imported period projection shows every room charge but restricts counts, source evidence and preserved snapshot inputs', async () => {
  const db = nativeD1(); db.sqlite.exec(modelSchemaSQL());
  try {
    const model = importedModel(), ownerId = model.household.primaryOwnerId;
    const residentId = model.members.find(row => row.id !== ownerId && row.active).id;
    model.loginIdentities = [ownerId, residentId].map(memberId => ({ id: `login-${memberId}`, memberId, provider: 'firebase', ...identity(memberId), active: true }));
    for (const row of model.attendance) row.sourceEvidence = { privateMarker: `private-attendance-${row.memberId}` };
    for (const row of model.settlements) row.snapshot.privateMarker = 'private-preserved-calculation-input';
    const repo = createBillingV3Repository(db); await repo.importModel(model);
    const api = createBillingV3Api({ verifyIdentity: async request => identity(request.headers.get('x-test-actor')) });
    const read = async (actor, path) => {
      const response = await api.fetch(new Request(origin + path, { headers: { 'x-test-actor': actor } }), { DB: db, APP_ORIGIN: origin, AUTH_PROVIDER: 'firebase' });
      assert.equal(response.status, 200); return response.json();
    };
    const periodId = model.billingPeriods[0].id;
    const resident = await read(residentId, `/api/v3/period?periodId=${encodeURIComponent(periodId)}`);
    assert.ok(resident.data.attendance.length);
    assert.ok(resident.data.attendance.every(row => row.memberId === residentId));
    assert.ok(resident.data.attendance.every(row => row.mode === 'count' && row.date === undefined));
    assert.ok(resident.data.historicalBreakdown.rooms.length >= 3);
    assert.ok(resident.data.bills.length >= 5);
    assert.equal(resident.data.period.sourceEvidence, undefined);
    assert.ok(resident.data.invoices.every(row => row.sourceEvidence === undefined && row.roomSplits === undefined));
    assert.equal(JSON.stringify(resident).includes('private-attendance-'), false);
    assert.equal(JSON.stringify(resident).includes('private-preserved-calculation-input'), false);
    const owner = await read(ownerId, `/api/v3/period?periodId=${encodeURIComponent(periodId)}`);
    assert.ok(owner.data.attendance.length > resident.data.attendance.length);
    assert.ok(owner.data.period.sourceEvidence);
  } finally { db.sqlite.close(); }
});
