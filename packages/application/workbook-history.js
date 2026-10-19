import { calculateExcelCompatible, reconcileInvoices } from '../calculation/index.js';
import { categories, upgradeHouseholdState } from './household.js';
import { importedFingerprint, workbookImportPayload } from './imported-history.js';

const clone = value => JSON.parse(JSON.stringify(value));
const fail = message => { throw new Error(`Invalid workbook history: ${message}`); };
const canonical = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) fail('missing identity label');
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
};
// Stable IDs depend on the identity label, never a worksheet slot or row order.
// These IDs are identifiers, not an anonymization or access-control mechanism.
function identity(prefix, value) {
  let hash = 14695981039346656037n;
  for (const character of canonical(value)) {
    hash ^= BigInt(character.codePointAt(0)); hash = BigInt.asUintN(64, hash * 1099511628211n);
  }
  return `${prefix}-${hash.toString(16).padStart(16, '0')}`;
}
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const periodDays = (start, end) => (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000 + 1;

/** Worksheet dates are statement periods. They never stand in for provider evidence. */
export function historicalPeriods(rows) {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  let year = 2025, previousMonth = 0;
  const seen = new Set();
  return rows.filter(row => row.sheet !== 1).sort((a, b) => a.sheet - b.sheet).map(row => {
    if (!Number.isSafeInteger(row.sheet) || row.sheet < 2 || seen.has(row.sheet)) fail('duplicate or invalid worksheet');
    seen.add(row.sheet);
    const match = row.label?.match(/(\d{1,2})\s*([a-z]+)\s*-\s*(\d{1,2})[\s-]*([a-z]+)/i);
    if (!match) fail('unrecognized statement period');
    const startMonth = months.indexOf(match[2].slice(0, 3).toLowerCase()) + 1;
    const endMonth = months.indexOf(match[4].slice(0, 3).toLowerCase()) + 1;
    if (!startMonth || !endMonth) fail('unknown statement month');
    if (startMonth < previousMonth) year++;
    previousMonth = startMonth;
    const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(Number(d)).padStart(2, '0')}`;
    const start = iso(year, startMonth, match[1]), end = iso(year + (endMonth < startMonth ? 1 : 0), endMonth, match[3]);
    if (!validDate(start) || !validDate(end) || end < start) fail('invalid statement dates');
    const format = value => new Date(`${value}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    return { ...row, periodStart: start, periodEnd: end, periodLabel: `${format(start)} – ${format(end)}` };
  });
}

function namedInput(input, roster) {
  if (!input || !Array.isArray(input.rooms)) fail('missing calculation inputs');
  const people = new Map(roster.map(person => [person.slot, person]));
  const seen = new Set();
  return { bills: clone(input.bills), rooms: input.rooms.map(room => {
    const residents = room.residents.map(person => {
      const named = people.get(person.id);
      if (!named || seen.has(named.id)) fail('missing or duplicate resident identity');
      seen.add(named.id);
      return { id: named.id, days: Number(person.days) };
    });
    const roomIds = new Set(room.residents.map(person => people.get(person.id).roomId));
    if (roomIds.size !== 1) fail('room labels disagree with worksheet allocation');
    return { id: [...roomIds][0], residents };
  }) };
}
function calculationView(input, roster, id, invoices = []) {
  const named = namedInput(input, roster), result = calculateExcelCompatible(named);
  const dayCounts = new Map(named.rooms.flatMap(room => room.residents.map(person => [person.id, person.days])));
  if (dayCounts.size !== roster.length) fail('roster does not match calculation');
  return {
    roster: roster.map(person => ({ ...person, days: dayCounts.get(person.id) })),
    bills: categories.map(category => {
      const periods = invoices.filter(invoice => invoice.categories.includes(category) && validDate(invoice.start) && validDate(invoice.end));
      if (periods.some(invoice => invoice.end < invoice.start)) fail('invalid provider service dates');
      return { id: `${id}-${category}`, category, ...clone(input.bills[category]), amountValue: result.bills[category].value,
        amountExact: result.bills[category].exact, amountDisplay: result.bills[category].display,
        ...(periods.length === 1 ? { providerPeriod: { start: periods[0].start, end: periods[0].end } } : {}) };
    }),
    rooms: result.rooms.map(room => ({ id: room.id, name: roster.find(person => person.roomId === room.id).roomName,
      residentIds: roster.filter(person => person.roomId === room.id).map(person => person.id),
      totalValue: room.total.value, totalExact: room.total.exact, totalDisplay: room.total.display,
      categoryValues: Object.fromEntries(categories.map(category => [category, room[category].value])),
      categoryDisplays: Object.fromEntries(categories.map(category => [category, room[category].display])),
      categoryExact: Object.fromEntries(categories.map(category => [category, room[category].exact])) })),
    totalValue: result.total.value, totalExact: result.total.exact, totalDisplay: result.total.display, result,
  };
}

