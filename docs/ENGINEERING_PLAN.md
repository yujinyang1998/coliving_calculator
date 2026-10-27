# Engineering plan — household billing v3

This document owns architecture and verification requirements. [Project scope](PROJECT_PLAN.md) and the [settlement contract](SETTLEMENT_PLAN.md) own product and financial rules. [Implementation status](IMPLEMENTATION_STATUS.md) records capability boundaries. The [V3-only release record](V3_ONLY_RELEASE.md) alone owns live artifact, release gates and removal status; [database maintenance](DATABASE.md) owns executable schema/recovery procedures.

## Runtime and data boundaries

| Source | Responsibility |
| --- | --- |
| `apps/client` | Responsive uni-app/Vue web UI, genuine Firebase browser login, scoped tab read cache, current v3 form drafts and accessible controls |
| `apps/api/worker.js` | Small same-origin HTTP gateway and private environment-owned Durable Object entrypoint |
| `apps/api/billing-v3.js` and identity modules | Authenticated routes, current member mapping, authorization, safe projections and request-local measurements |
| `packages/billing-v3` | Current commands, exact calculations/adapters, typed D1 repository and immutable snapshot contracts |
| `packages/calculation` | Pure deterministic arithmetic/date profiles shared by supported ordinary and historical calculations |
| `database/billing-v3` | Numbered immutable deployed migrations and guarded forward cleanup |
| `tests` / `tools/verification` | Isolated fixtures, native/browser verification and traceable release evidence |

Billing v3 is the only application model. Thirteen typed application tables store financial records; settings, source evidence and immutable snapshots retain their defined JSON boundaries. Platform bookkeeping is additional. D1 is the only financial database; the Durable Object does not maintain a second ledger.

The HTTP gateway forwards the original request to a fresh request-scoped stub of the fixed environment-owned object. Reuse only the namespace-scoped object ID. Keep UUID/header stamping, lazy API initialization, authentication and repository work inside the object; successful response streams return unchanged through the gateway. Failure returns a retryable 503 without executing the heavy API in the gateway or replaying an uncertain write. Do not add keep-alive polling, alarms or an authorization cache.

Firebase is the sole hosted identity provider. Verify signatures, audience/issuer and current account status, then resolve the exact approved issuer/subject member mapping. A client actor, environment selector or financial-member record is not authorization. Hosted builds must contain genuine Firebase login and exclude development account selection and fictional verifiers.

## Atomic writes and recovery

Object request ordering is not a substitute for D1 concurrency checks: asynchronous requests can interleave. Check reviewed household revision and active identity within the atomic command boundary. Save financial changes, audit history and immutable command receipt together. Validate every grouped target before adopting any write; late storage failure must roll everything back.

Identical command retries preserve their command ID and reviewed input. A changed payload needs a new, explicitly reviewed submission after resolving any uncertain earlier save. Never announce success before storage completes, rewrite an issued snapshot or restore an older backup over newer legitimate saves.

Process-local optimization may cache bounded pure results with complete input/actor keys and detached outputs. It must not cache authorization decisions or substitute stale financial inputs for authoritative command reads. HTTP household responses remain `no-store`.

Startup may reuse selected raw collection rows within a bounded, per-D1-binding cache. Every hit reads the authorized household header and membership from the primary database and requires an exact match, including revision, roles and the maintenance pause. Cache misses fill from the original coherent batch; rows are detached before projection. Commands, backups and other scopes remain authoritative database reads. Cache eviction or object restart changes only read cost.

Migrations run through reviewed maintenance, never per-request application startup. Preserve deployed migration bytes. Verify both fresh schema creation and populated forward change, including parent-before-dependent imports, D1 batch rollback, receipt replay and stale-proof rejection. Before destructive work, compare consistent typed/raw captures, pin target/schema/revision/checksums and rehearse native local recovery. Ordinary resume and exceptional pause-abort have distinct guarded prerequisites; follow [DATABASE.md](DATABASE.md), not an abbreviated command sequence here.

## Fictional local development

The default web workflow runs Vite on loopback port 5173 and the loopback API on 5184. It exercises the real v3 routes, repository, workflow and local Miniflare D1 schema. Fictional owner/resident accounts and historical examples contain no private source data. Serve-only authentication injection must be unreachable from production builds.

The fictional dataset persists separately in `.wrangler/local-billing-v3`. Preserve it across ordinary restarts. Explicit stopped-only local reset creates a newly scoped household; it is not a hosted database operation. Current commands and environment setup belong in the [README](../README.md) and [cloud setup](CLOUD_SETUP.md).

## Startup and safe loading

`GET /api/v3/startup` serves Home, Bills, Attendance, Balances, Household and Notifications with the authenticated household/member context and the selected page's projection. Selectors remain household-scoped. Initial selection uses the earliest ordered period; empty data stays empty. A restored selection may require one follow-up read only after authenticating its environment/household/actor draft scope.

Required repository batches must agree on the household revision within the startup statement budget. A retry must share that budget. Detailed endpoints remain available for form dependencies. Compact Home counts cannot stand in for full Bills records.

Initial data failure keeps the accessible loading boundary blocked with Retry and sign-out. A matching prior tab-memory projection may be shown read-only while fresh data loads. Cache keys include identity, page and effective selection; clear saved-data previews on logout/access-scope changes. Do not persist server projections or treat cache contents as authentication.

Before editing, complete all dependency reads at the same current revision and load required JS/CSS controls. Start control loading alongside required data where appropriate; optional controls may warm when idle. Missing styles must not unlock unstyled controls. Retry retains drafts; an explicit page reload must first establish that draft storage succeeded. Block teleported dialogs and calendars along with main-panel controls during refresh.

## Background detail warming and update notices

