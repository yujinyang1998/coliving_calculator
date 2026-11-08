import { calculateHouseholdBill, attendanceRequired, roomSplitsFor } from './household-billing.js';
import { calculateExcelCompatible, reconcileInvoices } from '../calculation/index.js';
import { importedFingerprint } from '../calculation/imported-fingerprint.js';
import { billDays } from '../calculation/manual-billing.js';

export const categories = ['electricity', 'water', 'gas', 'refuse', 'internet'];
const policyFor = (state, bill) => ({ ...state.household.policies[bill.category], ...(bill.method ? { method: bill.method } : {}), ...(bill.roomSplits ? { roomSplits: bill.roomSplits } : {}) });
export const overlapsTenancy = (member, bill) => (!member.tenancyStart || member.tenancyStart <= bill.end) && (!member.tenancyEnd || member.tenancyEnd >= bill.start);
export function datesBetween(start, end) {
  billDays({ start, end });
  const dates = [];
  for (let time = Date.parse(`${start}T00:00:00Z`), last = Date.parse(`${end}T00:00:00Z`); time <= last; time += 86400000) dates.push(new Date(time).toISOString().slice(0, 10));
  return dates;
}
export function calendarDay(state, memberId, date) {
  const rows = state.attendance.filter(row => row.mode === 'calendar' && row.memberId === memberId && row.date === date);
  const canonical = rows.find(row => !row.sourceBillId);
  if (canonical) return canonical.status === 'confirmed' ? canonical.present : undefined;
  if (!rows.length || rows.some(row => !['confirmed', 'submitted'].includes(row.status)) || new Set(rows.map(row => row.present)).size !== 1) return undefined;
  return rows[0].present;
}
export function importedMoneyFingerprint(state, invoice) {
  return importedFingerprint(state.bills.filter(bill => bill.invoiceId === invoice.id).sort((a, b) => a.position - b.position)
    .map(bill => [bill.category, bill.amount, bill.multiplier]));
}
/** Public room/category transparency is independent from payable readiness.
 * Counts and source inputs are intentionally absent from this return value. */
