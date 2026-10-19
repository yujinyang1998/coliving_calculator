import test from 'node:test';
import assert from 'node:assert/strict';
import { createDraftRecoveryCache, collectRecoveryDrafts, projectRecoveryPayload, recoveryDraftCount, clearAbsentRecoveryMetadata } from '../apps/client/src/draft-recovery.js';
import { reconcileDraft, rebaseEditorDrafts } from '../apps/client/src/preview-drafts.js';
import { refreshServiceAutofill } from '../apps/client/src/invoice-entry.js';

const scope = { dataset: 'synthetic', householdId: 'home', actorId: 'A' };
const storage = () => {
  const entries = new Map();
  return { get length() { return entries.size; }, getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key), key: index => [...entries.keys()][index], entries };
};
const composer = () => ({ id: 'invoice-stable', billingMonth: '2026-10', start: '2026-10-01', end: '2026-10-31', taxBasis: 'inclusive',
  participantIds: ['resident-a'], paid: false, paidOn: '2026-10-19', reference: '', revision: 7,
  rows: [{ id: 'bill-stable', category: 'water', amount: '42.50', useShared: true, details: null }],
  submissions: { createInvoice: { signature: '{"invoice":"stable"}', id: 'retry-stable' } } });
const payload = () => ({ editorDrafts: { 'invoice-composer': composer() }, billDrafts: {}, attendanceDrafts: {}, selectedMonth: '2026-10' });

test('imported editable inputs and retry identities recover without caching source data or finalization', () => {
  const input = { editorDrafts: {
    'imported-charge:history-2:water': { amount: '-1.2500', multiplier: '1.09', start: '', end: '', reason: 'Source correction', reviewedRevision: 8,
      open: true, baseline: { private: 'source' }, submissions: { updateImportedCharge: { id: 'retry-imported', signature: 'stable' } } },
    'imported-reconciliation': { id: 'transfer-history', fromId: 'a', toId: 'b', paidOn: '', reason: 'Receipt note', amounts: { claim: '2.50' }, reviewedRevision: 8 },
    'imported-source-review:history-2': { choice: 'keep', reason: 'Retain reviewed corrections', sourceFingerprint: 'source-2', reviewedRevision: 8, error: 'temporary', rawSource: 'excluded' },
    'imported-finalization:history-2': { targets: ['claim'], reviewedRevision: 8 },
  } };
  const projected = projectRecoveryPayload(input);
  assert.deepEqual(Object.keys(projected.editorDrafts), ['imported-charge:history-2:water', 'imported-reconciliation', 'imported-source-review:history-2']);
  assert.equal(projected.editorDrafts['imported-charge:history-2:water'].baseline, undefined);
  assert.deepEqual(projected.editorDrafts['imported-source-review:history-2'], { choice: 'keep', reason: 'Retain reviewed corrections', sourceFingerprint: 'source-2', reviewedRevision: 8 });
  const local = storage(), cache = createDraftRecoveryCache({ storage: local });
  cache.write({ ...scope, dataset: 'workbook' }, 8, projected);
  assert.deepEqual(cache.read({ ...scope, dataset: 'workbook' }).payload, projected);
});

test('pristine imported forms refreshed after a save are not mistaken for unfinished edits', () => {
  const key = 'imported-charge:history-2:water';
  const baseline = { amount: '10', reason: '', edited: false, reviewedRevision: 1 };
  const fresh = { ...baseline, amount: '20', reviewedRevision: 2 };
  const collect = draft => collectRecoveryDrafts({ editorDrafts: { [key]: draft }, editorBaselines: { [key]: baseline },
    billDrafts: {}, billBaselines: {}, attendanceDrafts: {}, attendanceBaselines: {} });
  assert.deepEqual(collect(fresh).editorDrafts, {});
  assert.equal(collect({ ...fresh, edited: true, reason: 'Local correction' }).editorDrafts[key].amount, '20');
});

