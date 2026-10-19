import { dateRangeError } from './date-range.js';
import { shiftMonth } from '../../../packages/application/billing-month.js';

const stamp = value => JSON.stringify(value);
export function servicePeriodSuggestions(bills, month) {
  const groups = new Map();
  for (const bill of bills || []) {
    if (bill.billingMonth !== month || dateRangeError(bill.start, bill.end)) continue;
    const key = bill.start + ':' + bill.end;
    if (!groups.has(key)) groups.set(key, { start: bill.start, end: bill.end, billIds: [], categories: [] });
    const group = groups.get(key); group.billIds.push(bill.id);
    if (!group.categories.includes(bill.category)) group.categories.push(bill.category);
  }
  return [...groups.values()].map(group => ({ ...group, billIds: group.billIds.sort(), categories: group.categories.sort() }));
}
export function periodFingerprint(bills, ids) {
  return stamp(ids.map(id => { const bill = bills.find(item => item.id === id); return bill ? [bill.id, bill.billingMonth, bill.start, bill.end] : [id, null]; }));
}
export function fillServicePeriod(form, suggestion, bills, kind = 'saved') {
  form.start = suggestion.start; form.end = suggestion.end;
  form.periodReuse = periodProvenance(suggestion, bills, form.billingMonth, kind);
}
function periodProvenance(suggestion, bills, month, kind = 'saved') {
  return { kind, month, start: suggestion.start, end: suggestion.end,
    billIds: [...(suggestion.billIds || [])], categories: [...(suggestion.categories || [])],
    signature: periodFingerprint(bills, suggestion.billIds || []) };
}
function refreshPeriod(target, provenance, month, bills) {
  const previous = provenance.periodReuse;
  const untouched = previous?.kind === 'saved' && target.start === previous.start && target.end === previous.end;
  if (!untouched && (target.start || target.end || previous?.kind === 'manual')) return;
  if (untouched && previous.month === month) return;
  const choices = servicePeriodSuggestions(bills, month);
  if (choices.length === 1) {
    target.start = choices[0].start; target.end = choices[0].end;
    provenance.periodReuse = periodProvenance(choices[0], bills, month);
  } else if (untouched) { target.start = ''; target.end = ''; provenance.periodReuse = null; }
}
export function refreshServiceAutofill(form, bills) {
  refreshPeriod(form, form, form.billingMonth, bills);
  for (const row of form.rows || []) if (!row.useShared && row.details) refreshPeriod(row.details, row, form.billingMonth, bills);
}
export function nextServicePeriod(start, end) {
  if (dateRangeError(start, end)) return null;
  const last = new Date(end + 'T12:00:00Z');
  const nextStart = new Date(last); nextStart.setUTCDate(nextStart.getUTCDate() + 1);
  const sourceMonthEnd = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 1, 0)).getUTCDate();
  const nextMonthEnd = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 2, 0));
  const day = last.getUTCDate() === sourceMonthEnd ? nextMonthEnd.getUTCDate() : Math.min(last.getUTCDate(), nextMonthEnd.getUTCDate());
  const nextEnd = new Date(Date.UTC(nextMonthEnd.getUTCFullYear(), nextMonthEnd.getUTCMonth(), day));
  const result = { start: nextStart.toISOString().slice(0, 10), end: nextEnd.toISOString().slice(0, 10) };
  return dateRangeError(result.start, result.end) ? null : result;
}
export function freshInvoiceDraft({ view, month, makeId, today }) {
  const draft = { id: makeId('invoice'), presetId: makeId('preset'), billingMonth: month, start: '', end: '', taxBasis: 'inclusive',
    participantIds: view.residents.map(row => row.id), paid: false, paidOn: today, reference: '', revision: view.revision,
    defaultsOpen: false, periodReuse: null, repeat: null, rows: [freshCharge(makeId)] };
  refreshServiceAutofill(draft, view.bills); return draft;
}
export function freshCharge(makeId) { return { id: makeId('bill'), presetRowId: makeId('row'), category: 'electricity', amount: '', fixedAmount: false, useShared: true, detailsOpen: false, details: null }; }
export function buildRepeatedInvoice({ view, invoiceId, makeId, today, fingerprint }) {
  const source = view.invoices.find(invoice => invoice.id === invoiceId);
  if (!source) throw new Error('This invoice is no longer available. Return to Bills and choose another invoice.');
  if (source.billingMonth === '2100-12') throw new Error('Choose a source before December 2100 to repeat it into the next month.');
  const bills = source.billIds.map(id => view.bills.find(bill => bill.id === id));
  if (bills.some(bill => !bill)) throw new Error('The source charges changed. Open the invoice again.');
  const preset = (view.entryPresets || []).find(item => item.id === source.entryPresetId || item.sourceInvoiceId === source.id);
  const draft = freshInvoiceDraft({ view, month: shiftMonth(source.billingMonth, 1), makeId, today });
  draft.presetId = preset?.id || makeId('preset');
  const roster = view.residents.map(person => ({ id: person.id, roomId: person.roomId }));
  const priorRoster = preset?.roster || [...new Map(bills.flatMap(bill => bill.participants || []).map(person => [person.id, { id: person.id, roomId: person.roomId }])).values()];
  const rosterChanged = stamp([...roster].sort((a,b) => a.id.localeCompare(b.id))) !== stamp([...priorRoster].sort((a,b) => a.id.localeCompare(b.id)));
  draft.repeat = { sourceInvoiceId: source.id, sourceFingerprint: fingerprint, sourceMonth: source.billingMonth, rosterReviewed: !rosterChanged,
    rosterChanged, suggestedPeriods: [] };
  const active = new Set(view.residents.map(person => person.id));
  draft.rows = bills.map((bill, index) => {
    const rowId = source.entryPresetRowIds?.[index];
    const settings = preset?.rows.find(row => row.id === rowId || row.originBillId === bill.id || row.sourceBillId === bill.id);
    // A remembered amount must travel with the basis and participant choices
    // saved beside it, even when Repeat was opened from an older invoice.
    const reusable = settings || bill;
    const details = { start: '', end: '', taxBasis: reusable.taxBasis, participantIds: reusable.participantIds.filter(id => active.has(id)) };
    const suggestion = nextServicePeriod(bill.start, bill.end);
    const row = { ...freshCharge(makeId), presetRowId: settings?.id || makeId('row'), sourceBillId: bill.id, category: reusable.category,
      fixedAmount: settings?.fixedAmount === true, previousAmount: String(settings?.amount ?? bill.amount),
      amount: settings?.fixedAmount ? String(settings.amount) : '', useShared: false, details };
    if (suggestion) draft.repeat.suggestedPeriods.push({ rowId: row.id, ...suggestion, category: reusable.category });
    return row;
  });
  const first = draft.rows[0].details;
  draft.taxBasis = first.taxBasis; draft.participantIds = [...first.participantIds];
  const saved = servicePeriodSuggestions(view.bills, draft.billingMonth);
  const separatePeriods = saved.length !== 1 && new Set(bills.map(bill => bill.start + ':' + bill.end)).size > 1;
  for (const row of draft.rows) {
    row.useShared = !separatePeriods && row.details.taxBasis === draft.taxBasis && stamp(row.details.participantIds) === stamp(draft.participantIds);
    if (saved.length === 1) {
      row.details.start = saved[0].start; row.details.end = saved[0].end;
      if (!row.useShared) row.periodReuse = periodProvenance(saved[0], view.bills, draft.billingMonth);
    }
    if (row.useShared) row.details = null;
  }
  return draft;
}
export function applyRepeatedPeriods(form) {
  if (!form.repeat || form.billingMonth !== shiftMonth(form.repeat.sourceMonth, 1)) return false;
  const shared = form.rows.filter(row => row.useShared), periods = form.repeat.suggestedPeriods;
  let changed = false;
  if (shared.length && !form.start && !form.end) {
    const first = periods.find(item => item.rowId === shared[0].id);
    if (first) { form.start = first.start; form.end = first.end; form.periodReuse = { kind: 'suggested', month: form.billingMonth, ...first, billIds: [], categories: [], signature: '[]' }; changed = true; }
  }
  for (const row of form.rows.filter(row => !row.useShared)) {
    const period = periods.find(item => item.rowId === row.id);
    if (period && !row.details.start && !row.details.end) {
      Object.assign(row.details, { start: period.start, end: period.end });
      row.periodReuse = periodProvenance(period, [], form.billingMonth, 'suggested'); changed = true;
    }
  }
  return changed;
}
