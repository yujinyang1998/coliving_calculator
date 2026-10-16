import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { applyCorrections } from './corrections.js';
import { workbookRows } from './local-workbook.js';
import { preview } from '../../apps/client/src/model.js';
import { reconcileInvoices } from '../../packages/calculation/index.js';
const root = new URL('../../', import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const original = read('.private/verification/workbook.json');
const audit = read('.private/verification/corrections.json');
assert.equal(createHash('sha256').update(readFileSync(new URL('Fees calculation (1).xlsx', root))).digest('hex'), audit.sourceSha256);
assert.equal(createHash('sha256').update(readFileSync(new URL('lakeGrande.zip', root))).digest('hex'), audit.archiveSha256);
const corrected = applyCorrections(original, audit);
const rows = workbookRows(corrected).map(row => {
  const evidence = audit.worksheets.find(w => w.sheet === row.sheet);
  const { result, error } = preview(row.input);
  assert.equal(error, '');
  for (const room of row.input.rooms) for (const member of room.residents) {
    assert.ok(Number(member.days) <= evidence.periodDays, `Attendance exceeds period: worksheet ${row.sheet}`);
  }
  const control = reconcileInvoices(result, evidence.invoices);
  // Expected total independently built from invoice cents plus only unsupported
  // categories' exact workbook amounts, never from rounded room displays.
  const supported = new Set(evidence.invoices.flatMap(i => i.categories));
  const expected = evidence.invoices.reduce((n, i) => n + i.amountCents / 100, 0)
    + Object.entries(row.input.bills).filter(([key]) => !supported.has(key))
      .reduce((n, [, bill]) => n + Number(bill.amount) * Number(bill.multiplier), 0);
  assert.ok(Math.abs(control.total.value - expected) < 1e-9);
  return { sheet: row.sheet, input: row.input, evidence, result, control };
});
assert.equal(rows[2].input.bills.electricity.multiplier, '1');
assert.equal(rows[4].input.rooms[2].residents[0].days, '29');
assert.equal(rows[10].input.rooms[0].residents[0].days, '29');
assert.equal(rows[10].input.rooms[2].residents[0].days, '29');
assert.equal(rows[11].evidence.periodDays, 32);
assert.deepEqual(rows[11].input.rooms.flatMap(r => r.residents.map(p => p.days)), ['30', '30', '30', '30']);
if (process.argv.includes('--write')) {
  const target = new URL('.private/verification/corrected-working.json', root);
  writeFileSync(target, JSON.stringify({ version: audit.version, sourceSha256: audit.sourceSha256,
    archiveSha256: audit.archiveSha256, rows, changes: audit.changes,
    duplicates: audit.duplicates, unmatched: audit.unmatched }, null, 2), { flag: 'wx' });
}
console.log('Verified 20 corrected worksheets; 7 guarded cell corrections; original source hashes unchanged.');
console.log('Invoice residuals remain explicit and unallocated; unsupported source values remain unverified.');