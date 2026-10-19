import { validDate } from './date-options.js';
import { eligibleDates } from './calendar-selection.js';

export function formatCalendarDate(value) {
  if (!validDate(value)) return '';
  return new Intl.DateTimeFormat('en-SG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(value + 'T12:00:00Z'));
}
export function rangeErrors(start, end, { min = '1900-01-01', max = '2100-12-31', required = false } = {}) {
  const errors = {};
  for (const [key, value] of Object.entries({ start, end })) {
    const name = key === 'start' ? 'Start' : 'End';
    if (!value) { if (required) errors[key] = `Enter ${key === 'start' ? 'a start' : 'an end'} date.`; }
    else if (!validDate(value)) errors[key] = `${name} date must be a real date in YYYY-MM-DD format.`;
    else if (value < min || value > max) errors[key] = `${name} date must be between ${formatCalendarDate(min)} and ${formatCalendarDate(max)}.`;
  }
  if (validDate(start) && validDate(end) && !errors.start && !errors.end) {
    if (end < start) errors.end = `End date must be on or after ${formatCalendarDate(start)}. Choose a new end date.`;
    else if ((Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000 + 1 > 366) errors.end = 'Choose a service period of no more than 366 days.';
  }
  return errors;
}
export function dateRangeError(start, end, options) { return Object.values(rangeErrors(start, end, { required: true, ...options }))[0] || ''; }
export function rangeSummary(start, end) {
  if (dateRangeError(start, end)) return '';
  const count = eligibleDates(start, end).length;
  return `${formatCalendarDate(start)} – ${formatCalendarDate(end)} · ${count} ${count === 1 ? 'day' : 'days'}, inclusive`;
}
export function rangePosition(date, start, end) {
  if (!validDate(date) || !validDate(start)) return 'outside';
  if (date === start && date === end) return 'single';
  if (date === start) return 'start';
  if (!validDate(end) || end < start) return 'outside';
  if (date === end) return 'end';
  return date > start && date < end ? 'middle' : 'outside';
}
