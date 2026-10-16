import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadPrivateHousehold, loadPrivateWorkbook, localWorkbookPlugin } from '../tools/verification/local-workbook.js';
import { createWorkbookHousehold, projectWorkbookDataset } from '../packages/application/workbook-history.js';

// Optional private integration: all names, amounts and labels are loaded locally.
// Test source and diagnostic messages contain no tenant details or financial values.
const data = loadPrivateHousehold();
const source = loadPrivateWorkbook({ named: true });
const configuration = JSON.parse(readFileSync(new URL('../.private/verification/household-profile.json', import.meta.url), 'utf8'));
const same = (actual, expected, message) => assert.ok(JSON.stringify(actual) === JSON.stringify(expected), message);

test('private history covers all nineteen source periods, corrected inputs and exact boundaries', () => {
  assert.equal(data.periods.length, 19);
  assert.equal(data.periods[0].periodStart, '2025-01-14');
  const rollover = data.periods.find(period => period.sheet === 13);
  assert.equal(rollover.periodStart, '2025-12-16');
  assert.equal(rollover.periodEnd, '2026-01-15');
  assert.equal(data.periods.at(-1).periodEnd, '2026-08-15');
  for (const period of data.periods) {
    const row = source.rows.find(item => item.sheet === period.sheet);
    same(period.label, row.label, 'Statement labels must equal the private source');
    same(period.changes, row.corrected.changes, 'Corrections must retain provenance');
    for (const bill of period.bills) {
      same(bill.amount, row.corrected.input.bills[bill.category].amount, 'Corrected category input must equal audited source');
      same(bill.multiplier, row.corrected.input.bills[bill.category].multiplier, 'Corrected multiplier must equal audited source');
      assert.ok(Math.abs(bill.amountValue - Number(bill.amount) * Number(bill.multiplier)) < 1e-8, 'Scaled category arithmetic differs');
      const original = period.original.bills.find(item => item.category === bill.category);
      same(original.amount, row.input.bills[bill.category].amount, 'Original amount must remain available');
      same(original.multiplier, row.input.bills[bill.category].multiplier, 'Original multiplier must remain available');
    }
    for (const person of period.roster) {
      const named = row.roster.find(item => item.slot === person.slot);
      const count = row.corrected.input.rooms.flatMap(room => room.residents).find(item => item.id === person.slot);
      same(person.name, named.name, 'Period identity must equal source label');
      same(person.roomName, named.room, 'Room label must equal source');
      assert.ok(person.days === Number(count.days), 'Attendance must equal corrected count');
    }
    assert.ok(Math.abs(period.rooms.reduce((total, room) => total + room.totalValue, 0) - period.allocatedTotalValue) < 1e-8, 'Room allocations must reconcile');
    assert.ok(Math.abs(period.allocatedTotalValue + period.reconciliation.adjustments.reduce((total, item) => total + item.value, 0) - period.totalValue) < 1e-8, 'Invoice reconciliation must reconcile');
    assert.ok(period.rooms.some(room => room.residentIds.length === 2), 'Shared-room allocation must remain combined');
  }
  assert.ok(data.periods.some(period => period.bills.some(bill => bill.amountValue < 0)), 'Signed credit must remain visible');
  assert.ok(data.periods.some(period => period.reconciliation.adjustments.some(item => item.value !== 0 && item.allocated === false)), 'Residual must remain unallocated');
});

test('private configured owner and roster transition are preserved without row-position ownership', () => {
  const state = createWorkbookHousehold(data.profile);
  const owner = data.profile.accounts.find(account => account.id === data.profile.primaryOwnerId);
  same(owner.name, configuration.primaryOwnerName, 'Owner must equal explicit private configuration');
  assert.equal(state.members.filter(member => member.role === 'owner').length, 1);
  assert.equal(state.members.length, 4);
  const early = data.periods[0].roster.find(person => person.slot === 'p5');
  const replacement = data.periods.find(period => period.sheet === 13).roster.find(person => person.slot === 'p5');
  assert.ok(early.id !== replacement.id, 'Replacing an occupant must not reuse the former identity');
  assert.ok(!state.residents.some(person => person.id === early.id), 'Former occupant must not gain current membership');
  assert.ok(state.residents.some(person => person.id === replacement.id), 'Current occupant must have membership');
  assert.deepEqual(state.bills, []); assert.deepEqual(state.billPayments, []); assert.deepEqual(state.reimbursements, []);
  for (const member of state.members.filter(member => member.role === 'resident')) {
    const visible = projectWorkbookDataset(data, member.id, state);
    for (const period of visible.periods) {
      assert.ok(period.roster.every(person => !Object.hasOwn(person, 'days') || person.id === member.id), 'Other resident counts must remain hidden');
      assert.equal(period.original, undefined); assert.equal(period.changes, undefined); assert.equal(period.warnings, undefined);
      same(period.rooms, data.periods.find(item => item.id === period.id).rooms, 'Every resident must see all room charges');
    }
  }
});

test('private history route is local-only, no-store, and absent from the production plugin lifecycle', () => {
  const plugin = localWorkbookPlugin(), handlers = new Map();
  assert.equal(plugin.apply, 'serve');
  plugin.configureServer({ middlewares: { use(path, handler) { if (typeof path === 'string') handlers.set(path, handler); } } });
  const handler = handlers.get('/__local/household-history');
  assert.ok(handler);
  function request(host, address, verification) {
    const headers = {}, response = { statusCode: 200, setHeader(name, value) { headers[name] = value; }, end(body) { this.body = body; } };
    handler({ method: 'GET', headers: { host, 'x-local-verification': verification }, socket: { remoteAddress: address } }, response);
    return { ...response, headers };
  }
  assert.equal(request('example.com:5173', '127.0.0.1', '1').statusCode, 403);
  assert.equal(request('127.0.0.1:5173', '127.0.0.1', undefined).statusCode, 403);
  const response = request('127.0.0.1:5173', '127.0.0.1', '1');
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['Cache-Control'], 'no-store');
  assert.equal(JSON.parse(response.body).periods.length, 19);
});
