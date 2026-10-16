// Exact rational arithmetic; Number values are convenience approximations only.
const categories = ['electricity', 'water', 'gas', 'refuse', 'internet'];
function rational(n, d = 1n) {
  let a = n < 0n ? -n : n, b = d;
  while (b) [a, b] = [b, a % b];
  return [n / a, d / a];
}
const add = (a, b) => rational(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
const multiply = (a, b) => rational(a[0] * b[0], a[1] * b[1]);
const sum = values => values.reduce(add, [0n, 1n]);
function decimal(value, max, label, signed = false) {
  if (typeof value !== 'string' || !/^-?\d{1,7}(\.\d{1,4})?$/.test(value) || Math.abs(Number(value)) > max || (!signed && value.startsWith('-'))) {
    throw new Error(`Invalid ${label}: use a decimal string within limits`);
  }
  const [whole, fraction = ''] = value.split('.');
  return rational(BigInt(whole + fraction), 10n ** BigInt(fraction.length));
}
function amount(value) {
  const [n, d] = value;
  const magnitude = n < 0n ? -n : n;
  const cents = (magnitude * 200n + d) / (2n * d);
  return { exact: `${n}/${d}`, value: Number(n) / Number(d),
    display: `${n < 0n && cents ? '-' : ''}${cents / 100n}.${String(cents % 100n).padStart(2, '0')}` };
}
function identifier(id, seen) {
  if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) || seen.has(id)) throw new Error('Invalid or duplicate identifier');
  seen.add(id);
}

/** Manual-day-count compatibility mode. No dates, rent weighting or individual room split. */
export function calculateExcelCompatible(input) {
  if (!input || !Array.isArray(input.rooms) || !input.rooms.length || input.rooms.length > 100) throw new Error('Invalid rooms');
  const roomIds = new Set(), personIds = new Set();
  const rooms = input.rooms.map(room => {
    if (!room || !Array.isArray(room.residents) || !room.residents.length || room.residents.length > 20) throw new Error('Invalid residents');
    identifier(room.id, roomIds);
    const days = room.residents.map(person => {
      if (!person || !Number.isInteger(person.days) || person.days < 0 || person.days > 366) throw new Error('Invalid days: integer 0–366 required');
      identifier(person.id, personIds);
      return person.days;
    });
    return { id: room.id, residentCount: days.length, personDays: days.reduce((a, b) => a + b, 0), roomDays: Math.max(...days) };
  });
  const personDays = rooms.reduce((n, r) => n + r.personDays, 0);
  const roomDays = rooms.reduce((n, r) => n + r.roomDays, 0);
  if (!personDays || !roomDays) throw new Error('Zero attendance denominator: allocation unavailable');
  const bills = Object.fromEntries(categories.map(key => {
    const bill = input.bills?.[key];
    return [key, multiply(decimal(bill?.amount, 1000000, `${key} amount`, true), decimal(bill?.multiplier, 10, `${key} multiplier`))];
  }));
  const resultRooms = rooms.map(room => {
    const weights = {
      electricity: [room.roomDays, roomDays], water: [room.personDays, personDays],
      gas: [room.personDays, personDays], refuse: [1, rooms.length], internet: [room.residentCount, personIds.size],
    };
    const allocated = Object.fromEntries(categories.map(key => [key, multiply(bills[key], weights[key].map(BigInt))]));
    return { ...room, ...Object.fromEntries(categories.map(key => [key, amount(allocated[key])])),
      utilities: amount(sum(categories.filter(key => key !== 'internet').map(key => allocated[key]))),
      total: amount(sum(Object.values(allocated))) };
  });
  return {
    version: 'excel-room-max-v1', personDays, roomDays, rooms: resultRooms,
    bills: Object.fromEntries(categories.map(key => [key, amount(bills[key])])),
    total: amount(sum(Object.values(bills))),
    warnings: ['Two-decimal figures are display rounding only; their sum may differ from the displayed household total. Not a payable statement.'],
  };
}

/** Invoice control totals; residuals remain explicitly unallocated. This does not
 * invent a category or room policy for invoice-level rounding differences. */
export function reconcileInvoices(result, invoices) {
  const parse = text => text.split('/').map(BigInt);
  const used = new Set();
  const adjustments = invoices.map(invoice => {
    if (!Number.isSafeInteger(invoice.amountCents) || invoice.amountCents < 0 ||
      !Array.isArray(invoice.categories) || !invoice.categories.length) throw new Error('Invalid invoice');
    const base = sum(invoice.categories.map(key => {
      if (!categories.includes(key) || used.has(key)) throw new Error('Invalid duplicate invoice category');
      used.add(key); return parse(result.bills[key].exact);
    }));
    const adjustment = add([BigInt(invoice.amountCents), 100n], [-base[0], base[1]]);
    return { categories: invoice.categories, ...amount(adjustment), allocated: false };
  });
  return { adjustments, total: amount(add(parse(result.total.exact), sum(adjustments.map(a => parse(a.exact))))) };
}