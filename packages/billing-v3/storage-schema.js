/** Shared domain/storage contract for the isolated billing-v3 implementation.
 * JSON is configuration or immutable evidence, never the current money ledger.
 * These prefixed tables are NOT installed by the ordinary deployment command. */
const text = (options = {}) => ({ type: 'TEXT', ...options });
const integer = (options = {}) => ({ type: 'INTEGER', ...options });
const boolean = (options = {}) => ({ type: 'INTEGER', boolean: true, ...options });
const json = (options = {}) => ({ type: 'TEXT', json: true, ...options });
const id = text({ required: true });
const fields = value => ({ id, ...value });
export const MODEL_VERSION = 3;
export const MODEL_CONTRACT = Object.freeze({
  household: { table: 'bv3_households', fields: fields({ revision: integer({ required: true }), primaryOwnerId: text(), name: text(), currency: text({ required: true }), writesPaused: boolean({ required: true }), roomNames: json(), policies: json(), entryPresets: json(), checklistTemplate: json(), sourceFingerprint: text(), sourceEvidence: json(), updatedAt: text() }) },
  members: { table: 'bv3_members', fields: fields({ name: text({ required: true }), role: text({ required: true }), active: boolean({ required: true }), current: boolean({ required: true }), roomId: text(), tenancyStart: text(), tenancyEnd: text(), legacyActorId: text(), legacyResidentId: text(), sourceEvidence: json() }) },
  attendance: { table: 'bv3_attendance', fields: fields({ memberId: text({ required: true }), mode: text({ required: true }), date: text(), present: boolean(), start: text(), end: text(), days: integer(), periodId: text(), sourceBillId: text(), status: text({ required: true }), confirmedBy: text(), changedBy: text(), revision: integer(), sourceEvidence: json() }) },
  billingPeriods: { table: 'bv3_billing_periods', fields: fields({ label: text(), month: text(), start: text(), end: text(), order: integer({ required: true }), status: text({ required: true }), checklist: json(), sourceEvidence: json() }) },
  invoices: { table: 'bv3_invoices', fields: fields({ periodId: text(), kind: text({ required: true }), billingMonth: text(), amountCents: integer(), amountSource: text(), reviewed: boolean(), reviewedFingerprint: text(), roomSplits: json(), entryPresetId: text(), sourceEvidence: json() }) },
  bills: { table: 'bv3_bills', fields: fields({ periodId: text(), invoiceId: text(), position: integer(), category: text({ required: true }), amount: text(), multiplier: text(), taxBasis: text(), amountCents: integer(), start: text(), end: text(), participantIds: json(), method: text(), roomSplits: json(), status: text({ required: true }), attendanceMode: text(), sourceKind: text({ required: true }), snapshot: json(), createdBy: text(), lastEditedBy: text(), entryPresetRowId: text(), sourceEvidence: json() }) },
  settlements: { table: 'bv3_settlements', fields: fields({ version: integer({ required: true }), supersedesId: text(), correctsId: text(), billIds: json(), periodIds: json(), snapshot: json(), revision: integer(), status: text({ required: true }), kind: text(), createdBy: text(), publishedAt: text(), sourceEvidence: json() }) },
  obligations: { table: 'bv3_obligations', fields: fields({ rootId: text(), settlementId: text({ required: true }), billId: text(), invoiceId: text(), fromId: text({ required: true }), toId: text({ required: true }), amountCents: integer({ required: true }), originalChargeCents: integer(), correctedChargeCents: integer(), kind: text({ required: true }), status: text({ required: true }), createdRevision: integer(), sourceEvidence: json() }) },
  payments: { table: 'bv3_payments', fields: fields({ kind: text({ required: true }), sourceKind: text(), legacyId: text(), status: text({ required: true }), fromId: text({ required: true }), toId: text(), billId: text(), invoiceId: text(), amountCents: integer({ required: true }), paidOn: text(), recordedBy: text(), reference: text(), reason: text(), createdRevision: integer(), history: json(), sourceEvidence: json() }) },
  paymentAllocations: { table: 'bv3_payment_allocations', fields: fields({ paymentId: text({ required: true }), obligationId: text({ required: true }), amountCents: integer({ required: true }), reviewedChargeCents: integer(), sourceEvidence: json() }) },
  loginIdentities: { table: 'bv3_login_identities', fields: fields({ memberId: text({ required: true }), provider: text({ required: true }), issuer: text(), subject: text(), email: text(), active: boolean({ required: true }), sourceEvidence: json() }) },
  notifications: { table: 'bv3_notifications', fields: fields({ recipientId: text({ required: true }), type: text({ required: true }), targetSettlementId: text(), targetAttendanceId: text(), targetPaymentId: text(), payload: json(), status: text({ required: true }), dismissedAt: text(), createdRevision: integer(), history: json() }) },
  commandHistory: { table: 'bv3_command_history', fields: fields({ kind: text({ required: true }), commandId: text(), actorId: text(), type: text(), revision: integer(), requestHash: text(), requestJson: json(), resultJson: json(), occurredAt: text(), beforeJson: json(), afterJson: json(), reason: text(), sourceEvidence: json() }) },
});
export const COLLECTIONS = Object.freeze(Object.keys(MODEL_CONTRACT).filter(name => name !== 'household'));
export const columnName = name => name === 'order' ? 'sort_order' : name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
const fk = (field, target, extra = '') => `FOREIGN KEY (household_id, ${columnName(field)}) REFERENCES ${MODEL_CONTRACT[target].table}(household_id, id) ${extra}DEFERRABLE INITIALLY DEFERRED`;
const references = {
  attendance: [['memberId', 'members'], ['periodId', 'billingPeriods'], ['sourceBillId', 'bills'], ['confirmedBy', 'members'], ['changedBy', 'members']],
  invoices: [['periodId', 'billingPeriods']], bills: [['periodId', 'billingPeriods'], ['invoiceId', 'invoices'], ['createdBy', 'members'], ['lastEditedBy', 'members']],
  settlements: [['supersedesId', 'settlements'], ['correctsId', 'settlements'], ['createdBy', 'members']],
  obligations: [['rootId', 'obligations'], ['settlementId', 'settlements'], ['billId', 'bills'], ['invoiceId', 'invoices'], ['fromId', 'members'], ['toId', 'members']],
  payments: [['fromId', 'members'], ['toId', 'members'], ['billId', 'bills'], ['invoiceId', 'invoices'], ['recordedBy', 'members']],
  paymentAllocations: [['paymentId', 'payments'], ['obligationId', 'obligations']], loginIdentities: [['memberId', 'members']],
  notifications: [['recipientId', 'members'], ['targetSettlementId', 'settlements'], ['targetAttendanceId', 'attendance'], ['targetPaymentId', 'payments']], commandHistory: [['actorId', 'members']],
};
const checks = {
  household: ["currency='SGD'", 'revision>=0', 'writes_paused IN (0,1)'],
  members: ['active IN (0,1)', 'current IN (0,1)', "role IN ('owner','resident','historical')"],
  attendance: ["mode IN ('calendar','count')", "(mode='calendar' AND date IS NOT NULL AND present IN (0,1) AND days IS NULL) OR (mode='count' AND date IS NULL AND present IS NULL AND days>=0 AND ((period_id IS NOT NULL AND source_bill_id IS NULL) OR (period_id IS NULL AND source_bill_id IS NOT NULL)))"],
  obligations: ['from_id<>to_id', 'amount_cents>=0', 'original_charge_cents IS NULL OR original_charge_cents>=0', 'corrected_charge_cents IS NULL OR corrected_charge_cents>=0'],
  payments: ["kind IN ('provider','repayment','owner-reconciled')", 'amount_cents>=0', "(kind='provider' AND to_id IS NULL AND ((bill_id IS NOT NULL AND invoice_id IS NULL) OR (bill_id IS NULL AND invoice_id IS NOT NULL)) AND status IN ('confirmed','reversed')) OR (kind IN ('repayment','owner-reconciled') AND to_id IS NOT NULL AND to_id<>from_id AND bill_id IS NULL AND invoice_id IS NULL AND amount_cents>0 AND status IN ('pending','confirmed','cancelled','rejected','reversed'))"],
  paymentAllocations: ['amount_cents>0', 'reviewed_charge_cents IS NULL OR reviewed_charge_cents>=0'],
};

