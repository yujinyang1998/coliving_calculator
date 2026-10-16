import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkbookDataset, createWorkbookHousehold, projectWorkbookDataset, assertWorkbookDataset } from '../packages/application/workbook-history.js';
import { householdView, execute } from '../packages/application/household.js';
import { localWorkbookPlugin } from '../tools/verification/local-workbook.js';

const sourceHash = 'a'.repeat(64);
const roster = ['Resident One', 'Resident Two', 'Owner Three', 'Former Four'];
function row(sheet, label, names = roster, options = {}) {
  const input = { rooms: [[2, 3], [4], [5]].map((slots, index) => ({ id: `room-${index}`, residents: slots.map(slot => ({ id: `p${slot}`, days: String([20, 10, 20, 20][slot - 2]) })) })),
    bills: { electricity: { amount: '60', multiplier: '1.09' }, water: { amount: '30', multiplier: '1.09' },
      gas: { amount: '0', multiplier: '1.09' }, refuse: { amount: '9', multiplier: '1.09' }, internet: { amount: '40', multiplier: '1' } } };
  const corrected = structuredClone(input);
  corrected.bills.gas.amount = '-10';
  return { sheet, label, input, roster: names.map((name, index) => ({ slot: `p${index + 2}`, name, room: ['Shared Suite', 'Shared Suite', 'Room Two', 'Room Three'][index] })),
    corrected: { input: corrected, invoices: [{ categories: ['electricity'], amountCents: 6541, start: '2025-01-12', end: '2025-02-11' }],
      warnings: ['A private attendance count needs context'], changes: [{ cell: 'F9', field: 'value', before: '0', after: '-10', reason: 'Credit from verified invoice' }], ...options } };
}
function dataset() {
  return createWorkbookDataset({ sourceHash, primaryOwnerName: 'Owner Three', rows: [row(1, 'Template'), row(2, '14Jan-15Feb'),
    row(3, '16Dec-15Jan', ['Resident One', 'Resident Two', 'Owner Three', 'Current Five']),
    row(4, '16Jan-15Feb', ['Resident Two', 'Resident One', 'Owner Three', 'Current Five'])] });
}
test('history excludes template, preserves exact statement chronology and distinguishes provider evidence', () => {
  const data = dataset();
  assert.equal(data.periods.length, 3);
  assert.equal(data.periods[0].periodStart, '2025-01-14');
  assert.equal(data.periods[0].periodEnd, '2025-02-15');
  assert.equal(data.periods[0].periodDays, 33);
  assert.equal(data.periods[1].periodEnd, '2026-01-15');
  assert.equal(data.periods[2].periodStart, '2026-01-16');
  assert.deepEqual(data.periods[0].bills[0].providerPeriod, { start: '2025-01-12', end: '2025-02-11' });
  assert.equal(data.periods[0].bills[1].providerPeriod, undefined);
});
test('resident identities survive row changes and former occupants do not inherit new accounts', () => {
  const data = dataset(), first = data.periods[0], last = data.periods.at(-1);
  const find = (period, name) => period.roster.find(person => person.name === name);
  assert.equal(find(first, 'Resident One').id, find(last, 'Resident One').id);
  assert.notEqual(find(first, 'Resident One').slot, find(last, 'Resident One').slot);
  assert.notEqual(find(first, 'Former Four').id, find(last, 'Current Five').id);
  assert.equal(data.profile.accounts.some(account => account.name === 'Former Four'), false);
  assert.equal(data.profile.primaryOwnerId, find(last, 'Owner Three').id);
  assert.deepEqual(data.profile.accounts.filter(account => account.role === 'owner').map(account => account.name), ['Owner Three']);
});
test('corrected credits, exact room calculations and unallocated invoice difference remain distinct', () => {
  const period = dataset().periods[0];
  assert.equal(period.bills.find(bill => bill.category === 'gas').amountExact, '-109/10');
  assert.equal(period.bills.find(bill => bill.category === 'gas').amountDisplay, '-10.90');
  assert.equal(period.original.bills.find(bill => bill.category === 'gas').amountDisplay, '0.00');
  assert.equal(period.allocatedTotalExact, '13701/100');
  assert.equal(period.totalExact, '6851/50');
  assert.equal(period.totalDisplay, '137.02');
  assert.equal(period.original.totalDisplay, '147.91');
  assert.equal(period.reconciliation.adjustments[0].exact, '1/100');
  assert.equal(period.reconciliation.adjustments[0].allocated, false);
  assert.equal(period.rooms[0].residentIds.length, 2);
  assert.equal(period.rooms[0].categoryExact.electricity, '109/5');
  assert.equal(period.roster.some(person => 'share' in person || 'presentDates' in person), false);
  assert.ok(Math.abs(period.rooms.reduce((sum, room) => sum + room.totalValue, 0) - period.allocatedTotalValue) < 1e-10);
});
test('current household starts empty, with one explicit owner and missing shared-room weights', () => {
  const data = dataset(), state = createWorkbookHousehold(data.profile);
  assert.equal(state.primaryOwnerId, data.profile.primaryOwnerId);
  assert.equal(state.members.filter(member => member.role === 'owner').length, 1);
  assert.deepEqual(state.bills, []); assert.deepEqual(state.billPayments, []); assert.deepEqual(state.reimbursements, []);
  assert.deepEqual(state.policies.electricity.roomSplits, {});
  assert.deepEqual(state.roomNames, data.profile.roomNames);
  assert.deepEqual(householdView(state, state.primaryOwnerId).settlement.obligations, []);
  const next = execute(state, state.primaryOwnerId, { type: 'addBill', expectedRevision: 0, householdId: state.id,
    bill: { id: 'new-refuse', category: 'refuse', billingMonth: '2026-01', amount: '12.00', taxBasis: 'inclusive', start: '2026-01-01', end: '2026-01-31', participantIds: state.residents.map(person => person.id), paid: false } });
  assert.equal(householdView(next, state.primaryOwnerId).bills[0].canFinalize, false);
  assert.match(householdView(next, state.primaryOwnerId).bills[0].error, /weights/i);
});
test('resident projection keeps every room charge but only their own day counts', () => {
  const data = dataset(), before = JSON.stringify(data), state = createWorkbookHousehold(data.profile);
  const actor = state.residents.find(person => person.name === 'Resident One').accountId;
  const projected = projectWorkbookDataset(data, actor, state);
  assert.equal(projected.periods[0].roster.find(person => person.accountId === actor), undefined);
  assert.equal(projected.periods[0].roster.find(person => person.id === actor).days, 20);
  assert.equal(projected.periods[0].roster.filter(person => Object.hasOwn(person, 'days')).length, 1);
  assert.equal(projected.periods[0].original, undefined);
  assert.equal(projected.periods[0].changes, undefined);
  assert.equal(projected.periods[0].warnings, undefined);
  assert.deepEqual(projected.periods[0].rooms, data.periods[0].rooms);
  assert.deepEqual(projectWorkbookDataset(data, state.primaryOwnerId, state), data);
  assert.equal(JSON.stringify(data), before);
  assert.throws(() => projectWorkbookDataset(data, 'outsider', state), /Forbidden/);
  assert.throws(() => projectWorkbookDataset(data, actor, { ...state, id: 'other' }), /mismatch/);
});
test('ambiguous owners, duplicate residents, stale period evidence and invalid payloads fail visibly', () => {
  assert.throws(() => createWorkbookDataset({ sourceHash, primaryOwnerName: 'Missing Owner', rows: [row(2, '14Jan-15Feb')] }), /owner/);
  assert.throws(() => createWorkbookDataset({ sourceHash, primaryOwnerName: 'Owner Three', rows: [row(2, '14Jan-15Feb', ['Resident One', 'Resident One', 'Owner Three', 'Former Four'])] }), /duplicate/);
  assert.throws(() => createWorkbookDataset({ sourceHash, primaryOwnerName: 'Owner Three', rows: [row(2, '14Jan-15Feb', roster, { periodDays: 32 })] }), /period differs/);
  assert.throws(() => createWorkbookDataset({ sourceHash, primaryOwnerName: 'Owner Three', rows: [row(2, '30Feb-15Mar')] }), /dates/);
  assert.throws(() => assertWorkbookDataset({ version: 5 }), /unsupported/);
});

test('private history route distinguishes stale and unavailable sources without exposing diagnostics', () => {
  for (const code of ['STALE_SOURCE', 'ENOENT']) {
    const handlers = new Map();
    localWorkbookPlugin({ loadHousehold() { throw Object.assign(new Error('Private source path and contents'), { code }); } })
      .configureServer({ middlewares: { use(path, handler) { if (typeof path === 'string') handlers.set(path, handler); } } });
    assert.equal(handlers.has('/__local/demo-accounts'), false);
    assert.ok(handlers.has('/__local/workbook'));
    const response = { statusCode: 200, setHeader() {}, end(value) { this.body = value; } };
    handlers.get('/__local/household-history')({ method: 'GET', headers: { host: '127.0.0.1:5173', 'x-local-verification': '1' }, socket: { remoteAddress: '127.0.0.1' } }, response);
    assert.equal(response.statusCode, code === 'STALE_SOURCE' ? 409 : 503);
    assert.match(response.body, code === 'STALE_SOURCE' ? /stale.*Refresh/ : /unavailable.*Restore/);
    assert.equal(response.body.includes('Private source path and contents'), false);
  }
});
