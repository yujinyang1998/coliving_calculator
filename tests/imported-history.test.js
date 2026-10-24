import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkbookDataset, createWorkbookHousehold, projectWorkbookDataset } from '../packages/application/workbook-history.js';
import { execute, householdView, upgradeHouseholdState, createHouseholdDemo, workbookImportPayload, importedSettlement, importedFingerprint } from '../packages/application/household.js';
import { createExactValueCache } from '../packages/application/exact-value-cache.js';

const clone = structuredClone;
test('exact-value caches bound size and entries and evict least recently used content', () => {
  const cache = createExactValueCache({ maxEntries: 2, maxBytes: 20 });
  cache.set('a', 'one'); cache.set('b', 'two'); assert.equal(cache.get('a'), 'one');
  cache.set('c', 'x'); assert.equal(cache.get('b'), undefined); assert.equal(cache.get('a'), 'one');
  cache.set('large', 'x'.repeat(20)); assert.equal(cache.get('large'), undefined);
  cache.set('a', 'verylong'); assert.equal(cache.get('c'), undefined); assert.equal(cache.get('a'), 'verylong');
  assert.throws(() => cache.set('object', {}), /strings/);
});
test('fast source fingerprints retain all existing 64-bit values including Unicode and key order', () => {
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  const previous = value => { let hash = 14695981039346656037n; for (const character of JSON.stringify(canonical(value))) { hash ^= BigInt(character.codePointAt(0)); hash = BigInt.asUintN(64, hash * 1099511628211n); } return `import-v1-${hash.toString(16).padStart(16, '0')}`; };
  const cases = [null, false, 0, '', 'a'.repeat(10000), '中文居民 🌱 🏡 \\u0000', { z: [1, 2, { y: '-12.3400', a: '1.09' }], a: 'room' }];
  let seed = 8173;
  for (let row = 0; row < 200; row++) { let text = ''; for (let column = 0; column < row; column++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; text += String.fromCodePoint(seed % 0x110000); } cases.push({ row, text }); }
  for (const value of cases) assert.equal(importedFingerprint(value), previous(value));
  assert.equal(importedFingerprint({ a: 1, b: 2 }), importedFingerprint({ b: 2, a: 1 }));
});
const run = (state, type, fields = {}, actor = state.primaryOwnerId) => execute(state, actor, { householdId: state.id, expectedRevision: state.revision, type, ...fields });
function data({ corrected = '30.0000', sourceHash = 'a'.repeat(64) } = {}) {
  const row = (sheet, label, last) => {
    const input = { bills: { electricity: { amount: '60', multiplier: '1.09' }, water: { amount: '30', multiplier: '1.09' }, gas: { amount: '0', multiplier: '1.09' }, refuse: { amount: '9', multiplier: '1.09' }, internet: { amount: '40', multiplier: '1' } },
      rooms: [[2, 3], [4], [5]].map((slots, index) => ({ id: `room-${index}`, residents: slots.map(slot => ({ id: `p${slot}`, days: [20, 10, 20, 20][slot - 2] })) })) };
    const changed = clone(input); changed.bills.gas.amount = '-10'; changed.bills.water.amount = corrected;
    return { sheet, label, input, roster: ['Shared One', 'Shared Two', 'Owner Three', last].map((name, index) => ({ slot: `p${index + 2}`, name, room: ['Shared', 'Shared', 'Second', 'Third'][index] })),
      corrected: { input: changed, invoices: [{ categories: ['electricity'], amountCents: 6541, start: '2025-01-12', end: '2025-02-11' }, { categories: ['water', 'gas', 'refuse'], amountCents: 3161 }],
        warnings: ['Verified source note'], changes: [{ cell: 'F9', before: '0', after: '-10', reason: 'Verified credit' }] } };
  };
  return createWorkbookDataset({ sourceHash, primaryOwnerName: 'Owner Three', rows: [row(2, '14Jan-15Feb', 'Former Four'), row(3, '16Dec-15Jan', 'Current Five')] });
}
function imported(dataset = data()) { return run(createWorkbookHousehold(dataset.profile), 'importWorkbook', { source: workbookImportPayload(dataset), commandId: 'initial-import' }); }
function weights(state, periodId = 'history-2') {
  const roster = state.importedPeriods.find(period => period.id === periodId).baseline.roster, shared = roster[0].roomId;
  return { [shared]: Object.fromEntries(roster.filter(person => person.roomId === shared).map(person => [person.id, 1])) };
}
function ready(state = imported(), invoiceId = 'import-2-provider-2') {
  return run(state, 'applyImportedRoomSplits', { targets: [{ periodId: 'history-2', invoiceId }], roomSplits: weights(state) });
}
function published(state = ready(), invoiceId = 'import-2-provider-2') {
  return run(state, 'finalizeImportedInvoices', { targets: [{ periodId: 'history-2', invoiceId }] });
}
function paid(state = published(), payerId = state.primaryOwnerId, claimId = 'import-2-provider-2') {
  return run(state, 'recordImportedPayment', { claimId, payerId, paidOn: '2025-02-18', id: 'actual-payment', reference: 'Local reference' });
}

