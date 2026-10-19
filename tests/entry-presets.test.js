import test from 'node:test';
import assert from 'node:assert/strict';
import { createHouseholdDemo, execute, householdView, upgradeHouseholdState, invoiceEntryFingerprint, invoiceEntryPreset } from '../packages/application/household.js';
import { readSavedEnvelope, savedEnvelope } from '../apps/client/src/preview-repository.js';

const clone = value => structuredClone(value);
const run = (state, actor, type, fields = {}) => execute(state, actor, { householdId: state.id, expectedRevision: state.revision, type, ...fields });
const bill = (id, category = 'internet', amount = '30.00') => ({ id, category, amount, taxBasis: 'inclusive', start: '2028-02-01', end: '2028-02-29', participantIds: ['A', 'B', 'C', 'D'] });
function invoice(state = createHouseholdDemo()) {
  return run(state, 'A', 'createInvoice', { invoice: { id: 'february', billingMonth: '2028-02', bills: [bill('net'), { ...bill('water-new', 'water', '1.15'), taxBasis: 'exclusive' }],
    paid: false, entryPreset: { id: 'monthly-entry', rows: [{ id: 'net-slot', billId: 'net', fixedAmount: true }, { id: 'water-slot', billId: 'water-new', fixedAmount: false }] } } });
}
function repeat(state, patch = {}) {
  return { id: 'march', billingMonth: '2028-03', bills: [bill('next-net'), bill('next-water', 'water', '40.00')], paid: false,
    entryPreset: { id: 'monthly-entry', sourceInvoiceId: 'february', sourceFingerprint: invoiceEntryFingerprint(state, 'february'),
      rows: [{ id: 'net-slot', billId: 'next-net', fixedAmount: true }, { id: 'water-slot', billId: 'next-water', fixedAmount: false }] }, ...patch };
}

test('schema v3 gains only empty repeat preferences without changing financial records or command receipts', () => {
  let current = run(createHouseholdDemo(), 'A', 'finalize', { billId: 'water', commandId: 'final-original' });
  current = run(current, 'C', 'submitReimbursement', { id: 'original-transfer', commandId: 'original-transfer-command', toId: 'A', paidOn: '2026-02-02', allocations: [{ billId: 'water', amountCents: 300 }] });
  const old = clone(current); old.schemaVersion = 3; delete old.entryPresets;
  const before = clone(old), migrated = upgradeHouseholdState(old);
  assert.deepEqual(old, before);
  assert.deepEqual(migrated, { ...old, schemaVersion: 5, entryPresets: [] });
  assert.deepEqual(upgradeHouseholdState(migrated), migrated);
  assert.deepEqual(migrated.bills[0].snapshot, old.bills[0].snapshot);
  assert.deepEqual(migrated.billPayments, old.billPayments);
  assert.deepEqual(migrated.appliedCommands, old.appliedCommands);
});

test('invoice creation derives ordered repeat settings from its saved bills and exposes them only to owners', () => {
  const state = invoice(), preset = state.entryPresets[0];
  assert.equal(state.schemaVersion, 5); assert.equal(state.revision, 1);
  assert.deepEqual(state.invoices[0], { id: 'february', billIds: ['net', 'water-new'], entryPresetId: 'monthly-entry', entryPresetRowIds: ['net-slot', 'water-slot'] });
  assert.equal(preset.version, 1); assert.equal(preset.sourceInvoiceId, 'february'); assert.equal(preset.lastInvoiceId, 'february');
  assert.deepEqual(preset.roster, state.residents.map(({ id, roomId }) => ({ id, roomId })));
  assert.deepEqual(preset.rows.map(row => [row.id, row.sourceBillId, row.originBillId, row.fixedAmount, row.amount, row.taxBasis]),
    [['net-slot', 'net', 'net', true, '30.00', 'inclusive'], ['water-slot', 'water-new', 'water-new', false, '1.15', 'exclusive']]);
  assert.deepEqual(householdView(state, 'A').entryPresets, state.entryPresets);
  const resident = householdView(state, 'C');
  assert.deepEqual(resident.entryPresets, []);
  assert.equal(Object.hasOwn(resident.invoices.find(row => row.id === 'february'), 'entryPresetId'), false);
  assert.deepEqual(upgradeHouseholdState(readSavedEnvelope(savedEnvelope(state))), state);
});

