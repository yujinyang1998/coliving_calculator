import test from 'node:test';
import assert from 'node:assert/strict';
import { createHouseholdDemo, execute, householdView } from '../packages/application/household.js';
import { amountCents, calculateManualBill } from '../packages/calculation/manual-billing.js';

const command = (state, actor, type, fields = {}) => execute(state, actor, {
  householdId: state.id, expectedRevision: state.revision, type, ...fields,
});

test('manual counts preserve room MAX, split weights, exact cents and GST basis without invented dates', () => {
  const state = createHouseholdDemo(), bill = state.bills[0];
  bill.amount = '12'; bill.attendance = { A: 10, B: 5, C: 5, D: 5 };
  const policy = { method: 'room-max-days', splitA: 1, splitB: 1 };
  assert.deepEqual(calculateManualBill(bill,state.residents,policy).shares, { A:300,B:300,C:300,D:300 });
  policy.method = 'equal-rooms';
  assert.deepEqual(calculateManualBill(bill,state.residents,policy).shares, { A:200,B:200,C:400,D:400 });
  assert.equal(amountCents('10','exclusive'),1090);
  assert.equal(amountCents('10','inclusive'),1000);
  for(let cents=0;cents<50;cents++) {
    bill.amount = (cents/100).toFixed(2);
    const before = calculateManualBill(bill,state.residents,policy).shares;
    bill.participantIds.reverse();
    assert.deepEqual(calculateManualBill(bill,state.residents,policy).shares,before);
    assert.equal(Object.values(before).reduce((a,b)=>a+b,0),cents);
  }
});

test('co-owner edits preserve creator, payer and actual funding; input is immutable', () => {
  const initial = createHouseholdDemo(), before = structuredClone(initial);
  const changed = command(initial, 'B', 'editBill', { billId: 'water', patch: { amount: '110.00' } });
  assert.deepEqual(initial, before);
  assert.equal(changed.bills[0].createdBy, 'A');
  assert.equal(changed.bills[0].payerId, 'A');
  assert.equal(changed.bills[0].lastEditedBy, 'B');
  assert.equal(changed.bills[0].paidCents, 10000);
  assert.match(householdView(changed, 'B').bills[0].fundingWarning, /mismatch/i);
  assert.equal(changed.history.at(-1).before.amount, '100.00');
  assert.equal(changed.history.at(-1).after.amount, '110.00');
  assert.throws(() => command(changed, 'B', 'editBill', { billId: 'water', patch: { payerId: 'B' } }), /field/i);
});

test('residents can edit only their own bill-specific attendance; previews recalculate', () => {
  const initial = createHouseholdDemo();
  const before = householdView(initial, 'C').bills[0].calculation.shares.C;
  const changed = command(initial, 'C', 'attendance', { billId: 'water', residentId: 'C', days: 10 });
  assert.ok(householdView(changed, 'C').bills[0].calculation.shares.C < before);
  assert.deepEqual(Object.keys(householdView(changed, 'C').bills[0].attendance), ['C']);
  assert.deepEqual(Object.keys(householdView(changed, 'C').bills[0].calculation.shares), ['A', 'B', 'C', 'D']);
  assert.throws(() => command(initial, 'C', 'attendance', { billId: 'water', residentId: 'D', days: 10 }), /Forbidden/);
  for (const days of [-1, 1.5, 32, NaN, '']) assert.throws(() => command(initial, 'C', 'attendance', { billId: 'water', residentId: 'C', days }), /days/);
});

test('commands deny outsiders, revoked access, forged ownership and foreign household IDs', () => {
  const initial = createHouseholdDemo();
  for (const actor of ['C', 'outsider']) {
    assert.throws(() => command(initial, actor, 'editBill', { billId: 'water', patch: { amount: '1' }, role: 'owner' }), /Forbidden/);
  }
  assert.throws(() => execute(initial, 'A', { householdId: 'other', expectedRevision: 0, type: 'finalize', billId: 'water' }), /Forbidden/);
  assert.throws(() => command(initial, 'A', 'attendance', { billId: 'foreign', residentId: 'C', days: 1 }), /Unknown bill/);
  initial.members.find(m => m.id === 'C').active = false;
  assert.throws(() => householdView(initial, 'C'), /Forbidden/);
  assert.throws(() => command(initial, 'C', 'attendance', { billId: 'water', residentId: 'C', days: 1 }), /Forbidden/);
});

test('stale revisions and locked statements reject edits without rewriting snapshots', () => {
  let state = createHouseholdDemo();
  const stale = { householdId: state.id, expectedRevision: state.revision, type: 'attendance', billId: 'water', residentId: 'C', days: 1 };
  state = command(state, 'A', 'attendance', { billId: 'water', residentId: 'A', days: 29 });
  assert.throws(() => execute(state, 'C', stale), /Conflict/);
  state = command(state, 'B', 'finalize', { billId: 'water' });
  const snapshot = structuredClone(state.bills[0].snapshot);
  assert.throws(() => command(state, 'C', 'attendance', { billId: 'water', residentId: 'C', days: 1 }), /finalized/i);
  assert.throws(() => command(state, 'A', 'editBill', { billId: 'water', patch: { amount: '50' } }), /finalized/i);
  assert.deepEqual(state.bills[0].snapshot, snapshot);
});

