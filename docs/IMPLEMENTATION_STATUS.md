# Implementation status — household billing v3

This document describes current source capabilities and verification limits. Requirements live in the [project plan](PROJECT_PLAN.md), [settlement contract](SETTLEMENT_PLAN.md) and [engineering plan](ENGINEERING_PLAN.md). The [V3-only release record](V3_ONLY_RELEASE.md) alone owns the current deployed artifact, live gates, production promotion, table/resource removal and selective local cleanup. This capability summary is not a statement that the combined release or production cleanup is complete.

## Current source capabilities

| Area | Current implementation | Evidence boundary |
| --- | --- | --- |
| Application and storage | Responsive v3 web entry; typed household-scoped D1 repository and thirteen application tables; settings/source evidence/immutable snapshots keep their defined JSON boundaries | Schema and graph are in [BILLING_V3.md](BILLING_V3.md) and [DATABASE.md](DATABASE.md). Actual hosted inventory/removal is release-owned. |
| Authentication | Genuine hosted Firebase SDK login, server token/account checks and exact issuer/subject member mapping | A member record is not login provisioning. Local fictional identity injection is development-only and is not genuine hosted-auth evidence. |
| Financial workflow | Paid-on-save ordinary invoices, explicit actual payer/date, expected-bill checklists/Not due, personal attendance, reviewed publication, directed obligations, partial transfers and recipient confirmation | Current semantics, correction/refund chains and permissions are defined in [SETTLEMENT_PLAN.md](SETTLEMENT_PLAN.md). A local pass does not certify the current hosted artifact. |
| Historical data | Typed historical counts, source evidence, reviewed invoice totals/weights, funding, owner-authorized historical reconciliation, assertions and immutable audit/snapshots | Counts are not inferred dates; assertions are not transactions. Unknown facts and incomplete source verification remain review items. |
| Writes and review | Revision-checked atomic commands, retained receipts, exact retries, pending submission identities and conflict review | Uncertain saves must be resolved before changing/reusing an earlier command. Failed storage is not reported as success. |
| Startup/navigation | Six page-specific startup projections; initial earliest-period/empty behavior; authenticated restored-selection follow-up; bounded identity/page/selection tab cache | Initial failures stay blocked. Prior matching data is read-only during revalidation. Home summaries cannot supply full bill-form dependencies. |
| Controls and drafts | Required local controls/styles gate editing; explicit retry/reload storage checks; scoped current v3 drafts retain inputs/review/retry metadata | Browser restore never commits. Old browser stores/formats are retired. Exact v3 draft recovery and physical keyboard behavior require their respective acceptance evidence. |
| Background work | Owner Home detail warming after readiness, shared pending reads, queue cancellation, revision/update notices and guarded refresh without another preload cycle | Unused reads still count. Resident Home does not warm owner bill details. Optional failure preserves Home; access failure signs out. |
| Local development | Loopback web/API with fictional owner/residents and historical fixtures, real v3 workflow/schema/repository and isolated persistent Miniflare D1 | `.wrangler/local-billing-v3` survives restart. Explicit stopped-only reset is local. Real hosted credentials/private household files are unnecessary. |
| Gateway/observability | Small gateway forwarding original requests/successful response streams; object-side correlation/auth/API work; native and request-local timing kept distinct | Late-marker termination remains blocking unmarked evidence. Local transport checks do not establish hosted CPU or capacity. |

## Working requirements retained through cleanup

- Required reads, same-revision dependencies and required JS/CSS controls must all succeed before editing. Main content, dialogs and teleported calendars share that boundary. A failure must not flash a fictitious empty household, zero balance or usable stale form.
- Matching tab-memory projections may improve display latency but remain read-only until revalidated. Logout/access-scope changes clear saved-data previews; drafts retain their separate authenticated scope/review contract.
- Preserve edited values, reviewed revisions, exact targets/allocations, source metadata and pending retry identities through failed reads, control loading, navigation and interrupted replies. Retry/restore never performs an automatic financial command.
- A newer background revision preserves retained form work and offers refresh/review; a form-free Home revalidation does not recursively schedule more warming. Count both unused speculative reads and actual on-demand reads.
- Preserve repeated-entry/preset convenience requirements without restoring unpaid ordinary saves or per-bill attendance. Remaining acceptance gaps are pending work, not permission to silently drop those requirements.
- Maintain native-input blur/Save delivery, date-only adapters, phone keyboard visibility, dialog focus/Back cleanup, large-text reflow and resident privacy.

## Verification ownership

Use current repository tests and compiled browser journeys for the scopes they actually exercise. Relevant suites include v3 workflow/API/repository/native/startup/cache/review/loading, Firebase auth, current controls/mobile behavior, local development, gateway transport, performance lifecycle and native/capacity evidence tooling. Current commands belong in the [README](../README.md).

Genuine hosted studies must bind source, lockfile, build, configuration, deployment and environment. Preserve successful and failed attempts, deliberate rejections and exact before/after household evidence. A completed browser measurement, local workerd test, protection probe or deployment does not substitute for the full financial/native CPU/account-capacity gate.

The live release record owns mutable test totals, current studies, blockers and production evidence. Earlier numeric results cannot certify a changed artifact. Do not promote an old pending/failed report, omit same-artifact failures or reuse prior acceptance after startup/prefetch/gateway changes. Stable but insufficient traffic counts remain pending; metrics missing identity, CPU, status, correlation or attribution are not invented.

Use Git history for earlier committed implementations and planning chronology. Historical records are not alternate setup, migration, authentication or browser-data recovery instructions and cannot replace the current release's required evidence.

## Remaining acceptance and explicit limits

| Work | Current boundary |
| --- | --- |
| Combined hosted release and cleanup | Read only the [release record](V3_ONLY_RELEASE.md) for current progress and blockers. No production-cleanup completion claim is made here. |
| Real source/policy evidence | Visual bill/date/tax reconciliation, unknown historical payment/count/weight facts and any new household allocation/absence policy require explicit evidence or approval. Preserve uncertainty. |
| Physical devices/usability | Browser widths and simulated keyboard geometry do not prove iPhone/Android behavior, VoiceOver/TalkBack, interruption recovery or uncoached household usability. |
| Primary-owner/identity administration | Grant/revoke/transfer ownership, last-owner protection, invitations/MFA and account recovery remain accepted scope requiring separate implementation/verification; do not infer these management features from existing role fields or operator identity mappings. |
| Convenience acceptance | Verify remaining v3 repetition, fixed presets, autofill/source-review and roster-change details against the [project plan](PROJECT_PLAN.md), with paid-on-save and personal coverage semantics preserved. |
| Financial extensions | Standalone negative ordinary invoices, partial/split provider funding, room moves and rent/tenancy alternatives remain separate policy work. Implemented linked correction refunds and reviewed historical signed-category calculations are not deferred with them. |
| Other delivery | Native Android/iOS packaging, installation/offline distribution and retention/recovery objectives require their own acceptance. The Weixin target is retired. |

No documentation rewrite reruns application/browser checks or authorizes deployment, data removal, financial test writes, new login access or a local dataset reset.