test('repeating updates stable preset rows while preserving originals, snapshots and payment identities', () => {
  let state = invoice();
  state = run(state, 'A', 'finalizeBills', { billIds: ['net'] });
  state = run(state, 'B', 'recordInvoicePayment', { invoiceId: 'february', billIds: ['net'], expectedTotalCents: 3000, paidOn: '2028-03-01' });
  const before = clone(state);
  state = run(state, 'A', 'createInvoice', { invoice: repeat(state) });
  const preset = state.entryPresets[0];
  assert.equal(state.entryPresets.length, 1); assert.equal(preset.sourceInvoiceId, 'february'); assert.equal(preset.lastInvoiceId, 'march');
  assert.deepEqual(preset.rows.map(row => [row.id, row.originBillId, row.sourceBillId, row.amount]), [['net-slot', 'net', 'next-net', '30.00'], ['water-slot', 'water-new', 'next-water', '40.00']]);
  assert.deepEqual(state.bills.slice(0, before.bills.length), before.bills); assert.deepEqual(state.billPayments, before.billPayments);
  assert.deepEqual(state.bills.at(-1).attendanceEntries.C, { status: 'missing', presentDates: [] });
  assert.equal(state.bills.at(-1).status, 'draft'); assert.equal(state.bills.at(-1).payerId, null);
  assert.equal(invoiceEntryPreset(state, 'february').id, invoiceEntryPreset(state, 'march').id);
  assert.deepEqual(upgradeHouseholdState(state), state);
});

test('legacy standalone repeats link original identities without assigning fixed defaults to other bills', () => {
  const old = createHouseholdDemo(), original = clone(old.bills[0]);
  const state = run(old, 'A', 'createInvoice', { invoice: { id: 'water-march', billingMonth: '2028-03', paid: false, bills: [bill('new-water', 'water')],
    entryPreset: { id: 'legacy-preset', sourceInvoiceId: 'water', sourceFingerprint: invoiceEntryFingerprint(householdView(old, 'A'), 'water'),
      rows: [{ id: 'legacy-water-slot', billId: 'new-water', sourceBillId: 'water', fixedAmount: false }] } } });
  assert.deepEqual(state.bills[0], original); assert.equal(state.invoices.length, 1);
  assert.equal(state.entryPresets[0].sourceInvoiceId, 'water'); assert.equal(state.entryPresets[0].rows[0].originBillId, 'water');
  assert.equal(invoiceEntryPreset(state, 'water').id, 'legacy-preset');
  assert.deepEqual(upgradeHouseholdState(state), state);
});

test('latest draft corrections update reusable values while older bill edits cannot roll preferences back', () => {
  let state = invoice();
  state = run(state, 'B', 'editBill', { billId: 'net', patch: { amount: '42.00', taxBasis: 'exclusive', participantIds: ['A', 'B'] } });
  assert.deepEqual([state.entryPresets[0].rows[0].amount, state.entryPresets[0].rows[0].taxBasis, state.entryPresets[0].rows[0].participantIds], ['42.00', 'exclusive', ['A', 'B']]);
  assert.equal(state.entryPresets[0].rows[0].fixedAmount, true);
  state = run(state, 'A', 'createInvoice', { invoice: repeat(state) });
  const preset = clone(state.entryPresets[0]);
  state = run(state, 'A', 'editBill', { billId: 'net', patch: { amount: '28.00' } });
  assert.deepEqual(state.entryPresets[0], preset);
  assert.deepEqual(upgradeHouseholdState(state), state);
});

test('source fingerprints match owner projections and require review after settings, roster or preset changes', () => {
  const state = invoice(), fields = repeat(state);
  assert.equal(invoiceEntryFingerprint(state, 'february'), invoiceEntryFingerprint(householdView(state, 'A'), 'february'));
  const changedAmount = run(state, 'A', 'editBill', { billId: 'water-new', patch: { amount: '35.00' } });
  const changedRoster = run(state, 'A', 'addResident', { id: 'E', name: 'Emery', roomId: 'new-room' });
  const changedPreset = run(state, 'A', 'createInvoice', { invoice: repeat(state) });
  for (const changed of [changedAmount, changedRoster, changedPreset]) {
    const before = clone(changed), freshIds = clone(fields); freshIds.id = 'later-invoice'; freshIds.bills = [bill('later-net'), bill('later-water', 'water')];
    freshIds.entryPreset.rows.forEach((row, index) => { row.billId = freshIds.bills[index].id; });
    assert.throws(() => run(changed, 'A', 'createInvoice', { invoice: freshIds }), /Repeat source changed/);
    assert.deepEqual(changed, before);
  }
});

