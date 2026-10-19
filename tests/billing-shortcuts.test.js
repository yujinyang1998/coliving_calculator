import test from 'node:test';
import assert from 'node:assert/strict';
import { roomShareSources, invoiceBlockerDestination, pendingTransferSummary } from '../apps/client/src/billing-shortcuts.js';

const rooms = [{ id: 'shared', residents: [{ id: 'resident-a', name: 'First' }, { id: 'resident-b', name: 'Second' }] }];
const weights = { shared: { 'resident-a': 2, 'resident-b': 1 } };
test('room-share shortcuts require an exact named roster and preserve only copied weights', () => {
  const policies = { water: { method: 'room-max-days', roomSplits: weights }, power: { method: 'equal-rooms' },
    invalid: { method: 'equal-rooms', roomSplits: { shared: { 'resident-a': 1, 'previous-resident': 1 } } },
    extra: { method: 'equal-rooms', roomSplits: { shared: { ...weights.shared, 'resident-c': 1 } } },
    legacy: { method: 'room-max-days', splitA: 1, splitB: 1 },
    dormant: { method: 'person-days', roomSplits: weights },
    zero: { method: 'equal-rooms', roomSplits: { shared: { 'resident-a': 0, 'resident-b': 0 } } } };
  const result = roomShareSources(policies, 'power', rooms);
  assert.deepEqual(result, [{ category: 'water', roomSplits: weights }]);
  result[0].roomSplits.shared['resident-a'] = 9;
  assert.equal(policies.water.roomSplits.shared['resident-a'], 2);
  assert.deepEqual(roomShareSources(policies, 'water', rooms), []);
  assert.deepEqual(roomShareSources(policies, 'power', []), []);
  assert.deepEqual(roomShareSources({ bad: { method: 'equal-rooms', roomSplits: { shared: { 'resident-a': 1.5, 'resident-b': 1 } } } }, 'power', rooms), []);
});

test('Home blocker destinations identify both the editable action and charge', () => {
  for (const code of ['room-shares', 'funding-mismatch']) assert.equal(invoiceBlockerDestination({ id: 'bill-one', invoiceId: 'invoice-one', blocker: { code } }),
    '/pages/invoice-detail/index?invoiceId=invoice-one&action=' + code + '&billId=bill-one');
});

test('pending coverage is recipient and sender specific and never changes outstanding amounts', () => {
  const obligations = ['water', 'power'].map(billId => ({ billId, fromId: 'a', toId: 'b', remainingCents: 1000 }));
  const transfer = (id, allocations, other = {}) => ({ id, fromId: 'a', toId: 'b', status: 'pending', allocations, amountCents: allocations.reduce((sum, item) => sum + item.amountCents, 0), ...other });
  const first = transfer('first', [{ billId: 'water', amountCents: 1000 }]);
  assert.equal(pendingTransferSummary([first], ['a'], 'b', obligations).coversOutstanding, false);
  const sameBillAgain = transfer('duplicate', [{ billId: 'water', amountCents: 1000 }]);
  assert.equal(pendingTransferSummary([first, sameBillAgain], ['a'], 'b', obligations).coversOutstanding, false);
  const second = transfer('second', [{ billId: 'power', amountCents: 1000 }]);
  const result = pendingTransferSummary([first, second, transfer('other', [{ billId: 'power', amountCents: 5000 }], { fromId: 'c' })], ['a'], 'b', obligations);
  assert.equal(result.coversOutstanding, true); assert.equal(result.amountCents, 2000); assert.equal(result.items.length, 2);
  assert.equal(obligations.reduce((sum, item) => sum + item.remainingCents, 0), 2000);
  assert.equal(pendingTransferSummary([first, { ...second, status: 'confirmed' }], ['a'], 'b', obligations).coversOutstanding, false);
  assert.equal(pendingTransferSummary([first, second], ['a'], 'c', obligations).coversOutstanding, false);
  assert.equal(pendingTransferSummary([first, second], ['a'], 'b', []).coversOutstanding, false);
});
