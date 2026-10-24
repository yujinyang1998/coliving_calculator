import { validDate } from './date-options.js';

// A tab-local convenience cache, deliberately separate from saved household data.
// Nothing in this module is a command, a login session, or a workbook response.
const PREFIX = 'coliving-unsubmitted-v1:';
const MAX_BYTES = 256 * 1024;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const safeKey = key => key !== 'prototype' && !Object.hasOwn(Object.prototype, key);
const pick = (value, keys) => Object.fromEntries(keys.filter(key => value?.[key] !== undefined).map(key => [key, copy(value[key])]));
const sharedKeys = ['start', 'end', 'taxBasis', 'participantIds'];
const retryKeys = ['commandId', 'submissions'];
const importedDraftKeys = ['amount', 'multiplier', 'start', 'end', 'days', 'reason', 'categories', 'roomSplits', 'bulkTargets',
  'id', 'payerId', 'fromId', 'toId', 'paidOn', 'reference', 'amounts', 'keepEdits', 'edited', 'choice', 'sourceFingerprint', 'reviewedRevision', ...retryKeys];
const importedDraft = key => key === 'imported-reconciliation' || /^imported-(charge|count|invoice|payment|payment-reversal|transfer-reversal|reconciliation|reversal|source|source-review):/.test(key);
const billKeys = ['billingMonth', 'amount', ...sharedKeys, 'payment', 'paidOn', 'reason', 'revision'];
const attendanceKeys = ['presentDates', 'status', 'mode', 'reason', 'revision', 'days', 'periodStart', 'periodEnd', 'selectionEdited', ...retryKeys];
const periodReuseKeys = ['kind', 'month', 'start', 'end', 'billIds', 'categories', 'signature', 'rowId', 'category'];
const repeatKeys = ['sourceInvoiceId', 'sourceFingerprint', 'sourceMonth', 'rosterReviewed', 'rosterChanged'];
const attendanceReuseKeys = ['sourceBillIds', 'sourceLabels', 'signature', 'revision', 'edited'];
const string = value => typeof value === 'string';
const boolean = value => typeof value === 'boolean';
const integer = value => Number.isSafeInteger(value) && value >= 0;
const strings = value => Array.isArray(value) && value.length <= 400 && value.every(string);
const dates = value => strings(value) && value.every(validDate);
const editable = value => string(value) || typeof value === 'number' && Number.isFinite(value);
const dictionary = value => object(value) && Object.keys(value).length <= 400 && Object.keys(value).every(safeKey);
const optional = (value, key, check) => value[key] === undefined || check(value[key]);
const fields = (value, checks) => object(value) && Object.entries(checks).every(([key, check]) => optional(value, key, check));
const detailsShape = value => object(value) && ['start', 'end', 'taxBasis'].every(key => string(value[key])) && strings(value.participantIds);
const retryShape = value => fields(value, { commandId: string, submissions: map => dictionary(map) && Object.values(map).every(entry => object(entry) && string(entry.id) && string(entry.signature)) });
const periodReuseShape = value => value === null || object(value) && ['manual', 'saved', 'suggested'].includes(value.kind)
  && (value.kind === 'manual' || ['month', 'start', 'end', 'signature'].every(key => string(value[key])) && strings(value.billIds) && strings(value.categories))
  && fields(value, { rowId: string, category: string });
const repeatShape = value => value === null || object(value) && ['sourceInvoiceId', 'sourceFingerprint', 'sourceMonth'].every(key => string(value[key]))
  && boolean(value.rosterReviewed) && boolean(value.rosterChanged) && Array.isArray(value.suggestedPeriods) && value.suggestedPeriods.length <= 100
  && value.suggestedPeriods.every(period => object(period) && ['rowId', 'start', 'end', 'category'].every(key => string(period[key])));
const attendanceReuseShape = value => value === null || object(value) && strings(value.sourceBillIds) && strings(value.sourceLabels)
  && string(value.signature) && integer(value.revision) && boolean(value.edited);
const projectNested = (value, keys) => object(value) ? pick(value, keys) : copy(value);

