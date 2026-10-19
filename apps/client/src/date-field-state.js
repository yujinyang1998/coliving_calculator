import { validDate } from './date-options.js';
import { todayInSingapore } from './singapore-date.js';

// uni-app throttles input events. The editable control can already contain newer
// text when an older event arrives or focus moves directly to Save.
export function currentDateInputValue(event, control) {
  if (typeof control?.value === 'string') return control.value;
  if (typeof event?.target?.value === 'string') return event.target.value;
  return typeof event?.detail?.value === 'string' ? event.detail.value : '';
}

export function dateLabel(value) {
  if (!validDate(value)) return '';
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(value + 'T00:00:00Z'));
}

export function dateFieldError(value, { label = 'Date', min = '1900-01-01', max = '2100-12-31', optional = false } = {}) {
  if (!value) return optional ? '' : `Enter ${label.toLowerCase()}.`;
  if (!validDate(value)) return 'Enter a real date as YYYY-MM-DD, for example 2025-01-14.';
  if (value < min) return `${label} must be on or after ${dateLabel(min)}.`;
  if (value > max) return `${label} must be on or before ${dateLabel(max)}.`;
  return '';
}

export function dateInputMessage(value, { editing = false, touched = false, error = '', ...rules } = {}) {
  // Explicit Save feedback must remain announced when the parent focuses the
  // invalid field. Ordinary typing feedback still waits until the field blurs.
  return error || (editing || !touched ? '' : dateFieldError(value, rules));
}

export function recentPaymentDates(now = new Date()) {
  const today = todayInSingapore(now);
  const previous = new Date(today + 'T00:00:00Z');
  previous.setUTCDate(previous.getUTCDate() - 1);
  return { today, yesterday: previous.toISOString().slice(0, 10) };
}

// PrimeVue's cell keyboard handlers bypass its navigation buttons. Keep the
// supported month/year window bounded without replacing normal arrow movement.
export function blocksMonthPickerNavigation({ key, year, index, view = 'month', shiftKey = false }) {
  if (!Number.isInteger(year) || !Number.isInteger(index) || index < 0) return false;
  const firstYear = view === 'year' ? year - year % 10 : year;
  if (key === 'PageUp' && !shiftKey) return firstYear <= 1900;
  if (key === 'PageDown' && !shiftKey) return firstYear >= 2100;
  if (view === 'month') {
    return (key === 'ArrowLeft' && index === 0 && year <= 1900)
      || (key === 'ArrowRight' && index === 11 && year >= 2100);
  }
  const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 }[key];
  if (delta === undefined) return false;
  const destination = firstYear + index + delta;
  return destination < 1900 || destination > 2100;
}
