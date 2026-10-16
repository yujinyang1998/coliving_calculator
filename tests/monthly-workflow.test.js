import test from 'node:test';
import assert from 'node:assert/strict';
import { createHouseholdDemo, execute, householdView, monthProjection, upgradeHouseholdState } from '../packages/application/household.js';

const run = (state, actor, type, fields = {}) => execute(state, actor, { householdId: state.id, expectedRevision: state.revision, type, ...fields });
const add = (state, id = 'new-water', fields = {}, actor = 'A') => run(state, actor, 'addBill', { bill: {
  id, category: 'water', amount: '3.00', taxBasis: 'inclusive', billingMonth: '2024-02', start: '2024-02-28', end: '2024-03-01', paid: false, participantIds: ['C', 'D'], ...fields,
} });
const attend = (state, residentId, dates, billId = 'new-water', actor = residentId) => run(state, actor, 'attendance', { billId, residentId, presentDates: dates, ...(actor !== residentId ? { reason: 'Resident reported these dates' } : {}) });
const find = (state, id = 'new-water', actor = 'A') => householdView(state, actor).bills.find(b => b.id === id);
const finalizedLegacy = () => run(createHouseholdDemo(), 'A', 'finalize', { billId: 'water' });
const submit = (state, id = 'transfer-1', amountCents = 1000, actor = 'C', extra = {}) => run(state, actor, 'submitReimbursement', {
  id, toId: 'A', paidOn: '2026-02-03', reference: 'Local test transfer', allocations: [{ billId: 'water', amountCents }], ...extra,
});

test('date attendance preserves missing versus explicit zero and allocates bill-specific leap dates', () => {
  let state = add(createHouseholdDemo());
  assert.equal(find(state).attendanceMode, 'dates');
  assert.equal(find(state).attendanceEntries.C.status, 'missing');
  assert.equal(find(state).calculation, null);
  assert.throws(() => run(state, 'A', 'finalize', { billId: 'new-water' }), /Attendance/);
  state = attend(state, 'C', ['2024-02-29', '2024-02-28', '2024-02-29']);
  assert.deepEqual(find(state).attendanceEntries.C.presentDates, ['2024-02-28', '2024-02-29']);
  state = attend(state, 'D', []);
  assert.equal(find(state).attendanceEntries.D.status, 'submitted');
  assert.deepEqual(find(state).calculation.shares, { C: 300, D: 0 });
  state = attend(state, 'D', ['2024-03-01']);
  assert.deepEqual(find(state).calculation.shares, { C: 200, D: 100 });
  state = add(state, 'second-water');
  state = attend(state, 'C', ['2024-03-01'], 'second-water');
  state = attend(state, 'D', ['2024-02-28', '2024-02-29'], 'second-water');
  assert.deepEqual(find(state, 'second-water').calculation.shares, { C: 100, D: 200 });
  assert.deepEqual(find(state).calculation.shares, { C: 200, D: 100 });
  for (const dates of [['2024-02-27'], ['2024-02-30'], ['2024-03-02'], '2024-02-29']) {
    assert.throws(() => attend(state, 'C', dates), /date|dates|range|period/i);
  }
  assert.throws(() => run(state, 'C', 'attendance', { billId: 'new-water', residentId: 'D', presentDates: [] }), /Forbidden/);
  assert.throws(() => run(state, 'A', 'attendance', { billId: 'new-water', residentId: 'D', presentDates: [] }), /reason/);
});

