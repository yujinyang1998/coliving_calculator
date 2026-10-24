# Co-living calculator — current project plan

Updated October 23, 2026. This revised plan replaces the earlier WeChat-first
roadmap and fixed sixteen-table estimate. It is a requirements document, not a
claim that all described functionality exists.

## 1. Product priority

Build working business logic before adding platform-specific features:

1. Enter utility amounts, categories, multipliers and service date ranges.
2. Enter resident stays and derive eligible days for each bill.
3. Calculate and explain utility allocation and optional agreed rent weights.
4. Show reconciled member, room and household totals.
5. Record who paid the provider, when, how much and the payment reference.
6. Record member reimbursements to the bill payer and show remaining debts.
7. Store shared records securely with history, revisions and permissions.

Retain uni-app/Vue for a responsive webpage and future Android/iOS applications.
Business logic is shared, not reimplemented for each platform. Desktop and compact
layouts may differ. Native packaging/testing is later work; browser emulation is
not proof of native compatibility. WeChat is an optional future target, not a
current prerequisite, development priority or release gate.

Start with approximately 20 users and an overseas deployment. Minimize cloud costs;
zero recurring infrastructure cost is a target, not a guarantee. A possible mainland
deployment and cross-region identity routing are separate future decisions.

## 2. Current implementation versus remaining work

See [implementation status](IMPLEMENTATION_STATUS.md) for the authoritative capability
list, integration gaps and recorded evidence. This plan describes requirements, not
completion. A metadata-only database does not satisfy the business database requirement.

### Approved shared Cloudflare service — October 23, 2026

Use Workers static assets/API, D1 and Cloudflare Access within the Free allowances.
The implemented first shared repository stores one validated household aggregate
with revision-checked atomic replacement, alongside identity mappings and migration
receipts. It is not the normalized business-table design proposed later in this
document. That design can remain a future storage refactor without changing domain
commands or existing financial identities.

Production builds must use verified server identity and projected household views;
simulated role choices and synthetic datasets remain local development tools. Begin
with the explicitly approved owner email. Preserve all four current residents and
former historical identities, but grant no additional login until a real email is
mapped and approved. Unfinished forms remain local; successful explicit saves are
shared, with conflict review rather than automatic overwrites or offline replay.

Migrate the actual saved browser envelope, not a replacement seeded from Excel.
Back up its recoverable drafts separately, verify all 19 periods / 95 categories,
preserve newer bills, snapshots, ledgers and receipts, and import atomically into an
empty shared household. Keep the original local database and private backup intact.
Hosted deployment, real account sign-in and production migration require separate
recorded evidence. Hosting, verified migration and real owner sign-in are complete.
Free-plan CPU headroom remains unresolved, and live financial-write/cross-device
acceptance remains outstanding in the current implementation record.

This amendment supersedes earlier statements that authentication and shared saving
have no implementation. It does not claim production readiness.

### Approved editable workbook household — October 19, 2026

This milestone supersedes the read-only History/New bills experience and transient-only
source storage described in the October 15 history record below. The corrected 19
statement periods and 95 category records become the normal populated household
workspace. Keep new operational bills alongside them, with an independent current
Singapore billing month for new entry; remove the global History/New bills switch.

- Initialize the configured primary owner and the four current residents. Preserve
  each statement's roster, including a former resident's stable identity without
  creating an active login. Private names and values come from the verified local
  loader, never committed fixtures or production bundles.
- Save a normalized corrected import in the separate real-household browser dataset.
  Import atomically and deduplicate by source identity. Preserve existing operational
  bills, snapshots, payments, presets, receipts and synthetic data. Saved records remain
  usable when the private source is unavailable. Changed source data requires explicit
  owner review and never silently replaces edits or locked records. Owners may keep
  the saved version with a reason, including a partially finalized period; remaining
  drafts can then proceed without rewriting snapshots.
- Owners may correct draft category amount, multiplier, evidenced provider dates and
  recorded attendance counts with a reason. Preserve the original/corrected source
  baseline, explanations and subsequent history. Counts remain counts; statement
  dates never become fabricated provider service dates or presence dates.
