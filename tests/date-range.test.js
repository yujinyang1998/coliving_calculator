import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCalendarDate, rangeErrors, dateRangeError, rangeSummary, rangePosition } from '../apps/client/src/date-range.js';
test('range summaries count both endpoints across leap days and the year boundary', () => {
  assert.match(rangeSummary('2028-02-28','2028-03-01'), /3 days, inclusive$/);
  assert.match(rangeSummary('2025-12-16','2026-01-15'), /31 days, inclusive$/);
  assert.match(rangeSummary('2028-02-29','2028-02-29'), /1 day, inclusive$/);
  assert.equal(formatCalendarDate('2028-02-29'),'29 Feb 2028');
  assert.equal(rangeSummary('2026-02-29','2026-03-01'),'');
});
test('range validation identifies the offending endpoint without repairing entered dates', () => {
  assert.equal(rangeErrors('2028-02','').start,'Start date must be a real date in YYYY-MM-DD format.');
  assert.equal(rangeErrors('','').start,undefined);
  assert.equal(rangeErrors('','',{required:true}).end,'Enter an end date.');
  assert.match(dateRangeError('2026-10-19','2026-10-18'),/End date must be on or after 19 Oct 2026/);
  assert.match(dateRangeError('2026-01-01','2027-01-02'),/366 days/);
  assert.match(dateRangeError('2026-01-01','2026-01-03',{min:'2026-01-02'}),/Start date must be between/);
});
test('range decoration distinguishes first, last, interior and one-day selections', () => {
  for(const [date,expected] of [['2025-12-30','outside'],['2025-12-31','start'],['2026-01-01','middle'],['2026-01-02','end']]) assert.equal(rangePosition(date,'2025-12-31','2026-01-02'),expected);
  assert.equal(rangePosition('2028-02-29','2028-02-29','2028-02-29'),'single');
  assert.equal(rangePosition('2028-02-29','2028-03-01','2028-02-29'),'outside');
});