test('period edits require review and roster changes add missing participants without inventing dates', () => {
  let state = add(createHouseholdDemo());
  state = attend(state, 'C', ['2024-02-28', '2024-02-29']); state = attend(state, 'D', ['2024-03-01']);
  state = run(state, 'B', 'editBill', { billId: 'new-water', patch: { start: '2024-02-29' } });
  assert.deepEqual(find(state).attendanceEntries.C, { presentDates: ['2024-02-29'], status: 'review' });
  assert.equal(find(state).attendanceEntries.D.status, 'review');
  assert.equal(find(state).calculation, null);
  state = attend(state, 'C', ['2024-02-29']); state = attend(state, 'D', ['2024-03-01']);
  assert.equal(find(state).canFinalize, true);
  state = run(state, 'A', 'editBill', { billId: 'new-water', patch: { participantIds: ['C', 'A'] } });
  assert.equal(find(state).attendanceEntries.A.status, 'missing');
  assert.equal(find(state).attendanceEntries.D, undefined);
  assert.equal(find(state).attendanceEntries.C.status, 'submitted');
  assert.throws(() => run(state, 'A', 'editBill', { billId: 'new-water', patch: { participantIds: ['foreign'] } }), /participants/);
});

test('fixed charges may finalize without attendance; zero denominators still reject date-weighted charges', () => {
  let state = add(createHouseholdDemo(), 'fixed', { category: 'internet' });
  assert.equal(find(state, 'fixed').attendanceReady, true);
  assert.equal(find(state, 'fixed').canFinalize, true);
  state = run(state, 'A', 'finalize', { billId: 'fixed' });
  assert.deepEqual(find(state, 'fixed').calculation.shares, { C: 150, D: 150 });
  state = add(state);
  state = attend(state, 'C', []); state = attend(state, 'D', []);
  assert.equal(find(state).attendanceReady, true);
  assert.equal(find(state).canFinalize, false);
  assert.throws(() => run(state, 'A', 'finalize', { billId: 'new-water' }), /denominator/);
});

test('unpaid finalization snapshots charges; later provider payment creates debts without changing snapshot', () => {
  let state = add(createHouseholdDemo(), 'fixed', { category: 'internet' });
  state = run(state, 'A', 'finalize', { billId: 'fixed' });
  const snapshot = structuredClone(state.bills.find(b => b.id === 'fixed').snapshot);
  assert.equal(find(state, 'fixed').paymentStatus, 'unpaid');
  assert.equal(householdView(state, 'C').settlement.members[0].unfundedCents, 150);
  assert.deepEqual(householdView(state, 'C').settlement.obligations, []);
  state = run(state, 'B', 'recordPayment', { billId: 'fixed', paidOn: '2024-03-02', reference: 'Provider paid' });
  assert.deepEqual(state.bills.find(b => b.id === 'fixed').snapshot, snapshot);
  assert.equal(find(state, 'fixed').payerId, 'B');
  assert.equal(find(state, 'fixed').paidCents, 300);
  assert.equal(householdView(state, 'C').settlement.obligations[0].remainingCents, 150);
  assert.equal(householdView(state, 'C').settlement.obligations[0].toId, 'B');
  assert.throws(() => run(state, 'A', 'recordPayment', { billId: 'fixed', paidOn: '2024-03-03' }), /already exists/);
  assert.throws(() => run(state, 'C', 'recordPayment', { billId: 'water', paidOn: '2026-02-02' }), /owners/);
  assert.throws(() => run(state, 'A', 'editBill', { billId: 'fixed', patch: { amount: '5' } }), /finalized/);
  assert.throws(() => run(state, 'A', 'correctPayment', { billId: 'fixed', amount: '5', paidOn: '2024-03-02', reason: 'No' }), /finalized/);
  state = run(state, 'A', 'setPolicy', { category: 'internet', method: 'person-days', splitA: 1, splitB: 1 });
  assert.deepEqual(state.bills.find(b => b.id === 'fixed').snapshot, snapshot);
  assert.deepEqual(find(state, 'fixed').calculation.shares, { C: 150, D: 150 });
});

