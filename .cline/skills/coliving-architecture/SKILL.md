---
name: coliving-architecture
description: Plan or review module boundaries and application architecture for the co-living calculator; prevent UI, database and calculation coupling.
---

# Co-living architecture

Prioritize bill/date entry, stay-derived days, allocations, member/household totals,
reimbursements and secure database persistence. Retain uni-app for responsive web
and future mobile apps. WeChat is optional deferred work, not a current release gate.

Project-authored guidance. Read the repository's PROJECT_PLAN and ENGINEERING_PLAN
under docs before changing architecture. Distinguish approved requirements from proposals.

1. Inspect existing code and dependencies. Do not assume scaffolding exists.
2. Keep calculation pure: no UI, network, database, filesystem or platform imports.
3. Keep formatting, localization and layouts in the client; no allocation arithmetic
   in components. Share validated contracts and calculation code with server publication.
4. Application workflows own authorization and orchestration. Persistence implements
   explicit repository interfaces including atomic revision-checked publication.
5. Use stable application IDs, scoped household relationships, bounded queries and
   provider-specific adapters. Avoid generic abstractions without an actual use case.
6. No microservices, dual writes, document upload or OCR in iteration one.
7. Define failure, conflict and retry behavior before adding remote operations.
8. Verify boundaries with imports/tests and report exceptions with reasons.

Use only confirmed libraries. Do not alter production or add paid services without
authorization. Follow Plan/Act mode. Report unresolved policy choices rather than inventing them.