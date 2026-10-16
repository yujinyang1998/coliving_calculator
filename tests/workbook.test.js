import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calculateExcelCompatible } from '../packages/calculation/index.js';

// Optional private integration suite. Run the local inspector first; never commit its output.
const report = JSON.parse(readFileSync(new URL('../.private/verification/workbook.json', import.meta.url)));
for (const sheet of report.sheets) {
  test(`private workbook sheet ${sheet.sheet}: room totals and bill totals match caches`, () => {
    const c = sheet.cells;
    const val = key => c[key].value;
    const input = {
      rooms: [[2, 3], [4], [5]].map((rows, i) => ({ id: `room-${i}`, residents: rows.map(row => ({ id: `p-${row}`, days: Number(val(`C${row}`)) })) })),
      bills: Object.fromEntries([
        ['electricity', 'B9', 'C9'], ['water', 'D9', 'E9'],
        ['gas', 'F9', 'G9'], ['refuse', 'H9', 'I9'],
      ].map(([key, source, target]) => [key, { amount: val(source), multiplier: c[target].formula.split('*')[1] }])
        .concat([['internet', { amount: val('A11'), multiplier: '1' }]])),
    };
    const result = calculateExcelCompatible(input);
    const near = (actual, key) => assert.ok(Math.abs(actual - Number(val(key))) < 0.000001, `Cell ${key} exceeds cached-value tolerance`);
    [2, 4, 5].forEach((row, i) => {
      near(result.rooms[i].total.value, `J${row}`);
      near(result.rooms[i].utilities.value, `I${row}`);
      near(result.rooms[i].electricity.value, `D${row}`);
      near(result.rooms[i].refuse.value, `G${row}`);
    });
    near(result.total.value, 'J10');
    near(result.personDays, 'C7');
    near(result.roomDays, 'C6');
  });
}