export function modelSchemaSQL() {
  const definitions = Object.entries(MODEL_CONTRACT).map(([name, spec]) => {
    const columns = Object.entries(spec.fields).map(([field, options]) => `${columnName(field)} ${options.type}${options.required ? ' NOT NULL' : ''}${options.json ? ` CHECK(${columnName(field)} IS NULL OR json_valid(${columnName(field)}))` : ''}`);
    if (name !== 'household') columns.unshift('household_id TEXT NOT NULL REFERENCES bv3_households(id)', 'ordinal INTEGER NOT NULL CHECK(ordinal>=0)');
    columns.push(name === 'household' ? 'PRIMARY KEY (id)' : 'PRIMARY KEY (household_id,id)');
    columns.push(...(references[name] || []).map(([field, parent]) => fk(field, parent)), ...(checks[name] || []).map(check => `CHECK(${check})`));
    return `CREATE TABLE ${spec.table} (\n  ${columns.join(',\n  ')}\n);`;
  });
  return `-- Isolated billing-v3 schema. Installation and activation are explicit operator actions.\n-- Thirteen active tables; no existing application table is modified.\n${definitions.join('\n\n')}\n
CREATE UNIQUE INDEX bv3_bill_invoice_position ON bv3_bills(household_id,invoice_id,position) WHERE invoice_id IS NOT NULL;
CREATE INDEX bv3_bills_period ON bv3_bills(household_id,period_id,ordinal);
CREATE INDEX bv3_attendance_calendar ON bv3_attendance(household_id,member_id,date);
CREATE UNIQUE INDEX bv3_attendance_day ON bv3_attendance(household_id,member_id,date,COALESCE(source_bill_id,'')) WHERE mode='calendar';
CREATE INDEX bv3_attendance_period ON bv3_attendance(household_id,period_id,member_id);
CREATE INDEX bv3_attendance_bill ON bv3_attendance(household_id,source_bill_id,member_id);
CREATE UNIQUE INDEX bv3_provider_bill_once ON bv3_payments(household_id,bill_id) WHERE kind='provider' AND status='confirmed';
CREATE UNIQUE INDEX bv3_provider_invoice_once ON bv3_payments(household_id,invoice_id) WHERE kind='provider' AND status='confirmed';
CREATE UNIQUE INDEX bv3_payment_legacy_alias ON bv3_payments(household_id,source_kind,legacy_id) WHERE legacy_id IS NOT NULL;
CREATE INDEX bv3_payments_parties ON bv3_payments(household_id,from_id,to_id,status);
CREATE INDEX bv3_allocations_payment ON bv3_payment_allocations(household_id,payment_id,ordinal);
CREATE INDEX bv3_allocations_obligation ON bv3_payment_allocations(household_id,obligation_id);
CREATE UNIQUE INDEX bv3_allocation_once ON bv3_payment_allocations(household_id,payment_id,obligation_id);
CREATE INDEX bv3_obligations_parties ON bv3_obligations(household_id,from_id,to_id,status);
CREATE INDEX bv3_obligations_root ON bv3_obligations(household_id,root_id);
CREATE UNIQUE INDEX bv3_login_subject ON bv3_login_identities(provider,issuer,subject) WHERE subject IS NOT NULL;
CREATE INDEX bv3_login_email ON bv3_login_identities(provider,issuer,email);
CREATE UNIQUE INDEX bv3_command_retry ON bv3_command_history(household_id,command_id) WHERE command_id IS NOT NULL;
CREATE INDEX bv3_notification_recipient ON bv3_notifications(household_id,recipient_id,status,ordinal);
CREATE TRIGGER bv3_allocation_transfer_only BEFORE INSERT ON bv3_payment_allocations
WHEN NOT EXISTS(SELECT 1 FROM bv3_payments p JOIN bv3_obligations o ON o.household_id=p.household_id WHERE p.household_id=NEW.household_id AND p.id=NEW.payment_id AND p.kind<>'provider' AND o.id=NEW.obligation_id AND p.from_id=o.from_id AND p.to_id=o.to_id)
BEGIN SELECT RAISE(ABORT,'INVALID_PAYMENT_ALLOCATION'); END;
CREATE TRIGGER bv3_allocation_immutable BEFORE UPDATE ON bv3_payment_allocations
BEGIN SELECT RAISE(ABORT,'PAYMENT_ALLOCATION_IMMUTABLE'); END;
CREATE TRIGGER bv3_allocation_retained BEFORE DELETE ON bv3_payment_allocations
BEGIN SELECT RAISE(ABORT,'PAYMENT_ALLOCATION_IMMUTABLE'); END;
CREATE TRIGGER bv3_settlement_snapshot_immutable BEFORE UPDATE ON bv3_settlements
WHEN NEW.snapshot IS NOT OLD.snapshot OR NEW.version IS NOT OLD.version OR NEW.bill_ids IS NOT OLD.bill_ids OR NEW.period_ids IS NOT OLD.period_ids OR NEW.supersedes_id IS NOT OLD.supersedes_id OR NEW.corrects_id IS NOT OLD.corrects_id
BEGIN SELECT RAISE(ABORT,'SETTLEMENT_SNAPSHOT_IMMUTABLE'); END;
CREATE TRIGGER bv3_settlement_retained BEFORE DELETE ON bv3_settlements
BEGIN SELECT RAISE(ABORT,'SETTLEMENT_SNAPSHOT_IMMUTABLE'); END;
CREATE TRIGGER bv3_payment_identity_immutable BEFORE UPDATE ON bv3_payments
WHEN NEW.household_id IS NOT OLD.household_id OR NEW.id IS NOT OLD.id OR NEW.kind IS NOT OLD.kind OR NEW.source_kind IS NOT OLD.source_kind OR NEW.legacy_id IS NOT OLD.legacy_id OR NEW.from_id IS NOT OLD.from_id OR NEW.to_id IS NOT OLD.to_id OR NEW.bill_id IS NOT OLD.bill_id OR NEW.invoice_id IS NOT OLD.invoice_id OR NEW.amount_cents IS NOT OLD.amount_cents OR NEW.paid_on IS NOT OLD.paid_on OR NEW.recorded_by IS NOT OLD.recorded_by
BEGIN SELECT RAISE(ABORT,'PAYMENT_IDENTITY_IMMUTABLE'); END;
CREATE TRIGGER bv3_payment_history_retained BEFORE UPDATE ON bv3_payments
WHEN COALESCE(json_array_length(NEW.history),0)<COALESCE(json_array_length(OLD.history),0) OR EXISTS(SELECT 1 FROM json_each(OLD.history) old_event WHERE json_extract(NEW.history,'$['||old_event.key||']') IS NOT old_event.value)
BEGIN SELECT RAISE(ABORT,'PAYMENT_HISTORY_IMMUTABLE'); END;
CREATE TRIGGER bv3_payment_retained BEFORE DELETE ON bv3_payments
BEGIN SELECT RAISE(ABORT,'PAYMENT_HISTORY_IMMUTABLE'); END;
CREATE TRIGGER bv3_command_receipt_immutable BEFORE UPDATE ON bv3_command_history
BEGIN SELECT RAISE(ABORT,'COMMAND_HISTORY_IMMUTABLE'); END;
CREATE TRIGGER bv3_command_receipt_retained BEFORE DELETE ON bv3_command_history
BEGIN SELECT RAISE(ABORT,'COMMAND_HISTORY_IMMUTABLE'); END;
`;
}

