import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDates, eligibleDates, presentDates, selectedDates, toLocalDate, fromLocalDate } from '../apps/client/src/calendar-selection.js';
test('date adapters retain date-only values, reject invalid dates and normalize duplicate selections', () => {
  assert.equal(fromLocalDate(toLocalDate('2024-02-29')), '2024-02-29');
  assert.deepEqual(normalizeDates(['2024-03-01','2024-02-29','2024-03-01'], '2024-02-28','2024-03-01'), ['2024-02-29','2024-03-01']);
  assert.throws(()=>normalizeDates(['2026-02-29'],'2026-02-01','2026-03-01'),/date/i);
  assert.throws(()=>normalizeDates(['2024-03-02'],'2024-02-28','2024-03-01'),/range/i);
});
test('present/absent switching preserves attendance across leap day and months', () => {
  const eligible = eligibleDates('2024-02-28','2024-03-02');
  assert.equal(eligible.length,4);
  const present = ['2024-02-29','2024-03-02'];
  assert.deepEqual(presentDates(selectedDates(present,'absent',eligible),'absent',eligible),present);
  assert.deepEqual(presentDates([], 'present',eligible),[]);
  assert.deepEqual(presentDates([], 'absent',eligible),eligible);
});