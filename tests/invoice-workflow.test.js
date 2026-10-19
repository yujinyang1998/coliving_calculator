import test from 'node:test';
import assert from 'node:assert/strict';
import { createHouseholdDemo, execute, householdView, monthProjection, upgradeHouseholdState } from '../packages/application/household.js';

const run = (state, actor, type, fields = {}) => execute(state, actor, { householdId: state.id, expectedRevision: state.revision, type, ...fields });
const charge = (id, category = 'internet', patch = {}) => ({ id, category, amount: '40.00', taxBasis: 'inclusive', start: '2024-02-01', end: '2024-02-29', participantIds: ['A', 'B', 'C', 'D'], ...patch });
const addInvoice = (state = createHouseholdDemo(), patch = {}, actor = 'A') => run(state, actor, 'createInvoice', {
  invoice: { id: 'invoice-one', billingMonth: '2024-02', bills: [charge('net'), charge('water-new', 'water')], paid: false, ...patch },
});
const payment = (state, billIds = ['net', 'water-new'], patch = {}, actor = 'A') => run(state, actor, 'recordInvoicePayment', { invoiceId: 'invoice-one', billIds, expectedTotalCents: billIds.length * 4000, paidOn: '2024-03-01', ...patch });
const groupAttendance = (state, actor, presentDates = ['2024-02-29'], billIds = ['water-new', 'gas-new']) => run(state, actor, 'submitAttendanceForBills', { residentId: actor, billIds, presentDates });

test('invoice creation commits children and funding once, with exact per-charge GST rounding', () => {
  const initial = createHouseholdDemo(), before = structuredClone(initial);
  const state = addInvoice(initial, { bills: [charge('rounded-a', 'internet', { amount: '0.06', taxBasis: 'exclusive' }), charge('rounded-b', 'refuse', { amount: '0.06', taxBasis: 'exclusive' }), charge('included', 'gas', { amount: '0.06' })], paid: true, paidOn: '2024-03-01', reference: 'Combined receipt' }, 'B');
  assert.deepEqual(initial, before);
  assert.equal(state.revision, 1); assert.equal(state.history.length, 1);
  assert.deepEqual(state.invoices, [{ id: 'invoice-one', billIds: ['rounded-a', 'rounded-b', 'included'] }]);
  assert.deepEqual(state.billPayments.slice(1).map(p => [p.billId, p.amountCents, p.payerId]), [['rounded-a', 7, 'B'], ['rounded-b', 7, 'B'], ['included', 6, 'B']]);
  const invoice = householdView(state, 'A').invoices.find(i => i.id === 'invoice-one');
  assert.equal(invoice.totalCents, 20); // Rounding the combined pretax value would incorrectly yield 19.
  assert.equal(invoice.readyCount, 2); assert.equal(invoice.incompleteCount, 1); assert.equal(invoice.unpaidCount, 0);
  assert.equal(state.history[0].after.bills.length, 3); assert.equal(state.history[0].after.billPayments.length, 3);
  for (const bill of state.bills.slice(1)) assert.equal(bill.attendanceMode, 'dates');
  assert.deepEqual(monthProjection(householdView(state, 'A'), '2024-02').invoices, [invoice]);
});

test('invalid invoice child or payment rolls back all children and ledger records', () => {
  const state = createHouseholdDemo(), before = structuredClone(state);
  const invalid = [
    { bills: [charge('good'), charge('bad', 'unknown')] },
    { bills: [charge('duplicate'), charge('duplicate')] },
    { bills: [charge('good'), charge('water')] },
    { bills: [charge('invoice-one')] },
    { bills: [charge('good'), charge('bad', 'gas', { billingMonth: '2024-03' })] },
    { bills: [charge('good'), charge('bad', 'gas', { start: '2024-02-30' })] },
    { bills: [charge('good'), charge('bad', 'gas', { participantIds: ['missing'] })] },
    { bills: [charge('good'), charge('bad', 'gas', { paid: true })] },
    { paid: true, paidOn: '2024-02-30' }, { paid: 'yes' }, { bills: [] },
  ];
  for (const patch of invalid) { assert.throws(() => addInvoice(state, patch)); assert.deepEqual(state, before); }
});