// Validate structure, not business validity: unfinished amount/date strings must
// still be recoverable and validated by their normal form on explicit Save.
export function assertRecoveryShape(payload) {
  if (!dictionary(payload)) throw new Error('Invalid recovery payload');
  for (const key of ['editorDrafts', 'billDrafts', 'attendanceDrafts']) if (payload[key] !== undefined && !dictionary(payload[key])) throw new Error('Invalid draft map');
  for (const [key, draft] of Object.entries(payload.editorDrafts || {})) {
    if (!object(draft)) throw new Error('Invalid editor draft');
    let valid = retryShape(draft);
    if (key === 'invoice-composer') valid &&= detailsShape(draft) && string(draft.id) && string(draft.billingMonth) && typeof draft.paid === 'boolean'
      && string(draft.paidOn) && string(draft.reference) && integer(draft.revision) && Array.isArray(draft.rows) && draft.rows.length > 0 && draft.rows.length <= 100
      && fields(draft, { presetId: string, periodReuse: periodReuseShape, repeat: repeatShape })
      && draft.rows.every(row => object(row) && string(row.id) && string(row.category) && editable(row.amount) && typeof row.useShared === 'boolean'
        && fields(row, { presetRowId: string, fixedAmount: boolean, sourceBillId: string, previousAmount: editable, periodReuse: periodReuseShape })
        && (row.details === null && row.useShared || detailsShape(row.details)));
    else if (key.startsWith('attendance-group:')) valid &&= strings(draft.billIds) && dates(draft.presentDates) && ['present', 'absent'].includes(draft.mode)
      && integer(draft.reviewedRevision) && fields(draft, { needsReview: boolean, reviewed: boolean, selectionEdited: boolean, completed: boolean,
        reuseNeedsChoice: boolean, reuse: attendanceReuseShape });
    else if (key.startsWith('provider-payment:')) valid &&= (draft.billIds === null || strings(draft.billIds)) && integer(draft.expectedTotalCents)
      && string(draft.paidOn) && string(draft.reference) && integer(draft.reviewedRevision);
    else if (key.startsWith('reimbursement:')) valid &&= string(draft.id) && string(draft.paidOn) && string(draft.reference) && integer(draft.reviewedRevision)
      && dictionary(draft.amounts) && Object.values(draft.amounts).every(editable);
    else if (importedDraft(key)) valid &&= fields(draft, {
      ...Object.fromEntries(['amount','multiplier','days'].map(field => [field, editable])),
      ...Object.fromEntries(['start','end','reason','id','payerId','fromId','toId','paidOn','reference','sourceFingerprint'].map(field => [field, string])),
      choice: value => ['', 'keep', 'replace'].includes(value),
      categories: strings, bulkTargets: strings, keepEdits: boolean, edited: boolean, reviewedRevision: integer,
      amounts: value => dictionary(value) && Object.values(value).every(editable),
      roomSplits: value => dictionary(value) && Object.values(value).every(room => dictionary(room) && Object.values(room).every(editable)),
    });
    if (!valid) throw new Error('Invalid editor input shape');
  }
  const billChecks = Object.fromEntries(['billingMonth', 'taxBasis', 'start', 'end', 'paidOn', 'reason'].map(key => [key, string]));
  for (const draft of Object.values(payload.billDrafts || {})) if (!fields(draft, { ...billChecks, amount: editable, payment: editable, participantIds: strings, revision: integer })) throw new Error('Invalid bill input shape');
  for (const people of Object.values(payload.attendanceDrafts || {})) {
    if (!dictionary(people)) throw new Error('Invalid attendance map');
    for (const draft of Object.values(people)) if (!fields(draft, { presentDates: dates, status: string, mode: value => ['present', 'absent'].includes(value), reason: string,
      revision: integer, days: editable, periodStart: string, periodEnd: string, selectionEdited: boolean }) || !retryShape(draft)) throw new Error('Invalid attendance input shape');
  }
}

export class DraftRecoveryError extends Error {
  constructor(message, code = 'STORAGE') { super(message); this.name = 'DraftRecoveryError'; this.code = code; }
}

// Older cache payloads omit newer convenience fields. Clear those fields before
// assigning restored input so a mounted draft cannot lend it a different source,
// preset or completed-batch state. Keep the reactive form object itself intact.
export function clearAbsentRecoveryMetadata(key, target, source) {
  const keys = key === 'invoice-composer' ? ['presetId', 'periodReuse', 'repeat', ...retryKeys]
    : key.startsWith('attendance-group:') ? ['selectionEdited', 'completed', 'reuseNeedsChoice', 'reuse', 'needsReview', 'reviewed', ...retryKeys] : [];
  for (const field of keys) if (!Object.hasOwn(source, field)) delete target[field];
}

