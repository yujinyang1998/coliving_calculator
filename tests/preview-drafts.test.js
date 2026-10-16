import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileDraft, rebaseEditorDrafts } from '../apps/client/src/preview-drafts.js';

test('unrelated saves advance revision without replacing unsaved bill edits', () => {
  const before = { amount: '100', start: '2026-01-01', revision: 0 };
  const draft = { ...before, amount: '120' };
  const result = reconcileDraft(draft, before, { ...before, revision: 1 });
  assert.equal(result, draft);
  assert.equal(result.amount, '120');
  assert.equal(result.revision, 1);
  assert.equal(result.reviewMessage, undefined);
});

test('external range change retains unsaved dates and marks them for visible review', () => {
  const before = { presentDates: ['2026-01-02'], periodStart: '2026-01-01', periodEnd: '2026-01-31', revision: 0 };
  const draft = { ...before, presentDates: ['2026-01-02', '2026-01-30'] };
  reconcileDraft(draft, before, { ...before, periodEnd: '2026-01-15', revision: 2 }, { reviewChanges: true });
  assert.deepEqual(draft.presentDates, ['2026-01-02', '2026-01-30']);
  assert.equal(draft.periodEnd, '2026-01-15');
  assert.equal(draft.revision, 2);
  assert.match(draft.reviewMessage, /review/i);
});

test('saving one form scope resets its fields while preserving another unsaved scope', () => {
  const before = { amount: '100', payment: '100', reason: '', revision: 0 };
  const draft = { ...before, amount: '120', payment: '130', reason: 'Provider receipt', reviewMessage: 'Review' };
  reconcileDraft(draft, before, { ...before, amount: '120', revision: 1 }, { resetKeys: ['amount'] });
  assert.equal(draft.amount, '120');
  assert.equal(draft.payment, '130');
  assert.equal(draft.reason, 'Provider receipt');
  assert.equal(draft.reviewMessage, 'Review');
});

test('saving reviewed attendance clears warning while retaining present/absent display preference', () => {
  const before = { presentDates: [], reason: '', mode: 'present', revision: 0 };
  const draft = { ...before, presentDates: ['2026-01-01'], mode: 'absent', reviewMessage: 'Review' };
  reconcileDraft(draft, before, { ...before, presentDates: ['2026-01-01'], revision: 1 }, { resetKeys: ['presentDates', 'reason'] });
  assert.equal(draft.reviewMessage, '');
  assert.equal(draft.mode, 'absent');
});

test('generic payment drafts rebase revision without discarding allocations or adding revision to navigation state', () => {
  const forms = { transfer: { revision: 2, toId: 'A', allocations: { water: '12.50' } }, navigation: { billId: 'water' } };
  rebaseEditorDrafts(forms, 5);
  assert.deepEqual(forms.transfer, { revision: 5, toId: 'A', allocations: { water: '12.50' } });
  assert.deepEqual(forms.navigation, { billId: 'water' });
});
