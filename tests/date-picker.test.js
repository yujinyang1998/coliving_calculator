import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarDays, validDate } from '../apps/client/src/date-options.js';
import { dateFieldError, dateInputMessage, dateLabel, recentPaymentDates, blocksMonthPickerNavigation, currentDateInputValue } from '../apps/client/src/date-field-state.js';
import { currentFormInputValue } from '../apps/client/src/form-input.js';
import { syncImportedField } from '../apps/client/src/imported-ui.js';

test('financial input flush selects the visible route and keeps empty text for validation', () => {
  const hidden = { value: '12', matches: () => true, getClientRects: () => [] };
  const visible = { value: '13', matches: () => true, getClientRects: () => [{}] };
  const document = { querySelectorAll: () => [hidden, visible], getElementById: () => hidden };
  assert.equal(currentFormInputValue({ detail: { value: '12' } }, 'amount', document), '13');
  visible.value = '';
  assert.equal(currentFormInputValue({ detail: { value: '12' } }, 'amount', document), '');
  assert.equal(currentFormInputValue({ detail: { value: '13' } }, 'amount'), '13');
});

test('flushing imported inputs marks actual edits while untouched review forms stay pristine', () => {
  const draft = { amount: '12', edited: false };
  const target = { value: '12', matches: () => true };
  syncImportedField(draft, draft, 'amount', { target }, 'amount');
  assert.equal(draft.edited, false);
  target.value = '13';
  syncImportedField(draft, draft, 'amount', { target, detail: { value: '12' } }, 'amount');
  assert.deepEqual(draft, { amount: '13', edited: true });
  const weights = { resident: 1 };
  const weightDraft = { edited: false };
  syncImportedField(weightDraft, weights, 'resident', { target: { value: '1', matches: () => true } }, 'weight');
  assert.deepEqual(weights, { resident: 1 });
  assert.equal(weightDraft.edited, false);
});

test('date input uses current raw text when a throttled event still contains the prior valid date', () => {
  const oldEvent={detail:{value:'2028-12-31'}};
  const partial=currentDateInputValue(oldEvent,{value:'2028-02-3'});
  assert.equal(partial,'2028-02-3');
  assert.match(dateFieldError(partial),/real date.*YYYY-MM-DD/);
  assert.equal(currentDateInputValue(oldEvent,{value:''}),'');
  assert.equal(currentDateInputValue({target:{value:'2028-02-29'},detail:{value:'2028-02-3'}}),'2028-02-29');
  assert.equal(currentDateInputValue({detail:{value:'2028-0'}}),'2028-0');
});
test('calendar uses date-only ISO values and leap years', () => {
  assert.equal(validDate('2024-02-29'),true);
  assert.equal(validDate('2026-02-29'),false);
  assert.equal(validDate(''),false);
  assert.equal(calendarDays(2024,2).filter(Boolean).length,29);
  assert.equal(calendarDays(2026,2).filter(Boolean).length,28);
  assert.equal(calendarDays(2026,1).filter(Boolean)[0],'2026-01-01');
});

test('typed date validation waits for blur and retains unfinished input', () => {
  const partial = '2026-0';
  assert.equal(dateInputMessage(partial), '');
  assert.equal(dateInputMessage(partial, { editing: true, touched: true }), '');
  assert.match(dateInputMessage(partial, { touched: true }), /real date.*YYYY-MM-DD/);
  assert.equal(partial, '2026-0');
  assert.match(dateInputMessage('2026-02-29', { touched: true }), /real date/);
  assert.equal(dateInputMessage('2024-02-29', { touched: true }), '');
});

test('explicit Save errors remain attached while focus returns to a date field', () => {
  const error = dateFieldError('2101-01-01', { label: 'Payment date' });
  assert.equal(error, 'Payment date must be on or before 31 Dec 2100.');
  assert.equal(dateInputMessage('2101-01-01', { editing: true, touched: false, error }), error);
  assert.equal(dateInputMessage('2101-01-01', { editing: true, touched: true, error }), error);
  assert.equal(dateInputMessage('2026-0', { editing: true, touched: true, error: '' }), '');
  assert.equal(dateFieldError('1899-12-31', { label: 'Transfer date' }), 'Transfer date must be on or after 1 Jan 1900.');
});

test('date errors distinguish required, optional and bounded dates', () => {
  assert.equal(dateFieldError('', { label: 'Payment date' }), 'Enter payment date.');
  assert.equal(dateFieldError('', { optional: true }), '');
  assert.equal(dateFieldError('2025-01-13', { label: 'Service end', min: '2025-01-14' }), 'Service end must be on or after 14 Jan 2025.');
  assert.equal(dateFieldError('2025-02-14', { label: 'Transfer date', max: '2025-02-13' }), 'Transfer date must be on or before 13 Feb 2025.');
  assert.equal(dateFieldError('2025-01-14', { min: '2025-01-14', max: '2025-01-14' }), '');
  assert.equal(dateLabel('2025-01-14'), '14 Jan 2025');
  assert.equal(dateLabel('2026-02-29'), '');
});

test('payment shortcuts follow Singapore dates through midnight and leap days', () => {
  assert.deepEqual(recentPaymentDates(new Date('2025-12-31T16:01:00Z')), { today: '2026-01-01', yesterday: '2025-12-31' });
  assert.deepEqual(recentPaymentDates(new Date('2025-12-31T15:59:00Z')), { today: '2025-12-31', yesterday: '2025-12-30' });
  assert.deepEqual(recentPaymentDates(new Date('2024-02-29T16:01:00Z')), { today: '2024-03-01', yesterday: '2024-02-29' });
});

test('month keyboard navigation stays within supported years while retaining normal movement', () => {
  assert.equal(blocksMonthPickerNavigation({ key: 'ArrowLeft', year: 1900, index: 0 }), true);
  assert.equal(blocksMonthPickerNavigation({ key: 'PageUp', year: 1900, index: 5 }), true);
  assert.equal(blocksMonthPickerNavigation({ key: 'ArrowRight', year: 2100, index: 11 }), true);
  assert.equal(blocksMonthPickerNavigation({ key: 'PageDown', year: 2100, index: 4 }), true);
  assert.equal(blocksMonthPickerNavigation({ key: 'ArrowRight', year: 1900, index: 0 }), false);
  assert.equal(blocksMonthPickerNavigation({ key: 'ArrowLeft', year: 2100, index: 11 }), false);
  assert.equal(blocksMonthPickerNavigation({ key: 'PageUp', year: 2026, index: 5 }), false);
  assert.equal(blocksMonthPickerNavigation({ key: 'Enter', year: 1900, index: 0 }), false);
  assert.equal(blocksMonthPickerNavigation({ key: 'ArrowLeft', year: 1900, index: 0, view: 'year' }), true);
  assert.equal(blocksMonthPickerNavigation({ key: 'ArrowDown', year: 2100, index: 0, view: 'year' }), true);
  assert.equal(blocksMonthPickerNavigation({ key: 'ArrowRight', year: 2099, index: 9, view: 'year' }), false);
  assert.equal(blocksMonthPickerNavigation({ key: 'PageDown', year: 2100, index: 0, view: 'year' }), true);
});
