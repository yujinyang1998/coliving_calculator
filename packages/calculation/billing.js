import { eligibleDays } from './settlement.js';

const defaults = Object.freeze({ electricity: 'room-max-days', water: 'person-days',
  gas: 'person-days', refuse: 'equal-rooms', internet: 'equal-people' });
const methods = ['person-days', 'room-max-days', 'room-union-days', 'equal-rooms', 'equal-people'];
const compare = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
function record(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${label}`);
}
function list(value, label, max = 1000) {
  if (!Array.isArray(value) || !value.length || value.length > max) throw new Error(`Invalid ${label}`);
}
function id(value) {
  if (typeof value !== 'string' || !/^[\w-]{1,64}$/.test(value)) throw new Error('Invalid identifier');
}
function unique(values) {
  values.forEach(id);
  if (new Set(values).size !== values.length) throw new Error('Invalid duplicate identifier');
}
function fraction(n, d) {
  let a = n, b = d;
  while (b) [a, b] = [b, a % b];
  return `${n / a}/${d / a}`;
}

/** Pure preview contract. Inputs are final non-negative SGD cents, not pre-tax
 * amounts. Explicit participants define fixed-charge eligibility. Stays describe
 * presence, not tenancy. One room per member per calculation; room moves must be
 * handled by a future version. Rounding is opt-in and performed across members,
 * not separately at room level. No publication or authorization is implied.
 */
export function calculateBilling(input) {
  record(input, 'billing input');
  if (input.profile !== 'presence-v1') throw new Error('Unsupported profile');
  if (input.rounding !== 'member-largest-remainder-v1') throw new Error('Unsupported rounding policy');
  if (input.currency !== 'SGD') throw new Error('Unsupported currency: initial contract is SGD');
  list(input.members, 'members'); list(input.bills, 'bills');
  input.members.forEach(m => { record(m, 'member'); id(m.id); id(m.roomId); });
  unique(input.members.map(m => m.id));
  input.bills.forEach(b => record(b, 'bill'));
  unique(input.bills.map(b => b.id));
  const members = [...input.members].sort(compare);
  for (const member of members) {
    if (!Array.isArray(member.stays) || member.stays.length > 1000) throw new Error('Invalid stays');
    for (const stay of member.stays) {
      record(stay, 'stay');
      // Validate even intervals that do not intersect any selected bill.
      eligibleDays(stay.start, stay.end ?? stay.start, [stay]);
    }
  }
  const memberMap = new Map(members.map(m => [m.id, m]));
  const memberTotals = new Map(members.map(m => [m.id, 0]));
  const roomTotals = new Map(members.map(m => [m.roomId, 0]));
  const bills = [...input.bills].sort(compare).map(bill => {
    if (!Object.hasOwn(defaults, bill.category)) throw new Error('Unknown category');
    if (bill.currency !== input.currency) throw new Error('Invalid bill currency');
    if (!Number.isSafeInteger(bill.amountCents) || bill.amountCents < 0 || bill.amountCents > 100000000) {
      throw new Error('Invalid non-negative bill cents');
    }
    if (Object.hasOwn(bill, 'multiplier')) throw new Error('Unsupported multiplier: supply final bill cents');
    const periodDays = eligibleDays(bill.start, bill.end, [{ start: bill.start, end: bill.end }]);
    if (periodDays > 366) throw new Error('Invalid bill period: maximum 366 days');
    list(bill.participantIds, 'participants'); unique(bill.participantIds);
    const people = bill.participantIds.map(key => {
      const member = memberMap.get(key);
      if (!member) throw new Error('Unknown participant');
      return { ...member, days: eligibleDays(bill.start, bill.end, member.stays) };
    }).sort(compare);
    const method = bill.method ?? defaults[bill.category];
    if (!methods.includes(method)) throw new Error('Unsupported allocation method');
    const roomBased = method.startsWith('room-') || method === 'equal-rooms';
    const rooms = [...new Set(people.map(p => p.roomId))].sort().map(roomId => {
      const occupants = people.filter(p => p.roomId === roomId);
      const weight = method === 'room-max-days' ? Math.max(...occupants.map(p => p.days))
        : method === 'room-union-days' ? eligibleDays(bill.start, bill.end, occupants.flatMap(p => p.stays)) : 1;
      return { id: roomId, occupants, weight };
    });
    const splits = bill.roomSplits ?? {};
    record(splits, 'room splits');
    if (Object.keys(splits).some(key => !rooms.some(r => r.id === key)) || (!roomBased && Object.keys(splits).length)) {
      throw new Error('Invalid room split target');
    }
    const denominator = roomBased ? rooms.reduce((n, r) => n + r.weight, 0)
      : people.reduce((n, p) => n + (method === 'person-days' ? p.days : 1), 0);
    if (!denominator) throw new Error('Zero allocation denominator');
    const quotas = [];
    for (const room of rooms) {
      let weights = Object.fromEntries(room.occupants.map(p => [p.id, 1]));
      if (roomBased && (room.occupants.length > 1 || Object.hasOwn(splits, room.id))) {
        if (!Object.hasOwn(splits, room.id)) throw new Error('Explicit shared-room split required');
        weights = splits[room.id]; record(weights, 'room split');
        if (Object.keys(weights).length !== room.occupants.length || room.occupants.some(p =>
          !Object.hasOwn(weights, p.id) || !Number.isSafeInteger(weights[p.id]) || weights[p.id] < 0 || weights[p.id] > 1000000)) {
          throw new Error('Invalid room split weights');
        }
      }
      const splitTotal = Object.values(weights).reduce((n, w) => n + w, 0);
      if (!splitTotal) throw new Error('Invalid zero room split');
      for (const person of room.occupants) {
        const weight = roomBased ? room.weight : method === 'person-days' ? person.days : 1;
        const n = BigInt(bill.amountCents) * BigInt(weight) * BigInt(roomBased ? weights[person.id] : 1);
        const d = BigInt(denominator) * BigInt(roomBased ? splitTotal : 1);
        quotas.push({ id: person.id, roomId: room.id, eligibleDays: person.days, weight,
          splitWeight: roomBased ? weights[person.id] : null, splitTotal: roomBased ? splitTotal : null,
          n, d, floor: Number(n / d), remainder: n % d });
      }
    }
    const ranked = [...quotas].sort((a, b) => {
      const difference = a.remainder * b.d - b.remainder * a.d;
      return difference > 0n ? -1 : difference < 0n ? 1 : compare(a, b);
    });
    const leftover = bill.amountCents - quotas.reduce((n, q) => n + q.floor, 0);
    const extra = new Set(ranked.slice(0, leftover).map(q => q.id));
    const lines = quotas.sort(compare).map(q => {
      const adjustment = extra.has(q.id) ? 1 : 0, amountCents = q.floor + adjustment;
      memberTotals.set(q.id, memberTotals.get(q.id) + amountCents);
      roomTotals.set(q.roomId, roomTotals.get(q.roomId) + amountCents);
      return { memberId: q.id, roomId: q.roomId, eligibleDays: q.eligibleDays, weight: q.weight,
        splitWeight: q.splitWeight, splitTotal: q.splitTotal, exactCents: fraction(q.n, q.d),
        amountCents, roundingAdjustmentCents: adjustment };
    });
    return { id: bill.id, category: bill.category, currency: input.currency, start: bill.start, end: bill.end,
      amountCents: bill.amountCents, method, denominator, periodDays, lines,
      shares: Object.fromEntries(lines.map(line => [line.memberId, line.amountCents])) };
  });
  const totals = map => [...map].map(([id, amountCents]) => ({ id, amountCents })).sort(compare);
  return { version: 'billing-v1', profile: input.profile, rounding: input.rounding, currency: input.currency,
    bills, members: totals(memberTotals), rooms: totals(roomTotals),
    totalCents: bills.reduce((n, bill) => n + bill.amountCents, 0) };
}