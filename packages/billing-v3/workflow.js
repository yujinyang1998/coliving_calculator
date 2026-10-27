import { amountCents, billDays } from '../calculation/manual-billing.js';
import { invoiceEntryFingerprint, saveInvoiceEntryPreset } from './entry-presets.js';
import { calculateImportedInvoice, calculateOrdinaryBill, calendarDay, categories, datesBetween, importedMoneyFingerprint, overlapsTenancy } from './calculations.js';

const clone = value => structuredClone(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = value => JSON.stringify(order(value));
function order(value) { return Array.isArray(value) ? value.map(order) : object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, order(value[key])])) : value; }
function fail(message, code = 'VALIDATION') { throw Object.assign(new Error(message), { code }); }
function identifier(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9_:%.-]{1,220}$/.test(value)) fail('Invalid identifier'); return value; }
function cents(value, positive = false) { if (!Number.isSafeInteger(value) || value < (positive ? 1 : 0) || value > 100000000) fail('Invalid amount in cents'); return value; }
function reason(value) { if (typeof value !== 'string' || !value.trim() || value.length > 500) fail('Enter a reason'); return value.trim(); }
function date(value) { billDays({ start: value, end: value }); return value; }
function unique(values, label) { if (!Array.isArray(values) || !values.length || new Set(values).size !== values.length) fail(`Choose distinct ${label}`); values.forEach(identifier); return values; }
function actorFor(state, actorId) { const member = state.members.find(row => row.id === actorId && row.active !== false); if (!member) fail('Active household membership required', 'FORBIDDEN'); return member; }
const isOwner = (state, member) => member.id === state.household.primaryOwnerId || ['owner', 'billing-owner', 'primary-owner'].includes(member.role);
function requireOwner(state, actorId) { const actor = actorFor(state, actorId); if (!isOwner(state, actor)) fail('Owners only', 'FORBIDDEN'); return actor; }
function find(rows, id, label) { const row = rows.find(item => item.id === id); if (!row) fail(`Unknown ${label}`); return row; }
const activeReceipt = payment => ['confirmed', 'reconciled'].includes(payment.status);
const chargeRoots = state => state.obligations.filter(row => row.kind === 'charge' && row.status !== 'void');
const rootFor = (state, obligation) => obligation.kind === 'refund' ? find(state.obligations, obligation.rootId, 'original obligation') : obligation;
const allocationsFor = (state, paymentId) => state.paymentAllocations.filter(row => row.paymentId === paymentId);
const sourceKey = row => `${row.billId || ''}|${row.invoiceId || ''}|${row.fromId}|${row.toId}`;
function entityId(prefix, commandId, index = '') { return `${prefix}-${commandId}${index === '' ? '' : `-${index}`}`; }
function presetState(state) {
  return { entryPresets: state.household.entryPresets || [], residents: state.members.filter(member => member.current).map(member => ({ id: member.id, name: member.name, roomId: member.roomId, accountId: member.id })),
    bills: state.bills.map(bill => ({ ...bill, billingMonth: state.billingPeriods.find(period => period.id === bill.periodId)?.month })),
    invoices: state.invoices.filter(invoice => invoice.kind === 'ordinary').map(invoice => {
      const bills = state.bills.filter(bill => bill.invoiceId === invoice.id).sort((a, b) => a.position - b.position);
      return { ...invoice, billIds: bills.map(bill => bill.id), entryPresetRowIds: bills.map(bill => bill.entryPresetRowId).filter(Boolean) };
    }) };
}
export function repeatSourceFingerprint(state, invoiceId) { return invoiceEntryFingerprint(presetState(state), invoiceId); }

/** Cash is counted once against the original charge chain. A refund instruction
 * is not another negative charge; only its confirmed cash changes the residual. */
export function obligationBalance(state, obligationId) {
  const obligation = find(state.obligations, obligationId, 'obligation'), root = rootFor(state, obligation);
  let receivedCents = 0, refundedCents = 0;
  for (const allocation of state.paymentAllocations) {
    const linked = state.obligations.find(row => row.id === allocation.obligationId);
    if (!linked || rootFor(state, linked).id !== root.id) continue;
    const payment = state.payments.find(row => row.id === allocation.paymentId);
    if (!payment || payment.kind === 'provider' || !activeReceipt(payment)) continue;
    if (payment.fromId === root.fromId && payment.toId === root.toId) receivedCents += allocation.amountCents;
    else if (payment.fromId === root.toId && payment.toId === root.fromId) refundedCents += allocation.amountCents;
    else fail('Payment parties do not match the correction chain');
  }
  const chargeCents = root.correctedChargeCents ?? root.originalChargeCents ?? root.amountCents;
  const residualCents = chargeCents - receivedCents + refundedCents;
  return { rootId: root.id, chargeCents, receivedCents, refundedCents, residualCents,
    remainingCents: Math.max(0, obligation.kind === 'refund' ? -residualCents : residualCents),
    reviewedChargeCents: obligation.kind === 'refund' ? Math.max(0, receivedCents - chargeCents) : chargeCents };
}
export function outstandingObligations(state) {
  return state.obligations.filter(row => ['charge', 'refund'].includes(row.kind) && row.status !== 'void')
    .map(row => ({ ...clone(row), ...obligationBalance(state, row.id) })).filter(row => row.remainingCents > 0);
}
function notification(state, ctx, recipientId, type, payload, target = {}) {
  const id = entityId('notice', ctx.command.commandId, ctx.notices.count++);
  state.notifications.push({ id, recipientId, type, payload: clone(payload), status: 'active', dismissedAt: null,
    createdRevision: state.household.revision + 1, history: [{ at: ctx.at, commandId: ctx.command.commandId }], ...target });
}
function notifyParties(state, ctx, type, payload, parties, target) { for (const id of new Set(parties)) notification(state, ctx, id, type, payload, target); }
function syncRefunds(state, ctx, roots) {
  for (const rootId of new Set(roots)) {
    const root = find(state.obligations, rootId, 'obligation'), balance = obligationBalance(state, root.id);
    let refund = state.obligations.find(row => row.kind === 'refund' && row.rootId === root.id);
    const grossRefund = Math.max(0, balance.receivedCents - balance.chargeCents);
    if (!refund && balance.residualCents < 0) {
      refund = { id: `refund-${root.id}`, rootId: root.id, kind: 'refund', settlementId: root.settlementId,
        billId: root.billId ?? null, invoiceId: root.invoiceId ?? null, fromId: root.toId, toId: root.fromId,
        amountCents: grossRefund, originalChargeCents: grossRefund, correctedChargeCents: grossRefund, status: 'active' };
      state.obligations.push(refund);
      notifyParties(state, ctx, 'refund-created', { obligationId: refund.id, amountCents: -balance.residualCents }, [refund.fromId, refund.toId], { targetSettlementId: root.settlementId });
    } else if (refund) refund.correctedChargeCents = grossRefund;
  }
}
function providerPayment(state, target) { return state.payments.find(row => row.kind === 'provider' && activeReceipt(row) && (target.invoiceId ? row.invoiceId === target.invoiceId : row.billId === target.billId)); }
export function compareBillingPeriods(a, b) { return (a.start || a.month || '').localeCompare(b.start || b.month || '') || (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id); }
function orderedPeriods(state) { return [...state.billingPeriods].sort(compareBillingPeriods); }
function targetCalculations(state, bills) {
  const results = [], imported = new Set();
  for (const bill of bills) {
    if (bill.sourceKind === 'workbook') {
      if (!bill.invoiceId) fail('Review provider grouping for the historical charge');
      if (!imported.has(bill.invoiceId)) {
        imported.add(bill.invoiceId);
        const invoice = find(state.invoices, bill.invoiceId, 'invoice');
        const children = state.bills.filter(row => row.invoiceId === invoice.id);
        if (children.some(row => !bills.some(selected => selected.id === row.id))) fail('Select the complete historical provider invoice');
        results.push(calculateImportedInvoice(state, invoice));
      }
    } else results.push(calculateOrdinaryBill(state, bill));
  }
  for (const result of results) {
    const payment = providerPayment(state, result);
    if (!payment || payment.amountCents !== result.amountCents) fail('Record the actual full provider payment or resolve its amount mismatch');
    result.providerPaymentId = payment.id; result.payerId = payment.fromId;
  }
  return results;
}
const reconciliationKey = (memberId, invoiceId) => `${memberId}|${invoiceId}`;
function historicalTasks(state, calculation) {
  const evidence = state.household.sourceEvidence || {}, tasks = new Map();
  for (const assertion of evidence.historicalAssertions || []) {
    if (assertion.kind !== 'resident-repaid') continue;
    for (const row of calculation.filter(row => row.invoiceId)) {
      const invoice = find(state.invoices, row.invoiceId, 'invoice');
      if (!assertion.periodIds.includes(invoice.periodId) || !Object.hasOwn(row.shares, assertion.memberId) || assertion.memberId === row.payerId) continue;
      const reviewed = (evidence.historicalReconciliationReviews || []).some(item => item.memberId === assertion.memberId && item.invoiceId === invoice.id
        && item.receiptIds.every(id => state.payments.some(payment => payment.id === id && activeReceipt(payment))));
      if (!reviewed) {
        const existingReceipts = state.payments.filter(payment => payment.kind !== 'provider' && activeReceipt(payment) && payment.fromId === assertion.memberId && payment.toId === assertion.recipientId)
          .map(payment => ({ id: payment.id, paidOn: payment.paidOn, amountCents: payment.amountCents, allocatedCents: allocationsFor(state, payment.id).filter(allocation => {
            const debt = state.obligations.find(item => item.id === allocation.obligationId);
            return debt && rootFor(state, debt).invoiceId === invoice.id;
          }).reduce((total, allocation) => total + allocation.amountCents, 0) })).filter(payment => payment.allocatedCents > 0);
        tasks.set(reconciliationKey(assertion.memberId, invoice.id), { memberId: assertion.memberId, toId: assertion.recipientId, invoiceId: invoice.id, periodId: invoice.periodId, chargeCents: row.shares[assertion.memberId], existingReceipts });
      }
    }
  }
  return [...tasks.values()];
}