export function historicalChargeBreakdown(state, periodId) {
  const period = state.billingPeriods.find(row => row.id === periodId), roster = period?.sourceEvidence?.baseline?.roster;
  if (!roster?.length) throw new Error('Unknown historical period');
  const bills = state.bills.filter(row => row.periodId === periodId && row.sourceKind === 'workbook');
  const countRows = roster.map(person => state.attendance.find(row => row.mode === 'count' && !row.sourceBillId && row.periodId === periodId && row.memberId === person.id));
  const complete = countRows.every(row => row?.status === 'confirmed');
  const input = { bills: Object.fromEntries(categories.map(category => {
    const bill = bills.find(row => row.category === category);
    if (!bill) throw new Error('Missing historical category');
    return [category, { amount: bill.amount, multiplier: bill.multiplier }];
  })), rooms: [...new Set(roster.map(row => row.roomId))].map((roomId, roomIndex) => ({ id: `room${roomIndex}`, residents: roster.filter(person => person.roomId === roomId).map(person => {
    const row = countRows[roster.indexOf(person)];
    return { id: `member${roster.indexOf(person)}`, days: row?.days ?? 0 };
  }) })) };
  let result, calculationError = null;
  try { result = calculateExcelCompatible(input); }
  catch (error) {
    if (!/Zero attendance denominator/.test(error.message)) throw error;
    calculationError = 'Attendance is missing or has a zero allocation denominator';
    // Fixed formulas remain truthful when attendance-dependent formulas cannot
    // be calculated. Never present their partial sum as a household total.
    result = calculateExcelCompatible({ ...input, rooms: input.rooms.map(room => ({ ...room, residents: room.residents.map(person => ({ ...person, days: 1 })) })) });
  }
  const invoiceRows = state.invoices.filter(row => row.periodId === periodId && row.kind === 'imported');
  const evidencedInvoices = invoiceRows.filter(invoice => ['provider', 'owner'].includes(invoice.amountSource));
  const controls = evidencedInvoices.map(invoice => ({ amountCents: invoice.amountCents, categories: bills.filter(bill => bill.invoiceId === invoice.id).sort((a, b) => a.position - b.position).map(bill => bill.category) }));
  const reconciled = !calculationError ? reconcileInvoices(result, controls) : null;
  const roomIds = [...new Set(roster.map(row => row.roomId))], fixed = category => ['refuse', 'internet'].includes(category);
  const value = item => item ? { exact: item.exact, display: item.display } : null;
  return { periodId, ready: complete && !calculationError, estimated: !complete || !!calculationError,
    status: calculationError ? 'unavailable-attendance' : complete ? 'confirmed-inputs' : 'incomplete-attendance', error: calculationError,
    bills: bills.map(bill => ({ id: bill.id, category: bill.category, amount: bill.amount, multiplier: bill.multiplier,
      calculated: !calculationError || fixed(bill.category) ? value(result.bills[bill.category]) : null,
      ...(bill.start && bill.end ? { providerPeriod: { start: bill.start, end: bill.end } } : {}) })),
    rooms: result.rooms.map((room, index) => ({ id: roomIds[index], name: roster.find(person => person.roomId === roomIds[index]).roomName || state.household.roomNames?.[roomIds[index]] || roomIds[index],
      categories: Object.fromEntries(categories.map(category => [category, !calculationError || fixed(category) ? value(room[category]) : null])), total: calculationError ? null : value(room.total) })),
    calculatedTotal: calculationError ? null : value(result.total), statementTotal: value(reconciled?.total),
    providerTotalCents: controls.reduce((total, row) => total + row.amountCents, 0), providerCoverageComplete: bills.every(bill => bill.invoiceId && evidencedInvoices.some(invoice => invoice.id === bill.invoiceId)),
    proposedPayableTotalCents: invoiceRows.reduce((total, row) => total + row.amountCents, 0),
    reconciliation: reconciled?.adjustments.map(row => ({ categories: row.categories, exact: row.exact, display: row.display, allocated: false })) || [] };
}
function fraction(n, d = 1n) { if (d <= 0n) throw new Error('Invalid exact denominator'); return { n, d }; }
const add = (a, b) => fraction(a.n * b.d + b.n * a.d, a.d * b.d);
const multiply = (a, b) => fraction(a.n * b.n, a.d * b.d);
const parse = text => { const [n, d] = text.split('/').map(BigInt); return fraction(n, d); };
const sum = values => values.reduce(add, fraction(0n));

/** The existing Excel engine still owns category mathematics. This adapter only
 * normalizes its exact room proportions to the reviewed provider invoice. */
