import { eligibleDates, normalizeDates } from './calendar-selection.js';

// Range shortcuts edit only an explicit set of canonical present dates. In
// particular, marking days away never assumes presence on other service days
// unless the resident explicitly chooses the home-on-all-other-days option.
export function editAttendanceRange(present, start, end, serviceStart, serviceEnd, action, { homeOtherDays = false } = {}) {
  if (!['present', 'away'].includes(action)) throw new Error('Choose present days or days away.');
  const eligible = eligibleDates(serviceStart, serviceEnd);
  const current = normalizeDates(present, serviceStart, serviceEnd);
  const range = normalizeDates(eligibleDates(start, end), serviceStart, serviceEnd);
  const chosen = new Set(range), before = new Set(current);
  const base = action === 'away' && homeOtherDays ? eligible : current;
  const after = action === 'present' ? new Set([...current, ...range]) : new Set(base.filter(date => !chosen.has(date)));
  const presentDates = eligible.filter(date => after.has(date));
  const changedDays = eligible.filter(date => before.has(date) !== after.has(date)).length;
  return { presentDates, rangeDays: range.length, changedDays, presentCount: presentDates.length };
}

export function attendanceSubmissionStatus(entries) {
  if (!entries.length) return 'No bills selected';
  const counts = { missing: 0, review: 0, submitted: 0 };
  for (const entry of entries) counts[['review', 'submitted'].includes(entry?.status) ? entry.status : 'missing']++;
  const kinds = Object.keys(counts).filter(key => counts[key]);
  const labels = { missing: 'Not submitted', review: 'Needs review', submitted: 'Submitted' };
  return kinds.length === 1 ? labels[kinds[0]] : kinds.map(key => `${counts[key]} ${labels[key].toLowerCase()}`).join(' · ');
}

export function attendanceShortcutSelection(present, total, { explicit = false, submitted = false } = {}) {
  if (total > 0 && present.length === total) return 'every';
  if (!present.length && (explicit || submitted)) return 'none';
  return null;
}