test('warm imported caches never authorize changed source content or reuse changed calculations', () => {
  const state = imported(), first = householdView(state, state.primaryOwnerId), initialTotal = first.importedPeriods[0].allocatedTotalExact;
  // Mutating a returned read model cannot poison later cached calculations.
  first.importedPeriods[0].rooms[0].totalExact = '999999/1';
  assert.notEqual(householdView(state, state.primaryOwnerId).importedPeriods[0].rooms[0].totalExact, '999999/1');
  const corrupted = clone(state); corrupted.importedPeriods[0].baseline.counts[corrupted.residents[0].id] = 99;
  assert.throws(() => upgradeHouseholdState(corrupted), /source|count/);
  const damagedCurrent = clone(state); damagedCurrent.importedPeriods[0].current.bills.water.amount = 'bad';
  assert.throws(() => upgradeHouseholdState(damagedCurrent), /amount|multiplier/);
  const edited = run(state, 'updateImportedCharge', { periodId: 'history-2', category: 'water', patch: { amount: '123.00' }, reason: 'Corrected input' });
  const after = householdView(edited, edited.primaryOwnerId).importedPeriods[0];
  assert.notEqual(after.allocatedTotalExact, initialTotal);
  assert.equal(householdView(state, state.primaryOwnerId).importedPeriods[0].allocatedTotalExact, initialTotal);
  const changedCounts = run(state, 'correctImportedAttendance', { periodId: 'history-2', counts: Object.fromEntries(Object.keys(state.importedPeriods[0].current.counts).map(id => [id, 0])), reason: 'No presence' });
  assert.match(householdView(changedCounts, changedCounts.primaryOwnerId).importedPeriods[0].error, /denominator/);
});

test('cached invoice readiness changes with weights, monetary review and source flags and never changes command guards', () => {
  const state = ready(), periodId = 'history-2', invoiceId = 'import-2-provider-2';
  const invoiceView = value => householdView(value, value.primaryOwnerId).importedPeriods[0].invoices.find(invoice => invoice.id === invoiceId);
  const first = invoiceView(state), cents = clone(first.calculation.shares); assert.equal(first.canFinalize, true);
  first.calculation.shares[Object.keys(cents)[0]] = 999999;
  assert.deepEqual(invoiceView(state).calculation.shares, cents);
  const changedWeights = clone(state), invoice = changedWeights.importedPeriods[0].invoices.find(row => row.id === invoiceId);
  const shared = Object.values(invoice.roomSplits)[0]; shared[Object.keys(shared)[0]] = 3;
  assert.notDeepEqual(invoiceView(changedWeights).calculation.shares, cents);
  const unreviewed = clone(state); unreviewed.importedPeriods[0].invoices.find(row => row.id === invoiceId).reviewed = false;
  assert.match(invoiceView(unreviewed).blockers.join(' '), /Review the provider invoice/);
  const missing = clone(state); missing.importedPeriods[0].sourceMissing = true;
  assert.match(invoiceView(missing).blockers.join(' '), /changed workbook source/);
  assert.throws(() => published(missing), /changed workbook source/);
  assert.equal(invoiceView(state).canFinalize, true);
  assert.throws(() => run(state, 'finalizeImportedInvoices', { targets: [{ periodId, invoiceId }] }, state.members.find(member => member.role === 'resident').id), /owners only/);
});