test('reload recovery is scoped to the same dataset, household and account without restoring login', () => {
  const local = storage();
  createDraftRecoveryCache({ storage: local }).write(scope, 7, payload());
  const reload = createDraftRecoveryCache({ storage: local });
  assert.equal(reload.read({ ...scope, actorId: 'B' }), null);
  assert.equal(reload.read({ ...scope, householdId: 'other' }), null);
  assert.equal(reload.read({ ...scope, dataset: 'workbook' }), null);
  const restored = reload.read(scope);
  assert.equal(restored.revision, 7);
  assert.equal(restored.payload.editorDrafts['invoice-composer'].id, 'invoice-stable');
  assert.equal(restored.payload.editorDrafts['invoice-composer'].rows[0].id, 'bill-stable');
  assert.equal(restored.payload.editorDrafts['invoice-composer'].submissions.createInvoice.id, 'retry-stable');
  assert.equal(restored.session, undefined);
});

test('allowlist excludes workbook data, roles, baseline snapshots and confirmation/finalization commands', () => {
  const input = payload();
  Object.assign(input, { actor: 'A', workbook: { periods: ['private'] }, state: { snapshots: ['private'] } });
  Object.assign(input.editorDrafts, { 'monthly-finalization:2026-10': { billIds: ['one'], commandId: 'finalize' },
    'confirmReimbursement:r': { commandId: 'confirm' }, 'resident-form': { name: 'private name' },
    'invoice-weights:water': { weights: { private: 1 } } });
  Object.assign(input.editorDrafts['invoice-composer'], { snapshot: 'private', baseline: 'private', defaultsOpen: true });
  const projected = projectRecoveryPayload(input);
  assert.deepEqual(Object.keys(projected.editorDrafts), ['invoice-composer']);
  assert.equal(JSON.stringify(projected).includes('private'), false);
  assert.equal(projected.editorDrafts['invoice-composer'].defaultsOpen, undefined);
});

test('only edited forms are cached; successful scope clearing preserves unrelated unfinished forms', () => {
  const baseline = composer(); baseline.rows[0].amount = '';
  const current = composer();
  const transfer = { id: 'transfer-one', paidOn: '2026-10-19', reference: 'bank note', amounts: { bill: '12.50' }, reviewedRevision: 4 };
  const collect = baselines => collectRecoveryDrafts({ editorDrafts: { 'invoice-composer': current, 'reimbursement:B': transfer }, editorBaselines: baselines,
    billDrafts: {}, billBaselines: {}, attendanceDrafts: {}, attendanceBaselines: {}, selectedMonth: '2026-10' });
  const baselines = { 'invoice-composer': baseline, 'reimbursement:B': { ...transfer, reference: '' } };
  assert.equal(recoveryDraftCount(collect(baselines)), 2);
  baselines['invoice-composer'] = structuredClone(current); // success advances only this form's clean baseline
  assert.deepEqual(Object.keys(collect(baselines).editorDrafts), ['reimbursement:B']);
  baselines['reimbursement:B'] = structuredClone(transfer);
  assert.equal(recoveryDraftCount(collect(baselines)), 0);
});

test('zero attendance and explicit date selections survive without fabricating missing records', () => {
  const current = { presentDates: [], mode: 'absent', reviewed: true, reviewedRevision: 3, billIds: ['bill-a', 'bill-b'], commandId: 'zero-days' };
  const cached = collectRecoveryDrafts({ editorDrafts: { 'attendance-group:resident|period': current },
    editorBaselines: { 'attendance-group:resident|period': { ...current, reviewed: false } },
    billDrafts: {}, billBaselines: {}, attendanceDrafts: {}, attendanceBaselines: {} });
  assert.equal(recoveryDraftCount(cached), 1);
  const local = storage(), cache = createDraftRecoveryCache({ storage: local });
  cache.write(scope, 3, cached);
  assert.deepEqual(cache.read(scope).payload.editorDrafts['attendance-group:resident|period'], current);
});

