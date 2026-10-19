import test from 'node:test';
import assert from 'node:assert/strict';
import { createHouseholdDemo, execute, householdView, invoiceEntryFingerprint } from '../packages/application/household.js';
import { servicePeriodSuggestions, periodFingerprint, fillServicePeriod, refreshServiceAutofill, nextServicePeriod, freshInvoiceDraft, buildRepeatedInvoice, applyRepeatedPeriods } from '../apps/client/src/invoice-entry.js';

const clone = value => structuredClone(value);
const ids = () => { let index = 0; return prefix => `${prefix}-${++index}`; };
const run = (state, type, fields) => execute(state, 'A', { householdId: state.id, expectedRevision: state.revision, type, ...fields });
const bill = (id, category = 'internet', patch = {}) => ({ id, category, amount: '40.00', taxBasis: 'inclusive', start: '2028-01-01', end: '2028-01-31', participantIds: ['A', 'B', 'C', 'D'], ...patch });
function source({ preset = true, bills = [bill('net'), bill('water-new', 'water')], ...patch } = {}) {
  return run(createHouseholdDemo(), 'createInvoice', { invoice: { id: 'january', billingMonth: '2028-01', bills, paid: true, paidOn: '2028-02-01', reference: 'old-provider-reference',
    ...(preset ? { entryPreset: { id: 'monthly', rows: bills.map((row, index) => ({ id: `slot-${index}`, billId: row.id, fixedAmount: index === 0 })) } } : {}), ...patch } });
}
function repeated(state, invoiceId = 'january', makeId = ids()) {
  const view = householdView(state, 'A');
  return buildRepeatedInvoice({ view, invoiceId, makeId, today: '2028-02-15', fingerprint: invoiceEntryFingerprint(view, invoiceId) });
}

test('service suggestions deduplicate matching operational periods across categories and expose conflicts separately', () => {
  const bills = [bill('power', 'electricity', { billingMonth: '2028-01' }), bill('water', 'water', { billingMonth: '2028-01', status: 'finalized' }),
    bill('old', 'gas', { billingMonth: '2027-12' }), bill('invalid', 'gas', { billingMonth: '2028-01', end: '2028-02-30' })];
  assert.deepEqual(servicePeriodSuggestions(bills, '2028-01'), [{ start: '2028-01-01', end: '2028-01-31', billIds: ['power', 'water'], categories: ['electricity', 'water'] }]);
  bills.push(bill('custom', 'gas', { billingMonth: '2028-01', start: '2028-01-14', end: '2028-02-13' }));
  const suggestions = servicePeriodSuggestions(bills, '2028-01');
  assert.equal(suggestions.length, 2); assert.deepEqual(suggestions[1].categories, ['gas']);
});

test('fresh forms autofill a unique period and replace only untouched autofill after a month change', () => {
  const view = householdView(source(), 'A');
  view.bills.push(bill('feb', 'gas', { billingMonth: '2028-02', start: '2028-02-14', end: '2028-03-13' }));
  const draft = freshInvoiceDraft({ view, month: '2028-01', makeId: ids(), today: '2028-01-19' });
  assert.equal(draft.start, '2028-01-01'); assert.equal(draft.end, '2028-01-31'); assert.equal(draft.periodReuse.kind, 'saved');
  assert.equal(draft.rows[0].fixedAmount, false); assert.equal(draft.paid, false);
  draft.billingMonth = '2028-02'; refreshServiceAutofill(draft, view.bills);
  assert.equal(draft.start, '2028-02-14'); assert.equal(draft.end, '2028-03-13');
  draft.billingMonth = '2028-03'; refreshServiceAutofill(draft, view.bills);
  assert.equal(draft.start, ''); assert.equal(draft.end, ''); assert.equal(draft.periodReuse, null);
  draft.start = '2028-03-02'; draft.end = '2028-03-20'; draft.billingMonth = '2028-01';
  refreshServiceAutofill(draft, view.bills);
  assert.deepEqual([draft.start, draft.end], ['2028-03-02', '2028-03-20']);
  draft.start = ''; draft.end = ''; draft.periodReuse = { kind: 'manual' }; refreshServiceAutofill(draft, view.bills);
  assert.equal(draft.start, '');
});

