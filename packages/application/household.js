import { amountCents, billDays } from '../calculation/manual-billing.js';
import { summarizeSettlement } from '../calculation/settlement.js';
import { requireMonth } from './billing-month.js';
import { billingMethods, attendanceRequired, normalizePresentDates, calculateHouseholdBill, roomSplitsFor } from './household-billing.js';
import { validateSavedHousehold } from './household-state.js';
import { saveInvoiceEntryPreset, refreshBillEntryPreset } from './entry-presets.js';
import { createExactValueCache } from './exact-value-cache.js';
import { importedCommandTypes, applyImportedCommand, importedPeriodView, importedSettlement, workbookImportPayload, validateImportedState } from './imported-history.js';
export { importedPeriodView, importedSettlement, importedParties, importedFingerprint, workbookImportPayload } from './imported-history.js';
export { invoiceEntryFingerprint, invoiceEntryPreset } from './entry-presets.js';
export const categories = ['electricity', 'water', 'gas', 'refuse', 'internet'];
const clone = value => JSON.parse(JSON.stringify(value));
const validatedHouseholds = createExactValueCache({ maxEntries: 16, maxBytes: 8 * 1024 * 1024 });
function identifier(value) { if (typeof value !== 'string' || !/^[\w-]{1,64}$/.test(value)) throw new Error('Invalid identifier'); }
function text(value) { if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new Error('Invalid name or reason'); }
function reference(value = '') { if (typeof value !== 'string' || value.length > 200) throw new Error('Invalid payment reference'); return value.trim(); }
function date(value) { billDays({ start: value, end: value }); }
function member(state, actor) {
  const found = state.members.find(m => m.id === actor && m.active);
  if (!found || !['owner', 'resident'].includes(found.role)) throw new Error('Forbidden: active household membership required');
  return found;
}
const policyFor = (state, bill) => bill.status === 'finalized' ? bill.snapshot.policy : state.policies[bill.category];
const activePayment = (state, billId) => state.billPayments.find(p => p.billId === billId && p.status === 'confirmed');
function syncFunding(state, bill) {
  const payment = activePayment(state, bill.id);
  bill.payerId = payment?.payerId || null; bill.paidCents = payment?.amountCents || 0; bill.paidOn = payment?.paidOn || '';
}
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}
function fingerprint(command) {
  const { expectedRevision, commandId, ...payload } = command;
  if (command.type === 'importWorkbook') {
    const source = workbookImportPayload(command.source || command.dataset);
    delete payload.source; delete payload.dataset; payload.sourceFingerprint = source.fingerprint;
  }
  return JSON.stringify(stable(payload));
}

/** Versioned, non-destructive upgrade. Historical manual counts never become invented dates. */
export function upgradeHouseholdState(input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.bills) || !Array.isArray(input.members) || !Array.isArray(input.residents)
    || !input.policies || !Number.isSafeInteger(input.revision) || input.revision < 0 || (input.schemaVersion !== undefined && ![1, 2, 3, 4, 5].includes(input.schemaVersion))) throw new Error('Unsupported or invalid saved household');
  // Only the exact complete input can reuse successful normalization and
  // validation. Roles, revision, receipts, source records and private inputs
  // are all in this key; any change must validate again. Cached strings return
  // a fresh object, never shared mutable state or a cached permission decision.
  const serialized = JSON.stringify(input), cached = validatedHouseholds.get(serialized);
  if (cached !== undefined) return JSON.parse(cached);
  const state = JSON.parse(serialized); identifier(state.id);
  const legacy = state.schemaVersion === undefined || state.schemaVersion === 1;
  if (legacy) state.schemaVersion = 2;
  if (legacy) { state.history ??= []; state.appliedCommands ??= []; state.reimbursements ??= []; }
  if (legacy && state.billPayments === undefined) state.billPayments = state.bills.filter(b => b && b.payerId && b.paidOn).map(b => ({
    id: `legacy-${b.id}`, billId: b.id, payerId: b.payerId, amountCents: b.paidCents, paidOn: b.paidOn,
    reference: '', status: 'confirmed', recordedBy: b.createdBy, history: [] }));
  for (const bill of state.bills) {
    if (!bill || typeof bill !== 'object') throw new Error('Invalid saved bill');
    if (legacy) { bill.attendanceMode ??= 'manual'; bill.attendance ??= {}; bill.attendanceEntries ??= {}; }
  }
  // v2 -> v3 adds grouping only. Existing standalone charges, snapshots and ledger
  // identities remain untouched; no historical rows are fabricated or regrouped.
  if (state.schemaVersion === 2) { state.invoices ??= []; state.schemaVersion = 3; }
  // v3 -> v4 adds opt-in entry preferences, leaving all saved financial records
  // and command identities unchanged. Older amounts are not assumed fixed.
  if (state.schemaVersion === 3) { state.entryPresets ??= []; state.schemaVersion = 4; }
  if (state.schemaVersion === 4) {
    state.importedPeriods ??= []; state.importedClaims ??= []; state.importedProviderPayments ??= [];
    state.historicalReconciliations ??= []; state.importedSourceFingerprint ??= ''; state.schemaVersion = 5;
  }
  validateSavedHousehold(state, categories, billingMethods);
  for (const bill of state.bills) syncFunding(state, bill);
  validatedHouseholds.set(serialized, JSON.stringify(state));
  return state;
}