export function calculateImportedInvoice(state, invoice) {
  const period = state.billingPeriods.find(row => row.id === invoice.periodId);
  if (!period) throw new Error('Unknown imported period');
  if (period.sourceEvidence?.pendingSource || period.sourceEvidence?.sourceMissing) throw new Error('Review the changed workbook source');
  const bills = state.bills.filter(row => row.invoiceId === invoice.id).sort((a, b) => a.position - b.position);
  if (!bills.length || !invoice.reviewed || invoice.reviewedFingerprint !== importedMoneyFingerprint(state, invoice)) throw new Error('Review the provider invoice total and covered charges');
  if (!Number.isSafeInteger(invoice.amountCents) || invoice.amountCents <= 0) throw new Error('A provider invoice must have a positive combined total');
  const roster = period.sourceEvidence?.baseline?.roster;
  if (!Array.isArray(roster) || !roster.length) throw new Error('Missing historical roster');
  const needsAttendance = bills.some(bill => !['refuse', 'internet'].includes(bill.category));
  const people = roster.map(person => {
    const count = state.attendance.find(row => row.mode === 'count' && row.periodId === period.id && row.memberId === person.id && !row.sourceBillId);
    if (needsAttendance && (!count || count.status !== 'confirmed')) throw new Error(`Attendance needs review: ${person.id}`);
    return { ...person, days: needsAttendance ? count.days : 1 };
  });
  const allBills = state.bills.filter(row => row.periodId === period.id && row.sourceKind === 'workbook');
  const input = { bills: Object.fromEntries(categories.map(category => {
    const bill = allBills.find(row => row.category === category);
    if (!bill) throw new Error('Missing historical category');
    return [category, { amount: bill.amount, multiplier: bill.multiplier }];
  })), rooms: [...new Set(people.map(person => person.roomId))].map(id => ({ id, residents: people.filter(person => person.roomId === id).map(person => ({ id: person.id, days: person.days })) })) };
  // Database identities may include namespacing punctuation. The established
  // engines use a restricted ID grammar, so adapt identities without changing
  // their order or the retained source evidence.
  const roomIds = [...new Set(input.rooms.map(room => room.id))].sort();
  const personIds = input.rooms.flatMap(room => room.residents.map(person => person.id)).sort();
  const roomAliases = new Map(roomIds.map((id, index) => [id, `room${String(index).padStart(4, '0')}`]));
  const personAliases = new Map(personIds.map((id, index) => [id, `member${String(index).padStart(4, '0')}`]));
  const source = calculateExcelCompatible({ ...input, rooms: input.rooms.map(room => ({ ...room, id: roomAliases.get(room.id), residents: room.residents.map(person => ({ ...person, id: personAliases.get(person.id) })) })) });
  source.rooms = source.rooms.map(room => ({ ...room, id: roomIds.find(id => roomAliases.get(id) === room.id) }));
  const rooms = source.rooms.map(room => ({ id: room.id, exact: sum(bills.map(bill => parse(room[bill.category].exact))) }));
  const total = sum(rooms.map(room => room.exact));
  if (total.n <= 0n || rooms.some(room => room.exact.n < 0n)) throw new Error('The combined invoice must have positive room allocation');
  const quotas = rooms.flatMap(room => {
    const occupants = people.filter(person => person.roomId === room.id);
    const weights = occupants.length === 1 ? { [occupants[0].id]: 1 } : invoice.roomSplits?.[room.id];
    if (!weights || Object.keys(weights).length !== occupants.length || occupants.some(person => !Number.isSafeInteger(weights[person.id]) || weights[person.id] < 0 || weights[person.id] > 1000000)) throw new Error('Choose explicit shared-room weights');
    const denominator = Object.values(weights).reduce((n, value) => n + value, 0);
    if (!denominator) throw new Error('Choose positive shared-room weights');
    return occupants.map(person => {
      const quota = multiply(multiply(room.exact, fraction(BigInt(invoice.amountCents) * total.d, total.n)), fraction(BigInt(weights[person.id]), BigInt(denominator)));
      return { id: person.id, roomId: room.id, quota, floor: Number(quota.n / quota.d), remainder: quota.n % quota.d };
    });
  });
  const ranked = [...quotas].sort((a, b) => { const delta = a.remainder * b.quota.d - b.remainder * a.quota.d; return delta > 0n ? -1 : delta < 0n ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
  const extra = new Set(ranked.slice(0, invoice.amountCents - quotas.reduce((n, row) => n + row.floor, 0)).map(row => row.id));
  const shares = Object.fromEntries(quotas.map(row => [row.id, row.floor + Number(extra.has(row.id))]));
  return { amountCents: invoice.amountCents, shares, rooms: rooms.map(room => ({ id: room.id, amountCents: quotas.filter(row => row.roomId === room.id).reduce((n, row) => n + shares[row.id], 0) })), engineVersion: source.version,
    normalization: 'provider-invoice-proportional-v1', rounding: 'member-largest-remainder-v1', sourceInput: input, billIds: bills.map(bill => bill.id), invoiceId: invoice.id };
}

export function calculateOrdinaryBill(state, bill) {
  const policy = policyFor(state, bill);
  if (!policy) throw new Error('Choose a category split rule');
  const participants = bill.participantIds.map(id => {
    const member = state.members.find(row => row.id === id);
    if (!member) throw new Error('Unknown participant');
    if (!overlapsTenancy(member, bill)) throw new Error('A participant has no tenancy responsibility during this service period');
    return member;
  });
  const attendance = {}, attendanceEntries = {};
  for (const person of participants) {
    if (['manual', 'count'].includes(bill.attendanceMode)) {
      const count = state.attendance.find(row => row.mode === 'count' && row.sourceBillId === bill.id && row.memberId === person.id);
      if (attendanceRequired(policy.method) && (count?.status !== 'confirmed' || count.start !== bill.start || count.end !== bill.end)) throw new Error(`Attendance needs review for this service period: ${person.id}`);
      attendance[person.id] = count?.days || 0;
    } else {
      const required = datesBetween(bill.start, bill.end).filter(date => (!person.tenancyStart || date >= person.tenancyStart) && (!person.tenancyEnd || date <= person.tenancyEnd));
      const values = required.map(date => [date, calendarDay(state, person.id, date)]);
      if (attendanceRequired(policy.method) && values.some(([, value]) => value === undefined)) throw new Error(`Attendance needs confirmation: ${person.id}`);
      const presentDates = values.filter(([, present]) => present).map(([date]) => date);
      attendance[person.id] = presentDates.length;
      attendanceEntries[person.id] = { status: 'submitted', presentDates };
    }
  }
  const input = { ...bill, amount: bill.amount ?? (bill.amountCents / 100).toFixed(2), taxBasis: bill.taxBasis || 'inclusive', attendanceMode: ['manual', 'count'].includes(bill.attendanceMode) ? 'manual' : 'dates', attendance, attendanceEntries };
  const memberIds = participants.map(person => person.id).sort(), roomIds = [...new Set(participants.map(person => person.roomId))].sort();
  const memberAlias = new Map(memberIds.map((id, index) => [id, `member${String(index).padStart(4, '0')}`]));
  const roomAlias = new Map(roomIds.map((id, index) => [id, `room${String(index).padStart(4, '0')}`]));
  const enginePeople = participants.map(person => ({ ...person, id: memberAlias.get(person.id), roomId: roomAlias.get(person.roomId) }));
  const engineBill = { ...input, id: 'charge', participantIds: input.participantIds.map(id => memberAlias.get(id)),
    attendance: Object.fromEntries(Object.entries(attendance).map(([id, days]) => [memberAlias.get(id), days])), attendanceEntries: Object.fromEntries(Object.entries(attendanceEntries).map(([id, entry]) => [memberAlias.get(id), entry])) };
  const namedSplits = roomSplitsFor(participants, input.participantIds, policy);
  const enginePolicy = { ...policy, roomSplits: Object.fromEntries(Object.entries(namedSplits).map(([id, weights]) => [roomAlias.get(id), Object.fromEntries(Object.entries(weights).map(([member, weight]) => [memberAlias.get(member), weight]))])) };
  const result = calculateHouseholdBill({ residents: enginePeople }, engineBill, enginePolicy);
  const memberIdByAlias = new Map([...memberAlias].map(([id, alias]) => [alias, id]));
  const roomIdByAlias = new Map([...roomAlias].map(([id, alias]) => [alias, id]));
  result.id = bill.id;
  result.shares = Object.fromEntries(Object.entries(result.shares).map(([alias, value]) => [memberIdByAlias.get(alias), value]));
  if (result.lines) result.lines = result.lines.map(line => ({ ...line, memberId: memberIdByAlias.get(line.memberId), roomId: roomIdByAlias.get(line.roomId) }));
  result.members = result.members.map(member => ({ ...member, id: memberIdByAlias.get(member.id) }));
  result.rooms = result.rooms.map(room => ({ ...room, id: roomIdByAlias.get(room.id) }));
  return { ...result, billIds: [bill.id], billId: bill.id, sourceInput: { bill: input, participants, policy } };
}