test('repeated invoice recovery preserves stable preset rows, fixed zero, variable amounts and reviewed source identities', () => {
  const input = payload(), form = input.editorDrafts['invoice-composer'];
  form.presetId = 'preset-stable';
  form.periodReuse = { kind: 'saved', month: '2026-10', start: form.start, end: form.end, billIds: ['existing-water'], categories: ['water'], signature: 'original-period-source' };
  form.repeat = { sourceInvoiceId: 'source-invoice', sourceFingerprint: 'original-invoice-source', sourceMonth: '2026-09', rosterReviewed: false, rosterChanged: true,
    suggestedPeriods: [{ rowId: form.rows[0].id, start: '2026-10-01', end: '2026-10-31', category: 'water' }] };
  Object.assign(form.rows[0], { presetRowId: 'preset-row-zero', fixedAmount: true, sourceBillId: 'source-zero', previousAmount: '0.00', amount: '0.00' });
  form.rows.push({ id: 'variable-charge', presetRowId: 'preset-row-variable', category: 'electricity', amount: '', fixedAmount: false,
    sourceBillId: 'source-variable', previousAmount: '82.50', useShared: false, periodReuse: { kind: 'saved', month: '2026-10', start: '2026-10-02', end: '2026-10-30',
      billIds: ['custom-period-source'], categories: ['electricity'], signature: 'custom-period-signature' },
    details: { start: '2026-10-02', end: '2026-10-30', taxBasis: 'exclusive', participantIds: ['resident-a'] } });
  const local = storage(), cache = createDraftRecoveryCache({ storage: local });
  cache.write(scope, 7, input);
  const restored = cache.read(scope).payload.editorDrafts['invoice-composer'];
  assert.deepEqual(restored, form);
  assert.equal(restored.rows[0].fixedAmount, true);
  assert.equal(restored.rows[0].amount, '0.00');
  assert.equal(restored.rows[1].amount, '');
  assert.equal(restored.rows[1].periodReuse.signature, 'custom-period-signature');
  assert.equal(restored.repeat.rosterReviewed, false);
  form.repeat.sourceFingerprint = 'changed-after-caching';
  form.periodReuse.signature = 'changed-after-caching';
  assert.equal(cache.read(scope).payload.editorDrafts['invoice-composer'].repeat.sourceFingerprint, 'original-invoice-source');
  assert.equal(cache.read(scope).payload.editorDrafts['invoice-composer'].periodReuse.signature, 'original-period-source');
});

test('manual service-period intent and nested provenance allowlists survive recovery without importing source records', () => {
  const input = payload(), form = input.editorDrafts['invoice-composer'];
  form.start = ''; form.end = ''; form.periodReuse = { kind: 'manual', snapshot: { private: true } };
  form.rows[0].periodReuse = { kind: 'manual', sourceRecord: { private: true } };
  form.repeat = { sourceInvoiceId: 'source', sourceFingerprint: 'signature', sourceMonth: '2026-09', rosterReviewed: true, rosterChanged: false,
    rawSource: 'private', suggestedPeriods: [{ rowId: 'bill-stable', start: '2026-10-01', end: '2026-10-31', category: 'water', audit: 'private' }] };
  const local = storage(), cache = createDraftRecoveryCache({ storage: local });
  cache.write(scope, 7, input);
  const restored = cache.read(scope).payload.editorDrafts['invoice-composer'];
  assert.deepEqual(restored.periodReuse, { kind: 'manual' });
  assert.deepEqual(restored.rows[0].periodReuse, { kind: 'manual' });
  assert.equal(JSON.stringify(restored).includes('private'), false);
  refreshServiceAutofill(restored, [{ id: 'saved', billingMonth: '2026-10', start: '2026-10-01', end: '2026-10-31', category: 'water' }]);
  assert.equal(restored.start, '');
  assert.equal(restored.end, '');
});