test('conflicting periods stay unselected and choosing one records frozen source provenance', () => {
  const state = source({ bills: [bill('net'), bill('water-new', 'water', { start: '2028-01-14', end: '2028-02-13' })] });
  const view = householdView(state, 'A');
  const draft = freshInvoiceDraft({ view, month: '2028-01', makeId: ids(), today: '2028-01-19' });
  assert.equal(draft.start, ''); assert.equal(draft.periodReuse, null);
  const choice = servicePeriodSuggestions(view.bills, '2028-01')[1]; fillServicePeriod(draft, choice, view.bills);
  assert.deepEqual(draft.periodReuse.billIds, ['water-new']);
  assert.equal(draft.periodReuse.signature, periodFingerprint(view.bills, ['water-new']));
  const changed = clone(view.bills); changed.find(row => row.id === 'water-new').start = '2028-01-15';
  assert.notEqual(draft.periodReuse.signature, periodFingerprint(changed, ['water-new']));
  draft.billingMonth = '2028-02'; draft.start = '2028-01-16'; refreshServiceAutofill(draft, view.bills);
  assert.equal(draft.start, '2028-01-16'); assert.equal(draft.end, '2028-02-13');
});

test('monthly service suggestions preserve inclusive continuation, month-end, leap day and year rollover', () => {
  assert.deepEqual(nextServicePeriod('2028-01-01', '2028-01-31'), { start: '2028-02-01', end: '2028-02-29' });
  assert.deepEqual(nextServicePeriod('2028-02-01', '2028-02-29'), { start: '2028-03-01', end: '2028-03-31' });
  assert.deepEqual(nextServicePeriod('2027-01-01', '2027-01-31'), { start: '2027-02-01', end: '2027-02-28' });
  assert.deepEqual(nextServicePeriod('2028-12-14', '2029-01-13'), { start: '2029-01-14', end: '2029-02-13' });
  assert.deepEqual(nextServicePeriod('2028-12-01', '2028-12-31'), { start: '2029-01-01', end: '2029-01-31' });
  assert.equal(nextServicePeriod('2028-02-30', '2028-03-31'), null);
  assert.equal(nextServicePeriod('2100-12-01', '2100-12-31'), null);
});

test('repeating fills only explicit fixed amounts and creates fresh unpaid drafts without financial or attendance state', () => {
  let state = source();
  state = run(state, 'attendance', { billId: 'water-new', residentId: 'A', presentDates: ['2028-01-01'] });
  state = run(state, 'finalize', { billId: 'net' });
  const before = clone(state), draft = repeated(state);
  assert.equal(draft.billingMonth, '2028-02'); assert.equal(draft.presetId, 'monthly'); assert.equal(draft.paid, false);
  assert.equal(draft.paidOn, '2028-02-15'); assert.equal(draft.reference, '');
  assert.deepEqual(draft.rows.map(row => [row.presetRowId, row.fixedAmount, row.amount, row.previousAmount]), [['slot-0', true, '40.00', '40.00'], ['slot-1', false, '', '40.00']]);
  assert.equal(draft.start, ''); assert.equal(draft.end, '');
  assert.equal(draft.repeat.rosterReviewed, true);
  assert.equal(draft.repeat.suggestedPeriods.length, 2);
  for (const row of draft.rows) {
    assert.equal(state.bills.some(bill => bill.id === row.id), false);
    for (const key of ['attendance', 'attendanceEntries', 'snapshot', 'payerId', 'paidCents', 'paymentReference', 'status']) assert.equal(Object.hasOwn(row, key), false);
  }
  assert.deepEqual(state, before);
});

test('older source invoices reuse latest preset amount, GST basis, category and participants as one coherent set', () => {
  let state = source();
  state = run(state, 'createInvoice', { invoice: { id: 'february', billingMonth: '2028-02', paid: false,
    bills: [bill('next-net', 'refuse', { amount: '55.00', taxBasis: 'exclusive', participantIds: ['A', 'B'] }), bill('next-water', 'water', { participantIds: ['C', 'D'] })],
    entryPreset: { id: 'monthly', sourceInvoiceId: 'january', sourceFingerprint: invoiceEntryFingerprint(state, 'january'),
      rows: [{ id: 'slot-0', billId: 'next-net', fixedAmount: true }, { id: 'slot-1', billId: 'next-water', fixedAmount: false }] } } });
  const draft = repeated(state);
  assert.equal(draft.rows[0].category, 'refuse'); assert.equal(draft.rows[0].amount, '55.00');
  assert.equal(draft.taxBasis, 'exclusive'); assert.deepEqual(draft.participantIds, ['A', 'B']);
  assert.deepEqual(draft.rows[1].details.participantIds, ['C', 'D']); assert.equal(draft.rows[1].details.taxBasis, 'inclusive');
  assert.equal(draft.repeat.rosterReviewed, true);
});