export function createHouseholdDemo() {
  return upgradeHouseholdState({ id: 'demo-household', createdBy: 'A', primaryOwnerId: 'A', revision: 0,
    members: ['A', 'B', 'C', 'D'].map(id => ({ id, role: ['A', 'B'].includes(id) ? 'owner' : 'resident', active: true })),
    residents: ['A', 'B', 'C', 'D'].map((id, index) => ({ id, name: ['Alex', 'Blair', 'Casey', 'Drew'][index], accountId: id, roomId: ['A', 'B'].includes(id) ? 'shared' : `room-${id}` })),
    policies: Object.fromEntries(categories.map(category => [category, { method: category === 'electricity' ? 'room-max-days' : category === 'refuse' ? 'equal-rooms' : category === 'internet' ? 'equal-people' : 'person-days', splitA: 1, splitB: 1 }])),
    bills: [{ id: 'water', billingMonth: '2026-01', category: 'water', amount: '100.00', taxBasis: 'inclusive', start: '2026-01-01', end: '2026-01-31',
      participantIds: ['A', 'B', 'C', 'D'], attendance: { A: 30, B: 30, C: 30, D: 30 }, status: 'draft',
      createdBy: 'A', payerId: 'A', lastEditedBy: 'A', paidCents: 10000, paidOn: '2026-02-01' }], history: [] });
}

