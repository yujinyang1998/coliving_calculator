-- Additive read optimization. Apply explicitly after 0001_model.sql.
-- Existing records, snapshots, revisions and financial constraints are unchanged.
CREATE INDEX IF NOT EXISTS bv3_invoices_period ON bv3_invoices(household_id,period_id,ordinal);
CREATE INDEX IF NOT EXISTS bv3_attendance_dates ON bv3_attendance(household_id,mode,date);
CREATE INDEX IF NOT EXISTS bv3_payments_bill ON bv3_payments(household_id,bill_id);
CREATE INDEX IF NOT EXISTS bv3_payments_invoice ON bv3_payments(household_id,invoice_id);
