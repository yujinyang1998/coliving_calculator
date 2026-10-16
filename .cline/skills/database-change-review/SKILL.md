---
name: database-change-review
description: Review schema migrations, constraints, query indexes and data preservation for D1 and future provider migration.
---

# Database change review

Project-authored guidance. Read the existing migration history and deployment plan.

1. Use one migration executor/history. Never edit an already-deployed migration.
2. Document affected data, constraints, indexes and compatibility with old/new app code.
3. Test empty database to latest and prior supported schema to latest using anonymized data.
4. Verify tenant-scoped relationships, uniqueness, revision checks and atomic publication.
5. Prefer expand/backfill/switch/remove. Bound and measure backfill operations.
6. Define backup, restore and rollback/forward-fix strategy before destructive changes.
   Reverse SQL does not restore deleted data. Preserve post-cutover writes in rollback planning.
7. Run migrations only against explicit authorized environments, never request startup.
8. Check query plans/rows scanned and runtime limits; record actual measurements.
9. Keep provider conversion separate from ordinary schema evolution. Test exported
   IDs, relationships, snapshots and calculation versions when changing providers.

Output migration risk, test evidence, deployment ordering and unresolved concerns.
In Plan mode provide analysis only. Do not run production migrations without authorization.