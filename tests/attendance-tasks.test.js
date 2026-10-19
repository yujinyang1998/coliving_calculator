import test from 'node:test';
import assert from 'node:assert/strict';
import { attendanceGroups, matchingAttendanceSelection, reusableAttendance, attendanceSourceSignature, initialAttendanceGroupDraft } from '../apps/client/src/attendance-tasks.js';

const bill = (id, patch = {}) => ({ id, category: 'water', status: 'draft', attendanceMode: 'dates', policy: { method: 'person-days' }, participantIds: ['resident-one'],
  billingMonth: '2026-10', start: '2026-10-01', end: '2026-10-03', attendanceEntries: { 'resident-one': { status: 'missing', presentDates: [] } }, ...patch });

test('attendance groups exact service ranges across billing months and excludes non-calendar tasks', () => {
  const groups = attendanceGroups([bill('one'), bill('two', { billingMonth: '2026-11' }), bill('different', { end: '2026-10-04' }),
    bill('fixed-person', { policy: { method: 'equal-people' } }), bill('fixed-room', { policy: { method: 'equal-rooms' } }),
    bill('locked', { status: 'finalized' }), bill('manual', { attendanceMode: 'manual' }), bill('unrelated', { participantIds: ['someone-else'] })], 'resident-one');
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].bills.map(value => value.id), ['one', 'two']);
  assert.deepEqual(groups[1].pendingIds, ['different']);
});

const submitted = (id, presentDates, patch = {}) => bill(id, { attendanceEntries: { 'resident-one': { status: 'submitted', presentDates } }, ...patch });
test('saved attendance reuses agreeing canonical dates across categories and includes finalized own sources', () => {
  const sources = [submitted('water', ['2026-10-02', '2026-10-01']), submitted('power', ['2026-10-01', '2026-10-02'], { category: 'electricity', status: 'finalized', billingMonth: '2026-11' })];
  const reuse = reusableAttendance(sources, 'resident-one', '2026-10-01', '2026-10-03');
  assert.equal(reuse.conflicting, false);
  assert.deepEqual(reuse.agreed.presentDates, ['2026-10-01', '2026-10-02']);
  assert.deepEqual(reuse.agreed.sourceBillIds, ['water', 'power']);
  assert.deepEqual(reuse.agreed.sourceLabels, ['Water · 2026-10', 'Electricity · 2026-11']);
  assert.deepEqual(sources[0].attendanceEntries['resident-one'].presentDates, ['2026-10-02', '2026-10-01']);
});

test('reuse excludes other people, manual counts, fixed methods, different endpoints and unsubmitted dates', () => {
  const sources = [submitted('good', []), submitted('manual', [], { attendanceMode: 'manual' }),
    submitted('fixed', [], { policy: { method: 'equal-people' } }), submitted('other-range', [], { start: '2026-10-02' }),
    submitted('historical', [], { status: 'historical' }), submitted('other-person', [], { participantIds: ['resident-two'] }),
    bill('review', { attendanceEntries: { 'resident-one': { status: 'review', presentDates: ['2026-10-01'] } } }),
    bill('private', { attendanceEntries: { 'resident-two': { status: 'submitted', presentDates: ['2026-10-01'] } } })];
  assert.deepEqual(reusableAttendance(sources, 'resident-one', '2026-10-01', '2026-10-03').agreed.sourceBillIds, ['good']);
  assert.equal(reusableAttendance(sources, 'resident-one', '2026-10-01', '2026-10-03', ['good']).choices.length, 0);
});

test('a saved zero-day answer prefills missing tasks without submitting them', () => {
  const source = submitted('zero', []), target = bill('pending');
  const [group] = attendanceGroups([source, target], 'resident-one');
  const draft = initialAttendanceGroupDraft(group, [source, target], {}, 8, 'retry-stable');
  assert.deepEqual(draft.billIds, ['pending']);
  assert.deepEqual(draft.presentDates, []);
  assert.deepEqual(draft.reuse.sourceBillIds, ['zero']);
  assert.equal(draft.reuse.revision, 8);
  assert.equal(draft.commandId, 'retry-stable');
  assert.equal(draft.selectionEdited, false);
  assert.equal(target.attendanceEntries['resident-one'].status, 'missing');
  assert.equal(initialAttendanceGroupDraft(group, [source, target], {}, 8, 'id', false).reuse, null);
});

test('conflicting saved attendance requires a source choice while retained edits and changed periods take precedence', () => {
  const sources = [submitted('zero', []), submitted('some', ['2026-10-01'])], target = bill('pending');
  const [group] = attendanceGroups([...sources, target], 'resident-one');
  const draft = initialAttendanceGroupDraft(group, [...sources, target], {}, 4, 'id');
  assert.equal(draft.reuseNeedsChoice, true);
  assert.equal(draft.reuse, null);
  assert.equal(reusableAttendance(sources, 'resident-one', group.start, group.end).choices.length, 2);
  const retained = initialAttendanceGroupDraft(group, [...sources, target], { pending: { 'resident-one': { presentDates: ['2026-10-02'] } } }, 4, 'id');
  assert.deepEqual(retained.presentDates, ['2026-10-02']);
  assert.equal(retained.reuseNeedsChoice, false);
  const review = bill('review', { attendanceEntries: { 'resident-one': { status: 'review', presentDates: [] } } });
  const [changedPeriod] = attendanceGroups([sources[1], review], 'resident-one');
  assert.equal(initialAttendanceGroupDraft(changedPeriod, [sources[1], review], {}, 5, 'id').reuse, null);
});

test('source fingerprints detect corrected dates and period changes without depending on array order', () => {
  const source = submitted('source', ['2026-10-02', '2026-10-01']);
  const signature = attendanceSourceSignature([source], 'resident-one', ['source']);
  source.attendanceEntries['resident-one'].presentDates.reverse();
  assert.equal(attendanceSourceSignature([source], 'resident-one', ['source']), signature);
  source.attendanceEntries['resident-one'].presentDates = [];
  assert.notEqual(attendanceSourceSignature([source], 'resident-one', ['source']), signature);
  assert.notEqual(attendanceSourceSignature([], 'resident-one', ['source']), signature);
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