/** A review freezes the exact target IDs at a household revision. Publication
 * recomputes all allocations on the server; client-supplied shares are ignored. */
export function previewSettlement(state, actorId, { throughPeriodId, settlementId } = {}) {
  requireOwner(state, actorId);
  let periods, bills, scheduledIds = [];
  const blockers = [];
  if (settlementId) {
    const previous = find(state.settlements, settlementId, 'settlement');
    periods = previous.periodIds.map(id => find(state.billingPeriods, id, 'period'));
    bills = previous.billIds.map(id => find(state.bills, id, 'bill'));
  } else {
    const ordered = orderedPeriods(state), end = ordered.findIndex(row => row.id === throughPeriodId);
    if (end < 0) fail('Choose a billing period');
    periods = ordered.slice(0, end + 1).filter(period => period.status !== 'published');
    bills = state.bills.filter(bill => periods.some(period => period.id === bill.periodId) && !state.settlements.some(row => row.billIds.includes(bill.id)));
    scheduledIds = state.settlements.filter(row => row.status === 'scheduled' && row.periodIds.every(id => ordered.slice(0, end + 1).some(period => period.id === id))).map(row => row.id);
  }
  for (const period of periods) {
    if (!Array.isArray(period.checklist) || !period.checklist.length) blockers.push({ periodId: period.id, message: 'Set the expected bills' });
    for (const item of period.checklist || []) {
      if (item.status === 'not-due' && typeof item.reason === 'string' && item.reason.trim()) continue;
      if (item.status !== 'bill' || !item.billIds?.length || item.billIds.some(id => !state.bills.some(bill => bill.id === id && bill.periodId === period.id && bill.category === item.category))) blockers.push({ periodId: period.id, itemId: item.id, message: `Complete ${item.category} or mark Not due` });
    }
  }
  if (!bills.length && !scheduledIds.length) blockers.push({ message: 'No new charges or scheduled corrections to publish' });
  let calculation = [];
  if (!blockers.length) {
    try { calculation = targetCalculations(state, bills); }
    catch (error) { blockers.push({ message: error.message }); }
  }
  for (const id of scheduledIds) {
    const scheduled = find(state.settlements, id, 'scheduled correction');
    try {
      const current = targetCalculations(state, scheduled.billIds.map(billId => find(state.bills, billId, 'bill')));
      if (canonical(current) !== canonical(scheduled.snapshot.calculation)) blockers.push({ settlementId: id, message: 'A scheduled correction changed; review and replace it before publication' });
    } catch (error) { blockers.push({ settlementId: id, message: `Review the scheduled correction: ${error.message}` }); }
  }
  const historicalReconciliationTasks = historicalTasks(state, calculation);
  for (const task of historicalReconciliationTasks) blockers.push({ code: 'HISTORICAL_RECONCILIATION', ...task, message: 'Record or review the actual historical repayment before requesting this charge again' });
  const review = { revision: state.household.revision, throughPeriodId: throughPeriodId ?? null, settlementId: settlementId ?? null,
    periodIds: periods.map(row => row.id), billIds: bills.map(row => row.id), scheduledIds, calculation, totalCents: calculation.reduce((sum, row) => sum + row.amountCents, 0), historicalReconciliationTasks, blockers };
  return clone(review);
}
function publishSettlement(state, ctx) {
  requireOwner(state, ctx.actorId);
  const supplied = ctx.command.review;
  if (!object(supplied) || supplied.revision !== state.household.revision) fail('Review the current settlement before publishing', 'CONFLICT');
  const review = previewSettlement(state, ctx.actorId, supplied);
  const blocker = review.blockers.find(row => row.code !== 'HISTORICAL_RECONCILIATION');
  if (blocker) fail(blocker.message);
  if (canonical(review.billIds) !== canonical(supplied.billIds) || canonical(review.periodIds) !== canonical(supplied.periodIds) || canonical(review.scheduledIds) !== canonical(supplied.scheduledIds || [])) fail('The reviewed targets changed', 'CONFLICT');
  const previous = review.settlementId ? find(state.settlements, review.settlementId, 'settlement') : null;
  if (previous && (previous.status === 'superseded' || state.settlements.some(row => row.supersedesId === previous.id || row.correctsId === previous.id))) fail('Review the latest settlement version', 'CONFLICT');
  if (previous) reason(ctx.command.reason);
  const roots = previous ? rootsForBills(state, previous.billIds) : [];
  const hadPayment = roots.some(root => state.paymentAllocations.some(allocation => {
    const obligation = state.obligations.find(row => row.id === allocation.obligationId);
    return obligation && rootFor(state, obligation).id === root.id;
  }));
  const id = identifier(ctx.command.id || entityId('settlement', ctx.command.commandId));
  if (state.settlements.some(row => row.id === id)) fail('Settlement identity already exists');
  const timing = ctx.command.timing || 'immediate';
  if (!['immediate', 'next-settlement'].includes(timing) || timing === 'next-settlement' && !previous) fail('Only a correction can be carried to the next settlement');
  if (timing === 'next-settlement' && (review.historicalReconciliationTasks.length || ctx.command.historicalTransfers?.length)) fail('Reconcile historical receipts before scheduling their correction');
  const settlement = { id, kind: previous ? hadPayment ? 'correction' : 'amendment' : 'settlement', version: (previous?.version || 0) + 1,
    supersedesId: previous && (!hadPayment || previous.status === 'scheduled') ? previous.id : null, correctsId: previous && hadPayment ? previous.id : null,
    periodIds: review.periodIds, billIds: review.billIds, status: timing === 'next-settlement' ? 'scheduled' : 'published', revision: state.household.revision + 1,
    snapshot: { version: 1, currency: 'SGD', calculation: clone(review.calculation), periods: clone(review.periodIds.map(id => find(state.billingPeriods, id, 'period'))),
      attendance: clone(state.attendance.filter(row => review.billIds.includes(row.sourceBillId) || review.periodIds.includes(row.periodId) || row.mode === 'calendar' && review.calculation.some(calculation => calculation.sourceInput?.bill?.start <= row.date && calculation.sourceInput?.bill?.end >= row.date))),
      publishedBy: ctx.actorId, publishedAt: ctx.at, timing, activatedCorrections: review.scheduledIds, reason: ctx.command.reason || '' } };
  if (previous && (!hadPayment && timing === 'immediate' || previous.status === 'scheduled')) previous.status = 'superseded';
  state.settlements.push(settlement);
  if (timing === 'immediate') {
    applySettlementCharges(state, ctx, settlement);
    for (const periodId of review.periodIds) find(state.billingPeriods, periodId, 'period').status = 'published';
    for (const billId of review.billIds) find(state.bills, billId, 'bill').status = 'finalized';
    for (const scheduledId of review.scheduledIds) {
      const scheduled = find(state.settlements, scheduledId, 'scheduled correction');
      applySettlementCharges(state, ctx, scheduled); scheduled.status = 'applied';
      if (scheduled.supersedesId) find(state.settlements, scheduled.supersedesId, 'earlier settlement').status = 'superseded';
    }
    reconcilePublication(state, ctx, review);
  }
  const recipients = state.members.filter(member => member.active !== false).map(member => member.id);
  notifyParties(state, ctx, timing === 'next-settlement' ? 'settlement-correction-scheduled' : previous ? 'settlement-amended' : 'settlement-published', { settlementId: id, previousSettlementId: previous?.id || null, activatedCorrections: review.scheduledIds }, recipients, { targetSettlementId: id });
  return { settlementId: id, kind: settlement.kind, timing, totalCents: review.totalCents };
}
function rootsForBills(state, billIds) {
  return state.obligations.filter(row => row.kind === 'charge' && billIds.some(id => row.billId === id || row.invoiceId && state.bills.some(bill => bill.id === id && bill.invoiceId === row.invoiceId)));
}
function applySettlementCharges(state, ctx, settlement) {
  const roots = rootsForBills(state, settlement.billIds), desired = [];
  for (const row of settlement.snapshot.calculation) for (const [fromId, amount] of Object.entries(row.shares)) if (fromId !== row.payerId) desired.push({ billId: row.billId ?? null, invoiceId: row.invoiceId ?? null, fromId, toId: row.payerId, amountCents: amount });
  for (const root of roots) {
    const current = desired.find(row => sourceKey(row) === sourceKey(root));
    root.correctedChargeCents = current?.amountCents || 0;
    if (current) root.status = 'active';
  }
  for (const row of desired) {
    if (roots.some(root => sourceKey(root) === sourceKey(row))) continue;
    const obligation = { ...row, id: entityId('obligation', settlement.id, desired.indexOf(row)), rootId: null, settlementId: settlement.id, kind: 'charge', originalChargeCents: row.amountCents, correctedChargeCents: row.amountCents, status: 'active' };
    state.obligations.push(obligation); roots.push(obligation);
  }
  syncRefunds(state, ctx, roots.map(row => row.id));
}

