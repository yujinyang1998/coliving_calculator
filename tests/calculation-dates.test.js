import test from 'node:test';
import assert from 'node:assert/strict';
import { eligibleDays } from '../packages/calculation/dates.js';

test('inclusive bill dates clip and merge stays without double counting', () => {
  assert.equal(eligibleDays('2026-09-15', '2026-10-14', [{ start: '2026-10-01', end: null }]), 14);
  assert.equal(eligibleDays('2024-02-28', '2024-03-01', [
    { start: '2024-02-01', end: '2024-02-29' }, { start: '2024-02-29', end: null },
  ]), 3);
  assert.equal(eligibleDays('2026-09-15', '2026-10-14', []), 0);
  assert.throws(() => eligibleDays('2026-02-30', '2026-03-01', []), /date/i);
  assert.throws(() => eligibleDays('2026-10-14', '2026-09-15', []), /range/i);
});

