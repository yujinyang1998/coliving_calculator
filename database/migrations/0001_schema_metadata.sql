-- Bootstrap only. Tenant schema is deferred until identity/visibility policy is agreed.
CREATE TABLE schema_metadata (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL CHECK (version > 0)
);
INSERT INTO schema_metadata (id, version) VALUES (1, 1);