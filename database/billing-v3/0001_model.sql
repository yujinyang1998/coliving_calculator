-- Isolated billing-v3 schema. Installation and activation are explicit operator actions.
-- Thirteen active tables; no existing application table is modified.
CREATE TABLE bv3_households (
  id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  primary_owner_id TEXT,
  name TEXT,
  currency TEXT NOT NULL,
  writes_paused INTEGER NOT NULL,
  room_names TEXT CHECK(room_names IS NULL OR json_valid(room_names)),
  policies TEXT CHECK(policies IS NULL OR json_valid(policies)),
  entry_presets TEXT CHECK(entry_presets IS NULL OR json_valid(entry_presets)),
  checklist_template TEXT CHECK(checklist_template IS NULL OR json_valid(checklist_template)),
  source_fingerprint TEXT,
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  updated_at TEXT,
  PRIMARY KEY (id),
  CHECK(currency='SGD'),
  CHECK(revision>=0),
  CHECK(writes_paused IN (0,1))
);

CREATE TABLE bv3_members (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  active INTEGER NOT NULL,
  current INTEGER NOT NULL,
  room_id TEXT,
  tenancy_start TEXT,
  tenancy_end TEXT,
  legacy_actor_id TEXT,
  legacy_resident_id TEXT,
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  PRIMARY KEY (household_id,id),
  CHECK(active IN (0,1)),
  CHECK(current IN (0,1)),
  CHECK(role IN ('owner','resident','historical'))
);

CREATE TABLE bv3_attendance (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  date TEXT,
  present INTEGER,
  start TEXT,
  end TEXT,
  days INTEGER,
  period_id TEXT,
  source_bill_id TEXT,
  status TEXT NOT NULL,
  confirmed_by TEXT,
  changed_by TEXT,
  revision INTEGER,
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  PRIMARY KEY (household_id,id),
  FOREIGN KEY (household_id, member_id) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, period_id) REFERENCES bv3_billing_periods(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, source_bill_id) REFERENCES bv3_bills(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, confirmed_by) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, changed_by) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK(mode IN ('calendar','count')),
  CHECK((mode='calendar' AND date IS NOT NULL AND present IN (0,1) AND days IS NULL) OR (mode='count' AND date IS NULL AND present IS NULL AND days>=0 AND ((period_id IS NOT NULL AND source_bill_id IS NULL) OR (period_id IS NULL AND source_bill_id IS NOT NULL))))
);

CREATE TABLE bv3_billing_periods (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  label TEXT,
  month TEXT,
  start TEXT,
  end TEXT,
  sort_order INTEGER NOT NULL,
  status TEXT NOT NULL,
  checklist TEXT CHECK(checklist IS NULL OR json_valid(checklist)),
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  PRIMARY KEY (household_id,id)
);