test('v4 migration adds isolated imported collections without changing financial records or receipts', () => {
  let state = createHouseholdDemo(); state = run(state, 'finalize', { billId: 'water', commandId: 'old-final' });
  const old = clone(state); old.schemaVersion = 4;
  for (const key of ['importedPeriods', 'importedClaims', 'importedProviderPayments', 'historicalReconciliations', 'importedSourceFingerprint']) delete old[key];
  const before = clone(old), next = upgradeHouseholdState(old);
  assert.deepEqual(old, before); assert.equal(next.schemaVersion, 5);
  assert.deepEqual(next, { ...old, schemaVersion: 5, importedPeriods: [], importedClaims: [], importedProviderPayments: [], historicalReconciliations: [], importedSourceFingerprint: '' });
});

test('verified import preserves chronology, credits, exact controls and historical parties without fabricating operational bills', () => {
  const dataset = data(), state = imported(dataset), view = householdView(state, state.primaryOwnerId);
  assert.equal(state.importedPeriods.length, 2); assert.equal(view.importedPeriods.flatMap(period => period.bills).length, 10);
  assert.deepEqual(state.bills, []); assert.deepEqual(state.billPayments, []); assert.deepEqual(state.importedClaims, []);
  assert.deepEqual(importedSettlement(state).obligations, []); assert.equal(state.residents.length, 4); assert.equal(importedSettlement(state).parties.length, 5);
  for (const [index, period] of view.importedPeriods.entries()) {
    assert.equal(period.periodStart, dataset.periods[index].periodStart); assert.equal(period.periodEnd, dataset.periods[index].periodEnd);
    assert.equal(period.totalExact, dataset.periods[index].totalExact); assert.equal(period.totalDisplay, dataset.periods[index].totalDisplay);
    assert.deepEqual(period.rooms, dataset.periods[index].rooms); assert.equal(period.bills[2].amountExact, '-109/10');
    assert.equal(period.bills[1].providerPeriod, undefined); assert.ok(period.periodLabel.includes('2025'));
    assert.equal(period.roster.some(person => 'presentDates' in person), false);
  }
  assert.equal(state.appliedCommands[0].payload.includes('Verified credit'), false);
  assert.ok(state.appliedCommands[0].payload.length < 250);
  assert.deepEqual(run(state, 'importWorkbook', { source: workbookImportPayload(dataset) }), state);
  assert.deepEqual(upgradeHouseholdState(state), state);
});

test('provider invoice normalization requires explicit shared occupants and reconciles signed lines to exact cents', () => {
  let state = imported(); const before = clone(state);
  assert.throws(() => published(state), /room shares|weights/i); assert.deepEqual(state, before);
  state = ready(state); const invoice = householdView(state, state.primaryOwnerId).importedPeriods[0].invoices.find(row => row.id === 'import-2-provider-2');
  assert.equal(invoice.canFinalize, true); assert.equal(invoice.calculation.amountCents, 3161);
  assert.equal(invoice.calculation.normalization, 'provider-invoice-proportional-v1');
  assert.equal(invoice.calculation.members.reduce((n, row) => n + row.amountCents, 0), 3161);
  assert.equal(invoice.calculation.rooms.reduce((n, row) => n + row.amountCents, 0), 3161);
  assert.ok(invoice.calculation.members.every(row => row.amountCents >= 0));
  state = published(state); const snapshot = clone(state.importedClaims[0]);
  assert.equal(state.importedProviderPayments.length, 0); assert.equal(importedSettlement(state).obligations.length, 0);
  assert.ok(importedSettlement(state).members.some(row => row.unfundedCents));
  assert.throws(() => run(state, 'correctImportedAttendance', { periodId: 'history-2', counts: state.importedPeriods[0].current.counts, reason: 'Correction' }), /locked/);
  assert.throws(() => run(state, 'updateImportedCharge', { periodId: 'history-2', category: 'water', patch: { amount: '10' }, reason: 'Correction' }), /locked/);
  state = run(state, 'updateImportedCharge', { periodId: 'history-2', category: 'internet', patch: { amount: '41' }, reason: 'Unpublished correction' });
  assert.deepEqual(state.importedClaims[0], snapshot); assert.deepEqual(upgradeHouseholdState(state), state);
});

