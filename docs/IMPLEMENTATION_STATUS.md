# Implementation status — business-logic-first web and mobile direction

This is the authoritative capability and verification-evidence record. Requirements
and milestones belong in the [project plan](PROJECT_PLAN.md). This document separates functions,
UI integration, local storage and hosted persistence; none implies the others.

## Implemented

### Free-plan Durable Object gateway — October 24, 2026 (deployed and verified)

Production and the protected staging site run the existing authenticated API inside the
SQLite-backed `HouseholdApi` object, reached through a thin streaming HTTP gateway.
D1 remains the only financial database; no D1 schema or production household change
was needed. Hosted staging payment journeys, native CPU acceptance and the observed
Free quota review now pass. Production deployment, genuine owner reads in two
independent browsers and exact post-deployment preservation checks also pass.
Production native read CPU verification also passes; financial-write acceptance
remains the separately documented staging evidence.

Actual evidence so far:

- A fresh production SQL export was validated against one consistent D1 capture,
  including identity mappings and migration provenance. Household revision **1**,
  **19 periods / 95 categories**, no ordinary bills, payments or transfers, and one
  command receipt were retained. The saved state checksum is
  `448aaa5936f18c095ae40b70fdcceaf90dfad0a5fc1982f10fe365a4014970f8`.
  Private exports, SQL, addresses and source files remain outside Git.
- Staging has separate Worker, SQLite object namespace, D1 and Access resources.
  Its email-code allowlist contains only the approved owner and approved alias,
  mapped to an owner and resident in staging. The original production policy and
  membership mapping remain unchanged. Anonymous requests to the site and three
  protected API endpoints redirect to the expected Access issuer.
- The atomic staging import preserves the original saved JSON exactly. Its revision
  and all financial-state checksums matched the production backup before testing.
  Restore commands reject production IDs, nonempty unrelated targets and mutable
  target configuration changes; identical retries preserve later saved work.
- `npm run deploy:staging` passed **321 application tests**, the web build, Wrangler
  dry run, deployment and anonymous protection checks. Staging version:
  `3bae8dcf-ff52-46f2-bfad-1681e71279f0`. This is the recorded count for the
  initial staging deployment, separate from the later artifact check below.
- A subsequent artifact-stable `npm run deploy:check` passed **354 application
  tests**, the web build and Wrangler dry run. This check made no deployment or
  live-site request. After adding bounded operator-only telemetry pacing, the
  focused hosted-harness suite passed **9 tests**; this later focused run is not
  represented as another full application-suite run.
- `tests/e2e/hosted-staging.js` completed every phase against the protected staging
  site with **90 distinct checks / 165 successful assertions**. The owner and
  resident used genuine Access sign-ins in independent browser contexts with
  separate cookies and draft storage. No authentication bypass was used.
- Hosted evidence covers owner UI creation/editing and resident reload of the same
  saved revision; unpaid finalization followed by provider payment; partial
  reimbursement remaining outstanding until recipient confirmation; reversal and
  retained history; grouped attendance including submitted zero and a leap day;
  grouped provider payments; immutable ordinary/imported snapshots; and imported
  review, finalization, actual-payer recording, owner reconciliation and reversal.
  Sender confirmation, overpayment, resident provider recording and historical
  authority applied to ordinary reimbursements were rejected.
- A real committed provider save whose response was deliberately lost was retried
  from the visible form without another payment or revision. Concurrent stale
  edits retained the draft through reload, refresh, genuine Access logout and
  re-login; the other browser retained its own authenticated session. Resident
  projections restricted attendance inputs and audit history. Five additional
  payment cycles produced **30 representative staging writes** plus authenticated
  reads; these are test ledger entries only, never production household activity.
- Hosted layout checks passed at desktop, **390px and 320px**, including period
  keyboard focus and enlarged text. Private screenshots of the narrow composer,
  resident balances and desktop invoice showed no field clipping or Save/navigation
  collision. Nonblocking visual follow-ups are to consolidate recovery notices,
  bring entered-bill balances higher, and replace opaque room IDs in invoice share
  rows with room names. Screenshots alone do not verify keyboard behavior.
- Native workerd tests exercise the real gateway → object → JWT verification → D1
  path, actual object eviction/runtime restart, CAS conflicts, retry receipts,
  request limits, permissions, storage failure and the $20/$4 payment journey.
  These are local runtime tests, not hosted financial-write evidence.
- Private workbook verification passed **23 tests**. The corrected-source verifier
  passed **20 worksheets including the template / 7 guarded corrections**, with
  original hashes unchanged.

**Staging native CPU acceptance passed.** The accepted report contains **193 native
invocations** from the same deployed artifact: every one of the **176 invocations**
in the paced performance capture, without filtering, plus all **17 successful cold
read invocations** from the earlier correctness capture. The private selection
manifest retains source checksums and event identities. The report has no missing,
conflicting or duplicate samples and no unexpected errors in this acceptance set.

| Execution | Distinct cold activations | Warm reads | Warm writes | Maximum CPU | Overall p95 CPU |
| --- | ---: | ---: | ---: | ---: | ---: |
| HTTP gateway | 8 | 50 | 35 | 4ms | 3ms |
| Durable Object | 14 | 45 | 35 | 142ms | 113ms |

All measured gateway invocations are below 10ms and its overall p95 is below the
5ms target. Object CPU remains below the 1-second target and its separate allowance.
Both execution kinds exceed the required five cold activations and thirty warm
reads/writes. Native wall time is recorded separately; browser elapsed time is not
used as CPU evidence. The paced sample covers each ordinary and imported payment
action required by the acceptance tool.

A broader native GraphQL cross-check reports successful gateway maximum **6.920ms**
and p95 **3.038ms**; object p95 **81.487ms** and p99 **113.780ms**. The object aggregate
does not provide a maximum, so it is not presented as a maximum or substituted for
the per-invocation acceptance capture. The observed October 24 UTC window through
05:02:56 reports **443 Worker requests**, **453 object requests**, **24.0285 GB-s**
object duration, and **1,465 D1 rows read / 172 written**, all below the applicable
Free allowances. No object CPU/memory limit errors or Worker errors were reported.
These are observed usage counters, not a forecast or a guarantee for future load.

The original fast capture remains retained as incomplete evidence; it was not
silently repaired or discarded. Its one canceled read has an unconfirmed cause.
Deliberate 403/422 permission/validation rejections and the 409 stale-write rejection
remain separate correctness evidence; they are not hidden as successful performance
samples. No production test financial writes have been made.

**Production rollout and preservation passed.** `npm run deploy` passed
**356 application tests**, the web build, Wrangler dry run, actual deployment and
all four anonymous Access redirect checks. Deployed version:
`e6adb9a6-b930-40ef-956f-90532854dbd6`. Cloudflare's native script etag matches the
verified staging script exactly; environment-specific bindings remain separate.

The owner opened the production Overview in two independent authenticated browsers
(the in-app browser and Playwright); both displayed all nineteen periods. The
Playwright session, household and correctly headed owner-backup requests returned
HTTP 200; refresh preserved the same revision-1 projection. An initial backup
request without the required `X-Coliving-Request` header received the expected
403 CSRF rejection, followed by success with the required same-origin headers.
Production checks were reads only; staging retains all artificial ledger entries.

The canonical API state checksum matches the pre-rollout checksum recorded above.
A fresh export at **05:13:52.775 UTC** was compared with the pre-rollout export at
**04:53:28.519 UTC** on October 24. Household state, identity mappings and migration
receipts match, and the full SQL exports are byte-for-byte equal (SHA-256
`5321e06b541614744f65b19ca64ffd2fa3ad8c3ab8244b2e58490fee77cf7f29`). The preserved
state remains **revision 1, 19 periods / 95 categories, zero ordinary bills,
payments or transfers, and one command receipt**. The private preservation manifest
and post-refresh screenshot remain outside Git. No database restore or reset was
used.

**Production native read CPU verification passed.** The complete capture contains
**18 invocations**, nine gateway and nine object, all for the new deployed version.
Each execution kind covers five session reads, two household reads and two backup
requests: eight HTTP 200 responses plus the expected missing-header backup 403.
All runtime outcomes are `ok`, with no dropped records, missing CPU/wall/status/
version fields or runtime errors. The integer-millisecond native tail reports
gateway maximum/p95 **1ms** and object maximum/p95 **49ms**, with five gateway and
six object cold activations. No command invocation occurred. This verifies
production reads; it does not represent production financial-write testing.

The newer-version GraphQL cross-check at **05:14:49 UTC** reports eight successful
gateway requests, zero errors and maximum/p95 **1.791ms**, preserving the greater
precision than the tail's integer milliseconds. Its object aggregate is empty/
lagging and unavailable, not zero CPU or zero use; the nine complete native object
invocations provide the object read evidence. The final observed usage snapshot at
**05:15:10 UTC** reports **452 Worker requests**, **453 object requests**,
**24.668805248 GB-s** object duration, **1,480 D1 rows read / 172 written**, zero
reported Worker errors and object CPU/memory-limit errors, and zero object SQLite
rows read/written. Reported usage remains below Free allowances. Native GraphQL
counters show sample interval 1 but can lag recent requests; the object count has
not yet reflected every production read. No missing group is interpreted as zero.