function confirmAttendance(state, ctx) {
  const member = find(state.members, ctx.command.memberId, 'resident'), actor = actorFor(state, ctx.actorId);
  if (member.id !== actor.id && !isOwner(state, actor)) fail('You can only save your own attendance', 'FORBIDDEN');
  if (member.id !== actor.id) reason(ctx.command.reason);
  const range = datesBetween(ctx.command.start, ctx.command.end), absent = ctx.command.absentDates;
  if (!Array.isArray(absent) || new Set(absent).size !== absent.length || absent.some(value => !range.includes(value))) fail('Choose absent dates inside the confirmed coverage');
  if (member.tenancyStart && range[0] < member.tenancyStart || member.tenancyEnd && range.at(-1) > member.tenancyEnd) fail('Attendance must remain inside tenancy responsibility dates');
  const changes = [];
  for (const value of range) {
    const present = !absent.includes(value), before = calendarDay(state, member.id, value);
    if (before !== undefined && before !== present) changes.push({ date: value, before, after: present });
    else if (before === undefined && state.attendance.some(row => row.mode === 'calendar' && row.memberId === member.id && row.date === value && ['confirmed', 'submitted'].includes(row.status) && row.present !== present)) changes.push({ date: value, before: 'conflicting', after: present });
    const row = state.attendance.find(item => item.mode === 'calendar' && item.memberId === member.id && item.date === value && !item.sourceBillId);
    const id = row?.id || `calendar-${member.id}-${value}`;
    if (row?.status === 'confirmed' && row.present === present) continue;
    const next = { id, memberId: member.id, mode: 'calendar', date: value, present, status: 'confirmed', confirmedBy: ctx.actorId, revision: state.household.revision + 1 };
    if (row) Object.assign(row, next); else state.attendance.push(next);
  }
  if (changes.length) {
    const recipients = member.id === ctx.actorId ? state.members.filter(row => row.active !== false && isOwner(state, row) && row.id !== member.id).map(row => row.id) : [member.id];
    notifyParties(state, ctx, 'attendance-amended', { memberId: member.id, changes, reason: ctx.command.reason || '' }, recipients);
  }
  return { memberId: member.id, start: range[0], confirmedThrough: range.at(-1), presentDays: range.length - absent.length, amendedDays: changes.length };
}
function confirmCount(state, ctx) {
  const member = find(state.members, ctx.command.memberId, 'resident'), actor = actorFor(state, ctx.actorId);
  if (member.id !== actor.id && !isOwner(state, actor)) fail('You can only save your own attendance', 'FORBIDDEN');
  if (member.id !== actor.id) reason(ctx.command.reason);
  const row = state.attendance.find(item => item.mode === 'count' && item.memberId === member.id && (ctx.command.sourceBillId ? item.sourceBillId === ctx.command.sourceBillId : item.periodId === ctx.command.periodId && !item.sourceBillId));
  if (!row) fail('Choose an existing historical count');
  const period = ctx.command.periodId ? find(state.billingPeriods, ctx.command.periodId, 'period') : find(state.bills, ctx.command.sourceBillId, 'bill');
  if (!Number.isInteger(ctx.command.days) || ctx.command.days < 0 || ctx.command.days > billDays({ start: period.start, end: period.end })) fail('Invalid recorded attendance count');
  const previous = row.days, previousPeriod = { start: row.start, end: row.end };
  row.days = ctx.command.days; row.start = period.start; row.end = period.end;
  row.status = 'confirmed'; row.confirmedBy = ctx.actorId; row.revision = state.household.revision + 1;
  if (previous !== row.days || previousPeriod.start && (previousPeriod.start !== row.start || previousPeriod.end !== row.end)) {
    const recipients = member.id === ctx.actorId ? state.members.filter(person => person.active !== false && isOwner(state, person) && person.id !== member.id).map(person => person.id) : [member.id];
    notifyParties(state, ctx, 'attendance-amended', { memberId: member.id, periodId: row.periodId, sourceBillId: row.sourceBillId,
      previousDays: previous, days: row.days, previousPeriod, period: { start: row.start, end: row.end }, reason: ctx.command.reason || '' }, recipients);
  }
  return { attendanceId: row.id, days: row.days };
}
function resolveChecklist(state, ctx) {
  requireOwner(state, ctx.actorId);
  const period = find(state.billingPeriods, ctx.command.periodId, 'period');
  if (period.status === 'published') fail('Published periods require a settlement amendment');
  const item = find(period.checklist, ctx.command.itemId, 'checklist item');
  const linked = state.bills.filter(bill => bill.periodId === period.id && bill.category === item.category);
  if (ctx.command.status === 'not-due') {
    if (linked.length) fail('A bill already exists for this checklist item');
    item.status = 'not-due'; item.reason = reason(ctx.command.reason); item.billIds = [];
  } else if (ctx.command.status === 'bill') {
    const ids = unique(ctx.command.billIds, 'bills');
    if (ids.some(id => !linked.some(bill => bill.id === id))) fail('Checklist bills must match the period and category');
    item.status = 'bill'; item.reason = ''; item.billIds = clone(ids);
  } else fail('Resolve with bills or Not due');
  return { periodId: period.id, itemId: item.id, status: item.status };
}
function setPeriodChecklist(state, ctx) {
  requireOwner(state, ctx.actorId);
  unique(ctx.command.categories, 'expected categories');
  if (ctx.command.categories.some(category => !categories.includes(category))) fail('Unknown expected category');
  const periodIds = ctx.command.periodIds || [ctx.command.periodId]; unique(periodIds, 'billing periods');
  for (const periodId of periodIds) {
    const period = find(state.billingPeriods, periodId, 'period');
    if (period.status === 'published') fail('Published checklist changes require a settlement amendment');
    if (period.checklist?.length) reason(ctx.command.reason);
    const bills = state.bills.filter(bill => bill.periodId === period.id);
    const expected = [...new Set([...ctx.command.categories, ...bills.map(bill => bill.category)])];
    period.checklist = expected.map(category => {
      const children = bills.filter(bill => bill.category === category), previous = period.checklist?.find(item => item.category === category);
      return { id: previous?.id || `expected-${category}`, category, status: children.length ? 'bill' : previous?.status === 'not-due' ? 'not-due' : 'missing', billIds: children.map(bill => bill.id), reason: children.length ? '' : previous?.reason || '' };
    });
  }
  return { periodIds: clone(periodIds) };
}

