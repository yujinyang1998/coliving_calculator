# Current database and maintenance

The sole application schema is billing v3: thirteen bv3_ tables,24indexes and10triggers. Platform tables and the standard d1_migrations ledger are additional bookkeeping. Current cleanup/deployment evidence is recorded in [release status](V3_ONLY_RELEASE.md).

## Design

~~~mermaid
flowchart TD
  H[households] --> M[members]
  H --> P[billing_periods]
  H --> S[settlements]
  H --> C[command_history]
  M --> L[login_identities]
  M --> A[attendance]
  M --> N[notifications]
  P -->|optional| I[invoices]
  P -->|optional| B[bills]
  I -->|optional| B
  S --> O[obligations]
  B -->|optional charge source| O
  I -->|optional charge source| O
  B -->|provider payment| Pay[payments]
  I -->|provider payment| Pay
  Pay --> PA[payment_allocations]
  O --> PA
~~~

Physical names have a bv3_ prefix. Core SQL relationships are shown; all child tables also reference households. Settlements retain bill/period references in immutable JSON snapshots. Calendar attendance is personal; historical counts may reference a period or bill. Secondary actor, notification-target and self-reference links are omitted for clarity.

| Table | Purpose |
| --- | --- |
| households | Revision, owner, settings and source evidence |
| members | Current/former residents, roles, rooms and tenancy |
| login_identities | Exact verified issuer/subject to member mapping |
| billing_periods | Ordered periods and expected-bill checklist |
| invoices | Provider grouping and review settings |
| bills | Charges, participants, dates and split inputs |
| attendance | Personal calendar dates or typed historical counts |
| settlements | Published immutable calculation/evidence snapshots |
| obligations | Directed charges, corrections and refunds |
| payments | Provider payments and resident transfers with status history |
| payment_allocations | Exact transfer cents applied to obligations |
| notifications | Recipient-specific notices and dismissal history |
| command_history | Immutable audit/retry receipts and retained evidence |

Historical sourceEvidence, identity aliases, payment histories and saved historical kinds are current v3 records. Cleanup preserves them exactly.

## Schema chain

The immutable baseline is database/billing-v3/0001_model.sql,0002_read_indexes.sql and0003_preview_payment_index.sql. The forward0004_remove_legacy_storage.sql removes the previous schema and its obsolete receipts. Fresh local databases apply all four files before fictional seeding. Existing hosted databases adopt verified baseline receipts without rerunning CREATE TABLE. Adoption requires exact current schema equality and rejects unknown schema/receipts.

The removal migration requires paused current households whenever any old table exists, and rejects unmigrated old data with an empty v3 store. Foreign keys remain enabled. Original staging is retired separately; its data is never copied into production.

## Current backups and recovery

Capture only the current thirteen tables, with genuine owner API/SQL equality and a fresh output directory:

~~~text
node tools/migration/capture-current-v3.js production .private/current-v3/NEW-CAPTURE
node tools/migration/billing-v3-maintenance.js drill .private/current-v3/NEW-CAPTURE/backup.json .private/current-v3/NEW-DRILL.json
~~~

Use v3-staging instead of production for its isolated data. Target validation precedes credential reads. Firebase credentials/tokens stay in memory. The capture includes raw columns, nulls, JSON bytes, ordinals, current identities, schema and migration hashes. It includes no old-table data. A successful drill proves exact restoration into an empty ephemeral local D1 database; it never overwrites hosted work.

## Guarded maintenance

Routine deployment does not migrate storage. Maintenance phases are explicit:

~~~text
node tools/migration/billing-v3-maintenance.js apply TARGET adopt UNPAUSED-BACKUP PRIVATE-EVIDENCE
node tools/migration/billing-v3-maintenance.js apply TARGET pause UNPAUSED-BACKUP PRIVATE-EVIDENCE
node tools/migration/capture-current-v3.js TARGET .private/current-v3/NEW-PAUSED-CAPTURE
node tools/migration/billing-v3-maintenance.js drill PAUSED-BACKUP PRIVATE-DRILL-PROOF
node tools/migration/billing-v3-maintenance.js apply TARGET cleanup PAUSED-BACKUP PRIVATE-EVIDENCE
node tools/migration/billing-v3-maintenance.js apply TARGET resume PAUSED-BACKUP PRIVATE-EVIDENCE --recovery-proof PRIVATE-DRILL-PROOF
~~~

TARGET is exactly production or v3-staging. Use a new private evidence filename each time. Pause uses the reviewed revision; cleanup compares raw current rows/schema/receipts inside its guarded atomic request and verifies the result. Cleanup/resume require the fresh paused backup. Resume also requires its checksum-bound native D1 drill proof, the clean current schema and complete four-file receipt chain. The paused backup must be no more than 30 minutes old when releasing the pause; recapture and repeat its drill if necessary. Lost responses are resolved by inspection, not blind retries. No legacy archive or older-model rollback is created.

If compatible deployment or authenticated reads fail before cleanup, retain the old tables and verify reads on compatible v3 code before releasing the pause. Capture and drill the paused current household, then use the explicit contingency:

~~~text
node tools/migration/billing-v3-maintenance.js apply TARGET abort-pause PAUSED-BACKUP PRIVATE-EVIDENCE --recovery-proof PRIVATE-DRILL-PROOF
~~~

Abort-pause accepts only the reviewed pre-cleanup schema and its exact three current baseline receipts (plus the four retained historical receipts when the old schema is present). It rejects a cleanup receipt, unknown or missing receipts, schema/data/revision drift and an unmigrated v3 store. Its single guarded change clears the current v3 pause flag without changing the financial revision, identities, history or old tables. It cannot replace normal post-cleanup resume.
