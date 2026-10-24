import { calculateExcelCompatible, reconcileInvoices } from '../calculation/index.js';
import { billDays } from '../calculation/manual-billing.js';
import { summarizeSettlement } from '../calculation/settlement.js';
import { createExactValueCache } from './exact-value-cache.js';

const categories = ['electricity', 'water', 'gas', 'refuse', 'internet'];
const copy = value => JSON.parse(JSON.stringify(value));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = value => typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
const fail = message => { throw new Error(message); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const verifiedSources = createExactValueCache({ maxEntries: 128, maxBytes: 2 * 1024 * 1024 });
const excelResults = createExactValueCache({ maxEntries: 64, maxBytes: 1024 * 1024 });
const invoiceReviews = createExactValueCache({ maxEntries: 128, maxBytes: 2 * 1024 * 1024 });
function calculatePeriod(input) {
  const key = JSON.stringify(input), cached = excelResults.get(key);
  if (cached !== undefined) return JSON.parse(cached);
  const result = calculateExcelCompatible(input);
  excelResults.set(key, JSON.stringify(result));
  return result;
}
// Local change detection only, not authentication or a cryptographic signature.
export function importedFingerprint(value) {
  // The same FNV-1a 64-bit value, using two exact 32-bit limbs. Multiplying
  // BigInts once per character made validating saved history costly in the
  // free Worker CPU budget. lo * 435 stays safely below Number's 53-bit limit.
  let high = 0xcbf29ce4, low = 0x84222325;
  const serialized = JSON.stringify(canonical(value));
  for (let index = 0; index < serialized.length; index++) {
    const codePoint = serialized.codePointAt(index); if (codePoint > 0xffff) index++;
    low = (low ^ codePoint) >>> 0;
    const product = low * 0x1b3;
    high = (Math.imul(high, 0x1b3) + Math.floor(product / 0x100000000) + ((low << 8) >>> 0)) >>> 0;
    low = product >>> 0;
  }
  return `import-v1-${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`;
}
const reason = value => { if (typeof value !== 'string' || !value.trim() || value.length > 200) fail('Enter a correction or reconciliation reason'); return value.trim(); };
const reference = value => { if (typeof value !== 'string' || value.length > 200) fail('Invalid payment reference'); return value.trim(); };
const date = value => billDays({ start: value, end: value });
const positiveCents = value => Number.isSafeInteger(value) && value > 0 && value <= 100000000;
const revision = (value, state) => Number.isSafeInteger(value) && value > 0 && value <= state.revision;
function fraction(n, d = 1n) {
  if (d <= 0n) fail('Invalid allocation fraction');
  let a = n < 0n ? -n : n, b = d; while (b) [a, b] = [b, a % b];
  return { n: n / a, d: d / a };
}
const add = (a, b) => fraction(a.n * b.d + b.n * a.d, a.d * b.d);
const times = (a, b) => fraction(a.n * b.n, a.d * b.d);
const exact = value => { const [n, d] = value.split('/').map(BigInt); return fraction(n, d); };
const sum = values => values.reduce(add, fraction(0n));
const exactText = value => `${value.n}/${value.d}`;
const roundedCents = value => Number((value.n < 0n ? -1n : 1n) * ((value.n < 0n ? -value.n : value.n) * 200n + value.d) / (2n * value.d));
const display = value => (roundedCents(value) / 100).toFixed(2);
function decimal(value, signed = false, max = 1000000) {
  if (typeof value !== 'string' || !/^-?\d{1,7}(\.\d{1,4})?$/.test(value) || Math.abs(Number(value)) > max || !signed && value.startsWith('-')) fail('Use a valid amount or multiplier with up to four decimal places');
  const [whole, part = ''] = value.split('.'); return fraction(BigInt(whole + part), 10n ** BigInt(part.length));
}
function chargeAmount(bill) { return times(decimal(bill.amount, true), decimal(bill.multiplier, false, 10)); }
function sourceBody(source) { const { fingerprint, ...body } = source; return body; }
function sourceContentFingerprint(source) {
  const { sourceHash, ...content } = sourceBody(source); return importedFingerprint(content);
}
function validateSource(source, verifyFingerprint = true) {
  // Exact complete content, including originals, corrections and the marker,
  // must match a prior successful validation. A same-revision/hash mutation
  // still misses this cache. No invalid input or mutable object is retained.
  const key = `${verifyFingerprint !== false ? 'verified:' : 'current:'}${JSON.stringify(source)}`;
  if (verifiedSources.get(key) !== undefined) return source;
  if (!object(source) || !identifier(source.id) || !Number.isSafeInteger(source.sheet) || source.sheet < 2 || typeof source.label !== 'string'
    || !/^[a-f0-9]{64}$/.test(source.sourceHash || '') || !Array.isArray(source.roster) || !source.roster.length || source.roster.length > 100
    || !object(source.bills) || !object(source.counts) || !Array.isArray(source.invoiceControls)
    || !object(source.original) || !Array.isArray(source.warnings) || !Array.isArray(source.changes)) fail('Invalid imported workbook source');
  const days = billDays({ start: source.periodStart, end: source.periodEnd }), people = new Set();
  for (const person of source.roster) {
    if (!object(person) || !identifier(person.id) || !identifier(person.roomId) || typeof person.name !== 'string' || !person.name.trim()
      || typeof person.roomName !== 'string' || people.has(person.id) || !Number.isInteger(source.counts[person.id]) || source.counts[person.id] < 0 || source.counts[person.id] > days) fail('Invalid historical roster or recorded day count');
    people.add(person.id);
  }
  if (Object.keys(source.counts).some(id => !people.has(id)) || Object.keys(source.bills).length !== categories.length) fail('Invalid imported source fields');
  for (const category of categories) {
    const bill = source.bills[category]; if (!object(bill)) fail('Missing imported category'); chargeAmount(bill);
    if (bill.providerPeriod !== undefined && bill.providerPeriod !== null) {
      if (!object(bill.providerPeriod)) fail('Invalid evidenced provider service period'); billDays(bill.providerPeriod);
    }
  }
  const used = new Set();
  for (const control of source.invoiceControls) {
    if (!object(control) || !positiveCents(control.amountCents) || !Array.isArray(control.categories) || !control.categories.length
      || control.categories.some(category => !categories.includes(category) || used.has(category))) fail('Invalid provider invoice control');
    control.categories.forEach(category => used.add(category));
  }
  if (verifyFingerprint !== false && source.fingerprint !== importedFingerprint(sourceBody(source))) fail('Imported source changed or is incomplete');
  verifiedSources.set(key, 'valid');
  return source;
}

/** The normalized import excludes duplicate calculation responses and raw files. */
export function workbookImportPayload(dataset) {
  if (dataset?.version === 1 && dataset?.fingerprint && Array.isArray(dataset.periods) && dataset.periods.every(period => period.fingerprint && period.counts)) {
    const source = copy(dataset); source.periods.forEach(validateSource);
    if (!source.periods.length || new Set(source.periods.map(period => period.id)).size !== source.periods.length || source.fingerprint !== importedFingerprint(source.periods.map(period => period.fingerprint))) fail('Invalid import fingerprint');
    return source;
  }
  if (!dataset || !Array.isArray(dataset.periods) || !dataset.periods.length) fail('Verified workbook source is unavailable');
  const periods = dataset.periods.map(period => {
    if (!period.importSource) fail('Refresh the local source to load editable workbook records');
    return validateSource(copy(period.importSource));
  });
  if (new Set(periods.map(period => period.id)).size !== periods.length) fail('Duplicate imported period');
  return { version: 1, ...(dataset.profile?.id ? { householdId: dataset.profile.id } : {}), fingerprint: importedFingerprint(periods.map(period => period.fingerprint)), periods };
}
function moneyFingerprint(period, selected) { return importedFingerprint(selected.map(category => [category, period.current.bills[category].amount, period.current.bills[category].multiplier])); }
function draftInvoice(period, selected, control, suffix) {
  return { id: `import-${period.baseline.sheet}-${suffix}`, categories: [...selected], amountCents: control?.amountCents ?? roundedCents(sum(selected.map(category => chargeAmount(period.current.bills[category])))),
    amountSource: control ? 'provider' : 'calculated', reviewed: !!control, reviewedMoneyFingerprint: moneyFingerprint(period, selected), roomSplits: {} };
}
function newPeriod(baseline) {
  const period = { id: baseline.id, baseline: copy(baseline), current: { bills: copy(baseline.bills), counts: copy(baseline.counts) }, invoices: [], edits: [], pendingSource: null,
    observedSourceFingerprint: baseline.fingerprint };
  const used = new Set();
  for (const [index, control] of baseline.invoiceControls.entries()) {
    period.invoices.push(draftInvoice(period, control.categories, control, `provider-${index + 1}`)); control.categories.forEach(category => used.add(category));
  }
  const utilities = ['water', 'gas', 'refuse'].filter(category => !used.has(category));
  if (utilities.length) { period.invoices.push(draftInvoice(period, utilities, null, 'utilities')); utilities.forEach(category => used.add(category)); }
  for (const category of categories.filter(category => !used.has(category))) period.invoices.push(draftInvoice(period, [category], null, category));
  return period;
}
function periodFor(state, id) { const found = state.importedPeriods.find(period => period.id === id); if (!found) fail('Unknown imported period'); return found; }
function invoiceFor(period, id) { const found = period.invoices.find(invoice => invoice.id === id); if (!found) fail('Unknown imported invoice'); return found; }
const claimFor = (state, invoiceId) => state.importedClaims.find(claim => claim.id === invoiceId);
const paymentFor = (state, claimId) => state.importedProviderPayments.find(payment => payment.billId === claimId && payment.status === 'confirmed');
function lockedCategories(state, period) { return new Set(state.importedClaims.filter(claim => claim.periodId === period.id).flatMap(claim => claim.categories)); }
function periodInput(period) {
  return { bills: Object.fromEntries(categories.map(category => [category, { amount: period.current.bills[category].amount, multiplier: period.current.bills[category].multiplier }])),
    rooms: [...new Set(period.baseline.roster.map(person => person.roomId))].map(id => ({ id, residents: period.baseline.roster.filter(person => person.roomId === id).map(person => ({ id: person.id, days: period.current.counts[person.id] })) })) };
}
function validateSplits(period, splits, { requireAll = true } = {}) {
  if (!object(splits)) fail('Choose named shared-room weights');
  const rooms = new Set(period.baseline.roster.map(person => person.roomId));
  if (Object.keys(splits).some(id => !rooms.has(id))) fail('Room share occupants do not match this historical period');
  for (const roomId of rooms) {
    const ids = period.baseline.roster.filter(person => person.roomId === roomId).map(person => person.id);
    const weights = splits[roomId]; if (!weights && (ids.length === 1 || !requireAll)) continue;
    if (!object(weights) || Object.keys(weights).length !== ids.length || ids.some(id => !Object.hasOwn(weights, id))
      || Object.values(weights).some(weight => !Number.isSafeInteger(weight) || weight < 0 || weight > 1000000)
      || !Object.values(weights).reduce((total, weight) => total + weight, 0)) fail('Set room shares for the named historical occupants');
  }
}
function calculateClaim(period, invoice) {
  if (period.pendingSource || period.sourceMissing) fail('Review the changed workbook source before publishing this invoice');
  if (!positiveCents(invoice.amountCents)) fail('A payable invoice must have a positive total; refunds are not supported');
  if (!invoice.reviewed || invoice.reviewedMoneyFingerprint !== moneyFingerprint(period, invoice.categories)) fail('Review the provider invoice total and covered charges');
  validateSplits(period, invoice.roomSplits);
  const input = periodInput(period);
  // Fixed methods do not depend on attendance. Supply neutral counts only to
  // evaluate the legacy engine's fixed category formulas when all counts are zero.
  if (invoice.categories.every(category => ['refuse', 'internet'].includes(category))
    && input.rooms.every(room => room.residents.every(person => person.days === 0))) {
    for (const room of input.rooms) for (const person of room.residents) person.days = 1;
  }
  const source = calculatePeriod(input);
  const rooms = source.rooms.map(room => ({ id: room.id, exact: sum(invoice.categories.map(category => exact(room[category].exact))) }));
  const total = sum(rooms.map(room => room.exact));
  if (total.n <= 0n || rooms.some(room => room.exact.n < 0n)) fail('Negative or zero net invoice allocation needs a separate credit/refund policy');
  const quotas = rooms.flatMap(room => {
    const people = period.baseline.roster.filter(person => person.roomId === room.id);
    const weights = people.length === 1 ? { [people[0].id]: 1 } : invoice.roomSplits[room.id];
    const weightTotal = Object.values(weights).reduce((n, weight) => n + weight, 0);
    return people.map(person => {
      const quota = times(times(room.exact, fraction(BigInt(invoice.amountCents) * total.d, total.n)), fraction(BigInt(weights[person.id]), BigInt(weightTotal)));
      return { id: person.id, roomId: room.id, name: person.name, quota, floor: Number(quota.n / quota.d), remainder: quota.n % quota.d };
    });
  });
  const ranked = [...quotas].sort((a, b) => { const delta = a.remainder * b.quota.d - b.remainder * a.quota.d; return delta > 0n ? -1 : delta < 0n ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
  const extra = new Set(ranked.slice(0, invoice.amountCents - quotas.reduce((n, quota) => n + quota.floor, 0)).map(quota => quota.id));
  const members = quotas.map(quota => ({ id: quota.id, name: quota.name, roomId: quota.roomId, amountCents: quota.floor + Number(extra.has(quota.id)) }));
  const residual = add(fraction(BigInt(invoice.amountCents), 100n), fraction(-total.n, total.d));
  return { amountCents: invoice.amountCents, sourceTotalExact: exactText(total), differenceExact: exactText(residual), differenceDisplay: display(residual),
    normalization: 'provider-invoice-proportional-v1', rounding: 'member-largest-remainder-v1', members,
    shares: Object.fromEntries(members.map(member => [member.id, member.amountCents])),
    rooms: rooms.map(room => ({ id: room.id, name: period.baseline.roster.find(person => person.roomId === room.id).roomName, sourceExact: exactText(room.exact), amountCents: members.filter(member => member.roomId === room.id).reduce((n, member) => n + member.amountCents, 0) })) };
}
function invoiceReview(period, invoice) {
  // These are every input consumed by calculateClaim: the complete current
  // monetary/count inputs, named roster, reviewed invoice/rules/weights and
  // source-blocking flags. Other baseline disclosures are not calculation
  // inputs. No actor, permission, command result or mutable object is cached.
  const key = JSON.stringify({ roster: period.baseline.roster, current: period.current, invoice,
    pendingSource: !!period.pendingSource, sourceMissing: !!period.sourceMissing });
  const cached = invoiceReviews.get(key);
  if (cached !== undefined) return JSON.parse(cached);
  let review;
  try { review = { calculation: calculateClaim(period, invoice), blocker: '' }; }
  catch (cause) { review = { calculation: null, blocker: cause.message }; }
  invoiceReviews.set(key, JSON.stringify(review));
  return review;
}
export function importedParties(state) {
  return [...new Map([...state.residents, ...state.importedPeriods.flatMap(period => period.baseline.roster)].map(person => [person.id, { id: person.id, name: person.name }])).values()];
}
export function importedSettlement(state) {
  const parties = importedParties(state);
  const result = summarizeSettlement({ members: parties.map(party => party.id), bills: state.importedClaims.map(claim => ({ id: claim.id, amountCents: claim.amountCents, shares: claim.shares })),
    billPayments: state.importedProviderPayments.filter(payment => payment.status === 'confirmed'),
    reimbursements: state.historicalReconciliations.filter(transfer => transfer.status === 'reconciled').map(transfer => ({ ...transfer, status: 'confirmed' })) });
  return { ...result, parties };
}
function editHistory(period, state, actor, type, details, why) { period.edits.push({ revision: state.revision + 1, actor, type, reason: reason(why), ...copy(details) }); }
function selectedInvoices(state, targets) {
  if (!Array.isArray(targets) || !targets.length || targets.length > 100 || new Set(targets.map(target => `${target?.periodId}/${target?.invoiceId}`)).size !== targets.length) fail('Choose distinct historical invoices');
  return targets.map(target => { const period = periodFor(state, target.periodId), invoice = invoiceFor(period, target.invoiceId); if (claimFor(state, invoice.id)) fail('Published historical invoice is locked'); return { period, invoice }; });
}
function reviewInvoice(state, actor, fields) {
  const period = periodFor(state, fields.periodId), chosen = fields.categories;
  if (!identifier(fields.invoiceId) || !Array.isArray(chosen) || !chosen.length || new Set(chosen).size !== chosen.length || chosen.some(category => !categories.includes(category)) || !positiveCents(fields.amountCents)) fail('Choose covered categories and a positive provider invoice total');
  if (state.bills.some(bill => bill.id === fields.invoiceId) || state.invoices.some(invoice => invoice.id === fields.invoiceId)
    || state.importedPeriods.some(other => categories.some(category => `${other.id}-${category}` === fields.invoiceId))
    || state.importedPeriods.some(other => other.id !== period.id && other.invoices.some(invoice => invoice.id === fields.invoiceId))) fail('Duplicate historical invoice identity');
  const locked = lockedCategories(state, period), existing = period.invoices.find(invoice => invoice.id === fields.invoiceId);
  if (claimFor(state, fields.invoiceId) || chosen.some(category => locked.has(category)) || existing?.categories.some(category => locked.has(category))) fail('Published historical invoice is locked');
  const changedGroups = period.invoices.filter(invoice => invoice.id === fields.invoiceId || invoice.categories.some(category => chosen.includes(category)));
  const correctsProvider = changedGroups.some(invoice => ['provider', 'owner'].includes(invoice.amountSource)
    && (invoice.id !== fields.invoiceId || invoice.amountCents !== fields.amountCents || !same([...invoice.categories].sort(), [...chosen].sort())));
  if (correctsProvider) reason(fields.reason);
  const before = copy(changedGroups);
  validateSplits(period, fields.roomSplits);
  const omitted = (existing?.categories || []).filter(category => !chosen.includes(category));
  for (const invoice of period.invoices.filter(invoice => invoice.id !== fields.invoiceId)) {
    const remaining = invoice.categories.filter(category => !chosen.includes(category));
    if (remaining.length !== invoice.categories.length) { invoice.categories = remaining; invoice.reviewed = false; invoice.amountSource = 'calculated'; invoice.amountCents = roundedCents(sum(remaining.map(category => chargeAmount(period.current.bills[category])))); }
  }
  period.invoices = period.invoices.filter(invoice => invoice.categories.length && invoice.id !== fields.invoiceId);
  for (const category of omitted) if (!period.invoices.some(invoice => invoice.categories.includes(category))) period.invoices.push(draftInvoice(period, [category], null, `${category}-${state.revision + 1}`));
  period.invoices.push({ id: fields.invoiceId, categories: [...chosen], amountCents: fields.amountCents, amountSource: 'owner', reviewed: true,
    reviewedMoneyFingerprint: moneyFingerprint(period, chosen), roomSplits: copy(fields.roomSplits) });
  if (correctsProvider || fields.reason?.trim()) editHistory(period, state, actor, 'reviewImportedInvoice', { before,
    after: copy(period.invoices.filter(invoice => invoice.id === fields.invoiceId || before.some(previous => previous.id === invoice.id))) }, fields.reason);
}
export const importedCommandTypes = ['importWorkbook', 'updateImportedCharge', 'correctImportedAttendance', 'reviewImportedInvoice', 'applyImportedRoomSplits', 'finalizeImportedInvoices', 'recordImportedPayment', 'recordHistoricalReconciliation', 'reverseHistoricalReconciliation', 'reverseImportedPayment', 'acceptImportedSourceUpdate', 'dismissImportedSourceUpdate'];

/** Mutates only execute's cloned state; any failure rolls back the entire command. */
export function applyImportedCommand(state, actor, command) {
  switch (command.type) {
    case 'importWorkbook': {
      const source = workbookImportPayload(command.source || command.dataset);
      if (source.householdId && source.householdId !== state.id) fail('Imported source belongs to another household dataset');
      if (state.importedSourceFingerprint === source.fingerprint) return false;
      for (const baseline of source.periods) {
        const period = state.importedPeriods.find(period => period.id === baseline.id);
        if (!period) state.importedPeriods.push(newPeriod(baseline));
        else {
          period.observedSourceFingerprint = baseline.fingerprint;
          const contents = sourceContentFingerprint(baseline);
          // Whole-file identity changes are observed without demanding another
          // money review for unchanged normalized inputs or an acknowledged copy.
          period.pendingSource = sourceContentFingerprint(period.baseline) === contents || period.dismissedSourceContentFingerprint === contents ? null : copy(baseline);
        }
      }
      for (const period of state.importedPeriods) period.sourceMissing = !source.periods.some(sourcePeriod => sourcePeriod.id === period.id);
      state.importedSourceFingerprint = source.fingerprint; return true;
    }
    case 'updateImportedCharge': {
      const period = periodFor(state, command.periodId), category = command.category;
      if (!categories.includes(category) || !object(command.patch) || !Object.keys(command.patch).length || Object.keys(command.patch).some(key => !['amount', 'multiplier', 'providerPeriod'].includes(key))) fail('Invalid imported charge edit');
      if (lockedCategories(state, period).has(category)) fail('Published historical charge is locked');
      const before = copy(period.current.bills[category]), next = { ...before, ...copy(command.patch) }; chargeAmount(next);
      if (next.providerPeriod !== undefined && next.providerPeriod !== null) {
        if (!object(next.providerPeriod)) fail('Invalid evidenced provider service period'); billDays(next.providerPeriod);
      }
      period.current.bills[category] = next;
      if (next.amount !== before.amount || next.multiplier !== before.multiplier) for (const invoice of period.invoices.filter(invoice => invoice.categories.includes(category))) invoice.reviewed = false;
      editHistory(period, state, actor, command.type, { category, before, after: next }, command.reason); return true;
    }
    case 'correctImportedAttendance': {
      const period = periodFor(state, command.periodId);
      if (state.importedClaims.some(claim => claim.periodId === period.id)) fail('Period attendance is locked after any historical invoice publishes');
      if (!object(command.counts) || !Object.keys(command.counts).length || Object.keys(command.counts).some(id => !Object.hasOwn(period.current.counts, id))) fail('Choose recorded counts for historical participants');
      const max = billDays({ start: period.baseline.periodStart, end: period.baseline.periodEnd });
      if (Object.values(command.counts).some(value => !Number.isInteger(value) || value < 0 || value > max)) fail('Recorded counts must fit the statement period');
      const before = copy(period.current.counts); Object.assign(period.current.counts, command.counts);
      editHistory(period, state, actor, command.type, { before, after: period.current.counts }, command.reason); return true;
    }
    case 'reviewImportedInvoice': reviewInvoice(state, actor, command); return true;
    case 'applyImportedRoomSplits': {
      for (const { period, invoice } of selectedInvoices(state, command.targets)) { validateSplits(period, command.roomSplits); invoice.roomSplits = copy(command.roomSplits); }
      return true;
    }
    case 'finalizeImportedInvoices': {
      for (const { period, invoice } of selectedInvoices(state, command.targets)) {
        const calculation = calculateClaim(period, invoice);
        state.importedClaims.push({ id: invoice.id, periodId: period.id, invoiceId: invoice.id, categories: [...invoice.categories], amountCents: calculation.amountCents, shares: copy(calculation.shares),
          finalizedBy: actor, finalizedRevision: state.revision + 1, snapshot: { version: 1, engineVersion: 'excel-room-max-v1', sourceFingerprint: period.baseline.fingerprint,
            statementPeriod: { start: period.baseline.periodStart, end: period.baseline.periodEnd }, roster: copy(period.baseline.roster), current: copy(period.current), invoice: copy(invoice), calculation } });
      }
      return true;
    }
    case 'recordImportedPayment': {
      if (['amount', 'amountCents', 'status', 'recordedBy'].some(key => Object.hasOwn(command, key))) fail('Historical provider payment uses the exact finalized total and acting recorder');
      const claim = claimFor(state, command.claimId); if (!claim) fail('Finalize the historical invoice before recording its provider payment');
      if (paymentFor(state, claim.id)) fail('A full historical provider payment is already recorded');
      if (!importedParties(state).some(party => party.id === command.payerId)) fail('Choose the actual historical payer'); date(command.paidOn);
      const id = command.id || `import-payment-${state.revision + 1}`;
      if (!identifier(id) || state.importedProviderPayments.some(payment => payment.id === id)) fail('Duplicate historical payment identity');
      state.importedProviderPayments.push({ id, billId: claim.id, payerId: command.payerId, amountCents: claim.amountCents, paidOn: command.paidOn,
        reference: reference(command.reference ?? ''), status: 'confirmed', recordedBy: actor, source: 'owner-recorded-history', history: [{ actor, revision: state.revision + 1, status: 'confirmed', reason: '' }] }); return true;
    }
    case 'recordHistoricalReconciliation': {
      if (command.currency !== undefined && command.currency !== 'SGD') fail('Only SGD historical reconciliations are supported');
      if (!identifier(command.id) || state.historicalReconciliations.some(transfer => transfer.id === command.id)) fail('Duplicate historical reconciliation');
      date(command.paidOn); const why = reason(command.reason), parties = importedParties(state).map(party => party.id);
      if (!parties.includes(command.fromId) || !parties.includes(command.toId) || command.fromId === command.toId) fail('Choose different historical sender and recipient');
      const allocations = command.allocations, obligations = importedSettlement(state).obligations;
      if (!Array.isArray(allocations) || !allocations.length || allocations.length > 100 || new Set(allocations.map(row => row.billId)).size !== allocations.length) fail('Choose distinct imported invoice allocations');
      for (const row of allocations) {
        const obligation = obligations.find(item => item.billId === row.billId && item.fromId === command.fromId && item.toId === command.toId);
        if (!claimFor(state, row.billId) || !obligation || !positiveCents(row.amountCents) || row.amountCents > obligation.remainingCents) fail('Historical allocation exceeds the remaining imported obligation');
      }
      const amountCents = allocations.reduce((n, row) => n + row.amountCents, 0); if (!positiveCents(amountCents)) fail('Invalid reconciliation total');
      if (command.amountCents !== undefined && command.amountCents !== amountCents) fail('Historical reconciliation allocations must match the transfer total');
      state.historicalReconciliations.push({ id: command.id, fromId: command.fromId, toId: command.toId, amountCents, paidOn: command.paidOn,
        allocations: copy(allocations), reason: why, reference: reference(command.reference ?? ''), source: 'owner-reconciled', status: 'reconciled', recordedBy: actor,
        history: [{ actor, revision: state.revision + 1, status: 'reconciled', reason: why }] }); importedSettlement(state); return true;
    }
    case 'reverseHistoricalReconciliation': {
      const transfer = state.historicalReconciliations.find(row => row.id === (command.id || command.reimbursementId));
      if (!transfer || transfer.status !== 'reconciled') fail('Choose a reconciled historical transfer'); const why = reason(command.reason);
      transfer.status = 'reversed'; transfer.history.push({ actor, revision: state.revision + 1, status: 'reversed', reason: why }); return true;
    }
    case 'reverseImportedPayment': {
      const payment = state.importedProviderPayments.find(row => row.id === command.paymentId);
      if (!payment || payment.status !== 'confirmed') fail('Choose a recorded historical provider payment');
      if (state.historicalReconciliations.some(transfer => transfer.status === 'reconciled' && transfer.allocations.some(row => row.billId === payment.billId))) fail('Reverse affected historical reconciliations before correcting the provider payment');
      const why = reason(command.reason); payment.status = 'reversed'; payment.history.push({ actor, revision: state.revision + 1, status: 'reversed', reason: why }); return true;
    }
    case 'acceptImportedSourceUpdate': {
      const period = periodFor(state, command.periodId); if (!period.pendingSource) fail('No source update to review');
      if (state.importedClaims.some(claim => claim.periodId === period.id)) fail('Published period source is locked; retain the source difference for review');
      if (typeof command.keepEdits !== 'boolean') fail('Choose whether to retain local edits'); const before = copy(period.baseline), next = newPeriod(period.pendingSource);
      if (command.keepEdits) {
        if (!same(period.baseline.roster, next.baseline.roster)) fail('Historical roster changed; review the replacement without merging local edits');
        for (const category of categories) for (const key of ['amount', 'multiplier', 'providerPeriod']) if (!same(period.current.bills[category][key] ?? null, period.baseline.bills[category][key] ?? null)) next.current.bills[category][key] = copy(period.current.bills[category][key] ?? null);
        for (const id of Object.keys(period.current.counts)) if (period.current.counts[id] !== period.baseline.counts[id]) next.current.counts[id] = period.current.counts[id];
        next.invoices = copy(period.invoices); for (const invoice of next.invoices) invoice.reviewed = false;
      }
      next.edits = copy(period.edits); editHistory(next, state, actor, command.type, { beforeFingerprint: before.fingerprint, afterFingerprint: next.baseline.fingerprint }, command.reason);
      state.importedPeriods.splice(state.importedPeriods.indexOf(period), 1, next); return true;
    }
    case 'dismissImportedSourceUpdate': {
      const period = periodFor(state, command.periodId);
      if (!period.pendingSource && !period.sourceMissing) fail('No source update to review');
      const candidate = period.pendingSource;
      editHistory(period, state, actor, command.type, { baselineFingerprint: period.baseline.fingerprint,
        candidateFingerprint: candidate?.fingerprint || null, observedSourceFingerprint: state.importedSourceFingerprint, sourceMissing: !!period.sourceMissing }, command.reason);
      if (candidate) {
        period.dismissedSourceFingerprint = candidate.fingerprint;
        period.dismissedSourceContentFingerprint = sourceContentFingerprint(candidate);
      }
      period.pendingSource = null; period.sourceMissing = false; return true;
    }
    default: fail('Unknown imported-history command');
  }
}

export function importedPeriodView(state, period, actor) {
  if (typeof period === 'string') period = periodFor(state, period);
  const caller = state.members.find(member => member.id === actor && member.active); if (!caller) fail('Forbidden: active household membership required');
  const owner = caller.role === 'owner', own = new Set(state.residents.filter(person => person.accountId === actor).map(person => person.id));
  const baseline = period.baseline, locked = lockedCategories(state, period); let result, error = '';
  try { result = calculatePeriod(periodInput(period)); } catch (cause) { error = cause.message; }
  const sourceTotal = sum(categories.map(category => chargeAmount(period.current.bills[category])));
  // Invoice control totals remain known even if attendance prevents room allocation.
  const reconciled = reconcileInvoices(result || { total: { exact: exactText(sourceTotal) },
    bills: Object.fromEntries(categories.map(category => [category, { exact: exactText(chargeAmount(period.current.bills[category])) }])) }, baseline.invoiceControls);
  const roomResults = result?.rooms || [...new Set(baseline.roster.map(person => person.roomId))].map(id => ({ id }));
  const invoices = period.invoices.map(invoice => {
    const claim = claimFor(state, invoice.id), payment = paymentFor(state, invoice.id); let calculation = claim?.snapshot.calculation || null, blocker = '';
    if (!claim) { const review = invoiceReview(period, invoice); calculation = review.calculation; blocker = review.blocker; }
    return { ...copy(invoice), ...(owner ? {} : { roomSplits: undefined }), status: claim ? 'finalized' : 'draft', claimId: claim?.id || null,
      blockers: blocker ? [blocker] : [], canFinalize: owner && !claim && !!calculation, calculation: copy(calculation),
      payment: !payment ? null : owner ? copy(payment) : { id: payment.id, billId: payment.billId, payerId: payment.payerId, amountCents: payment.amountCents, paidOn: payment.paidOn, status: payment.status } };
  });
  return { id: period.id, label: baseline.label, periodLabel: baseline.periodLabel || `${baseline.periodStart} – ${baseline.periodEnd}`, sheet: baseline.sheet, periodStart: baseline.periodStart, periodEnd: baseline.periodEnd,
    periodDays: billDays({ start: baseline.periodStart, end: baseline.periodEnd }), sourceFingerprint: baseline.fingerprint, sourceMissing: !!period.sourceMissing,
    pendingSource: !!period.pendingSource, sourceChanged: !!period.pendingSource || !!period.sourceMissing, attendanceLocked: state.importedClaims.some(claim => claim.periodId === period.id),
    roster: baseline.roster.map(person => ({ ...copy(person), ...(owner || own.has(person.id) ? { days: period.current.counts[person.id] } : {}) })),
    bills: categories.map(category => { const bill = period.current.bills[category], value = chargeAmount(bill); return { id: `${period.id}-${category}`, category, ...copy(bill), locked: locked.has(category), amountExact: exactText(value), amountValue: Number(value.n) / Number(value.d), amountDisplay: display(value) }; }),
    rooms: roomResults.map(room => ({ id: room.id, name: baseline.roster.find(person => person.roomId === room.id).roomName,
      residentIds: baseline.roster.filter(person => person.roomId === room.id).map(person => person.id), totalDisplay: room.total?.display ?? null, totalValue: room.total?.value ?? null, totalExact: room.total?.exact ?? null,
      categoryDisplays: Object.fromEntries(categories.map(category => [category, room[category]?.display ?? null])), categoryValues: Object.fromEntries(categories.map(category => [category, room[category]?.value ?? null])), categoryExact: Object.fromEntries(categories.map(category => [category, room[category]?.exact ?? null])) })),
    totalDisplay: reconciled?.total.display || display(sourceTotal), totalValue: reconciled?.total.value ?? Number(sourceTotal.n) / Number(sourceTotal.d), totalExact: reconciled?.total.exact || exactText(sourceTotal),
    allocatedTotalDisplay: result?.total.display || null, allocatedTotalValue: result?.total.value ?? null, allocatedTotalExact: result?.total.exact || null,
    proposedInvoiceTotalCents: invoices.reduce((n, invoice) => n + invoice.amountCents, 0),
    invoices, error: owner ? error : error ? 'Historical allocation needs owner review' : '', reconciliation: reconciled ? { ...reconciled, totalDisplay: reconciled.total.display, totalValue: reconciled.total.value, totalExact: reconciled.total.exact } : null,
    ...(owner ? { original: copy(baseline.original), warnings: copy(baseline.warnings), changes: copy(baseline.changes), edits: copy(period.edits),
      canAcceptSource: !state.importedClaims.some(claim => claim.periodId === period.id),
      sourceUpdate: !period.pendingSource ? null : { fingerprint: period.pendingSource.fingerprint, periodLabel: period.pendingSource.periodLabel || period.pendingSource.label,
        periodStart: period.pendingSource.periodStart, periodEnd: period.pendingSource.periodEnd, roster: copy(period.pendingSource.roster), bills: copy(period.pendingSource.bills),
        counts: copy(period.pendingSource.counts), invoiceControls: copy(period.pendingSource.invoiceControls), warnings: copy(period.pendingSource.warnings), changes: copy(period.pendingSource.changes),
        canKeepEdits: same(baseline.roster, period.pendingSource.roster) } } : {}) };
}

export function validateImportedState(state) {
  for (const key of ['importedPeriods', 'importedClaims', 'importedProviderPayments', 'historicalReconciliations']) {
    if (!Array.isArray(state[key]) || state[key].length > 1000 || state[key].some(row => !object(row) || !identifier(row.id)) || new Set(state[key].map(row => row.id)).size !== state[key].length) fail('Invalid saved imported records');
  }
  if (typeof state.importedSourceFingerprint !== 'string') fail('Invalid imported source marker');
  const invoiceIds = new Set(), actorIds = new Set(state.members.map(member => member.id));
  for (const period of state.importedPeriods) {
    validateSource(period.baseline); if (period.id !== period.baseline.id || !object(period.current) || !object(period.current.bills) || !object(period.current.counts) || !Array.isArray(period.invoices) || !Array.isArray(period.edits)) fail('Invalid saved imported period');
    // Current edits have no persisted source fingerprint. Validate every input
    // without generating a checksum solely to compare it with itself. Saved
    // baseline and pending-source fingerprints are still verified above/below.
    validateSource({ ...period.baseline, bills: period.current.bills, counts: period.current.counts }, false);
    if (categories.some(category => state.bills.some(bill => bill.id === `${period.id}-${category}`) || state.invoices.some(invoice => invoice.id === `${period.id}-${category}`))) fail('Historical charge identity conflicts with an operational bill');
    if (period.pendingSource) { validateSource(period.pendingSource); if (period.pendingSource.id !== period.id) fail('Pending historical source identity changed'); }
    for (const key of ['observedSourceFingerprint', 'dismissedSourceFingerprint', 'dismissedSourceContentFingerprint']) {
      if (period[key] !== undefined && !/^import-v1-[a-f0-9]{16}$/.test(period[key])) fail('Invalid historical source observation');
    }
    const used = new Set();
    for (const invoice of period.invoices) {
      if (!identifier(invoice.id) || invoiceIds.has(invoice.id) || state.bills.some(bill => bill.id === invoice.id) || state.invoices.some(row => row.id === invoice.id)
        || !Array.isArray(invoice.categories) || !invoice.categories.length || invoice.categories.some(category => !categories.includes(category) || used.has(category))
        || !Number.isSafeInteger(invoice.amountCents) || Math.abs(invoice.amountCents) > 100000000 || !['provider', 'calculated', 'owner'].includes(invoice.amountSource) || typeof invoice.reviewed !== 'boolean'
        || typeof invoice.reviewedMoneyFingerprint !== 'string') fail('Invalid saved historical invoice');
      invoice.categories.forEach(category => used.add(category)); invoiceIds.add(invoice.id); validateSplits(period, invoice.roomSplits, { requireAll: false });
    }
    if (used.size !== categories.length) fail('Every imported category must belong to one invoice');
    if (period.edits.some(event => !object(event) || !actorIds.has(event.actor) || !revision(event.revision, state) || !event.reason?.trim())) fail('Invalid historical edit history');
  }
  for (const claim of state.importedClaims) {
    const period = periodFor(state, claim.periodId), invoice = invoiceFor(period, claim.invoiceId);
    if (claim.id !== invoice.id || !same(claim.categories, invoice.categories) || !actorIds.has(claim.finalizedBy) || !revision(claim.finalizedRevision, state) || claim.snapshot?.version !== 1
      || claim.snapshot.engineVersion !== 'excel-room-max-v1' || claim.snapshot.sourceFingerprint !== period.baseline.fingerprint
      || !same(claim.snapshot.statementPeriod, { start: period.baseline.periodStart, end: period.baseline.periodEnd })
      || !same(claim.snapshot.roster, period.baseline.roster) || !same(claim.snapshot.invoice, invoice)
      || !same(claim.snapshot.current?.counts, period.current.counts)
      || claim.categories.some(category => !same(claim.snapshot.current?.bills?.[category], period.current.bills[category]))) fail('Invalid historical charge snapshot');
    const snapshotPeriod = { baseline: { roster: claim.snapshot.roster }, current: claim.snapshot.current };
    const calculated = calculateClaim(snapshotPeriod, claim.snapshot.invoice);
    if (claim.amountCents !== calculated.amountCents || !same(claim.shares, calculated.shares) || !same(claim.snapshot.calculation, calculated)) fail('Historical snapshot does not reconcile');
  }
  const parties = new Set(importedParties(state).map(party => party.id)), paid = new Set();
  for (const payment of state.importedProviderPayments) {
    const claim = claimFor(state, payment.billId);
    if (!claim || !parties.has(payment.payerId) || payment.amountCents !== claim.amountCents || !actorIds.has(payment.recordedBy) || !['confirmed', 'reversed'].includes(payment.status) || payment.source !== 'owner-recorded-history') fail('Invalid historical provider payment');
    date(payment.paidOn); reference(payment.reference);
    if (payment.status === 'confirmed') { if (paid.has(payment.billId)) fail('Duplicate full historical payment'); paid.add(payment.billId); }
    validateEvents(payment, actorIds, state);
  }
  for (const transfer of state.historicalReconciliations) {
    if (!parties.has(transfer.fromId) || !parties.has(transfer.toId) || transfer.fromId === transfer.toId || !actorIds.has(transfer.recordedBy)
      || transfer.source !== 'owner-reconciled' || !['reconciled', 'reversed'].includes(transfer.status) || !Array.isArray(transfer.allocations) || !transfer.allocations.length
      || new Set(transfer.allocations.map(row => row.billId)).size !== transfer.allocations.length || transfer.allocations.some(row => !claimFor(state, row.billId) || !positiveCents(row.amountCents))
      || !positiveCents(transfer.amountCents) || transfer.amountCents !== transfer.allocations.reduce((n, row) => n + row.amountCents, 0)) fail('Invalid historical reconciliation');
    date(transfer.paidOn); reason(transfer.reason); reference(transfer.reference); validateEvents(transfer, actorIds, state);
  }
  importedSettlement(state); return state;
}
function validateEvents(row, actors, state) {
  const initial = row.source === 'owner-reconciled' ? 'reconciled' : 'confirmed';
  if (!Array.isArray(row.history) || row.history.length !== (row.status === 'reversed' ? 2 : 1) || row.history[0]?.status !== initial
    || row.history[0]?.actor !== row.recordedBy || row.history.at(-1).status !== row.status
    || row.history.some((event, index) => !object(event) || !actors.has(event.actor) || !revision(event.revision, state)
      || event.status !== (index === 0 ? initial : 'reversed') || typeof event.reason !== 'string' || event.reason.length > 200
      || event.status !== 'confirmed' && !event.reason.trim() || index > 0 && event.revision <= row.history[index - 1].revision)) fail('Invalid historical payment history');
}
