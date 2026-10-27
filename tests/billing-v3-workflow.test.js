import test from 'node:test';
import assert from 'node:assert/strict';
import { executeWorkflow, previewSettlement, obligationBalance, outstandingObligations } from '../packages/billing-v3/workflow.js';
import { emptyModel, MODEL_CONTRACT, encodeRecord } from '../packages/billing-v3/storage-schema.js';
import { calendarDay, historicalChargeBreakdown, importedMoneyFingerprint } from '../packages/billing-v3/calculations.js';

let sequence = 0;
const clock = () => '2024-03-01T00:00:00.000Z';
function fixture() {
  const state = emptyModel({ id: 'test-home', revision: 0, primaryOwnerId: 'A', name: 'Test', currency: 'SGD', writesPaused: false,
    policies: { internet: { method: 'equal-people' }, water: { method: 'person-days' }, gas: { method: 'person-days' }, refuse: { method: 'equal-rooms', roomSplits: { room: { A: 1, B: 1 } } }, electricity: { method: 'room-max-days', roomSplits: { room: { A: 1, B: 1 } } } }, roomNames: { room: 'Test room' }, entryPresets: [], checklistTemplate: ['internet'] });
  state.members = ['A', 'B', 'C'].map(id => ({ id, name: `Person ${id}`, role: id === 'A' ? 'owner' : 'resident', active: true, current: true, roomId: 'room', tenancyStart: '2024-01-01' }));
  return state;
}
const command = (state, type, fields = {}) => ({ type, commandId: `test-${++sequence}`, expectedRevision: state.household.revision, ...fields });
const run = (state, actor, type, fields = {}) => executeWorkflow(state, actor, command(state, type, fields), { now: clock }).state;
function add(state = fixture(), category = 'internet', id = 'bill-one', extra = {}) {
  return run(state, 'A', 'createInvoice', { invoice: { id: `invoice-${id}`, billingMonth: '2024-02', paidOn: '2024-03-01', bills: [{ id, category, amount: '20.00', taxBasis: 'inclusive', start: '2024-02-01', end: '2024-02-29', participantIds: ['A', 'B'], ...extra }] } });
}
function publish(state, settlementId) {
  const review = previewSettlement(state, 'A', settlementId ? { settlementId } : { throughPeriodId: 'month-2024-02' });
  assert.deepEqual(review.blockers, []);
  return run(state, 'A', 'publishSettlement', { review, ...(settlementId ? { reason: 'Corrected attendance evidence' } : {}) });
}
const root = state => state.obligations.find(row => row.kind === 'charge' && row.fromId === 'B');
function transfer(state, amountCents, extra = {}) {
  return run(state, 'B', 'recordTransfer', { toId: 'A', amountCents, paidOn: '2024-03-02', allocations: [{ obligationId: root(state).id, amountCents }], ...extra });
}
const lastTransfer = state => state.payments.filter(row => row.kind === 'repayment').at(-1);
function assertEncodable(state) {
  for (const name of Object.keys(MODEL_CONTRACT)) for (const row of name === 'household' ? [state.household] : state[name]) assert.doesNotThrow(() => encodeRecord(name, row, state.household.id), `${name} must match the storage contract`);
}

test('paid invoice, immutable publication, partial pending receipt, confirmation and reversal reconcile', () => {
  let state = add();
  assert.equal(state.payments[0].fromId, 'A'); assert.equal(state.payments[0].amountCents, 2000);
  state = publish(state);
  const snapshot = structuredClone(state.settlements[0].snapshot);
  assert.equal(root(state).amountCents, 1000);
  assert.equal(outstandingObligations(state).length, 1);
  state = transfer(state, 400);
  const id = lastTransfer(state).id;
  assert.equal(obligationBalance(state, root(state).id).remainingCents, 1000);
  assert.throws(() => run(state, 'B', 'confirmTransfer', { paymentId: id }), /recipient/);
  assert.throws(() => run(state, 'C', 'confirmTransfer', { paymentId: id }), /recipient/);
  state = run(state, 'A', 'confirmTransfer', { paymentId: id });
  assert.equal(obligationBalance(state, root(state).id).remainingCents, 600);
  state = run(state, 'A', 'reverseTransfer', { paymentId: id, reason: 'Receipt recorded against wrong transfer' });
  assert.equal(obligationBalance(state, root(state).id).remainingCents, 1000);
  assert.equal(lastTransfer(state).history.length, 3);
  assert.deepEqual(state.settlements[0].snapshot, snapshot);
  assertEncodable(state);
});

test('only the notification recipient dismisses it and its original history remains visible',()=>{
  let state=publish(add());const notice=state.notifications.find(row=>row.recipientId==='B'),original=structuredClone(notice);
  assert.equal(notice.status,'active');assert.throws(()=>run(state,'A','dismissNotification',{notificationId:notice.id}),/recipient/);
  state=run(state,'B','dismissNotification',{notificationId:notice.id});
  const dismissed=state.notifications.find(row=>row.id===notice.id);
  assert.equal(dismissed.status,'dismissed');assert.equal(dismissed.dismissedAt,clock());
  assert.deepEqual(dismissed.history,original.history);assert.deepEqual(dismissed.payload,original.payload);
  assert.equal(state.notifications.length,3);assertEncodable(state);
});

test('pending cancellation and rejection retain cash-free history and enforce actor and reason requirements',()=>{
  let state=transfer(publish(add()),400),paymentId=lastTransfer(state).id;
  assert.throws(()=>run(state,'A','cancelTransfer',{paymentId}),/sender/);
  assert.throws(()=>run(state,'C','rejectTransfer',{paymentId,reason:'Unrelated claim'}),/recipient or an owner/);
  assert.throws(()=>run(state,'A','rejectTransfer',{paymentId}),/reason/);
  state=run(state,'A','rejectTransfer',{paymentId,reason:'No matching bank transfer'});
  assert.equal(lastTransfer(state).status,'rejected');assert.equal(lastTransfer(state).history.length,2);
  assert.equal(obligationBalance(state,root(state).id).remainingCents,1000);
  assert.throws(()=>run(state,'A','confirmTransfer',{paymentId}),/status transition/);
  state=transfer(state,400);paymentId=lastTransfer(state).id;
  state=run(state,'B','cancelTransfer',{paymentId});assert.equal(lastTransfer(state).status,'cancelled');
  assert.equal(obligationBalance(state,root(state).id).remainingCents,1000);assertEncodable(state);
});

