import { ApiError } from './errors.js';
import { verifyFirebase } from './firebase.js';
import { createBillingV3Repository } from '../../packages/billing-v3/repository.js';
import { COLLECTIONS } from '../../packages/billing-v3/storage-schema.js';
import { executeWorkflow, previewSettlement, outstandingObligations, repeatSourceFingerprint, compareBillingPeriods } from '../../packages/billing-v3/workflow.js';
import { calculateOrdinaryBill, calculateImportedInvoice, historicalChargeBreakdown } from '../../packages/billing-v3/calculations.js';
import { measuredD1 } from './storage-metrics.js';
import { TRACE_HEADER, safeTraceId, safeApiAction } from './telemetry.js';
import { createServerTiming } from './server-timing.js';

const jsonReply = (value, status = 200) => Response.json(value, { status, headers: {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
} });
const pick = (record, fields) => Object.fromEntries(fields.filter(key => record[key] !== undefined).map(key => [key, record[key]]));
const id = value => { if (typeof value !== 'string' || !/^[A-Za-z0-9_:%.-]{1,220}$/.test(value)) throw new ApiError('Choose a valid record.', 422, 'VALIDATION'); return value; };
const day = value => {
  const parsed = typeof value === 'string' ? new Date(`${value}T00:00:00Z`) : new Date(NaN);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '') || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new ApiError('Choose a valid date.', 422, 'VALIDATION');
  return value;
};
const owner = (state, actor) => state.household.primaryOwnerId === actor || state.members.some(row => row.id === actor && row.role === 'owner' && row.active);
const safeMember = row => pick(row, ['id', 'name', 'role', 'active', 'current', 'roomId', 'tenancyStart', 'tenancyEnd']);
function safeRoomNames(state) {
  const names = Object.fromEntries(Object.entries(state.household.roomNames || {}).filter(([, value]) => typeof value === 'string' && value.trim()));
  for (const roomId of new Set(state.members.map(member => member.roomId).filter(Boolean))) {
    if (Object.hasOwn(names, roomId)) continue;
    const occupants = state.members.filter(member => member.roomId === roomId), current = occupants.filter(member => member.current !== false && member.active !== false);
    const labels = new Set();
    for (const member of current.length ? current : occupants) {
      let latest;
      for (const entry of member.sourceEvidence?.historical || []) if (entry.person?.roomId === roomId && typeof entry.person.roomName === 'string' && entry.person.roomName.trim()) latest = entry.person.roomName;
      if (latest) labels.add(latest);
    }
    if (labels.size === 1) Object.defineProperty(names, roomId, { value: [...labels][0], enumerable: true });
  }
  return names;
}
const safeCalculation = row => pick(row, ['billId', 'invoiceId', 'billIds', 'amountCents', 'shares', 'rooms', 'rounding', 'normalization', 'engineVersion', 'error']);
const safePayment = (row, detailed) => detailed ? row : pick(row, ['id', 'kind', 'status', 'fromId', 'toId', 'billId', 'invoiceId', 'amountCents', 'paidOn']);
const safeBill = (row, detailed) => detailed ? row : pick(row, ['id', 'periodId', 'invoiceId', 'position', 'category', 'amount', 'multiplier', 'taxBasis', 'amountCents', 'start', 'end', 'participantIds', 'method', 'status', 'attendanceMode', 'sourceKind']);
const safeSettlement = row => {
  const source = row.snapshot?.calculation;
  const calculation = Array.isArray(source) ? source : source && typeof source === 'object' ? [source] : row.sourceEvidence?.record?.shares
    ? [{ amountCents: row.sourceEvidence.record.amountCents, shares: row.sourceEvidence.record.shares, rooms: row.sourceEvidence.record.rooms }] : [];
  return { ...pick(row, ['id', 'version', 'kind', 'supersedesId', 'correctsId', 'billIds', 'periodIds', 'revision', 'status', 'createdBy', 'publishedAt']), snapshot: { calculation: calculation.map(safeCalculation) } };
};
function envelope(state, session, env, scope, data) {
  const isOwner = owner(state, session.actor);
  return { apiVersion: 3, actor: session.actor, environment: ['development', 'staging'].includes(env.APP_ENV) ? env.APP_ENV : 'production', scope,
    household: { ...pick(state.household, ['id', 'name', 'revision', 'primaryOwnerId', 'currency', 'writesPaused', ...(isOwner ? ['policies', 'entryPresets', 'checklistTemplate'] : [])]), roomNames: safeRoomNames(state) },
    members: state.members.map(safeMember), data };
}
function periodData(state, actor) {
  const isOwner = owner(state, actor);
  const calculations = [], seen = new Set();
  for (const bill of state.bills) {
    const targetId = bill.sourceKind === 'workbook' ? bill.invoiceId : bill.id;
    if (seen.has(targetId)) continue; seen.add(targetId);
    try { calculations.push(safeCalculation(bill.sourceKind === 'workbook' ? calculateImportedInvoice(state, state.invoices.find(row => row.id === bill.invoiceId)) : calculateOrdinaryBill(state, bill))); }
    catch { calculations.push({ billId: bill.id, invoiceId: bill.invoiceId, error: 'Complete the required attendance, room shares and provider review to calculate this charge.' }); }
  }
  return { period: isOwner ? state.billingPeriods[0] : pick(state.billingPeriods[0] || {}, ['id', 'label', 'month', 'start', 'end', 'order', 'status', 'checklist']),
    bills: state.bills.map(row => safeBill(row, isOwner)), invoices: state.invoices.map(row => isOwner ? { ...row, ...(row.kind === 'ordinary' ? { repeatFingerprint: repeatSourceFingerprint(state, row.id) } : {}) } : pick(row, ['id', 'periodId', 'kind', 'billingMonth', 'amountCents', 'reviewed'])),
    attendance: state.attendance.filter(row => isOwner || row.memberId === actor).map(row => isOwner ? row : pick(row, ['id', 'memberId', 'mode', 'date', 'present', 'start', 'end', 'days', 'periodId', 'sourceBillId', 'status'])),
    payments: state.payments.map(row => safePayment(row, isOwner)), settlements: state.settlements.map(safeSettlement), calculations,
    historicalBreakdown: state.bills.some(row => row.sourceKind === 'workbook') ? historicalChargeBreakdown(state, state.billingPeriods[0]?.id) : null };
}
function sameOrigin(request, env) {
  const expected = env.APP_ORIGIN, actual = new URL(request.url).origin;
  if (expected !== actual || request.headers.get('Origin') && request.headers.get('Origin') !== expected
    || request.headers.get('X-Coliving-Request') !== '1' || ['cross-site', 'same-site'].includes(request.headers.get('Sec-Fetch-Site'))
    || request.method !== 'GET' && request.headers.get('Origin') !== expected) throw new ApiError('Open this action from the household webpage.', 403, 'CSRF');
}
async function body(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '') || request.headers.get('Content-Encoding')) throw new ApiError('Send an uncompressed JSON command.', 415, 'CONTENT_TYPE');
  if (Number(request.headers.get('Content-Length')) > 128000 || !request.body) throw new ApiError('This submission is too large or empty.', 413, 'SIZE_LIMIT');
  const reader = request.body.getReader(), chunks = []; let length = 0;
  while (true) { const { done, value } = await reader.read(); if (done) break; length += value.length; if (length > 128000) { await reader.cancel(); throw new ApiError('This submission is too large.', 413, 'SIZE_LIMIT'); } chunks.push(value); }
  const bytes = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value) || ['actor', 'actorId', 'state', 'session', '__proto__', 'constructor', 'prototype'].some(key => Object.hasOwn(value, key))) throw new Error();
    return value;
  } catch { throw new ApiError('The submission is not valid JSON.', 400, 'JSON'); }
}
const select = (collection, whereSQL, params = []) => ({ collection, ...(whereSQL ? { whereSQL, params } : {}) });
const viewSelect = (collection, fields, whereSQL, params) => ({ ...select(collection, whereSQL, params), fields });
function periodSelections(periodId) {
  return [select('billingPeriods', 'id=?', [periodId]), select('bills', 'period_id=?', [periodId]), select('invoices', 'period_id=?', [periodId]),
    // Separate indexed branches form the same union inside one consistent batch.
    // readScope deduplicates shared calendar rows and restores saved ordinal order.
    select('attendance', 'period_id=?', [periodId]),
    select('attendance', 'source_bill_id IN (SELECT id FROM bv3_bills WHERE household_id=? AND period_id=?)', ['$household', periodId]),
    select('attendance', 'mode=\'calendar\' AND date BETWEEN (SELECT MIN(start) FROM bv3_bills WHERE household_id=? AND period_id=?) AND (SELECT MAX(end) FROM bv3_bills WHERE household_id=? AND period_id=?)', ['$household', periodId, '$household', periodId]),
    select('payments', 'bill_id IN (SELECT id FROM bv3_bills WHERE household_id=? AND period_id=?)', ['$household', periodId]),
    select('payments', 'invoice_id IN (SELECT id FROM bv3_invoices WHERE household_id=? AND period_id=?)', ['$household', periodId]),
    select('settlements', 'EXISTS(SELECT 1 FROM json_each(period_ids) WHERE value=?)', [periodId])];
}
function resolveParams(selections, householdId) { return selections.map(row => ({ ...row, params: row.params?.map(value => value === '$household' ? householdId : value) })); }
const workflowSelections = command => COLLECTIONS.filter(name => !['members', 'loginIdentities', 'commandHistory', 'notifications'].includes(name)).map(name => select(name))
  .concat(command.commandId ? [select('commandHistory', 'command_id=?', [command.commandId])] : [])
  // Commands append notices. Only dismissal reads an existing notice; unseen
  // rows remain untouched by commitScope, and ID collisions still fail atomically.
  .concat(command.type === 'dismissNotification' ? [select('notifications', 'id=?', [id(command.notificationId)])] : []);