This is independent-browser verification, not physical-device acceptance. Only one
owner login and one resident login were provisioned: mixed ordinary owner payers
and an unrelated third authenticated actor remain covered by local/native tests,
not by these hosted journeys. Physical iPhone/Android and uncoached usability checks
remain separate. The private hosted report and captures are retained outside Git.

### Run instructions and deployment tooling — October 24, 2026

The README now documents both dependency installs, explicit synthetic local startup,
private workbook prerequisites and the separate hosted household. Routine deployment
is one command, `npm run deploy`; `npm run deploy:check` runs its prerequisites,
application tests, web build and Wrangler dry run without publishing. The account is
pinned in configuration. Deployment does not install packages, apply migrations,
import/reset records, change Access/billing or run Git operations.

After an actual deployment, four anonymous requests must redirect to the configured
Access sign-in endpoint. Failure exits unsuccessfully and distinguishes a completed
deployment from a failed protection check. These probes cannot prove authenticated
saving, cross-device behavior or Free-plan CPU headroom.

Recorded verification for this tooling change:

- `npm run deploy:check` passed end to end: **277 application tests**, web build and
  Wrangler dry run. The 21 new deployment tests include injected actual-deploy paths,
  stop-on-failure behavior, missing prerequisites, literal paths containing spaces,
  rejected redirects and bounded requests. No live deployment or probes were run.
- `npm run verify:workbook`: **23 passed**. The corrected-source verifier passed
  **20 worksheets including the template / 7 guarded corrections**, with original
  source hashes unchanged.
- Documentation links and the candidate Git changes were reviewed for private data,
  credentials and generated artifacts. Whitespace checks respect existing CRLF files.

The 40 browser checks and hosted sign-in/migration evidence below remain dated
October 23; they were not rerun for this documentation/tooling change. The live
household and its backups were unchanged. Previously recorded Free CPU and live
workflow limitations remain open.

### Shared Cloudflare service and migration preparation — October 23, 2026

**Hosting, verified remote migration and real owner sign-in are complete. Free-plan
CPU headroom and live financial-write/cross-device acceptance remain unresolved.** This
milestone supersedes earlier metadata-only/no-authentication
implementation statements below. It does not declare production readiness. Older
results remain evidence for their named local milestones.

The production client uses the same-origin API and cannot select a synthetic dataset
or simulated account. The Worker verifies the Access RS256 signature, issuer,
application audience, expiry and subject, then resolves a privately allowlisted email
to an existing member. The initial approved mapping is the real owner only; the other
three current residents remain in the financial roster without sign-in access until
their real addresses are mapped. Historical identities do not become login accounts.
Dummy `.test` emails and `demo-only` remain explicitly local examples in the README.

D1 migration 0002 adds the validated household aggregate, identity mappings and
migration receipts. The first shared repository stores schema-5 state as JSON with
a 1,800,000-byte cap; it is not the normalized business-table design from earlier
plans. Commands run through the existing application engine and conditionally update
the household at its reviewed revision. A successful command saves its financial
changes, snapshots, history and retry receipt together. Stale revisions and failed
storage retain client drafts; interrupted responses reuse the same submission ID.

The API derives actor/household from verified identity, limits accepted commands and
request size, enforces same-origin mutations, and returns non-cached actor-specific
views. Residents receive charge transparency and their own private inputs, not the
raw aggregate, private source baselines, other residents' inputs or unrelated audit
history. A full backup endpoint is owner-only. No public seed, full-state upload,
local reset or private workbook loader is enabled in shared mode. Existing ordinary
and imported payment/confirmation permissions remain separate and unchanged.

The local backup page reads the saved browser envelope without writes or upgrades.
Its SHA-256 manifest also covers separately exported tab-local recovery copies.
Offline preparation preserves the original envelope and all IDs, source baselines,
snapshots, ledgers and command receipts. An initial import is guarded by a stable
source/mapping receipt and never overwrites different existing data. Ordered 30KB
SQL chunks keep each statement below D1's 100KB limit; the temporary-purpose staging
table is created and removed inside the same atomic file import. No local browser
data is deleted. Draft recovery artifacts remain local and require review before use
on a new origin; they are never automatically submitted as financial work.

Recorded verification on October 23, 2026, during shared-service implementation:

- `npm test`: **256 passed** in the final run, including **12 migration
  tests**. Coverage includes signed/forged/expired identity verification, command
  permissions and projections, atomic revision/retry behavior, migration preservation,
  owner-only mapping, duplicate receipts, SQL rollback and oversized/Unicode imports.
  Three final projection-cache tests cover exact state/verified-actor isolation and
  defensive cloning, alongside the source/calculation cache checks.
- `tests/e2e/shared-household.js`: **40 checks passed** against the isolated loopback
  shared-client host and production build. It covers all 19/95 projected records,
  desktop/390px/320px layout and keyboard selection, no IndexedDB use or demo switch,
  failed saves, lost-response retry, stale imported edits, retained drafts,
  restricted resident views, changed-account rejection and late read replies after
  logout. This is not itself a real Access or remote D1 test.
- The actual downloaded browser backup passed integrity and domain validation:
  **schema 5, revision 1, 19 periods / 95 categories**, one command receipt and zero
  ordinary bills, finalized snapshots, payment/transfer records or recovery copies
  in that exported tab. The saved aggregate is **115,262 bytes**. The original
  browser and original backup remain intact; no missing work was invented.
- The actual backup was imported into an isolated local Wrangler D1 database using
  a clearly marked non-login test identity. A forced failure after the household
  insert rolled back every household, mapping, receipt and staging write. Clean
  import and duplicate retry both passed. Exact state, every collection checksum,
  snapshots, ledger totals and command receipts matched the original export. The
  largest generated SQL statement was **30,092 bytes**; no staging table remained.
- `npm run verify:workbook`: **23 passed**. The corrected-source verifier passed
  against **20 worksheets including the template / 7 guarded corrections**. The web
  build passed; the earlier Wrangler deployment dry run passed before provisioning.
- The Free account's APAC D1 database has migrations 0001/0002 applied. The actual
  saved household was imported remotely and verified against the exact prepared
  state checksum: **19 periods / 95 categories, revision 1**. A repeated remote
  import left exactly one household, one owner identity, one migration receipt and
  zero staging tables. Private evidence is retained in the migration artifacts.