- Group categories using provider invoice evidence. Preserve signed credits inside a
  positive invoice, and review its full provider control total explicitly. Normalize
  exact net room proportions to that total, then apply explicitly chosen named shared
  room weights and deterministic largest-remainder cents. Show the adjustment before
  finalization; do not require the owner to redistribute individual rounding pennies.
- Finalize reviewed invoice claims as immutable snapshots. Finalizing any claim locks
  that period's shared attendance counts; unrelated draft category amounts remain
  editable. A later money correction requires renewed invoice review. No inferred
  payment or reimbursement is created by importing or finalizing.
- Record one full provider payment per finalized claim with an explicitly selected
  actual payer and a required date. Owner reconciliation of an existing historical
  transfer requires sender, recipient, date, positive claim allocations and a reason;
  support partial amounts and retained reversal history. Label these entries **Owner
  reconciled** and restrict them to imported claims. Ordinary new-bill transfers keep
  sender-only recording and recipient-only confirmation.
- Everyone sees charge and room totals. Other residents' attendance counts, private
  calculation inputs, unrelated transfers and raw audit records remain restricted.
  Local role checks remain a simulation; secure shared authentication is later work.

Verify all periods against the corrected runtime source, source refresh/review, offline
saved use, migration, atomic failure/retry, immutable snapshots, permission boundaries,
partial settlement/reversal, ordinary new-bill regression and responsive keyboard use.
Actual results belong in implementation status, not this requirements section.

### Approved repeated-input reduction — October 19, 2026

This refinement supersedes manual re-entry defaults in the date-selection and billing
UI notes below. Saving, payment recording and receipt confirmation remain explicit.

- A fresh invoice automatically uses the selected operational month's service period
  only when saved bills have one distinct valid period. Show its source and Change.
  Offer labelled choices when periods differ. Retained/manual dates take precedence;
  month changes may replace only untouched autofill. Workbook history is never a source.
- **Repeat invoice** creates new invoice/charge IDs in the next billing month and reuses
  ordered categories, GST and participants. Amounts start variable unless the owner
  explicitly saves **Fixed amount—reuse next time**. Fixed amounts reuse their saved
  basis/settings together; variable rows offer Use previous amount. Review roster changes.
  A repeated draft starts unpaid and has no copied attendance, payment or finalization.
- Prefer an unambiguous saved period in the target month. Otherwise offer an explicit
  next-period suggestion: day after the old end through one calendar month after that
  end, preserving month-end. Preserve existing composer work with Continue draft or
  Start repeated invoice; suggestions must not overwrite entered endpoints.
- Prefill pristine own attendance from agreeing submitted date records with identical
  service endpoints, including submitted zero and the resident's finalized records.
  Show the source; conflicting answers require a choice. Historical counts, fixed-charge
  methods and other residents' corrections are excluded. Save still writes separate
  records. Refresh a completed batch's pending targets only when a new task opens.
- In Mark time away, offer an unchecked **I was home on all other days** option and
  preview the resulting present count. This explicit choice avoids closing the panel
  to select Every day; it does not turn missing attendance into an assumed submission.
- Home blockers open and focus room-share or payment-mismatch controls. Offer copying
  room weights from another category only for identical named occupants; preview and
  Save remain explicit and other category policies are unchanged. When pending transfers
  cover a recipient's outstanding balance, prioritize View pending transfer and keep
  Record another transfer available. Pending entries still do not reduce debt.
- Preserve source identities, edited/untouched state, stable retry IDs and inputs through
  navigation, recovery and failures. Source changes require review. Measure action counts
  for known-period bills, repeated invoices, matching attendance and direct blockers,
  alongside desktop/390px/320px, keyboard and enlarged-text journeys.

Saved presets remain separate from financial records and isolated by household/dataset.
No automatic scheduling, financial actions, imports, authentication or cloud work is added.

### Approved date-selection refinement — October 19, 2026

- Choose service dates in one calendar with visible Start/End controls, a highlighted
  interval and an inclusive day count. Advance from start to end automatically; allow
  end-only changes and keep typed ISO dates with a persistent format hint.
