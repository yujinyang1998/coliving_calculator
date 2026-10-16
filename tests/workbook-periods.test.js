import test from 'node:test';
import assert from 'node:assert/strict';
import { workbookPeriods } from '../apps/client/src/workbook-periods.js';
test('workbook chronology starts 2025, crosses years, excludes template and rejects duplicates',()=>{
 const rows=[{sheet:1,label:'Base template'},{sheet:2,label:'14Jan-15Feb'},{sheet:12,label:'14Nov-15Dec'},{sheet:13,label:'16Dec-15Jan'},{sheet:14,label:'16Jan-15Feb'}];
 const periods=workbookPeriods(rows);
 assert.equal(periods.length,4);assert.equal(periods[0].periodStart,'2025-01-14');
 assert.equal(periods[2].periodEnd,'2026-01-15');assert.equal(periods[3].periodStart,'2026-01-16');
 assert.throws(()=>workbookPeriods([rows[1],rows[1]]),/Duplicate/);
 assert.equal(workbookPeriods([{sheet:7,label:'16June-14-July'}])[0].periodEnd,'2025-07-14');
});