test('calendar confirmation has actual leap dates, submitted zero, privacy-directed change notifications and silent extensions', () => {
  let state = fixture();
  state = run(state, 'B', 'confirmAttendance', { memberId: 'B', start: '2024-02-28', end: '2024-02-29', absentDates: ['2024-02-28', '2024-02-29'] });
  assert.equal(calendarDay(state, 'B', '2024-02-29'), false);
  assert.equal(calendarDay(state, 'B', '2024-02-27'), undefined);
  assert.equal(state.notifications.length, 0);
  state = run(state, 'B', 'confirmAttendance', { memberId: 'B', start: '2024-02-28', end: '2024-03-01', absentDates: ['2024-02-28', '2024-02-29'] });
  assert.equal(state.notifications.length, 0);
  state = run(state, 'B', 'confirmAttendance', { memberId: 'B', start: '2024-02-29', end: '2024-02-29', absentDates: [] });
  assert.deepEqual(state.notifications.map(row => row.recipientId), ['A']);
  assert.throws(() => run(state, 'C', 'confirmAttendance', { memberId: 'B', start: '2024-02-29', end: '2024-02-29', absentDates: [] }), /own attendance/);
  assert.throws(() => run(state, 'A', 'confirmAttendance', { memberId: 'B', start: '2024-02-29', end: '2024-02-29', absentDates: ['2024-02-29'] }), /reason/);
  state = run(state, 'A', 'confirmAttendance', { memberId: 'B', start: '2024-02-29', end: '2024-02-29', absentDates: ['2024-02-29'], reason: 'Resident reported time away' });
  assert.equal(state.notifications.at(-1).recipientId, 'B');
  assertEncodable(state);
});

test('conflicting legacy date submissions do not silently establish calendar confirmation', () => {
  const state = fixture();
  state.attendance.push({ id: 'legacy-one', memberId: 'B', mode: 'calendar', date: '2024-02-29', present: false, status: 'confirmed', sourceBillId: 'one' },
    { id: 'legacy-two', memberId: 'B', mode: 'calendar', date: '2024-02-29', present: true, status: 'confirmed', sourceBillId: 'two' });
  assert.equal(calendarDay(state, 'B', '2024-02-29'), undefined);
  const next = run(state, 'B', 'confirmAttendance', { memberId: 'B', start: '2024-02-29', end: '2024-02-29', absentDates: [] });
  assert.equal(calendarDay(next, 'B', '2024-02-29'), true);
  assert.equal(next.attendance.length, 3); // Original contradictory evidence remains.
});

test('missing attendance blocks variable splits while equal-person charges require none', () => {
  let state = fixture(); state.household.checklistTemplate = ['water']; state = add(state, 'water');
  assert.match(previewSettlement(state, 'A', { throughPeriodId: 'month-2024-02' }).blockers[0].message, /confirmation/);
  state = run(state, 'A', 'confirmAttendance', { memberId: 'A', start: '2024-02-01', end: '2024-02-29', absentDates: [] });
  state = run(state, 'B', 'confirmAttendance', { memberId: 'B', start: '2024-02-01', end: '2024-02-29', absentDates: Array.from({ length: 29 }, (_, n) => `2024-02-${String(n + 1).padStart(2, '0')}`) });
  const review = previewSettlement(state, 'A', { throughPeriodId: 'month-2024-02' });
  assert.deepEqual(review.blockers, []); assert.equal(review.calculation[0].shares.B, 0); assert.equal(review.totalCents, 2000);
  assert.deepEqual(previewSettlement(add(), 'A', { throughPeriodId: 'month-2024-02' }).blockers, []);
});

test('manual counts remain bound to their service dates and only explicit confirmation rebinds edited periods',()=>{
  let state=fixture();state.household.checklistTemplate=['water'];state=add(state,'water');
  state.bills[0].attendanceMode='manual';
  state.attendance=['A','B'].map(memberId=>({id:`manual-${memberId}`,memberId,mode:'count',sourceBillId:'bill-one',start:'2024-02-01',end:'2024-02-29',days:memberId==='A'?20:0,status:'confirmed'}));
  assert.deepEqual(previewSettlement(state,'A',{throughPeriodId:'month-2024-02'}).blockers,[]);
  state=run(state,'A','updateBill',{billId:'bill-one',patch:{start:'2024-03-01',end:'2024-03-31'}});
  assert.ok(state.attendance.every(row=>row.status==='review'&&row.start==='2024-02-01'&&row.end==='2024-02-29'));
  const falselyConfirmed=structuredClone(state);falselyConfirmed.attendance.forEach(row=>row.status='confirmed');
  assert.match(previewSettlement(falselyConfirmed,'A',{throughPeriodId:'month-2024-02'}).blockers[0].message,/service period/);
  state=run(state,'A','confirmHistoricalCount',{memberId:'A',sourceBillId:'bill-one',days:20});
  state=run(state,'B','confirmHistoricalCount',{memberId:'B',sourceBillId:'bill-one',days:0});
  assert.deepEqual(previewSettlement(state,'A',{throughPeriodId:'month-2024-02'}).blockers,[]);
  assert.ok(state.attendance.every(row=>row.status==='confirmed'&&row.start==='2024-03-01'&&row.end==='2024-03-31'));
  assert.equal(state.attendance.filter(row=>row.mode==='calendar').length,0);
  const audit=state.commandHistory.at(-1);assert.equal(audit.beforeJson.attendance[0].start,'2024-02-01');
  assert.equal(audit.afterJson.attendance[0].start,'2024-03-01');assertEncodable(state);
});