test('restoring older cache input into a mounted form clears unrelated repeat and attendance-source metadata', () => {
  const old = composer(), mounted = { ...composer(), id: 'different-invoice', presetId: 'unrelated-preset', periodReuse: { kind: 'saved' }, repeat: { sourceInvoiceId: 'unrelated-source' }, commandId: 'unrelated-command' };
  const formReference = mounted;
  clearAbsentRecoveryMetadata('invoice-composer', mounted, old);
  Object.assign(mounted, structuredClone(old));
  assert.equal(mounted, formReference);
  assert.deepEqual(mounted, old);
  const group = { billIds: ['unrelated-bill'], reuse: { sourceBillIds: ['other-source'] }, selectionEdited: true, completed: true,
    reuseNeedsChoice: true, needsReview: true, reviewed: true, submissions: { submitAttendanceForBills: { id: 'unrelated-command', signature: 'other-input' } } };
  const oldGroup = { billIds: ['restored-bill'], presentDates: [], mode: 'present', reviewedRevision: 2, commandId: 'restored-command' };
  clearAbsentRecoveryMetadata('attendance-group:A:period', group, oldGroup);
  Object.assign(group, structuredClone(oldGroup));
  assert.deepEqual(group, oldGroup);
});

test('attendance recovery retains source provenance, frozen targets and explicit zero intent', () => {
  const current = { presentDates: [], mode: 'present', reviewedRevision: 3, billIds: ['pending-bill'], commandId: 'same-attendance-retry',
    selectionEdited: false, completed: false, reuseNeedsChoice: false,
    reuse: { sourceBillIds: ['submitted-zero'], sourceLabels: ['Water · 2026-10'], signature: 'source-signature', revision: 3, edited: false, rawSource: 'private' } };
  const dayBase = { presentDates: [], status: 'missing', mode: 'present', revision: 3, selectionEdited: false };
  const cached = collectRecoveryDrafts({ editorDrafts: { 'attendance-group:A:period': current },
    editorBaselines: { 'attendance-group:A:period': { ...current, reuse: null } }, billDrafts: {}, billBaselines: {},
    attendanceDrafts: { individual: { A: { ...dayBase, selectionEdited: true } } }, attendanceBaselines: { individual: { A: dayBase } } });
  const local = storage(), cache = createDraftRecoveryCache({ storage: local });
  cache.write(scope, 3, cached);
  const restored = cache.read(scope).payload;
  assert.deepEqual(restored.editorDrafts['attendance-group:A:period'].billIds, ['pending-bill']);
  assert.equal(restored.editorDrafts['attendance-group:A:period'].reviewedRevision, 3);
  assert.equal(restored.editorDrafts['attendance-group:A:period'].reuse.signature, 'source-signature');
  assert.equal(restored.editorDrafts['attendance-group:A:period'].reuse.rawSource, undefined);
  assert.equal(restored.attendanceDrafts.individual.A.selectionEdited, true);
  assert.equal(restored.attendanceDrafts.individual.A.status, 'missing');
  const saved = reconcileDraft(restored.attendanceDrafts.individual.A, dayBase, { ...dayBase, status: 'submitted', revision: 4 },
    { resetKeys: ['presentDates', 'status', 'selectionEdited'] });
  const afterSave = collectRecoveryDrafts({ editorDrafts: {}, editorBaselines: {}, billDrafts: {}, billBaselines: {},
    attendanceDrafts: { individual: { A: saved } }, attendanceBaselines: { individual: { A: { ...dayBase, status: 'submitted', revision: 4 } } } });
  assert.equal(recoveryDraftCount(afterSave), 0);
});

