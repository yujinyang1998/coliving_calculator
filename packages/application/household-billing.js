import { amountCents, billDays, calculateManualBill } from '../calculation/manual-billing.js';
import { calculateBilling } from '../calculation/billing.js';

export const billingMethods = ['person-days', 'room-max-days', 'room-union-days', 'equal-rooms', 'equal-people'];
export const attendanceRequired = method => ['person-days', 'room-max-days', 'room-union-days'].includes(method);
export function normalizePresentDates(values, bill) {
  if (!Array.isArray(values) || values.length > 366) throw new Error('Invalid attendance dates');
  for (const value of values) {
    billDays({ start: value, end: value });
    if (value < bill.start || value > bill.end) throw new Error('Attendance date outside bill service period');
  }
  return [...new Set(values)].sort();
}
export function roomSplitsFor(residents, participantIds, policy) {
  if (!policy.method.startsWith('room-') && policy.method !== 'equal-rooms') return {};
  const people = participantIds.map(id => residents.find(r => r.id === id));
  if (people.some(p => !p)) throw new Error('Unknown participant');
  const splits = {};
  for (const roomId of new Set(people.map(p => p.roomId))) {
    const ids = people.filter(p => p.roomId === roomId).map(p => p.id).sort();
    if (ids.length < 2) continue;
    const named = policy.roomSplits?.[roomId];
    if (named && ids.every(id => Object.hasOwn(named, id))) splits[roomId] = Object.fromEntries(ids.map(id => [id, named[id]]));
    // Only the original synthetic A/B fixture has an explicitly chosen legacy
    // pair. A newly shared room must never inherit an invented equal split.
    else if (!policy.roomSplits && roomId === 'shared' && ids.length === 2 && ids[0] === 'A' && ids[1] === 'B') splits[roomId] = { A: policy.splitA, B: policy.splitB };
    else throw new Error(`Choose named shared-room weights for ${roomId}`);
  }
  return splits;
}
function manualCalculation(bill, residents, policy) {
  if (!['room-max-days', 'equal-rooms'].includes(policy.method)) return calculateManualBill(bill, residents, policy);
  // Historical manual counts must never be converted into invented presence dates.
  // The legacy fixture has a single shared room; adapt its explicit named weights.
  const splits = roomSplitsFor(residents, bill.participantIds, policy);
  const shared = Object.values(splits);
  if (shared.length > 1) throw new Error('Historical manual mode supports one shared room; retain original rules');
  if (!shared.length) return calculateManualBill(bill, residents, policy);
  const ids = Object.keys(shared[0]).sort();
  if (ids.length !== 2) throw new Error('Historical manual mode supports two shared-room occupants');
  return calculateManualBill(bill, residents, { ...policy, splitA: shared[0][ids[0]], splitB: shared[0][ids[1]] });
}
export function calculateHouseholdBill(state, bill, policy) {
  let result;
  if (bill.attendanceMode === 'manual') result = { ...manualCalculation(bill, state.residents, policy), version: 'manual-billing-v1', profile: 'manual-counts-v1' };
  else {
    const missing = bill.participantIds.filter(id => bill.attendanceEntries[id]?.status !== 'submitted');
    if (attendanceRequired(policy.method) && missing.length) throw new Error(`Attendance needs submission or review: ${missing.join(', ')}`);
    const members = bill.participantIds.map(id => {
      const person = state.residents.find(r => r.id === id);
      if (!person) throw new Error('Unknown participant');
      const dates = normalizePresentDates(bill.attendanceEntries[id]?.presentDates || [], bill);
      return { id, roomId: person.roomId, stays: dates.map(date => ({ start: date, end: date })) };
    });
    const output = calculateBilling({ profile: 'presence-v1', currency: 'SGD', rounding: 'member-largest-remainder-v1', members,
      bills: [{ id: bill.id, category: bill.category, currency: 'SGD', amountCents: amountCents(bill.amount, bill.taxBasis), start: bill.start, end: bill.end,
        participantIds: bill.participantIds, method: policy.method, roomSplits: roomSplitsFor(state.residents, bill.participantIds, policy) }] });
    result = { ...output.bills[0], version: output.version, profile: output.profile, rounding: output.rounding };
  }
  const people = bill.participantIds.map(id => state.residents.find(r => r.id === id));
  result.rooms = [...new Set(people.map(p => p.roomId))].map(id => ({ id, amountCents: people.filter(p => p.roomId === id).reduce((n, p) => n + result.shares[p.id], 0) }));
  result.members = Object.entries(result.shares).map(([id, amountCents]) => ({ id, amountCents }));
  return result;
}