test('explicit participant tenure blocks disjoint dates and permits inclusive backdated overlap without inventing proration',()=>{
  for(const field of [{tenancyStart:'2024-03-01'},{tenancyEnd:'2024-01-31'}]) {
    const state=fixture();Object.assign(state.members[1],field);
    assert.throws(()=>add(state),/tenancy responsibility/);assert.equal(state.bills.length,0);
  }
  const initial=fixture();Object.assign(initial.members[1],{current:false,active:false,tenancyEnd:'2024-02-01'});
  const state=add(initial);assert.deepEqual(previewSettlement(state,'A',{throughPeriodId:'month-2024-02'}).blockers,[]);
  assert.equal(previewSettlement(state,'A',{throughPeriodId:'month-2024-02'}).calculation[0].shares.B,1000);
  assert.throws(()=>run(state,'A','updateBill',{billId:'bill-one',patch:{start:'2024-02-02'}}),/tenancy responsibility/);
});

test('earlier unresolved checklist blocks later period; Not due requires reason and preserves no-bill semantics', () => {
  let state = add();
  state.billingPeriods.unshift({ id: 'january', label: 'January', month: '2024-01', start: '2024-01-01', end: '2024-01-31', order: 20240100, status: 'open', checklist: [{ id: 'jan-net', category: 'internet', status: 'missing', billIds: [] }] });
  assert.match(previewSettlement(state, 'A', { throughPeriodId: 'month-2024-02' }).blockers[0].message, /Complete internet/);
  assert.throws(() => run(state, 'A', 'resolveChecklist', { periodId: 'january', itemId: 'jan-net', status: 'not-due', reason: '' }), /reason/);
  state = run(state, 'A', 'resolveChecklist', { periodId: 'january', itemId: 'jan-net', status: 'not-due', reason: 'Provider contract had not started' });
  assert.equal(state.bills.length, 1); assert.deepEqual(previewSettlement(state, 'A', { throughPeriodId: 'month-2024-02' }).blockers, []);
});

const invoiceInMonth = (id, month) => ({ id: `invoice-${id}`, billingMonth: month, paidOn: '2024-06-01',
  bills: [{ id, category: 'internet', amount: '20.00', start: `${month}-01`, end: `${month}-28`, participantIds: ['A','B'] }] });

test('backdated, same-date and future new periods preserve original orders and chronological readiness', () => {
  let state = importedFixture();
  const original = structuredClone(state.billingPeriods[0]), originalPayments = structuredClone(state.payments);
  for (const [id, month] of [['backdated','2024-01'],['current','2024-02'],['future','2024-04']]) {
    const before = structuredClone(state.billingPeriods);
    state = run(state, 'A', 'createInvoice', { invoice: invoiceInMonth(id, month) });
    for (const period of before) assert.deepEqual(state.billingPeriods.find(row => row.id === period.id), period);
    assert.equal(state.billingPeriods.find(row => row.id === `month-${month}`).order, Number(month.replace('-','')) * 100);
    assert.equal(state.commandHistory.at(-1).beforeJson.billingPeriods, undefined, 'untouched source rows must not be copied into an audit');
  }
  assert.deepEqual(state.billingPeriods.find(row => row.id === original.id), original);
  assert.deepEqual(state.payments.slice(0, originalPayments.length), originalPayments);
  const january = previewSettlement(state, 'A', { throughPeriodId: 'month-2024-01' });
  assert.deepEqual(january.periodIds, ['month-2024-01']); assert.deepEqual(january.blockers, []);
  const all = previewSettlement(state, 'A', { throughPeriodId: 'month-2024-04' });
  assert.deepEqual(all.periodIds, ['month-2024-01','source-period','month-2024-02','month-2024-04']);
  assert.deepEqual(all.blockers, []); assert.equal(all.totalCents, 8000);
  assertEncodable(state);
});

test('moving invoices changes only affected checklists and dates still govern unfinished-period blockers', () => {
  let state = importedFixture();
  state = run(state, 'A', 'publishSettlement', { review: previewSettlement(state, 'A', { throughPeriodId: 'source-period' }) });
  const original = structuredClone(state.billingPeriods[0]), savedSnapshot = structuredClone(state.settlements[0]), savedHistory = structuredClone(state.commandHistory);
  state = run(state, 'A', 'createInvoice', { invoice: invoiceInMonth('moving', '2024-02') });
  const payments = structuredClone(state.payments);
  state = run(state, 'A', 'changeInvoiceMonth', { invoiceId: 'invoice-moving', billingMonth: '2024-01' });
  assert.deepEqual(previewSettlement(state, 'A', { throughPeriodId: 'month-2024-01' }).blockers, []);
  assert.ok(previewSettlement(state, 'A', { throughPeriodId: 'month-2024-02' }).blockers.some(row => row.periodId === 'month-2024-02'));
  const preservedOrders = Object.fromEntries(state.billingPeriods.map(row => [row.id,row.order]));
  state = run(state, 'A', 'changeInvoiceMonth', { invoiceId: 'invoice-moving', billingMonth: '2024-03' });
  for (const [id, order] of Object.entries(preservedOrders)) assert.equal(state.billingPeriods.find(row => row.id === id).order, order);
  const blocked = previewSettlement(state, 'A', { throughPeriodId: 'month-2024-03' });
  assert.deepEqual(blocked.periodIds, ['month-2024-01','month-2024-02','month-2024-03']);
  assert.deepEqual(blocked.blockers.map(row => row.periodId), ['month-2024-01','month-2024-02']);
  for (const periodId of ['month-2024-01','month-2024-02']) state = run(state, 'A', 'resolveChecklist', { periodId,
    itemId: state.billingPeriods.find(row => row.id === periodId).checklist[0].id, status: 'not-due', reason: 'Invoice moved to its selected period' });
  const ready = previewSettlement(state, 'A', { throughPeriodId: 'month-2024-03' });
  assert.deepEqual(ready.blockers, []); assert.equal(ready.totalCents, 2000);
  assert.deepEqual(state.billingPeriods.find(row => row.id === original.id), original);
  assert.deepEqual(state.settlements[0], savedSnapshot); assert.deepEqual(state.commandHistory.slice(0,savedHistory.length), savedHistory);
  assert.deepEqual(state.payments, payments);
});