test('repeat roster review distinguishes intentional exclusions from household changes', () => {
  const intentional = source({ bills: [bill('net', 'internet', { participantIds: ['A', 'B'] })] });
  assert.equal(repeated(intentional).repeat.rosterReviewed, true);
  const expanded = run(intentional, 'addResident', { id: 'E', name: 'Emery', roomId: 'room-E' });
  const expandedDraft = repeated(expanded);
  assert.equal(expandedDraft.repeat.rosterChanged, true); assert.equal(expandedDraft.repeat.rosterReviewed, false);
  assert.deepEqual(expandedDraft.participantIds, ['A', 'B']);
  const moved = clone(intentional); moved.residents[0].roomId = 'room-moved';
  assert.equal(repeated(moved).repeat.rosterReviewed, false);
  const legacy = source({ preset: false, bills: [bill('net', 'internet', { participantIds: ['A', 'B'] })] });
  assert.equal(repeated(legacy).repeat.rosterReviewed, false);
});

test('distinct source periods remain per-charge suggestions and applying them preserves manually entered dates', () => {
  const state = source({ bills: [bill('net'), bill('water-new', 'water', { start: '2028-01-14', end: '2028-02-13' })] });
  const draft = repeated(state);
  assert.equal(draft.rows.every(row => !row.useShared), true);
  draft.rows[1].details.start = '2028-02-15';
  assert.equal(applyRepeatedPeriods(draft), true);
  assert.deepEqual([draft.rows[0].details.start, draft.rows[0].details.end], ['2028-02-01', '2028-02-29']);
  assert.deepEqual([draft.rows[1].details.start, draft.rows[1].details.end], ['2028-02-15', '']);
  assert.equal(applyRepeatedPeriods(draft), false);
  draft.billingMonth = '2028-04'; draft.rows[1].details.start = '';
  assert.equal(applyRepeatedPeriods(draft), false);
  assert.equal(draft.rows[1].details.end, '');
  const shared = repeated(source()); shared.start = '2028-02-04'; shared.end = '2028-02-27';
  assert.equal(applyRepeatedPeriods(shared), false);
  assert.deepEqual([shared.start, shared.end], ['2028-02-04', '2028-02-27']);
});

test('existing unique target period wins over monthly suggestions for shared and overridden charges', () => {
  let state = source({ bills: [bill('net'), bill('water-new', 'water', { taxBasis: 'exclusive' })] });
  state = run(state, 'addBill', { bill: { ...bill('existing-period', 'gas', { start: '2028-02-14', end: '2028-03-13' }), billingMonth: '2028-02', paid: false } });
  const draft = repeated(state);
  assert.deepEqual([draft.start, draft.end], ['2028-02-14', '2028-03-13']);
  assert.deepEqual([draft.rows[1].details.start, draft.rows[1].details.end], ['2028-02-14', '2028-03-13']);
  assert.equal(draft.periodReuse.kind, 'saved'); assert.equal(applyRepeatedPeriods(draft), false);
  assert.equal(draft.rows[1].periodReuse.kind, 'saved'); assert.deepEqual(draft.rows[1].periodReuse.billIds, ['existing-period']);
});

test('custom charge periods refresh only untouched autofill across months and preserve manual or retained edits', () => {
  let state = source({ bills: [bill('net'), bill('water-new', 'water', { taxBasis: 'exclusive' })] });
  for (const [id, month, start, end] of [['feb-source', '2028-02', '2028-02-14', '2028-03-13'], ['march-source', '2028-03', '2028-03-14', '2028-04-13'],
    ['conflict-one', '2028-04', '2028-04-01', '2028-04-30'], ['conflict-two', '2028-04', '2028-04-14', '2028-05-13']]) {
    state = run(state, 'addBill', { bill: { ...bill(id, 'gas', { start, end }), billingMonth: month, paid: false } });
  }
  const view = householdView(state, 'A'), draft = repeated(state), custom = draft.rows[1];
  assert.deepEqual([custom.details.start, custom.details.end], ['2028-02-14', '2028-03-13']);
  draft.billingMonth = '2028-03'; refreshServiceAutofill(draft, view.bills);
  assert.deepEqual([custom.details.start, custom.details.end], ['2028-03-14', '2028-04-13']);
  assert.deepEqual(custom.periodReuse.billIds, ['march-source']);
  draft.billingMonth = '2028-04'; refreshServiceAutofill(draft, view.bills);
  assert.deepEqual([custom.details.start, custom.details.end, custom.periodReuse], ['', '', null]);
  draft.billingMonth = '2028-03'; refreshServiceAutofill(draft, view.bills);
  custom.details.start = '2028-03-20'; draft.billingMonth = '2028-02'; refreshServiceAutofill(draft, view.bills);
  assert.deepEqual([custom.details.start, custom.details.end], ['2028-03-20', '2028-04-13']);
  custom.details.start = ''; custom.details.end = ''; custom.periodReuse = { kind: 'manual' };
  draft.billingMonth = '2028-03'; refreshServiceAutofill(draft, view.bills);
  assert.deepEqual([custom.details.start, custom.details.end], ['', '']);
});