test('paid draft amount corrections preserve payer and require explicit funding reconciliation', () => {
  let state = add(createHouseholdDemo(), 'fixed', { category: 'internet', paid: true, paidOn: '2024-03-02' }, 'B');
  state = run(state, 'A', 'editBill', { billId: 'fixed', patch: { amount: '4.00' } });
  assert.equal(find(state, 'fixed').payerId, 'B');
  assert.equal(find(state, 'fixed').paidCents, 300);
  assert.throws(() => run(state, 'A', 'finalize', { billId: 'fixed' }), /funding/);
  state = run(state, 'A', 'correctPayment', { billId: 'fixed', amount: '4.00', paidOn: '2024-03-02', reason: 'Recorded wrong amount' });
  state = run(state, 'A', 'finalize', { billId: 'fixed' });
  assert.equal(find(state, 'fixed').payerId, 'B');
  assert.equal(state.billPayments.find(p => p.billId === 'fixed').history.length, 1);
});

test('partial reimbursements stay outstanding until recipient confirmation; unrelated parties cannot see transfers', () => {
  let state = submit(finalizedLegacy());
  assert.equal(householdView(state, 'C').settlement.members[0].owesCents, 2500);
  assert.equal(householdView(state, 'D').reimbursements.length, 0);
  for (const actor of ['C', 'B', 'D']) assert.throws(() => run(state, actor, 'confirmReimbursement', { reimbursementId: 'transfer-1' }), /recipient/);
  state = run(state, 'A', 'confirmReimbursement', { reimbursementId: 'transfer-1' });
  assert.equal(householdView(state, 'C').settlement.members[0].owesCents, 1500);
  assert.equal(householdView(state, 'A').settlement.members.find(m => m.id === 'A').receivedCents, 1000);
  assert.throws(() => run(state, 'A', 'confirmReimbursement', { reimbursementId: 'transfer-1' }), /transition/);
  assert.throws(() => submit(state, 'too-large', 1501), /exceeds/);
  assert.throws(() => submit(state, 'wrong-recipient', 100, 'C', { toId: 'B' }), /obligation/);
  assert.throws(() => submit(state, 'self', 100, 'A'), /Self/);
  assert.throws(() => submit(state, 'duplicate-line', 100, 'C', { allocations: [{ billId: 'water', amountCents: 100 }, { billId: 'water', amountCents: 100 }] }), /Duplicate/);
});

test('pending transfers do not reserve balances; confirmation rechecks and rejects overpayment', () => {
  let state = submit(finalizedLegacy(), 'one', 2000);
  state = submit(state, 'two', 1000);
  state = run(state, 'A', 'confirmReimbursement', { reimbursementId: 'one' });
  const before = structuredClone(state);
  assert.throws(() => run(state, 'A', 'confirmReimbursement', { reimbursementId: 'two' }), /exceeds/);
  assert.deepEqual(state, before);
  state = run(state, 'C', 'cancelReimbursement', { reimbursementId: 'two' });
  assert.equal(householdView(state, 'C').settlement.members[0].owesCents, 500);
});

test('reimbursement corrections preserve history with explicit permissions and reasons', () => {
  let state = submit(finalizedLegacy(), 'cancel');
  assert.throws(() => run(state, 'D', 'cancelReimbursement', { reimbursementId: 'cancel' }), /Forbidden/);
  assert.throws(() => run(state, 'B', 'cancelReimbursement', { reimbursementId: 'cancel', reason: 'Owner is not sender' }), /sender/);
  state = run(state, 'C', 'cancelReimbursement', { reimbursementId: 'cancel' });
  assert.equal(state.reimbursements[0].status, 'cancelled');
  state = submit(state, 'reject');
  assert.throws(() => run(state, 'A', 'rejectReimbursement', { reimbursementId: 'reject' }), /reason/);
  state = run(state, 'B', 'rejectReimbursement', { reimbursementId: 'reject', reason: 'Duplicate entry reported' });
  assert.equal(state.reimbursements[1].status, 'rejected');
  state = submit(state, 'reverse');
  state = run(state, 'A', 'confirmReimbursement', { reimbursementId: 'reverse' });
  assert.throws(() => run(state, 'C', 'reverseReimbursement', { reimbursementId: 'reverse', reason: 'Mistake' }), /Forbidden/);
  state = run(state, 'B', 'reverseReimbursement', { reimbursementId: 'reverse', reason: 'Recipient reported mistaken confirmation' });
  assert.equal(householdView(state, 'C').settlement.members[0].owesCents, 2500);
  assert.deepEqual(state.reimbursements[2].history.map(h => h.status), ['pending', 'confirmed', 'reversed']);
  assert.throws(() => run(state, 'A', 'confirmReimbursement', { reimbursementId: 'reverse' }), /transition/);
});