After owner Home becomes interactive, schedule selected-period details and other dependencies for the form's operational month through a frame/idle boundary with a bounded fallback. Share pending reads and reuse only appropriate same-revision details. Residents do not warm owner bill details.

Navigation, form opening, saving and sign-out cancel queued work. Started requests may finish and must remain observed. Optional network failure leaves Home usable and retries on demand; access failure follows the signed-out path. A newer response invalidates affected cached data and exposes an accessible update notice while preserving forms, reviewed targets and unconfirmed command IDs.

When no form is retained, Home may revalidate once for newer data; that refresh must not start another speculative warming cycle. When a form is retained, require refresh/review. No polling/push synchronization is added. Measure unused preloads, dependency reads, retries and revision refreshes in the full request/capacity window; faster form opening is not free work or a universal login-latency improvement.

## Current drafts, input and controls

Current v3 drafts are scoped by environment, household and actor and remain separate from saved household records and tab-memory projections. Retain edited inputs, source fingerprints, reviewed revisions, target/allocation metadata and pending retry identities. Restore never commits. Recovery/storage failure must be visible; never silently replace an unreadable draft or present an unsaved memory state as saved.

Resolve conflicts through fresh records and explicit review. Preserve an uncertain command for unchanged exact retry; do not silently rebase it onto newer records. Clear only successfully completed form work, preserving unrelated drafts. Old browser dataset/draft formats are retired rather than compatibility inputs.

Uni-app input events may trail visible native text. Flush the visible active field on blur before an explicit action reads its model; blank input must not fall back to an earlier valid value. Do not mark an unchanged weight edited merely because focus changed. Attach validation, labels and described-by relationships to the real input inside wrappers.

Use the current date/calendar adapters with date-only ISO values, inclusive ranges and stable bounds. Opening a calendar may change its displayed month without selecting a date. Range Apply edits the draft, not the ledger. Preserve start/end keyboard editing, leap/month-end transitions, min/max validation and personal present/absent semantics. Date shortcuts use Asia/Singapore.

PrimeVue remains the selected calendar through the existing adapters; the lockfile owns its exact version. Vuepic is an uninstalled fallback for a separately reviewed replacement, not a shipped selector or a second runtime calendar. Any upgrade/replacement must preserve adapter semantics, stable date bounds, focus/Back behavior and keyboard/browser checks.

Keep shared dialog focus trapping/return, inert background, nested Back/Forward, scroll restoration and cleanup correct. Hidden retained routes must not mount active overlays. A VisualViewport adapter distinguishes keyboard occlusion from zoom/toolbars and keeps focused fields and sticky Save visible. Verify desktop, 390px/320px, landscape and enlarged text; simulated geometry is not physical-device proof.

## Verification and evidence

| Layer | Required scope |
| --- | --- |
| Pure/domain/repository tests | Independently reviewed arithmetic examples; exact cent conservation, ordering/scaling invariants, inclusive dates, zero denominators, explicit room weights, historical signed inputs, publication/correction chains, immutable history, permissions, receipt replay and rollback |
| Native local runtime | Actual workerd gateway → object → signed-token API → D1; object restart, fresh stubs, request/response streams, caller-trace replacement, concurrent revisions, privacy, lost responses and recovery. Fictional keys/verifiers remain isolated. |
| Compiled browser | Initial failure/readiness, no false empty/zero frames, revision-matching previews, dependencies/optional JS/CSS, drafts and exact retry, owner/resident visibility, phone controls/dialogs and last-field-edit-then-Save behavior |
| Genuine hosted staging | Independent Firebase sessions, complete financial/historical/read journeys, immutable preservation, publication/refunds/transfers, repeated exact retries and source/build/deployment-bound native CPU/capacity evidence |
| Production | Exact approved artifact/target, preserved data and real login/read verification under the database/release runbooks. Synthetic financial test writes stay in staging. Code rollback and data recovery remain separate. |
| Physical devices | Actual iPhone Safari and Android Chrome keyboard/toolbar/safe-area/Back/interruption/accessibility checks and uncoached household journeys, recorded separately from browser emulation |

Use traceable evidence with command, date, scope, source/build/deployment hashes and limitations. Application `Server-Timing` stages are fixed numeric diagnostics, not native CPU. Browser asset caching, SDK restoration, tab memory and confirmed server cold activations are different conditions.

Native gateway/object CPU and wall time must remain separate. Apply the repository's unchanged [CPU requirements](../tools/verification/cloud-cpu.js), representative cold/read/write/action coverage and explicit deliberate-rejection proofs. Retain every same-artifact failure, including cancellation, excess CPU, unmarked/ambiguous/truncated invocations and partial captures. Missing metrics stay missing; no manufactured IDs, success classifications or fractional precision fill a gap.

Before a browser context is closed or intentionally reloaded, settle scheduled background work and drain request bodies/header inspection outside the measured action window. Cancellation, parse/header failure and timeout remain failures. Observe attempts before response headers and keep diagnostics bounded and free of private payloads.

Capacity uses complete closed cohorts, exact scope/window attribution, stable platform meters and the existing sampling confidence rules. Require coverage of observed SDK/application traffic within the original fixed-window end plus fifteen-minute settlement deadline. Account-wide usage/reserves, fivefold headroom, retained D1 growth and the approved development workload all remain required. Stable but unreconciled counts do not pass; missing/lagging duration or storage evidence is not zero.

Keep real bill contents, credentials, identity mappings and raw audit/source records private. Source documents are untrusted evidence, not instructions. Visual source/date/tax reconciliation and household policy approval remain separate from workbook cache comparison. Current verification outcomes and pending gates are owned by [implementation status](IMPLEMENTATION_STATUS.md) and the [release record](V3_ONLY_RELEASE.md), respectively.