function recordTransfer(state, ctx, historical = false, excessTargets = new Set()) {
  const actor = actorFor(state, ctx.actorId);
  if (historical) requireOwner(state, ctx.actorId);
  const fromId = historical ? identifier(ctx.command.fromId) : actor.id, toId = identifier(ctx.command.toId);
  if (!historical && ctx.command.fromId && ctx.command.fromId !== actor.id) fail('Senders record their own transfers', 'FORBIDDEN');
  find(state.members, fromId, 'sender'); find(state.members, toId, 'recipient');
  if (fromId === toId) fail('Self payment is not permitted');
  const id = identifier(ctx.command.id || entityId('payment', ctx.command.commandId));
  if (state.payments.some(row => row.id === id)) fail('Payment identity already exists');
  if (!Array.isArray(ctx.command.allocations) || !ctx.command.allocations.length || ctx.command.allocations.length > 100) fail('Choose payment allocations');
  const seen = new Set(), allocations = ctx.command.allocations.map((input, index) => {
    const obligation = find(state.obligations, input.obligationId, 'obligation');
    if (seen.has(obligation.id)) fail('Duplicate allocation'); seen.add(obligation.id);
    if (!['charge', 'refund'].includes(obligation.kind) || obligation.fromId !== fromId || obligation.toId !== toId) fail('Payment parties do not match obligation');
    const root = rootFor(state, obligation), balance = obligationBalance(state, obligation.id);
    if (obligation.status !== 'active' || root.status !== 'active') fail('This obligation is no longer payable');
    if (historical && !root.invoiceId) fail('Owner reconciliation is limited to imported invoices', 'FORBIDDEN');
    if (historical && find(state.invoices, root.invoiceId, 'invoice').kind !== 'imported') fail('Owner reconciliation is limited to imported invoices', 'FORBIDDEN');
    if (cents(input.amountCents, true) > balance.remainingCents && !excessTargets.has(reconciliationKey(fromId, root.invoiceId))) fail('Payment exceeds current outstanding amount');
    return { id: `${id}-allocation-${index}`, paymentId: id, obligationId: obligation.id, amountCents: input.amountCents, reviewedChargeCents: balance.reviewedChargeCents };
  });
  const total = allocations.reduce((sum, row) => sum + row.amountCents, 0);
  if (cents(ctx.command.amountCents, true) !== total) fail('Actual transfer amount must equal its allocations');
  const payment = { id, kind: historical ? 'owner-reconciled' : 'repayment', fromId, toId, billId: null, invoiceId: null,
    amountCents: total, paidOn: date(ctx.command.paidOn), reference: typeof ctx.command.reference === 'string' ? ctx.command.reference.slice(0, 200) : '',
    recordedBy: ctx.actorId, status: historical ? 'confirmed' : 'pending', history: [{ status: historical ? 'confirmed' : 'pending', actorId: ctx.actorId, revision: state.household.revision + 1, reason: historical ? reason(ctx.command.reason) : '' }] };
  state.payments.push(payment); state.paymentAllocations.push(...allocations);
  notifyParties(state, ctx, historical ? 'payment-reconciled' : 'payment-pending', { paymentId: id, amountCents: total }, [fromId, toId], { targetPaymentId: id });
  if (historical) syncRefunds(state, ctx, allocations.map(row => rootFor(state, find(state.obligations, row.obligationId, 'obligation')).id));
  return { paymentId: id, amountCents: total, status: payment.status };
}
function reconcilePublication(state, ctx, review) {
  const tasks = review.historicalReconciliationTasks || [], taskKeys = new Set(tasks.map(row => reconciliationKey(row.memberId, row.invoiceId)));
  const supplied = ctx.command.historicalTransfers || [], reviews = clone(ctx.command.historicalReviews || []);
  if (!Array.isArray(supplied) || supplied.length > 100 || !Array.isArray(reviews) || reviews.length > 100) fail('Invalid historical reconciliation review');
  if (!tasks.length && !supplied.length && !reviews.length) return;
  for (const transfer of supplied) {
    if (!object(transfer) || !Array.isArray(transfer.allocations) || !transfer.allocations.length) fail('Enter actual historical receipt allocations');
    identifier(transfer.id);
    const allowed = transfer.acknowledgeHistoricalExcess === true ? taskKeys : new Set();
    const allocations = transfer.allocations.map(row => {
      const obligation = chargeRoots(state).find(item => item.invoiceId === row.invoiceId && item.fromId === transfer.fromId && item.toId === transfer.toId);
      if (!obligation || !review.calculation.some(item => item.invoiceId === row.invoiceId)) fail('Historical receipt must match a reviewed imported invoice and its actual payer');
      return { obligationId: obligation.id, amountCents: row.amountCents };
    });
    const result = recordTransfer(state, { ...ctx, command: { ...transfer, commandId: ctx.command.commandId, allocations } }, true, allowed);
    for (const row of transfer.allocations) reviews.push({ memberId: transfer.fromId, invoiceId: row.invoiceId, receiptIds: [result.paymentId], reason: transfer.reason });
  }
  state.household.sourceEvidence ||= {};
  state.household.sourceEvidence.historicalReconciliationReviews ||= [];
  for (const reviewItem of reviews) {
    reason(reviewItem.reason); unique(reviewItem.receiptIds, 'recorded receipts');
    if (!state.invoices.some(invoice => invoice.id === reviewItem.invoiceId && invoice.kind === 'imported') || !review.calculation.some(row => row.invoiceId === reviewItem.invoiceId)) fail('Historical review requires an imported invoice in this reviewed settlement');
    for (const receiptId of reviewItem.receiptIds) {
      const payment = find(state.payments, receiptId, 'historical receipt');
      if (!activeReceipt(payment) || payment.kind === 'provider' || payment.fromId !== reviewItem.memberId || !allocationsFor(state, payment.id).some(allocation => {
        const obligation = find(state.obligations, allocation.obligationId, 'obligation');
        return rootFor(state, obligation).invoiceId === reviewItem.invoiceId && obligation.kind === 'charge';
      })) fail('Select an actual confirmed repayment for the reviewed resident and invoice');
    }
    state.household.sourceEvidence.historicalReconciliationReviews.push({ ...clone(reviewItem), actorId: ctx.actorId, revision: state.household.revision + 1 });
  }
  if (historicalTasks(state, review.calculation).length) fail('Previously repaid residents need their actual historical receipts reviewed before publication');
}