test('charge edits retain retry identities while clean attendance display changes are not unfinished work', () => {
  const billBase = { amount: '10', revision: 2 };
  const dayBase = { presentDates: [], reason: '', mode: 'present', revision: 2 };
  const result = collectRecoveryDrafts({ editorDrafts: { 'bill-edit-ui:bill': { error: 'Do not keep', submissions: { editBill: { id: 'same-retry', signature: 'same-input' } } } }, editorBaselines: {},
    billDrafts: { bill: { ...billBase, amount: '12' } }, billBaselines: { bill: billBase },
    attendanceDrafts: { bill: { A: { ...dayBase, mode: 'absent' } } }, attendanceBaselines: { bill: { A: dayBase } } });
  assert.equal(result.editorDrafts['bill-edit-ui:bill'].submissions.editBill.id, 'same-retry');
  assert.equal(result.editorDrafts['bill-edit-ui:bill'].error, undefined);
  assert.deepEqual(result.attendanceDrafts, {});
  assert.equal(recoveryDraftCount(result), 1);
});

test('stale recovered revisions and payment target IDs stay frozen until explicit review', () => {
  const bill = { amount: '42', revision: 3, recoveryStale: true };
  reconcileDraft(bill, { amount: '40', revision: 3 }, { amount: '50', revision: 9 }, { reviewChanges: true });
  assert.equal(bill.revision, 3);
  assert.equal(bill.amount, '42');
  assert.match(bill.reviewMessage, /review/);
  const forms = { composer: { revision: 3, recoveryStale: true }, payment: { reviewedRevision: 3, billIds: ['old-target'], expectedTotalCents: 1250 } };
  rebaseEditorDrafts(forms, 9);
  assert.equal(forms.composer.revision, 3);
  assert.deepEqual(forms.payment, { reviewedRevision: 3, billIds: ['old-target'], expectedTotalCents: 1250 });
});

test('corrupt, unsupported and scoped-mismatch recovery envelopes fail visibly', () => {
  const local = storage(), cache = createDraftRecoveryCache({ storage: local });
  cache.write(scope, 7, payload()); const key = local.key(0), original = local.getItem(key);
  for (const raw of ['not json', JSON.stringify({ ...JSON.parse(original), version: 99 }), JSON.stringify({ ...JSON.parse(original), scope: { ...scope, actorId: 'B' } })]) {
    local.setItem(key, raw); assert.throws(() => cache.read(scope), /could not be read/);
  }
  cache.clear(scope); assert.equal(cache.read(scope), null);
});