- Offer attendance **Mark time away** and **Mark days present** by first/last date.
  Preview the change before applying it to the draft; retain one explicit attendance
  Save. Keep Every day/No days and individual day selection for other cases. Missing
  attendance must never look like a submitted zero-day answer.
- Use the shared phone panel for billing-month selection. Offer Today/Yesterday on
  payment and transfer dates using Singapore's calendar date. Keep these shortcuts
  separate from service periods and historical workbook dates.
- Show date errors beside the affected field after blur or Save, announce the same
  errors to assistive technology, and preserve entered values during correction.
- Verify inclusive leap/year boundaries, cross-month selection, typed entry, keyboard
  operation, grouped attendance and explicit-save semantics at desktop/390px/320px.

### Approved phone-web usability refinement — October 19, 2026

- Keep one responsive workflow for Safari on iPhone and Chrome on Android. Phone
  editable fields use at least 16px text; primary actions use 48px targets, with
  44px calendar cells retained so all seven columns fit a 320px viewport.
- Keep the active field and Save clear of the on-screen keyboard. Hide phone
  navigation while the keyboard occupies the viewport; restore it after dismissal.
  Respect safe areas in portrait/landscape and preserve pinch zoom.
- Use consistent accessible panels for short settings and service/payment calendars.
  Back closes the top panel first. Focus, scroll and input survive dismissal;
  retained inactive pages must not create duplicate panels.
- Invoice actions target the applicable attendance task, charge blocker, allocation
  review or provider payment. Status remains readable without relying on colour.
- Recover unfinished operational form inputs after reload through an explicitly
  labelled, account/household/dataset-scoped tab cache, separate from saved records.
  Offer Restore/Discard after sign-in and require explicit Save; stale reviewed
  payment and attendance targets remain subject to existing review/command checks.
  Logout and dataset reset clear the relevant recovery copies. This supersedes the
  earlier navigation-only draft guarantee for the covered operational forms.
- Physical-phone keyboard, rotation and assistive-technology verification remains
  a release check; desktop width emulation alone does not establish compatibility.

### Approved simpler billing actions — October 16, 2026 (retained)

This refinement supersedes the separate-entry and one-at-a-time UI described in the
October 15 milestone below. It retains that milestone's charge and payment semantics.

- Owners can open Add bill directly from Home or Bills, including historical views.
  One composer begins with a category and amount. Add another charge creates another
  row on the same invoice, sharing service dates, participants and GST unless explicitly
  overridden. Default to GST included, the current roster and unpaid. “I paid” exposes
  a payment date defaulted to today's Singapore date and an optional reference.
- Operational month selection starts in the current Singapore month, independently
  of workbook period navigation. “Use billing month dates” is an explicit shortcut;
  historical statement periods never imply new provider service dates.
- Show one invoice card with ready, incomplete, finalized and unpaid charge counts.
  After saving, show shares and the next action; put charge editing behind Edit.
  Saved group membership is fixed. Change the invoice month atomically while all
  charges are drafts; lock it once any child finalizes.
- Group a resident's attendance tasks by exact service dates, including matching
  ranges across billing months. Preselect missing/review-needed submissions. Existing
  submitted answers require explicit selection for replacement, and conflicting
  retained selections require review. Every day, No days and Choose dates precede
  the calendar. One explicit save writes separate per-bill records. Owner corrections
  to another resident remain individual and require a reason.
- Show actual blockers: room shares, attendance, payment mismatch or share review.
  Fixed charges never request attendance. Named shared-room weights stay explicit;
  an equal-share shortcut is an owner choice affecting draft and future category bills.
- Present allocation review followed by one “Finalize N ready charges” action and
  the locking consequence. Incomplete charges remain draft. Freeze reviewed IDs and
  revision; a changed or invalid target rejects the whole action.
- Provider-payment actions prefill the acting owner, unpaid charge selection and exact
  total, including “remaining charges” for mixed funding. Recipient balance actions
  prefill full outstanding per-bill reimbursement amounts and derive their total.
  “Change amounts or bills” permits partial transfers. Pending amounts stay visible
  and do not reduce debt; subsequent entries say “Record another transfer”.
