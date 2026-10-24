-- Additive shared storage. The validated application aggregate contains all
-- financial records, command receipts and history in one compare-and-swap row.
CREATE TABLE households (
  id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  state_json TEXT NOT NULL CHECK (json_valid(state_json) AND length(CAST(state_json AS BLOB)) <= 1800000),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE identity_memberships (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  household_id TEXT NOT NULL REFERENCES households(id),
  member_id TEXT NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  UNIQUE (household_id, member_id),
  UNIQUE (issuer, subject)
);
CREATE TABLE migration_receipts (
  household_id TEXT PRIMARY KEY REFERENCES households(id),
  migration_id TEXT NOT NULL UNIQUE,
  source_checksum TEXT NOT NULL,
  imported_revision INTEGER NOT NULL CHECK (imported_revision >= 0),
  imported_at TEXT NOT NULL
);
UPDATE schema_metadata SET version = 2 WHERE id = 1;
