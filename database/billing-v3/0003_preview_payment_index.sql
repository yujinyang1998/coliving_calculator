-- Additive preview optimization. Apply explicitly after 0002_read_indexes.sql.
-- No record, snapshot, revision or financial constraint changes.
CREATE INDEX IF NOT EXISTS bv3_payments_preview_cash ON bv3_payments(household_id,kind,status,id);
