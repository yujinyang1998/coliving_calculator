import { attendanceRequired } from '../../../packages/application/household-billing.js';

export function attendanceGroups(bills, residentId) {
  const groups = new Map();
  for (const bill of bills) {
    if (bill.status !== 'draft' || bill.attendanceMode === 'manual' || !attendanceRequired(bill.policy?.method)
      || !bill.participantIds.includes(residentId)) continue;
    const key = `${residentId}:${bill.start}:${bill.end}`;
    if (!groups.has(key)) groups.set(key, { key, residentId, start: bill.start, end: bill.end, bills: [] });
    groups.get(key).bills.push(bill);
  }
  return [...groups.values()].map(group => ({ ...group,
    pendingIds: group.bills.filter(bill => bill.attendanceEntries?.[residentId]?.status !== 'submitted').map(bill => bill.id) }));
}

export function matchingAttendanceSelection(bills, residentId, drafts = {}) {
  const selections = bills.map(bill => [...(drafts[bill.id]?.[residentId]?.presentDates
    || bill.attendanceEntries?.[residentId]?.presentDates || [])].sort());
  const first = selections[0] || [];
  return { presentDates: first, conflicting: selections.some(dates => JSON.stringify(dates) !== JSON.stringify(first)) };
}

