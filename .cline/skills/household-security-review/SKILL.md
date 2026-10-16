---
name: household-security-review
description: Review household isolation, role authorization, member-visible data, sessions and invitations in the co-living app.
---

# Household security review

Project-authored guidance. Confirm approved role and visibility policies first.

For every endpoint or workflow:

1. Identify caller identity, trusted membership source and target household.
2. Test own-household access and another household's IDs in every input/relationship.
3. Check owner/manager/member permissions and deny-by-default behavior.
4. Verify repository joins cannot connect records from different households.
5. Check response fields, exports, errors, logs and caches for restricted attendance,
   rent weights, identities and statement snapshots. UI hiding is not authorization.
6. Test revoked membership, expired/revoked sessions, invitation replay and role escalation.
7. Verify ownership transfer cannot remove the last owner or bypass reauthentication.
8. Check CSRF, input validation, bounded operations, retry idempotency and revision checks.
9. Use anonymized local fixtures and authorized staging only. Never disclose secrets.

Report evidence, affected paths, impact, reproducer, recommended fix and coverage gaps.
Do not claim a security certification or absence of defects. Findings do not authorize
production changes. Follow Plan/Act mode and preserve existing work.