test('invoice and child identities cannot collide with saved groups or standalone charges', () => {
  const state = addInvoice();
  assert.throws(() => addInvoice(state), /duplicate/);
  assert.throws(() => addInvoice(state, { id: 'net', bills: [charge('another')] }), /duplicate/);
  assert.throws(() => addInvoice(state, { id: 'invoice-two', bills: [charge('invoice-one')] }), /duplicate/);
  assert.throws(() => run(state, 'A', 'addBill', { bill: { ...charge('invoice-one'), billingMonth: '2024-02', paid: false } }), /duplicate/);
});

test('invoice month changes all drafts once, preserves dates and funding, and locks after one finalized charge', () => {
  let state = addInvoice(undefined, { paid: true, paidOn: '2024-03-01' });
  const payments = structuredClone(state.billPayments);
  assert.throws(() => run(state, 'A', 'editBill', { billId: 'net', patch: { billingMonth: '2024-03' } }), /invoice billing month/);
  state = run(state, 'B', 'changeInvoiceMonth', { invoiceId: 'invoice-one', billingMonth: '2024-03' });
  assert.deepEqual(state.bills.slice(1).map(b => b.billingMonth), ['2024-03', '2024-03']);
  assert.deepEqual(state.bills.slice(1).map(b => b.start), ['2024-02-01', '2024-02-01']);
  assert.deepEqual(state.billPayments, payments);
  state = run(state, 'A', 'finalizeBills', { billIds: ['net'] });
  const before = structuredClone(state);
  assert.throws(() => run(state, 'A', 'changeInvoiceMonth', { invoiceId: 'invoice-one', billingMonth: '2024-04' }), /locked/);
  assert.deepEqual(state, before);
  state = run(state, 'B', 'editBill', { billId: 'water-new', patch: { amount: '41.00', billingMonth: '2024-03' } });
  assert.equal(state.bills.find(b => b.id === 'water-new').amount, '41.00');
  assert.equal(state.billPayments.find(p => p.billId === 'water-new').payerId, 'A');
});

test('grouped attendance stores independent canonical dates with explicit submitted zero and leap day support', () => {
  let state = addInvoice(undefined, { bills: [charge('water-new', 'water'), charge('gas-new', 'gas')] });
  state = groupAttendance(state, 'C', []);
  for (const bill of state.bills.slice(1)) {
    assert.deepEqual(bill.attendanceEntries.C, { presentDates: [], status: 'submitted' });
    assert.deepEqual(bill.attendanceEntries.D, { presentDates: [], status: 'missing' });
  }
  state = groupAttendance(state, 'A', ['2024-02-29', '2024-02-28', '2024-02-29']);
  assert.deepEqual(state.bills[1].attendanceEntries.A.presentDates, ['2024-02-28', '2024-02-29']);
  assert.notEqual(state.bills[1].attendanceEntries.A.presentDates, state.bills[2].attendanceEntries.A.presentDates);
  assert.equal(state.history.at(-1).before.bills.length, 2);
  assert.equal(state.history.at(-1).after.bills.length, 2);
  assert.equal(state.revision, 3);
});

