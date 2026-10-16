import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarDays, validDate } from '../apps/client/src/date-options.js';
test('calendar uses date-only ISO values and leap years', () => {
  assert.equal(validDate('2024-02-29'),true);
  assert.equal(validDate('2026-02-29'),false);
  assert.equal(validDate(''),false);
  assert.equal(calendarDays(2024,2).filter(Boolean).length,29);
  assert.equal(calendarDays(2026,2).filter(Boolean).length,28);
  assert.equal(calendarDays(2026,1).filter(Boolean)[0],'2026-01-01');
});