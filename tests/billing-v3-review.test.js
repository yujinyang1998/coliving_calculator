import test from 'node:test';
import assert from 'node:assert/strict';
import { ordinaryModel, importedModel } from './helpers/billing-v3.js';
import { emptyModel } from '../packages/billing-v3/storage-schema.js';
import { executeWorkflow, outstandingObligations, previewSettlement } from '../packages/billing-v3/workflow.js';

test('a withdrawn debt hidden from balances cannot accept a newly recorded repayment by remembered identity', () => {
  const state = emptyModel({ id: 'review-household', revision: 1, primaryOwnerId: 'A', name: 'Review fixture', currency: 'SGD', writesPaused: false });
  state.members = ['A', 'B'].map(id => ({ id, name: `Resident ${id}`, role: id === 'A' ? 'owner' : 'resident', active: true, current: true }));
  state.obligations = [{ id: 'withdrawn-debt', kind: 'charge', status: 'void', settlementId: 'preserved-settlement', billId: 'old-bill', fromId: 'B', toId: 'A', amountCents: 1000, originalChargeCents: 1000, correctedChargeCents: 1000 }];
  assert.deepEqual(outstandingObligations(state), []);
  assert.throws(() => executeWorkflow(state, 'B', { type: 'recordTransfer', commandId: 'withdrawn-payment', expectedRevision: 1, toId: 'A', amountCents: 100,
    paidOn: '2026-10-25', allocations: [{ obligationId: 'withdrawn-debt', amountCents: 100 }] }), /withdrawn|void|active|outstanding|payable/i);
});

test('changing a previously reviewed imported provider total requires an attributed correction reason', () => {
  const state = importedModel(), invoice = state.invoices.find(row => row.kind === 'imported' && row.reviewed);
  assert.ok(invoice);
  assert.throws(() => executeWorkflow(state, state.household.primaryOwnerId, { type: 'reviewImportedInvoice', commandId: 'unattributed-imported-change', expectedRevision: state.household.revision,
    invoiceId: invoice.id, amountCents: invoice.amountCents + 1, roomSplits: invoice.roomSplits }), /reason/i);
});

test('confirmed manual counts require review when an ordinary service period changes', () => {
  const state = ordinaryModel(), bill = state.bills.find(row => row.attendanceMode === 'manual');
  assert.ok(bill);
  const counts = state.attendance.filter(row => row.sourceBillId === bill.id && row.mode === 'count'); counts.forEach(row => row.status = 'confirmed');
  const result = executeWorkflow(state, state.household.primaryOwnerId, { type: 'updateBill', commandId: 'review-period-change', expectedRevision: state.household.revision,
    billId: bill.id, patch: { start: '2028-02-01', end: '2028-02-29' }, reason: 'Correct actual service dates' });
  assert.ok(result.state.attendance.filter(row => row.sourceBillId === bill.id && row.mode === 'count').every(row => row.status === 'review'));
});

test('an explicit tenancy end prevents charging a former resident for an entirely later service period', () => {
  const state = emptyModel({ id: 'review-household', revision: 0, primaryOwnerId: 'A', name: 'Review fixture', currency: 'SGD', writesPaused: false, policies: { internet: { method: 'equal-people' } }, checklistTemplate: ['internet'] });
  state.members = [{ id: 'A', name: 'Owner', role: 'owner', active: true, current: true, roomId: 'room' }, { id: 'B', name: 'Former resident', role: 'historical', active: false, current: false, roomId: 'room', tenancyEnd: '2025-12-15' }];
  const command = { type: 'createInvoice', commandId: 'outside-tenancy', expectedRevision: 0, invoice: { id: 'new-invoice', billingMonth: '2028-02', paidOn: '2028-03-01', bills: [{ id: 'new-fixed', category: 'internet', amount: '20.00', start: '2028-02-01', end: '2028-02-29', participantIds: ['A', 'B'] }] } };
  let created;
  try { created = executeWorkflow(state, 'A', command).state; }
  catch (error) { assert.match(error.message, /tenancy|participant|responsibility|resident/i); return; }
  const review = previewSettlement(created, 'A', { throughPeriodId: created.billingPeriods[0].id });
  assert.ok(review.blockers.length > 0, 'an invalid participant must be rejected before publishing a new charge');
});

test('replacement funding reactivates unchanged imported legacy snapshot shares without recalculating counts', () => {
  let state = importedModel();
  const actor = state.household.primaryOwnerId;
  const payment = state.payments.find(row => row.kind === 'provider' && row.invoiceId);
  const settlement = state.settlements.find(row => row.sourceEvidence?.kind === 'imported-claim' && row.sourceEvidence.record.id === payment.invoiceId);
  const snapshot = structuredClone(settlement.snapshot);
  const originalDebts = outstandingObligations(state).filter(row => row.invoiceId === payment.invoiceId).map(row => ({ id: row.id, fromId: row.fromId, toId: row.toId, remainingCents: row.remainingCents }));
  assert.ok(originalDebts.length);
  assert.ok(state.attendance.some(row => row.mode === 'count' && row.status === 'review'));
  state = executeWorkflow(state, actor, { type: 'reverseProviderPayment', commandId: 'review-reverse-import-funding', expectedRevision: state.household.revision,
    paymentId: payment.id, reason: 'Correct the source payment reference' }).state;
  assert.equal(outstandingObligations(state).filter(row => row.invoiceId === payment.invoiceId).length, 0);
  const replacement = executeWorkflow(state, actor, { type: 'recordProviderPayment', commandId: 'review-replace-import-funding', expectedRevision: state.household.revision,
    invoiceId: payment.invoiceId, payerId: payment.fromId, paidOn: payment.paidOn, amountCents: payment.amountCents, reason: 'Record the corrected source reference' });
  assert.equal(replacement.result.settlementReviewRequired, false);
  assert.deepEqual(replacement.state.settlements.find(row => row.id === settlement.id).snapshot, snapshot);
  assert.deepEqual(outstandingObligations(replacement.state).filter(row => row.invoiceId === payment.invoiceId).map(row => ({ id: row.id, fromId: row.fromId, toId: row.toId, remainingCents: row.remainingCents })), originalDebts);
});

test('changing a reversed legacy payer requires an explicit settlement review before issuing replacement debts', () => {
  let state = importedModel();
  const actor = state.household.primaryOwnerId, payment = state.payments.find(row => row.kind === 'provider' && row.invoiceId);
  const nextPayer = state.members.find(row => row.current && row.id !== payment.fromId).id;
  state = executeWorkflow(state, actor, { type: 'reverseProviderPayment', commandId: 'review-reverse-payer', expectedRevision: state.household.revision,
    paymentId: payment.id, reason: 'The original source identified the wrong payer' }).state;
  const replacement = executeWorkflow(state, actor, { type: 'recordProviderPayment', commandId: 'review-change-payer', expectedRevision: state.household.revision,
    invoiceId: payment.invoiceId, payerId: nextPayer, paidOn: payment.paidOn, amountCents: payment.amountCents, reason: 'Record the evidenced replacement payer' });
  assert.equal(replacement.result.settlementReviewRequired, true);
  assert.equal(outstandingObligations(replacement.state).filter(row => row.invoiceId === payment.invoiceId).length, 0);
  assert.equal(replacement.state.payments.filter(row => row.kind === 'provider' && row.invoiceId === payment.invoiceId && row.status === 'confirmed').length, 1);
});