test('grouped attendance rejects different periods, fixed charges, manual history, finalized charges and owner impersonation', () => {
  let state = addInvoice(undefined, { bills: [charge('water-new', 'water'), charge('gas-new', 'gas'), charge('net')] });
  const before = structuredClone(state);
  for (const ids of [['water-new', 'net'], ['water-new', 'water'], ['water-new', 'unknown'], ['water-new', 'water-new'], []]) assert.throws(() => groupAttendance(state, 'C', [], ids));
  assert.throws(() => run(state, 'A', 'submitAttendanceForBills', { residentId: 'C', billIds: ['water-new'], presentDates: [], reason: 'Owner correction' }), /own resident/);
  assert.deepEqual(state, before);
  state = run(state, 'A', 'editBill', { billId: 'gas-new', patch: { end: '2024-02-28' } });
  assert.throws(() => groupAttendance(state, 'C', []), /identical service/);
  assert.throws(() => groupAttendance(state, 'C', ['2024-03-01'], ['water-new']), /outside/);
  state = run(state, 'A', 'editBill', { billId: 'gas-new', patch: { end: '2024-02-29' } });
  for (const actor of ['A', 'B', 'C', 'D']) state = groupAttendance(state, actor);
  state = run(state, 'A', 'finalizeBills', { billIds: ['water-new'] });
  assert.throws(() => groupAttendance(state, 'C', []), /draft date-based/);
  state = run(state, 'A', 'attendance', { billId: 'gas-new', residentId: 'C', presentDates: [], reason: 'Resident confirmed zero days' });
  assert.equal(state.bills.find(b => b.id === 'gas-new').attendance.C, 0);
});

test('grouped attendance updates only selected targets and requires period-change resubmission', () => {
  let state = addInvoice(undefined, { bills: [charge('water-new', 'water'), charge('gas-new', 'gas')] });
  state = groupAttendance(state, 'C', ['2024-02-29']);
  state = run(state, 'A', 'editBill', { billId: 'water-new', patch: { end: '2024-03-01' } });
  assert.equal(state.bills[1].attendanceEntries.C.status, 'review');
  state = groupAttendance(state, 'C', [], ['water-new']);
  assert.deepEqual(state.bills[1].attendanceEntries.C, { presentDates: [], status: 'submitted' });
  assert.deepEqual(state.bills[2].attendanceEntries.C, { presentDates: ['2024-02-29'], status: 'submitted' });
  const resident = householdView(state, 'C');
  for (const bill of resident.bills) assert.deepEqual(Object.keys(bill.attendance), ['C']);
  assert.deepEqual(resident.history, []);
});

test('selected finalization is atomic and never silently skips incomplete charges or adds ready siblings', () => {
  let state = addInvoice(undefined, { bills: [charge('net'), charge('fixed-two', 'refuse'), charge('water-new', 'water')] });
  const before = structuredClone(state);
  assert.throws(() => run(state, 'A', 'finalizeBills', { billIds: ['net', 'water-new'] }), /Attendance/);
  assert.deepEqual(state, before);
  state = run(state, 'A', 'finalizeBills', { billIds: ['net'] });
  assert.equal(state.bills.find(b => b.id === 'fixed-two').status, 'draft');
  assert.equal(state.bills.find(b => b.id === 'water-new').status, 'draft');
  assert.throws(() => run(state, 'A', 'finalizeBills', { billIds: ['fixed-two', 'net'] }), /finalized/);
  const invoice = householdView(state, 'A').invoices.find(i => i.id === 'invoice-one');
  assert.equal(invoice.readyCount, 1); assert.equal(invoice.incompleteCount, 1); assert.equal(invoice.finalizedCount, 1); assert.equal(invoice.unpaidCount, 3);
  assert.deepEqual(invoice.readyBillIds, ['fixed-two']);
  state = run(state, 'A', 'finalizeBills', { billIds: ['fixed-two'] });
  const members = monthProjection(householdView(state, 'A'), '2024-02').members;
  assert.equal(members.reduce((n, r) => n + r.amountCents, 0), 8000);
  assert.equal(householdView(state, 'A').settlement.obligations.length, 0);
});