test('tied service dates retain order/id precedence and duplicate invoice or imported-period identities are rejected', () => {
  let state = importedFixture();
  for (const id of ['tie-z','tie-a']) state.billingPeriods.push({ id, month: '2024-02', start: '2024-02-01', end: '2024-02-29', order: 37, status: 'open',
    checklist: [{ id: `item-${id}`, category: 'internet', status: 'not-due', reason: 'Separate provider period', billIds: [] }] });
  const before = structuredClone(state);
  state = run(state, 'A', 'createInvoice', { invoice: { ...invoiceInMonth('same-date', '2024-02'), periodId: 'month-2024-02' } });
  assert.deepEqual(previewSettlement(state, 'A', { throughPeriodId: 'tie-z' }).periodIds, ['source-period','tie-a','tie-z']);
  assert.deepEqual(state.billingPeriods.slice(0,before.billingPeriods.length), before.billingPeriods);
  const frozen = structuredClone(state);
  assert.throws(() => run(state, 'A', 'createInvoice', { invoice: invoiceInMonth('same-date','2024-02') }), /already exists/);
  assert.throws(() => run(state, 'A', 'createInvoice', { invoice: { ...invoiceInMonth('wrong-period','2024-02'), periodId: 'source-period' } }), /operational billing period/);
  assert.deepEqual(state, frozen);
});

test('atomic commands retain source on failure; stable retry IDs reject changed payloads and stale reviews', () => {
  const state = add(), before = structuredClone(state);
  const cmd = command(state, 'confirmAttendance', { memberId: 'B', start: '2024-02-01', end: '2024-02-29', absentDates: ['2024-03-01'] });
  assert.throws(() => executeWorkflow(state, 'B', cmd), /inside/); assert.deepEqual(state, before);
  const review = previewSettlement(state, 'A', { throughPeriodId: 'month-2024-02' });
  const valid = command(state, 'confirmAttendance', { memberId: 'B', start: '2024-02-29', end: '2024-02-29', absentDates: [] });
  const first = executeWorkflow(state, 'B', valid, { now: clock }), retry = executeWorkflow(first.state, 'B', valid, { now: clock });
  assert.equal(retry.replayed, true); assert.deepEqual(retry.state, first.state); assert.deepEqual(retry.result, first.result);
  assert.throws(() => executeWorkflow(first.state, 'B', { ...valid, absentDates: ['2024-02-29'] }), error => error.code === 'CONFLICT');
  assert.throws(() => run(first.state, 'A', 'publishSettlement', { review }), /current settlement/);
  const changedTargets = { ...previewSettlement(first.state, 'A', { throughPeriodId: 'month-2024-02' }), billIds: [] };
  assert.throws(() => run(first.state, 'A', 'publishSettlement', { review: changedTargets }), /targets changed/);
});

function correctedPending(pending = 1000) {
  let state = fixture(); state.household.checklistTemplate = ['refuse'];
  state = publish(add(state, 'refuse'));
  const originalId = state.settlements[0].id, snapshot = structuredClone(state.settlements[0].snapshot);
  state = transfer(state, pending);
  state = run(state, 'A', 'setPolicy', { category: 'refuse', policy: { method: 'equal-rooms', roomSplits: { room: { A: 7, B: 3 } } } });
  state = publish(state, originalId);
  assert.equal(state.settlements.at(-1).kind, 'correction');
  assert.deepEqual(state.settlements[0].snapshot, snapshot);
  assert.equal(obligationBalance(state, root(state).id).remainingCents, 600);
  return state;
}
test('a valid pending $10 survives a correction to $6 and confirmation creates one $4 refund', () => {
  let state = correctedPending();
  assert.throws(() => transfer(state, 1000), /current outstanding/);
  const cmd = command(state, 'confirmTransfer', { paymentId: lastTransfer(state).id });
  const first = executeWorkflow(state, 'A', cmd, { now: clock }); state = first.state;
  assert.equal(obligationBalance(state, root(state).id).remainingCents, 0);
  const refund = state.obligations.find(row => row.kind === 'refund');
  assert.equal(refund.fromId, 'A'); assert.equal(refund.toId, 'B'); assert.equal(obligationBalance(state, refund.id).remainingCents, 400);
  const retry = executeWorkflow(state, 'A', cmd, { now: clock });
  assert.deepEqual(retry.state, state); assert.equal(state.obligations.filter(row => row.kind === 'refund').length, 1);
  assertEncodable(state);
});
test('competing pending transfers cannot consume the correction exception twice', () => {
  let state = fixture(); state.household.checklistTemplate = ['refuse']; state = publish(add(state, 'refuse'));
  state = transfer(state, 600); const firstId = lastTransfer(state).id;
  state = transfer(state, 600); const secondId = lastTransfer(state).id;
  state = run(state, 'A', 'setPolicy', { category: 'refuse', policy: { method: 'equal-rooms', roomSplits: { room: { A: 7, B: 3 } } } });
  state = publish(state, state.settlements[0].id);
  state = run(state, 'A', 'confirmTransfer', { paymentId: firstId });
  const before = structuredClone(state);
  assert.throws(() => run(state, 'A', 'confirmTransfer', { paymentId: secondId }), /insufficient entitlement/);
  assert.deepEqual(state, before); assert.equal(state.obligations.filter(row => row.kind === 'refund').length, 0);
});
test('actual refunds and receipt reversal remain in the same source chain without double credit', () => {
  let state = correctedPending(); const originalPayment = lastTransfer(state).id;
  state = run(state, 'A', 'confirmTransfer', { paymentId: originalPayment });
  const refund = state.obligations.find(row => row.kind === 'refund');
  state = run(state, 'A', 'recordTransfer', { toId: 'B', amountCents: 400, paidOn: '2024-03-03', allocations: [{ obligationId: refund.id, amountCents: 400 }] });
  const refundPayment = lastTransfer(state).id;
  state = run(state, 'B', 'confirmTransfer', { paymentId: refundPayment });
  assert.equal(obligationBalance(state, root(state).id).residualCents, 0);
  state = run(state, 'A', 'reverseTransfer', { paymentId: originalPayment, reason: 'Original receipt was invalid' });
  assert.equal(obligationBalance(state, root(state).id).remainingCents, 1000);
  assert.equal(state.payments.find(row => row.id === refundPayment).status, 'confirmed');
});