function recordHistoricalEvidence(state, ctx) {
  requireOwner(state, ctx.actorId); const why = reason(ctx.command.reason);
  if (!Array.isArray(ctx.command.entries) || !ctx.command.entries.length || ctx.command.entries.length > 100) fail('Choose historical facts to record');
  state.household.sourceEvidence ||= {}; state.household.sourceEvidence.historicalAssertions ||= [];
  let confirmedCounts = 0;
  for (const input of ctx.command.entries) {
    if (!object(input) || !['provider-paid', 'resident-repaid', 'attendance-complete', 'tenancy'].includes(input.kind)) fail('Unknown historical evidence type');
    const allowed = ['kind', 'memberId', 'payerId', 'recipientId', 'periodIds', 'confirmedThrough', 'start', 'end'];
    if (Object.keys(input).some(key => !allowed.includes(key))) fail('Unsupported historical evidence');
    let person;
    if (input.kind !== 'provider-paid') person = find(state.members, input.memberId, 'resident');
    if (input.kind === 'provider-paid') find(state.members, input.payerId, 'provider payer');
    if (input.kind === 'resident-repaid') { find(state.members, input.recipientId, 'repayment recipient'); if (input.memberId === input.recipientId) fail('A repayment cannot be to oneself'); }
    if (input.kind !== 'tenancy') {
      unique(input.periodIds, 'historical periods');
      for (const id of input.periodIds) if (!find(state.billingPeriods, id, 'period').sourceEvidence?.baseline) fail('Historical evidence is restricted to imported periods');
    }
    if (input.kind === 'tenancy') {
      if (!input.start && !input.end) fail('Enter a responsibility date');
      if (input.start) person.tenancyStart = date(input.start);
      if (input.end) person.tenancyEnd = date(input.end);
      if (person.tenancyStart && person.tenancyEnd && person.tenancyStart > person.tenancyEnd) fail('Invalid tenancy responsibility range');
    }
    if (input.kind === 'attendance-complete') {
      if (input.confirmedThrough) date(input.confirmedThrough);
      for (const row of state.attendance.filter(row => row.mode === 'count' && row.memberId === input.memberId && input.periodIds.includes(row.periodId))) {
        const period = find(state.billingPeriods, row.periodId, 'period');
        if (!input.confirmedThrough || period.end <= input.confirmedThrough) { row.status = 'confirmed'; row.confirmedBy = ctx.actorId; row.revision = state.household.revision + 1; confirmedCounts++; }
      }
    }
    state.household.sourceEvidence.historicalAssertions.push({ ...clone(input), actorId: ctx.actorId, revision: state.household.revision + 1, reason: why, recordedAt: ctx.at });
  }
  return { recorded: ctx.command.entries.length, confirmedCounts };
}
function changeTransfer(state, ctx) {
  const actor = actorFor(state, ctx.actorId), payment = find(state.payments, ctx.command.paymentId, 'payment');
  if (payment.kind === 'provider') fail('Use the provider payment correction action');
  const action = ctx.command.type, ownReceipt = payment.toId === actor.id, owner = isOwner(state, actor);
  if (action === 'confirmTransfer' && (!ownReceipt || payment.kind !== 'repayment')) fail('Only the recipient confirms a repayment', 'FORBIDDEN');
  if (action === 'cancelTransfer' && payment.fromId !== actor.id) fail('Only the sender cancels a pending transfer', 'FORBIDDEN');
  if (['rejectTransfer', 'reverseTransfer'].includes(action) && !ownReceipt && !owner) fail('Only the recipient or an owner may correct a transfer', 'FORBIDDEN');
  if (action === 'reverseTransfer' ? !activeReceipt(payment) : payment.status !== 'pending') fail('Invalid payment status transition');
  const allocations = allocationsFor(state, payment.id), roots = allocations.map(row => rootFor(state, find(state.obligations, row.obligationId, 'obligation')).id);
  if (action === 'confirmTransfer') {
    for (const allocation of allocations) {
      const obligation = find(state.obligations, allocation.obligationId, 'obligation'), balance = obligationBalance(state, obligation.id);
      if (obligation.status !== 'active' || rootFor(state, obligation).status !== 'active') fail('This obligation is no longer payable', 'CONFLICT');
      // The original reviewed ceiling applies only to a previously valid pending
      // transfer. Other confirmed cash still consumes that entitlement.
      const ceiling = Math.max(balance.reviewedChargeCents, allocation.reviewedChargeCents);
      const used = obligation.kind === 'refund' ? balance.refundedCents : balance.receivedCents - balance.refundedCents;
      if (!Number.isSafeInteger(allocation.reviewedChargeCents) || allocation.amountCents > ceiling - used) fail('Another receipt leaves insufficient entitlement; review this actual transfer', 'CONFLICT');
    }
  }
  const status = { confirmTransfer: 'confirmed', cancelTransfer: 'cancelled', rejectTransfer: 'rejected', reverseTransfer: 'reversed' }[action];
  if (!status) fail('Unknown payment action');
  const why = ['rejectTransfer', 'reverseTransfer'].includes(action) ? reason(ctx.command.reason) : '';
  payment.status = status; payment.history ||= []; payment.history.push({ status, actorId: actor.id, revision: state.household.revision + 1, reason: why });
  syncRefunds(state, ctx, roots);
  notifyParties(state, ctx, `payment-${status}`, { paymentId: payment.id, amountCents: payment.amountCents, reason: why }, [payment.fromId, payment.toId], { targetPaymentId: payment.id });
  return { paymentId: payment.id, status };
}

