import test from 'node:test';
import assert from 'node:assert/strict';
import { eligibleDays, summarizeSettlement } from '../packages/calculation/settlement.js';

test('inclusive bill dates clip and merge stays without double counting', () => {
  assert.equal(eligibleDays('2026-09-15', '2026-10-14', [{ start: '2026-10-01', end: null }]), 14);
  assert.equal(eligibleDays('2024-02-28', '2024-03-01', [
    { start: '2024-02-01', end: '2024-02-29' }, { start: '2024-02-29', end: null },
  ]), 3);
  assert.equal(eligibleDays('2026-09-15', '2026-10-14', []), 0);
  assert.throws(() => eligibleDays('2026-02-30', '2026-03-01', []), /date/i);
  assert.throws(() => eligibleDays('2026-10-14', '2026-09-15', []), /range/i);
});

const sample = () => ({
  members: ['alice', 'bob', 'charlie'],
  bills: [
    { id: 'electricity', amountCents: 9000, shares: { alice: 3000, bob: 3000, charlie: 3000 } },
    { id: 'internet', amountCents: 3000, shares: { alice: 1000, bob: 1000, charlie: 1000 } },
  ],
  billPayments: [
    { id: 'p1', billId: 'electricity', payerId: 'alice', amountCents: 9000, paidOn: '2026-10-10' },
    { id: 'p2', billId: 'internet', payerId: 'bob', amountCents: 3000, paidOn: '2026-10-11' },
  ],
  reimbursements: [],
});

test('different bill payers create direct debts without self-debt or netting', () => {
  const result = summarizeSettlement(sample());
  assert.equal(result.obligations.length, 4);
  assert.deepEqual(result.members.map(m => [m.id, m.chargedCents, m.netReceivableCents]),
    [['alice', 4000, 5000], ['bob', 4000, -1000], ['charlie', 4000, -4000]]);
});

test('confirmed partial reimbursement reduces only the targeted debt; pending does not settle', () => {
  const input = sample();
  input.reimbursements = [
    { id: 'r1', fromId: 'charlie', toId: 'alice', amountCents: 1000, paidOn: '2026-10-12', status: 'confirmed', allocations: [{ billId: 'electricity', amountCents: 1000 }] },
    { id: 'r2', fromId: 'bob', toId: 'alice', amountCents: 3000, paidOn: '2026-10-12', status: 'pending', allocations: [{ billId: 'electricity', amountCents: 3000 }] },
  ];
  const before = structuredClone(input);
  const result = summarizeSettlement(input);
  assert.equal(result.obligations.find(o => o.fromId === 'charlie' && o.toId === 'alice').remainingCents, 2000);
  assert.equal(result.obligations.find(o => o.fromId === 'bob').remainingCents, 3000);
  assert.equal(result.members.find(m => m.id === 'charlie').sentCents, 1000);
  assert.deepEqual(input, before);
  input.reimbursements[0].amountCents = 4000;
  input.reimbursements[0].allocations[0].amountCents = 4000;
  assert.throws(() => summarizeSettlement(input), /exceeds/i);
});

test('unpaid bills are charges but not debts to an invented payer', () => {
  const input = sample(); input.billPayments = [];
  const result = summarizeSettlement(input);
  assert.equal(result.obligations.length, 0);
  assert.equal(result.members[0].unfundedCents, 4000);
});

test('rejects unreconciled shares, unknown members, duplicate payments and unsupported funding', () => {
  let input = sample(); input.bills[0].shares.alice = 2999;
  assert.throws(() => summarizeSettlement(input), /reconcile/i);
  input = sample(); input.billPayments[0].payerId = 'outsider';
  assert.throws(() => summarizeSettlement(input), /member/i);
  input = sample(); input.billPayments.push({ ...input.billPayments[0] });
  assert.throws(() => summarizeSettlement(input), /duplicate/i);
  input = sample(); input.billPayments[0].amountCents = 100;
  assert.throws(() => summarizeSettlement(input), /full payment/i);
});