/** Private local loader provides verified extracts; calculation remains filesystem-free. */
export function createWorkbookDataset({ rows, sourceHash, primaryOwnerName }) {
  if (!Array.isArray(rows) || !rows.length || !/^[a-f0-9]{64}$/.test(sourceHash || '')) fail('invalid source');
  const identities = new Map();
  const remember = (prefix, name) => {
    const id = identity(prefix, name), key = canonical(name);
    if (identities.has(id) && identities.get(id) !== key) fail('ambiguous identity');
    identities.set(id, key); return id;
  };
  const periods = historicalPeriods(rows).map(row => {
    if (!Array.isArray(row.roster) || !row.roster.length || !row.corrected?.input || !Array.isArray(row.corrected.invoices)) fail('missing named corrected source');
    const roster = row.roster.map(person => ({ id: remember('resident', person.name), name: person.name.trim(),
      roomId: remember('room', person.room), roomName: person.room.trim(), slot: person.slot }));
    if (new Set(roster.map(person => person.id)).size !== roster.length || new Set(roster.map(person => person.slot)).size !== roster.length) fail('duplicate worksheet resident');
    const id = `history-${row.sheet}`;
    const corrected = calculationView(row.corrected.input, roster, id, row.corrected.invoices);
    const original = calculationView(row.input, roster, id);
    const reconciled = reconcileInvoices(corrected.result, row.corrected.invoices);
    const days = periodDays(row.periodStart, row.periodEnd);
    if (row.corrected.periodDays !== undefined && Number(row.corrected.periodDays) !== days) fail('statement period differs from correction audit');
    const { result: _, ...correctedView } = corrected;
    const { result: __, ...originalView } = original;
    const importSource = { id, sheet: row.sheet, label: row.label, periodLabel: row.periodLabel, sourceHash,
      periodStart: row.periodStart, periodEnd: row.periodEnd,
      roster: roster.map(({ id, name, roomId, roomName }) => ({ id, name, roomId, roomName })),
      bills: Object.fromEntries(correctedView.bills.map(({ category, amount, multiplier, providerPeriod }) => [category,
        { amount, multiplier, ...(providerPeriod ? { providerPeriod } : {}) }])),
      counts: Object.fromEntries(correctedView.roster.map(person => [person.id, person.days])),
      invoiceControls: row.corrected.invoices.map(({ categories, amountCents, start, end }) => ({ categories: clone(categories), amountCents,
        ...(validDate(start) && validDate(end) ? { start, end } : {}) })),
      original: originalView, warnings: clone(row.corrected.warnings || []), changes: clone(row.corrected.changes || []) };
    importSource.fingerprint = importedFingerprint(importSource);
    return { id, sheet: row.sheet, label: row.label, periodStart: row.periodStart, periodEnd: row.periodEnd, periodLabel: row.periodLabel,
      importSource,
      periodDays: days, ...correctedView, totalValue: reconciled.total.value, totalExact: reconciled.total.exact, totalDisplay: reconciled.total.display,
      allocatedTotalValue: corrected.totalValue, allocatedTotalExact: corrected.totalExact, allocatedTotalDisplay: corrected.totalDisplay,
      reconciliation: { totalValue: reconciled.total.value, totalExact: reconciled.total.exact, totalDisplay: reconciled.total.display, adjustments: reconciled.adjustments },
      original: originalView, warnings: clone(row.corrected.warnings || []), changes: clone(row.corrected.changes || []),
      hasSourceNotes: Boolean(row.corrected.warnings?.length || row.corrected.changes?.length), engineVersion: corrected.result.version };
  });
  if (!periods.length) fail('no historical statement periods');
  const current = periods.at(-1).roster;
  const ownerKey = canonical(primaryOwnerName), owners = current.filter(person => canonical(person.name) === ownerKey);
  if (owners.length !== 1) fail('configured primary owner is not in current roster');
  const primaryOwnerId = owners[0].id;
  const accounts = current.map(person => ({ id: person.id, name: person.name,
    email: `${person.name.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '') || person.id}@example.test`,
    role: person.id === primaryOwnerId ? 'owner' : 'resident' }));
  if (new Set(accounts.map(account => account.email)).size !== accounts.length) fail('ambiguous account alias');
  const profile = { id: 'workbook-household', name: 'Household', primaryOwnerId, accounts,
    residents: current.map(({ id, name, roomId }) => ({ id, name, roomId, accountId: id })),
    roomNames: Object.fromEntries(current.map(person => [person.roomId, person.roomName])) };
  const dataset = { version: 1, sourceHash, profile, periods };
  dataset.importFingerprint = workbookImportPayload(dataset).fingerprint;
  return assertWorkbookDataset(dataset);
}