- Keep one-action recipient confirmation; place rejection/reversal behind secondary
  controls with a required reason. Retain field validation, keyboard focus, 44px
  targets, sticky phone Save, explicit success/failure and navigation-preserved drafts.

No authentication, cloud storage, uploads, OCR or production publishing is added.
Existing standalone links, private history and separate real/synthetic datasets remain.
See implementation status for actual verification rather than treating this plan as evidence.

### Approved monthly experience — October 15, 2026 (UI refined above)

The immediate milestone is a complete browser-local workflow: enter paid or unpaid
bills, submit attendance, review the month, finalize individual bills, record full
provider payments, record reimbursements and confirm receipt. Explicit saves survive
refresh in IndexedDB. Real authentication and shared cloud saving are a separate
milestone; browser-local role checks are a simulation, not secure multi-user access.

Owners primarily use a compact desktop workspace; residents primarily use phones.
Use desktop sidebar navigation and four phone tabs (Home, Bills, Attendance, Balances),
with Household/Account in the phone menu. Keep the selected billing month across
navigation, give bills their own detail route, show names rather than internal IDs,
and keep technical/developer notices out of the main task flow. Use one compact
local-preview notice, restrained neutral/green styling and accessible 44px controls.

The monthly overview shows missing attendance, ready bills, unpaid providers and
pending receipts. The review contains resident-by-bill shares, room totals and household
totals, with draft estimates distinguished from finalized charges. Incomplete shares
must not be displayed as complete totals. Balances distinguish owed, receivable,
pending and unfunded amounts; keep obligations to each actual payer without netting.

Attendance uses a separate present/absent calendar for every bill. Save canonical
present dates; switching display mode does not change them. Missing, submitted zero
and needs-review are distinct states. Only attendance-dependent methods require
submissions before calculation/finalization. A service-period edit retains in-range
selections for review and requires resubmission. Historical counts remain counts.
Owner corrections to other residents' attendance require a reason and audit history.

Review the month together but finalize bills independently. An unpaid bill may finalize;
funding later creates obligations without rewriting its immutable charge snapshot.
Only successful explicit commands are saved. Unsaved forms survive navigation,
storage failures remain failures and revision conflicts require reload/review.

### Historical real-household history milestone — October 15, 2026

Superseded by the editable workbook household milestone above for editing, settlement,
normal navigation and persisted imports. The following records the earlier requirement.

The default local webpage uses corrected workbook history, real resident and room names,
and the explicitly configured primary owner. The owner is selected by identity, not
worksheet row order; all other current workbook residents initially have resident roles.
Use the latest roster for new bills and preserve each historical period's own roster.
The 19 non-template statements begin January 14, 2025 and follow exact worksheet ranges
through the year rollover, rather than inventing billing-month assignments.

History belongs in Home, Bills, bill details and read-only attendance views, with a clear
History/New bills switch. Preserve credits, multipliers, combined shared-room amounts,
original inputs, correction explanations and unallocated invoice differences. Historical
day counts do not establish presence dates. Historical amounts and paid annotations do
not establish payers, individual shared-room debts, or confirmed reimbursements.

The real household uses its own browser dataset. Preserve existing synthetic saved work
separately under developer tools. Workbook responses remain transient; operational saves
retain real household identities and new billing records. Missing/stale private extracts
must show a recovery action instead of falling back to fictional data. New room-based
bills require explicit named shared-room weights.

## 3. Workbook baseline and verification

Private sources are the root workbook and ZIP. Keep originals, extracted personal data
and provenance mappings out of source control, public assets and remote tool requests.

Observed compatibility rules:

| Category | Existing workbook behavior |
| --- | --- |
| Electricity | Room-day shares; shared room uses maximum resident day count |
| Water/gas | Person-day shares |
| Refuse | Equal shares by room |
| Internet | Equal shares by person, including zero-attendance members |
| Shared bedroom | Combined room result, not individual payable amounts |

All 20 sheets have cache-comparison tests. Electricity multipliers differ between
historical sheets; a gas credit exists. Preserve explicit multipliers and signed inputs
in compatibility mode. Do not interpret workbook multipliers as tax advice. PDF text
extraction covered 35 documents; visual amount/date reconciliation remains pending.
Cached results are comparison evidence, not an independent correctness guarantee.