export function projectEditorDraft(key, value) {
  if (!object(value)) return null;
  if (key === 'invoice-composer') {
    if (!Array.isArray(value.rows)) return null;
    return { ...pick(value, ['id', 'presetId', 'billingMonth', ...sharedKeys, 'paid', 'paidOn', 'reference', 'revision', ...retryKeys]),
      ...(value.periodReuse !== undefined ? { periodReuse: projectNested(value.periodReuse, periodReuseKeys) } : {}),
      ...(value.repeat !== undefined ? { repeat: object(value.repeat) ? { ...pick(value.repeat, repeatKeys),
        suggestedPeriods: Array.isArray(value.repeat.suggestedPeriods) ? value.repeat.suggestedPeriods.map(period => projectNested(period, ['rowId', 'start', 'end', 'category'])) : copy(value.repeat.suggestedPeriods) } : copy(value.repeat) } : {}),
      rows: value.rows.map(row => ({ ...pick(row, ['id', 'presetRowId', 'category', 'amount', 'fixedAmount', 'sourceBillId', 'previousAmount', 'useShared']),
        ...(row.periodReuse !== undefined ? { periodReuse: projectNested(row.periodReuse, periodReuseKeys) } : {}),
        details: object(row.details) ? pick(row.details, sharedKeys) : null })) };
  }
  if (key.startsWith('attendance-group:')) return { ...pick(value, ['billIds', 'presentDates', 'mode', 'needsReview', 'reviewed', 'reviewedRevision',
    'selectionEdited', 'completed', 'reuseNeedsChoice', ...retryKeys]),
    ...(value.reuse !== undefined ? { reuse: projectNested(value.reuse, attendanceReuseKeys) } : {}) };
  if (key.startsWith('provider-payment:')) return pick(value, ['billIds', 'expectedTotalCents', 'paidOn', 'reference', 'reviewedRevision', ...retryKeys]);
  if (key.startsWith('reimbursement:') && key !== 'reimbursement:') return pick(value, ['id', 'paidOn', 'reference', 'amounts', 'reviewedRevision', ...retryKeys]);
  if (key.startsWith('bill-edit-ui:')) return pick(value, retryKeys);
  if (importedDraft(key)) return pick(value, importedDraftKeys);
  return null;
}

const comparable = value => JSON.stringify(value, (key, item) => ['revision', 'reviewedRevision', 'commandId', 'submissions', 'mode'].includes(key) ? undefined : item);
export function changedDraft(value, baseline) { return comparable(value) !== comparable(baseline); }

// Explicit allowlists prevent future store additions from entering the cache.
export function projectRecoveryPayload(value) {
  const result = { editorDrafts: {}, billDrafts: {}, attendanceDrafts: {} };
  for (const [key, draft] of Object.entries(value?.editorDrafts || {})) {
    const projected = safeKey(key) && projectEditorDraft(key, draft);
    if (projected) result.editorDrafts[key] = projected;
  }
  for (const [id, draft] of Object.entries(value?.billDrafts || {})) if (safeKey(id) && object(draft)) result.billDrafts[id] = pick(draft, billKeys);
  for (const [billId, people] of Object.entries(value?.attendanceDrafts || {})) if (safeKey(billId) && object(people)) {
    const entries = Object.fromEntries(Object.entries(people).filter(([id, draft]) => safeKey(id) && object(draft)).map(([id, draft]) => [id, pick(draft, attendanceKeys)]));
    if (Object.keys(entries).length) result.attendanceDrafts[billId] = entries;
  }
  if (/^\d{4}-\d{2}$/.test(value?.selectedMonth)) result.selectedMonth = value.selectedMonth;
  return result;
}

export function recoveryDraftCount(payload) {
  return Object.keys(payload?.editorDrafts || {}).filter(key => !key.startsWith('bill-edit-ui:')).length + Object.keys(payload?.billDrafts || {}).length
    + Object.values(payload?.attendanceDrafts || {}).reduce((count, people) => count + Object.keys(people).length, 0);
}