function previewSelections(householdId) {
  // Preview needs confirmed funding and historical receipt evidence, not a
  // balance calculation. Keep every period/bill/settlement for the exact same
  // readiness and correction decisions; all mutations still load full cash history.
  const active = "SELECT id FROM bv3_payments WHERE household_id=? AND kind IN ('repayment','owner-reconciled') AND status='confirmed'";
  const linked = `SELECT obligation_id FROM bv3_payment_allocations WHERE household_id=? AND payment_id IN (${active})`;
  return workflowSelections({}).filter(row => !['payments', 'paymentAllocations', 'obligations'].includes(row.collection)).concat([
    select('payments', "kind IN ('provider','repayment','owner-reconciled') AND status='confirmed'"),
    select('paymentAllocations', `payment_id IN (${active})`, [householdId]),
    select('obligations', `id IN (${linked})`, [householdId, householdId]),
    // A receipt may allocate to a refund. historicalTasks follows its immutable
    // original root to identify the invoice, including unrelated allocations.
    select('obligations', `id IN (SELECT root_id FROM bv3_obligations WHERE household_id=? AND id IN (${linked}))`, [householdId, householdId, householdId]),
  ]);
}

const periodIndexFields = ['id', 'label', 'month', 'start', 'end', 'order', 'status'];
const periodIndex = state => [...state.billingPeriods].sort(compareBillingPeriods).map(row => pick(row, periodIndexFields));
const attendanceFields = ['id', 'memberId', 'mode', 'date', 'present', 'start', 'end', 'days', 'periodId', 'sourceBillId', 'status', 'revision'];
function notificationSelections(actor) {
  return [select('notifications', 'recipient_id=?', [actor]), viewSelect('payments', ['id', 'status']),
    viewSelect('settlements', ['id', 'status', 'supersedesId', 'correctsId'])];
}
function notificationsData(state) {
  return state.notifications.map(row => {
    const payment = state.payments.find(item => item.id === row.targetPaymentId), settlement = state.settlements.find(item => item.id === row.targetSettlementId);
    const replacement = settlement && state.settlements.find(item => item.supersedesId === settlement.id || item.correctsId === settlement.id);
    return { ...pick(row, ['id', 'type', 'targetSettlementId', 'targetAttendanceId', 'targetPaymentId', 'payload', 'status', 'dismissedAt', 'createdRevision']), occurredAt: row.history?.[0]?.at,
      currentStatus: payment?.status || (replacement ? replacement.status === 'scheduled' ? 'correction-scheduled' : 'superseded' : settlement?.status) || null };
  });
}
function attendanceSelection(memberId, start, end) {
  return viewSelect('attendance', attendanceFields, 'member_id=? AND ((mode=\'calendar\' AND date BETWEEN ? AND ?) OR (mode=\'count\' AND start<=? AND end>=?))', [memberId, start, end, end, start]);
}
function startupOptions(url, actor) {
  const section = url.searchParams.get('section') || 'home';
  if (!['home', 'bills', 'attendance', 'balances', 'household', 'notifications'].includes(section)) throw new ApiError('Choose a valid billing page.', 422, 'VALIDATION');
  if (url.searchParams.has('billId') && url.searchParams.has('invoiceId')) throw new ApiError('Choose one bill or invoice.', 422, 'VALIDATION');
  const target = url.searchParams.has('billId') ? { collection: 'bills', id: id(url.searchParams.get('billId')) }
    : url.searchParams.has('invoiceId') ? { collection: 'invoices', id: id(url.searchParams.get('invoiceId')) } : null;
  const periodId = url.searchParams.has('periodId') ? id(url.searchParams.get('periodId')) : '';
  let attendance;
  if (section === 'attendance') {
    const memberId = id(url.searchParams.get('memberId') || actor), start = day(url.searchParams.get('start')), end = day(url.searchParams.get('end'));
    if (start > end || (Date.parse(end) - Date.parse(start)) / 86400000 > 366) throw new ApiError('Choose a range no longer than a year.', 422, 'VALIDATION');
    attendance = { memberId, start, end };
  }
  return { section, target, periodId, attendance };
}
function startupSelections(options, periodId, householdId) {
  if (['home', 'bills'].includes(options.section)) return periodId ? resolveParams(periodSelections(periodId), householdId) : [];
  if (options.section === 'attendance') {
    const { memberId, start, end } = options.attendance;
    return [attendanceSelection(memberId, start, end), ...(periodId ? [viewSelect('attendance', attendanceFields, 'mode=\'count\' AND (period_id=? OR source_bill_id IN (SELECT id FROM bv3_bills WHERE household_id=? AND period_id=?))', [periodId, householdId, periodId]), viewSelect('bills', ['id'], 'period_id=?', [periodId])] : [])];
  }
  if (options.section === 'balances') return [
    viewSelect('obligations', ['id', 'rootId', 'settlementId', 'billId', 'invoiceId', 'fromId', 'toId', 'kind', 'status', 'amountCents', 'originalChargeCents', 'correctedChargeCents']),
    viewSelect('payments', ['id', 'kind', 'sourceKind', 'status', 'fromId', 'toId', 'amountCents', 'paidOn', 'reference', 'reason', 'history'], "kind<>'provider'"),
    viewSelect('paymentAllocations', ['id', 'paymentId', 'obligationId', 'amountCents']),
    viewSelect('bills', ['id', 'category'], 'id IN (SELECT bill_id FROM bv3_obligations WHERE household_id=?)', [householdId])];
  if (options.section === 'notifications') return notificationSelections(options.actor);
  return [];
}
function startupPage(state, options, selectedPeriodId) {
  const { section, actor } = options, isOwner = owner(state, actor);
  if (section === 'home') {
    const period = state.billingPeriods.find(row => row.id === selectedPeriodId);
    return { period: period ? pick(period, ['id', 'label', 'month', 'start', 'end', 'order', 'status', 'checklist']) : null,
      chargeCount: state.bills.length, invoiceCount: state.invoices.length + state.bills.filter(row => !row.invoiceId).length,
      historicalBreakdown: state.bills.some(row => row.sourceKind === 'workbook') ? historicalChargeBreakdown(state, selectedPeriodId) : null };
  }
  if (section === 'bills') return selectedPeriodId ? periodData(state, actor) : { bills: [], invoices: [], attendance: [], payments: [], settlements: [], calculations: [], historicalBreakdown: null };
  if (section === 'attendance') {
    const { memberId, start, end } = options.attendance;
    if (!isOwner && memberId !== actor) throw new ApiError('Only your own attendance is available.', 403, 'FORBIDDEN');
    const calendarRange = row => row.mode === 'calendar' ? row.date >= start && row.date <= end : row.start <= end && row.end >= start;
    const periodBillIds = new Set(state.bills.map(row => row.id));
    return { attendance: state.attendance.filter(row => row.memberId === memberId && calendarRange(row)).map(row => pick(row, attendanceFields)),
      historicalCounts: state.attendance.filter(row => row.mode === 'count' && (isOwner || row.memberId === actor)
        && (row.periodId === selectedPeriodId || periodBillIds.has(row.sourceBillId))).map(row => pick(row, attendanceFields)) };
  }
  if (section === 'balances') {
    const payments = state.payments.filter(row => isOwner || row.fromId === actor || row.toId === actor);
    return { obligations: outstandingObligations(state).filter(row => isOwner || row.fromId === actor || row.toId === actor).map(row => {
      const bill = state.bills.find(item => item.id === row.billId), label = bill ? bill.category.replace(/(^|-)([a-z])/g, (_, separator, letter) => `${separator ? ' ' : ''}${letter.toUpperCase()}`) : row.invoiceId ? 'Earlier provider invoice' : 'Earlier charge';
      return { ...pick(row, ['id', 'rootId', 'settlementId', 'billId', 'invoiceId', 'fromId', 'toId', 'kind', 'status', 'amountCents', 'remainingCents']), billLabel: label };
    }), payments: payments.map(row => pick(row, ['id', 'kind', 'sourceKind', 'status', 'fromId', 'toId', 'amountCents', 'paidOn', 'reference', 'reason', 'history'])) };
  }
  if (section === 'notifications') return { notifications: notificationsData(state) };
  return {};
}
async function startupSnapshot(repo, session, url, timing) {
  const options = { ...startupOptions(url, session.actor), actor: session.actor };
  for (let attempt = 0; attempt < 2; attempt++) {
    const { state: indexState } = await repo.readScope(session, [viewSelect('billingPeriods', periodIndexFields), ...(options.target ? [viewSelect(options.target.collection, ['id', 'periodId'], 'id=?', [options.target.id])] : [])], { cache: true });
    const billingPeriods = timing.sync('projection', () => periodIndex(indexState));
    let selectedPeriodId;
    if (options.target) {
      selectedPeriodId = indexState[options.target.collection][0]?.periodId;
      if (!selectedPeriodId || !billingPeriods.some(row => row.id === selectedPeriodId)) throw new ApiError('This bill or invoice was not found in your household.', 404, 'NOT_FOUND');
    } else selectedPeriodId = billingPeriods.some(row => row.id === options.periodId) ? options.periodId : billingPeriods[0]?.id || '';
    const selections = startupSelections(options, selectedPeriodId, session.householdId);
    const state = selections.length ? (await repo.readScope(session, selections, { cache: true })).state : indexState;
    if (state.household.revision !== indexState.household.revision) continue;
    const page = timing.sync('projection', () => startupPage(state, options, selectedPeriodId));
    return { state, data: { section: options.section, billingPeriods, selectedPeriodId, page } };
  }
  throw new ApiError('Saved records changed while opening this page. Retry loading before editing; your entries are kept.', 409, 'SNAPSHOT_CHANGED');
}

