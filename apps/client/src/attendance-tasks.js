import { attendanceRequired } from '../../../packages/application/household-billing.js';
import { normalizeDates } from './calendar-selection.js';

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

// Call with the actor's projected bills and their own resident identity. Sources
// are saved date submissions, never per-bill editor drafts or historical counts.
export function reusableAttendance(bills, residentId, start, end, excludedIds = []) {
  const choices = new Map();
  for (const bill of bills) {
    const entry = bill.attendanceEntries?.[residentId];
    if (excludedIds.includes(bill.id) || !['draft', 'finalized'].includes(bill.status)
      || bill.attendanceMode !== 'dates' || !attendanceRequired(bill.policy?.method)
      || !bill.participantIds.includes(residentId) || bill.start !== start || bill.end !== end
      || entry?.status !== 'submitted') continue;
    let presentDates;
    try { presentDates = normalizeDates(entry.presentDates, start, end); } catch { continue; }
    const key = JSON.stringify(presentDates);
    if (!choices.has(key)) choices.set(key, { presentDates, sourceBillIds: [], sourceLabels: [] });
    const choice = choices.get(key);
    choice.sourceBillIds.push(bill.id);
    choice.sourceLabels.push(`${bill.category.charAt(0).toUpperCase() + bill.category.slice(1)} · ${bill.billingMonth}`);
  }
  const values = [...choices.values()].map(choice => ({ ...choice,
    signature: attendanceSourceSignature(bills, residentId, choice.sourceBillIds) }));
  return { choices: values, conflicting: values.length > 1, agreed: values.length === 1 ? values[0] : null };
}

export function attendanceSourceSignature(bills, residentId, ids) {
  return JSON.stringify([...ids].sort().map(id => {
    const bill = bills.find(value => value.id === id), entry = bill?.attendanceEntries?.[residentId];
    return [id, bill?.category, bill?.billingMonth, bill?.attendanceMode, bill?.policy?.method, bill?.start, bill?.end,
      bill?.participantIds.includes(residentId) || false, entry?.status, [...(entry?.presentDates || [])].sort()];
  }));
}

export function initialAttendanceGroupDraft(group, bills, drafts, revision, commandId, allowReuse = true) {
  const targets = group.bills.filter(bill => group.pendingIds.includes(bill.id));
  const selection = matchingAttendanceSelection(targets, group.residentId, drafts);
  // A retained date/zero choice or a changed service period must not be replaced
  // by a convenience default. Missing records begin with an empty canonical set.
  const pristine = targets.length > 0 && targets.every(bill => {
    const saved = bill.attendanceEntries?.[group.residentId], draft = drafts[bill.id]?.[group.residentId];
    return (!saved || saved.status === 'missing') && !draft?.selectionEdited
      && JSON.stringify(draft?.presentDates || []) === JSON.stringify(saved?.presentDates || []);
  });
  const available = allowReuse && pristine ? reusableAttendance(bills, group.residentId, group.start, group.end, group.pendingIds) : null;
  const source = available?.agreed;
  return { billIds: [...group.pendingIds], presentDates: [...(source?.presentDates || selection.presentDates)], mode: 'present', showCalendar: true,
    needsReview: selection.conflicting, reviewed: false, reviewedRevision: revision, commandId,
    selectionEdited: false, completed: false, reuseNeedsChoice: !!available?.conflicting,
    reuse: source ? { sourceBillIds: [...source.sourceBillIds], sourceLabels: [...source.sourceLabels], signature: source.signature, revision, edited: false } : null };
}

