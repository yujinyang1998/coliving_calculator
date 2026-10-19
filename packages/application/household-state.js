import { amountCents, billDays } from '../calculation/manual-billing.js';
import { summarizeSettlement } from '../calculation/settlement.js';
import { normalizePresentDates } from './household-billing.js';
import { requireMonth } from './billing-month.js';
import { validateImportedState } from './imported-history.js';

const fail = () => { throw new Error('Invalid saved household data; existing browser data was not replaced'); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
const cents = value => Number.isSafeInteger(value) && value >= 0 && value <= 100000000;
const weight = value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000;
const shortText = value => typeof value === 'string' && value.length <= 200;
const validRevision = (value, current) => Number.isSafeInteger(value) && value >= 1 && value <= current;
function ids(rows) {
  if (!Array.isArray(rows) || rows.some(row => !object(row) || !id(row.id)) || new Set(rows.map(row => row.id)).size !== rows.length) fail();
  return new Set(rows.map(row => row.id));
}
function policy(value, methods) {
  if (!object(value) || !methods.includes(value.method)) fail();
  if (value.roomSplits !== undefined) {
    if (!object(value.roomSplits)) fail();
    for (const [roomId, weights] of Object.entries(value.roomSplits)) {
      if (!id(roomId) || !object(weights) || !Object.keys(weights).length || Object.keys(weights).some(key => !id(key))
        || Object.values(weights).some(value => !weight(value)) || !Object.values(weights).reduce((n, value) => n + value, 0)) fail();
    }
  } else if (![value.splitA, value.splitB].every(weight) || value.splitA + value.splitB === 0) fail();
}
function attendance(bill) {
  if (!['manual', 'dates'].includes(bill.attendanceMode) || !object(bill.attendance) || !object(bill.attendanceEntries)) fail();
  if (Object.keys(bill.attendance).some(key => !bill.participantIds.includes(key)) || Object.keys(bill.attendanceEntries).some(key => !bill.participantIds.includes(key))) fail();
  for (const residentId of bill.participantIds) {
    const days = bill.attendance[residentId];
    // A shortened draft may legitimately need review; do not reject historical
    // counts solely because they now exceed the new period's length.
    if (!Number.isInteger(days) || days < 0 || days > 366) fail();
    const entry = bill.attendanceEntries[residentId];
    if (bill.attendanceMode === 'dates' && !entry) fail();
    if (entry) {
      if (!object(entry) || !['missing', 'submitted', 'review'].includes(entry.status)) fail();
      const canonical = normalizePresentDates(entry.presentDates, bill);
      if (JSON.stringify(canonical) !== JSON.stringify(entry.presentDates) || (entry.status === 'missing' && canonical.length)) fail();
      if (bill.attendanceMode === 'dates' && days !== canonical.length) fail();
    }
  }
}
function calculation(value, bill, residents) {
  if (!object(value) || !cents(value.amountCents) || !object(value.shares) || value.amountCents !== amountCents(bill.amount, bill.taxBasis)) fail();
  if (Object.keys(value.shares).length !== bill.participantIds.length || bill.participantIds.some(key => !Object.hasOwn(value.shares, key))
    || Object.entries(value.shares).some(([key, amount]) => !residents.has(key) || !cents(amount))
    || Object.values(value.shares).reduce((n, amount) => n + amount, 0) !== value.amountCents) fail();
  if (value.lines !== undefined && (!Array.isArray(value.lines) || value.lines.some(line => !object(line) || !residents.has(line.memberId) || !id(line.roomId) || !cents(line.amountCents)))) fail();
  for (const key of ['members', 'rooms']) if (value[key] !== undefined && (!Array.isArray(value[key]) || value[key].some(row => !object(row) || !id(row.id) || !cents(row.amountCents)))) fail();
}

/** Validate saved shape and immutable ledger relationships before Vue sees it.
 * Draft calculation errors remain reviewable, rather than being discarded. */
export function validateSavedHousehold(state, categories, methods) {
  if (!object(state) || !id(state.id) || !id(state.createdBy) || !id(state.primaryOwnerId) || state.schemaVersion !== 5
    || !Number.isSafeInteger(state.revision) || state.revision < 0 || !object(state.policies)) fail();
  const members = ids(state.members), residents = ids(state.residents), bills = ids(state.bills);
  const invoices = ids(state.invoices), presets = ids(state.entryPresets), groupedBills = new Set();
  for (const invoice of state.invoices) {
    if (bills.has(invoice.id) || !Array.isArray(invoice.billIds) || !invoice.billIds.length || invoice.billIds.length > 100) fail();
    if (invoice.entryPresetId !== undefined) {
      if (!presets.has(invoice.entryPresetId) || !Array.isArray(invoice.entryPresetRowIds) || invoice.entryPresetRowIds.length !== invoice.billIds.length
        || invoice.entryPresetRowIds.some(key => !id(key)) || new Set(invoice.entryPresetRowIds).size !== invoice.entryPresetRowIds.length) fail();
    } else if (invoice.entryPresetRowIds !== undefined) fail();
    let month;
    for (const billId of invoice.billIds) {
      if (!bills.has(billId) || invoices.has(billId) || groupedBills.has(billId)) fail();
      groupedBills.add(billId);
      const bill = state.bills.find(row => row.id === billId);
      requireMonth(bill.billingMonth);
      if (month !== undefined && month !== bill.billingMonth) fail();
      month = bill.billingMonth;
    }
  }
  const presetRows = new Set();
  for (const preset of state.entryPresets) {
    const latest = state.invoices.find(invoice => invoice.id === preset.lastInvoiceId);
    if (preset.version !== 1 || !(invoices.has(preset.sourceInvoiceId) || bills.has(preset.sourceInvoiceId) && !groupedBills.has(preset.sourceInvoiceId))
      || !latest || latest.entryPresetId !== preset.id || !Array.isArray(preset.rows) || preset.rows.length !== latest.billIds.length
      || !Array.isArray(preset.roster) || !preset.roster.length || preset.roster.some(row => !object(row) || !residents.has(row.id) || !id(row.roomId))
      || new Set(preset.roster.map(row => row.id)).size !== preset.roster.length) fail();
    ids(preset.rows);
    for (const [index, row] of preset.rows.entries()) {
      if (presetRows.has(row.id) || !bills.has(row.originBillId) || row.sourceBillId !== latest.billIds[index] || row.id !== latest.entryPresetRowIds[index]
        || typeof row.fixedAmount !== 'boolean' || !categories.includes(row.category) || !Array.isArray(row.participantIds) || !row.participantIds.length
        || row.participantIds.some(key => !residents.has(key)) || new Set(row.participantIds).size !== row.participantIds.length) fail();
      presetRows.add(row.id); amountCents(row.amount, row.taxBasis); billDays(row);
    }
  }
  if (state.members.some(m => !['owner', 'resident'].includes(m.role) || typeof m.active !== 'boolean')
    || !state.members.some(m => m.id === state.primaryOwnerId && m.active && m.role === 'owner')) fail();
  const linked = state.residents.filter(r => r.accountId !== null);
  if (state.residents.some(r => !id(r.roomId) || !shortText(r.name) || !r.name.trim() || (r.accountId !== null && !members.has(r.accountId)))
    || new Set(linked.map(r => r.accountId)).size !== linked.length) fail();
  if (Object.keys(state.policies).some(category => !categories.includes(category))) fail();
  for (const category of categories) policy(state.policies[category], methods);
  for (const bill of state.bills) {
    if (!categories.includes(bill.category) || !['draft', 'finalized'].includes(bill.status) || !members.has(bill.createdBy) || !members.has(bill.lastEditedBy)
      || !Array.isArray(bill.participantIds) || !bill.participantIds.length || new Set(bill.participantIds).size !== bill.participantIds.length
      || bill.participantIds.some(key => !residents.has(key)) || (bill.billingMonth !== undefined && typeof bill.billingMonth !== 'string')) fail();
    amountCents(bill.amount, bill.taxBasis); billDays(bill); attendance(bill);
    if (bill.status === 'finalized') {
      if (!object(bill.snapshot)) fail(); policy(bill.snapshot.policy, methods); calculation(bill.snapshot.calculation, bill, residents);
      if (!object(bill.snapshot.attendance) || JSON.stringify(bill.snapshot.attendance) !== JSON.stringify(bill.attendance)) fail();
      if (bill.snapshot.version === 2) {
        const saved = bill.snapshot.inputs;
        if (!object(saved) || saved.amount !== bill.amount || saved.taxBasis !== bill.taxBasis || saved.start !== bill.start || saved.end !== bill.end
          || saved.billingMonth !== bill.billingMonth || saved.attendanceMode !== bill.attendanceMode
          || JSON.stringify(saved.participantIds) !== JSON.stringify(bill.participantIds) || !Array.isArray(saved.residents)
          || !object(bill.snapshot.attendanceEntries) || JSON.stringify(bill.snapshot.attendanceEntries) !== JSON.stringify(bill.attendanceEntries)) fail();
        ids(saved.residents);
        if (saved.residents.length !== bill.participantIds.length || saved.residents.some(r => !bill.participantIds.includes(r.id)
          || !id(r.roomId) || !shortText(r.name) || !r.name.trim() || (r.accountId !== null && !members.has(r.accountId)))) fail();
      }
    }
  }
  ids(state.billPayments); const funded = new Set();
  for (const payment of state.billPayments) {
    if (!bills.has(payment.billId) || !residents.has(payment.payerId) || !cents(payment.amountCents) || !['confirmed', 'reversed'].includes(payment.status)
      || !members.has(payment.recordedBy) || !shortText(payment.reference) || !Array.isArray(payment.history)) fail();
    billDays({ start: payment.paidOn, end: payment.paidOn });
    for (const event of payment.history) {
      if (!object(event) || !members.has(event.actor) || !validRevision(event.revision, state.revision) || !shortText(event.reason) || !event.reason.trim()
        || !object(event.before) || !cents(event.before.amountCents)) fail();
      billDays({ start: event.before.paidOn, end: event.before.paidOn });
    }
    if (payment.status === 'confirmed') { if (funded.has(payment.billId)) fail(); funded.add(payment.billId); }
  }
  ids(state.reimbursements);
  for (const transfer of state.reimbursements) {
    if (!residents.has(transfer.fromId) || !residents.has(transfer.toId) || transfer.fromId === transfer.toId || !cents(transfer.amountCents) || !transfer.amountCents
      || !['pending', 'confirmed', 'cancelled', 'rejected', 'reversed'].includes(transfer.status) || !members.has(transfer.recordedBy) || !shortText(transfer.reference)
      || !Array.isArray(transfer.allocations) || !transfer.allocations.length || !Array.isArray(transfer.history)
      || transfer.allocations.some(a => !object(a) || !bills.has(a.billId) || !cents(a.amountCents) || !a.amountCents)
      || new Set(transfer.allocations.map(a => a.billId)).size !== transfer.allocations.length
      || transfer.allocations.reduce((n, a) => n + a.amountCents, 0) !== transfer.amountCents) fail();
    billDays({ start: transfer.paidOn, end: transfer.paidOn });
    if (!transfer.history.length) fail();
    for (const event of transfer.history) {
      if (!object(event) || !['pending', 'confirmed', 'cancelled', 'rejected', 'reversed'].includes(event.status)
        || !members.has(event.actor) || !validRevision(event.revision, state.revision) || !shortText(event.reason)) fail();
    }
    if (transfer.history.at(-1).status !== transfer.status) fail();
  }
  if (!Array.isArray(state.history) || state.history.some(entry => !object(entry) || !members.has(entry.actor) || typeof entry.type !== 'string'
    || !validRevision(entry.revision, state.revision) || (entry.reason !== undefined && !shortText(entry.reason))
    || (entry.before !== undefined && !object(entry.before)) || (entry.after !== undefined && !object(entry.after)))) fail();
  ids(state.appliedCommands);
  if (state.appliedCommands.some(entry => !members.has(entry.actor) || typeof entry.payload !== 'string' || !Number.isSafeInteger(entry.revision) || entry.revision < 1 || entry.revision > state.revision)) fail();
  const finalized = state.bills.filter(b => b.status === 'finalized'), finalIds = new Set(finalized.map(b => b.id));
  summarizeSettlement({ members: [...residents], bills: finalized.map(b => ({ id: b.id, amountCents: b.snapshot.calculation.amountCents, shares: b.snapshot.calculation.shares })),
    billPayments: state.billPayments.filter(p => p.status === 'confirmed' && finalIds.has(p.billId)),
    reimbursements: state.reimbursements.map(t => ({ ...t, status: ['cancelled', 'rejected'].includes(t.status) ? 'reversed' : t.status })) });
  validateImportedState(state);
  return state;
}