test('edits keep reasons, distinguish provider totals, invalidate money review, and support fixed charges at zero attendance', () => {
  let state = imported();
  assert.throws(() => run(state, 'updateImportedCharge', { periodId: 'history-2', category: 'water', patch: { amount: '300' } }), /reason/);
  state = run(state, 'updateImportedCharge', { periodId: 'history-2', category: 'water', patch: { amount: '300', multiplier: '1.0000', providerPeriod: null }, reason: 'Invoice correction' });
  state = ready(state); assert.throws(() => published(state), /Review the provider invoice/);
  state = run(state, 'reviewImportedInvoice', { periodId: 'history-2', invoiceId: 'import-2-provider-2', categories: ['water', 'gas', 'refuse'], amountCents: 31000, roomSplits: weights(state), reason: 'Corrected provider invoice total' });
  assert.equal(householdView(state, state.primaryOwnerId).importedPeriods[0].invoices.find(row => row.id === 'import-2-provider-2').canFinalize, true);
  state = run(state, 'correctImportedAttendance', { periodId: 'history-2', counts: Object.fromEntries(Object.keys(state.importedPeriods[0].current.counts).map(id => [id, 0])), reason: 'No recorded attendance' });
  const unavailable = householdView(state, state.primaryOwnerId).importedPeriods[0];
  assert.equal(unavailable.rooms.length, 3); assert.equal(unavailable.rooms[0].residentIds.length, 2);
  assert.equal(unavailable.rooms[0].totalValue, null); assert.match(unavailable.error, /denominator/);
  assert.equal(unavailable.totalDisplay, data().periods[0].totalDisplay);
  state = run(state, 'reviewImportedInvoice', { periodId: 'history-2', invoiceId: 'fixed-import', categories: ['internet', 'refuse'], amountCents: 4981, roomSplits: weights(state), reason: 'Corrected provider grouping' });
  state = published(state, 'fixed-import'); assert.equal(state.importedClaims[0].amountCents, 4981);
  assert.equal(state.importedPeriods[0].edits.length, 4);
});

test('changing evidenced provider totals or grouping requires a retained reason but ordinary weight review does not', () => {
  let state = imported(); const before = clone(state);
  const review = { periodId: 'history-2', invoiceId: 'import-2-provider-2', categories: ['water', 'gas', 'refuse'], amountCents: 3161, roomSplits: weights(state) };
  state = run(state, 'reviewImportedInvoice', review); assert.equal(state.importedPeriods[0].edits.length, 0);
  assert.throws(() => run(state, 'reviewImportedInvoice', { ...review, amountCents: 3200 }), /reason/);
  assert.throws(() => run(before, 'reviewImportedInvoice', { ...review, invoiceId: 'new-provider-group', categories: ['water'], amountCents: 3270 }), /reason/);
  state = run(state, 'reviewImportedInvoice', { ...review, amountCents: 3200, reason: 'Corrected invoice evidence' });
  assert.equal(state.importedPeriods[0].edits[0].type, 'reviewImportedInvoice');
  assert.equal(state.importedPeriods[0].edits[0].before[0].amountCents, 3161);
  assert.equal(state.importedPeriods[0].edits[0].after[0].amountCents, 3200);
  state = run(state, 'reviewImportedInvoice', { periodId: 'history-2', invoiceId: 'import-2-internet', categories: ['internet'], amountCents: 4000, roomSplits: weights(state) });
  assert.equal(state.importedPeriods[0].edits.length, 1);
});