test('named shared-room weights and room-date union use actual dates and preserve reconciled cents', () => {
  let state = createHouseholdDemo();
  state = run(state, 'A', 'setPolicy', { category: 'electricity', method: 'room-union-days', roomSplits: { shared: { A: 3, B: 1 } } });
  state = add(state, 'power', { category: 'electricity', amount: '12.01', participantIds: ['A', 'B', 'C'] });
  state = attend(state, 'A', ['2024-02-28'], 'power');
  state = attend(state, 'B', ['2024-02-29'], 'power');
  state = attend(state, 'C', ['2024-03-01'], 'power');
  const result = find(state, 'power').calculation;
  assert.equal(result.denominator, 3);
  assert.deepEqual(result.shares, { A: 601, B: 200, C: 400 });
  assert.equal(result.rooms.reduce((n, r) => n + r.amountCents, 0), 1201);
  assert.throws(() => run(state, 'A', 'setPolicy', { category: 'electricity', method: 'room-max-days', roomSplits: { shared: { A: 0, B: 0 } } }), /weights/);
});

test('a newly shared room requires explicit named weights instead of inheriting the original fixture pair', () => {
  let state = run(createHouseholdDemo(), 'A', 'addResident', { id: 'E', name: 'Emery', roomId: 'room-C' });
  state = add(state, 'refuse', { category: 'refuse', amount: '12.00', participantIds: ['A', 'B', 'C', 'D', 'E'] });
  assert.equal(find(state, 'refuse').calculation, null);
  assert.match(find(state, 'refuse').error, /named shared-room weights.*room-C/);
  assert.throws(() => run(state, 'A', 'finalize', { billId: 'refuse' }), /named shared-room weights/);
  state = run(state, 'A', 'setPolicy', { category: 'refuse', method: 'equal-rooms', roomSplits: { shared: { A: 1, B: 1 }, 'room-C': { C: 3, E: 1 } } });
  assert.deepEqual(find(state, 'refuse').calculation.shares, { A: 200, B: 200, C: 300, D: 400, E: 100 });
  state = run(state, 'A', 'finalize', { billId: 'refuse' });
  const savedParticipants = structuredClone(find(state, 'refuse').participants);
  state = run(state, 'A', 'addResident', { id: 'F', name: 'Frankie', roomId: 'shared' });
  assert.deepEqual(find(state, 'refuse').participants, savedParticipants);
  assert.equal(find(state, 'refuse').participants.some(r => r.id === 'F'), false);
  assert.equal(find(state, 'refuse').participants.some(r => Object.hasOwn(r, 'accountId')), false);
});

test('all residents see charges and rooms while attendance dates, private detail and unrelated history remain hidden', () => {
  let state = add(createHouseholdDemo(), 'power', { category: 'electricity', participantIds: ['A', 'B', 'C'] });
  state = attend(state, 'A', ['2024-02-28'], 'power'); state = attend(state, 'B', ['2024-02-29'], 'power'); state = attend(state, 'C', ['2024-03-01'], 'power');
  state = run(state, 'A', 'finalize', { billId: 'power' });
  const view = householdView(state, 'C'), bill = view.bills.find(b => b.id === 'power');
  assert.deepEqual(Object.keys(bill.calculation.shares), ['A', 'B', 'C']);
  assert.deepEqual(Object.keys(bill.attendanceEntries), ['C']);
  assert.deepEqual(Object.keys(bill.attendance), ['C']);
  assert.equal(bill.calculation.lines.find(l => l.memberId === 'A').eligibleDays, undefined);
  assert.equal(bill.calculation.lines.find(l => l.memberId === 'C').eligibleDays, 1);
  assert.equal(bill.snapshot, undefined); assert.deepEqual(view.history, []);
  assert.equal(view.residents.length, 4);
  assert.equal(householdView(state, 'D').bills.find(b => b.id === 'power').calculation.shares.A, bill.calculation.shares.A);
});