test('batch finalization retains each immutable snapshot and its exact reconciled room/member totals', () => {
  let state = addInvoice(undefined, { bills: [charge('net', 'internet', { amount: '0.05' }), charge('fixed-two', 'refuse', { amount: '0.05' })] });
  state = run(state, 'A', 'finalizeBills', { billIds: ['net', 'fixed-two'] });
  const snapshots = state.bills.slice(1).map(b => structuredClone(b.snapshot));
  for (const snapshot of snapshots) {
    assert.equal(snapshot.finalizedRevision, 2);
    assert.equal(Object.values(snapshot.calculation.shares).reduce((a, b) => a + b, 0), 5);
    assert.equal(snapshot.calculation.rooms.reduce((n, r) => n + r.amountCents, 0), 5);
    assert.deepEqual(snapshot.inputs.participantIds, ['A', 'B', 'C', 'D']);
  }
  state = payment(state, ['net', 'fixed-two'], { expectedTotalCents: 10 });
  state = run(state, 'B', 'setPolicy', { category: 'refuse', method: 'equal-people', roomSplits: {} });
  assert.deepEqual(state.bills.slice(1).map(b => b.snapshot), snapshots);
});

test('invoice payment preserves different payers, requires exact reviewed targets and creates debts only for finalized charges', () => {
  let state = addInvoice(undefined, { bills: [charge('net'), charge('second', 'internet')] });
  state = run(state, 'A', 'finalizeBills', { billIds: ['net'] });
  state = payment(state, ['net'], {}, 'B');
  const firstPayment = structuredClone(state.billPayments.find(p => p.billId === 'net'));
  const before = structuredClone(state);
  assert.throws(() => payment(state, ['second', 'net']), /already has/);
  assert.throws(() => payment(state, ['second'], { expectedTotalCents: 3999 }), /total changed/);
  assert.throws(() => payment(state, ['water'], { expectedTotalCents: 10000 }), /outside/);
  assert.throws(() => payment(state, ['second'], { payerId: 'B' }), /full payment/);
  assert.deepEqual(state, before);
  state = payment(state, ['second'], {}, 'A');
  assert.deepEqual(state.billPayments.find(p => p.billId === 'net'), firstPayment);
  assert.equal(state.billPayments.find(p => p.billId === 'second').payerId, 'A');
  let obligations = householdView(state, 'A').settlement.obligations;
  assert.equal(obligations.length, 3); assert.ok(obligations.every(o => o.billId === 'net' && o.toId === 'B' && o.fromId !== o.toId));
  state = run(state, 'A', 'finalizeBills', { billIds: ['second'] });
  obligations = householdView(state, 'A').settlement.obligations;
  assert.equal(obligations.length, 6);
  assert.ok(obligations.some(o => o.fromId === 'A' && o.toId === 'B'));
  assert.ok(obligations.some(o => o.fromId === 'B' && o.toId === 'A'));
});

test('funding mismatch blocks the whole finalization selection until corrected by its existing workflow', () => {
  let state = addInvoice(undefined, { bills: [charge('net'), charge('second', 'internet')], paid: true, paidOn: '2024-03-01' });
  state = run(state, 'B', 'editBill', { billId: 'second', patch: { amount: '45.00' } });
  assert.equal(householdView(state, 'A').bills.find(b => b.id === 'second').blocker.code, 'funding-mismatch');
  const before = structuredClone(state);
  assert.throws(() => run(state, 'A', 'finalizeBills', { billIds: ['net', 'second'] }), /funding mismatch/);
  assert.deepEqual(state, before);
  state = run(state, 'B', 'correctPayment', { billId: 'second', amount: '45.00', paidOn: '2024-03-01', reason: 'Correct full receipt amount' });
  state = run(state, 'B', 'finalizeBills', { billIds: ['net', 'second'] });
  assert.equal(state.bills.find(b => b.id === 'second').payerId, 'A');
});