test('owners manage members without removing last owner or granting residents elevation', () => {
  let state = createHouseholdDemo();
  state = command(state, 'A', 'memberRole', { memberId: 'B', role: 'resident' });
  assert.throws(() => command(state, 'A', 'memberRole', { memberId: 'A', role: 'resident' }), /primary owner/i);
  assert.throws(() => command(state, 'C', 'memberRole', { memberId: 'C', role: 'owner' }), /Forbidden/);
  assert.throws(() => command(state, 'A', 'memberRole', { memberId: 'foreign', role: 'owner' }), /Unknown member/);
  state = command(state, 'A', 'addResident', { id: 'E', name: 'Resident E', roomId: 'room-e' });
  assert.equal(state.residents.at(-1).accountId, null);
  assert.equal(state.members.some(m => m.id === 'E'), false);
  assert.equal(state.bills[0].participantIds.includes('E'), false);
});

test('only primary owner grants/revokes ownership; transfer changes authority not creator', () => {
  let state = createHouseholdDemo();
  assert.equal(state.createdBy, 'A');
  assert.equal(state.primaryOwnerId, 'A');
  assert.throws(() => command(state, 'B', 'memberRole', { memberId: 'C', role: 'owner' }), /primary owner/i);
  assert.throws(() => command(state, 'B', 'transferPrimary', { memberId: 'B', confirmed: true }), /primary owner/i);
  assert.throws(() => command(state, 'A', 'transferPrimary', { memberId: 'C' }), /confirm/i);
  for (const memberId of ['outsider','A']) assert.throws(() => command(state, 'A', 'transferPrimary', { memberId, confirmed: true }), /target/i);
  state.members.find(m => m.id === 'D').active = false;
  assert.throws(() => command(state, 'A', 'transferPrimary', { memberId: 'D', confirmed: true }), /target/i);
  const original = structuredClone(state);
  state = command(state, 'A', 'transferPrimary', { memberId: 'C', confirmed: true });
  assert.equal(original.primaryOwnerId, 'A');
  assert.equal(state.createdBy, 'A');
  assert.equal(state.primaryOwnerId, 'C');
  assert.equal(state.members.find(m => m.id === 'C').role, 'owner');
  assert.equal(state.members.find(m => m.id === 'A').role, 'owner');
  assert.equal(state.history.at(-1).before.primaryOwnerId, 'A');
  assert.equal(state.history.at(-1).after.primaryOwnerId, 'C');
  assert.throws(() => command(state, 'A', 'memberRole', { memberId: 'B', role: 'resident' }), /primary owner/i);
  state = command(state, 'C', 'memberRole', { memberId: 'A', role: 'resident' });
  assert.equal(householdView(state,'C').isPrimaryOwner,true);
  assert.equal(householdView(state,'B').isPrimaryOwner,false);
  assert.equal(state.bills[0].payerId,'A');
});

test('owners define category methods; residents cannot; finalization blocks invalid attendance/funding', () => {
  let state = createHouseholdDemo();
  assert.throws(() => command(state, 'C', 'setPolicy', { category: 'water', method: 'equal-people', splitA: 1, splitB: 1 }), /Forbidden/);
  state = command(state, 'B', 'setPolicy', { category: 'water', method: 'equal-people', splitA: 1, splitB: 1 });
  assert.deepEqual(householdView(state, 'A').bills[0].calculation.shares, { A: 2500, B: 2500, C: 2500, D: 2500 });
  state = command(state, 'A', 'editBill', { billId: 'water', patch: { end: '2026-01-10' } });
  assert.equal(householdView(state, 'A').bills[0].calculation, null);
  assert.throws(() => command(state, 'A', 'finalize', { billId: 'water' }), /days/i);
  state = createHouseholdDemo();
  state = command(state, 'B', 'editBill', { billId: 'water', patch: { amount: '110' } });
  assert.throws(() => command(state, 'A', 'finalize', { billId: 'water' }), /funding/i);
});

test('owner creates own paid bill; payment corrections are explicit, not bill edits', () => {
  let state = createHouseholdDemo();
  const bill = { id: 'new-bill', billingMonth: '2026-01', category: 'internet', amount: '10.00', taxBasis: 'inclusive', start: '2026-01-01', end: '2026-01-31', paidOn: '2026-02-01' };
  assert.throws(() => command(state, 'C', 'addBill', { bill }), /Forbidden/);
  state = command(state, 'B', 'addBill', { bill });
  assert.equal(state.bills.at(-1).payerId, 'B');
  assert.equal(state.bills.at(-1).paidCents, 1000);
  state = command(state, 'A', 'editBill', { billId: 'new-bill', patch: { amount: '12.00' } });
  state = command(state, 'A', 'correctPayment', { billId: 'new-bill', amount: '12', paidOn: '2026-02-01', reason: 'Corrected entry against receipt' });
  assert.equal(state.bills.at(-1).payerId, 'B');
  assert.equal(state.bills.at(-1).paidCents, 1200);
});