test('command retries are idempotent across stale revisions and altered requests are rejected', () => {
  let state = finalizedLegacy();
  const command = { householdId: state.id, expectedRevision: state.revision, commandId: 'retry-1', type: 'submitReimbursement', id: 'retry-transfer', toId: 'A', paidOn: '2026-02-03', allocations: [{ billId: 'water', amountCents: 1000 }] };
  state = execute(state, 'C', command);
  const once = structuredClone(state);
  assert.deepEqual(execute(state, 'C', command), once);
  assert.throws(() => execute(state, 'C', { ...command, paidOn: '2026-02-04' }), /reused/);
  assert.throws(() => execute(state, 'D', command), /reused/);
  assert.throws(() => execute(state, 'C', { ...command, commandId: 'new-retry' }), /Conflict/);
});

test('versioned upgrade preserves manual counts and existing funding; monthly totals separate charges and debt', () => {
  const legacy = createHouseholdDemo(); delete legacy.schemaVersion; delete legacy.billPayments; delete legacy.appliedCommands; delete legacy.reimbursements;
  delete legacy.bills[0].attendanceMode; delete legacy.bills[0].attendanceEntries;
  const upgraded = upgradeHouseholdState(legacy);
  assert.equal(upgraded.schemaVersion, 3); assert.equal(upgraded.bills[0].attendanceMode, 'manual');
  assert.deepEqual(upgraded.bills[0].attendanceEntries, {});
  assert.deepEqual(upgraded.bills[0].attendance, { A: 30, B: 30, C: 30, D: 30 });
  assert.equal(upgraded.billPayments[0].amountCents, 10000);
  assert.equal(legacy.schemaVersion, undefined);
  assert.throws(() => upgradeHouseholdState({ ...upgraded, schemaVersion: 99 }), /Unsupported/);
  let state = run(upgraded, 'A', 'finalize', { billId: 'water' }); state = submit(state);
  const month = monthProjection(householdView(state, 'A'), '2026-01');
  assert.equal(month.totalCents, 10000); assert.equal(month.finalizedCents, 10000); assert.equal(month.draftCents, 0);
  assert.equal(month.paidCents, 10000); assert.equal(month.outstandingCents, 7500); assert.equal(month.pendingCents, 1000);
  assert.equal(month.members.reduce((n, m) => n + m.amountCents, 0), 10000);
  assert.equal(month.rooms.reduce((n, r) => n + r.amountCents, 0), 10000);
  assert.equal(monthProjection(householdView(state, 'A'), '2026-02').totalCents, 0);
});

test('owner manual attendance corrections require a reason and snapshots identify their calculation version', () => {
  let state = createHouseholdDemo();
  assert.throws(() => run(state, 'A', 'attendance', { billId: 'water', residentId: 'C', days: 20 }), /reason/);
  state = run(state, 'A', 'attendance', { billId: 'water', residentId: 'C', days: 20, reason: 'Resident requested correction' });
  state = run(state, 'A', 'finalize', { billId: 'water' });
  assert.equal(state.bills[0].snapshot.calculation.version, 'manual-billing-v1');
  assert.equal(state.bills[0].snapshot.calculation.profile, 'manual-counts-v1');
  assert.equal(state.history[0].reason, 'Resident requested correction');
});

