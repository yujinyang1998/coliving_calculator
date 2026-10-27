import { amountCents } from '../../../packages/calculation/manual-billing.js';
import { shiftMonth } from '../../../packages/billing-v3/billing-month.js';
import { currentSingaporeMonth, todayInSingapore } from './singapore-date.js';
import { servicePeriodSuggestions, nextServicePeriod } from './invoice-entry.js';
import { dateRangeError } from './date-range.js';

export const billCategories = ['electricity', 'water', 'gas', 'refuse', 'internet'];
export const newBillingId = prefix => `${prefix}-${crypto.randomUUID()}`;
export const billingFormKeys = ['composer', 'attendance', 'transfer', 'provider', 'edit', 'imported', 'policy', 'notDue', 'monthChange', 'correction'];
const clone = value => JSON.parse(JSON.stringify(value));
export class BillingClientError extends Error {
  constructor(message, code = 'RESPONSE', status = 0) { super(message); this.name = 'BillingClientError'; this.code = code; this.status = status; }
}
function envelope(value) {
  if (value?.apiVersion !== 3 || typeof value.actor !== 'string' || !value.actor || !value.household?.id
    || !Number.isSafeInteger(value.household.revision) || value.household.revision < 0 || !Array.isArray(value.members)
    || !value.data || typeof value.data !== 'object' || typeof value.environment !== 'string') {
    throw new BillingClientError('This page did not finish loading. Your saved data and unfinished entries are kept. Retry loading.');
  }
  return value;
}
export function createBillingClient({ fetcher = globalThis.fetch, getAccessToken } = {}) {
  async function request(path, body, actor) {
    const token = await getAccessToken?.();
    if (!token) throw new BillingClientError('Sign in to open your household.', 'UNAUTHENTICATED', 401);
    let response;
    try {
      response = await fetcher(path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(15000),
        headers: { Authorization: `Bearer ${token}`, 'X-Coliving-Request': '1', ...(body ? { 'Content-Type': 'application/json', 'X-Coliving-Actor': actor } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch { throw new BillingClientError('Cannot reach the household. Your entries and submission identity are kept; retry the same save.', 'NETWORK'); }
    let data;
    try { data = await response.json(); } catch { throw new BillingClientError('The server did not confirm this action. Keep your entries and retry the same save.', 'RESPONSE', response.status); }
    if (!response.ok) throw new BillingClientError(data?.error || 'This action could not be completed. Your entries are kept.', data?.code || 'SERVER', response.status);
    return envelope(data);
  }
  return {
    session: () => request('/api/v3/session'),
    read: (scope, parameters = {}) => {
      if (!['startup', 'periods', 'period', 'attendance', 'balances', 'notifications'].includes(scope)) throw new BillingClientError('Unknown billing page.');
      const query = new URLSearchParams(Object.entries(parameters).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => [key, String(value)]));
      return request(`/api/v3/${scope}${query.size ? `?${query}` : ''}`);
    },
    preview: (actor, fields) => request('/api/v3/preview', fields, actor),
    async commit(actor, command) {
      const value = await request('/api/v3/commands', command, actor);
      if (value.actor !== actor || value.household.id !== command.householdId || value.receipt?.id !== command.commandId
        || !Number.isSafeInteger(value.receipt?.revision) || value.receipt.revision <= command.expectedRevision || value.receipt.revision > value.household.revision) {
        throw new BillingClientError('The save receipt could not be verified. Retry the same submission before changing it.');
      }
      return value;
    },
  };
}

export function createBillingDraftStore({ storage } = {}) {
  const key = scope => `coliving-billing-v3:${encodeURIComponent(scope.environment)}:${encodeURIComponent(scope.householdId)}:${encodeURIComponent(scope.actor)}`;
  const unreadable = new Set();
  return {
    load(scope) {
      try {
        const raw = (storage || globalThis.localStorage)?.getItem(key(scope));
        if (!raw) return null;
        const value = JSON.parse(raw);
        if (value.version !== 1 || !value.draft || typeof value.draft !== 'object') throw new Error();
        return value.draft;
      } catch { unreadable.add(key(scope)); throw new BillingClientError('Your unfinished entries could not be restored. Existing browser storage has not been replaced.', 'DRAFT_STORAGE'); }
    },
    save(scope, draft) {
      try { const target = storage || globalThis.localStorage; if (!target || unreadable.has(key(scope))) throw new Error(); target.setItem(key(scope), JSON.stringify({ version: 1, draft })); }
      catch { throw new BillingClientError('Browser saving is unavailable. Your entries remain open here; keep this page open until you save successfully.', 'DRAFT_STORAGE'); }
    },
  };
}
export function billingRoute(props = {}) {
  const aliases = { overview: 'home', 'bill-add': 'bills', 'bill-detail': 'bills', 'invoice-detail': 'bills', reimbursements: 'balances', people: 'household', splitting: 'household', settings: 'household', account: 'household' };
  const allowed = ['home', 'bills', 'attendance', 'balances', 'household', 'notifications'];
  const section = aliases[props.section] || (allowed.includes(props.section) ? props.section : 'home');
  return { section, addBill: props.section === 'bill-add',
    periodQuery: props.billId ? { billId: String(props.billId) } : props.invoiceId ? { invoiceId: String(props.invoiceId) } : null,
    memberId: props.residentId || '', recipientId: props.recipientId || '', action: props.action || '' };
}
const formByCommand = { createInvoice: 'composer', confirmAttendance: 'attendance', recordTransfer: 'transfer', recordHistoricalTransfer: 'transfer',
  recordProviderPayment: 'provider', correctProviderPayment: 'provider', updateBill: 'edit', reviewImportedInvoice: 'imported', setPolicy: 'policy',
  resolveChecklist: 'notDue', changeInvoiceMonth: 'monthChange', confirmHistoricalCount: 'correction', rejectTransfer: 'correction', reverseTransfer: 'correction' };
export function captureBillingFormReviews(draft, revision, { restored = false } = {}) {
  for (const key of billingFormKeys) if (draft[key] && !Object.hasOwn(draft[key], 'reviewedRevision')) draft[key].reviewedRevision = restored ? null : revision;
  if (draft.checklist && draft.checklistReviewedRevision === undefined) draft.checklistReviewedRevision = restored ? null : revision;
}
export function acknowledgeBillingFormReviews(draft, revision) {
  for (const key of billingFormKeys) if (draft[key]) draft[key].reviewedRevision = revision;
  for (const form of Object.values(draft.attendanceEdits || {})) form.reviewedRevision = revision;
  if (draft.checklist) draft.checklistReviewedRevision = revision;
}
export function acknowledgeSavedBillingForm(draft, fields, revision) {
  const form = draft[formByCommand[fields.type]];
  if (form) form.reviewedRevision = revision;
  if (fields.type === 'setExpectedBills' && draft.checklist) draft.checklistReviewedRevision = revision;
}
export function prepareBillingCommand(draft, context, input, makeId = newBillingId) {
  const { reviewedRevision: _formMetadata, ...fields } = input;
  if (draft.pending) {
    if (JSON.stringify(draft.pendingFields) !== JSON.stringify(fields)) throw new BillingClientError('An earlier save is unconfirmed. Retry it or reload and review before changing the request.', 'PENDING_SAVE');
    return clone(draft.pending);
  }
  const form = draft[formByCommand[fields.type]];
  const reviewed = form ? form.reviewedRevision : fields.type === 'setExpectedBills' && draft.checklist ? draft.checklistReviewedRevision : context.household.revision;
  if (!Number.isSafeInteger(reviewed) || reviewed !== context.household.revision) {
    throw new BillingClientError('Saved records changed since this form was prepared. Reload the records and review your retained entries before saving.', 'CONFLICT', 409);
  }
  draft.pendingFields = clone(fields);
  draft.pending = { ...clone(fields), commandId: makeId('command'), householdId: context.household.id, expectedRevision: reviewed };
  return clone(draft.pending);
}
export function invoiceCharge(makeId = newBillingId) {
  return { id: makeId('bill'), presetRowId: makeId('preset-row'), category: 'electricity', amount: '', fixedAmount: false, useShared: true, details: null };
}
export function operationalBills(bills, periods) {
  return bills.filter(bill => bill.sourceKind !== 'workbook').map(bill => ({ ...bill, billingMonth: bill.billingMonth || periods.find(period => period.id === bill.periodId)?.month }));
}
export function createInvoiceComposer({ actor, members, bills = [], periods = [], month = currentSingaporeMonth(), makeId = newBillingId }) {
  const options = servicePeriodSuggestions(operationalBills(bills, periods), month);
  const source = options.length === 1 ? options[0] : null;
  return { id: makeId('invoice'), presetId: makeId('preset'), billingMonth: month, start: source?.start || '', end: source?.end || '',
    periodSource: source ? { ...source, untouched: true } : null, taxBasis: 'inclusive',
    participantIds: members.filter(member => member.current !== false && member.active !== false && (!member.tenancyEnd || member.tenancyEnd >= todayInSingapore())).map(member => member.id),
    payerId: actor, paidOn: todayInSingapore(), reference: '', rows: [invoiceCharge(makeId)] };
}
export function repeatInvoiceComposer({ invoice, bills, presets = [], ...options }) {
  const result = createInvoiceComposer({ ...options, bills, month: shiftMonth(invoice.billingMonth || options.periods.find(period => period.id === invoice.periodId)?.month, 1) });
  const children = bills.filter(bill => bill.invoiceId === invoice.id).sort((a, b) => (a.position || 0) - (b.position || 0));
  if (!children.length || children.some(bill => bill.sourceKind === 'workbook')) throw new BillingClientError('Only new operational invoices can be repeated.');
  const preset = presets.find(row => row.id === invoice.entryPresetId), current = new Set(result.participantIds);
  result.presetId = preset?.id || result.presetId;
  result.rows = children.map(bill => {
    const settings = preset?.rows?.find(row => row.sourceBillId === bill.id || row.id === bill.entryPresetRowId);
    const participants = (settings?.participantIds || bill.participantIds).filter(id => current.has(id));
    return { ...invoiceCharge(options.makeId), ...(settings?.id ? { presetRowId: settings.id } : {}), sourceBillId: bill.id, category: bill.category, fixedAmount: settings?.fixedAmount === true,
      amount: settings?.fixedAmount ? String(settings.amount) : '', previousAmount: String(settings?.amount ?? bill.amount),
      useShared: false, details: { start: result.start, end: result.end, taxBasis: settings?.taxBasis || bill.taxBasis || 'inclusive', participantIds: participants },
      suggestedPeriod: nextServicePeriod(bill.start, bill.end) };
  });
  result.rosterReviewRequired = children.some(bill => bill.participantIds.some(id => !current.has(id)))
    || children.some(bill => bill.participantIds.length !== current.size);
  result.repeatSourceId = invoice.id;
  result.repeatFingerprint = invoice.repeatFingerprint;
  return result;
}
export function invoiceComposerErrors(form) {
  const errors = {};
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(form.billingMonth || '')) errors.billingMonth = 'Choose a billing month.';
  if (dateRangeError(form.paidOn, form.paidOn)) errors.paidOn = 'Enter the actual provider payment date.';
  if (!form.payerId) errors.payerId = 'Choose who paid the provider.';
  if (form.rosterReviewRequired) errors.roster = 'Review the changed participant selection before saving.';
  if (form.repeatSourceId && typeof form.repeatFingerprint !== 'string') errors.repeat = 'Reload the source invoice before preparing its repeat.';
  if (!form.rows?.length) errors.rows = 'Add at least one charge.';
  for (const row of form.rows || []) {
    const details = row.useShared ? form : row.details || {};
    if (!billCategories.includes(row.category)) errors[`${row.id}-category`] = 'Choose a category.';
    try {
      if (typeof row.amount !== 'string' || !row.amount.trim()) throw new Error('Missing amount');
      amountCents(row.amount, details.taxBasis || 'inclusive');
    } catch { errors[`${row.id}-amount`] = 'Enter a valid amount.'; }
    if (dateRangeError(details.start, details.end)) errors[`${row.id}-dates`] = 'Enter a valid service start and end date.';
    if (!details.participantIds?.length) errors[`${row.id}-participants`] = 'Choose at least one participant.';
  }
  return errors;
}
export function composerCommand(form) {
  if (Object.keys(invoiceComposerErrors(form)).length) throw new BillingClientError('Review the highlighted bill details.', 'VALIDATION', 422);
  const bills = form.rows.map(row => {
    const details = row.useShared ? form : row.details;
    return { id: row.id, category: row.category, amount: row.amount, taxBasis: details.taxBasis,
      start: details.start, end: details.end, participantIds: [...details.participantIds], entryPresetRowId: row.presetRowId };
  });
  return { type: 'createInvoice', invoice: { id: form.id, billingMonth: form.billingMonth, payerId: form.payerId, paidOn: form.paidOn,
    reference: form.reference, bills, entryPreset: { id: form.presetId,
      ...(form.repeatSourceId ? { sourceInvoiceId: form.repeatSourceId, sourceFingerprint: form.repeatFingerprint } : {}),
      rows: bills.map((bill, index) => ({ id: form.rows[index].presetRowId, billId: bill.id, fixedAmount: form.rows[index].fixedAmount,
        ...(form.rows[index].sourceBillId ? { sourceBillId: form.rows[index].sourceBillId } : {}) })) } } };
}
export function transferAllocations(rows) {
  const allocations = [];
  for (const row of rows) {
    if (row.amount === '' || Number(row.amount) === 0) continue;
    const value = amountCents(row.amount, 'inclusive');
    if (!Number.isSafeInteger(row.remainingCents) || value <= 0 || value > row.remainingCents) throw new BillingClientError('An allocation exceeds the outstanding amount.', 'VALIDATION', 422);
    allocations.push({ obligationId: row.id, amountCents: value });
  }
  if (!allocations.length) throw new BillingClientError('Enter at least one payment amount.', 'VALIDATION', 422);
  return { allocations, amountCents: allocations.reduce((sum, row) => sum + row.amountCents, 0) };
}
export function historicalReceiptForms(review, makeId = newBillingId) {
  const groups = new Map();
  for (const task of review.historicalReconciliationTasks || []) {
    const key = `${task.memberId}:${task.toId}`;
    if (!groups.has(key)) groups.set(key, { id: makeId('historical-receipt'), fromId: task.memberId, toId: task.toId,
      paidOn: '', reference: '', reason: '', acknowledgeHistoricalExcess: false, rows: [] });
    groups.get(key).rows.push({ invoiceId: task.invoiceId, periodId: task.periodId, chargeCents: task.chargeCents, amount: '' });
  }
  return [...groups.values()];
}
export function historicalPublication(receipts = [], reviews = []) {
  const totals = new Map(), transfers = [];
  for (const form of receipts) {
    const selected = form.rows.filter(row => row.amount !== '' && Number(row.amount) !== 0);
    if (!selected.length) continue;
    if (dateRangeError(form.paidOn, form.paidOn)) throw new BillingClientError('Enter the actual date for each historical receipt.', 'VALIDATION', 422);
    if (!form.reason?.trim()) throw new BillingClientError('Enter a reconciliation reason for each historical receipt.', 'VALIDATION', 422);
    const allocations = selected.map(row => {
      const cents = amountCents(row.amount, 'inclusive');
      if (!cents) throw new BillingClientError('Enter the actual amount received.', 'VALIDATION', 422);
      const key = `${form.fromId}:${form.toId}:${row.invoiceId}`;
      const total = (totals.get(key) || 0) + cents; totals.set(key, total);
      if (total > row.chargeCents && !form.acknowledgeHistoricalExcess) throw new BillingClientError('Review the actual excess receipt and acknowledge its separate refund before publishing.', 'VALIDATION', 422);
      return { invoiceId: row.invoiceId, amountCents: cents };
    });
    transfers.push({ id: form.id, fromId: form.fromId, toId: form.toId, paidOn: form.paidOn, reference: form.reference || '', reason: form.reason.trim(),
      amountCents: allocations.reduce((sum, row) => sum + row.amountCents, 0), allocations, acknowledgeHistoricalExcess: form.acknowledgeHistoricalExcess === true });
  }
  const historicalReviews = reviews.filter(row => row.receiptIds?.length).map(row => {
    if (!row.reason?.trim()) throw new BillingClientError('Explain the review of the existing receipt.', 'VALIDATION', 422);
    return { memberId: row.memberId, invoiceId: row.invoiceId, receiptIds: [...row.receiptIds], reason: row.reason.trim() };
  });
  return { historicalTransfers: transfers, historicalReviews };
}
export function money(cents) { return new Intl.NumberFormat('en-SG', { style: 'currency', currency: 'SGD' }).format(Number(cents || 0) / 100); }