test('different imported payers retain direct obligations without self-debt or cross-invoice netting', () => {
  let state = imported(); const targets = ['import-2-provider-1', 'import-2-provider-2'].map(invoiceId => ({ periodId: 'history-2', invoiceId }));
  state = run(state, 'applyImportedRoomSplits', { targets, roomSplits: weights(state) });
  state = run(state, 'finalizeImportedInvoices', { targets });
  const second = state.importedPeriods[0].baseline.roster[0].id;
  state = run(state, 'recordImportedPayment', { claimId: targets[0].invoiceId, payerId: state.primaryOwnerId, paidOn: '2025-02-18', id: 'first-payer' });
  state = run(state, 'recordImportedPayment', { claimId: targets[1].invoiceId, payerId: second, paidOn: '2025-02-18', id: 'second-payer' });
  const debts = importedSettlement(state).obligations;
  assert.equal(debts.length, 6); assert.ok(debts.every(row => row.fromId !== row.toId));
  assert.ok(debts.some(row => row.fromId === second && row.toId === state.primaryOwnerId));
  assert.ok(debts.some(row => row.toId === second && row.fromId === state.primaryOwnerId));
  assert.throws(() => run(state, 'recordImportedPayment', { claimId: targets[0].invoiceId, payerId: second, paidOn: '2025-02-19' }), /already recorded/);
});

test('historical payer differs from recorder; owner reconciliation supports former people, partial amounts and retained reversals', () => {
  let state = published(); const former = state.importedPeriods[0].baseline.roster.find(person => !state.residents.some(current => current.id === person.id)).id;
  state = paid(state, former); const payment = clone(state.importedProviderPayments[0]);
  assert.equal(payment.payerId, former); assert.equal(payment.recordedBy, state.primaryOwnerId);
  const debt = importedSettlement(state).obligations[0]; assert.notEqual(debt.fromId, debt.toId);
  const fields = { id: 'past-transfer', fromId: debt.fromId, toId: debt.toId, paidOn: '2025-02-20', allocations: [{ billId: debt.billId, amountCents: 100 }], reason: 'Matched bank record', commandId: 'past-transfer-command' };
  state = run(state, 'recordHistoricalReconciliation', fields); assert.equal(state.historicalReconciliations[0].source, 'owner-reconciled');
  assert.equal(importedSettlement(state).obligations[0].remainingCents, debt.remainingCents - 100);
  assert.deepEqual(run(state, 'recordHistoricalReconciliation', fields), state);
  assert.throws(() => run(state, 'recordHistoricalReconciliation', { ...fields, id: 'over', commandId: 'over', allocations: [{ billId: debt.billId, amountCents: debt.remainingCents }] }), /exceeds/);
  assert.throws(() => run(state, 'reverseImportedPayment', { paymentId: payment.id, reason: 'Wrong payer' }), /Reverse affected/);
  state = run(state, 'reverseHistoricalReconciliation', { id: fields.id, reason: 'Transfer was unrelated' });
  assert.equal(importedSettlement(state).obligations[0].remainingCents, debt.remainingCents);
  state = run(state, 'reverseImportedPayment', { paymentId: payment.id, reason: 'Wrong payer' });
  assert.deepEqual(importedSettlement(state).obligations, []); assert.equal(state.historicalReconciliations[0].history.length, 2);
  state = run(state, 'recordImportedPayment', { claimId: debt.billId, payerId: state.primaryOwnerId, paidOn: '2025-02-18', id: 'correct-payment' });
  assert.equal(state.importedProviderPayments.length, 2); assert.deepEqual(upgradeHouseholdState(state), state);
});

test('owner reconciliation cannot bypass operational permissions and residents cannot inspect private history inputs', () => {
  let state = paid(); const actor = state.residents.find(person => person.id !== state.primaryOwnerId).accountId;
  for (const type of ['importWorkbook', 'correctImportedAttendance', 'reviewImportedInvoice', 'finalizeImportedInvoices', 'recordImportedPayment', 'recordHistoricalReconciliation', 'reverseHistoricalReconciliation']) {
    assert.throws(() => run(state, type, {}, actor), /Forbidden/);
  }
  assert.throws(() => run(state, 'recordHistoricalReconciliation', { id: 'scope', fromId: actor, toId: state.primaryOwnerId, paidOn: '2025-02-20', allocations: [{ billId: 'ordinary', amountCents: 1 }], reason: 'Scope attempt' }), /imported obligation/);
  const view = householdView(state, actor), period = view.importedPeriods[0];
  assert.equal(period.roster.filter(person => 'days' in person).length, 1); assert.equal(period.original, undefined); assert.equal(period.edits, undefined);
  assert.equal(view.importedClaims[0].snapshot, undefined); assert.equal(period.invoices[0].roomSplits, undefined);
  assert.equal(period.invoices.find(row => row.payment).payment.reference, undefined); assert.equal(period.invoices.find(row => row.payment).payment.history, undefined);
  assert.deepEqual(view.importedProviderPayments, []); assert.equal(period.rooms.length, 3);
  assert.equal(projectWorkbookDataset(data(), actor, state).periods[0].importSource, undefined);
  const normal = run(createHouseholdDemo(), 'finalize', { billId: 'water' });
  assert.throws(() => run(normal, 'recordHistoricalReconciliation', { id: 'scope', fromId: 'C', toId: 'A', paidOn: '2025-02-20', allocations: [{ billId: 'water', amountCents: 1 }], reason: 'Scope attempt' }), /imported obligation/);
});

