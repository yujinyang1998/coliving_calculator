import { dateRangeError } from './date-range.js';

export function servicePeriodSuggestions(bills, month) {
  const groups = new Map();
  for (const bill of bills || []) {
    if (bill.billingMonth !== month || dateRangeError(bill.start, bill.end)) continue;
    const key = bill.start + ':' + bill.end;
    if (!groups.has(key)) groups.set(key, { start: bill.start, end: bill.end, billIds: [], categories: [] });
    const group = groups.get(key); group.billIds.push(bill.id);
    if (!group.categories.includes(bill.category)) group.categories.push(bill.category);
  }
  return [...groups.values()].map(group => ({ ...group, billIds: group.billIds.sort(), categories: group.categories.sort() }));
}
export function nextServicePeriod(start, end) {
  if (dateRangeError(start, end)) return null;
  const last = new Date(end + 'T12:00:00Z');
  const nextStart = new Date(last); nextStart.setUTCDate(nextStart.getUTCDate() + 1);
  const sourceMonthEnd = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 1, 0)).getUTCDate();
  const nextMonthEnd = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 2, 0));
  const day = last.getUTCDate() === sourceMonthEnd ? nextMonthEnd.getUTCDate() : Math.min(last.getUTCDate(), nextMonthEnd.getUTCDate());
  const nextEnd = new Date(Date.UTC(nextMonthEnd.getUTCFullYear(), nextMonthEnd.getUTCMonth(), day));
  const result = { start: nextStart.toISOString().slice(0, 10), end: nextEnd.toISOString().slice(0, 10) };
  return dateRangeError(result.start, result.end) ? null : result;
}
