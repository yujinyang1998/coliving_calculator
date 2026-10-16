import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateBilling } from '../packages/calculation/billing.js';
import { summarizeSettlement } from '../packages/calculation/settlement.js';

const stay = (start, end) => ({ start: `2026-01-${start}`, end: `2026-01-${end}` });
function sample() {
  return {
    profile: 'presence-v1', currency: 'SGD', rounding: 'member-largest-remainder-v1',
    members: [
      { id: 'a', roomId: 'shared', stays: [stay('01', '10')] },
      { id: 'b', roomId: 'shared', stays: [stay('06', '10')] },
      { id: 'c', roomId: 'single', stays: [stay('01', '05')] },
    ],
    bills: [{ id: 'water', category: 'water', currency: 'SGD', amountCents: 1001,
      start: '2026-01-01', end: '2026-01-10', participantIds: ['a', 'b', 'c'] }],
  };
}

test('presence charges reconcile with explainable exact quotas and settlement', () => {
  const input = sample(), before = structuredClone(input);
  const result = calculateBilling(input);
  assert.deepEqual(result.bills[0].shares, { a: 501, b: 250, c: 250 });
  assert.equal(result.bills[0].lines[0].exactCents, '1001/2');
  assert.equal(result.bills[0].lines[0].roundingAdjustmentCents, 1);
  assert.deepEqual(result.rooms, [{ id: 'shared', amountCents: 751 }, { id: 'single', amountCents: 250 }]);
  assert.equal(result.totalCents, 1001);
  const settlement = summarizeSettlement({ members: input.members.map(m => m.id), bills: result.bills,
    billPayments: [{ id: 'p', billId: 'water', payerId: 'a', paidOn: '2026-01-12', amountCents: 1001 }], reimbursements: [] });
  assert.equal(settlement.members[0].receivableCents, 500);
  assert.deepEqual(input, before);
  assert.doesNotThrow(() => JSON.stringify(result));
});

test('each bill clips and merges presence independently, including leap day and ongoing stays', () => {
  const input = sample();
  input.members[0].stays.push(stay('03', '08'));
  input.bills.push({ ...input.bills[0], id: 'later', start: '2026-01-06', amountCents: 100 });
  const result = calculateBilling(input);
  assert.deepEqual(result.bills.find(b => b.id === 'later').shares, { a: 50, b: 50, c: 0 });
  assert.equal(result.bills.find(b => b.id === 'water').lines[0].eligibleDays, 10);
  input.members = [{ id: 'a', roomId: 'r', stays: [{ start: '2024-02-28', end: null }] }];
  input.bills = [{ ...input.bills[0], start: '2024-02-28', end: '2024-03-01', participantIds: ['a'] }];
  assert.equal(calculateBilling(input).bills[0].lines[0].eligibleDays, 3);
});

test('room MAX and actual date union are distinct explicit methods; room split is required', () => {
  const input = sample();
  input.members[0].stays = [stay('01', '05')];
  Object.assign(input.bills[0], { category: 'electricity', amountCents: 1200 });
  assert.throws(() => calculateBilling(input), /split/i);
  input.bills[0].roomSplits = { shared: { a: 1, b: 1 } };
  let bill = calculateBilling(input).bills[0];
  assert.equal(bill.method, 'room-max-days');
  assert.deepEqual(bill.shares, { a: 300, b: 300, c: 600 });
  input.bills[0].method = 'room-union-days';
  bill = calculateBilling(input).bills[0];
  assert.deepEqual(bill.shares, { a: 400, b: 400, c: 400 });
  assert.equal(bill.denominator, 15);
});

test('fixed charges include explicitly selected zero-presence participants', () => {
  const input = sample();
  input.members.forEach(m => { m.stays = []; });
  Object.assign(input.bills[0], { category: 'internet', amountCents: 100 });
  assert.deepEqual(calculateBilling(input).bills[0].shares, { a: 34, b: 33, c: 33 });
  Object.assign(input.bills[0], { category: 'refuse', amountCents: 120, roomSplits: { shared: { a: 1, b: 2 } } });
  assert.deepEqual(calculateBilling(input).bills[0].shares, { a: 20, b: 40, c: 60 });
  input.bills[0].participantIds = ['c'];
  delete input.bills[0].roomSplits;
  assert.deepEqual(calculateBilling(input).bills[0].shares, { c: 120 });
});

test('ordering, split-weight scaling, and cent conservation hold across small amounts', () => {
  for (let amountCents = 0; amountCents < 100; amountCents++) {
    const input = sample();
    Object.assign(input.bills[0], { category: 'electricity', amountCents, roomSplits: { shared: { a: 1, b: 2 } } });
    const before = calculateBilling(input);
    input.members.reverse(); input.bills[0].participantIds.reverse();
    input.bills[0].roomSplits.shared = { b: 14, a: 7 };
    const after = calculateBilling(input);
    assert.deepEqual(after.bills[0].shares, before.bills[0].shares);
    assert.equal(after.members.reduce((sum, m) => sum + m.amountCents, 0), amountCents);
    assert.equal(after.rooms.reduce((sum, r) => sum + r.amountCents, 0), amountCents);
  }
});

test('rejects ambiguous policies, invalid data, unsupported credits and currency mixing', () => {
  const mutations = [
    x => { delete x.rounding; },
    x => { x.profile = 'tenancy-v1'; },
    x => { x.bills[0].method = 'mystery'; },
    x => { x.bills[0].category = 'unknown'; },
    x => { x.currency = 'JPY'; },
    x => { x.bills[0].currency = 'USD'; },
    x => { x.bills[0].amountCents = -1; },
    x => { x.bills[0].amountCents = 0.5; },
    x => { x.bills[0].amountCents = 100000001; },
    x => { x.bills[0].start = '2026-02-30'; },
    x => { x.bills[0].end = '2025-12-31'; },
    x => { x.bills[0].participantIds = []; },
    x => { x.bills[0].participantIds = ['outsider']; },
    x => { x.bills[0].participantIds = ['a', 'a']; },
    x => { x.members.push(x.members[0]); },
    x => { x.bills.push(x.bills[0]); },
    x => { x.members[0].stays = [null]; },
    x => { x.members[0].stays = [stay('10', '01')]; },
    x => { x.members.forEach(m => { m.stays = []; }); },
    x => { x.bills[0].multiplier = '1.09'; },
  ];
  for (const mutate of mutations) {
    const input = sample(); mutate(input);
    assert.throws(() => calculateBilling(input), /Invalid|Unsupported|Unknown|duplicate|Zero/i);
  }
  for (const split of [{ a: 0, b: 0 }, { a: 1 }, { a: 1, b: -1 }, { a: 1, b: 1, outsider: 1 }]) {
    const input = sample();
    Object.assign(input.bills[0], { category: 'electricity', roomSplits: { shared: split } });
    assert.throws(() => calculateBilling(input), /split/i);
  }
});