test('structurally damaged allowlisted fields are rejected before any form can restore', () => {
  const local = storage(), cache = createDraftRecoveryCache({ storage: local });
  cache.write(scope, 7, payload()); const key = local.key(0), original = local.getItem(key);
  const corruptions = [
    data => { data.editorDrafts['invoice-composer'].rows = [null]; },
    data => { data.editorDrafts['invoice-composer'].participantIds = 'resident-a'; },
    data => { data.editorDrafts['invoice-composer'].rows[0].useShared = false; },
    data => { data.editorDrafts['invoice-composer'].rows[0].details = []; },
    data => { data.editorDrafts['invoice-composer'].presetId = []; },
    data => { data.editorDrafts['invoice-composer'].rows[0].fixedAmount = 'yes'; },
    data => { data.editorDrafts['invoice-composer'].rows[0].sourceBillId = {}; },
    data => { data.editorDrafts['invoice-composer'].rows[0].previousAmount = {}; },
    data => { data.editorDrafts['invoice-composer'].rows[0].periodReuse = { kind: 'saved', billIds: 'wrong' }; },
    data => { data.editorDrafts['invoice-composer'].periodReuse = { kind: 'saved', month: '2026-10', start: '', end: '', billIds: 'source', categories: [], signature: '' }; },
    data => { data.editorDrafts['invoice-composer'].repeat = { sourceInvoiceId: 'source', sourceFingerprint: 'fingerprint', sourceMonth: '2026-09', rosterReviewed: 'yes', rosterChanged: false, suggestedPeriods: [] }; },
    data => { data.editorDrafts['invoice-composer'].repeat = { sourceInvoiceId: 'source', sourceFingerprint: 'fingerprint', sourceMonth: '2026-09', rosterReviewed: true, rosterChanged: false, suggestedPeriods: [null] }; },
    data => { data.editorDrafts['invoice-composer'].submissions = { createInvoice: { id: [], signature: {} } }; },
    data => { data.editorDrafts['attendance-group:period'] = { billIds: ['one'], presentDates: {}, mode: 'present', reviewedRevision: 7 }; },
    data => { data.editorDrafts['attendance-group:period'] = { billIds: ['one'], presentDates: [], mode: 'present', reviewedRevision: 7, reuse: { sourceBillIds: ['source'], sourceLabels: [], signature: {}, revision: 7, edited: false } }; },
    data => { data.editorDrafts['provider-payment:one'] = { billIds: ['one'], expectedTotalCents: '100', paidOn: '', reference: '', reviewedRevision: 7 }; },
    data => { data.editorDrafts['reimbursement:B'] = { id: 'transfer', paidOn: '', reference: '', reviewedRevision: 7, amounts: [] }; },
    data => { data.billDrafts = { one: { participantIds: null } }; },
    data => { data.attendanceDrafts = { one: { A: { presentDates: 'bad' } } }; },
    data => { data.attendanceDrafts = { one: { A: { presentDates: [], selectionEdited: 'false' } } }; },
    data => { data.attendanceDrafts = { one: { A: { presentDates: ['not-a-date'] } } }; },
    data => { data.editorDrafts['attendance-group:period'] = { billIds: ['one'], presentDates: ['2025-02-29'], mode: 'present', reviewedRevision: 7 }; },
    data => { data.billDrafts = { toString: { amount: '1' } }; },
    data => { data.attendanceDrafts = { one: { valueOf: { presentDates: [] } } }; },
  ];
  for (const damage of corruptions) {
    const record = JSON.parse(original); damage(record.payload); local.setItem(key, JSON.stringify(record));
    assert.throws(() => cache.read(scope), /could not be read/);
  }
  const unfinished = payload(); unfinished.editorDrafts['invoice-composer'].rows[0].amount = '12.'; unfinished.editorDrafts['invoice-composer'].start = 'unfinished date';
  cache.write(scope, 7, unfinished);
  assert.equal(cache.read(scope).payload.editorDrafts['invoice-composer'].rows[0].amount, '12.');
});

test('storage failure is reported and never converted to a successful cache write', () => {
  const full = { setItem() { throw new Error('Quota exceeded'); }, getItem() { throw new Error('Denied'); }, removeItem() { throw new Error('Denied'); } };
  const cache = createDraftRecoveryCache({ storage: full });
  assert.throws(() => cache.write(scope, 7, payload()), /could not be kept/);
  assert.throws(() => cache.read(scope), /could not be read/);
  assert.throws(() => cache.clear(scope), /could not be cleared/);
  assert.throws(() => createDraftRecoveryCache().write(scope, 7, payload()), /unavailable/);
});

test('logout clears one account and reset clears only the selected household dataset', () => {
  const local = storage(), cache = createDraftRecoveryCache({ storage: local });
  for (const identity of [scope, { ...scope, actorId: 'B' }, { ...scope, dataset: 'workbook' }, { ...scope, householdId: 'other' }]) cache.write(identity, 7, payload());
  cache.clear(scope);
  assert.equal(cache.read(scope), null); assert.ok(cache.read({ ...scope, actorId: 'B' }));
  cache.clearHousehold(scope);
  assert.equal(cache.read({ ...scope, actorId: 'B' }), null);
  assert.ok(cache.read({ ...scope, dataset: 'workbook' })); assert.ok(cache.read({ ...scope, householdId: 'other' }));
});

test('empty successful drafts remove the cache and old interrupted drafts expire', () => {
  let now = 1000; const local = storage(), cache = createDraftRecoveryCache({ storage: local, now: () => now });
  cache.write(scope, 7, payload()); cache.write(scope, 8, {});
  assert.equal(cache.read(scope), null);
  cache.write(scope, 8, payload()); now += 8 * 24 * 60 * 60 * 1000;
  assert.equal(cache.read(scope), null); assert.equal(local.length, 0);
});