function settlement(state) {
  const finalized = state.bills.filter(b => b.status === 'finalized'), ids = new Set(finalized.map(b => b.id));
  return summarizeSettlement({ members: state.residents.map(r => r.id),
    bills: finalized.map(b => ({ id: b.id, amountCents: b.snapshot.calculation.amountCents, shares: b.snapshot.calculation.shares })),
    billPayments: state.billPayments.filter(p => p.status === 'confirmed' && ids.has(p.billId)),
    reimbursements: state.reimbursements.filter(r => ['pending', 'confirmed', 'reversed'].includes(r.status)) });
}
function requireOwnResident(state, actor) {
  const rows = state.residents.filter(r => r.accountId === actor);
  if (rows.length !== 1) throw new Error('A single linked resident record is required');
  return rows[0];
}
function appendPayment(state, bill, actor, paidOn, paymentReference = '') {
  if (activePayment(state, bill.id)) throw new Error('A full provider payment already exists');
  date(paidOn); const payer = requireOwnResident(state, actor);
  const total = bill.status === 'finalized' ? bill.snapshot.calculation.amountCents : amountCents(bill.amount, bill.taxBasis);
  state.billPayments.push({ id: `payment-${state.revision + 1}-${state.billPayments.length}`, billId: bill.id, payerId: payer.id,
    amountCents: total, paidOn, reference: reference(paymentReference), status: 'confirmed', recordedBy: actor, history: [] });
  syncFunding(state, bill);
}
function selectedBills(state, billIds) {
  if (!Array.isArray(billIds) || !billIds.length || billIds.length > 100 || new Set(billIds).size !== billIds.length) throw new Error('Choose distinct bill IDs for this action');
  return billIds.map(id => {
    identifier(id);
    const bill = state.bills.find(b => b.id === id);
    if (!bill) throw new Error('Unknown bill in selected charges');
    return bill;
  });
}
function invoiceFor(state, invoiceId) {
  identifier(invoiceId);
  const invoice = state.invoices.find(row => row.id === invoiceId);
  if (invoice) return invoice;
  if (state.bills.some(b => b.id === invoiceId) && !state.invoices.some(row => row.billIds.includes(invoiceId))) return { id: invoiceId, billIds: [invoiceId], standalone: true };
  throw new Error('Unknown invoice');
}
function addBill(state, actor, b, { invoice = false } = {}) {
  requireMonth(b?.billingMonth); identifier(b?.id);
  if (state.bills.length >= 100 || state.bills.some(x => x.id === b.id) || state.invoices.some(x => x.id === b.id) || importedIdentity(state, b.id) || !categories.includes(b.category)) throw new Error('Invalid or duplicate bill');
  const participants = b.participantIds ?? state.residents.map(r => r.id);
  if (!Array.isArray(participants) || !participants.length || new Set(participants).size !== participants.length || participants.some(id => !state.residents.some(r => r.id === id))) throw new Error('Invalid participants');
  if (b.paid !== undefined && typeof b.paid !== 'boolean') throw new Error('Choose paid or unpaid');
  const legacy = !invoice && b.paid === undefined && !!b.paidOn;
  const bill = { id: b.id, billingMonth: b.billingMonth, category: b.category, amount: b.amount, taxBasis: b.taxBasis || 'inclusive', start: b.start, end: b.end,
    createdBy: actor, lastEditedBy: actor, status: 'draft', participantIds: clone(participants), attendanceMode: legacy ? 'manual' : 'dates',
    attendance: Object.fromEntries(participants.map(id => [id, 0])), attendanceEntries: Object.fromEntries(participants.map(id => [id, { presentDates: [], status: 'missing' }])) };
  amountCents(bill.amount, bill.taxBasis); billDays(bill); state.bills.push(bill);
  if (b.paid === true || legacy) appendPayment(state, bill, actor, b.paidOn, b.reference); else syncFunding(state, bill);
  return bill;
}
function importedIdentity(state, id) {
  return state.importedPeriods.some(period => period.invoices.some(invoice => invoice.id === id) || categories.some(category => `${period.id}-${category}` === id));
}
function finalizeBill(state, bill, actor) {
  if (bill.status !== 'draft') throw new Error('Statement finalized: charge edits are locked');
  requireMonth(bill.billingMonth);
  const policy = policyFor(state, bill), result = calculateHouseholdBill(state, bill, policy), payment = activePayment(state, bill.id);
  if (payment && result.amountCents !== payment.amountCents) throw new Error('Resolve funding mismatch before finalizing');
  bill.snapshot = { version: 2, calculation: result, policy: clone(policy), attendance: clone(bill.attendance), attendanceEntries: clone(bill.attendanceEntries),
    inputs: { amount: bill.amount, taxBasis: bill.taxBasis, billingMonth: bill.billingMonth, start: bill.start, end: bill.end,
      participantIds: clone(bill.participantIds), residents: clone(state.residents.filter(r => bill.participantIds.includes(r.id))), attendanceMode: bill.attendanceMode },
    finalizedBy: actor, finalizedRevision: state.revision + 1 };
  bill.status = 'finalized';
}
const batchTypes = ['createInvoice', 'changeInvoiceMonth', 'submitAttendanceForBills', 'finalizeBills', 'recordInvoicePayment'];
function batchHistory(state, command) {
  const invoiceId = command.invoiceId || command.invoice?.id;
  const invoice = state.invoices.find(row => row.id === invoiceId);
  const billIds = command.billIds || invoice?.billIds || command.invoice?.bills?.map(b => b?.id) || (command.invoiceId ? [command.invoiceId] : []);
  const presetId = command.invoice?.entryPreset?.id || invoice?.entryPresetId;
  return { invoice: clone(invoice || null), bills: clone(state.bills.filter(b => billIds.includes(b.id))), billPayments: clone(state.billPayments.filter(p => billIds.includes(p.billId))),
    entryPreset: clone(state.entryPresets.find(preset => preset.id === presetId) || null) };
}
function validateAllocations(state, fromId, toId, allocations) {
  if (!Array.isArray(allocations) || !allocations.length || allocations.length > 100) throw new Error('Choose reimbursement allocations');
  const seen = new Set(), obligations = settlement(state).obligations;
  let total = 0;
  for (const allocation of allocations) {
    if (!allocation || typeof allocation !== 'object' || Array.isArray(allocation)) throw new Error('Invalid reimbursement allocation');
    identifier(allocation.billId);
    if (seen.has(allocation.billId)) throw new Error('Duplicate reimbursement bill allocation');
    seen.add(allocation.billId);
    if (!Number.isSafeInteger(allocation.amountCents) || allocation.amountCents <= 0 || allocation.amountCents > 100000000) throw new Error('Reimbursement allocation must be positive cents');
    const debt = obligations.find(o => o.billId === allocation.billId && o.fromId === fromId && o.toId === toId);
    if (!debt) throw new Error('Unknown reimbursement obligation');
    if (allocation.amountCents > debt.remainingCents) throw new Error('Reimbursement exceeds outstanding obligation');
    total += allocation.amountCents;
  }
  if (total > 100000000) throw new Error('Reimbursement amount limit exceeded');
  return total;
}