- The webpage is deployed at
  [coliving-calculator.yujinyang1998.workers.dev](https://coliving-calculator.yujinyang1998.workers.dev).
  Worker-level Access protects all traffic with a 24-hour session and the existing
  Cloudflare account identity provider. Anonymous page, session, household and backup
  requests redirect to Access. Real owner sign-in now loads the correct primary-owner
  household with all 19 periods / 95 categories. Refresh works, and exact D1 state
  equality was checked again after login; authentication did not alter financial
  records. A runtime signing-key request redirect issue was fixed before this check.
- Final deployment version `0b50d108-bc16-4295-baff-1612061d1330` includes bounded
  source/calculation caches and a defensively cloned view cache keyed by exact saved
  state plus verified actor. Final real-household reads returned HTTP 200 with
  outcome `ok`: **cold 64ms CPU / 707ms wall**, then **warm 11ms / 530ms** and
  **warm 11ms / 523ms**. This supersedes earlier deployment measurements. All three
  remain above the documented Free 10ms CPU allowance despite succeeding. No claim
  is made that all commands fit the Free allowance or have sufficient headroom.
- An isolated local command benchmark reported approximately **14.67ms median /
  18.7ms p95**. This is local command timing, not measured live Worker CPU. Real
  financial writes were deliberately not exercised against the migrated household
  so the source baseline stayed intact. After the final deployment and read checks,
  exact remote state equality still passed: **revision 1, 19 periods / 95 categories,
  one identity, one migration receipt and zero staging tables**. Payment records,
  test bills and invented reimbursements were not added during live verification.

The remaining hosted acceptance gates include real authenticated financial commands,
logout/relogin, cross-device saving and adequate Free-plan CPU headroom. Account
onboarding, deployment, private identity mapping, import, post-import checksum
verification, real owner sign-in and refresh have completed. The measured over-budget
reads are a known limitation, not a passed performance gate. No paid upgrade was
enabled. Shared saves are visible on load/reload, with no live push subscription
or automatic offline-write queue. Physical iPhone/Android and uncoached usability
checks remain separate. [Cloud setup](CLOUD_SETUP.md) owns the operator procedure.

### Editable imported household — October 19, 2026

This is the current local workbook experience. It supersedes the read-only
History/New bills switch, transient-only workbook records, and schema-version
statements in the older milestones below. Prior evidence remains historical.

The default local app shows the configured real household and imports all **19
corrected statement periods / 95 category records** into a separate saved dataset.
A single period picker contains imported statements and newly entered billing
months; new entry retains its independent Singapore month. Current residents have
simulated sign-in choices, while former residents retain historical identities
without gaining accounts. Existing ordinary bills, payments, snapshots, presets,
command receipts and the separate synthetic dataset survive the schema-5 upgrade.

Owners can correct recorded amounts, multipliers, evidenced provider dates and
attendance counts with reasons. The normal interface retains exact source periods,
credits, original/corrected inputs, room breakdowns and reconciliation differences.
Historical counts never become invented attendance dates. Shared rooms remain
combined until an owner explicitly chooses named occupant weights for invoice review.

Provider invoice groups use evidenced control totals or an explicitly reviewed
proposal. Exact net room proportions, including credits within a positive invoice,
are normalized to the reviewed provider total and reconciled into member cents with
largest-remainder rounding. Changing an established provider total or category
coverage requires a reason. Review and publication stay explicit. Finalization locks
its immutable claim and the period's shared counts; unrelated draft charges remain
editable. Editing a form does not silently publish its saved predecessor.

A full historical provider payment requires the actual payer and actual date;
neither defaults to the recording owner or today's date. An owner may reconcile a
past partial transfer against funded imported claims, explicitly identifying sender,
recipient, date, allocations and evidence. **Owner reconciled** records differ from
recipient-confirmed receipts. Reasoned reversals retain history and leave charge
snapshots untouched. Ordinary new-bill sender/recipient permissions are unchanged.
Imported claims, payments and reconciliations remain separate from ordinary ledgers.

Saved imports work when the private source is unavailable. First initialization still
requires verified local extracts and never substitutes fictional data. Refreshing a
changed source offers an explicit comparison; identical normalized content does not
create review noise from a file-hash-only change. Owners can accept an unlocked source
with or without local edits, or keep the saved version with a reason. A finalized
period can only keep its saved version; this acknowledgement allows its remaining
drafts to proceed without rewriting the earlier snapshot. Missing source periods also
remain saved and reviewable. Reset restores corrected imports only in the chosen real
dataset and signs out.

Residents can inspect all charge/room breakdowns, but see only their own recorded
counts. Private source inputs, correction history and unrelated transfer details stay
out of resident projections. These are browser-local simulated roles, not secure
multi-user authentication; shared cloud storage, refunds and native release remain
outside this milestone.

Final verification on October 19, 2026:

- `npm test`: **203 passed**. Coverage includes schema migration, immutable imported
  claims, signed credits, exact room/member reconciliation, actual-payer permissions,
  owner reconciliation/reversal, missing-source acknowledgement, storage/recovery and
  input synchronization, alongside the existing billing and settlement tests.
- `npm run verify:workbook`: **23 passed**. The corrected-source verifier also passed
  against **20 worksheets / 7 guarded corrections**, with original file hashes unchanged.
- A private in-memory domain check matched all **19 periods / 95 categories** and
  finalized **32 evidenced provider invoices** with explicit test weights, exact cents
  and no fabricated payments.
- `npm run build:web`: passed after the final input synchronization and unknown-provider-
  date wording changes. The production scan found no private resident-name literals
  in **24 text bundles**; private extracts and screenshots remain ignored.
- **949 browser checks passed across 17 disposable Chromium journeys** after the final
  application changes. Existing read-only workbook journeys were updated to exercise
  the populated editable interface; they were not skipped.

| Browser journey | Passed checks |
| --- | ---: |
| Populated workbook workflow and all 19 source periods | 263 |
| Imported storage, v4 upgrade, failures, offline use and reset isolation | 40 |
| Imported desktop, 390px, 320px, keyboard and enlarged text | 44 |
| Changed-source review after partial finalization | 9 |
| Rapid date entry followed immediately by Save | 3 |
| Rapid amount entry followed immediately by Save | 1 |
| Ordinary monthly workflow | 53 |
| Grouped invoice workflow | 55 |
| Grouped attendance | 29 |
| Provider payment and reimbursement actions | 24 |
| Invoice allocation review | 21 |
| Ordinary browser storage and migration | 26 |
| Reusable billing inputs | 83 |
| Mobile usability | 112 |
| Routed pages | 61 |
| Date selection | 99 |
| Preview resilience, recovery and conflicts | 26 |

The imported journey verifies rapid count/amount corrections with reasons, explicit
shared-room weights, reconciled finalization, a selected former resident as actual
provider payer, partial historical reconciliation, overpayment rejection, resident
privacy, refresh/login persistence and reasoned transfer/provider reversal. An ordinary
new invoice still saves and finalizes beside the imports. The source-review journey
retains a finalized snapshot while acknowledging changed source data and finalizing
another draft in that period.

Verification exposed delayed uni-app input delivery: typing a last digit or an invalid
date and immediately pressing Save could previously submit the prior model value.
Date and financial fields now synchronize the visible current-route input on blur,
including blank values, before Save. Independent immediate-Save regressions pass for
dates and amounts; the imported journey also checks the latest count and partial
allocation. Browser state polling was corrected to import the store before polling a
synchronous predicate, so transaction and model waits test completion rather than a
pending module-loading promise.

Private screenshots under `.private/verification/ui/` include populated Home at
1440px/390px/320px, a 390px viewport, invoice review at 320px, a payment form at 390px,
a partial-transfer form at 320px and enlarged correction text. Visual inspection found
no horizontal clipping in these views; controls and sticky actions remained reachable.
These are Chromium viewport and keyboard checks. Physical iPhone/Android testing,
uncoached user testing, secure shared authentication/storage and native packaging are
still separate acceptance work. Standalone refunds and split provider funding remain
outside the implemented settlement model.

### Repeated input, reusable invoices and direct actions — October 19, 2026

This section supersedes manual re-entry behavior and schema-version statements in
older milestone records below. It describes the current local implementation;
prior test counts remain historical evidence for their stated phases.

Fresh invoice drafts reuse the one distinct operational service period in the
selected month, with visible source attribution. Different periods produce labelled
choices. Manual input and retained drafts win; only untouched autofill follows a
month change. Custom charge rows keep independent provenance. Workbook statement
periods never become inferred service dates.

Operational invoice details offer **Repeat invoice**. New invoice/charge IDs and the
next billing month are prepared with ordered categories, GST and participant choices.
Amounts remain variable unless explicitly saved as fixed; variable rows offer the
previous amount as a shortcut. The latest saved amount travels with its saved GST
basis and settings. Corrections to the latest draft update that reusable input;
edits to an older invoice do not roll newer preferences back. Roster changes require
review. Proposed next-month periods preserve month-end and fill only empty endpoints
when explicitly chosen. Existing unfinished work offers Continue draft or Start
repeated invoice. Repeated drafts start unpaid with missing attendance and no copied
payments, references, snapshots or reimbursements.

Own submitted attendance with identical endpoints can prefill a pristine draft,
including a zero-day answer and a resident's finalized source records. Provenance is
visible; conflicting answers require a choice. New bills remain unsubmitted until
Save. A completed batch refreshes pending targets only when another task opens;
an active edited batch stays frozen. Mark time away now has an unchecked **I was
home on all other days** option, with the resulting count previewed inside the same
sheet. Another resident's owner correction remains individual and reasoned.

Home's room-share/payment-mismatch actions focus the applicable control. Named room
weights may be copied from another category only for matching occupants, with preview
and explicit Save. Pending transfers covering each outstanding bill make View pending
transfer primary; Record another transfer remains available. Debt changes only after
the recipient confirms, under the existing correction and permission rules.

At this milestone household schema **4** added (superseded by schema 5 above) versioned entry presets and ordered invoice/preset row
associations. The v3 upgrade adds an empty preset collection without changing prior
financial records or command receipts. Invoice creation and repeat preferences commit
atomically with revision, source-fingerprint and retry checks. Presets are owner-only
and household/dataset scoped. Recoverable drafts retain IDs, source attribution and
manual/autofill intent; legacy v1 recovery clears unrelated optional metadata. Saving
an unrelated invoice no longer marks an unfinished composer as completed.

Current automated evidence:

- `npm test`: **183 passed**, covering period conflicts and manual overrides, leap and
  month-end suggestions, fixed/variable amounts, coherent latest settings, migration,
  duplicate retries, attendance conflict/zero/privacy cases, direct-action policies
  and new recovery metadata, alongside the existing billing/settlement invariants.
- `npm run verify:workbook`: **23 passed** against the local private extracts.
- `npm run build:web`: passed after the final keyboard-focus correction.
- Privacy scan: **246 source/test/document/configuration files and 24 production text
  bundles** contained no private resident-name or source-hash literals. Five edited
  documentation files have no missing relative links. Whitespace checks passed while
  respecting the repository's existing CRLF files.
- **589 browser checks passed** across eleven current Chromium journeys:

  | Journey | Checks |
  | --- | ---: |
  | `tests/e2e/reuse-billing.js` | 83 |
  | `tests/e2e/date-selection.js` | 99 |
  | `tests/e2e/payment-actions.js` | 24 |
  | `tests/e2e/mobile-usability.js` | 112 |
  | `tests/e2e/monthly-workflow.js` | 53 |
  | `tests/e2e/invoice-workflow.js` | 55 |
  | `tests/e2e/attendance-groups.js` | 29 |
  | `tests/e2e/invoice-review.js` | 21 |
  | `tests/e2e/preview-storage.js` | 26 |
  | `tests/e2e/preview-resilience.js` | 26 |
  | `tests/e2e/routed-pages.js` | 61 |

  The new journey exercises conflicting/unique periods, retained/manual dates,
  unfinished-draft choices, fixed/variable amounts, custom GST/participants, leap
  month-end suggestions, roster/source review, stable preset IDs, unpaid/missing
  attendance defaults, immutable source snapshots, agreeing/zero/conflicting attendance,
  frozen targets, the time-away option, room-share copying, pending transfer coverage,
  native keyboard controls and mounted legacy-cache recovery through explicit Save.
  Actual IndexedDB quota failure rolls back both invoice and preset; retry saves both
  once. Schema migration, stale revisions, logout/login, recovery and reset isolation
  remain covered. Synthetic test records are isolated from the user's saved datasets.

  Screenshots of the repeated composer were inspected at 1440px, 390px, 320px and
  320px with doubled text. No horizontal page overflow; phone Save stays above
  navigation and controls remain reachable. Evidence images stay under ignored
  `.playwright-mcp/`. They depict disposable synthetic accounts, not real workbook data.

  Two intermediate date-journey runs reported unexpected navigation at the invalid-date
  Save assertion; the cause was not established. Diagnostic runs and the final fresh
  frozen-code rerun rejected the invalid date. The journey now explicitly verifies
  that the revision and saved bill records stay unchanged, as well as checking focus.
  No speculative date-input patch was made. Verification also found and fixed an
  unrelated-invoice save marking an unfinished composer clean, and missing focus on
  custom review buttons. The routed-page journey now explicitly closes shared settings
  before keyboard navigation. An obsolete pre-login `household-preview.js` journey is
  retired with an execution guard; its old private-charge expectation conflicts with
  approved charge transparency. Current monthly/invoice/attendance journeys replace it.

Completed-task interaction checks (a field entry counts as one action; passive review,
scrolling and verification-only explorations are excluded):

| Task | Previous path | Current exercised path |
| --- | --- | --- |
| Bill with one known service period | Re-enter/select the service endpoints | **3 actions:** Add bill, amount, Save; **0 calendar actions** |
| Repeat with one variable amount | Rebuild charge rows and shared/custom settings | **4 actions** with a proposed period: Repeat, variable amount, choose proposed dates, Save; fixed amount/GST/participants need no re-entry |
| Later bill with matching attendance | Select the resident's dates again | **2 actions:** open matching task, Save |
| Time away from missing attendance | Leave the sheet to choose Every day, then reopen | **6 actions:** open, opt in to home on other days, first date, last date, Apply, Save; **1 sheet, 0 reopen actions** |
| Home blocker | Navigate to an invoice and locate its settings | **1 action** opens/focuses the applicable field |

The previous paths are based on the preceding UI/code, not an instrumented historical
timing study. No numeric before-count or measured percentage improvement is claimed.
Draft replacement, conflicting sources and changed rosters intentionally add review.
Physical iPhone/Android and uncoached owner/resident usability testing remain separate
acceptance checks; desktop browser emulation does not establish those results.

### Date selection and interval attendance — October 19, 2026

Service periods now use one range calendar with visible Start/End controls, a
highlighted interval and an inclusive day count. Selecting Start advances to End;
selecting End returns to the draft without an extra confirmation. End-only editing
and typed YYYY-MM-DD entry remain available. Billing-month selection uses the shared
phone sheet, with keyboard activation, bounded year navigation and focus return.
Payment and transfer dates have Today/Yesterday shortcuts in Singapore time.

Attendance now offers Mark time away and Mark days present by first/last date, with
a preview of changed and remaining present days. Apply edits only the current draft;
the existing Save submits separate canonical records for the selected matching bills
atomically. An empty missing submission does not imply presence or activate No days.
Explicit zero, needs-review, present/absent equivalence and individual reasoned owner
corrections remain distinct. History and fixed-charge attendance rules are unchanged.

Date format hints persist. Ordinary typing errors wait for blur; explicit Save errors
remain visible and announced when focus returns to the invalid native input. Save
focuses the invalid endpoint rather than always Start. Form validation uses the same
date bounds as the picker, including provider payments and reimbursement dates.

Browser verification exposed a cross-month navigation reset caused by fresh Date
objects passed to PrimeVue bounds; stable computed bounds fixed it. Review also found
and corrected Save-focus error suppression and parent validation that accepted dates
outside the displayed bounds. These findings are covered by the date/browser checks.

Fresh evidence for this refinement:

- `npm test`: **151 passed**, including inclusive range edits, missing/zero states,
  deferred versus explicit-Save date feedback, Singapore shortcuts and month bounds.
- `npm run verify:workbook`: **23 passed** against local private extracts.
- `npm run build:web`: passed after the final date-validation corrections.
- A scan of **225 source/test/document/configuration files and 24 production text
  bundles** found no private resident-name or source-hash literals. Screenshot
  evidence remains in ignored local directories; no user records were changed.
- **392 browser checks passed** in isolated Chromium contexts:

  | Journey | Checks |
  | --- | ---: |
  | `tests/e2e/date-selection.js` | 98 |
  | `tests/e2e/payment-actions.js` | 24 |
  | `tests/e2e/mobile-usability.js` | 112 |
  | `tests/e2e/invoice-workflow.js` | 55 |
  | `tests/e2e/attendance-groups.js` | 29 |
  | `tests/e2e/monthly-workflow.js` | 53 |
  | `tests/e2e/invoice-review.js` | 21 |

  The date journey covers desktop/390px/320px, same-day/leap/year-rollover ranges,
  cross-month navigation, end-only keyboard editing, native input error associations,
  failed-Save focus, year bounds, and month sheet Back/focus. At 320px and doubled
  text, the final calendar row and inclusive summary remain reachable by scrolling.
  Inspected screenshots include the 390px service range, 320px attendance preview
  and enlarged-text range before/after scrolling. A ten-day absence requires two
  date activations, one month navigation, Apply and the existing explicit Save.
  Grouped saves, zero attendance, owner corrections, retained drafts and the full
  billing/payment/receipt workflow passed. Provider/transfer date checks also verify
  deferred typing feedback, blur errors and blocked out-of-range submissions.

  An intermediate run overlapped development hot reload and was discarded; the
  frozen-code rerun passed. Test contexts create only disposable synthetic records.

The following phone-web section records the preceding phase's evidence; its counts
predate this date-selection refinement. Physical iPhone/Android and screen-reader
verification remain outstanding under the same acceptance procedure.

### Phone-web usability and draft recovery — October 19, 2026

Phone forms now use at least 16px editable text, 48px primary actions, safe-area
spacing and a keyboard-aware Save bar. The VisualViewport adapter hides phone
navigation when an editing keyboard occupies the screen and keeps focused fields
above the visible action area. Small toolbar movements and pinch zoom do not count
as keyboards. Navigation height is measured, and input wrappers grow with enlarged
text instead of clipping it inside a fixed line box. User zoom remains enabled.

Shared charge settings, per-charge exceptions and service/payment calendars use one
dialog surface: a bottom sheet on phones and a centered dialog on desktop. Focus stays
inside the active surface and returns to its trigger; background content is inert and
scroll position is restored. Back dismisses the top sheet first, Forward does not reopen
a stale calendar, and navigation releases the old surface. Retained uni-app pages no
longer create duplicate teleported dialogs. Invoice cards link to the applicable
attendance, room-share, funding-mismatch, allocation-review or payment action.

Unsubmitted invoice, attendance, bill-edit and payment/transfer inputs have a separate
versioned sessionStorage recovery cache, scoped by dataset, household and account.
After refresh and sign-in, Restore or Discard is explicit. Restoration never commits a
command. Retry IDs and reviewed payment targets remain intact; changed saved data needs
review, including the payment form's own target/amount review. Completed scopes are
removed without clearing unrelated work. Logout/reset clear relevant copies, and copies
expire after seven days. Malformed shapes and dates fail visibly. Roles, authentication,
workbook responses, full household state and finalization/receipt-confirmation targets
are excluded. Closed-tab recovery depends on the browser restoring its session storage.

Fresh evidence on October 19:

- `npm test`: **138 passed**, including 11 dialog/history tests, 11 recovery tests,
  keyboard geometry, direct-action routing and the existing calculation/permission/
  settlement invariants.
- `npm run verify:workbook`: **23 passed** against local private sources.
- **372 browser checks passed** in disposable Chromium 155 contexts:

  | Journey | Checks |
  | --- | ---: |
  | `tests/e2e/mobile-usability.js` | 112 |
  | `tests/e2e/invoice-workflow.js` | 55 |
  | `tests/e2e/payment-actions.js` | 14 |
  | `tests/e2e/attendance-groups.js` | 29 |
  | `tests/e2e/preview-storage.js` | 25 |
  | `tests/e2e/preview-resilience.js` | 26 |
  | `tests/e2e/workbook-storage.js` | 40 |
  | `tests/e2e/invoice-review.js` | 18 |
  | `tests/e2e/monthly-workflow.js` | 53 |

- Desktop, 390px and 320px layouts, 44px calendar targets, focus trapping/return,
  nested Back/Forward, route/content consistency, a simulated reduced VisualViewport,
  and 200% text were checked. A visual audit found vertically clipped enlarged inputs;
  the repaired amount field has 32px text and a 48px line/inner height. Fresh normal
  390px/320px and enlarged-text screenshots were inspected. Keyboard simulation verifies
  our layout logic, not a physical browser's keyboard.
- Recovery journeys cover account isolation, stable IDs, explicit-save-only persistence,
  malformed cache rejection, storage quota failure retaining inputs, and stale provider
  payments remaining blocked until their specific review. The existing owner/resident
  journeys still cover exact totals, finalization, later funding, partial transfer,
  recipient confirmation and correction. An initial resilience run was interrupted by
  development hot reload; its unchanged rerun passed all 26 checks.
- `npm run build:web`: passed. A scan of **218 source/test/document/configuration files
  and 24 production text bundles** found no private resident-name or source-hash literals.
  Local screenshots and private extracts remain ignored.

Physical iPhone Safari, Android Chrome, VoiceOver and TalkBack have **not** been verified.
The [engineering acceptance procedure](ENGINEERING_PLAN.md#phone-web-interaction-and-acceptance)
records the remaining device and uncoached owner/resident task checks. No usability-study,
offline installation, shared-storage or real-authentication claim is made. The live width
preview remains a local browser simulation. No household test records were added to the
user's dataset.

This section supersedes the earlier refresh-loses-all-unsaved-input behaviour below;
the IndexedDB operational envelope and explicit-save billing rules are unchanged.

### Compact invoice entry and direct billing actions — October 16, 2026

One composer now handles individual bills and grouped invoices. Owners enter shared
service dates, participants and GST basis once, add charge rows, and expand per-charge
exceptions when needed. Unpaid is the default; choosing “I paid” exposes its date and
optional reference. An explicit shortcut fills the billing month's dates. The operational
month starts in the current Singapore month and remains independent of historical-period
navigation. Home and Bills expose Add bill, including in History. A single sticky total
and Save action sits above phone navigation, with inline errors and retained drafts.

Saved invoices appear as one card and open a summary with individual allocations,
ready/incomplete/finalized/unpaid counts, editable draft charges and direct next actions.
Existing bill-detail links still resolve to their charge. Shared-room setup names the
occupants and offers an explicit equal-share shortcut. Ready charges can be finalized
together from invoice detail or monthly allocation review; the locking consequence is
visible beside the action and incomplete charges remain drafts. Retained unsaved charge
edits block finalization. Stale reviewed selections require explicit review of current
allocations before retrying.

Attendance groups use identical inclusive service dates for one resident, even when bills
belong to different billing months. Missing/review-needed records are initially selected;
submitted attendance requires explicit replacement selection. Conflicting retained dates
require review. Every day, No days and Choose dates keep one canonical selection and an
explicit Save. Owners correcting someone else's attendance still act on one bill with a
reason. Fixed charges, finalized records and historical manual counts are not grouped.

Provider-payment forms start from the specific invoice, freeze its selected unpaid charge
IDs and exact total, and preserve previously recorded payers. Reimbursement forms start
from a recipient's balance with full bill allocations prefilled; changing allocations
supports partial transfers without entering a duplicate total. Pending transfers remain
visible and outstanding. Only recipients confirm; correction reasons and history remain.

At this milestone the household schema became version 3 (superseded by version 4 above).
Its additive v2-to-v3 step adds invoice metadata
containing a stable ID and ordered child bill IDs. Existing standalone bills stay
standalone; v1 manual-count migration remains a separate preceding step. Bills retain
their amounts, dates, participants, attendance, snapshots and settlement identities.
Invoice totals sum per-charge reconciled cents, including separate GST rounding. Invoice
creation, month changes, grouped attendance, selected finalization and selected provider
payments commit as single revision-checked commands. Invalid selected children abort the
whole action; retries reuse command receipts. An invoice's month changes all draft
children together and locks once any child finalizes. Saved charges cannot be regrouped.

Fresh verification for this milestone:

- `npm test`: **113 passed**. Includes three attendance-group helpers and 18 new invoice
  tests for staged migration, atomic rollback, exact GST cents, selected targets,
  different payers, immutable snapshots, permissions, privacy and duplicate retries.
- `npm run verify:workbook`: **23 passed**; corrected private history remains separate.
- `tests/e2e/invoice-workflow.js`: **55 browser checks passed** for shared defaults,
  per-charge overrides, exact GST totals, mixed readiness and payers, grouped attendance,
  partial reimbursement, receipt confirmation and reload. Desktop/390px/320px layouts,
  sticky Save and both shared/override calendar dialogs were verified. At 320px the
  calendar shows seven 44px day targets, traps keyboard focus and restores it on Escape.
- Workbook regression journeys passed: **199** workflow, **40** dataset/source-storage,
  and **41** responsive-layout checks. Expectations use runtime private extracts.
  Manual operational-month choices and unsaved composer month/amount survive History
  navigation independently; History Add bill is available only to owners.
- `tests/e2e/routed-pages.js`: **61 browser checks passed**, including invoice routes.
- `tests/e2e/preview-storage.js`: **25 browser checks passed**. Actual IndexedDB schema-2
  migration preserves manual snapshots, payments, confirmed transfer history, command
  receipts, revision and dataset generation through reopen. Batch quota failures and
  invalid second targets save no partial children, payments, snapshots or audit records;
  retries commit once and stale batches cannot overwrite saved data.
- `tests/e2e/monthly-workflow.js`: **53 browser checks passed**; the individual bill
  journey, provider funding, partial receipt confirmation/reversal and responsive routes.
- `tests/e2e/preview-resilience.js`: **26 browser checks passed** for retained drafts,
  stale revisions, storage failures and recovery through the current invoice UI.
- `tests/e2e/attendance-groups.js`: **29 browser checks passed** for conflicting retained
  dates, submitted zero, explicit replacement, cross-month matching, period changes,
  individual owner corrections, stale review, leap-day keyboard selection and phone targets.
- `tests/e2e/payment-actions.js`: **14 browser checks passed**, including retained
  provider-payment scope, recipient drafts, zero exclusions, pending visibility and
  direct receipt focus. Transfer forms were inspected at 390px and 320px.
- `tests/e2e/invoice-review.js`: **18 browser checks passed** for explicit inline room
  shares, fixed-charge readiness, paid-draft mismatch corrections, retained invoice-month
  input and monthly finalization safeguards/reconciliation.
- `npm run build:web`: passed after final UI refinements. An earlier simultaneous
  build hit a Windows output-directory lock; the final isolated build completed with
  exit code 0. No dependencies or production services were added.
- Privacy scan: **132 source/test/document/tool files and 24 production text bundles**
  contained no private resident-name or source-hash literals. Runtime private extracts
  and local screenshots remain excluded from distributed application assets.

The eleven repeatable browser journeys above passed **561 checks** in total. The
live phone wrapper and form were also visually inspected. These are responsive web
checks, not physical-device or native-package certification.

All browser journeys use disposable contexts or randomly named databases and preserve
the user's saved household. This section supersedes the earlier one-bill entry and
individual-only review steps below. The pure calculation engines, read-only workbook
history, separate real/synthetic datasets and local simulated authentication remain.

### Persistent live mobile preview — October 16, 2026

The development-only `apps/client/mobile-preview.html` entry embeds the existing local
app in a fixed-width frame. Its native selector offers 320/390/430px widths and retains
the selection in the URL, independent of temporary browser viewport controls. Opening
a separate preview tab leaves an existing tab's in-memory form and sign-in untouched.
The iframe uses normal local sign-in and the same browser's saved household records;
Refresh still clears the iframe sign-in session. The October 19 recovery feature above
supersedes the original loss of all unsaved form inputs.
The wrapper suppresses the desktop scrollbar gutter inside its frame so a 320px phone
still has 320 CSS pixels available, matching mobile overlay-scrollbar behavior.

Verified the live endpoint returns HTTP 200, the app signs in and opens Add bill,
the frame measures exactly 320px and 390px, navigation to Bills retains the frame, and
390px survives wrapper reload. No business commands or saved household edits were made
for this verification. This is responsive browser viewing, not a native mobile package.

### Real household and corrected history as the default — October 15, 2026

Historical record: editable imports, unified navigation and persisted source baselines
now supersede the read-only/transient restrictions described in this section.

The local webpage now opens the verified private workbook household, with the explicitly
configured primary owner and current named residents. Home and Bills default to the
earliest of 19 historical periods, beginning January 14, 2025. Statement dates remain
separate from evidenced provider service dates. Period rosters preserve the former and
replacement occupant instead of treating the worksheet row as a resident identity.

The normal interface shows corrected category amounts and multipliers, named combined
room allocations, and household totals with unallocated invoice differences retained.
Owner disclosures retain original inputs, room totals, correction reasons and worksheet
annotations. Historical attendance displays recorded counts, never fabricated dates.
Residents can see everyone's room charges and only their own attendance inputs.

History is read-only and creates no bills, provider payments or reimbursement debts.
The History / New bills switch retains the operational workflow. New room-based bills
require explicit weights for named roommates; a combined historical room amount never
chooses those weights. Accounts, navigation, attendance and charges use consistent real
identities loaded locally, with no real names or financial fixtures compiled into the app.

Real operational records use a separate IndexedDB dataset. Existing synthetic work is
preserved under developer tools; switching signs out, and resetting affects only the
selected dataset. Explicit operational changes and household identities are saved.
Historical responses remain transient and reload from the verified private source;
missing or stale extracts show recovery guidance and block writes without sample fallback.
Local role checks remain a simulation, not secure shared authentication.

Verification on October 15, 2026:

- `npm test`: **90 passed**. Includes stable identities, current/former occupants,
  historical privacy, source failure behavior, empty operational initialization,
  exact corrected totals, credits and reconciliation differences.
- `npm run verify:workbook`: **23 passed**. Twenty original worksheet cache comparisons
  plus three private integration tests covering all 19 corrected historical periods,
  multipliers, counts, original evidence, rollover, owner configuration and local access.
- `tests/e2e/workbook-workflow.js`: **190 browser checks passed**. Traverses all periods
  and category totals, owner/resident history views, retained selection and detail Back;
  then creates a new real-household bill, supplies named weights, finalizes unpaid,
  records provider payment and partial reimbursement, confirms and reverses receipt.
  A second new bill saves actual calendar attendance for all four current accounts
  and finalizes reconciled individual charges. Refresh, login and retained drafts pass.
- `tests/e2e/workbook-storage.js`: **40 browser checks passed**. Verifies database
  isolation, existing synthetic data preservation, saved role changes, refresh/login,
  quota failure, stale/unavailable sources, recovery and isolated reset.
- Existing synthetic journeys rerun: **147 checks passed** across monthly workflow,
  protected/public routes, transactional storage and persistence resilience.
- `tests/e2e/workbook-layout.js`: **41 browser checks passed**. Desktop, 390px and 320px
  layouts have no document overflow. Period controls, visible keyboard focus, detail
  navigation, expanded source disclosures and resident attendance privacy were checked;
  applicable controls meet 44px targets. Screenshots were visually inspected and remain
  private local evidence under `.private/ui-qa/`.
- `npm run build:web`: passed. Dynamic scans of source/test/document/config files and
  23 production bundle text files found zero private resident-name or source-hash
  literals. Private extracts, owner configuration and screenshots are ignored.

Browser journeys use fresh isolated contexts and runtime private-source expectations;
they do not change the user's saved work or commit private workbook values. This section
supersedes earlier claims that workbook history is only an owner developer feature,
that the default UI uses synthetic people, or that historical periods need manual month
assignment. Earlier verification records below are retained as historical evidence.

### Connected browser-local monthly workflow — October 15, 2026

The routed uni-app client now connects date attendance, monthly charge review,
individual statement finalization, full provider funding and the reimbursement lifecycle.
Explicit successful commands are saved to a versioned IndexedDB envelope; refresh signs
out the local identity while retaining saved business records. Unsaved forms remain
transient and survive route navigation. Synthetic accounts no longer depend on private
workbook files. These are local simulations, not authenticated/shared cloud workflows.

New bills use bill-specific canonical present dates and explicit missing/submitted/review
states. Historical manual counts remain separate. Changing service dates requires renewed
attendance review; fixed-charge methods can finalize without attendance. Each bill is
calculated separately with the existing exact engine; finalized snapshots cannot be
rewritten by subsequent rule or payment changes. Unpaid bills can finalize and receive a
full provider payment later. Residents see all charge/room shares, only their own attendance
details and related transfers; owners retain review and correction access.

Senders record partial/multi-bill reimbursements to one recipient. Only the recipient
confirms; pending transfers do not settle debt. Senders cancel pending entries, and
recipients/owners may reject or reverse with reasons. Revisions, command retries,
overpayment checks and transaction commits prevent false success or silent overwrite.
Reset/recovery invalidates stale database generations. No payment is actually sent.

The shell uses a desktop sidebar and phone bottom navigation; bill details have a direct
route. Month review, incomplete totals, paid/unpaid status and next actions are explicit.
Calendar/date fields, named split settings and save/conflict/error states use the shared
visual system. At this stage private workbook history was under owner developer tools;
the real-household milestone above supersedes that placement.

Verification on October 15, 2026:

- `npm test`: 79 passed, including per-bill leap dates, missing/zero/review submissions,
  fixed-charge readiness, owner correction reasons, named room weights, exact cents,
  privacy, immutable snapshots, different payers, retry safety and overpayment rejection.
- `npm run build:web`: passed.
- Real IndexedDB browser suite: 9 checks passed for transactional saving, reload,
  concurrency, duplicate commands, quota failures and reset-generation conflicts.
- Browser resilience journey: 26 checks passed for two-tab stale saves, retaining and
  reviewing dirty forms, failed saves without false success, delayed-save logout,
  refresh persistence, feedback beside the affected action and confirmed reset protection.
  No uncaught browser errors.
- Main UI journey: 53 checks passed. Unpaid bill → per-person dates (including zero) → review/finalize
  → later provider payment → partial transfer → recipient confirmation → owner reversal.
  Verified privacy, unchanged charge snapshots, retained drafts and refresh persistence.
  Desktop/phone layout checks cover 1440, 1024, 390 and 320 pixels, including aligned
  bill columns and no document overflow. Actual 390/320 attendance calendars were
  visually inspected; day targets are 44px and all seven columns fit.
- Route/keyboard journey: 59 checks passed across 14 protected and 3 public routes.
  Deep-link login restoration, Tab order, visible focus, disabled controls, Enter/Space
  activation, native selects, participant checkboxes, valid month selection, Back/drafts
  and resident access were verified. No uncaught browser errors. Calendar day selection
  was also verified by keyboard in the main journey.

This section supersedes the earlier in-memory, disabled-reimbursement and
separate-calendar status claims below, retained as historical evidence.

### Exact workbook period navigation

Workbook history now preloads 19 unique source periods, excluding the template,
using worksheet date labels and owner-confirmed 2025 starting year. December/January
rollover includes both years. Removed month assignments; previous/next and period
selector navigate exact ranges. Manual bills retain owner-selected months. Duplicate
worksheet IDs reject the load. Source roster and calculation logic unchanged.
Playwright traversed all 19 ranges (January 14, 2025–February 15, 2025 through
July 15, 2026–August 15, 2026), verified one period displayed at a time and no assignment
controls. Parser supports the extra hyphen in worksheet 7. Reopening starts at first period.

### Named private workbook history

Historical record: month assignment was superseded by exact workbook-period navigation;
the owner-only developer entry point was superseded by the default history milestone.

Bills has an owner-visible development-only load action for corrected workbook history.
Names are extracted locally into .private/verification/workbook-labels.json with source
hash, served only through the existing loopback/no-store verification middleware on
explicit named=1 requests. No names embedded in source or account fixtures. This is not
authenticated server authorization; keep the dev server local. Default anonymous export
is unchanged. Nineteen historical periods (template excluded), two roster variants,
change at worksheet 13. Period rosters are snapshots, not inferred current memberships.
History retains credits, multipliers and combined room results; no payer/shared split
invented. It is a read-only history source, not editable paid-bill import. Owner must
assign billing months; assignments reset on closing the history view. This deliberately
does not infer months from service dates after owner-selected months were requested.
50 tests and build passed; Playwright verified load, 19 periods, complete roster labels,
two roster variants and assigning a period with calculated room allocation display.

### Owner-selected billing months — October 15, 2026

Historical record: the in-page detail and reload behavior below have been superseded
by the connected monthly workflow and its separate bill-detail route.

Bills now carry explicit YYYY-MM billingMonth, required on creation and publication.
Co-owners may edit it on drafts; residents cannot; finalized bills remain locked.
Grouping does not change service dates, attendance, payer or allocation. Synthetic
water fixture explicitly belongs to January 2026. Missing/invalid legacy months are
listed as unassigned, not inferred. Monthly total uses GST-inclusive cents, including
drafts; it is not outstanding debt. PrimeVue month picker and previous/next navigation
support year boundaries. Latest assigned month selected on login; selection survives
page navigation. Detail is an in-page view with Back to month (not a new deep-link route).
Splitting links are prominent on Bills and owner overview.

Fresh verification: 50 application tests and web build passed. Playwright MCP checked
December/January, empty months, moving January fixture into February via picker/save,
100.00 total, splitting link, month retention and 390/320px no-overflow. Only observed
browser console error was missing favicon. Prior bill-page E2E scripts require opening
a monthly bill row before locating editing controls.

### Local mock login gate — October 15, 2026

Historical record: the connected workflow now restores a requested route after login
and retains explicit saves across refresh. Login remains a development-only simulation.

Development-only accounts a/b/c/d/new@example.test use public synthetic password
`demo-only`. A starts primary, B owner, C/D residents; new has no membership.
These are client-side fixtures, NOT secure authentication or real accounts.
PageShell gates protected rendering; logged-out routes redirect to login and nonmembers
to households. Production displays unavailable, with mock login disabled.
Login currently lands on overview (or households), not the originally requested route.
Role picker removed. Logout clears identity, transfer confirmation and input drafts;
saved synthetic changes survive logout/login until reload. Reset logs out and resets.
Private workbook sandbox removed from the ordinary app navigation; underlying private
verification tools remain local developer tools, not protected by mock credentials.
Registration/recovery remain unavailable. Older role-picker E2E scripts need updating.

Verification: application suite 47 plus demo credential test passed; build passed.
Playwright verified logged-out bill route, A save/C read, no C bill editor, saved data
retention, discarded unsaved amount on A re-login, new-account no household navigation,
and refresh logout. Full ownership transfer/session and production browser checks pending.

### Routed prototype pages — October 15, 2026

Historical record: the connected monthly workflow supersedes the disabled payment
routes, separate calendar and in-memory-only state described below.

Registered 16 uni-app pages: overview, bills, bill-add, splitting, attendance,
balances, people, settings, households, household-add, join, login, register,
recovery, account, reimbursements. Shared in-memory preview state/drafts survive
navigation and browser Back; reload resets them. Existing bill, attendance-count,
policy, resident-add and ownership commands remain unchanged. Bills currently combine
list/detail/edit rather than providing an individual bill deep link. The attendance
calendar remains a separate synthetic demo, not persisted attendance selection.

Login/register/recovery/join/create-household/reimbursement actions are explicitly
disabled until integration; these routes are NOT completed account or household
creation workflows. Balances shows charge breakdowns, not settled balances. Room
assignment history/editing and reimbursement confirmation are still pending.
Workbook sandbox is reachable under development tools on overview only.

Verification: 47 Node tests passed and web build passed. Playwright MCP verified
navigation/Back draft retention, save and funding warning, resident bill restrictions,
own attendance and cross-page recalculation, 15 additional route loads, 390/320px
bill-page overflow checks. Reusable journey: tests/e2e/routed-pages.js (paste function
into MCP run-code if its filesystem allowlist prevents direct loading). Older single-
page browser journeys require route adaptation; their historical results do not certify
these new pages. Restarted local uni dev server after changing single-page configuration.

### PrimeVue selected; comparison removed — October 15, 2026

PrimeVue is now the only calendar implementation. Removed Flatpickr, Air Datepicker,
Quasar, V-Calendar and Vuepic dependencies and lockfile entries, their adapters/styles,
Quasar app registration, custom baseline UI and picker-style switching. The remaining
single-calendar attendance preview preserves single/range/multiple selection and
present/absent semantics; it is still synthetic, not saved resident attendance.
Vuepic is documented as an uninstalled fallback in ENGINEERING_PLAN.md.

Fresh checks: npm test 45 passed; npm run build:web passed; npm ls confirmed only
primevue@3.53.1 among the evaluated calendar packages. Playwright MCP checked bill-date
save/recalculation, multi-select/deselect, present/absent invariance, removed selector,
and no horizontal overflow at 390/320px. Historical six-library evidence below is
superseded for installed capabilities. Existing dependency/security release gates remain.

### Six-library calendar evaluation — October 15, 2026

Web comparison now includes real pinned Flatpickr 4.6.13, Air Datepicker 3.6.0,
PrimeVue 3.53.1 Calendar, Quasar 2.18.6 QDate, V-Calendar 3.1.2 and Vuepic 10.0.0,
plus the existing inline baseline. Native/uni date-picker options were removed.
Versions were chosen for Vue 3.4.21 compatibility; dependencies installed with lifecycle
scripts disabled, no forced peer resolution or Vue upgrade. These are evaluation
dependencies, not a recommendation to retain six UI libraries in production.

Calendar comparison offers single date, a shared custom two-click range adapter, and
arbitrary multi-date selection. V-Calendar uses custom dayclick/highlight selection;
the other five use library multi-date APIs. Synthetic eligibility is Feb–Mar 2024.
Present/absent mode preserves canonical present dates. Select-all, clear, date list,
and not-submitted/zero-present distinction are shown. This does not persist attendance
or replace the household's current manual counts. Each library can be selected for
existing DateField inputs; selecting a different library preserves field values.

Verification: 45 application tests passed; 20 original workbook comparisons and 20
corrected rows passed; web build passed. Playwright MCP tested all six libraries for
three non-consecutive selections, deselection, and single-date selection. Shared
present/absent conversion, Feb 29/March 1 selection, baseline range adapter, Air picker
in a real bill form, and no document overflow at 1280/390/320px passed. Complete keyboard,
all-library form/range/disabled-date E2E and native-device checks remain unverified.
The pinned PrimeVue calendar initially opens at the allowed upper month when empty;
the displayed month can differ between candidates. Quasar's distributed stylesheet
includes global framework rules; full style isolation is still a comparison limitation.

Dependency audit (`npm audit --omit=dev`) reported 42 affected entries (6 low,
10 moderate, 25 high, 1 critical) in the client tree; no forced remediation performed.
This is not an exploitability assessment or evidence that all findings were introduced
by the six libraries. Keep the prototype local-only; dependency remediation and style
isolation are release gates. The comparison currently imports all candidates, not a
production bundle-size optimization. No real bills were sent to dependency services.

### Primary ownership and date-picker comparison — October 15, 2026

Primary-owner authority is distinct from creator history and ordinary billing-owner
permissions. Only the current primary can grant/revoke ownership or perform a confirmed
transfer to an active member. Previous primary remains an ordinary owner. Transfer is
revision-checked and records before/after primary IDs; no historical payer is changed.
This remains a synthetic local preview, not authenticated account administration.

All editable service, payment, reimbursement and stay dates in both screens now use
DateField.vue. A page-level style selector compares browser-native HTML date input,
uni-app's built-in date picker, and a custom inline month calendar. No third-party
dependencies were installed. The native option is H5-only; native device compatibility
is not claimed. Blank stay end retains ongoing semantics. Internal values remain ISO
date-only strings. Existing fields support clearing and calendar bounds 1900–2100.
Nested label wrappers were removed after browser tests showed picker clicks could
clear the current value. Native HTML input is rendered dynamically to avoid uni-app
converting an unsupported input type into plain text.

### Selector explanations — October 15, 2026

Shared presentation literals in apps/client/src/option-copy.js provide friendly
allocation/GST labels and visible help for allocation methods, GST basis, roles,
shared-room weights, cent rounding, reimbursement status and corrected/original data.
Both client screens render selected help without hover. Stable calculation IDs and
business rules are unchanged. Read-only bill views also explain the selected rule.

Verification: npm test 41 passed; npm run build:web passed. Playwright MCP checked
16 option/help cases across both screens, unsaved selection preserving existing
charges, resident owner-control restrictions, and no overflow in the reimbursement
view at 390/320px. Browser checks were executed inline; no native-device claim.

### Household roles — local preview gate (October 15, 2026)

Home now opens the synthetic household role preview. A/B are owners, C/D residents;
the private workbook sandbox remains separate and does not share household state.
No authentication, registration, invitation acceptance or database persistence is
claimed. The actor selector is deliberately a test tool; all demo state is in memory
and is discarded on reload or leaving the workspace. Public API remains deny-by-default.

`packages/application/household.js` implements pure revision-checked commands and
filtered views: owners edit draft bills and category rules, residents edit only their
own attendance, co-owner edits preserve payer/creator/payment, payment corrections
are explicit with reasons, finalized statements retain snapshots, and the last owner
cannot be removed. Owners can add unlinked residents (not login accounts) and change
existing member roles. New residents do not rewrite old participant rosters. History
records actor, sequence/revision and before/after state; trusted timestamps and durable
audit storage await the server implementation. A future API must supply trusted state
and session identity; accepting these from request bodies would bypass this design.

`manual-billing.js` provides bill-specific manual day-count allocation without inventing
presence dates. Supports person-days, room MAX, equal rooms/people, explicit two-person
shared-room weights and largest-remainder cents. Room date union requires real dates
and is not offered here. The synthetic fixture explicitly chooses equal split weights
and rounding; this is not a default imposed on real households. GST-exclusive entry
applies 9% with bill-level half-up rounding; invoice item-level reconciliation remains
separate. Credits and finalized correction/reopening workflows are not implemented.

Fresh verification (working tree, no Git revision): `npm test` 39 passed;
`npm run verify:workbook` 20 passed; corrected snapshot verifier 20 rows passed;
`npm run build:web` passed (an earlier attempt timed out, successful rerun recorded).
Playwright MCP executed the live browser owner/resident journey: 17 checks passed,
including co-owner attribution, funding mismatch/finalization, resident restrictions,
attendance errors/recalculation, payment correction, period invalidation, final locking,
last-owner protection, adding a resident/bill, and no overflow at 1280/390/320px.
Additional browser checks verified category-rule changes and retained corrected workbook.
The first run had two premature assertions; waiting for UI updates passed both flows.
The reusable journey is in tests/e2e/household-preview.js; MCP file execution was denied
by its allowed-root configuration, so the journey was executed inline through MCP.
No multi-session authenticated E2E, database races, native devices or production security
claim is made. Read-filter tests do not protect in-memory demo data from browser devtools.

### Corrected private working source — October 14, 2026

The local UI defaults to corrected data, with an original-workbook toggle. Originals
and historical cached fixtures remain unchanged. The ignored private corrections.json
stores seven approved cell changes, before/after values, reasons, PDF references and
source workbook/archive hashes. corrected-working.json is a derived private snapshot
with recalculated allocations and invoice control totals, not an edited XLSX file.
The dev endpoint validates hashes and old values before applying the overlay.

Applied: GST-inclusive electricity multiplier correction; three period-length fixes;
three approved attendance caps. Attendance caps are user-approved assumptions, not
proof of presence. The longer period's existing shorter attendance is preserved.
All available invoice control totals are reconciled exactly, including sub-cent
residuals that may not change display cents. Residuals remain explicit/unallocated:
room allocations are not final payable statements. Missing-source amounts remain
unverified. Duplicate copies are listed under one canonical bill, and the unmatched
bill is recorded without invented attendance. Screen edits disable invoice-control
totals until reset, so a stale invoice match cannot be shown for changed inputs.

Verification: `npm test` 31 passed; `npm run verify:workbook` 20 passed;
`npm run build:web` passed. `node tools/verification/verify-corrections.js --write`
validated all 20 corrected rows and wrote the new private snapshot without overwrite.
Rerun without --write for read-only verification. Source workbook/archive hashes
remain unchanged. Playwright checked corrected/original switching, affected
attendance inputs, correction logs and hiding invoice control after edits. This is
not a visual invoice audit or an approved allocation of residual rounding cents.

### Local verification UI — October 14, 2026

The uni-app home screen now connects workbook comparison, presence billing and
settlement previews. Start `npm run dev:web` and open `http://127.0.0.1:5173`.
The development-only workbook endpoint loads all 20 private worksheet extracts,
checks the source workbook hash, and exports only anonymous calculation inputs and
cached comparison totals. It does not export names, account identifiers or raw files.
The endpoint requires a local host/peer, custom request header and same-origin checks;
raw private paths are denied. No data is saved or published. Production builds do not
include the private data endpoint; they use the synthetic example.

The date-based view shows workbook amount/multiplier references. Final invoice
amounts and actual presence intervals require user entry: they cannot safely be
inferred from manual attendance or historically inconsistent tax inputs. Unambiguous
electricity amount matches provide invoice-text date hints, explicitly unverified.
All listed residents participate; split weights and rounding selection are explicit.
Payments/reimbursements are local simulations, initially empty. Switching worksheets
or resetting clears drafts. No authenticated payment workflow or persistence exists.

Fresh checks on October 14, 2026 (working tree, no Git revision):
- `npm test`: 29 passed, including adapter privacy, local access checks, normalized
  workbook day strings, billing/settlement model integration and stale-result removal.
- `npm run verify:workbook`: 20 passed. `npm run build:web`: passed.
- Playwright live browser: selected all 20 worksheets and verified matching status;
  edited/reset a workbook amount; entered synthetic dated bills and stays; obtained
  reconciled totals; recorded provider funding and pending/confirmed reimbursement;
  invalidated a bill and confirmed stale charge/debt results disappeared.
- Layout checks at 1280, 390 and 320 pixels found no document horizontal overflow.
- Live raw private/archive paths and headerless private endpoint returned 403.
  The six-file web build contained no XLSX or ZIP assets.

Browser checks were exploratory, not yet a committed automated E2E suite. No native
device, complete accessibility audit, visual invoice audit or hosted checks performed.

### Earlier calculation/bootstrap implementation (integration notes superseded above)

- Pure JavaScript calculation package, separate from DOM and storage.
- uni-app/Vue client in apps/client; root dev:web and build:web scripts.
- Standalone inclusive stay-overlap and direct reimbursement-summary functions.
  These are not yet connected to client forms or persistence.
- Pure `calculateBilling` presence preview engine with per-bill date clipping,
  selectable allocation methods, explicit participants/shared-room split weights,
  exact member quotas and opt-in deterministic cent reconciliation. Its bill shares
  feed the settlement helper. See SETTLEMENT_PLAN.md for the versioned contract and
  limits; no UI selector, invoice tax reconciliation or publication workflow yet.
- Worker with readiness endpoint and deny-by-default data routes; local D1 has
  schema_metadata only. No hosted database, login or business records yet.
- Exact rational intermediate arithmetic; decimal-string inputs.
- Workbook-compatible room allocation: electricity by maximum resident days per
  room, water/gas by person-days, refuse by room count, internet by resident count.
- Shared master room remains one result. Manual attendance inputs, not inferred dates.
- Explicit category multipliers and signed bill amounts, including credits.
- Workbook/client output remains two-decimal presentation only: rounded workbook
  room totals are not reconciled payable amounts. The separate presence engine
  produces reconciled cents but is not yet wired to the client.
- Minimal local browser harness with anonymized example values and validation errors.
- Loopback-only development server with an explicit asset allowlist, no general
  repository file serving, no writes, no browser outbound connections, and no persistence.

The harness uses browser-native modules without introducing a frontend dependency.
It is a verification tool, not a replacement for the active uni-app client.

## Verification — October 14, 2026

Local working tree; no Git revision available. Tests were added before the presence
engine and initially failed because its module did not exist. After implementation:

- `npm test`: 24 passed, 0 failed, including six new billing tests. They cover
  hand-calculated charges, settlement composition, per-bill overlap/leap dates,
  explicit room splits, MAX versus union, fixed charges, input rejection and
  ordering/weight-scaling/conservation checks over 100 cent amounts.
- `npm run verify:workbook`: all 20 private cached-sheet comparisons passed.
  This preserves compatibility, not independent invoice correctness.
- `npm run build:web`: passed. The new engine is not imported by the client yet;
  this checks the existing client build, not browser billing integration.

No browser E2E, hosted checks, migration changes or visual PDF audit were performed.

## Earlier evidence (historical checks)

An earlier record reports 18 application tests, 20 workbook cache comparisons
and a passing web build. Its date/revision and inclusion of settlement tests were not
recorded, so it is not a current suite-count claim. No application tests were rerun
for this documentation cleanup. Future evidence entries must include command,
execution date, scope, result count, and source revision when available.
Settlement test coverage includes clipped/merged stays, leap days,
different bill payers, partial/pending reimbursements, unpaid bills and rejected inputs.
Credits and partial/split provider funding are not supported by the new settlement
module; signed amounts remain supported in workbook compatibility mode.

- Nine engine tests cover independent arithmetic examples, multipliers, room MAX,
  zero attendance residents, ordering/scaling invariants, fractions, immutability,
  validation, and negative credits.
- One HTTP integration test verifies the preview assets, security header, rejected
  writes, and denial of private data/repository paths.
- Twenty private workbook tests compare selected allocations, utilities/room/household
  totals and attendance denominators against cached worksheet results, tolerance 1e-6.
- These comparisons passed. They do not certify that Excel caches are current or that
  the workbook's inputs reconcile with the original bills.
- Earlier local inspection found differing electricity multipliers and a gas credit;
  compatibility preserves them rather than applying a new tax or no-credit policy.
- PDF text extraction covered 35 PDFs; visual and amount/date reconciliation is pending.

## Historical browser verification — legacy harness only

Playwright MCP's navigation wrapper encountered an output-directory permission error
under the VS Code installation directory. Its browser-code tool successfully accessed
the same local preview without changing that configuration.

Browser assertions passed for initial room totals (109/50/8), electricity edits
(129/60/8), signed gas credits (97/46/8), attendance edits (90/69/8), invalid-input
errors, removal of stale totals, valid-input recovery, zero-denominator rejection,
Calculate button, rules disclosure, and reload resetting the sample.

At 1280x800 the layout uses two columns. At 390x844 and 320x844 it uses one column,
has no document-level horizontal overflow, and input heights are at least 44px.
Recalculation passed at both narrow widths. A basic Tab check moves from electricity
amount to its multiplier. No page JavaScript exceptions were captured during the
desktop scenarios. These are browser assertions, not a full accessibility audit,
visual screenshot review, or physical-device/WeChat/native-app verification.

## Remaining work recorded before the October 23 shared-service milestone

The cloud implementation gaps in this older list are superseded by the October 23
entry above. Hosted completion and remaining acceptance must be read from that entry;
these historical notes are retained rather than treated as current test results.

1. Reconcile representative PDF bill amounts, periods and tax treatment privately.
2. Confirm real-household allocation choices and source-bill endpoint semantics before a shared pilot.
3. Implement business schema migrations, real authentication, household isolation,
   server-side revision/idempotency checks and authoritative publication. Browser IndexedDB
   is not a replacement for the planned shared database.
4. Provision hosted development D1 under the existing account/resource procedure; complete
   backups, recovery, dependency remediation and production security checks.
5. Define credits/refunds, split provider funding, room moves and finalized-charge correction
   before enabling those workflows. Complete real-device checks separately from browser QA.

Document upload, OCR and bank/payment processing remain out of scope. Manual payment
recording works locally; authenticated cloud persistence remains unfinished. Native builds and WeChat
are not current release gates. Older browser evidence above covers the legacy harness,
not an end-to-end date-based persisted billing flow or the new settlement module.
No production-readiness or full source-bill-verification claim is made.
