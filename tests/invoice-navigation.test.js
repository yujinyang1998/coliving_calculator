import test from 'node:test';
import assert from 'node:assert/strict';
import { todayInSingapore, currentSingaporeMonth } from '../apps/client/src/singapore-date.js';
import { rememberDestination, takeDestination } from '../apps/client/src/preview-navigation.js';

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