test('any recorded repayment latches correction mode after cancellation, and unrelated owner authority is denied', () => {
  let state = publish(add()); state = transfer(state, 100);
  state = run(state, 'B', 'cancelTransfer', { paymentId: lastTransfer(state).id });
  state = publish(state, state.settlements[0].id);
  assert.equal(state.settlements.at(-1).kind, 'correction');
  assert.throws(() => run(state, 'A', 'recordHistoricalTransfer', { fromId: 'B', toId: 'A', amountCents: 100, paidOn: '2024-03-02', allocations: [{ obligationId: root(state).id, amountCents: 100 }], reason: 'Attempted ordinary override' }), /imported/);
});
test('amendment before any repayment preserves old snapshot and notifies all members', () => {
  let state = publish(add()); const oldId = state.settlements[0].id, old = structuredClone(state.settlements[0].snapshot);
  state = publish(state, oldId);
  assert.equal(state.settlements[0].status, 'superseded'); assert.deepEqual(state.settlements[0].snapshot, old);
  assert.equal(state.settlements[1].kind, 'amendment');
  assert.deepEqual(state.notifications.filter(row => row.type === 'settlement-amended').map(row => row.recipientId).sort(), ['A', 'B', 'C']);
  assert.equal(state.obligations.filter(row => row.kind === 'charge').length, 1);
});

function importedFixture() {
  const state = fixture(); state.members.find(row => row.id === 'C').roomId = 'other';
  const roster = state.members.map(row => ({ id: row.id, roomId: row.roomId, name: row.name, roomName: row.roomId }));
  state.billingPeriods.push({ id: 'source-period', label: 'Example statement', month: '2024-02', start: '2024-02-01', end: '2024-02-29', order: 1, status: 'open',
    sourceEvidence: { baseline: { roster } }, checklist: Object.keys(state.household.policies).map(category => ({ id: category, category, status: 'bill', billIds: [`source-${category}`] })) });
  const money = { electricity: '10.00', water: '5.00', gas: '-2.00', refuse: '3.00', internet: '4.00' };
  state.bills = Object.entries(money).map(([category, amount], position) => ({ id: `source-${category}`, category, amount, multiplier: '1', periodId: 'source-period', invoiceId: 'source-invoice', position, sourceKind: 'workbook', status: 'draft' }));
  state.attendance = roster.map(person => ({ id: `count-${person.id}`, mode: 'count', periodId: 'source-period', memberId: person.id, days: person.id === 'B' ? 0 : 29, status: 'confirmed' }));
  state.invoices.push({ id: 'source-invoice', periodId: 'source-period', kind: 'imported', amountSource: 'provider', amountCents: 2000, reviewed: true, roomSplits: { room: { A: 1, B: 1 } } });
  state.invoices[0].reviewedFingerprint = importedMoneyFingerprint(state, state.invoices[0]);
  state.payments.push({ id: 'source-funding', kind: 'provider', invoiceId: 'source-invoice', billId: null, fromId: 'A', toId: null, amountCents: 2000, paidOn: '2024-03-01', recordedBy: 'A', status: 'confirmed' });
  return state;
}
test('count-only Excel credit remains inside its combined invoice and exact named room/member cents reconcile', () => {
  let state = importedFixture();
  const review = previewSettlement(state, 'A', { throughPeriodId: 'source-period' });
  assert.deepEqual(review.blockers, []); assert.equal(review.calculation.length, 1); assert.equal(review.totalCents, 2000);
  assert.deepEqual(review.calculation[0].shares, { A: 534, B: 533, C: 933 });
  assert.deepEqual(review.calculation[0].rooms, [{ id: 'room', amountCents: 1067 }, { id: 'other', amountCents: 933 }]);
  state = run(state, 'A', 'publishSettlement', { review });
  assert.equal(state.obligations.length, 2); assert.ok(state.obligations.every(row => row.invoiceId === 'source-invoice'));
  assert.equal(state.attendance.filter(row => row.mode === 'calendar').length, 0);
  state = run(state, 'A', 'recordHistoricalTransfer', { fromId: 'B', toId: 'A', amountCents: 200, paidOn: '2024-03-02', allocations: [{ obligationId: root(state).id, amountCents: 200 }], reason: 'Reconciled original receipt' });
  const receipt = state.payments.at(-1); assert.equal(receipt.kind, 'owner-reconciled'); assert.equal(obligationBalance(state, root(state).id).remainingCents, 333);
  state = run(state, 'A', 'reverseTransfer', { paymentId: receipt.id, reason: 'Original receipt allocation corrected' });
  assert.equal(obligationBalance(state, root(state).id).remainingCents, 533);
  assertEncodable(state);
});
test('incomplete historical counts never become dates; count and money changes require renewed review', () => {
  let state = importedFixture(); state.attendance.find(row => row.memberId === 'B').status = 'review';
  assert.match(previewSettlement(state, 'A', { throughPeriodId: 'source-period' }).blockers[0].message, /Attendance needs review/);
  state = run(state, 'B', 'confirmHistoricalCount', { memberId: 'B', periodId: 'source-period', days: 0 });
  assert.deepEqual(previewSettlement(state, 'A', { throughPeriodId: 'source-period' }).blockers, []);
  assert.equal(state.attendance.length, 3);
  state = run(state, 'A', 'updateBill', { billId: 'source-water', patch: { amount: '6.00' }, reason: 'Corrected statement amount' });
  assert.match(previewSettlement(state, 'A', { throughPeriodId: 'source-period' }).blockers[0].message, /Review the provider/);
  state = run(state, 'A', 'reviewImportedInvoice', { invoiceId: 'source-invoice', amountCents: 2100, roomSplits: { room: { A: 1, B: 1 } } });
  assert.match(previewSettlement(state, 'A', { throughPeriodId: 'source-period' }).blockers[0].message, /mismatch/);
  state = run(state, 'A', 'correctProviderPayment', { paymentId: 'source-funding', payerId: 'A', paidOn: '2024-03-01', reason: 'Corrected actual provider receipt' });
  assert.deepEqual(previewSettlement(state, 'A', { throughPeriodId: 'source-period' }).blockers, []);
  assert.equal(state.payments.find(row => row.id === 'source-funding').status, 'reversed');
});

