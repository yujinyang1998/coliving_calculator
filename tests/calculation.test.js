import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateExcelCompatible as calculate } from '../packages/calculation/index.js';
import { example } from './fixtures/excel-example.js';

test('matches independently hand-calculated room totals and preserves combined room', () => {
  // Room weights 20/10/0; person-days 30/10/0; refuse 3 each;
  // internet 10/5/5. Room sums: 60+30+6+3+10, 30+10+2+3+5, 0+0+0+3+5.
  const result = calculate(example);
  assert.deepEqual(result.rooms.map(r => r.total.value), [109, 50, 8]);
  assert.equal(result.total.exact, '167/1');
  assert.equal(result.personDays, 40);
  assert.equal(result.roomDays, 30);
  assert.equal(result.rooms[0].electricity.value, 60);
  assert.equal(result.rooms[0].residentCount, 2);
});

test('explicit multipliers retain sub-cent precision, with no automatic GST policy', () => {
  const input = structuredClone(example);
  input.bills.water = { amount: '1.01', multiplier: '1.09' };
  assert.equal(calculate(input).bills.water.exact, '11009/10000');
});

test('room-day MAX differs from adding shared-room residents; unequal stays preserved', () => {
  assert.equal(calculate(example).rooms[0].electricity.exact, '60/1');
});

test('equal charges still apply to a zero-attendance resident', () => {
  const room = calculate(example).rooms[2];
  assert.equal(room.refuse.value, 3);
  assert.equal(room.internet.value, 5);
});

test('order and proportional day scaling do not change room allocations', () => {
  for (let factor = 1; factor <= 10; factor++) {
    const input = structuredClone(example);
    input.rooms.reverse();
    for (const r of input.rooms) {
      r.residents.reverse();
      r.residents.forEach(p => { p.days *= factor; });
    }
    const actual = Object.fromEntries(calculate(input).rooms.map(r => [r.id, r.total.exact]));
    assert.deepEqual(actual, { master: '109/1', 'room-b': '50/1', 'room-c': '8/1' });
  }
});

test('fractional allocations reconcile exactly, without per-room payable rounding', () => {
  const input = structuredClone(example);
  input.rooms = ['a', 'b', 'c'].map(id => ({ id, residents: [{ id, days: 1 }] }));
  for (const key of Object.keys(input.bills)) input.bills[key].amount = '0';
  input.bills.electricity.amount = '0.01';
  const result = calculate(input);
  assert.equal(result.rooms[0].total.exact, '1/300');
  assert.equal(result.total.exact, '1/100');
  assert.equal(result.total.display, '0.01');
  assert.equal(result.rooms[0].total.display, '0.00');
  assert.ok(result.warnings.length);
});

test('inputs are not mutated and repeats are identical', () => {
  const before = structuredClone(example);
  assert.deepEqual(calculate(example), calculate(example));
  assert.deepEqual(example, before);
});

test('rejects invalid and unbounded input rather than manufacturing allocations', () => {
  const cases = [
    input => { input.rooms = []; },
    input => { input.rooms[0].residents = []; },
    input => { input.rooms[0].residents[0].days = -1; },
    input => { input.rooms[0].residents[0].days = 1.5; },
    input => { input.rooms[0].residents[0].days = 400; },
    input => { input.rooms[0].residents[0].days = NaN; },
    input => { input.rooms[1].id = 'master'; },
    input => { input.rooms[1].residents[0].id = 'a'; },
    input => { input.bills.water.amount = 'Infinity'; },
    input => { input.bills.water.amount = '1e3'; },
    input => { input.bills.water.amount = '1000001'; },
    input => { input.bills.water.multiplier = '11'; },
    input => { delete input.bills.water; },
    input => { input.rooms.forEach(r => r.residents.forEach(p => { p.days = 0; })); },
  ];
  for (const mutate of cases) {
    const input = structuredClone(example);
    mutate(input);
    assert.throws(() => calculate(input), /Invalid|zero/i);
  }
});

test('preserves bill credits found in the workbook and rounds signed display symmetrically', () => {
  const input = structuredClone(example);
  input.bills.gas.amount = '-2.23';
  input.bills.gas.multiplier = '1.09';
  const result = calculate(input);
  assert.equal(result.bills.gas.exact, '-24307/10000');
  assert.equal(result.bills.gas.display, '-2.43');
  assert.equal(result.rooms[0].gas.exact, '-72921/40000');
  input.bills.gas.multiplier = '-1';
  assert.throws(() => calculate(input), /Invalid/);
});