test('source changes remain pending, retain edits explicitly, and cannot rewrite published snapshots', () => {
  let state = imported(); state = run(state, 'updateImportedCharge', { periodId: 'history-2', category: 'internet', patch: { amount: '44' }, reason: 'Local correction' });
  const baseline = clone(state.importedPeriods[0].baseline), changed = data({ corrected: '31.0000' });
  state = run(state, 'importWorkbook', { source: workbookImportPayload(changed) });
  assert.deepEqual(state.importedPeriods[0].baseline, baseline); assert.ok(state.importedPeriods[0].pendingSource);
  state = ready(state); assert.throws(() => published(state), /changed workbook source/);
  state = run(state, 'acceptImportedSourceUpdate', { periodId: 'history-2', keepEdits: true, reason: 'Reviewed corrected source' });
  assert.equal(state.importedPeriods[0].current.bills.internet.amount, '44'); assert.equal(state.importedPeriods[0].current.bills.water.amount, '31.0000');
  assert.equal(state.importedPeriods[0].pendingSource, null); assert.equal(state.importedPeriods[0].invoices.every(row => !row.reviewed), true);
  state = run(state, 'reviewImportedInvoice', { periodId: 'history-2', invoiceId: 'import-2-provider-2', categories: ['water', 'gas', 'refuse'], amountCents: 3161, roomSplits: weights(state) });
  state = published(state); const snapshot = clone(state.importedClaims[0]);
  state = run(state, 'importWorkbook', { source: workbookImportPayload(data({ corrected: '32.0000' })) });
  assert.throws(() => run(state, 'acceptImportedSourceUpdate', { periodId: 'history-2', keepEdits: false, reason: 'New source' }), /locked/);
  assert.deepEqual(state.importedClaims[0], snapshot); assert.deepEqual(upgradeHouseholdState(state), state);
});