test('all owner batch commands reject resident forgery and all batch commands reject stale revisions', () => {
  const state = addInvoice(), before = structuredClone(state);
  const commands = [
    { type: 'createInvoice', invoice: { id: 'other', billingMonth: '2024-02', bills: [charge('other-child')] } },
    { type: 'changeInvoiceMonth', invoiceId: 'invoice-one', billingMonth: '2024-03' },
    { type: 'finalizeBills', billIds: ['net'] },
    { type: 'recordInvoicePayment', invoiceId: 'invoice-one', billIds: ['net'], expectedTotalCents: 4000, paidOn: '2024-03-01' },
  ];
  for (const command of commands) {
    assert.throws(() => execute(state, 'C', { householdId: state.id, expectedRevision: state.revision, ...command, role: 'owner' }), /owners only/);
    assert.throws(() => execute(state, 'A', { householdId: state.id, expectedRevision: state.revision - 1, ...command }), /Conflict/);
  }
  assert.throws(() => execute(state, 'C', { householdId: state.id, expectedRevision: 0, type: 'submitAttendanceForBills', residentId: 'C', billIds: ['water-new'], presentDates: [] }), /Conflict/);
  assert.deepEqual(state, before);
});

test('each batch command has stable retry receipts without repeating charges, submissions, snapshots or payments', () => {
  let state = createHouseholdDemo();
  const commands = [
    ['A', { type: 'createInvoice', invoice: { id: 'invoice-one', billingMonth: '2024-02', bills: [charge('net'), charge('water-new', 'water')], paid: false } }],
    ['B', { type: 'changeInvoiceMonth', invoiceId: 'invoice-one', billingMonth: '2024-03' }],
    ['C', { type: 'submitAttendanceForBills', residentId: 'C', billIds: ['water-new'], presentDates: [] }],
    ['A', { type: 'finalizeBills', billIds: ['net'] }],
    ['B', { type: 'recordInvoicePayment', invoiceId: 'invoice-one', billIds: ['net', 'water-new'], expectedTotalCents: 8000, paidOn: '2024-03-01' }],
  ];
  for (const [index, [actor, fields]] of commands.entries()) {
    const command = { householdId: state.id, expectedRevision: state.revision, commandId: `batch-${index}`, ...fields };
    state = execute(state, actor, command);
    const committed = structuredClone(state);
    assert.deepEqual(execute(state, actor, command), committed);
    assert.deepEqual(execute(state, actor, { ...command, expectedRevision: -1 }), committed);
    assert.throws(() => execute(state, actor, { ...command, extraPayload: 'changed' }), /reused/);
  }
  assert.equal(state.revision, 5); assert.equal(state.appliedCommands.length, 5);
  assert.equal(state.billPayments.length, 3);
});

test('schema v2 migration adds only invoice metadata and preserves snapshots, manual counts, payment IDs and retry receipts', () => {
  let original = createHouseholdDemo();
  original = run(original, 'A', 'finalize', { billId: 'water', commandId: 'legacy-finalize' });
  original = run(original, 'C', 'submitReimbursement', { id: 'legacy-transfer', commandId: 'legacy-submit', toId: 'A', paidOn: '2026-02-02', allocations: [{ billId: 'water', amountCents: 500 }] });
  const old = structuredClone(original); old.schemaVersion = 2; delete old.invoices; delete old.entryPresets;
  const before = structuredClone(old), upgraded = upgradeHouseholdState(old);
  assert.deepEqual(old, before); assert.equal(upgraded.schemaVersion, 5); assert.deepEqual(upgraded.invoices, []); assert.deepEqual(upgraded.entryPresets, []);
  const { schemaVersion, invoices, entryPresets, ...upgradedData } = upgraded;
  const { schemaVersion: oldVersion, ...oldData } = old;
  assert.deepEqual(upgradedData, oldData);
  assert.deepEqual(upgradeHouseholdState(upgraded), upgraded);
  const view = householdView(upgraded, 'A');
  assert.equal(view.invoices[0].id, 'water'); assert.equal(view.invoices[0].standalone, true); assert.equal(view.bills[0].invoiceId, 'water');
  assert.equal(upgraded.bills[0].attendanceMode, 'manual'); assert.deepEqual(upgraded.bills[0].attendanceEntries, {});
});