test('independent imported provider service dates never shift or invalidate statement attendance counts',()=>{
  const state=importedFixture(),before=structuredClone(state.attendance);
  const next=run(state,'A','updateBill',{billId:'source-water',patch:{start:'2024-01-15',end:'2024-02-14'},reason:'Provider statement separately confirms its service dates'});
  assert.deepEqual(next.attendance,before);
  assert.equal(next.billingPeriods[0].start,'2024-02-01');assert.equal(next.billingPeriods[0].end,'2024-02-29');
});
test('carryover retains the exact old obligation and pending allocation when publishing another period', () => {
  let state = transfer(publish(add()), 400);
  const oldRoot = structuredClone(root(state)), oldPayment = lastTransfer(state).id, oldAllocation = structuredClone(state.paymentAllocations[0]);
  state = run(state, 'A', 'createInvoice', { invoice: { id: 'next-invoice', billingMonth: '2024-03', paidOn: '2024-04-01', payerId: 'B', bills: [{ id: 'next-bill', category: 'internet', amount: '20.00', start: '2024-03-01', end: '2024-03-31', participantIds: ['A', 'B'] }] } });
  const review = previewSettlement(state, 'A', { throughPeriodId: 'month-2024-03' });
  assert.deepEqual(review.billIds, ['next-bill']);
  state = run(state, 'A', 'publishSettlement', { review });
  assert.deepEqual(findById(state.obligations, oldRoot.id), oldRoot); assert.deepEqual(state.paymentAllocations[0], oldAllocation);
  assert.equal(findById(state.payments, oldPayment).status, 'pending');
  assert.deepEqual(outstandingObligations(state).map(row => [row.fromId, row.toId, row.remainingCents]), [['B', 'A', 1000], ['A', 'B', 1000]]);
});
const findById = (rows, id) => rows.find(row => row.id === id);
test('presets use validated saved bills, invoice month updates atomically, and locking retains funding', () => {
  let state = fixture();
  const invoice = { id: 'repeat-one', billingMonth: '2024-02', paidOn: '2024-03-01', bills: [{ id: 'repeat-net', category: 'internet', amount: '20.00', start: '2024-02-01', end: '2024-02-29', participantIds: ['A', 'B'] }],
    entryPreset: { id: 'preset-one', rows: [{ id: 'row-one', billId: 'repeat-net', fixedAmount: true, amount: '9999.99' }] } };
  state = run(state, 'A', 'createInvoice', { invoice });
  assert.equal(state.household.entryPresets[0].rows[0].amount, '20.00'); assert.equal(state.household.entryPresets[0].rows[0].fixedAmount, true);
  const payments = structuredClone(state.payments);
  state = run(state, 'A', 'changeInvoiceMonth', { invoiceId: 'repeat-one', billingMonth: '2024-03' });
  assert.equal(state.bills[0].periodId, 'month-2024-03'); assert.deepEqual(state.payments, payments);
  state = run(state, 'A', 'changeInvoiceMonth', { invoiceId: 'repeat-one', billingMonth: '2024-02' });
  state = publish(state);
  assert.throws(() => run(state, 'A', 'changeInvoiceMonth', { invoiceId: 'repeat-one', billingMonth: '2024-03' }), /locked/);
  assertEncodable(state);
});
test('namespaced migrated IDs remain valid across engine adapters and saved calendar updates', () => {
  let state = fixture();
  state.members = state.members.map(member => ({ ...member, id: `person:${member.id}`, roomId: 'room:one' }));
  state.household.primaryOwnerId = 'person:A';
  state = run(state, 'person:A', 'createInvoice', { invoice: { id: 'invoice:one', billingMonth: '2024-02', paidOn: '2024-03-01', bills: [{ id: 'bill:one', category: 'internet', amount: '20.00', start: '2024-02-01', end: '2024-02-29', participantIds: ['person:A', 'person:B'] }] } });
  const review = previewSettlement(state, 'person:A', { throughPeriodId: 'month-2024-02' });
  assert.deepEqual(review.blockers, []); assert.deepEqual(review.calculation[0].shares, { 'person:A': 1000, 'person:B': 1000 });
  state.attendance.push({ id: 'calendar:old', memberId: 'person:B', mode: 'calendar', date: '2024-02-29', present: false, status: 'review' });
  state = run(state, 'person:B', 'confirmAttendance', { memberId: 'person:B', start: '2024-02-29', end: '2024-02-29', absentDates: [] });
  assert.equal(state.attendance.length, 1); assert.equal(state.attendance[0].id, 'calendar:old'); assert.equal(calendarDay(state, 'person:B', '2024-02-29'), true);
});
test('legacy command receipts prohibit reusing their ID for a new mutation', () => {
  const state = fixture();
  state.commandHistory.push({ id: 'old-receipt', kind: 'legacy-receipt', commandId: 'old-command', actorId: 'A', resultJson: { old: true } });
  assert.throws(() => executeWorkflow(state, 'A', { type: 'setExpectedBills', commandId: 'old-command', expectedRevision: 0, categories: ['water'] }), error => error.code === 'CONFLICT');
  assert.equal(state.household.revision, 0); assert.deepEqual(state.household.checklistTemplate, ['internet']);
});
test('historical assertions retain provenance without fabricating payments or count-derived calendar dates', () => {
  let state = importedFixture(); state.attendance.forEach(row => { row.status = 'review'; });
  const oldPayments = structuredClone(state.payments);
  state = run(state, 'A', 'recordHistoricalEvidence', { reason: 'Household owner confirmed these source facts', entries: [
    { kind: 'provider-paid', payerId: 'A', periodIds: ['source-period'] },
    { kind: 'attendance-complete', memberId: 'A', periodIds: ['source-period'] },
    { kind: 'attendance-complete', memberId: 'B', periodIds: ['source-period'], confirmedThrough: '2024-02-28' },
    { kind: 'tenancy', memberId: 'C', start: '2024-01-01', end: '2024-02-29' },
  ] });
  assert.equal(state.attendance.find(row => row.memberId === 'A').status, 'confirmed');
  assert.equal(state.attendance.find(row => row.memberId === 'B').status, 'review'); // Period extends beyond confirmed cutoff.
  assert.deepEqual(state.payments, oldPayments); assert.equal(state.attendance.filter(row => row.mode === 'calendar').length, 0);
  assert.equal(state.household.sourceEvidence.historicalAssertions.length, 4);
  assert.ok(state.household.sourceEvidence.historicalAssertions.every(row => row.actorId === 'A' && row.reason));
  assertEncodable(state);
});
test('already-repaid assertions block duplicate demands until actual receipt is committed with publication', () => {
  let state = importedFixture();
  state = run(state, 'A', 'recordHistoricalEvidence', { reason: 'Owner confirms prior repayment, actual receipt still to be reconciled', entries: [{ kind: 'resident-repaid', memberId: 'B', recipientId: 'A', periodIds: ['source-period'] }] });
  const review = previewSettlement(state, 'A', { throughPeriodId: 'source-period' });
  assert.equal(review.historicalReconciliationTasks.length, 1); assert.equal(review.blockers[0].code, 'HISTORICAL_RECONCILIATION');
  const before = structuredClone(state);
  assert.throws(() => run(state, 'A', 'publishSettlement', { review }), /actual historical receipts/); assert.deepEqual(state, before);
  state = run(state, 'A', 'publishSettlement', { review, historicalTransfers: [{ id: 'actual-receipt', fromId: 'B', toId: 'A', amountCents: 400, paidOn: '2024-02-25', reason: 'Actual prior payment reconciled from owner records', allocations: [{ invoiceId: 'source-invoice', amountCents: 400 }] }] });
  assert.equal(state.settlements.length, 1); assert.equal(state.payments.find(row => row.id === 'actual-receipt').kind, 'owner-reconciled');
  assert.equal(obligationBalance(state, root(state).id).remainingCents, 133); // Recalculated additional charge, never full duplicate $5.33.
  assert.equal(state.household.sourceEvidence.historicalReconciliationReviews.length, 1);
  assert.equal(new Set(state.notifications.map(row => row.id)).size, state.notifications.length);
  assertEncodable(state);
});
test('historical excess requires explicit review and produces a refund while ordinary overpayment stays rejected', () => {
  let state = importedFixture();
  state = run(state, 'A', 'recordHistoricalEvidence', { reason: 'Actual earlier repayment will be supplied', entries: [{ kind: 'resident-repaid', memberId: 'B', recipientId: 'A', periodIds: ['source-period'] }] });
  const review = previewSettlement(state, 'A', { throughPeriodId: 'source-period' });
  const receipt = { id: 'excess-history', fromId: 'B', toId: 'A', amountCents: 700, paidOn: '2024-02-25', reason: 'Earlier actual payment exceeded the corrected share', allocations: [{ invoiceId: 'source-invoice', amountCents: 700 }] };
  assert.throws(() => run(state, 'A', 'publishSettlement', { review, historicalTransfers: [receipt] }), /exceeds current/);
  state = run(state, 'A', 'publishSettlement', { review, historicalTransfers: [{ ...receipt, acknowledgeHistoricalExcess: true }] });
  const refund = state.obligations.find(row => row.kind === 'refund');
  assert.equal(obligationBalance(state, refund.id).remainingCents, 167);
  assert.throws(() => run(state, 'A', 'recordHistoricalTransfer', { ...receipt, id: 'not-allowed', allocations: [{ obligationId: root(state).id, amountCents: 700 }], acknowledgeHistoricalExcess: true }), /exceeds current/);
});
test('scheduled corrections apply once at the next settlement while retaining pending and actual receipts', () => {
  let state = fixture(); state.household.checklistTemplate = ['refuse']; state = publish(add(state, 'refuse'));
  state = transfer(state, 1000); const paymentId = lastTransfer(state).id;
  state = run(state, 'A', 'setPolicy', { category: 'refuse', policy: { method: 'equal-rooms', roomSplits: { room: { A: 7, B: 3 } } } });
  const review = previewSettlement(state, 'A', { settlementId: state.settlements[0].id });
  state = run(state, 'A', 'publishSettlement', { review, timing: 'next-settlement', reason: 'Carry the attendance correction to the next publication' });
  const scheduledId = state.settlements.at(-1).id, snapshot = structuredClone(state.settlements.at(-1).snapshot);
  assert.equal(state.settlements.at(-1).status, 'scheduled'); assert.equal(obligationBalance(state, root(state).id).remainingCents, 1000);
  state = run(state, 'A', 'confirmTransfer', { paymentId });
  assert.equal(state.obligations.filter(row => row.kind === 'refund').length, 0);
  const next = previewSettlement(state, 'A', { throughPeriodId: 'month-2024-02' });
  assert.deepEqual(next.billIds, []); assert.deepEqual(next.scheduledIds, [scheduledId]); assert.deepEqual(next.blockers, []);
  state = run(state, 'A', 'publishSettlement', { review: next });
  assert.equal(state.settlements.find(row => row.id === scheduledId).status, 'applied');
  assert.deepEqual(state.settlements.find(row => row.id === scheduledId).snapshot, snapshot);
  assert.equal(obligationBalance(state, state.obligations.find(row => row.kind === 'refund').id).remainingCents, 400);
  assert.match(previewSettlement(state, 'A', { throughPeriodId: 'month-2024-02' }).blockers[0].message, /No new charges/);
  assertEncodable(state);
});
test('a scheduled calculation cannot silently activate after its reviewed source changes', () => {
  let state = fixture(); state.household.checklistTemplate = ['refuse']; state = publish(add(state, 'refuse'));
  state = run(state, 'A', 'setPolicy', { category: 'refuse', policy: { method: 'equal-rooms', roomSplits: { room: { A: 7, B: 3 } } } });
  state = run(state, 'A', 'publishSettlement', { review: previewSettlement(state, 'A', { settlementId: state.settlements[0].id }), timing: 'next-settlement', reason: 'Carry correction forward' });
  state = run(state, 'A', 'setPolicy', { category: 'refuse', policy: { method: 'equal-rooms', roomSplits: { room: { A: 6, B: 4 } } } });
  const review = previewSettlement(state, 'A', { throughPeriodId: 'month-2024-02' });
  assert.match(review.blockers[0].message, /scheduled correction changed/);
  assert.throws(() => run(state, 'A', 'publishSettlement', { review }), /scheduled correction changed/);
  assert.equal(obligationBalance(state, root(state).id).remainingCents, 1000);
});
test('later funding of an unchanged legacy finalized bill activates exact historical snapshot shares', () => {
  let state = add();
  const shares = { A: 1000, B: 1000 }, snapshot = { calculation: { amountCents: 2000, shares }, preserved: true };
  state.bills[0].status = 'finalized'; state.bills[0].snapshot = structuredClone(snapshot); state.payments = [];
  state.settlements = [{ id: 'legacy:one', kind: 'legacy', version: 1, billIds: ['bill-one'], periodIds: ['month-2024-02'], status: 'published', snapshot: structuredClone(snapshot) }];
  state = run(state, 'A', 'recordProviderPayment', { billId: 'bill-one', payerId: 'A', paidOn: '2024-03-02' });
  assert.equal(root(state).amountCents, 1000); assert.equal(obligationBalance(state, root(state).id).remainingCents, 1000);
  assert.deepEqual(state.settlements[0].snapshot, snapshot);
  const provider = state.payments[0].id;
  state = run(state, 'A', 'reverseProviderPayment', { paymentId: provider, reason: 'Wrong provider receipt' });
  assert.equal(root(state).status, 'void'); assert.deepEqual(outstandingObligations(state), []);
  assert.throws(() => transfer(state, 100), /no longer payable/);
  state = run(state, 'A', 'recordProviderPayment', { billId: 'bill-one', payerId: 'A', paidOn: '2024-03-03' });
  assert.equal(state.obligations.length, 1); assert.equal(root(state).status, 'active');
  state = transfer(state, 100);
  assert.throws(() => run(state, 'A', 'reverseProviderPayment', { paymentId: state.payments.find(row => row.kind === 'provider' && row.status === 'confirmed').id, reason: 'Cannot withdraw pending debt' }), /Resolve pending/);
});
test('changing a legacy payer needs settlement review even when its old snapshot had no self-debt',()=>{
  let state=add();state.bills[0].participantIds=['A'];state.bills[0].status='finalized';
  const snapshot={calculation:{amountCents:2000,shares:{A:2000}}};
  state.settlements=[{id:'legacy-self',kind:'legacy',status:'published',version:1,billIds:['bill-one'],periodIds:['month-2024-02'],snapshot}];
  const originalPaymentId=state.payments[0].id;
  state=run(state,'A','reverseProviderPayment',{paymentId:originalPaymentId,reason:'Correct actual payer'});
  const result=executeWorkflow(state,'A',command(state,'recordProviderPayment',{billId:'bill-one',payerId:'B',paidOn:'2024-03-02'}),{now:clock});
  assert.equal(result.result.settlementReviewRequired,true);assert.deepEqual(outstandingObligations(result.state),[]);
  assert.equal(result.state.payments.find(row=>row.id===originalPaymentId).status,'reversed');
  assert.equal(result.state.payments.filter(row=>row.status==='confirmed').length,1);
  assert.equal(result.state.payments.find(row=>row.status==='confirmed').fromId,'B');
  assert.deepEqual(result.state.settlements[0].snapshot,snapshot);assertEncodable(result.state);
});
test('public historical room breakdown exposes totals while incomplete counts stay private and clearly estimated', () => {
  const state = importedFixture(); state.attendance[1].status = 'review';
  const view = historicalChargeBreakdown(state, 'source-period');
  assert.equal(view.estimated, true); assert.equal(view.ready, false); assert.equal(view.statementTotal.display, '20.00');
  assert.equal(view.rooms[0].categories.water.display, '2.50'); assert.equal(view.bills.find(row => row.category === 'gas').calculated.display, '-2.00');
  assert.equal(JSON.stringify(view).includes('days'), false); assert.equal(JSON.stringify(view).includes('sourceInput'), false);
  state.attendance.forEach(row => { row.days = 0; });
  const zero = historicalChargeBreakdown(state, 'source-period');
  assert.equal(zero.statementTotal, null); assert.equal(zero.calculatedTotal, null); assert.equal(zero.rooms[0].categories.water, null);
  assert.equal(zero.rooms[0].categories.refuse.display, '1.50'); assert.equal(zero.providerTotalCents, 2000);
});