/** Identity comes from the verified Firebase token. Body actor IDs and
 * browser-selected household roles never grant access. */
export function createBillingV3Api({ verifyIdentity, repository = createBillingV3Repository } = {}) {
  return { async fetch(request, env) {
    const timing = createServerTiming(), finishApp = timing.start('app');
    let finishProjection;
    const reply = (value, status) => {
      finishProjection?.(); finishProjection = undefined;
      const response = timing.sync('serialization', () => jsonReply(value, status));
      finishApp(); response.headers.set('Server-Timing', timing.header());
      return response;
    };
    let measurement;
    try {
      const url = new URL(request.url), path = url.pathname;
      if (env.AUTH_PROVIDER !== 'firebase') throw new ApiError('Household sign-in is not configured.', 503, 'CONFIGURATION');
      const claims = await timing.measure('auth', () => (verifyIdentity || verifyFirebase)(request, env, timing));
      if (request.method === 'OPTIONS') throw new ApiError('Cross-origin API access is not supported.', 403, 'CSRF');
      measurement = measuredD1(env.DB, { statementLimit: path === '/api/backup' ? 49 : 40, timing });
      const repo = repository(measurement.db, { cacheBinding: env.DB }), session = await timing.measure('repo_identity', () => repo.identity(claims));
      if (!path.startsWith('/api/v3/') && path !== '/api/backup') throw new ApiError('Not found.', 404, 'NOT_FOUND');
      if (request.method !== 'GET' || path === '/api/backup') sameOrigin(request, env);
      if (path === '/api/backup' && request.method === 'GET') {
        const { state: metadata } = await repo.readScope(session, []);
        if (!owner(metadata, session.actor)) throw new ApiError('Only owners may export the household.', 403, 'FORBIDDEN');
        const state = await repo.load(session);
        return reply({ formatVersion: 3, source: 'shared-d1', savedAt: new Date().toISOString(), state });
      }
      if (request.method === 'POST' && ['/api/v3/preview', '/api/v3/commands'].includes(path)) {
        const command = await body(request);
        if (request.headers.get('X-Coliving-Actor') !== session.actor) throw new ApiError('Your signed-in account changed. Reload and review your retained entries.', 409, 'SESSION_CHANGED');
        if (command.householdId !== session.householdId) throw new ApiError('Household mismatch.', 403, 'FORBIDDEN');
        if (path.endsWith('/commands')) id(command.commandId);
        const traceId = safeTraceId(request.headers.get(TRACE_HEADER)), action = path.endsWith('/preview') ? 'read' : safeApiAction(command.type);
        if (traceId && action) console.info(JSON.stringify({ event: 'household-api-action', traceId, action }));
        const selections = path.endsWith('/preview') ? previewSelections(session.householdId) : workflowSelections(command);
        const { state } = await repo.readScope(session, selections);
        if (path.endsWith('/preview')) return reply(timing.sync('projection', () => envelope(state, session, env, 'preview', { review: previewSettlement(state, session.actor, command) })));
        const { state: next, result } = timing.sync('projection', () => executeWorkflow(state, session.actor, command));
        const committed = next.household.revision !== state.household.revision ? await repo.commitScope(session, command, state, next) : null;
        const receipt = next.commandHistory.find(row => row.commandId === command.commandId);
        // A concurrent identical retry may have won the commit. Return its exact
        // saved result, rather than the independently prepared command result.
        return reply(timing.sync('projection', () => ({ ...envelope(next, session, env, 'command', { result: committed?.result ?? result }), receipt: { id: command.commandId, revision: committed?.revision ?? receipt?.revision ?? next.household.revision } })));
      }
      if (request.method !== 'GET') throw new ApiError('Not found.', 404, 'NOT_FOUND');
      const scope = path.slice('/api/v3/'.length);
      if (scope === 'startup') {
        const { state, data } = await startupSnapshot(repo, session, url, timing);
        // Aggregate, non-identifying workload facts distinguish the six startup
        // projections and conservatively bound later matching-month reads.
        const monthCounts = new Map();
        for (const row of data.billingPeriods) if (typeof row.month === 'string') monthCounts.set(row.month, (monthCounts.get(row.month) || 0) + 1);
        measurement.metrics.startupSection = data.section;
        measurement.metrics.startupPeriodMonthMax = Math.max(0, ...monthCounts.values());
        return reply(timing.sync('projection', () => envelope(state, session, env, 'startup', data)));
      }
      let selections = [];
      if (scope === 'periods') selections = [viewSelect('billingPeriods', periodIndexFields)];
      else if (scope === 'period') {
        let periodId = url.searchParams.get('periodId');
        if (!periodId) {
          const collection = url.searchParams.has('billId') ? 'bills' : 'invoices';
          const recordId = id(url.searchParams.get(collection === 'bills' ? 'billId' : 'invoiceId'));
          const { state: resolved } = await repo.readScope(session, [viewSelect(collection, ['id', 'periodId'], 'id=?', [recordId])]);
          periodId = resolved[collection][0]?.periodId;
          if (!periodId) throw new ApiError('This bill or invoice was not found in your household.', 404, 'NOT_FOUND');
        }
        selections = resolveParams(periodSelections(id(periodId)), session.householdId);
      }
      else if (scope === 'attendance') {
        const memberId = id(url.searchParams.get('memberId') || session.actor), start = day(url.searchParams.get('start')), end = day(url.searchParams.get('end'));
        if (start > end || (Date.parse(end) - Date.parse(start)) / 86400000 > 366) throw new ApiError('Choose a range no longer than a year.', 422, 'VALIDATION');
        selections = [attendanceSelection(memberId, start, end)];
      } else if (scope === 'balances') selections = [select('obligations'), select('payments', "kind<>'provider'"), select('paymentAllocations'), select('settlements')];
      else if (scope === 'notifications') selections = notificationSelections(session.actor);
      else if (scope !== 'session') throw new ApiError('Not found.', 404, 'NOT_FOUND');
      const { state } = await repo.readScope(session, selections), isOwner = owner(state, session.actor); let data = {};
      finishProjection = timing.start('projection');
      if (scope === 'periods') data.billingPeriods = periodIndex(state);
      if (scope === 'period') data = periodData(state, session.actor);
      if (scope === 'attendance') {
        const memberId = url.searchParams.get('memberId') || session.actor;
        if (!isOwner && memberId !== session.actor) throw new ApiError('Only your own attendance is available.', 403, 'FORBIDDEN');
        data.attendance = state.attendance.filter(row => row.memberId === memberId).map(row => pick(row, ['id', 'memberId', 'mode', 'date', 'present', 'start', 'end', 'days', 'periodId', 'sourceBillId', 'status', 'revision']));
      }
      if (scope === 'balances') {
        const payments = state.payments.filter(row => isOwner || row.fromId === session.actor || row.toId === session.actor);
        data = { obligations: outstandingObligations(state).filter(row => isOwner || row.fromId === session.actor || row.toId === session.actor).map(row => pick(row, ['id', 'rootId', 'settlementId', 'billId', 'invoiceId', 'fromId', 'toId', 'kind', 'status', 'amountCents', 'remainingCents'])),
          payments: payments.map(row => ({ ...pick(row, ['id', 'kind', 'sourceKind', 'status', 'fromId', 'toId', 'amountCents', 'paidOn', 'reference', 'reason', 'history']) })),
          paymentAllocations: state.paymentAllocations.filter(row => payments.some(payment => payment.id === row.paymentId)).map(row => pick(row, ['id', 'paymentId', 'obligationId', 'amountCents'])), settlements: state.settlements.map(safeSettlement) };
      }
      if (scope === 'notifications') data.notifications = notificationsData(state);
      return reply(envelope(state, session, env, scope, data));
    } catch (cause) {
      if (cause instanceof ApiError) return reply({ error: cause.message, code: cause.code }, cause.status);
      if (['VALIDATION', 'FORBIDDEN', 'CONFLICT', 'WRITES_PAUSED'].includes(cause?.code)) return reply({ error: cause.message, code: cause.code }, { VALIDATION: 422, FORBIDDEN: 403, CONFLICT: 409, WRITES_PAUSED: 503 }[cause.code]);
      return reply({ error: 'The household could not complete this request. Your entries are kept. Retry or reload saved changes.', code: 'UNAVAILABLE' }, 503);
    } finally {
      const traceId = safeTraceId(request.headers.get(TRACE_HEADER));
      if (measurement && traceId) console.info(JSON.stringify({ event: 'billing-v3-storage', traceId, ...measurement.metrics }));
    }
  } };
}
export default createBillingV3Api();
