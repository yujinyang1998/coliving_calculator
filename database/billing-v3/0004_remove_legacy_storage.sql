-- Forward-only cleanup after the exact v3 schema and current recovery proof pass.
-- The operator freezes and compares current v3 rows around this atomic migration.
-- Keep foreign keys enabled; remove dependents before their referenced parents.
-- An empty v3 namespace is not proof that legacy data was migrated. Only a
-- genuinely fresh database may skip the requirement for a paused v3 household.
SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM bv3_households WHERE writes_paused=0)
  AND (EXISTS(SELECT 1 FROM bv3_households WHERE writes_paused=1)
    OR NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name IN (
      'attendance_dates','audit_history','bill_charge_shares','bill_participants',
      'category_policies','command_receipts','entry_presets','historical_allocations',
      'household_details','household_members','identity_memberships','imported_claim_shares',
      'imported_counts','imported_invoice_categories','imported_provider_payments','imported_roster',
      'invoice_bills','manual_attendance','migration_receipts','normalization_migrations',
      'provider_payments','reimbursement_allocations','attendance_submissions',
      'historical_reconciliations','imported_categories','imported_claims','invoices',
      'reimbursements','bills','imported_invoices','residents','imported_periods',
      'households','schema_metadata')))
  THEN 1 ELSE json('PAUSE_MIGRATED_V3_BEFORE_CLEANUP') END AS checked;
DROP TABLE IF EXISTS attendance_dates;
DROP TABLE IF EXISTS audit_history;
DROP TABLE IF EXISTS bill_charge_shares;
DROP TABLE IF EXISTS bill_participants;
DROP TABLE IF EXISTS category_policies;
DROP TABLE IF EXISTS command_receipts;
DROP TABLE IF EXISTS entry_presets;
DROP TABLE IF EXISTS historical_allocations;
DROP TABLE IF EXISTS household_details;
DROP TABLE IF EXISTS household_members;
DROP TABLE IF EXISTS identity_memberships;
DROP TABLE IF EXISTS imported_claim_shares;
DROP TABLE IF EXISTS imported_counts;
DROP TABLE IF EXISTS imported_invoice_categories;
DROP TABLE IF EXISTS imported_provider_payments;
DROP TABLE IF EXISTS imported_roster;
DROP TABLE IF EXISTS invoice_bills;
DROP TABLE IF EXISTS manual_attendance;
DROP TABLE IF EXISTS migration_receipts;
DROP TABLE IF EXISTS normalization_migrations;
DROP TABLE IF EXISTS provider_payments;
DROP TABLE IF EXISTS reimbursement_allocations;
DROP TABLE IF EXISTS attendance_submissions;
DROP TABLE IF EXISTS historical_reconciliations;
DROP TABLE IF EXISTS imported_categories;
DROP TABLE IF EXISTS imported_claims;
DROP TABLE IF EXISTS invoices;
DROP TABLE IF EXISTS reimbursements;
DROP TABLE IF EXISTS bills;
DROP TABLE IF EXISTS imported_invoices;
DROP TABLE IF EXISTS residents;
DROP TABLE IF EXISTS imported_periods;
DROP TABLE IF EXISTS households;
DROP TABLE IF EXISTS schema_metadata;
DELETE FROM d1_migrations WHERE name IN ('0001_schema_metadata.sql','0002_shared_households.sql','0003_relational_storage.sql','0004_balance_party_index.sql');