/** Pure local workflow; future APIs must obtain actor/state from trusted storage/session. */
export function execute(input, actor, command) {
  if (!command || typeof command !== 'object' || Array.isArray(command) || typeof command.type !== 'string') throw new Error('Invalid command');
  const state = upgradeHouseholdState(input), caller = member(state, actor);
  if (command.householdId !== state.id) throw new Error('Forbidden: household mismatch');
  if (command.commandId !== undefined) {
    identifier(command.commandId);
    const previous = state.appliedCommands.find(c => c.id === command.commandId);
    if (previous) {
      if (previous.actor !== actor || previous.payload !== fingerprint(command)) throw new Error('Command ID reused with different request');
      return state;
    }
  }
  if (command.expectedRevision !== state.revision) throw new Error('Conflict: reload current revision');
  const owner = caller.role === 'owner';
  if ([...importedCommandTypes, 'editBill', 'setPolicy', 'addBill', 'recordPayment', 'correctPayment', 'finalize', 'memberRole', 'transferPrimary', 'addResident', 'createInvoice', 'changeInvoiceMonth', 'finalizeBills', 'recordInvoicePayment'].includes(command.type) && !owner) throw new Error('Forbidden: owners only');
  if (['memberRole', 'transferPrimary'].includes(command.type) && actor !== state.primaryOwnerId) throw new Error('Forbidden: primary owner only');
  const next = clone(state), target = command.billId ? next.bills.find(b => b.id === command.billId) : null;
  if (command.billId && !target) throw new Error('Unknown bill');
  if (target?.status === 'finalized' && ['editBill', 'attendance', 'correctPayment', 'finalize'].includes(command.type)) throw new Error('Statement finalized: charge edits are locked');
  const imported = importedCommandTypes.includes(command.type);
  const importHistory = value => ({ sourceFingerprint: value.importedSourceFingerprint, periods: value.importedPeriods.length, claims: value.importedClaims.length, providerPayments: value.importedProviderPayments.length, reconciliations: value.historicalReconciliations.length });
  const before = clone(imported ? importHistory(state) : batchTypes.includes(command.type) ? batchHistory(state, command) : target || { primaryOwnerId: state.primaryOwnerId, members: state.members, residents: state.residents, policies: state.policies, reimbursements: state.reimbursements });
  if (imported) { if (!applyImportedCommand(next, actor, command)) return state; }
  else switch (command.type) {
    case 'editBill': {
      if (!target || !command.patch || !Object.keys(command.patch).length) throw new Error('Invalid bill patch');
      for (const key of Object.keys(command.patch)) if (!['amount', 'taxBasis', 'start', 'end', 'billingMonth', 'participantIds'].includes(key)) throw new Error('Invalid bill field');
      if ('billingMonth' in command.patch) {
        requireMonth(command.patch.billingMonth);
        if (command.patch.billingMonth !== target.billingMonth && next.invoices.some(invoice => invoice.billIds.includes(target.id))) throw new Error('Change the invoice billing month for all its charges together');
      }
      if ('participantIds' in command.patch) {
        const ids = command.patch.participantIds;
        if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || ids.some(id => !next.residents.some(r => r.id === id))) throw new Error('Invalid participants');
        target.attendance = Object.fromEntries(ids.map(id => [id, target.attendance[id] ?? 0]));
        target.attendanceEntries = Object.fromEntries(ids.map(id => [id, target.attendanceEntries[id] || { presentDates: [], status: 'missing' }]));
      }
      const changedPeriod = ('start' in command.patch && command.patch.start !== target.start) || ('end' in command.patch && command.patch.end !== target.end);
      Object.assign(target, command.patch); amountCents(target.amount, target.taxBasis); billDays(target);
      if (changedPeriod && target.attendanceMode === 'dates') for (const id of target.participantIds) {
        const entry = target.attendanceEntries[id]; entry.presentDates = entry.presentDates.filter(d => d >= target.start && d <= target.end);
        if (entry.status !== 'missing') entry.status = 'review'; target.attendance[id] = entry.presentDates.length;
      }
      target.lastEditedBy = actor; refreshBillEntryPreset(next, target); break;
    }
    case 'attendance': {
      if (!target) throw new Error('Unknown bill');
      const resident = next.residents.find(r => r.id === command.residentId);
      if (!resident || !target.participantIds.includes(resident.id)) throw new Error('Forbidden: unknown participant');
      if (!owner && resident.accountId !== actor) throw new Error('Forbidden: own attendance only');
      if (resident.accountId !== actor) text(command.reason);
      if (target.attendanceMode === 'dates') {
        const presentDates = normalizePresentDates(command.presentDates, target);
        target.attendanceEntries[resident.id] = { presentDates, status: 'submitted' }; target.attendance[resident.id] = presentDates.length;
      } else {
        if (!Number.isInteger(command.days) || command.days < 0 || command.days > billDays(target)) throw new Error('Invalid days for bill period');
        target.attendance[resident.id] = command.days;
      }
      break;
    }
    case 'submitAttendanceForBills': {
      const resident = requireOwnResident(next, actor);
      if (command.residentId !== resident.id) throw new Error('Forbidden: grouped attendance is for your own resident only');
      const bills = selectedBills(next, command.billIds), first = bills[0];
      for (const bill of bills) {
        if (bill.status !== 'draft' || bill.attendanceMode !== 'dates' || !attendanceRequired(policyFor(next, bill).method)) throw new Error('Grouped attendance requires draft date-based attendance charges');
        if (!bill.participantIds.includes(resident.id)) throw new Error('Forbidden: unknown participant');
        if (bill.start !== first.start || bill.end !== first.end) throw new Error('Grouped attendance requires identical service periods');
      }
      const presentDates = normalizePresentDates(command.presentDates, first);
      for (const bill of bills) {
        bill.attendanceEntries[resident.id] = { presentDates: clone(presentDates), status: 'submitted' }; bill.attendance[resident.id] = presentDates.length;
      }
      break;
    }
    case 'setPolicy': {
      if (!categories.includes(command.category) || !billingMethods.includes(command.method)) throw new Error('Invalid policy');
      const policy = { method: command.method };
      if (command.roomSplits !== undefined) {
        if (!command.roomSplits || typeof command.roomSplits !== 'object' || Array.isArray(command.roomSplits)) throw new Error('Invalid named room weights');
        for (const [roomId, weights] of Object.entries(command.roomSplits)) {
          const people = next.residents.filter(r => r.roomId === roomId);
          if (!people.length || !weights || typeof weights !== 'object' || Array.isArray(weights)
            || Object.keys(weights).some(id => !people.some(p => p.id === id)) || people.some(p => !Object.hasOwn(weights, p.id))
            || Object.values(weights).some(w => !Number.isSafeInteger(w) || w < 0 || w > 1000000) || !Object.values(weights).reduce((n, w) => n + w, 0)) throw new Error('Invalid named room weights');
        }
        policy.roomSplits = clone(command.roomSplits);
      } else {
        if ([command.splitA, command.splitB].some(w => !Number.isInteger(w) || w < 0 || w > 1000000) || command.splitA + command.splitB === 0) throw new Error('Invalid policy');
        policy.splitA = command.splitA; policy.splitB = command.splitB;
      }
      next.policies[command.category] = policy; break;
    }
    case 'addBill': {
      addBill(next, actor, command.bill); break;
    }
    case 'createInvoice': {
      const invoice = command.invoice;
      identifier(invoice?.id); requireMonth(invoice.billingMonth);
      if (next.invoices.some(i => i.id === invoice.id) || next.bills.some(b => b.id === invoice.id) || importedIdentity(next, invoice.id) || !Array.isArray(invoice.bills) || !invoice.bills.length || invoice.bills.length + next.bills.length > 100) throw new Error('Invalid or duplicate invoice');
      if (invoice.paid !== undefined && typeof invoice.paid !== 'boolean') throw new Error('Choose paid or unpaid');
      const billIds = [];
      for (const b of invoice.bills) {
        if (!b || typeof b !== 'object' || Array.isArray(b) || b.id === invoice.id || ['paid', 'paidOn', 'reference', 'payerId', 'paidCents'].some(key => Object.hasOwn(b, key))
          || (b.billingMonth !== undefined && b.billingMonth !== invoice.billingMonth)) throw new Error('Invoice charges use the shared month and payment details');
        const bill = addBill(next, actor, { ...b, billingMonth: invoice.billingMonth, paid: invoice.paid === true, paidOn: invoice.paidOn, reference: invoice.reference }, { invoice: true });
        billIds.push(bill.id);
      }
      const savedInvoice = { id: invoice.id, billIds };
      saveInvoiceEntryPreset(next, savedInvoice, invoice.entryPreset);
      next.invoices.push(savedInvoice); break;
    }
    case 'changeInvoiceMonth': {
      const invoice = invoiceFor(next, command.invoiceId), bills = selectedBills(next, invoice.billIds);
      requireMonth(command.billingMonth);
      if (bills.some(b => b.status !== 'draft')) throw new Error('Invoice billing month is locked after any charge finalizes');
      for (const bill of bills) { bill.billingMonth = command.billingMonth; bill.lastEditedBy = actor; }
      break;
    }
    case 'recordPayment': {
      if (!target) throw new Error('Unknown bill');
      if (['amount', 'amountCents', 'payerId', 'status'].some(key => Object.hasOwn(command, key))) throw new Error('Invalid provider payment fields: only the current owner full payment is supported');
      appendPayment(next, target, actor, command.paidOn, command.reference); break;
    }
    case 'recordInvoicePayment': {
      const invoice = invoiceFor(next, command.invoiceId), bills = selectedBills(next, command.billIds);
      if (['amount', 'amountCents', 'payerId', 'status'].some(key => Object.hasOwn(command, key))) throw new Error('Invalid provider payment fields: only the current owner full payment is supported');
      if (bills.some(b => !invoice.billIds.includes(b.id))) throw new Error('Payment selection contains a charge outside this invoice');
      if (bills.some(b => activePayment(next, b.id))) throw new Error('A selected charge already has a full provider payment');
      const total = bills.reduce((n, b) => n + (b.status === 'finalized' ? b.snapshot.calculation.amountCents : amountCents(b.amount, b.taxBasis)), 0);
      if (!Number.isSafeInteger(command.expectedTotalCents) || command.expectedTotalCents !== total) throw new Error('Provider payment total changed; review the selected charges');
      for (const bill of bills) appendPayment(next, bill, actor, command.paidOn, command.reference);
      break;
    }
    case 'correctPayment': {
      if (!target) throw new Error('Unknown bill'); text(command.reason); date(command.paidOn);
      const payment = activePayment(next, target.id); if (!payment) throw new Error('No provider payment to correct');
      payment.history ||= []; payment.history.push({ actor, revision: state.revision + 1, reason: command.reason, before: { amountCents: payment.amountCents, paidOn: payment.paidOn } });
      payment.amountCents = amountCents(command.amount); payment.paidOn = command.paidOn; syncFunding(next, target); break;
    }
    case 'finalize': {
      if (!target) throw new Error('Unknown bill'); finalizeBill(next, target, actor); break;
    }
    case 'finalizeBills': {
      for (const bill of selectedBills(next, command.billIds)) finalizeBill(next, bill, actor);
      break;
    }
    case 'submitReimbursement': {
      identifier(command.id); if (next.reimbursements.some(r => r.id === command.id)) throw new Error('Duplicate reimbursement');
      const from = requireOwnResident(next, actor); identifier(command.toId);
      if (command.fromId !== undefined && command.fromId !== from.id) throw new Error('Forbidden: sender records own reimbursement only');
      if (command.currency !== undefined && command.currency !== 'SGD') throw new Error('Only SGD reimbursements are supported');
      if (from.id === command.toId) throw new Error('Self transfer not allowed'); date(command.paidOn);
      const amount = validateAllocations(next, from.id, command.toId, command.allocations);
      if (command.amountCents !== undefined && command.amountCents !== amount) throw new Error('Transfer allocations must reconcile');
      next.reimbursements.push({ id: command.id, fromId: from.id, toId: command.toId, amountCents: amount, paidOn: command.paidOn, reference: reference(command.reference),
        allocations: clone(command.allocations), status: 'pending', recordedBy: actor, history: [{ status: 'pending', actor, revision: state.revision + 1, reason: '' }] }); break;
    }
    case 'confirmReimbursement': case 'cancelReimbursement': case 'rejectReimbursement': case 'reverseReimbursement': {
      const transfer = next.reimbursements.find(r => r.id === command.reimbursementId); if (!transfer) throw new Error('Unknown reimbursement');
      const ownIds = next.residents.filter(r => r.accountId === actor).map(r => r.id), sender = ownIds.includes(transfer.fromId), recipient = ownIds.includes(transfer.toId);
      const action = command.type;
      if (action === 'confirmReimbursement' && !recipient) throw new Error('Forbidden: recipient alone confirms receipt');
      if (action === 'cancelReimbursement' && !sender) throw new Error('Forbidden: sender alone cancels pending transfer');
      if (['rejectReimbursement', 'reverseReimbursement'].includes(action) && !recipient && !owner) throw new Error('Forbidden: recipient or owner correction required');
      if (action === 'reverseReimbursement' ? transfer.status !== 'confirmed' : transfer.status !== 'pending') throw new Error('Invalid reimbursement status transition');
      if (['rejectReimbursement', 'reverseReimbursement'].includes(action)) text(command.reason);
      if (action === 'confirmReimbursement') validateAllocations(next, transfer.fromId, transfer.toId, transfer.allocations);
      transfer.status = { confirmReimbursement: 'confirmed', cancelReimbursement: 'cancelled', rejectReimbursement: 'rejected', reverseReimbursement: 'reversed' }[action];
      transfer.history.push({ status: transfer.status, actor, revision: state.revision + 1, reason: command.reason || '' });
      settlement(next); break;
    }
    case 'memberRole': {
      const m = next.members.find(m => m.id === command.memberId && m.active); if (!m) throw new Error('Unknown member');
      if (!['owner', 'resident'].includes(command.role)) throw new Error('Invalid role');
      if (m.id === next.primaryOwnerId && command.role !== 'owner') throw new Error('Transfer primary owner position before revoking it');
      m.role = command.role; if (!next.members.some(m => m.active && m.role === 'owner')) throw new Error('Cannot remove last owner'); break;
    }
    case 'transferPrimary': {
      if (command.confirmed !== true) throw new Error('Explicit transfer confirmation required');
      const recipient = next.members.find(m => m.id === command.memberId && m.active);
      if (!recipient || recipient.id === actor) throw new Error('Invalid transfer target');
      recipient.role = 'owner'; next.primaryOwnerId = recipient.id; break;
    }
    case 'addResident': {
      identifier(command.id); identifier(command.roomId); text(command.name);
      if (next.residents.length >= 100 || next.residents.some(r => r.id === command.id)) throw new Error('Invalid duplicate resident');
      next.residents.push({ id: command.id, name: command.name.trim(), roomId: command.roomId, accountId: null }); break;
    }
    default: throw new Error('Unknown command');
  }
  next.revision++;
  next.history.push({ revision: next.revision, actor, type: command.type, target: command.invoiceId || command.invoice?.id || command.billId || command.billIds?.[0] || command.reimbursementId || command.memberId || command.category || command.id || command.bill?.id || command.periodId || command.claimId || command.targets?.[0]?.invoiceId || (imported ? state.id : undefined),
    reason: command.reason || '', before, after: clone(imported ? importHistory(next) : batchTypes.includes(command.type) ? batchHistory(next, command) : target || { primaryOwnerId: next.primaryOwnerId, members: next.members, residents: next.residents, policies: next.policies,
      reimbursements: next.reimbursements, createdBill: command.type === 'addBill' ? next.bills.at(-1) : null }) });
  if (command.commandId) next.appliedCommands.push({ id: command.commandId, actor, payload: fingerprint(command), revision: next.revision });
  if (imported) validateImportedState(next);
  return next;
}

