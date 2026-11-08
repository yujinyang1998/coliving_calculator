import test from 'node:test';
import assert from 'node:assert/strict';
import { importedModel } from './helpers/billing-v3.js';
import { calculateOrdinaryBill, importedMoneyFingerprint } from '../packages/billing-v3/calculations.js';
import { importedFingerprint } from '../packages/calculation/imported-fingerprint.js';
import { shiftMonth } from '../packages/billing-v3/billing-month.js';

test('extracted fingerprint preserves saved historical invoice reviews including signed category values', () => {
  const model = importedModel();
  for (const invoice of model.invoices.filter(row => row.reviewed)) {
    assert.equal(importedMoneyFingerprint(model, invoice), invoice.reviewedFingerprint);
  }
  assert.equal(importedFingerprint({ home: '家 🏠', b: 2, a: 1 }), importedFingerprint({ a: 1, b: 2, home: '家 🏠' }));
  assert.notEqual(importedFingerprint({ a: '1' }), importedFingerprint({ a: 1 }));
});

test('shared month navigation preserves year boundaries and rejects dates beyond the supported range', () => {
  assert.equal(shiftMonth('2024-01', -1), '2023-12');
  assert.equal(shiftMonth('2024-12', 1), '2025-01');
  assert.throws(() => shiftMonth('2024-13', 1), /valid billing month/);
  assert.throws(() => shiftMonth('1900-01', -1), /valid billing month/);
  assert.throws(() => shiftMonth('2100-12', 1), /valid billing month/);
});

const presentDates = {
  '阿明': ['2028-02-28', '2028-03-01'],
  'Zoë': ['2028-02-28', '2028-02-29'],
  'β': ['2028-02-29', '2028-03-01'],
};

function ordinaryCalculation(mode, reversed) {
  const members = [{ id: '阿明', roomId: '共享🏠' }, { id: 'Zoë', roomId: '共享🏠' }, { id: 'β', roomId: 'Roomé' }];
  if (reversed) members.reverse();
  const bill = { id: '账单-α', category: 'water', amountCents: 1001, start: '2028-02-28', end: '2028-03-01',
    participantIds: members.map(member => member.id), attendanceMode: mode };
  const policy = { method: mode === 'dates' ? 'room-union-days' : 'room-max-days', roomSplits: { '共享🏠': { '阿明': 1, 'Zoë': 2 } } };
  const attendance = mode === 'dates'
    ? members.flatMap(member => ['2028-02-28', '2028-02-29', '2028-03-01'].map(date => ({ memberId: member.id,
      mode: 'calendar', date, present: presentDates[member.id].includes(date), status: 'confirmed' })))
    : members.map(member => ({ memberId: member.id, mode: 'count', sourceBillId: bill.id, start: bill.start,
      end: bill.end, days: { '阿明': 1, 'Zoë': 2, 'β': 3 }[member.id], status: 'confirmed' }));
  return { state: { household: { policies: { water: policy } }, members, attendance }, bill, policy };
}

// Fixed pre-refactor results: 1,001 cents across rooms with union weights 3:2,
// or manual maximum-day weights 2:3; the shared room uses named weights 1:2.
// These goldens retain remainder ties, original identifiers and array ordering.
for (const mode of ['dates', 'manual', 'count']) for (const reversed of [false, true]) {
  test(`ordinary ${mode} calculation preserves its complete output with ${reversed ? 'reversed' : 'original'} participant order`, () => {
    const { state, bill, policy } = ordinaryCalculation(mode, reversed), before = structuredClone({ state, bill });
    const dated = mode === 'dates';
    const rooms = dated ? [{ id: '共享🏠', amountCents: 601 }, { id: 'Roomé', amountCents: 400 }]
      : [{ id: '共享🏠', amountCents: 400 }, { id: 'Roomé', amountCents: 601 }];
    if (reversed) rooms.reverse();
    const expected = dated ? {
      id: '账单-α', category: 'water', currency: 'SGD', start: '2028-02-28', end: '2028-03-01', amountCents: 1001,
      method: 'room-union-days', denominator: 5, periodDays: 3,
      lines: [
        { memberId: 'Zoë', roomId: '共享🏠', eligibleDays: 2, weight: 3, splitWeight: 2, splitTotal: 3,
          exactCents: '2002/5', amountCents: 401, roundingAdjustmentCents: 1 },
        { memberId: 'β', roomId: 'Roomé', eligibleDays: 2, weight: 2, splitWeight: 1, splitTotal: 1,
          exactCents: '2002/5', amountCents: 400, roundingAdjustmentCents: 0 },
        { memberId: '阿明', roomId: '共享🏠', eligibleDays: 2, weight: 3, splitWeight: 1, splitTotal: 3,
          exactCents: '1001/5', amountCents: 200, roundingAdjustmentCents: 0 },
      ],
      shares: { 'Zoë': 401, 'β': 400, '阿明': 200 }, version: 'billing-v1', profile: 'presence-v1',
      rounding: 'member-largest-remainder-v1', rooms,
      members: [{ id: 'Zoë', amountCents: 401 }, { id: 'β', amountCents: 400 }, { id: '阿明', amountCents: 200 }],
    } : {
      amountCents: 1001, periodDays: 3, method: 'room-max-days', rounding: 'member-largest-remainder-v1',
      shares: reversed ? { 'β': 601, 'Zoë': 267, '阿明': 133 } : { 'Zoë': 267, '阿明': 133, 'β': 601 },
      version: 'manual-billing-v1', profile: 'manual-counts-v1', rooms,
      members: reversed ? [{ id: 'β', amountCents: 601 }, { id: 'Zoë', amountCents: 267 }, { id: '阿明', amountCents: 133 }]
        : [{ id: 'Zoë', amountCents: 267 }, { id: '阿明', amountCents: 133 }, { id: 'β', amountCents: 601 }],
      id: '账单-α',
    };
    Object.assign(expected, { billIds: ['账单-α'], billId: '账单-α', sourceInput: {
      bill: { ...bill, amount: '10.01', taxBasis: 'inclusive', attendanceMode: dated ? 'dates' : 'manual',
        attendance: dated ? { '阿明': 2, 'Zoë': 2, 'β': 2 } : { '阿明': 1, 'Zoë': 2, 'β': 3 },
        attendanceEntries: dated ? { '阿明': { status: 'submitted', presentDates: presentDates['阿明'] },
          'Zoë': { status: 'submitted', presentDates: presentDates['Zoë'] }, 'β': { status: 'submitted', presentDates: presentDates['β'] } } : {} },
      participants: state.members, policy,
    } });
    const actual = calculateOrdinaryBill(state, bill);
    assert.deepEqual(actual, expected);
    assert.deepEqual(Object.keys(actual.shares), Object.keys(expected.shares));
    assert.deepEqual(Object.keys(actual.sourceInput.bill.attendance), bill.participantIds);
    assert.deepEqual({ state, bill }, before, 'calculation does not mutate its input');
  });
}
