import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { manualArguments, manualProfile, manualFixture, setupManualCommands, manualPreservation, normalizeManualModel, manualDifferences, manualHash } from './e2e/development-manual-cohort.mjs';
import { emptyModel } from '../packages/billing-v3/storage-schema.js';
import { executeWorkflow, previewSettlement, outstandingObligations } from '../packages/billing-v3/workflow.js';

function baseline() {
  let model = emptyModel({ id: 'manual-synthetic-household', revision: 0, primaryOwnerId: 'A', currency: 'SGD', writesPaused: false,
    name: 'Manual synthetic baseline', policies: { internet: { method: 'equal-people' } }, checklistTemplate: ['internet', 'water'], roomNames: { room: 'Synthetic room' }, entryPresets: [] });
  model.members = ['A', 'B', 'C'].map(id => ({ id, name: 'Synthetic ' + id, role: id === 'A' ? 'owner' : 'resident', active: true, current: true, roomId: 'room', tenancyStart: '2025-01-01' }));
  model = executeWorkflow(model, 'A', { commandId: 'baseline', type: 'createInvoice', expectedRevision: 0, invoice: { id: 'old-invoice', billingMonth: '2025-01', paidOn: '2025-01-31',
    bills: [{ id: 'old-bill', category: 'internet', amount: '12.00', taxBasis: 'inclusive', start: '2025-01-01', end: '2025-01-31', participantIds: ['A', 'B'] }] } }).state;
  return normalizeManualModel(model);
}
test('manual cohort fixes two50visit/20save users and refuses broad/old evidence targets', () => {
  const profile = manualProfile(); assert.equal(profile.visits.length, 50); assert.equal(profile.mutations.length, 40);
  for (const role of ['owner', 'resident']) assert.equal(profile.mutations.filter(row => row.role === role).length, 20);
  assert.equal(profile.recovery.length, 2); assert.equal(profile.visits.filter(row => row.kind === 'tab-refocus').length, 1);
  assert.equal(profile.fingerprint, manualProfile().fingerprint);
  const root = path.resolve('.private/development-capacity-20261026-01');
  const options = manualArguments(['--phase', 'manual-paced', '--run-id', 'offline-01', '--pins', path.join(root, 'pins.json'), '--output', path.join(root, 'new.json')]);
  assert.equal(options.paceMs, 1100);
  for (const args of [[], ['--phase', 'production'], ['--phase', 'manual-burst', '--run-id', 'bad id', '--pins', 'x', '--output', 'x'],
    ['--phase', 'manual-paced', '--run-id', 'safe', '--pins', '.private/performance-20261026-01/pins.json', '--output', path.join(root, 'new.json')]]) assert.throws(() => manualArguments(args));
});
test('current-baseline fixture rejects tenancy exhaustion or changed policy without touching input', () => {
  const before = baseline(), hash = manualHash(before), fixture = manualFixture(before, { owner: 'A', resident: 'B' }, 'offline-01', '2026-10-26');
  assert.ok(fixture.start > '2026-10-26'); assert.ok(fixture.month < before.billingPeriods[0].month); assert.equal(manualHash(before), hash);
  const ended = structuredClone(before); ended.members.find(row => row.id === 'B').tenancyEnd = '2025-02-01';
  assert.throws(() => manualFixture(ended, { owner: 'A', resident: 'B' }, 'offline-01', '2026-10-26'), /UNUSED_ATTENDANCE/);
  const changed = structuredClone(before); changed.household.policies.internet.method = 'equal-rooms';
  assert.throws(() => manualFixture(changed, { owner: 'A', resident: 'B' }, 'offline-01', '2026-10-26'), /EQUAL_PEOPLE/);
});
test('the exact40user/two-setup financial mix restores debt and preserves original rows with exact replay and stale rejection', () => {
  const before = baseline(), f = manualFixture(before, { owner: 'A', resident: 'B' }, 'offline-02', '2026-10-26');
  let state = before, number = 0; const counts = { owner: 0, resident: 0 }, actions = [];
  const apply = (actor, type, fields, user = true, supplied) => {
    const command = supplied || { householdId: state.household.id, commandId: f.prefix + '-u' + ++number, expectedRevision: state.household.revision, type, ...fields };
    const result = executeWorkflow(state, actor, command, { now: () => '2026-10-26T08:00:00.000Z' }); state = normalizeManualModel(result.state);
    if (user) { const role = actor === 'A' ? 'owner' : 'resident'; counts[role]++; actions.push({ role, type }); }
    return { ...result, command };
  };
  for (const command of setupManualCommands(before, f, 'A')) apply('A', command.type, {}, false, command);
  const created = apply('A', 'createInvoice', { invoice: { id: f.prefix + '-user-invoice', billingMonth: f.month, payerId: 'A', paidOn: f.paidOn, reference: f.reference,
    bills: [{ id: f.prefix + '-user-bill', category: 'internet', amount: '20.00', taxBasis: 'inclusive', start: f.start, end: f.end, participantIds: f.participants }] } });
  f.userBillId = created.result.billIds[0]; f.userInvoiceId = created.result.invoiceId;
  const committedHash = manualHash(state), duplicate = executeWorkflow(state, 'A', created.command);
  assert.equal(duplicate.replayed, true); assert.equal(manualHash(duplicate.state), committedHash);
  for (const amount of ['12.00', '20.00']) {
    apply('A', 'updateBill', { billId: f.userBillId, patch: { amount }, reason: f.reference });
    const payment = state.payments.find(row => row.billId === f.userBillId && row.status === 'confirmed');
    apply('A', 'correctProviderPayment', { paymentId: payment.id, billId: f.userBillId, payerId: 'A', paidOn: f.paidOn, reference: f.reference, reason: f.reference });
  }
  const attendance = (memberId, away) => ({ memberId, start: f.start, end: f.end, absentDates: away ? [f.start, new Date(Date.parse(f.start + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10), f.end] : [] });
  const stale = { householdId: state.household.id, commandId: 'held-stale', expectedRevision: state.household.revision, type: 'confirmAttendance', ...attendance('A', true) };
  apply('B', 'confirmAttendance', attendance('B', true)); const beforeConflict = manualHash(state);
  assert.throws(() => executeWorkflow(state, 'A', stale), error => error.code === 'CONFLICT'); assert.equal(manualHash(state), beforeConflict);
  apply('A', 'confirmAttendance', attendance('A', true)); apply('A', 'confirmAttendance', attendance('A', false));
  const review = previewSettlement(state, 'A', { throughPeriodId: f.periodId });
  assert.deepEqual([...review.billIds].sort(), [f.seedBillId, f.userBillId].sort()); assert.equal(review.blockers.length, 0);
  const published = apply('A', 'publishSettlement', { review }), snapshot = manualHash(state.settlements.find(row => row.id === published.result.settlementId).snapshot);
  for (let i = 1; i < 14; i++) apply('B', 'confirmAttendance', attendance('B', i % 2 === 0));
  for (let i = 0; i < 6; i++) {
    const debt = outstandingObligations(state).find(row => row.billId === f.userBillId && row.fromId === 'B' && row.toId === 'A'); assert.equal(debt.remainingCents, 1000);
    const paid = apply('B', 'recordTransfer', { id: f.prefix + '-payment-' + i, toId: 'A', paidOn: f.paidOn, reference: f.reference, amountCents: 100, allocations: [{ obligationId: debt.id, amountCents: 100 }] });
    assert.equal(outstandingObligations(state).find(row => row.id === debt.id).remainingCents, 1000);
    apply('A', 'confirmTransfer', { paymentId: paid.result.paymentId }); assert.equal(outstandingObligations(state).find(row => row.id === debt.id).remainingCents, 900);
    apply('A', 'reverseTransfer', { paymentId: paid.result.paymentId, reason: f.reference }); assert.equal(outstandingObligations(state).find(row => row.id === debt.id).remainingCents, 1000);
  }
  assert.equal(state.household.revision - before.household.revision, 42); assert.deepEqual(counts, { owner: 20, resident: 20 });
  assert.deepEqual(actions, manualProfile().mutations); assert.equal(manualHash(state.settlements.find(row => row.id === published.result.settlementId).snapshot), snapshot);
  assert.deepEqual(manualPreservation(before, state), { exactOriginalRows: true, failures: [] });
  const changed = structuredClone(state); changed.bills.find(row => row.id === 'old-bill').amount = '0.01'; assert.deepEqual(manualPreservation(before, changed).failures, ['bills']);
});
test('multi-command replay round-trips records between saves without erasing immutable nested JSON evidence', () => {
  const before = baseline(), fixture = manualFixture(before, { owner: 'A', resident: 'B' }, 'codec-check', '2026-10-26');
  const [create] = setupManualCommands(before, fixture, 'A');
  const raw = executeWorkflow(before, 'A', create).state, persisted = normalizeManualModel(raw, { sortArrays: false });
  const payment = raw.payments.find(row => row.billId === fixture.seedBillId);
  assert.equal(payment.invoiceId, null); assert.equal(Object.hasOwn(persisted.payments.find(row => row.id === payment.id), 'invoiceId'), false);
  const correction = { householdId: before.household.id, commandId: 'codec-correction', expectedRevision: raw.household.revision, type: 'correctProviderPayment',
    paymentId: payment.id, billId: fixture.seedBillId, payerId: 'A', paidOn: fixture.paidOn, reason: fixture.reference, reference: fixture.reference };
  const unpersistedOracle = normalizeManualModel(executeWorkflow(raw, 'A', correction).state);
  const databaseReadOracle = normalizeManualModel(executeWorkflow(persisted, 'A', correction).state);
  const differences = manualDifferences(unpersistedOracle, databaseReadOracle);
  assert.ok(differences.some(field => field.includes('beforeJson.payments') && field.endsWith('.invoiceId')));
  assert.ok(differences.every(field => field.startsWith('commandHistory.')), 'Only immutable audit JSON records the raw-versus-persisted input shape.');
  const corrected = databaseReadOracle.payments.find(row => row.kind === 'provider' && row.status === 'confirmed' && row.billId === fixture.seedBillId);
  assert.equal(corrected.amountCents, 2); assert.equal(corrected.fromId, 'A');
  const audit = databaseReadOracle.commandHistory.find(row => row.commandId === correction.commandId);
  assert.equal(Object.hasOwn(audit.beforeJson.payments[0], 'invoiceId'), false);
  assert.deepEqual(normalizeManualModel(databaseReadOracle).commandHistory.find(row => row.id === audit.id), audit, 'The SQL codec must not rewrite nested audit evidence.');
});