test('source identity changes are observed without value-review noise and locked periods can explicitly keep saved inputs', () => {
  let state = published(); const original = clone(state.importedPeriods[0].baseline), snapshot = clone(state.importedClaims[0]);
  const rehashed = data({ sourceHash: 'b'.repeat(64) });
  state = run(state, 'importWorkbook', { source: workbookImportPayload(rehashed) });
  assert.ok(state.importedPeriods.every(period => !period.pendingSource)); assert.deepEqual(state.importedPeriods[0].baseline, original);
  assert.notEqual(state.importedPeriods[0].observedSourceFingerprint, original.fingerprint);
  state = run(state, 'importWorkbook', { source: workbookImportPayload(data({ corrected: '32.0000', sourceHash: 'b'.repeat(64) })) });
  const candidate = state.importedPeriods[0].pendingSource.fingerprint;
  assert.throws(() => run(state, 'dismissImportedSourceUpdate', { periodId: 'history-2' }), /reason/);
  state = run(state, 'dismissImportedSourceUpdate', { periodId: 'history-2', reason: 'Published period uses verified saved values' });
  assert.equal(state.importedPeriods[0].pendingSource, null); assert.equal(state.importedPeriods[0].edits.at(-1).candidateFingerprint, candidate);
  assert.deepEqual(state.importedPeriods[0].baseline, original); assert.deepEqual(state.importedClaims[0], snapshot);
  state = ready(state, 'import-2-provider-1'); state = published(state, 'import-2-provider-1'); assert.equal(state.importedClaims.length, 2);
  state = run(state, 'importWorkbook', { source: workbookImportPayload(data({ corrected: '32.0000', sourceHash: 'c'.repeat(64) })) });
  assert.equal(state.importedPeriods[0].pendingSource, null);
  state = run(state, 'importWorkbook', { source: workbookImportPayload(data({ corrected: '33.0000', sourceHash: 'c'.repeat(64) })) });
  assert.ok(state.importedPeriods[0].pendingSource); assert.deepEqual(upgradeHouseholdState(state), state);
  state = run(state, 'dismissImportedSourceUpdate', { periodId: 'history-2', reason: 'Retain reviewed historic values' });
  const omitted = workbookImportPayload(data({ corrected: '33.0000', sourceHash: 'c'.repeat(64) }));
  omitted.periods = omitted.periods.filter(period => period.id !== 'history-2'); omitted.fingerprint = importedFingerprint(omitted.periods.map(period => period.fingerprint));
  state = run(state, 'importWorkbook', { source: omitted });
  assert.equal(state.importedPeriods[0].sourceMissing, true); assert.equal(state.importedPeriods[0].pendingSource, null);
  const claims = clone(state.importedClaims);
  state = run(state, 'dismissImportedSourceUpdate', { periodId: 'history-2', reason: 'Retain the omitted saved statement' });
  assert.equal(state.importedPeriods[0].sourceMissing, false); assert.deepEqual(state.importedClaims, claims);
  assert.equal(state.importedPeriods[0].edits.at(-1).sourceMissing, true); assert.equal(state.importedPeriods[0].edits.at(-1).observedSourceFingerprint, omitted.fingerprint);
});

test('batch review and finalization are atomic with stale revisions, invalid targets and retry-safe commands', () => {
  let state = imported(); const targets = [{ periodId: 'history-2', invoiceId: 'import-2-provider-1' }, { periodId: 'history-3', invoiceId: 'import-3-provider-1' }];
  const before = clone(state);
  assert.throws(() => run(state, 'applyImportedRoomSplits', { targets: [...targets, { periodId: 'history-3', invoiceId: 'missing' }], roomSplits: weights(state) }), /Unknown/); assert.deepEqual(state, before);
  state = run(state, 'applyImportedRoomSplits', { targets, roomSplits: weights(state) });
  const command = { type: 'finalizeImportedInvoices', targets, commandId: 'batch-publish', householdId: state.id, expectedRevision: state.revision };
  assert.throws(() => execute(state, state.primaryOwnerId, { ...command, expectedRevision: state.revision - 1 }), /Conflict/);
  const next = execute(state, state.primaryOwnerId, command); assert.equal(next.importedClaims.length, 2); assert.equal(next.revision, state.revision + 1);
  assert.deepEqual(execute(next, next.primaryOwnerId, command), next);
  assert.throws(() => execute(next, next.primaryOwnerId, { ...command, targets: targets.slice(0, 1) }), /reused/);
  const untouched = clone(state); assert.throws(() => run(state, 'finalizeImportedInvoices', { targets: [...targets, { periodId: 'history-2', invoiceId: 'import-2-internet' }] }), /Review/); assert.deepEqual(state, untouched);
});

test('invalid saved baseline, current locked inputs, snapshots and ledger history fail hydration', () => {
  const state = paid(), mutateCases = [
    value => { delete value.importedPeriods; }, value => { value.importedPeriods[0].baseline.counts = {}; },
    value => { value.importedPeriods[0].current.counts[Object.keys(value.importedPeriods[0].current.counts)[0]]++; },
    value => { value.importedClaims[0].amountCents++; }, value => { value.importedClaims[0].snapshot.statementPeriod.start = '2020-01-01'; },
    value => { value.importedProviderPayments[0].history[0].actor = 'unknown'; }, value => { value.importedProviderPayments[0].amountCents++; },
  ];
  for (const mutate of mutateCases) { const invalid = clone(state); mutate(invalid); const before = clone(invalid); assert.throws(() => upgradeHouseholdState(invalid)); assert.deepEqual(invalid, before); }
});