function createInvoice(state, ctx) {
  requireOwner(state, ctx.actorId);
  const input = ctx.command.invoice;
  if (!object(input) || !Array.isArray(input.bills) || !input.bills.length || input.bills.length > 50) fail('Add at least one charge');
  const invoiceId = identifier(input.id);
  if (state.invoices.some(row => row.id === invoiceId) || state.bills.some(row => row.id === invoiceId)) fail('Invoice identity already exists');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.billingMonth)) fail('Choose a billing month');
  if (input.paid === false) fail('New bills must already be paid to their providers');
  date(input.paidOn);
  const payerId = input.payerId || ctx.actorId;
  find(state.members, payerId, 'payer');
  const period = getPeriod(state, input.billingMonth, input.periodId);
  if (period.status === 'published') fail('This period is published; add charges through a settlement amendment');
  const invoice = { id: invoiceId, periodId: period.id, kind: 'ordinary', billingMonth: input.billingMonth, entryPresetId: input.entryPreset?.id || null };
  state.invoices.push(invoice);
  for (const [index, row] of input.bills.entries()) {
    identifier(row.id);
    if (state.bills.some(bill => bill.id === row.id) || state.invoices.some(item => item.id === row.id)) fail('Charge identity already exists');
    if (!categories.includes(row.category)) fail('Choose a bill category');
    billDays(row); unique(row.participantIds, 'participants');
    for (const id of row.participantIds) if (!overlapsTenancy(find(state.members, id, 'participant'), row)) fail('A participant has no tenancy responsibility during this service period');
    const total = amountCents(row.amount, row.taxBasis || 'inclusive');
    const bill = { id: row.id, category: row.category, amount: row.amount, start: row.start, end: row.end, participantIds: clone(row.participantIds),
      ...(row.method ? { method: row.method } : {}), ...(row.roomSplits ? { roomSplits: clone(row.roomSplits) } : {}), ...(row.entryPresetRowId ? { entryPresetRowId: row.entryPresetRowId } : {}),
      amountCents: total, taxBasis: row.taxBasis || 'inclusive', invoiceId, periodId: period.id, position: index, sourceKind: 'ordinary', status: 'draft', attendanceMode: 'dates', createdBy: ctx.actorId };
    state.bills.push(bill);
    state.payments.push({ id: entityId('funding', ctx.command.commandId, index), kind: 'provider', billId: bill.id, invoiceId: null, fromId: payerId, toId: null,
      amountCents: total, paidOn: input.paidOn, reference: input.reference || '', recordedBy: ctx.actorId, status: 'confirmed', history: [{ status: 'confirmed', actorId: ctx.actorId, revision: state.household.revision + 1, reason: '' }] });
    let item = period.checklist.find(item => item.category === row.category);
    if (!item) { item = { id: `category-${row.category}`, category: row.category }; period.checklist.push(item); }
    item.status = 'bill'; item.reason = ''; item.billIds = [...new Set([...(item.billIds || []), bill.id])];
  }
  if (input.entryPreset !== undefined) {
    const compatible = presetState(state), saved = compatible.invoices.find(row => row.id === invoiceId);
    saveInvoiceEntryPreset(compatible, saved, input.entryPreset);
    state.household.entryPresets = compatible.entryPresets; invoice.entryPresetId = saved.entryPresetId;
    for (const [index, billId] of saved.billIds.entries()) find(state.bills, billId, 'bill').entryPresetRowId = saved.entryPresetRowIds[index];
  }
  return { invoiceId, billIds: input.bills.map(row => row.id) };
}
function getPeriod(state, month, periodId) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail('Choose a billing month');
  let period = state.billingPeriods.find(row => periodId ? row.id === periodId : row.month === month && !row.sourceEvidence?.baseline);
  if (!period) {
    period = { id: periodId || `month-${month}`, month, label: month, start: `${month}-01`, end: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10),
      order: Number(month.replace('-', '')) * 100, status: 'open', checklist: (state.household.checklistTemplate || categories).map((entry, index) => ({ id: `expected-${index}`, category: typeof entry === 'string' ? entry : entry.category, status: 'missing', billIds: [], reason: '' })) };
    state.billingPeriods.push(period);
    // Dates determine chronology. Preserve existing source/tie orders so adding
    // a month does not rewrite every historical row and duplicate its audit data.
  }
  if (period.month !== month || period.sourceEvidence?.baseline) fail('Choose an operational billing period');
  return period;
}
function changeInvoiceMonth(state, ctx) {
  requireOwner(state, ctx.actorId);
  const invoice = find(state.invoices, ctx.command.invoiceId, 'invoice'), bills = state.bills.filter(bill => bill.invoiceId === invoice.id);
  if (invoice.kind !== 'ordinary' || !bills.length || bills.some(bill => bill.status !== 'draft')) fail('Invoice month is locked after any charge publishes');
  const period = getPeriod(state, ctx.command.billingMonth);
  if (period.status === 'published') fail('Choose an unpublished billing period');
  for (const previous of state.billingPeriods) for (const item of previous.checklist || []) {
    item.billIds = (item.billIds || []).filter(id => !bills.some(bill => bill.id === id));
    if (item.status === 'bill' && !item.billIds.length) item.status = 'missing';
  }
  invoice.periodId = period.id; invoice.billingMonth = period.month;
  for (const bill of bills) {
    bill.periodId = period.id;
    let item = period.checklist.find(row => row.category === bill.category);
    if (!item) { item = { id: `category-${bill.category}`, category: bill.category, billIds: [] }; period.checklist.push(item); }
    item.status = 'bill'; item.reason = ''; item.billIds = [...new Set([...(item.billIds || []), bill.id])];
  }
  return { invoiceId: invoice.id, billingMonth: period.month, billIds: bills.map(bill => bill.id) };
}
function updateBill(state, ctx) {
  requireOwner(state, ctx.actorId);
  const bill = find(state.bills, ctx.command.billId, 'bill');
  if (!object(ctx.command.patch)) fail('Choose bill changes');
  if (bill.status === 'finalized' || bill.sourceKind === 'workbook') reason(ctx.command.reason);
  const allowed = bill.sourceKind === 'workbook' ? ['amount', 'multiplier', 'start', 'end'] : ['amount', 'taxBasis', 'start', 'end', 'participantIds', 'method', 'roomSplits'];
  if (Object.keys(ctx.command.patch).some(key => !allowed.includes(key))) fail('Unsupported bill amendment');
  const previousStart = bill.start, previousEnd = bill.end;
  Object.assign(bill, clone(ctx.command.patch));
  if (bill.sourceKind === 'workbook') {
    if (typeof bill.amount !== 'string' || !/^-?\d+(\.\d{1,4})?$/.test(bill.amount) || typeof bill.multiplier !== 'string' || !/^\d+(\.\d{1,4})?$/.test(bill.multiplier)) fail('Invalid amount or multiplier');
    if (bill.start || bill.end) billDays(bill);
    if (bill.invoiceId) find(state.invoices, bill.invoiceId, 'invoice').reviewed = false;
  } else {
    billDays(bill); bill.amountCents = amountCents(bill.amount, bill.taxBasis); unique(bill.participantIds, 'participants');
    for (const id of bill.participantIds) if (!overlapsTenancy(find(state.members, id, 'participant'), bill)) fail('A participant has no tenancy responsibility during this service period');
    if (bill.start !== previousStart || bill.end !== previousEnd) for (const row of state.attendance) {
      if (row.mode !== 'count' || row.sourceBillId !== bill.id) continue;
      // A count is evidence for its original endpoints, never a reusable list
      // of dates. Preserve that evidence until an explicit new confirmation.
      row.status = 'review'; row.changedBy = ctx.actorId; row.revision = state.household.revision + 1;
    }
  }
  return { billId: bill.id, amendmentRequired: bill.status === 'finalized' };
}
function reviewImportedInvoice(state, ctx) {
  requireOwner(state, ctx.actorId);
  const invoice = find(state.invoices, ctx.command.invoiceId, 'invoice');
  if (invoice.kind !== 'imported') fail('Choose an imported invoice');
  if (invoice.reviewed && (invoice.amountCents !== ctx.command.amountCents || canonical(invoice.roomSplits || {}) !== canonical(ctx.command.roomSplits || {}))) reason(ctx.command.reason);
  invoice.amountCents = cents(ctx.command.amountCents, true); invoice.roomSplits = clone(ctx.command.roomSplits || {});
  invoice.reviewed = true; invoice.amountSource = 'owner'; invoice.reviewedFingerprint = importedMoneyFingerprint(state, invoice);
  return { invoiceId: invoice.id };
}
function recordProviderPayment(state, ctx) {
  requireOwner(state, ctx.actorId);
  if (!!ctx.command.billId === !!ctx.command.invoiceId) fail('Choose one provider payment target');
  const target = ctx.command.billId ? find(state.bills, ctx.command.billId, 'bill') : find(state.invoices, ctx.command.invoiceId, 'invoice');
  if (ctx.command.invoiceId && target.kind !== 'imported') fail('Ordinary invoice funding is recorded per charge');
  const existing = providerPayment(state, ctx.command);
  if (existing) fail('A full provider payment is already recorded');
  const id = identifier(ctx.command.id || entityId('funding', ctx.command.commandId));
  if (state.payments.some(row => row.id === id)) fail('Payment identity already exists');
  const payerId = identifier(ctx.command.payerId || ctx.actorId); find(state.members, payerId, 'payer');
  const total = cents(target.amountCents, true);
  if (ctx.command.amountCents !== undefined && ctx.command.amountCents !== total) fail('Provider payment must match the exact full total');
  const payment = { id, kind: 'provider', billId: ctx.command.billId || null, invoiceId: ctx.command.invoiceId || null, fromId: payerId, toId: null,
    amountCents: total, paidOn: date(ctx.command.paidOn), reference: ctx.command.reference || '', recordedBy: ctx.actorId, status: 'confirmed', history: [{ status: 'confirmed', actorId: ctx.actorId, revision: state.household.revision + 1, reason: ctx.command.reason || '' }] };
  state.payments.push(payment);
  return { paymentId: id, amountCents: total, ...activateLegacyFunding(state, ctx, payment) };
}
function activateLegacyFunding(state, ctx, payment) {
  const children = payment.invoiceId ? state.bills.filter(bill => bill.invoiceId === payment.invoiceId) : state.bills.filter(bill => bill.id === payment.billId);
  const legacy = state.settlements.find(row => row.kind === 'legacy' && row.status === 'published' && row.billIds.length === children.length && children.every(bill => row.billIds.includes(bill.id)));
  if (!legacy) return { settlementReviewRequired: false };
  if (state.settlements.some(row => row.correctsId === legacy.id || row.supersedesId === legacy.id)) return { settlementReviewRequired: true, settlementId: legacy.id };
  const calculation = legacy.snapshot?.calculation;
  if (calculation?.amountCents !== payment.amountCents || !object(calculation?.shares)) return { settlementReviewRequired: true, settlementId: legacy.id };
  const existing = rootsForBills(state, children.map(bill => bill.id));
  // A changed payer is a charge correction, not permission to silently replace
  // an earlier recipient or extinguish their recorded receipts.
  const earlierPayer = state.payments.some(row => row.id !== payment.id && row.kind === 'provider'
    && (row.billId || null) === (payment.billId || null) && (row.invoiceId || null) === (payment.invoiceId || null) && row.fromId !== payment.fromId);
  if (earlierPayer || existing.some(row => row.toId !== payment.fromId)) return { settlementReviewRequired: true, settlementId: legacy.id };
  const roots = [];
  for (const [memberId, share] of Object.entries(calculation.shares)) {
    if (memberId === payment.fromId || !share) continue;
    let obligation = existing.find(row => row.fromId === memberId && row.toId === payment.fromId);
    if (obligation) obligation.status = 'active';
    else {
      obligation = { id: entityId('funded', payment.id, memberId), kind: 'charge', rootId: null, settlementId: legacy.id, billId: payment.billId, invoiceId: payment.invoiceId,
        fromId: memberId, toId: payment.fromId, amountCents: share, originalChargeCents: share, correctedChargeCents: share, status: 'active' };
      state.obligations.push(obligation);
    }
    roots.push(obligation.id);
  }
  syncRefunds(state, ctx, roots);
  notifyParties(state, ctx, 'provider-payment-recorded', { paymentId: payment.id, settlementId: legacy.id }, [payment.fromId, ...Object.keys(calculation.shares)], { targetPaymentId: payment.id, targetSettlementId: legacy.id });
  return { settlementReviewRequired: false, settlementId: legacy.id };
}
function setPolicy(state, ctx) {
  requireOwner(state, ctx.actorId);
  if (!categories.includes(ctx.command.category) || !object(ctx.command.policy) || !['person-days', 'room-max-days', 'room-union-days', 'equal-rooms', 'equal-people'].includes(ctx.command.policy.method)) fail('Choose a supported split policy');
  const policy = clone(ctx.command.policy);
  if (Object.keys(policy).some(key => !['method', 'roomSplits', 'splitA', 'splitB'].includes(key))) fail('Unsupported policy setting');
  if (policy.roomSplits !== undefined && !object(policy.roomSplits)) fail('Invalid room shares');
  for (const weights of Object.values(policy.roomSplits || {})) {
    if (!object(weights) || !Object.keys(weights).length || Object.entries(weights).some(([id, value]) => !state.members.some(row => row.id === id) || !Number.isSafeInteger(value) || value < 0 || value > 1000000) || Object.values(weights).every(value => value === 0)) fail('Choose explicit named room shares');
  }
  state.household.policies[ctx.command.category] = policy;
  return { category: ctx.command.category };
}
function correctProviderPayment(state, ctx) {
  requireOwner(state, ctx.actorId); reason(ctx.command.reason);
  const previous = find(state.payments, ctx.command.paymentId, 'provider payment');
  if (previous.kind !== 'provider' || previous.status !== 'confirmed') fail('Choose an active provider payment');
  const children = previous.invoiceId ? state.bills.filter(bill => bill.invoiceId === previous.invoiceId).map(bill => bill.id) : [previous.billId];
  const roots = rootsForBills(state, children).filter(row => row.toId === previous.fromId);
  if (ctx.command.type === 'reverseProviderPayment') {
    const rootIds = new Set(roots.map(row => row.id));
    if (state.paymentAllocations.some(allocation => {
      const obligation = find(state.obligations, allocation.obligationId, 'obligation'), payment = find(state.payments, allocation.paymentId, 'payment');
      return rootIds.has(rootFor(state, obligation).id) && (payment.status === 'pending' || activeReceipt(payment));
    })) fail('Resolve pending or confirmed repayments before reversing their provider payment');
    roots.forEach(row => { row.status = 'void'; });
  }
  previous.status = 'reversed'; previous.history ||= [];
  previous.history.push({ status: 'reversed', actorId: ctx.actorId, revision: state.household.revision + 1, reason: ctx.command.reason });
  if (ctx.command.type === 'reverseProviderPayment') return { paymentId: previous.id, status: previous.status };
  return recordProviderPayment(state, { ...ctx, command: { ...ctx.command, billId: previous.billId, invoiceId: previous.invoiceId } });
}