Manual-day compatibility mode stays available for historical verification. New
date-based and payable policies have separate versioned contracts and fixtures.

## 4. Dates, allocation and totals

- Each bill has service start/end dates; issue/due/payment dates are different fields.
- A billing batch can group bills with different service periods.
- Eligible days are the union of member stay intervals clipped to each bill's period.
- Current date helper uses inclusive endpoints; confirm against bill wording before
  publishing. Use date-only values, not timezone-dependent midnight arithmetic.
- Source inspection supports presence-based billing as the initial profile; see
  SETTLEMENT_PLAN.md for evidence and the explicit calculation contract. Tenancy-based
  alternatives and absence-approval details remain future policy work.
- Actual occupied-room date union is not Excel's maximum-day approximation; label
  the selected rule rather than silently replacing it.
- Decide shared-room individual splits and rent-weight policy explicitly.
- Store source money as integer minor units; use precise intermediates and deterministic
  cent reconciliation with stable tie-breaking for payable statements.
- Display-rounded workbook totals must not become payable records without reconciliation.
- Reject unresolved zero-denominator allocations; never invent a default payer/share.
- Present bill subtotals, individual totals, room totals and household totals with explanations.

## 5. Provider payments and reimbursements

Different members may pay different utility bills. Members reimburse the actual bill
payer, excluding that payer's own share. Preserve direct bill-level obligations; do not
automatically net or reroute debts. Combine transfers to the same recipient for convenience
only while preserving allocation detail.

Record amount/currency, paid date, payer/sender, recipient, optional reference,
recorder/time, confirmation and reversal history. Pending transfers do not settle debt.
Senders submit their own transfers; only recipients confirm receipt. Senders may cancel
pending transfers. Recipients and household owners may reject pending or reverse confirmed
transfers with a required reason and retained history; ownership does not grant confirmation
authority for another recipient. Unpaid bills are charges but not yet debts
to an invented creditor.

Current pure settlement scope: one confirmed full provider payment per bill and partial
member reimbursements. Split/partial provider funding and negative credit/refund settlement
need explicit rules before enabling them. Do not remove credit support from the existing
workbook engine. See SETTLEMENT_PLAN.md for the implementation boundary.

## 6. Database — original logical model and current storage choice

Use D1 initially with versioned SQL migrations and a replaceable repository adapter.
Historical bootstrap status: Wrangler initially had local metadata only and remote
provisioning was blocked on authorization. That status is superseded by the October 23
shared-service amendment and [cloud setup](CLOUD_SETUP.md). The candidate records below
describe logical domains; current D1 persistence stores the validated aggregate.

Candidate logical records (not a promised fixed table count):

| Group | Records |
| --- | --- |
| Identity | users, external identities, sessions; managed auth may own some |
| Household | households, memberships, invitations, rooms, residents |
| Attendance | occupancies, approved absence/manual override entries |
| Billing | billing periods, utility bills, immutable statements and member lines |
| Settlement | bill_payments, reimbursements, reimbursement_allocations |
| Operations | audit events, idempotency records |

Residents may exist without user accounts. All related business records must belong to
the same household, enforced through scoped keys and repository checks. Preserve historical
residents, statement versions and creditors. Do not maintain an independently editable balance;
derive it from charges and confirmed payment allocations.

Store input revisions and immutable publication snapshots, including rule/engine versions
and exact payable cents. Recompute on the server from authorized stored inputs when publishing.
Confirmation, allocation and revision changes must be atomic and retry-safe. Enforce currency
matching, valid relationships and aggregate overpayment rules in the transaction/workflow,
not just single-row SQL checks. Corrections preserve history rather than silently rewrite it.

Implement schema and integration tests locally first. Provision hosted development D1 only
after confirming account and Free plan; do not authorize a paid upgrade implicitly. Use a
separate production database. No public data routes until authentication/isolation tests pass.

## 7. Security and synchronization

- Approved roles are primary owner, billing owner and linked resident. Only the primary
  owner grants/revokes ownership or transfers primary ownership.