test('malformed saved state fails before rendering and never silently replaces existing data', () => {
  const mutations = [
    state => { state.members[0].active = 'yes'; }, state => { state.members[0].role = 'manager'; },
    state => { state.residents[0].roomId = null; }, state => { state.residents[0].name = {}; },
    state => { state.residents[0].accountId = 'unknown'; }, state => { state.policies.water = null; },
    state => { state.policies.water.method = 'guessed'; }, state => { state.policies.water.splitA = -1; },
    state => { state.bills[0].status = 'paid'; }, state => { state.bills[0].participantIds = null; },
    state => { state.bills[0].start = '2026-02-30'; }, state => { state.bills[0].attendance = []; },
    state => { state.history = {}; }, state => { state.history = [null]; },
    state => { state.billPayments = {}; }, state => { state.billPayments[0].amountCents = -1; },
    state => { state.reimbursements = {}; }, state => { state.appliedCommands = {}; },
    state => { delete state.attendanceMode; delete state.billPayments; }, state => { state.schemaVersion = '2'; },
  ];
  for (const mutate of mutations) {
    const state = createHouseholdDemo(); mutate(state); const before = structuredClone(state);
    assert.throws(() => upgradeHouseholdState(state)); assert.deepEqual(state, before);
  }
  const finalized = finalizedLegacy();
  finalized.bills[0].snapshot.calculation.shares.A++;
  assert.throws(() => householdView(finalized, 'A'), /saved household/);
  let dated = add(createHouseholdDemo());
  dated.bills.at(-1).attendanceEntries.C = { presentDates: ['2024-02-29'], status: 'unknown' };
  assert.throws(() => householdView(dated, 'A'), /saved household/);
});

test('malformed command inputs and missing targets cannot bypass workflow guards', () => {
  let state = finalizedLegacy();
  for (const type of ['editBill', 'attendance', 'recordPayment', 'correctPayment', 'finalize']) {
    assert.throws(() => run(state, 'A', type));
  }
  for (const type of ['submitReimbursement', 'confirmReimbursement', 'cancelReimbursement', 'rejectReimbursement', 'reverseReimbursement', 'setPolicy', 'addBill', 'memberRole', 'transferPrimary', 'addResident']) {
    assert.throws(() => run(state, 'A', type));
  }
  assert.throws(() => execute(state, 'A', null), /command/);
  assert.throws(() => run(state, 'A', 'memberRole', { commandId: '', memberId: 'B', role: 'resident' }), /identifier/);
  assert.throws(() => submit(state, 'null-allocation', 1, 'C', { allocations: [null] }), /allocation/);
  assert.throws(() => submit(state, 'forged-sender', 1, 'C', { fromId: 'D' }), /sender/);
  assert.throws(() => submit(state, 'foreign-currency', 1, 'C', { currency: 'USD' }), /SGD/);
  state = add(state, 'unpaid', { category: 'internet' });
  assert.throws(() => run(state, 'A', 'recordPayment', { billId: 'unpaid', amountCents: 100, paidOn: '2024-03-02' }), /full payment/);
  assert.throws(() => run(state, 'A', 'recordPayment', { billId: 'unpaid', payerId: 'B', paidOn: '2024-03-02' }), /full payment/);
});

test('malformed transfer/payment history and snapshot display metadata fail saved-state hydration', () => {
  const valid = submit(finalizedLegacy());
  const corruptions = [
    state => { state.reimbursements[0].history = [null]; },
    state => { state.reimbursements[0].history[0].actor = 'unknown'; },
    state => { state.reimbursements[0].history[0].reason = {}; },
    state => { state.reimbursements[0].history[0].revision = -1; },
    state => { state.reimbursements[0].history[0].status = 'confirmed'; },
    state => { state.reimbursements[0].history = []; },
    state => { state.billPayments[0].history = [null]; },
    state => { state.history[0].reason = {}; },
    state => { state.history[0].before = 'invalid'; },
    state => { state.bills[0].snapshot.inputs.residents[0].name = null; },
    state => { state.bills[0].snapshot.inputs.residents[0].roomId = {}; },
    state => { state.bills[0].snapshot.inputs.residents.pop(); },
  ];
  for (const corrupt of corruptions) {
    const state = structuredClone(valid); corrupt(state);
    assert.throws(() => upgradeHouseholdState(state), /saved household/);
  }
});
