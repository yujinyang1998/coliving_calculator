import test from 'node:test';
import assert from 'node:assert/strict';
import { attendanceGroups, matchingAttendanceSelection } from '../apps/client/src/attendance-tasks.js';

const bill = (id, patch = {}) => ({ id, status: 'draft', attendanceMode: 'dates', policy: { method: 'person-days' }, participantIds: ['resident-one'],
  billingMonth: '2026-10', start: '2026-10-01', end: '2026-10-03', attendanceEntries: { 'resident-one': { status: 'missing', presentDates: [] } }, ...patch });

test('attendance groups exact service ranges across billing months and excludes non-calendar tasks', () => {
  const groups = attendanceGroups([bill('one'), bill('two', { billingMonth: '2026-11' }), bill('different', { end: '2026-10-04' }),
    bill('fixed-person', { policy: { method: 'equal-people' } }), bill('fixed-room', { policy: { method: 'equal-rooms' } }),
    bill('locked', { status: 'finalized' }), bill('manual', { attendanceMode: 'manual' }), bill('unrelated', { participantIds: ['someone-else'] })], 'resident-one');
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].bills.map(value => value.id), ['one', 'two']);
  assert.deepEqual(groups[1].pendingIds, ['different']);
});

test('attendance defaults to missing and review-needed submissions while keeping submitted zero separate', () => {
  const [group] = attendanceGroups([bill('missing'), bill('review', { attendanceEntries: { 'resident-one': { status: 'review', presentDates: ['2026-10-01'] } } }),
    bill('zero', { attendanceEntries: { 'resident-one': { status: 'submitted', presentDates: [] } } })], 'resident-one');
  assert.deepEqual(group.pendingIds, ['missing', 'review']);
  assert.equal(group.bills.length, 3);
});

test('retained selections require review when they differ and prefer unsaved per-bill inputs', () => {
  const one = bill('one', { attendanceEntries: { 'resident-one': { status: 'review', presentDates: ['2026-10-01'] } } });
  const two = bill('two', { attendanceEntries: { 'resident-one': { status: 'review', presentDates: ['2026-10-01'] } } });
  assert.equal(matchingAttendanceSelection([one, two], 'resident-one').conflicting, false);
  assert.deepEqual(matchingAttendanceSelection([one, two], 'resident-one', { one: { 'resident-one': { presentDates: ['2026-10-02'] } } }),
    { presentDates: ['2026-10-02'], conflicting: true });
});