test('schema v1 migration remains staged and never fabricates invoice groups or attendance dates', () => {
  const old = createHouseholdDemo(); old.schemaVersion = 1;
  for (const key of ['invoices', 'entryPresets', 'billPayments', 'appliedCommands', 'reimbursements']) delete old[key];
  delete old.bills[0].attendanceMode; delete old.bills[0].attendanceEntries;
  const upgraded = upgradeHouseholdState(old);
  assert.equal(upgraded.schemaVersion, 5); assert.deepEqual(upgraded.invoices, []); assert.deepEqual(upgraded.entryPresets, []);
  assert.equal(upgraded.billPayments[0].id, 'legacy-water');
  assert.deepEqual(upgraded.bills[0].attendance, old.bills[0].attendance); assert.deepEqual(upgraded.bills[0].attendanceEntries, {});
});

test('malformed invoice metadata fails hydration without silently discarding saved records', () => {
  const state = addInvoice();
  const mutations = [
    s => { delete s.invoices; }, s => { s.invoices = {}; }, s => { s.invoices = [null]; },
    s => { s.invoices[0].billIds = []; }, s => { s.invoices[0].billIds = ['unknown']; },
    s => { s.invoices[0].billIds = ['net', 'net']; }, s => { s.invoices.push({ id: 'other', billIds: ['net'] }); },
    s => { s.invoices[0].id = 'net'; }, s => { s.bills[1].billingMonth = '2024-03'; },
  ];
  for (const mutate of mutations) {
    const corrupt = structuredClone(state); mutate(corrupt); const before = structuredClone(corrupt);
    assert.throws(() => upgradeHouseholdState(corrupt)); assert.deepEqual(corrupt, before);
  }
});

test('legacy standalone wrappers support invoice payment and month shortcuts without saved regrouping', () => {
  let state = createHouseholdDemo();
  state = run(state, 'A', 'addBill', { bill: { ...charge('standalone'), billingMonth: '2024-02', paid: false } });
  state = run(state, 'A', 'changeInvoiceMonth', { invoiceId: 'standalone', billingMonth: '2024-03' });
  state = run(state, 'B', 'recordInvoicePayment', { invoiceId: 'standalone', billIds: ['standalone'], expectedTotalCents: 4000, paidOn: '2024-03-02' });
  assert.deepEqual(state.invoices, []); assert.equal(state.bills.at(-1).billingMonth, '2024-03'); assert.equal(state.bills.at(-1).payerId, 'B');
  assert.throws(() => run(addInvoice(state), 'A', 'changeInvoiceMonth', { invoiceId: 'net', billingMonth: '2024-03' }), /Unknown invoice/);
});

test('structured blockers identify room setup before attendance and fixed charges never ask for attendance', () => {
  let state = addInvoice(undefined, { bills: [charge('room-charge', 'electricity'), charge('net')] });
  state = run(state, 'A', 'setPolicy', { category: 'electricity', method: 'room-max-days', roomSplits: {} });
  let view = householdView(state, 'A');
  assert.deepEqual(view.bills.find(b => b.id === 'room-charge').blocker, { code: 'room-shares', label: 'Set room shares' });
  assert.equal(view.bills.find(b => b.id === 'net').blocker, null); assert.equal(view.bills.find(b => b.id === 'net').canFinalize, true);
  state = run(state, 'A', 'setPolicy', { category: 'electricity', method: 'room-max-days', roomSplits: { shared: { A: 1, B: 1 } } });
  view = householdView(state, 'A');
  assert.deepEqual(view.bills.find(b => b.id === 'room-charge').blocker, { code: 'attendance', label: 'Submit attendance' });
});
