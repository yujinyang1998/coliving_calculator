import { eligibleDays } from './settlement.js';
export const manualMethods = ['person-days', 'room-max-days', 'equal-rooms', 'equal-people'];
export function amountCents(amount, taxBasis = 'inclusive') {
  if (typeof amount !== 'string' || !/^\d{1,7}(\.\d{1,2})?$/.test(amount) || !['inclusive', 'exclusive'].includes(taxBasis)) throw new Error('Invalid amount or GST basis');
  const [whole, part = ''] = amount.split('.');
  const base = BigInt(whole) * 100n + BigInt(part.padEnd(2, '0'));
  const value = taxBasis === 'exclusive' ? (base * 109n + 50n) / 100n : base;
  if (value > 100000000n) throw new Error('Invalid amount limit');
  return Number(value);
}
export function billDays(bill) {
  const days = eligibleDays(bill.start, bill.end, [{ start: bill.start, end: bill.end }]);
  if (days > 366) throw new Error('Invalid period: maximum 366 days');
  return days;
}
// Manual counts are explicit; never fabricate dates to use a date-union method.
export function calculateManualBill(bill, residents, policy) {
  const periodDays = billDays(bill), total = amountCents(bill.amount, bill.taxBasis);
  if (!manualMethods.includes(policy.method)) throw new Error('Invalid allocation method');
  if (!bill.participantIds.length || new Set(bill.participantIds).size !== bill.participantIds.length) throw new Error('Invalid participants');
  const people = bill.participantIds.map(id => {
    const resident = residents.find(r => r.id === id);
    const days = bill.attendance[id];
    if (!resident) throw new Error('Unknown participant');
    if (!Number.isInteger(days) || days < 0 || days > periodDays) throw new Error(`Invalid days for ${id}: 0–${periodDays} required`);
    return { ...resident, days };
  });
  const rooms = [...new Set(people.map(p => p.roomId))].map(id => ({ id, people: people.filter(p => p.roomId === id) }));
  const roomBased = ['room-max-days', 'equal-rooms'].includes(policy.method);
  const denominator = roomBased ? rooms.reduce((n, r) => n + (policy.method === 'equal-rooms' ? 1 : Math.max(...r.people.map(p => p.days))), 0)
    : people.reduce((n, p) => n + (policy.method === 'equal-people' ? 1 : p.days), 0);
  if (!denominator) throw new Error('Zero attendance denominator');
  const quotas = [];
  for (const room of rooms) {
    const sorted = [...room.people].sort((a, b) => a.id < b.id ? -1 : 1);
    const weights = sorted.length === 1 ? [1] : [policy.splitA, policy.splitB];
    if (roomBased && (sorted.length > 2 || weights.some(w => !Number.isSafeInteger(w) || w < 0 || w > 1000000) || !weights.reduce((a, b) => a + b, 0))) throw new Error('Invalid explicit shared-room weights');
    const sum = weights.reduce((a, b) => a + b, 0);
    sorted.forEach((person, i) => {
      const weight = roomBased ? (policy.method === 'equal-rooms' ? 1 : Math.max(...sorted.map(p => p.days))) : policy.method === 'equal-people' ? 1 : person.days;
      const n = BigInt(total) * BigInt(weight) * BigInt(roomBased ? weights[i] : 1);
      const d = BigInt(denominator) * BigInt(roomBased ? sum : 1);
      quotas.push({ id: person.id, floor: Number(n / d), rem: n % d, d });
    });
  }
  const ranked = [...quotas].sort((a, b) => {
    const delta = a.rem * b.d - b.rem * a.d;
    return delta > 0n ? -1 : delta < 0n ? 1 : a.id < b.id ? -1 : 1;
  });
  const extras = new Set(ranked.slice(0, total - quotas.reduce((n, q) => n + q.floor, 0)).map(q => q.id));
  return { amountCents: total, periodDays, method: policy.method, rounding: 'member-largest-remainder-v1',
    shares: Object.fromEntries(quotas.map(q => [q.id, q.floor + Number(extras.has(q.id))])) };
}