export function householdView(input, actor) {
  const state = upgradeHouseholdState(input), caller = member(state, actor), owner = caller.role === 'owner';
  const ownIds = state.residents.filter(r => r.accountId === actor).map(r => r.id), balances = settlement(state), importedBalances = importedSettlement(state);
  const view = { id: state.id, revision: state.revision, role: caller.role, createdBy: state.createdBy, ownResidentIds: ownIds,
    primaryOwnerId: state.primaryOwnerId, isPrimaryOwner: owner && actor === state.primaryOwnerId,
    entryPresets: owner ? clone(state.entryPresets) : [],
    importedPeriods: state.importedPeriods.map(period => importedPeriodView(state, period, actor)),
    importedClaims: state.importedClaims.map(claim => owner ? clone(claim) : { id: claim.id, periodId: claim.periodId, invoiceId: claim.invoiceId, categories: clone(claim.categories), amountCents: claim.amountCents, shares: clone(claim.shares) }),
    importedProviderPayments: state.importedProviderPayments.filter(payment => owner || ownIds.includes(payment.payerId)).map(payment => {
      const { history, ...visible } = payment; return clone(owner ? payment : visible);
    }),
    historicalReconciliations: state.historicalReconciliations.filter(transfer => owner || ownIds.includes(transfer.fromId) || ownIds.includes(transfer.toId)).map(transfer => {
      const { history, ...visible } = transfer; return clone(owner ? transfer : visible);
    }),
    importedSettlement: { parties: importedBalances.parties, obligations: importedBalances.obligations.filter(row => owner || ownIds.includes(row.fromId) || ownIds.includes(row.toId)), members: importedBalances.members.filter(row => owner || ownIds.includes(row.id)) },
    members: owner ? clone(state.members) : [{ ...caller }], residents: clone(state.residents), policies: clone(state.policies), history: owner ? clone(state.history) : [],
    settlement: { obligations: balances.obligations.filter(o => owner || ownIds.includes(o.fromId) || ownIds.includes(o.toId)), members: balances.members.filter(m => owner || ownIds.includes(m.id)) },
    reimbursements: clone(state.reimbursements.filter(t => owner || ownIds.includes(t.fromId) || ownIds.includes(t.toId))),
    bills: state.bills.map(b => {
      let calculation = null, error = '';
      const policy = policyFor(state, b), payment = activePayment(state, b.id);
      try { calculation = b.status === 'finalized' ? clone(b.snapshot.calculation) : calculateHouseholdBill(state, b, policy); } catch (e) { error = e.message; }
      if (calculation?.lines && !owner) calculation.lines = calculation.lines.map(line => ownIds.includes(line.memberId) ? line : ({ memberId: line.memberId, roomId: line.roomId, amountCents: line.amountCents, roundingAdjustmentCents: line.roundingAdjustmentCents }));
      const fundingWarning = payment && amountCents(b.amount, b.taxBasis) !== payment.amountCents ? 'Funding mismatch: bill changed; recorded provider payment is unchanged.' : '';
      const attendanceReady = b.attendanceMode === 'manual' || !attendanceRequired(policy.method) || b.participantIds.every(id => b.attendanceEntries[id]?.status === 'submitted');
      const reviewReasons = [error, fundingWarning].filter(Boolean);
      let blocker = null;
      if (b.status === 'draft') {
        try { roomSplitsFor(state.residents, b.participantIds, policy); } catch { blocker = { code: 'room-shares', label: 'Set room shares' }; }
        if (!blocker && !attendanceReady) blocker = { code: 'attendance', label: 'Submit attendance' };
        if (!blocker && fundingWarning) blocker = { code: 'funding-mismatch', label: 'Resolve payment mismatch' };
        if (!blocker && error) blocker = { code: 'calculation', label: 'Review calculation' };
      }
      const visibleAttendance = entries => Object.fromEntries(Object.entries(entries).filter(([id]) => owner || ownIds.includes(id)));
      const participantSource = b.status === 'finalized' && b.snapshot.inputs?.residents ? b.snapshot.inputs.residents : state.residents;
      const participants = participantSource.filter(r => b.participantIds.includes(r.id)).map(({ id, name, roomId }) => ({ id, name, roomId }));
      return { id: b.id, invoiceId: state.invoices.find(invoice => invoice.billIds.includes(b.id))?.id || b.id, billingMonth: b.billingMonth || '', category: b.category, amount: b.amount, taxBasis: b.taxBasis, start: b.start, end: b.end,
        status: b.status, createdBy: b.createdBy, lastEditedBy: b.lastEditedBy, payerId: payment?.payerId || null, paidCents: payment?.amountCents || 0, paidOn: payment?.paidOn || '',
        paymentStatus: payment ? 'paid' : 'unpaid', paymentReference: payment?.reference || '', participantIds: clone(b.participantIds), participants, attendanceMode: b.attendanceMode,
        policy: clone(policy), attendance: clone(visibleAttendance(b.attendance)), attendanceEntries: clone(visibleAttendance(b.attendanceEntries)), attendanceReady,
        calculation, error: owner ? error : error ? 'Bill calculation unavailable; attendance submission or owner review is needed.' : '', fundingWarning,
        reviewReasons: owner ? reviewReasons : reviewReasons.map(() => 'Attendance or owner review is needed'), blocker, canFinalize: owner && b.status === 'draft' && !!calculation && !reviewReasons.length };
    }) };
  const seen = new Set();
  view.invoices = view.bills.flatMap(bill => {
    if (seen.has(bill.invoiceId)) return [];
    seen.add(bill.invoiceId);
    const saved = state.invoices.find(invoice => invoice.id === bill.invoiceId), billIds = saved?.billIds || [bill.id];
    const bills = billIds.map(id => view.bills.find(b => b.id === id));
    const ready = bills.filter(b => b.status === 'draft' && b.calculation && !b.blocker), unpaid = bills.filter(b => b.paymentStatus === 'unpaid');
    return [{ id: bill.invoiceId, standalone: !saved, billIds: clone(billIds), billingMonth: bill.billingMonth,
      ...(owner && saved?.entryPresetId ? { entryPresetId: saved.entryPresetId, entryPresetRowIds: clone(saved.entryPresetRowIds) } : {}),
      totalCents: bills.reduce((n, b) => n + amountCents(b.amount, b.taxBasis), 0),
      readyCount: ready.length, incompleteCount: bills.filter(b => b.status === 'draft').length - ready.length,
      finalizedCount: bills.filter(b => b.status === 'finalized').length, unpaidCount: unpaid.length,
      readyBillIds: ready.map(b => b.id), unpaidBillIds: unpaid.map(b => b.id),
      unpaidTotalCents: unpaid.reduce((n, b) => n + amountCents(b.amount, b.taxBasis), 0) }];
  });
  return view;
}

