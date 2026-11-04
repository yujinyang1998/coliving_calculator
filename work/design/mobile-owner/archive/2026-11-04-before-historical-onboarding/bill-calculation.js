import { calculateBilling } from '../../../packages/calculation/billing.js';

// Prototype adapter. Reuse the pure calculator's exact quotas; keep production
// contracts untouched and round once per real resident after dated room moves.
const weightedMethods = new Set(['person-days', 'room-max-days', 'room-union-days']);
const methods = new Set(['equal-people', 'equal-rooms', ...weightedMethods]);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const dayText = value => new Date(value * 86400000).toISOString().slice(0, 10);
function dayNumber(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Invalid service date.');
  const valueNumber = Date.parse(value + 'T00:00:00Z') / 86400000;
  if (!Number.isFinite(valueNumber) || dayText(valueNumber) !== value) throw new Error('Invalid service date.');
  return valueNumber;
}
function fraction(n, d = 1n) {
  if (d <= 0n) throw new Error('Invalid allocation denominator.');
  let a = n, b = d;
  while (b) [a, b] = [b, a % b];
  return [n / a, d / a];
}
const add = (a, b) => fraction(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
const multiply = (a, n, d = 1n) => fraction(a[0] * n, a[1] * d);
const intersects = (a, b) => [...a].some(day => b.has(day));
const stays = dates => [...dates].sort().map(day => ({ start: day, end: day }));
function roundShares(quotas, cents) {
  const values = [...quotas].map(([id, [n, d]]) => ({ id, floor: Number(n / d), remainder: n % d, d }));
  const ranked = [...values].sort((a, b) => {
    const difference = a.remainder * b.d - b.remainder * a.d;
    return difference > 0n ? -1 : difference < 0n ? 1 : compare(a.id, b.id);
  });
  const remainder = cents - values.reduce((sum, value) => sum + value.floor, 0);
  if (remainder < 0 || remainder > values.length) throw new Error('The charge does not reconcile.');
  const extras = new Set(ranked.slice(0, remainder).map(value => value.id));
  return Object.fromEntries(values.sort((a, b) => compare(a.id, b.id)).map(value => [value.id, value.floor + Number(extras.has(value.id))]));
}
function components(entries) {
  const remaining = new Set(entries), result = [];
  while (remaining.size) {
    const group = [remaining.values().next().value];
    remaining.delete(group[0]);
    for (let index = 0; index < group.length; index++) for (const entry of remaining) {
      if (intersects(group[index].occupancy, entry.occupancy)) { remaining.delete(entry); group.push(entry); }
    }
    result.push(group);
  }
  return result;
}

export function calculateCharge({ charge, people, attendance = {}, guests = {} }) {
  const method = charge?.method;
  const first = dayNumber(charge?.start), last = dayNumber(charge?.end), periodDays = last - first + 1;
  if (periodDays < 1 || periodDays > 366) throw new Error('A bill must cover between one and 366 days.');
  if (!Number.isSafeInteger(charge.cents) || charge.cents < 0 || charge.cents > 100000000) throw new Error('Invalid bill amount.');
  const ids = charge.participantIds;
  const result = { engineVersion: 'mobile-rules-v2', ready: false, method, periodDays,
    fallbackApplied: false, actualDays: {}, effectiveDays: {}, guestDays: {}, shares: {}, blockers: [], roomGroups: [], rooms: [], roomSplits: {} };
  const fail = (type, message, details = {}) => result.blockers.push({ type, message, ...details });
  if (!methods.has(method)) { fail('rule', 'Choose a supported split rule.'); return result; }
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) { fail('participants', 'Choose the residents sharing this charge.'); return result; }
  const source = new Map((people || []).map(person => [person.id, person]));
  const dates = Array.from({ length: periodDays }, (_, index) => dayText(first + index));
  const weighted = weightedMethods.has(method), selected = [];
  for (const id of [...ids].sort(compare)) {
    const person = source.get(id);
    if (!person || person.isResident === false || person.participates === false) { fail('participants', 'A selected resident is unavailable.', { id }); continue; }
    const eligible = dates.filter(day => (!person.start || day >= person.start) && (!person.end || day <= person.end));
    const recorded = attendance[id] || {}, actual = eligible.filter(day => recorded[day] === true);
    result.actualDays[id] = actual.length; result.effectiveDays[id] = actual.length; result.guestDays[id] = 0; result.shares[id] = 0;
    if (!eligible.length) continue;
    const missing = eligible.filter(day => typeof recorded[day] !== 'boolean');
    if (weighted && missing.length) fail('attendance', 'Confirm attendance for this bill’s dates.', { id, missing });
    const guestCounts = {};
    if (weighted) for (const day of eligible) {
      const count = guests[id]?.[day] ?? 0;
      if (!Number.isSafeInteger(count) || count < 0 || count > 99) {
        fail('guest-count', 'Use a whole guest count from 0 to 99.', { id, date: day });
      } else if (count) guestCounts[day] = count;
    }
    result.guestDays[id] = Object.values(guestCounts).reduce((sum, count) => sum + count, 0);
    selected.push({ person, eligible, actual, guestCounts, guestDays: result.guestDays[id] });
  }
  if (!selected.length && !result.blockers.length) fail('participants', 'No selected resident has a tenancy within these bill dates.');
  if (result.blockers.length) return result;
  result.fallbackApplied = weighted && selected.every(value => value.actual.length === 0 && value.guestDays === 0);
  for (const value of selected) {
    value.effective = result.fallbackApplied ? value.eligible : value.actual;
    result.effectiveDays[value.person.id] = value.effective.length;
  }
  const active = weighted ? selected.filter(value => value.effective.length > 0 || value.guestDays > 0) : selected;
  const base = { profile: 'presence-v1', rounding: 'member-largest-remainder-v1', currency: 'SGD' };
  const bill = { id: 'charge', category: 'water', amountCents: charge.cents, currency: 'SGD',
    start: charge.start, end: charge.end, method, participantIds: [], roomSplits: {} };
  if (method === 'person-days') {
    // Guest multiplicity is a count, not invented dates or resident identities.
    const total = active.reduce((sum, value) => sum + value.effective.length + value.guestDays, 0);
    const quotas = new Map(selected.map(value => [value.person.id,
      fraction(BigInt(charge.cents) * BigInt(value.effective.length + value.guestDays), BigInt(total))]));
    Object.assign(result.shares, roundShares(quotas, charge.cents));
    result.ready = true;
    return result;
  }
  if (method === 'equal-people') {
    const members = active.map(value => ({ id: value.person.id, roomId: 'people', stays: stays(value.effective) }));
    const calculated = calculateBilling({ ...base, members, bills: [{ ...bill, participantIds: members.map(person => person.id) }] }).bills[0];
    Object.assign(result.shares, calculated.shares);
    result.ready = true;
    return result;
  }

  const rooms = new Map();
  for (const value of active) {
    const effective = new Set(value.effective), assigned = new Map(value.eligible.map(day => [day, []]));
    for (const assignment of value.person.assignments || []) {
      if (!assignment.roomId) continue;
      const start = assignment.start || value.person.start || charge.start, end = assignment.end || value.person.end || charge.end;
      for (const day of value.eligible) if (day >= start && day <= end) assigned.get(day).push(assignment.roomId);
    }
    const invalid = [...assigned].filter(([, roomIds]) => roomIds.length !== 1).map(([day]) => day);
    if (invalid.length) { fail('room-assignment', 'Review the resident’s dated room assignments.', { id: value.person.id, missing: invalid }); continue; }
    for (const [day, [roomId]] of assigned) {
      if (!rooms.has(roomId)) rooms.set(roomId, new Map());
      const room = rooms.get(roomId);
      if (!room.has(value.person.id)) room.set(value.person.id, { id: value.person.id, occupancy: new Set(), effective: new Set(), guestDays: 0 });
      const member = room.get(value.person.id); member.occupancy.add(day);
      if (effective.has(day)) member.effective.add(day);
      member.guestDays += value.guestCounts[day] || 0;
    }
  }
  if (result.blockers.length) return result;
  const roomEntries = [...rooms].sort(([a], [b]) => compare(a, b)).map(([id, members]) => ({ id,
    members: [...members.values()].filter(value => !weighted || value.effective.size > 0 || value.guestDays > 0).sort((a, b) => compare(a.id, b.id)), weight: 0 })).filter(room => room.members.length);
  for (const room of roomEntries) {
    if (method === 'equal-rooms') {
      // Tenancy segments ensure a continuing roommate does not subsidize a
      // succession of shorter stays. Empty dates create no fictional debtor.
      const groups = new Map();
      for (const day of dates) {
        const occupants = room.members.filter(value => value.occupancy.has(day));
        if (!occupants.length) continue;
        const key = JSON.stringify(occupants.map(value => value.id));
        if (!groups.has(key)) { occupants.unionDays = 0; groups.set(key, occupants); }
        groups.get(key).unionDays++;
      }
      room.components = [...groups.values()];
    } else {
      room.components = components(room.members.filter(value => value.effective.size > 0));
      for (const group of room.components) group.unionDays = new Set(group.flatMap(value => [...value.effective])).size;
    }
    for (const group of room.components) {
      if (group.length === 1) { group.weights = { [group[0].id]: 1 }; continue; }
      const participantIds = group.map(value => value.id).sort(compare), saved = charge.roomSplits?.[room.id] || {};
      result.roomGroups.push({ roomId: room.id, participantIds });
      if (participantIds.some(id => !Number.isSafeInteger(saved[id]) || saved[id] < 0 || saved[id] > 1000000) || !participantIds.some(id => saved[id] > 0)) {
        fail('room-split', 'Set named proportions for the people sharing this room.', { roomId: room.id, participantIds });
      } else {
        group.weights = Object.fromEntries(participantIds.map(id => [id, saved[id]]));
        result.roomSplits[room.id] = { ...(result.roomSplits[room.id] || {}), ...group.weights };
      }
    }
  }
  if (result.blockers.length) return result;

  // Internal person-room lines describe dated assignments, not new residents.
  // The production engine provides exact room quotas. Its rounded line values
  // are discarded, then exact quotas are aggregated and rounded for real IDs.
  const members = [], mapping = new Map();
  for (const [roomIndex, room] of roomEntries.entries()) {
    room.alias = 'room-' + roomIndex;
    bill.roomSplits[room.alias] = {};
    for (const entry of room.members) {
      if (weighted && !entry.effective.size) continue;
      const id = 'line-' + members.length;
      members.push({ id, roomId: room.alias, stays: stays(entry.effective) });
      mapping.set(id, room); bill.roomSplits[room.alias][id] = 1;
    }
  }
  bill.participantIds = members.map(value => value.id);
  const roomQuotas = new Map(roomEntries.map(room => [room.id, [0n, 1n]]));
  let baseWeight = 0;
  if (members.length) {
    // Guest-only rooms must not become an invalid split target in the base
    // engine. Their separate host quota is added below.
    for (const room of roomEntries) if (!Object.keys(bill.roomSplits[room.alias]).length) delete bill.roomSplits[room.alias];
    const calculated = calculateBilling({ ...base, members, bills: [bill] }).bills[0];
    baseWeight = calculated.denominator;
    for (const line of calculated.lines) {
      const room = mapping.get(line.memberId), quota = line.exactCents.split('/').map(BigInt);
      roomQuotas.set(room.id, add(roomQuotas.get(room.id), quota)); room.weight = line.weight;
    }
  }
  const guestWeight = active.reduce((sum, value) => sum + value.guestDays, 0), totalWeight = baseWeight + guestWeight;
  const quotas = new Map(ids.map(id => [id, [0n, 1n]]));
  for (const room of roomEntries) {
    const baseQuota = multiply(roomQuotas.get(room.id), BigInt(baseWeight), BigInt(totalWeight));
    const unionDays = room.components.reduce((sum, group) => sum + group.unionDays, 0);
    for (const group of room.components) {
      const total = Object.values(group.weights).reduce((sum, weight) => sum + BigInt(weight), 0n);
      const quota = multiply(baseQuota, BigInt(group.unionDays), BigInt(unionDays));
      for (const entry of group) quotas.set(entry.id, add(quotas.get(entry.id), multiply(quota, BigInt(group.weights[entry.id]), total)));
    }
    let guestQuota = [0n, 1n], guestDays = 0;
    for (const entry of room.members) if (entry.guestDays) {
      const quota = fraction(BigInt(charge.cents) * BigInt(entry.guestDays), BigInt(totalWeight));
      quotas.set(entry.id, add(quotas.get(entry.id), quota)); guestQuota = add(guestQuota, quota); guestDays += entry.guestDays;
    }
    result.rooms.push({ roomId: room.id, weight: room.weight + guestDays, baseWeight: room.weight, guestDays, effectiveUnionDays: unionDays,
      participantIds: room.members.map(value => value.id), exactCents: add(baseQuota, guestQuota).join('/') });
  }
  result.shares = roundShares(quotas, charge.cents);
  result.ready = true;
  return result;
}