CREATE TABLE bv3_invoices (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  period_id TEXT,
  kind TEXT NOT NULL,
  billing_month TEXT,
  amount_cents INTEGER,
  amount_source TEXT,
  reviewed INTEGER,
  reviewed_fingerprint TEXT,
  room_splits TEXT CHECK(room_splits IS NULL OR json_valid(room_splits)),
  entry_preset_id TEXT,
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  PRIMARY KEY (household_id,id),
  FOREIGN KEY (household_id, period_id) REFERENCES bv3_billing_periods(household_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE bv3_bills (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  period_id TEXT,
  invoice_id TEXT,
  position INTEGER,
  category TEXT NOT NULL,
  amount TEXT,
  multiplier TEXT,
  tax_basis TEXT,
  amount_cents INTEGER,
  start TEXT,
  end TEXT,
  participant_ids TEXT CHECK(participant_ids IS NULL OR json_valid(participant_ids)),
  method TEXT,
  room_splits TEXT CHECK(room_splits IS NULL OR json_valid(room_splits)),
  status TEXT NOT NULL,
  attendance_mode TEXT,
  source_kind TEXT NOT NULL,
  snapshot TEXT CHECK(snapshot IS NULL OR json_valid(snapshot)),
  created_by TEXT,
  last_edited_by TEXT,
  entry_preset_row_id TEXT,
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  PRIMARY KEY (household_id,id),
  FOREIGN KEY (household_id, period_id) REFERENCES bv3_billing_periods(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, invoice_id) REFERENCES bv3_invoices(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, created_by) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, last_edited_by) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE bv3_settlements (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  supersedes_id TEXT,
  corrects_id TEXT,
  bill_ids TEXT CHECK(bill_ids IS NULL OR json_valid(bill_ids)),
  period_ids TEXT CHECK(period_ids IS NULL OR json_valid(period_ids)),
  snapshot TEXT CHECK(snapshot IS NULL OR json_valid(snapshot)),
  revision INTEGER,
  status TEXT NOT NULL,
  kind TEXT,
  created_by TEXT,
  published_at TEXT,
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  PRIMARY KEY (household_id,id),
  FOREIGN KEY (household_id, supersedes_id) REFERENCES bv3_settlements(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, corrects_id) REFERENCES bv3_settlements(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, created_by) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE bv3_obligations (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  root_id TEXT,
  settlement_id TEXT NOT NULL,
  bill_id TEXT,
  invoice_id TEXT,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  original_charge_cents INTEGER,
  corrected_charge_cents INTEGER,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  created_revision INTEGER,
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  PRIMARY KEY (household_id,id),
  FOREIGN KEY (household_id, root_id) REFERENCES bv3_obligations(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, settlement_id) REFERENCES bv3_settlements(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, bill_id) REFERENCES bv3_bills(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, invoice_id) REFERENCES bv3_invoices(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, from_id) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, to_id) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK(from_id<>to_id),
  CHECK(amount_cents>=0),
  CHECK(original_charge_cents IS NULL OR original_charge_cents>=0),
  CHECK(corrected_charge_cents IS NULL OR corrected_charge_cents>=0)
);

CREATE TABLE bv3_payments (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  source_kind TEXT,
  legacy_id TEXT,
  status TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_id TEXT,
  bill_id TEXT,
  invoice_id TEXT,
  amount_cents INTEGER NOT NULL,
  paid_on TEXT,
  recorded_by TEXT,
  reference TEXT,
  reason TEXT,
  created_revision INTEGER,
  history TEXT CHECK(history IS NULL OR json_valid(history)),
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  PRIMARY KEY (household_id,id),
  FOREIGN KEY (household_id, from_id) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, to_id) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, bill_id) REFERENCES bv3_bills(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, invoice_id) REFERENCES bv3_invoices(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, recorded_by) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK(kind IN ('provider','repayment','owner-reconciled')),
  CHECK(amount_cents>=0),
  CHECK((kind='provider' AND to_id IS NULL AND ((bill_id IS NOT NULL AND invoice_id IS NULL) OR (bill_id IS NULL AND invoice_id IS NOT NULL)) AND status IN ('confirmed','reversed')) OR (kind IN ('repayment','owner-reconciled') AND to_id IS NOT NULL AND to_id<>from_id AND bill_id IS NULL AND invoice_id IS NULL AND amount_cents>0 AND status IN ('pending','confirmed','cancelled','rejected','reversed')))
);

CREATE TABLE bv3_payment_allocations (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  payment_id TEXT NOT NULL,
  obligation_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  reviewed_charge_cents INTEGER,
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  PRIMARY KEY (household_id,id),
  FOREIGN KEY (household_id, payment_id) REFERENCES bv3_payments(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, obligation_id) REFERENCES bv3_obligations(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  CHECK(amount_cents>0),
  CHECK(reviewed_charge_cents IS NULL OR reviewed_charge_cents>=0)
);

CREATE TABLE bv3_login_identities (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  issuer TEXT,
  subject TEXT,
  email TEXT,
  active INTEGER NOT NULL,
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  PRIMARY KEY (household_id,id),
  FOREIGN KEY (household_id, member_id) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE bv3_notifications (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  type TEXT NOT NULL,
  target_settlement_id TEXT,
  target_attendance_id TEXT,
  target_payment_id TEXT,
  payload TEXT CHECK(payload IS NULL OR json_valid(payload)),
  status TEXT NOT NULL,
  dismissed_at TEXT,
  created_revision INTEGER,
  history TEXT CHECK(history IS NULL OR json_valid(history)),
  PRIMARY KEY (household_id,id),
  FOREIGN KEY (household_id, recipient_id) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, target_settlement_id) REFERENCES bv3_settlements(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, target_attendance_id) REFERENCES bv3_attendance(household_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (household_id, target_payment_id) REFERENCES bv3_payments(household_id, id) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE bv3_command_history (
  household_id TEXT NOT NULL REFERENCES bv3_households(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  command_id TEXT,
  actor_id TEXT,
  type TEXT,
  revision INTEGER,
  request_hash TEXT,
  request_json TEXT CHECK(request_json IS NULL OR json_valid(request_json)),
  result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
  occurred_at TEXT,
  before_json TEXT CHECK(before_json IS NULL OR json_valid(before_json)),
  after_json TEXT CHECK(after_json IS NULL OR json_valid(after_json)),
  reason TEXT,
  source_evidence TEXT CHECK(source_evidence IS NULL OR json_valid(source_evidence)),
  PRIMARY KEY (household_id,id),
  FOREIGN KEY (household_id, actor_id) REFERENCES bv3_members(household_id, id) DEFERRABLE INITIALLY DEFERRED
);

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