/** Empty operational state. Historical room allocations never become individual debts. */
export function createWorkbookHousehold(profile) {
  if (!profile || !Array.isArray(profile.accounts) || !Array.isArray(profile.residents) || !profile.accounts.length) fail('missing household profile');
  if (new Set(profile.accounts.map(account => account.id)).size !== profile.accounts.length
    || !profile.accounts.some(account => account.id === profile.primaryOwnerId)
    || profile.residents.some(person => !profile.accounts.some(account => account.id === person.accountId))) fail('invalid household accounts');
  return upgradeHouseholdState({ schemaVersion: 2, id: profile.id, createdBy: profile.primaryOwnerId, primaryOwnerId: profile.primaryOwnerId, revision: 0,
    householdName: profile.name, roomNames: clone(profile.roomNames),
    members: profile.accounts.map(account => ({ id: account.id, role: account.id === profile.primaryOwnerId ? 'owner' : 'resident', active: true })),
    residents: clone(profile.residents),
    policies: Object.fromEntries(categories.map(category => [category, { method: category === 'electricity' ? 'room-max-days' : category === 'refuse' ? 'equal-rooms' : category === 'internet' ? 'equal-people' : 'person-days', roomSplits: {} }])),
    bills: [], billPayments: [], reimbursements: [], history: [], appliedCommands: [] });
}

export function assertWorkbookDataset(dataset) {
  if (!dataset || dataset.version !== 1 || !/^[a-f0-9]{64}$/.test(dataset.sourceHash || '') || !Array.isArray(dataset.periods) || !dataset.periods.length) fail('unsupported dataset');
  createWorkbookHousehold(dataset.profile);
  const seen = new Set();
  for (const period of dataset.periods) {
    if (!period || seen.has(period.id) || period.id !== `history-${period.sheet}` || !validDate(period.periodStart) || !validDate(period.periodEnd)
      || period.periodEnd < period.periodStart || period.periodDays !== periodDays(period.periodStart, period.periodEnd)
      || !Array.isArray(period.roster) || !Array.isArray(period.rooms) || !Array.isArray(period.bills)
      || period.bills.length !== categories.length || !Number.isFinite(period.totalValue) || !Number.isFinite(period.allocatedTotalValue)) fail('invalid statement period');
    seen.add(period.id);
  }
  return dataset;
}

/** Response projection for the local role simulation; this is not server authentication. */
export function projectWorkbookDataset(dataset, actor, state) {
  assertWorkbookDataset(dataset);
  if (state?.id !== dataset.profile.id) fail('household mismatch');
  const caller = state.members?.find(member => member.id === actor && member.active);
  if (!caller || !['owner', 'resident'].includes(caller.role)) throw new Error('Forbidden: active household membership required');
  const result = clone(dataset);
  if (caller.role === 'owner') return result;
  const ownIds = new Set(state.residents.filter(person => person.accountId === actor).map(person => person.id));
  result.periods = result.periods.map(period => {
    const { original, warnings, changes, importSource, ...publicPeriod } = period;
    publicPeriod.roster = publicPeriod.roster.map(person => {
      if (ownIds.has(person.id)) return person;
      const { days, ...publicPerson } = person; return publicPerson;
    });
    return publicPeriod;
  });
  return result;
}
