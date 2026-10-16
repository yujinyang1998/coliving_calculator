# Implementation status — business-logic-first web and mobile direction

This is the authoritative capability and verification-evidence record. Requirements
and milestones belong in the [project plan](PROJECT_PLAN.md). This document separates functions,
UI integration, local storage and hosted persistence; none implies the others.

## Implemented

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

The household schema is now version 3. Its additive v2-to-v3 step adds invoice metadata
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
refresh still clears the iframe session and unsaved form, as in the normal application.
The wrapper suppresses the desktop scrollbar gutter inside its frame so a 320px phone
still has 320 CSS pixels available, matching mobile overlay-scrollbar behavior.

Verified the live endpoint returns HTTP 200, the app signs in and opens Add bill,
the frame measures exactly 320px and 390px, navigation to Bills retains the frame, and
390px survives wrapper reload. No business commands or saved household edits were made
for this verification. This is responsive browser viewing, not a native mobile package.

### Real household and corrected history as the default — October 15, 2026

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

## Remaining work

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
