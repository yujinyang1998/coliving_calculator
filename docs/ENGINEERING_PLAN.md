# Engineering and verification plan

Product scope and milestone ordering are owned by the [project plan](PROJECT_PLAN.md).
Actual capabilities and evidence are owned by [implementation status](IMPLEMENTATION_STATUS.md).
This document owns technical boundaries and verification procedures.

## Engineering constraints

### Free-plan API execution and safe hosted verification — October 24, 2026

`apps/api/worker.js` is the deployed HTTP entry point. It forwards `/api` and
`/api/*` to one internally named `household-api` instance per environment through
the local `HOUSEHOLD_API` binding. Callers cannot select an object or household via
that routing name. Forward request and response streams without decoding financial
payloads in the gateway. The billing API is initialized lazily inside the SQLite
Durable Object, keeping validation/calculation startup outside the HTTP CPU budget.
An object failure returns a retryable 503; never execute the heavy API as a gateway
fallback or automatically replay an uncertain command.

The object runs the existing signature/audience/issuer checks, identity lookup,
permissions, calculations, projections and D1 repository. D1 remains the only
financial database. `household-api-v1` creates the SQLite object namespace without
changing D1 migrations or household data; object storage holds no financial records.
Object eviction/restart reloads D1 normally. Do not add polling, keep-alive timers or
alarms to retain an idle object. HTTP Worker and Durable Object CPU limits are
separate: 10ms at the gateway and a default 30 seconds in the object on the selected
Free services. See [object limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
and [Free allowances](https://developers.cloudflare.com/durable-objects/platform/pricing/).

Object serialization is not a substitute for database concurrency control: requests
may interleave around asynchronous reads. Keep the reviewed revision and active
identity in the D1 conditional update. Commit the financial changes, audit history
and command receipt together. Exact duplicate retries return the saved result;
reusing an ID for different input or submitting an obsolete revision must fail.
Source changes, permission changes and confirmations remain command-specific checks.

Process-local caches may reuse pure calculations and projections only when the full
serialized inputs and actor match. They are bounded, return detached data, and never
cache authorization, D1 reads or database writes. Every request verifies Access and
reads the current identity/state. HTTP responses remain `no-store`. Cache warmth and
object lifetime must not affect cents, visibility, snapshots or mutation permissions.

Hosted recovery uses `coliving-hosted-backup`, distinct from the original browser
format. The operator exporter captures the full D1 SQL export and one consistent
read of household, identity mappings and migration receipt, including original
timestamps and subjects. Inspect SQL only in transient memory with an authorizer
that rejects attachments, extensions and unexpected schema objects. Validate schema
2 and one-household scope; compare the SQL contents with the independent read. A
change between captures is a stop-and-review condition. Preserve both captures and
make a fresh export, never relabel an old browser backup as current shared data.

Staging owns a separate Worker, object namespace, D1 database and Access application.
Protect it before private import. Keep production providers/policies unchanged;
restrict staging email-code access to the approved owner and test alias. Map the
alias to one existing current resident only in staging. Store addresses privately.
The server supplies the staging marker; URL parameters cannot grant test identity or
change the backend. Genuine independent Access sessions are required for hosted
journeys; local test injection is not hosted authentication evidence.

The staging restore checks exact non-production resource IDs and Access protection
before one atomic empty-target import. Export/restore subprocesses use a private
frozen copy of their validated resource binding, closing the race between validation
and asynchronous execution if repository configuration changes concurrently.
Deployments likewise freeze the complete validated config before tests/build, retain
original path meanings, and reject implicit `CLOUDFLARE_ENV` target selection.
Pass the validated Worker entry point explicitly with the repository as cwd so the
private config's location cannot alter module identifiers in the bundled artifact.
Compare actual local Wrangler output against the original root config byte for byte;
CPU samples and rollout must use the same Worker code.
Preserve all financial values, source records,
snapshots, IDs and receipts exactly. Retain original identity/migration provenance in
the private source backup while recording a new `hosted-…` staging receipt and the
explicit test mapping. An identical retry never overwrites newer staging work.
Failed writes roll back, and state inequality requires investigation. There is no
production reset/restore command in this workflow. See [cloud setup](CLOUD_SETUP.md)
for executable backup, restore and staging deployment commands.

Verification separates four kinds of evidence:

| Layer | Required evidence |
| --- | --- |
| Native local runtime | Actual workerd gateway → SQLite object → signed JWT API → D1. Check object restart, request limits, fail-closed errors, privacy, simultaneous commands, duplicate retries and immutable snapshots. Local test identities/keys never ship as an authentication bypass. |
| Protected hosted staging | Two independently authenticated browser contexts with separate cookies/drafts. Exercise saves, reload/login, concurrent conflicts, attendance/fixed charges, later provider payments, grouped payments, partial transfers, recipient confirmation, rejection/reversal, imported reconciliation and lost-response retry. |
| Production rollout | Only after staging journeys and CPU pass: fresh backup, the verified artifact, real login and two-session reads, separately measured CPU and exact financial-state comparison. Artificial ledger entries stay in staging. |
| Physical devices | A later actual iPhone/Safari and Android/Chrome checklist covering keyboard, safe areas, dates, Back, enlarged text, connectivity and cross-phone settlement. Browser widths do not satisfy this layer. |

Native Cloudflare telemetry must distinguish gateway CPU from object CPU, plus wall
time, errors and Free quota use. Generated correlation IDs and allowlisted route/
command labels are permitted; identities, tokens, references, financial payloads and
authentication query strings are not. Sample at least five cold activations and
thirty warm reads/representative writes, including changed revisions and payment
actions. Require gateway samples below 10ms, target p95 below 5ms, and target object
CPU below one second. HTTP success or elapsed browser time alone cannot pass this
gate. Keep code rollback independent of data recovery: never restore an older backup
over newer legitimate saves.

This architecture has passed protected staging payment and native CPU acceptance.
The initial import matched production revision 1 with 19 periods/95 categories.
The accepted set retains all 176 paced performance invocations plus 17 documented
successful cold reads from the earlier capture. It meets independent gateway/object
sample counts and CPU targets; a broader GraphQL check and observed Free usage
counters support the result. Preserve the original incomplete fast capture, the
source-selection hashes, expected rejections and the canceled read with uncertain
cause rather than presenting them as clean performance samples. Bounded operator
pacing is a capture procedure, not application polling or a runtime requirement.
The verified script is now deployed to production, with its native script etag
matching staging. Genuine owner reads in two independent browsers and the canonical
API checksum match the original saved state. Fresh before/after full SQL exports
are byte-for-byte equal, including household, identity and migration records. No
production financial test command or restore was used. Complete native production
read telemetry passes the separate execution limits, with gateway CPU below 2ms
and object CPU at most 49ms. Preserve precision differences between integer tail
metrics and GraphQL microseconds; an empty/lagging object aggregate is unavailable,
not zero use. See [implementation status](IMPLEMENTATION_STATUS.md) for exact
measurements, counter lag and remaining physical-device/third-actor limitations.
This section supersedes execution of the full API in the HTTP Worker described
in the original cutover below.

### Shared service and original non-destructive cutover — October 23, 2026

The production client uses a same-origin Workers API. Cloudflare Access owns sign-in;
the Worker verifies RS256 signature, issuer, application audience, expiry and subject
before looking up a preapproved email/member mapping. Subject binding is retained to
prevent a different identity from claiming the same mapped email. Command actor and
household are derived from that server session, never a selected browser account.

D1 schema migration 0002 adds `households`, `identity_memberships` and
`migration_receipts`. The first repository stores the entire validated schema-5
aggregate in `households.state_json`, with a 1,800,000-byte application cap below
D1's row limit. A conditional update compares the reviewed revision and active
identity mapping, so one command commits all of its financial records and retry
receipt together. This intentionally precedes the normalized business-table model
proposed below. Existing domain calculations, snapshots and settlement IDs remain
authoritative. Retry receipts distinguish duplicate submissions from stale edits.

Normal responses contain safe metadata and actor-specific views, not the raw saved
aggregate. Residents cannot receive other residents' attendance inputs, private
source baselines, calculation weights, unrelated transfers or raw audit history.
Only owners may explicitly download a full shared backup. API HTTP responses are not
cached; mutations enforce same-origin JSON requests and size limits. There is no
public seed, raw-state replacement, browser reset or private-source upload endpoint.

Migration reads the original IndexedDB envelope using a readonly transaction and
exports allowed tab-local draft recovery strings separately. SHA-256 covers the
envelope, draft entries and full backup payload. Validate an upgraded clone while
preserving every original value, source record, snapshot, ledger and command receipt.
Prepared migration files stay private. A stable source/mapping receipt prevents a
retry from replacing later shared work or accepting a different identity mapping.
The SQL file uses ordered 30KB chunks to fit D1's 100KB statement limit, reassembles
the aggregate inside one atomic import and removes only its newly created staging
table before commit. No browser data is reset or deleted during this process.

Verify rollback, exact post-import equality, duplicate retry, cross-account privacy,
unauthorized commands, forged/expired tokens, two-client revision conflicts, lost
responses, retained drafts and sign-out. Local Worker/browser evidence and real
hosted Access/D1 evidence must be recorded separately. Free-plan CPU limits require
measurement with the actual imported household; a passing local test does not prove
adequate deployed CPU headroom. Physical-device acceptance remains separate.

This amendment supersedes older metadata-only/no-authentication implementation
statements below. Hosting, verified remote migration and real owner sign-in are
complete as of October 23. The former all-in-one Worker exceeded the Free CPU
allowance in those measurements. The October 24 architecture and its separate
acceptance gates above supersede that execution model, without rewriting the prior
measurement evidence.

### Persisted imported statements

The October 19 editable-import milestone supersedes the transient read-only history
contract retained below. Household schema 5 adds normalized imported periods, reviewed
invoice claims, imported provider payments and historical reconciliation records without
converting or rewriting ordinary bills, invoices, presets, snapshots or command receipts.
The real and synthetic IndexedDB datasets remain separate. No public API or SQL migration
is introduced by this browser-local schema change.

The private loader remains the source-verification boundary. Normalize only the fields
needed for calculation, provenance, editing and household identity into saved state;
do not store raw workbook responses or files. Stable source/period/category identities
make initial import idempotent and atomic. A matching source fingerprint performs no
financial mutation. Source changes become reviewable pending baselines; explicit owner
acceptance determines whether editable overrides are retained. Finalized snapshots remain
immutable. A reasoned keep-saved decision acknowledges changed or missing source
without replacing the baseline, enabling other draft claims to proceed. File-hash-only
changes with identical normalized content do not create per-period review noise. Saved imports can load independently of a successful source request; a fresh
empty real dataset still needs a verified source and must never fall back to sample data.

Separate imported calculation/review commands from ordinary date-based billing commands.
Reuse pure workbook arithmetic for exact room proportions, then normalize reviewed invoice
controls into exact integer-cent member allocations. Command validation owns permissions,
reviewed revisions, source identity, category membership, attendance locks, allocation
bounds and retry receipts. Commit each whole command through one IndexedDB transaction;
failed storage writes must neither adopt partial state nor display success.

Owner projections include editable private inputs and correction evidence. Resident
projections retain public charge/room breakdowns and only their own attendance inputs;
private source baselines, unrelated transfer records and raw audit payloads are omitted.
Former historical residents remain identities in imported statements, not new accounts.

Verification must exercise the populated normal interface and all 19 runtime-source
periods, not just the import helper. Use disposable browser contexts for writes, keep
private expectations in memory and return only generic assertion labels. Cover an existing
v4 real dataset upgrade, duplicate import, quota rollback, source change/review, saved
source-unavailable use, reset isolation, claim review/finalization/payment, partial owner
reconciliation/reversal, resident visibility and an ordinary new invoice end to end.

### Input delivery and browser test synchronization

Uni-app input events may arrive after the native text changes. Date, amount, count,
weight, allocation, reason and reference fields must flush the visible native field
on blur before an explicit action reads the model. Prefer the current event control;
when resolving by ID, choose the visible route because retained hidden pages may share
IDs. A blank native value must not fall back to the previous valid model. Avoid marking
unchanged numeric weights as edited merely because focus moved.

Test both stable model-driven workflows and last-field edits followed immediately by
Save without a model wait. Verify the saved amount/date/count or unchanged database
on invalid input. In the browser harness, import the store once before using synchronous
`waitForFunction` predicates for model/revision completion; do not treat asynchronous
module loading as evidence that the predicate has become true. A failed wait should
report the stage, revision and generic validation state without logging private values.

### Phone-web interaction and acceptance

Use a browser-independent VisualViewport adapter to measure keyboard occlusion,
excluding pinch zoom and small browser-toolbar changes. Keep focused fields above
the sticky Save area, hide only phone navigation while editing with a visible
keyboard, and measure the navigation height rather than assuming a fixed offset.
Viewport/safe-area layout must support portrait, landscape and larger text.

Share one accessible dialog implementation across settings and calendars. It owns
focus trapping/return, inert background, scroll restoration and nested overlay Back
steps while preserving the router's state. Hidden uni-app page instances must not
mount active teleported dialogs. Closing, route navigation, Forward and HMR cleanup
must leave no stale focus lock or active overlay history marker.

The optional versioned sessionStorage draft cache is separate from the IndexedDB
household envelope. Scope it by dataset, household and actor; store only allowlisted
edited operational inputs and retry identities. Never cache workbook responses,
login sessions, full state, audit records or finalization/confirmation targets.
Recovery is explicit after sign-in; original reviewed revisions/target IDs remain
frozen until the applicable review. Remove successful forms without clearing unrelated
drafts, clear copies on logout/reset, expire them after seven days, and report storage
or validation failures. Browser restoration of a closed tab is not guaranteed.

Acceptance has three distinct layers:

1. Automated application invariants and isolated browser journeys: reconcile exact
   cents, permissions, immutable snapshots, partial transfers, pending confirmation,
   retries, conflicts and storage failures; verify draft recovery never commits.
2. Desktop Chromium at 1440px and phone widths 390px/320px: no page overflow or
   obstructed actions, 16px editable text, 48px primary actions/44px calendar cells,
   keyboard/focus/Back operation, nested panels and 200% text reflow. A simulated
   VisualViewport tests adapter logic, not a device's actual keyboard behaviour.
3. Physical iPhone Safari and Android Chrome before release: amount/reference entry,
   keyboard dismissal, browser toolbar expansion, portrait/landscape, Back/Forward,
   tab interruption, VoiceOver/TalkBack and text enlargement. Record device/OS/browser
   versions and evidence. Observe an owner and residents completing bill entry,
   attendance and reimbursement without coaching; record hesitation, wrong actions
   and lost work. Passing code checks does not by itself prove understandable design.

Physical access needs a separately reviewed phone-accessible test environment. Do
not expose the current loopback-only private workbook loader to achieve device QA.
Installation/offline service-worker support and native packaging remain later work.

### Reusing saved input

Service-period suggestions use only projected operational bills in the selected month.
Autofill a unique valid period into a pristine composer, retain its source IDs/fingerprint,
and mark manual edits so subsequent month navigation cannot replace them. Repetition
creates new invoice/charge identities while stable preset/row identities preserve explicit
fixed-amount choices. Reuse the latest preset's amount, category, tax basis and participants
together; editing an older invoice must not roll newer preset settings back. Suggested
next periods require an explicit action and fill only empty endpoints.

Attendance reuse reads the actor's own submitted canonical dates for exactly matching
endpoints, including finalized own submissions. Group equivalent answers, preserve zero,
and request a source choice when answers disagree. Never reuse historical/manual counts,
fixed-charge inputs or another resident's corrections. Existing review-needed or edited
selections win. Keep targets frozen during an active batch; only a newly opened task after
a successful save prepares fresh pending targets. The home-on-other-days option applies
the inclusive range's complement only after the resident explicitly selects it.

The version-1 tab cache gains optional, nested allowlists for repeat/source metadata and
explicit zero-day intent. Old payloads remain readable. Restoring into a mounted form
clears convenience fields absent from older payloads while retaining the reactive form
reference; normalize missing new preset IDs once, never replacing recovered invoice,
charge or retry identities. Source fingerprints and reviewed revisions remain available
for conflict review. Cache neither full source records nor calculated/financial snapshots.
Clear successful attendance retry identities before a later distinct submission, while
retaining the same identity across failed unchanged retries.

Verify unique/conflicting periods, manual overrides, month-end/leap transitions, fixed
zero and variable amounts, roster changes, same-range attendance conflicts and privacy,
frozen targets, old-cache restoration while mounted, migration and storage rollback.
Record interaction counts and browser evidence separately from physical-device acceptance.

### Calendar selection

PrimeVue is the selected calendar. The client retains pinned `primevue@3.53.1`
(`primevue/calendar`) for the current Vue 3.4.21 prototype; this is not a decision to
keep an old major version indefinitely. Review supported versions and dependencies
before release. All dates pass through CalendarAdapter.vue as date-only ISO strings.
The comparison libraries, their styles/plugins and picker selector were removed.

RangeCalendar composes CalendarAdapter with explicit start/end editing targets;
service fields and attendance interval edits share this control. Keep the underlying
contract as date-only ISO strings and count both endpoints. A range is a UI draft:
service selection updates the form, and attendance Apply unions or subtracts its
dates from canonical present dates. Neither action commits household state. Only the
existing revision-checked Save may submit the selected bills. Display-mode changes
must not invert or otherwise modify the canonical selections.

The pinned PrimeVue 3 calendar has no supported initial-view prop. The adapters set
its display-only currentMonth/currentYear when opening, without selecting a date.
Keep Date-valued bounds referentially stable: allocating new Date objects on each
render triggers library watchers that can reset manual month navigation. Recheck
these adapter details when upgrading PrimeVue. Month selection shares MobileDialog's
focus/Back behaviour and preserves its keyboard month activation workaround.

Typed fields retain YYYY-MM-DD hints and validate after blur or an explicit form
attempt. Set error/described-by attributes on the actual native input inside the
uni-app wrapper, not only its outer element. Today/Yesterday shortcuts use
Asia/Singapore and obey field bounds. Exercise the range's start/end switch, end-only
keyboard edit, same-day and cross-year periods, leap days, invalid/min/max dates,
missing versus submitted-zero attendance, and draft-only Apply before explicit Save.

Backup only: **Vuepic Vue Datepicker** (`@vuepic/vue-datepicker`). Version 10.0.0 was
evaluated with this pinned Vue version, including inline single/multiple selection.
It is deliberately NOT installed or shipped. If PrimeVue becomes unsuitable, review
the then-compatible Vuepic version, license and advisories before reintroducing it.
Preserve the date adapter contract, ongoing-end semantics and present/absent conversion;
rerun leap-day, timezone, disabled-date and keyboard/browser checks. Do not reinstall
all evaluation libraries. Historical comparison results remain in implementation status.

- Business logic first: bill entry, bill-specific service dates, stays, allocations,
  reconciled member/household totals and reimbursements to the bill payer.
- Retain uni-app/Vue for responsive web and future Android/iOS apps. WeChat is
  optional future work, not a current delivery priority or verification gate.
- Build a scalable modular application, not premature microservices.
- Separate calculation, presentation, application workflows, and persistence.
- Include versioned database migrations from the first implemented schema.
- Exclude document upload, object storage provisioning, OCR, and document tables from iteration one.
- Use the supplied workbook and bills privately to verify calculations; this is development tooling, not an application upload feature.
- Implement the business database incrementally with scoped relationships; the old
  sixteen-table estimate is superseded by the payment model, not a fixed target.

uni-app is selected and scaffolded. The historical open authentication choice is now
resolved to Cloudflare Access with a D1 member mapping; see the October 23 amendment.
Hosted resources require account authorization, and household endpoints must pass
authentication and isolation tests before they serve records.

## Proposed modules

Target modules relative to the repository root. Client, API bootstrap, calculation,
migrations, fixtures and verification tooling exist; other modules remain planned:

| Module | Responsibility |
| --- | --- |
| apps/client | uni-app UI, wide/compact layouts, platform adapters |
| apps/api | HTTP transport, identity integration, request handling |
| packages/calculation | Pure deterministic calculation engine |
| packages/contracts | Validated API and calculation contracts |
| packages/application | Billing workflows, permissions, repository interfaces |
| packages/persistence-d1 | D1 queries and repository implementations |
| database/migrations | Reviewed versioned SQL migrations |
| tests/fixtures | Reviewed anonymized inputs and expected results |
| tests/integration | API, database, authorization, publication tests |
| tests/e2e | Repeatable browser journeys |
| tools/verification | Local workbook/PDF inspection and reconciliation |

Dependency rules:

- Calculation imports no UI, network, filesystem, database, or cloud APIs.
- UI consumes validated calculation inputs/results, not SQL or table names.
- API invokes application workflows; workflows depend on repository interfaces.
- D1 implementations remain replaceable infrastructure adapters.
- Atomic operations such as revision-checked publication belong in explicit repository contracts, not a generic unrestricted CRUD abstraction.
- Provider-owned identity IDs map to application-owned user IDs.

## Database evolution

### Browser-local monthly milestone

Retained migration stage (October 19, before imported statements): household schema 4 adds versioned `entryPresets` and optional
invoice preset/ordered-row associations. Upgrade version 3 by adding the empty preset
collection; do not reconstruct presets or alter existing bills, snapshots, payments,
allocations or command receipts. Presets contain reusable input and explicit fixed/variable
choices, with stable source and row identities. Invoice creation validates its source
fingerprint and derives preset values from the validated new charges in the same atomic
commit. A failed write saves neither invoice nor preset. Owner read models expose presets;
resident financial transparency does not expose these private entry settings.

Retained migration stage (October 16): household schema 3 adds `invoices: [{id, billIds}]`. Upgrade
legacy state to version 2 first, then add invoice metadata. Version-2 state must not
repeat the legacy attendance/payment conversion. Preserve manual counts, immutable
snapshots, payment IDs, reimbursement allocations and command receipts. Existing
standalone bills receive virtual read-model wrappers without persisted regrouping.
Keep the IndexedDB envelope and separate dataset identities; no SQL migration is needed.

Purpose-specific commands use the existing single revision-checked transaction:

| Command | Reviewed input |
| --- | --- |
| `createInvoice` | Stable invoice/child IDs, one month, explicit per-charge details, paid/date/reference; optional preset/row IDs, fixed choices and reviewed repeat source |
| `changeInvoiceMonth` | Invoice ID and new month; all children must still be drafts |
| `submitAttendanceForBills` | Frozen bill IDs, own resident ID and canonical present dates |
| `finalizeBills` | Frozen ready-charge IDs and expected revision |
| `recordInvoicePayment` | Invoice ID, frozen unpaid IDs, exact reviewed total, date and reference |

Validate every target before adopting the resulting state; no loop of repository commits.
An invalid target rejects the complete action. Stable request identities survive unchanged
retries; edited payloads receive a new request identity. UI `reviewedRevision` fields and
target IDs stay frozen until explicit review, while ordinary form drafts retain edits.
Refresh affected child drafts together after successful commits. Failed storage writes
must not advance visible state or announce success.

The client separates invoice composition/detail, grouped attendance and reusable provider
payment forms. Imported statement commands use the separate normalized model described above. Local
date defaults use `Asia/Singapore`, and operational month selection is independent of
history navigation. Keep the existing engines pure and sum their per-charge cents.

Verification must cover mixed readiness/funding/GST, cross-month matching attendance,
conflicting retained selections, atomic rollback/retries, staged version-2/3 hydration, storage
failures, stale reviews, route restoration, keyboard controls and desktop/390px/320px
journeys. Record fresh results in implementation status; a web build alone is insufficient.

The H5 preview uses a versioned IndexedDB repository separate from the Vue store and
pure application commands. A single read/write transaction loads authoritative local
state, checks the expected revision through the command handler and writes the new
envelope. The UI reports success only after transaction completion. Explicit reset
invalidates stale writers; initialization/storage failures never silently fall back to
an apparently saved memory-only session. Sessions, unsaved forms and private workbook
responses are not part of the persisted envelope. Browser storage is not authentication.

The household application adapter calculates each date-attendance bill separately,
mapping its canonical present dates to stay intervals before calling the existing
presence engine. Never combine bill-specific answers into one monthly stay list.
Manual historical inputs retain their separate calculation path. Finalization snapshots
charge inputs, rules and exact output; provider-payment and reimbursement ledgers are
separate and may change after finalization without rewriting the charge snapshot.

Application projections expose all charge/room totals to residents but only their own
attendance detail and related transfers. Owners retain full review and correction access.
Command-specific permissions replace blanket owner-only and finalized-bill guards.
The future authenticated service must still supply trusted identity/state and enforce
these rules server-side; this adapter does not enable public household endpoints.

Repeatable browser checks are JavaScript functions in `tests/e2e/monthly-workflow.js`,
`preview-storage.js`, `preview-resilience.js`, and `routed-pages.js`. Start the local
web server at `http://127.0.0.1:5173`, then run each function using Playwright MCP's
`browser_run_code_unsafe` (pass the file content as `code`). Each creates and closes
an isolated browser context, so its demo resets and injected storage faults do not
touch existing user records. The storage suite also uses a unique database name.
The workflow suite checks actual date selection, transfer lifecycle, snapshot stability,
bill column geometry and four viewport widths. The resilience suite exercises two tabs,
transaction failure, retained drafts, reset and logout during a pending save.

H5 renders uni-app buttons and navigation links through custom-element wrappers.
`web-accessibility.js` supplies button semantics and keyboard activation; shared styles
carry row/grid layouts through the navigation anchor. Verify rendered focus, activation,
disabled actions and column alignment rather than relying on template markup alone.

### Private workbook presentation and dataset isolation

The local-only `/__local/household-history` loader verifies the source workbook, label
extracts and correction evidence before producing a historical-period read model. Its
private owner configuration identifies the primary owner explicitly. No personal names
or workbook values belong in committed fixtures or compiled production assets.

Historical records carry stable identity-based resident IDs, period-specific rosters,
corrected/original inputs, exact compatibility allocations and reconciliation notes.
Application projections expose all room charges but only the requesting resident's
private attendance counts; owners may inspect original inputs and corrections. The
browser role check remains a local simulation, not server authentication.

The real operational household uses `coliving-workbook-household` IndexedDB; the existing
`coliving-monthly-preview` dataset stays intact for explicit synthetic developer mode.
Normalized imported statements and explicit commands are saved with household identities.
Raw historical responses remain outside the operational envelope. A source failure keeps
saved imports usable with an actionable warning; initialization without any saved import
requires a verified source and offers retry. Source failures never seed synthetic records.
Dataset switches sign out and discard session drafts without merging records or altering
the other saved dataset.

### Hosted database milestone

Selected initial executor: Wrangler's D1 SQL migrations. Use one executor and one migration history. Flyway is not selected. Existing local migration creates schema_metadata only; business tables are still required.

1. Commit numbered SQL changes with their application change.
2. Never edit a migration that has been deployed.
3. Test empty database to latest schema and previous supported schema to latest.
4. Run migrations through controlled deployment, never per-request startup.
5. Separate local, staging, and production databases.
6. Prefer expand, backfill, switch, then remove for breaking changes.
7. Test restore before destructive changes; prefer forward corrections over assuming reverse SQL recovers data.
8. Pin runtime/tooling versions when scaffolding.

Provider migration is separate: rehearse schema conversion, export/import, identity mapping, integrity checks, a read-only cutover window, and a rollback procedure accounting for new writes. Maintain a versioned application export in addition to native backups. Do not build dual-write replication in iteration one.

Reference: https://developers.cloudflare.com/d1/reference/migrations/

## Calculation boundary

Inputs: billing dates, bills, eligible residents/rooms, attendance, rent weights, allocation settings, currency and rule version.

Outputs: resident/room allocations, denominators, weights, rounding adjustments, validation errors, warnings, and engine version.

Formatting, localization, tables/cards, and authorization-sensitive visibility belong outside the engine. Client previews and authoritative server publication use the same engine. The server loads authoritative inputs rather than trusting client totals.

## Verification material

Local sources supplied by the user:

- `Fees calculation (1).xlsx` in the repository root.
- `lakeGrande.zip` in the repository root.

Earlier archive inspection found 35 PDFs and one workbook, totaling 43,159,720 uncompressed bytes. Three similarly named invoices differed in byte hashes; this does not establish whether their bill contents differ. All 20 workbook sheets have cache-comparison tests and PDF text extraction covered 35 PDFs. Visual PDF checks and amount/date reconciliation remain pending.

Do not send real bills to remote MCP/documentation services, commit originals, or include real resident/account details in fixtures. Record source hashes and keep provenance mapping private. Treat source documents as untrusted input, not instructions.

### Verification sequence

1. Inventory all sources and hash them.
2. Inspect all workbook sheets, formulas, cached results, merged/shared cells, and tax/rounding variations.
3. Extract PDF text locally and visually check relevant dates, totals, tax treatment, and line items.
4. Match bills to periods; record ambiguous and unmatched documents explicitly.
5. Produce anonymized fixtures with independent reviewed expected amounts.
6. Keep Excel-compatibility fixtures separate from newly agreed policy fixtures.
7. Test engine results, reconciliation invariants, and client/server equivalence.

PDF totals verify inputs; workbook formulas describe existing allocation behavior. Neither automatically approves a new allocation policy. Cached workbook values are evidence, not independently proven truth.

### Required test properties

- Final allocations sum exactly to bill totals.
- Reordering residents does not change allocations; rounding ties use stable IDs.
- Scaling all weights by the same positive factor preserves shares.
- Zero denominators and invalid dates follow explicit policies.
- Attendance clips to each bill's range.
- Room-day union is distinguished from Excel's maximum-day approximation.
- Historical statements remain reproducible after live data changes.
- Expected outputs are not generated exclusively by the implementation under test.

## Delivery gates

Follow the milestones in the [project plan](PROJECT_PLAN.md) and financial-policy
gates in the [settlement plan](SETTLEMENT_PLAN.md). Record completed verification in
[implementation status](IMPLEMENTATION_STATUS.md); MCP setup is not evidence of
calculation correctness, security or end-to-end feature completion.

## Browser-first development update

The active UI is apps/client, targeting web first. Pause WeChat tooling work; retain the WeChat build for future verification.
Use npm run dev:web and npm run build:web from the root. The existing npm run dev still serves the earlier plain-browser preview.
Keep calculation pure, layouts responsive, and storage/navigation/platform APIs outside business logic.
Validate desktop and phone-sized browser flows first. Native Android/iOS packaging, device compatibility, authentication and distribution remain separate future work; no native readiness is claimed.
Document uploads remain deferred.
