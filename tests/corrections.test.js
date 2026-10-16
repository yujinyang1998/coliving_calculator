import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCorrections } from '../tools/verification/corrections.js';
import { reconciliationPreview } from '../apps/client/src/verification-model.js';
import { createDraft } from '../apps/client/src/model.js';

test('corrections preserve original cells and reject stale sources and old values', () => {
  const report = { sha256: 'source', sheets: [{ sheet: 1, cells: { C5: { value: '30.0' } } }] };
  const audit = { sourceSha256: 'source', changes: [{ sheet: 1, cell: 'C5', field: 'value', before: '30.0', after: '29.0', reason: 'Approved attendance cap' }] };
  const corrected = applyCorrections(report, audit);
  assert.equal(corrected.sheets[0].cells.C5.value, '29.0');
  assert.equal(report.sheets[0].cells.C5.value, '30.0');
  assert.throws(() => applyCorrections(corrected, audit), /old value/);
  assert.throws(() => applyCorrections({ ...report, sha256: 'other' }, audit), /source/);
});

test('invoice reconciliation uses exact fractions and does not secretly allocate adjustments', () => {
  const input = createDraft();
  input.bills.water = { amount: '1.01', multiplier: '1.09' };
  input.bills.gas.amount = '0'; input.bills.refuse.amount = '0';
  const invoices = [{ categories: ['water', 'gas', 'refuse'], amountCents: 110 }];
  const result = reconciliationPreview(input, invoices);
  assert.equal(result.adjustments[0].exact, '-9/10000');
  assert.equal(result.total.display, '111.10');
  assert.equal(result.adjustments[0].allocated, false);
  input.bills.water.amount = '';
  assert.equal(reconciliationPreview(input, invoices).result, null);
});