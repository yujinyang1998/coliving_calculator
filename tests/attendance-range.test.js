import test from 'node:test';
import assert from 'node:assert/strict';
import { editAttendanceRange, attendanceSubmissionStatus, attendanceShortcutSelection } from '../apps/client/src/attendance-range.js';
import { eligibleDates, selectedDates, presentDates } from '../apps/client/src/calendar-selection.js';

test('attendance ranges include leap days, union overlaps and preserve the input array', () => {
  const original = ['2024-02-28'];
  const first = editAttendanceRange(original, '2024-02-28', '2024-03-01', '2024-02-27', '2024-03-03', 'present');
  assert.deepEqual(first, { presentDates: ['2024-02-28', '2024-02-29', '2024-03-01'], rangeDays: 3, changedDays: 2, presentCount: 3 });
  const second = editAttendanceRange(first.presentDates, '2024-03-01', '2024-03-03', '2024-02-27', '2024-03-03', 'present');
  assert.equal(second.presentCount, 5);
  assert.equal(second.changedDays, 2);
  assert.deepEqual(original, ['2024-02-28']);
});

test('time away subtracts only selected presence across a year boundary and supports repeated ranges', () => {
  const all = eligibleDates('2025-12-29', '2026-01-04');
  const first = editAttendanceRange(all, '2025-12-31', '2026-01-02', all[0], all.at(-1), 'away');
  assert.deepEqual(first.presentDates, ['2025-12-29', '2025-12-30', '2026-01-03', '2026-01-04']);
  const second = editAttendanceRange(first.presentDates, '2026-01-02', '2026-01-04', all[0], all.at(-1), 'away');
  assert.equal(second.changedDays, 2);
  assert.deepEqual(second.presentDates, ['2025-12-29', '2025-12-30']);
  assert.deepEqual(editAttendanceRange([], '2025-12-31', '2026-01-02', all[0], all.at(-1), 'away'),
    { presentDates: [], rangeDays: 3, changedDays: 0, presentCount: 0 });
});

test('range edits retain present/absent equivalence and can explicitly select zero', () => {
  const days = eligibleDates('2024-02-28', '2024-03-02');
  const current = presentDates(selectedDates(['2024-02-28', '2024-02-29'], 'absent', days), 'absent', days);
  const result = editAttendanceRange(current, '2024-02-28', '2024-02-29', days[0], days.at(-1), 'away');
  assert.deepEqual(result.presentDates, []);
  assert.equal(result.changedDays, 2);
  assert.deepEqual(presentDates(selectedDates(result.presentDates, 'absent', days), 'absent', days), []);
});

test('invalid, reversed and out-of-service ranges reject without clipping or changing existing selections', () => {
  const current = ['2024-02-28'];
  for (const [start, end] of [['2024-02-30', '2024-03-01'], ['2024-03-01', '2024-02-28'], ['2024-02-27', '2024-02-29'], ['2024-02-28', '2024-03-03']]) {
    assert.throws(() => editAttendanceRange(current, start, end, '2024-02-28', '2024-03-02', 'present'), /range|date/i);
  }
  assert.throws(() => editAttendanceRange(current, '2024-02-28', '2024-03-01', '2024-02-28', '2024-03-02', 'absent'), /choose/i);
  assert.deepEqual(current, ['2024-02-28']);
});

test('untouched missing attendance is distinct from explicitly selected or submitted zero days', () => {
  assert.equal(attendanceSubmissionStatus([undefined]), 'Not submitted');
  assert.equal(attendanceSubmissionStatus([{ status: 'review', presentDates: [] }]), 'Needs review');
  assert.equal(attendanceSubmissionStatus([{ status: 'submitted', presentDates: [] }]), 'Submitted');
  assert.equal(attendanceSubmissionStatus([{ status: 'missing' }, { status: 'review' }, { status: 'submitted' }]), '1 not submitted · 1 needs review · 1 submitted');
  assert.equal(attendanceShortcutSelection([], 31), null);
  assert.equal(attendanceShortcutSelection([], 31, { explicit: true }), 'none');
  assert.equal(attendanceShortcutSelection([], 31, { submitted: true }), 'none');
});

test('home on all other days is opt-in and previews the inclusive complement before any save', () => {
  const untouched = [];
  const range = ['2028-02-29', '2028-03-01', '2028-02-28', '2028-03-02', 'away'];
  assert.deepEqual(editAttendanceRange(untouched, ...range).presentDates, []);
  assert.deepEqual(editAttendanceRange(untouched, ...range, { homeOtherDays: true }),
    { presentDates: ['2028-02-28', '2028-03-02'], rangeDays: 2, changedDays: 2, presentCount: 2 });
  assert.deepEqual(editAttendanceRange(['2028-02-29'], ...range, { homeOtherDays: true }),
    { presentDates: ['2028-02-28', '2028-03-02'], rangeDays: 2, changedDays: 3, presentCount: 2 });
  assert.deepEqual(editAttendanceRange(untouched, '2028-02-28', '2028-03-02', '2028-02-28', '2028-03-02', 'away', { homeOtherDays: true }).presentDates, []);
  assert.deepEqual(untouched, []);
});