- Residents see every resident's charge and room breakdown plus household totals.
  Other residents' attendance dates/private inputs and unrelated transfer details remain
  restricted; owners can review all household records. Raw audit inputs are owner-only.
- Use maintained authentication, recovery and session revocation; no homemade cryptography.
- Server-side deny-by-default membership/role checks on every protected operation.
- Validate writes, parameterize SQL, bound queries and rate-limit expensive operations.
- Protect browser cookie writes against CSRF; secure session transport differs by client.
- Reauthenticate for ownership transfer and other sensitive actions; evaluate owner MFA.
- Expiring single-use invitations and verified identity linking; no email-only auto-merging.
- Local previews/drafts, explicit online saves, server revision checks and clear conflicts.
- Clear account-scoped caches on logout. No silent last-write-wins or keystroke sync.
- No secrets or tenant information in logs, fixtures, documentation queries or deployments.
- Controlled migrations, dependency review, redacted observability and tested backups/restores.
- Define retention, deletion, recovery objectives and incident procedure before production.

## 8. Architecture and migration discipline

Keep calculation independent of UI, I/O and storage. Client formatting is separate.
Application workflows own permissions and orchestration; provider adapters implement
explicit repository operations. Use stable application IDs and versioned contracts.
Do not add microservices, automatic regional replication or dual writes prematurely.

Require versioned, tested migrations and a verified recovery path. Detailed migration
and provider-portability procedures belong in the [engineering plan](ENGINEERING_PLAN.md).

## 9. Cost planning and hosting

Selected initial direction: Workers Static Assets plus Worker API and D1, subject to Free
plan verification. Deploy only the generated client assets, never the repository root.

Illustrative workload (not measured): 20 users across five households, 12 visits/user/month,
four API loads per visit = 960 loads; 160 saves + 80 refreshes + 20 publication/correction
requests + 30 membership/session requests = approximately 1,250 API requests/month.
Use 5,000/month as a preliminary planning allowance, revising for payment workflows.
Earlier rough database budgets were 250,000 rows read and 10,000 rows written/month;
query plans, indexes and real usage must verify these assumptions. Authentication, email,
domains, abuse and future uploads have separate costs. Do not treat old provider quotas
as current guarantees; verify before provisioning and monitor actual consumption.

## 10. Acceptance and milestones

1. Business rules and fixtures: date boundaries, shared-room split, exact totals,
   credits and source-bill reconciliation documented without inventing policy.
2. Local monthly experience: explicit browser saves, per-bill dates/attendance,
   monthly member/room/household review, individual finalization, paid/unpaid bills,
   provider funding and sender/recipient reimbursement lifecycle; desktop/phone journeys.
3. Database foundation: migrations and isolation constraints tested; hosted development
   resource created after authorization, then authentication and secure repositories.
4. Persisted statements and settlements: save/reload, publish, record provider payments,
   submit/confirm reimbursements, reverse errors, show outstanding amounts and history.
5. Pilot: security tests, restore drill, measured costs, desktop/mobile browser E2E and
   real Android keyboard/rotation/input checks. App packaging is a separate later milestone.
6. Optional future work: native distribution refinements, WeChat and mainland hosting.

Test partial/overlapping stays, different service periods, leap days, stable rounding,
shared rooms, credits, zero denominators, multiple bill payers, partial reimbursements,
duplicates, reversal, overpayment, cross-household IDs, stale revisions and revoked access.
Existing workbook tests remain a regression gate. Browser profile tests do not replace
real-device checks. Do not claim end-to-end support based only on pure function tests.

## 11. Deferred and open decisions

Deferred: uploads/R2/OCR, payment processing/bank integration, SMS login, live collaboration,
automatic regional replication, WeChat-specific development. Manual payment recording is
in scope and must not be confused with payment processing.

Still open for the shared production pilot: source-bill endpoint reconciliation, any new
absence-approval policy, each real household's shared-room weights/rounding selection,
rent weights, credit/refund and split-funding handling, login/recovery, retention and
recovery objectives. The local workflow and visibility/confirmation choices above are approved.
Build and test safe portions
now; do not silently decide financial policies or expose insecure persistence to bypass these gates.