export function emptyModel(household) {
  return { modelVersion: MODEL_VERSION, household, ...Object.fromEntries(COLLECTIONS.map(name => [name, []])) };
}
export function encodeRecord(collection, record, householdId, ordinal = 0) {
  const spec = MODEL_CONTRACT[collection]; if (!spec) throw new Error('Unknown model collection');
  for (const key of Object.keys(record)) if (!Object.hasOwn(spec.fields, key)) throw new Error(`Unsupported ${collection} field: ${key}`);
  const row = collection === 'household' ? {} : { household_id: householdId, ordinal };
  for (const [name, options] of Object.entries(spec.fields)) {
    const value = record[name];
    if (value == null) { if (options.required) throw new Error(`Missing ${collection}.${name}`); row[columnName(name)] = null; }
    else if (options.json) row[columnName(name)] = JSON.stringify(value);
    else if (options.boolean) { if (typeof value !== 'boolean') throw new Error(`Invalid ${collection}.${name}`); row[columnName(name)] = Number(value); }
    else if (options.type === 'INTEGER') { if (!Number.isSafeInteger(value)) throw new Error(`Invalid ${collection}.${name}`); row[columnName(name)] = value; }
    else { if (typeof value !== 'string') throw new Error(`Invalid ${collection}.${name}`); row[columnName(name)] = value; }
  }
  return row;
}
export function decodeRecord(collection, row) {
  const result = {};
  for (const [name, options] of Object.entries(MODEL_CONTRACT[collection].fields)) {
    const value = row[columnName(name)];
    if (value == null) continue;
    result[name] = options.json ? JSON.parse(value) : options.boolean ? value === 1 : value;
  }
  return result;
}
