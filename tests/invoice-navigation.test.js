import test from 'node:test';
import assert from 'node:assert/strict';
import { todayInSingapore, currentSingaporeMonth } from '../apps/client/src/singapore-date.js';
import { rememberDestination, takeDestination } from '../apps/client/src/preview-navigation.js';
import { invoiceNextAction } from '../apps/client/src/invoice-next-action.js';

test('invoice actions target the current resident task and respect owner-only payment and review', () => {
  const invoice = { id: 'invoice-1', billIds: ['water'], readyCount: 0, unpaidCount: 1 };
  const bill = { id: 'water', status: 'draft', attendanceMode: 'dates', participantIds: ['A','B'], policy: { method: 'person-days' }, attendanceEntries: { A: { status: 'submitted', presentDates: [] } }, blocker: { code: 'attendance', label: 'Submit attendance' } };
  assert.equal(invoiceNextAction(invoice,[bill],{residentIds:['B']}).url,'/pages/attendance/index?billId=water&residentId=B');
  assert.equal(invoiceNextAction(invoice,[bill],{residentIds:['A']}).label,'View shares');
  assert.equal(invoiceNextAction(invoice,[bill],{owner:true,residentIds:['A']}).label,'View attendance');
  assert.equal(invoiceNextAction({...invoice,readyCount:1},[bill],{owner:true}).url,'/pages/invoice-detail/index?invoiceId=invoice-1&action=review');
  const fixed = {...bill,policy:{method:'equal-people'},blocker:null};
  assert.equal(invoiceNextAction(invoice,[fixed],{residentIds:['B']}).label,'View shares');
  assert.equal(invoiceNextAction(invoice,[fixed],{owner:true}).url,'/pages/invoice-detail/index?invoiceId=invoice-1&action=payment');
  const weights = {...fixed,blocker:{code:'room-shares',label:'Set room shares'}};
  assert.equal(invoiceNextAction(invoice,[weights],{owner:true}).url,'/pages/invoice-detail/index?invoiceId=invoice-1&action=room-shares&billId=water');
});

test('operational date defaults follow Singapore across UTC day and month boundaries', () => {
  assert.equal(todayInSingapore(new Date('2026-09-30T15:59:59Z')), '2026-09-30');
  assert.equal(todayInSingapore(new Date('2026-09-30T16:00:00Z')), '2026-10-01');
  assert.equal(currentSingaporeMonth(new Date('2026-12-31T16:00:00Z')), '2027-01');
  assert.equal(todayInSingapore(new Date('2024-02-28T16:00:00Z')), '2024-02-29');
});

test('invoice, attendance and recipient action destinations survive sign-in without accepting arbitrary routes', () => {
  rememberDestination('invoice-detail', { invoiceId: 'invoice-example', billId: 'charge-1', action: 'payment' });
  assert.equal(takeDestination(), '/pages/invoice-detail/index?billId=charge-1&invoiceId=invoice-example&action=payment');
  assert.equal(takeDestination(), '/pages/index/index');
  rememberDestination('attendance', { billId: 'charge-1', residentId: 'resident-2' });
  assert.equal(takeDestination(), '/pages/attendance/index?billId=charge-1&residentId=resident-2');
  rememberDestination('balances', { recipientId: 'resident-2', action: 'transfer' });
  assert.equal(takeDestination(), '/pages/balances/index?recipientId=resident-2&action=transfer');
  rememberDestination('bill-detail', 'legacy-water');
  assert.equal(takeDestination(), '/pages/bill-detail/index?billId=legacy-water');
  rememberDestination('https://elsewhere.example', { invoiceId: 'id' });
  assert.equal(takeDestination(), '/pages/index/index');
  rememberDestination('bills', { invoiceId: 'x&action=delete', action: '../unexpected' });
  assert.equal(takeDestination(), '/pages/bills/index');
});
