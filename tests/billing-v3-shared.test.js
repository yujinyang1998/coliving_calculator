import test from 'node:test';
import assert from 'node:assert/strict';
import { importedModel } from './helpers/billing-v3.js';
import { importedMoneyFingerprint } from '../packages/billing-v3/calculations.js';
import { importedFingerprint } from '../packages/calculation/imported-fingerprint.js';
import { shiftMonth } from '../packages/billing-v3/billing-month.js';

test('extracted fingerprint preserves saved historical invoice reviews including signed category values', () => {
  const model = importedModel();
  for (const invoice of model.invoices.filter(row => row.reviewed)) {
    assert.equal(importedMoneyFingerprint(model, invoice), invoice.reviewedFingerprint);
  }
  assert.equal(importedFingerprint({ home: '家 🏠', b: 2, a: 1 }), importedFingerprint({ a: 1, b: 2, home: '家 🏠' }));
  assert.notEqual(importedFingerprint({ a: '1' }), importedFingerprint({ a: 1 }));
});

test('shared month navigation preserves year boundaries and rejects dates beyond the supported range', () => {
  assert.equal(shiftMonth('2024-01', -1), '2023-12');
  assert.equal(shiftMonth('2024-12', 1), '2025-01');
  assert.throws(() => shiftMonth('2024-13', 1), /valid billing month/);
  assert.throws(() => shiftMonth('1900-01', -1), /valid billing month/);
  assert.throws(() => shiftMonth('2100-12', 1), /valid billing month/);
});
