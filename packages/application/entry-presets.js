/** Entry conveniences are snapshots of saved input, never charge or payment records. */
const clone = value => JSON.parse(JSON.stringify(value));
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = value => typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
const fail = message => { throw new Error(message); };
const reusableFields = ['category', 'amount', 'taxBasis', 'start', 'end', 'participantIds'];
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (record(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}

function sourceInvoice(state, invoiceId) {
  const invoice = state.invoices.find(row => row.id === invoiceId);
  if (invoice) return invoice;
  if (state.bills.some(bill => bill.id === invoiceId) && !state.invoices.some(row => row.billIds.includes(invoiceId))) return { id: invoiceId, billIds: [invoiceId] };
  fail('Unknown repeat source invoice');
}

export function invoiceEntryPreset(state, invoiceId) {
  const invoice = sourceInvoice(state, invoiceId);
  return (state.entryPresets || []).find(preset => preset.id === invoice.entryPresetId || preset.sourceInvoiceId === invoiceId) || null;
}

/** Works with saved state and the owner's read model. Excludes attendance and ledgers.
 * A frozen source fingerprint survives a reviewed revision refresh only if the
 * settings, roster and saved repeat choices used to prepare the draft still agree. */
export function invoiceEntryFingerprint(state, invoiceId) {
  const invoice = sourceInvoice(state, invoiceId);
  const bills = invoice.billIds.map(id => {
    const bill = state.bills.find(row => row.id === id);
    return Object.fromEntries(['id', 'billingMonth', 'category', 'amount', 'taxBasis', 'start', 'end', 'participantIds'].map(key => [key, bill[key]]));
  });
  return JSON.stringify(stable({ invoice: { id: invoice.id, billIds: invoice.billIds, entryPresetId: invoice.entryPresetId || null,
    entryPresetRowIds: invoice.entryPresetRowIds || [] }, bills, preset: invoiceEntryPreset(state, invoiceId),
    residents: state.residents.map(({ id, name, roomId, accountId }) => ({ id, name, roomId, accountId })).sort((a, b) => a.id.localeCompare(b.id)) }));
}

/** A correction to the latest saved charge also corrects the reusable input.
 * Editing an older invoice must not roll the family's more recent choices back. */
export function refreshBillEntryPreset(state, bill) {
  for (const preset of state.entryPresets) {
    const row = preset.rows.find(row => row.sourceBillId === bill.id);
    if (row) for (const key of reusableFields) row[key] = clone(bill[key]);
  }
}

/** Add/update a preset on the same cloned state as invoice creation. Amounts and
 * reusable settings are derived from validated charges, not arbitrary metadata. */
export function saveInvoiceEntryPreset(state, invoice, input) {
  if (input === undefined) return;
  if (!record(input) || !identifier(input.id) || !Array.isArray(input.rows) || input.rows.length !== invoice.billIds.length
    || input.rows.some(row => !record(row) || !identifier(row.id) || !identifier(row.billId) || typeof row.fixedAmount !== 'boolean' || row.sourceBillId !== undefined && !identifier(row.sourceBillId))
    || new Set(input.rows.map(row => row.id)).size !== input.rows.length
    || input.rows.some((row, index) => row.billId !== invoice.billIds[index])) fail('Invalid invoice repeat settings');
  const existing = state.entryPresets.find(preset => preset.id === input.id);
  let source;
  if (input.sourceInvoiceId !== undefined) {
    if (!identifier(input.sourceInvoiceId) || input.sourceInvoiceId === invoice.id) fail('Invalid repeat source invoice');
    source = sourceInvoice(state, input.sourceInvoiceId);
    if (typeof input.sourceFingerprint !== 'string' || input.sourceFingerprint !== invoiceEntryFingerprint(state, source.id)) fail('Repeat source changed; review the source invoice and prepare the repeated draft again');
    const linked = invoiceEntryPreset(state, source.id);
    if (linked && linked.id !== input.id || existing && linked?.id !== existing.id) fail('Repeat settings belong to a different invoice');
  } else if (existing || input.sourceFingerprint !== undefined) fail('Choose the source invoice before updating repeat settings');
  const foreignRowIds = new Set(state.entryPresets.filter(preset => preset.id !== input.id).flatMap(preset => preset.rows.map(row => row.id)));
  if (input.rows.some(row => foreignRowIds.has(row.id))) fail('Repeat row identity belongs to a different preset');
  if (input.rows.some(row => row.sourceBillId !== undefined && !source?.billIds.includes(row.sourceBillId))) fail('Unknown charge in repeat source');
  const preset = { version: 1, id: input.id, sourceInvoiceId: existing?.sourceInvoiceId || source?.id || invoice.id, lastInvoiceId: invoice.id,
    roster: state.residents.map(({ id, roomId }) => ({ id, roomId })),
    rows: input.rows.map((row, index) => {
      const bill = state.bills.find(bill => bill.id === row.billId);
      const previous = existing?.rows.find(saved => saved.id === row.id);
      const sourceIndex = source?.entryPresetRowIds?.indexOf(row.id) ?? -1;
      const originBillId = previous?.originBillId || row.sourceBillId || (sourceIndex >= 0 ? source.billIds[sourceIndex] : !existing && source?.billIds.length === input.rows.length ? source.billIds[index] : bill.id);
      return { id: row.id, originBillId, sourceBillId: bill.id, fixedAmount: row.fixedAmount,
        ...Object.fromEntries(reusableFields.map(key => [key, clone(bill[key])])) };
    }) };
  if (existing) state.entryPresets.splice(state.entryPresets.indexOf(existing), 1, preset);
  else state.entryPresets.push(preset);
  invoice.entryPresetId = preset.id;
  invoice.entryPresetRowIds = input.rows.map(row => row.id);
}