test('preset and invoice changes roll back together on invalid inputs and keep stable retry identities', () => {
  const state = invoice(), fields = repeat(state), before = clone(state);
  const invalid = clone(fields); invalid.entryPreset.rows[1].billId = 'wrong-child';
  assert.throws(() => run(state, 'A', 'createInvoice', { invoice: invalid }), /Invalid invoice repeat settings/);
  const invalidBill = clone(fields); invalidBill.bills[1].amount = '-5.00';
  assert.throws(() => run(state, 'A', 'createInvoice', { invoice: invalidBill }));
  assert.deepEqual(state, before);
  const command = { householdId: state.id, expectedRevision: state.revision, commandId: 'repeat-once', type: 'createInvoice', invoice: fields };
  const saved = execute(state, 'A', command);
  assert.deepEqual(execute(saved, 'A', command), saved);
  assert.deepEqual(execute(saved, 'A', { ...command, expectedRevision: -1 }), saved);
  assert.throws(() => execute(saved, 'A', { ...command, invoice: { ...fields, paid: true, paidOn: '2028-03-01' } }), /reused/);
  assert.equal(saved.invoices.length, 2); assert.equal(saved.entryPresets.length, 1);
});

test('only owners may save presets and source/row identities cannot overwrite another invoice family', () => {
  const state = invoice(), fields = repeat(state);
  assert.throws(() => run(state, 'C', 'createInvoice', { invoice: fields }), /owners only/);
  assert.throws(() => execute(state, 'A', { householdId: 'different', expectedRevision: state.revision, type: 'createInvoice', invoice: fields }), /household mismatch/);
  assert.throws(() => execute(state, 'A', { householdId: state.id, expectedRevision: 0, type: 'createInvoice', invoice: fields }), /Conflict/);
  const foreign = clone(fields); foreign.entryPreset.id = 'unrelated-preset';
  assert.throws(() => run(state, 'A', 'createInvoice', { invoice: foreign }), /different invoice/);
  const missingSource = clone(fields); delete missingSource.entryPreset.sourceInvoiceId; delete missingSource.entryPreset.sourceFingerprint;
  assert.throws(() => run(state, 'A', 'createInvoice', { invoice: missingSource }), /Choose the source/);
  const foreignRows = clone(fields); foreignRows.entryPreset.id = 'new-family'; delete foreignRows.entryPreset.sourceInvoiceId; delete foreignRows.entryPreset.sourceFingerprint;
  assert.throws(() => run(state, 'A', 'createInvoice', { invoice: foreignRows }), /different preset/);
});

test('malformed presets and links fail hydration without silently discarding saved records', () => {
  const original = invoice();
  for (const mutate of [
    state => { delete state.entryPresets; }, state => { state.entryPresets[0].version = 8; },
    state => { state.entryPresets[0].lastInvoiceId = 'water'; }, state => { state.entryPresets[0].rows[0].fixedAmount = 'yes'; },
    state => { state.entryPresets[0].rows[0].participantIds = ['unknown']; }, state => { state.entryPresets[0].rows[0].amount = '-1'; },
    state => { state.entryPresets[0].rows[0].originBillId = 'unknown'; }, state => { state.entryPresets[0].rows[1].sourceBillId = 'net'; },
    state => { state.entryPresets[0].roster = []; }, state => { state.invoices[0].entryPresetRowIds = ['net-slot']; },
    state => { state.invoices[0].entryPresetId = 'unknown'; }, state => { state.entryPresets[0].sourceInvoiceId = 'net'; },
  ]) {
    const changed = clone(original); mutate(changed); const before = clone(changed);
    assert.throws(() => upgradeHouseholdState(changed)); assert.deepEqual(changed, before);
  }
});