/** Pure command boundary. Callers supply authenticated actor identity and commit
 * the returned state atomically. Failed commands never mutate the input. */
export function executeWorkflow(input, actorId, command, { now = () => new Date().toISOString() } = {}) {
  if (input?.modelVersion !== 3 || !object(command)) fail('Unsupported billing workflow');
  actorFor(input, actorId);
  if (typeof command.commandId !== 'string' || !/^[\w-]{1,64}$/.test(command.commandId)) fail('Invalid command identifier');
  if (command.householdId !== undefined && command.householdId !== input.household.id) fail('Wrong household', 'FORBIDDEN');
  const previous = input.commandHistory.find(row => row.commandId === command.commandId);
  if (previous) {
    if (previous.actorId !== actorId || !previous.requestJson || !previous.resultJson || canonical(previous.requestJson) !== canonical(command)) fail('Command ID was already used for different or legacy input', 'CONFLICT');
    return { state: clone(input), result: clone(previous.resultJson), replayed: true };
  }
  if (input.household.writesPaused) fail('Saving is paused for maintenance; keep your draft', 'WRITES_PAUSED');
  if (command.expectedRevision !== input.household.revision) fail('Household changed; reload and review your retained draft', 'CONFLICT');
  const state = clone(input), ctx = { actorId, command, at: now(), notices: { count: 0 } };
  let result;
  switch (command.type) {
    case 'confirmAttendance': result = confirmAttendance(state, ctx); break;
    case 'confirmHistoricalCount': result = confirmCount(state, ctx); break;
    case 'resolveChecklist': result = resolveChecklist(state, ctx); break;
    case 'setPeriodChecklist': result = setPeriodChecklist(state, ctx); break;
    case 'publishSettlement': result = publishSettlement(state, ctx); break;
    case 'recordTransfer': result = recordTransfer(state, ctx); break;
    case 'recordHistoricalTransfer': result = recordTransfer(state, ctx, true); break;
    case 'confirmTransfer': case 'cancelTransfer': case 'rejectTransfer': case 'reverseTransfer': result = changeTransfer(state, ctx); break;
    case 'createInvoice': result = createInvoice(state, ctx); break;
    case 'changeInvoiceMonth': result = changeInvoiceMonth(state, ctx); break;
    case 'updateBill': result = updateBill(state, ctx); break;
    case 'reviewImportedInvoice': result = reviewImportedInvoice(state, ctx); break;
    case 'recordProviderPayment': result = recordProviderPayment(state, ctx); break;
    case 'recordHistoricalEvidence': result = recordHistoricalEvidence(state, ctx); break;
    case 'correctProviderPayment': case 'reverseProviderPayment': result = correctProviderPayment(state, ctx); break;
    case 'setPolicy': result = setPolicy(state, ctx); break;
    case 'setExpectedBills': {
      requireOwner(state, actorId); unique(command.categories, 'expected categories');
      if (command.categories.some(category => !categories.includes(category))) fail('Unknown expected category');
      state.household.checklistTemplate = clone(command.categories); result = { categories: clone(command.categories) }; break;
    }
    case 'dismissNotification': {
      const row = find(state.notifications, command.notificationId, 'notification');
      if (row.recipientId !== actorId) fail('Only the recipient dismisses a notification', 'FORBIDDEN');
      row.status = 'dismissed'; row.dismissedAt = ctx.at; result = { notificationId: row.id }; break;
    }
    default: fail('Unknown billing command');
  }
  state.household.revision++;
  const beforeJson = {}, afterJson = {};
  // Retain precise old/new values for changed records. New immutable financial
  // records and their creation commands already retain their original values.
  for (const [collection, oldRows] of Object.entries(input)) {
    if (!Array.isArray(oldRows) || collection === 'commandHistory') continue;
    const currentRows = new Map(state[collection].map(row => [row.id, row]));
    for (const oldRow of oldRows) {
      const newRow = currentRows.get(oldRow.id);
      if (canonical(oldRow) === canonical(newRow)) continue;
      (beforeJson[collection] ||= []).push(clone(oldRow));
      (afterJson[collection] ||= []).push(clone(newRow));
    }
  }
  for (const key of Object.keys(input.household)) if (key !== 'revision' && canonical(input.household[key]) !== canonical(state.household[key])) {
    (beforeJson.household ||= {})[key] = clone(input.household[key]); (afterJson.household ||= {})[key] = clone(state.household[key]);
  }
  state.commandHistory.push({ id: entityId('command', command.commandId), kind: 'command', commandId: command.commandId, actorId, type: command.type,
    revision: state.household.revision, requestJson: clone(command), resultJson: clone(result), occurredAt: ctx.at, beforeJson, afterJson });
  return { state, result, replayed: false };
}