export function monthProjection(view, month) {
  requireMonth(month); const bills = view.bills.filter(b => b.billingMonth === month), ids = new Set(bills.map(b => b.id));
  const sum = (rows, fn) => rows.reduce((n, row) => n + fn(row), 0), members = new Map(), rooms = new Map();
  for (const bill of bills) if (bill.calculation) {
    for (const [id, cents] of Object.entries(bill.calculation.shares)) members.set(id, (members.get(id) || 0) + cents);
    for (const room of bill.calculation.rooms || []) rooms.set(room.id, (rooms.get(room.id) || 0) + room.amountCents);
  }
  const obligations = view.settlement.obligations.filter(o => ids.has(o.billId)), reimbursements = view.reimbursements.filter(t => t.allocations.some(a => ids.has(a.billId)));
  return { month, bills, invoices: (view.invoices || []).filter(invoice => invoice.billingMonth === month), totalCents: sum(bills, b => amountCents(b.amount, b.taxBasis)), draftCents: sum(bills.filter(b => b.status === 'draft'), b => amountCents(b.amount, b.taxBasis)),
    finalizedCents: sum(bills.filter(b => b.status === 'finalized'), b => b.calculation.amountCents), paidCents: sum(bills, b => b.paidCents),
    unfundedCents: sum(bills.filter(b => b.status === 'finalized' && b.paymentStatus === 'unpaid'), b => b.calculation.amountCents),
    outstandingCents: sum(obligations, o => o.remainingCents), pendingCents: sum(reimbursements.filter(t => t.status === 'pending'), t => sum(t.allocations.filter(a => ids.has(a.billId)), a => a.amountCents)),
    members: [...members].map(([id, amountCents]) => ({ id, amountCents })), rooms: [...rooms].map(([id, amountCents]) => ({ id, amountCents })),
    reviewCount: bills.filter(b => b.status === 'draft' && b.reviewReasons.length).length, readyCount: bills.filter(b => b.canFinalize).length,
    finalizedCount: bills.filter(b => b.status === 'finalized').length, obligations, reimbursements };
}