export function collectRecoveryDrafts({ editorDrafts, editorBaselines, billDrafts, billBaselines, attendanceDrafts, attendanceBaselines, selectedMonth }) {
  const payload = projectRecoveryPayload({ editorDrafts, billDrafts, attendanceDrafts, selectedMonth });
  for (const [key, draft] of Object.entries(payload.editorDrafts)) {
    const base = projectEditorDraft(key, editorBaselines[key]);
    if (!Object.hasOwn(editorBaselines, key) || !changedDraft(draft, base || {}) || importedDraft(key) && draft.edited === false
      || key.startsWith('attendance-group:') && !draft.billIds?.length) delete payload.editorDrafts[key];
  }
  for (const [id, draft] of Object.entries(payload.billDrafts)) if (!billBaselines[id] || !changedDraft(draft, pick(billBaselines[id], billKeys))) delete payload.billDrafts[id];
  // Charge edit retry identities live beside the input fields in the UI store.
  // Include them only alongside an actual unfinished charge edit.
  for (const id of Object.keys(payload.billDrafts)) {
    const key = `bill-edit-ui:${id}`, retry = projectEditorDraft(key, editorDrafts[key]);
    if (retry && Object.keys(retry).length) payload.editorDrafts[key] = retry;
  }
  for (const [billId, people] of Object.entries(payload.attendanceDrafts)) {
    for (const [id, draft] of Object.entries(people)) if (!attendanceBaselines[billId]?.[id] || !changedDraft(draft, pick(attendanceBaselines[billId][id], attendanceKeys))) delete people[id];
    if (!Object.keys(people).length) delete payload.attendanceDrafts[billId];
  }
  return payload;
}

const scopeKey = scope => {
  if (!scope || !['synthetic', 'workbook', 'shared'].includes(scope.dataset) || typeof scope.householdId !== 'string' || !scope.householdId || typeof scope.actorId !== 'string' || !scope.actorId) throw new DraftRecoveryError('Sign in to this household before recovering a draft.', 'SCOPE');
  return PREFIX + [scope.dataset, scope.householdId, scope.actorId].map(encodeURIComponent).join(':');
};

export function createDraftRecoveryCache({ storage, now = () => Date.now() } = {}) {
  const useStorage = () => {
    if (!storage) throw new DraftRecoveryError('Draft recovery is unavailable in this tab. Keep this page open until you save.');
    return storage;
  };
  return {
    read(scope) {
      try {
        const raw = useStorage().getItem(scopeKey(scope));
        if (!raw) return null;
        if (raw.length > MAX_BYTES) throw new Error('size');
        const envelope = JSON.parse(raw);
        if (envelope.version !== 1 || JSON.stringify(envelope.scope) !== JSON.stringify(scope) || !Number.isSafeInteger(envelope.revision)
          || envelope.revision < 0 || !Number.isFinite(envelope.updatedAt) || !object(envelope.payload)) throw new Error('format');
        if (now() - envelope.updatedAt > MAX_AGE_MS) { useStorage().removeItem(scopeKey(scope)); return null; }
        assertRecoveryShape(envelope.payload);
        const payload = projectRecoveryPayload(envelope.payload);
        if (!recoveryDraftCount(payload)) return null;
        return { ...envelope, payload };
      } catch (cause) {
        if (cause instanceof DraftRecoveryError) throw cause;
        throw new DraftRecoveryError('The interrupted draft could not be read. Discard its recovery copy to start fresh; saved bills are unaffected.', 'READ');
      }
    },
    write(scope, revision, input) {
      try {
        const payload = projectRecoveryPayload(input), key = scopeKey(scope);
        assertRecoveryShape(payload);
        if (!recoveryDraftCount(payload)) { useStorage().removeItem(key); return false; }
        const raw = JSON.stringify({ version: 1, scope, revision, updatedAt: now(), payload });
        if (raw.length > MAX_BYTES) throw new Error('size');
        useStorage().setItem(key, raw); return true;
      } catch (cause) {
        if (cause instanceof DraftRecoveryError) throw cause;
        throw new DraftRecoveryError('Your unsubmitted draft could not be kept for reload. Keep this page open until you save.');
      }
    },
    clear(scope) {
      try { useStorage().removeItem(scopeKey(scope)); }
      catch { throw new DraftRecoveryError('The draft recovery copy could not be cleared in this tab.'); }
    },
    clearHousehold(scope) {
      try {
        const target = PREFIX + [scope.dataset, scope.householdId].map(encodeURIComponent).join(':') + ':';
        const keys = Array.from({ length: useStorage().length }, (_, index) => useStorage().key(index));
        for (const key of keys) if (key?.startsWith(target)) useStorage().removeItem(key);
      } catch { throw new DraftRecoveryError('Draft recovery copies for this household could not be cleared.'); }
    },
  };
}
