# Date-based member billing and reimbursement

## Approved direction

Households may have multiple billing owners. Only the current primary owner (initially
the creator) may grant/revoke owner roles or transfer primary ownership to another
active member. Transfer is confirmed and revision-checked, promotes the recipient,
keeps the previous primary as an ordinary owner and preserves creator/payer history.
The primary cannot be demoted without transfer. Only owners enter/edit bill values and
category split rules initially; the owner entering a paid bill is its payer. Co-owners
may edit another owner's draft bill without changing creator, payer or actual payment.
Normal linked residents may edit only their own bill-specific attendance while open.
Owner attendance corrections are audited. Finalized charges are snapshots, not live
balances rewritten by later policy/attendance edits. Local preview implementation is
documented in IMPLEMENTATION_STATUS.md; authenticated shared persistence remains pending.
Explicit local commands are saved in browser IndexedDB.

This document owns date, charge and settlement semantics. See the
[project plan](PROJECT_PLAN.md) for product priorities and the
[implementation status](IMPLEMENTATION_STATUS.md) for current integration and evidence.
Creating the business database is required, not deferred with document uploads.

### Invoice batches — October 16, 2026

An invoice is an identity and an ordered list of bill IDs. Bills remain authoritative
for amounts, service dates, participants, attendance, snapshots and funding. Invoice
totals sum each bill's existing reconciled cents, including per-charge GST rounding;
never round a combined pretax amount instead. Saved membership cannot be changed.
All children share one owner-selected billing month. It may change atomically only
while all children remain drafts; other draft-charge edits remain individual.

Grouped attendance saves canonical present dates independently for each explicitly
selected bill. Require identical inclusive service dates and the acting resident's
participation. Exclude manual counts, fixed methods and finalized charges. Zero is
a valid submitted answer, distinct from missing. Grouping never grants an owner the
right to batch another person's corrections or expose another resident's dates.

Selected finalization commits once and creates one immutable snapshot per charge.
It never includes a newly ready bill or skips an invalid selected bill. Unselected
incomplete bills remain drafts. A reviewed revision and target IDs protect all batch
actions; repeat submissions with the same command identity are idempotent.

An invoice payment records one full provider payment for each selected unpaid child.
The recording owner is that batch's payer. Existing payment IDs, different payers and
snapshots remain unchanged. Paid-draft mismatches still require correction before
finalization. No partial provider funding, automatic debt netting or self-debt is added.

Reimbursement totals are derived from explicit positive per-bill allocations to one
recipient. Prefilling full outstanding amounts is only a draft convenience. Partial
amounts remain supported, and submission/confirmation both revalidate outstanding
balances. Pending transfers remain visible and do not reduce the amount owed. Receipt
confirmation remains recipient-only; cancellation, rejection and reversal retain the
existing permissions and reasoned history.

### Approved local workflow — October 15, 2026 (batch UI refined above)

- Every new bill has its own present-date submissions. Missing and submitted zero are
  different; changes to service dates retain in-range selections but require review
  and resubmission. Fixed equal-share charges do not require attendance submissions.
- Owners review a month and finalize bills independently. Finalized charge snapshots
  contain the billing month, service dates, participant/room roster, attendance, rules,
  engine versions and exact payable cents. Charge editing/reopening is deferred.
- Bills may finalize unpaid. Only a recorded full provider payment creates direct
  obligations to that payer. The owner recording "I paid" is the payer; co-owner edits
  cannot change the creditor. Draft funding mismatches must be resolved before finalization.
- The sender records a reimbursement with explicit per-bill allocations to one recipient.
  Only that recipient confirms. Pending entries do not reduce debt. The sender may
  cancel pending entries; recipients or owners may reject pending or reverse confirmed
  entries with a reason. Keep all transitions in history. Owners cannot confirm for
  another recipient. Recheck balances and revisions when submitting and confirming.
- All household residents can see everyone's charge/room totals. Attendance dates and
  private inputs remain visible only to that resident and owners. Unrelated transfer
  records and raw audit inputs are restricted.
- The local milestone uses explicit browser saves and synthetic accounts. These workflow
  permissions are not a claim of secure authentication or shared cloud persistence.

Members reimburse the member who paid a utility bill. Different bills may have
different payers. Preserve direct obligations; do not silently simplify debts.
Separate member charges, provider payments and reimbursements. In this local milestone,
the owner recording a provider payment is its payer; recording on behalf of another
payer is deferred. Document uploads remain deferred.

## Implemented foundation

### Workbook history is separate from operational settlement

Corrected workbook history is the default local presentation. Its period and room
allocations remain read-only compatibility results, including signed credits and explicit
multipliers. Room allocations and unallocated invoice adjustments are displayed separately;
their combined corrected household control total is not a finalized payable statement.
Preserve combined shared-room allocations without inventing a resident-level division.

The historical read model never supplies bills, provider payments or reimbursements to
the operational settlement engine. A worksheet's paid annotation remains a source note.
Owner identity grants management authority and does not imply the owner paid historical
bills. New bills use the existing exact-cent workflow and require explicit shared-room
weights where applicable.

packages/calculation/settlement.js provides pure inclusive date-overlap calculation
and settlement summaries from already reconciled integer-cent member charges.
Intervals are clipped and merged; null stay end means ongoing. No time-of-day or
timezone conversion is applied to date-only values. Inclusive endpoints are the
explicit initial convention, pending reconciliation with bill service-period wording.

Settlement supports one full provider payment per bill, different payers between
bills, partial reimbursements, pending/confirmed/reversed reimbursements, per-bill
obligations and member totals. Unpaid charges remain separate from reimbursable debts.
Provider payment entries supplied to this pure function must already be confirmed.
It does not authenticate users or implement a confirmation workflow.

Historical foundation as of October 14, 2026: these modules first connected to the
local verification UI without persistence. The October 15 monthly milestone now
connects them through application commands and browser saving. Authenticated shared
payment workflows remain deferred. Workbook calculation rules are unchanged.

## Presence billing contract (October 14, 2026)

The local workbook view now defaults to an audited corrected overlay while preserving
original evidence. Invoice rounding differences are separate unallocated control
adjustments, not fabricated changes to category amounts or resident debts. Their
room/member allocation policy is unresolved, so corrected workbook room figures are
still not payable settlement inputs. Missing invoices remain explicitly unverified.

`packages/calculation/billing.js` exports `calculateBilling(input)`, a pure preview
engine. It does not publish statements or save records. Workbook compatibility is
unchanged. The inferred starting profile is `presence-v1`: the source workbook
explicitly labels attendance as "Days present". Across 20 sheets electricity uses
room maximum-days, water/gas person-days, refuse equal rooms and internet equal
people. This supports a presence-based default, not an established absence-approval
workflow. The fixed-charge formulas ignore attendance, but the inspected workbook
has no zero-attendance example. Shared-room individual splits are not specified there.

Source checks found inclusive service periods consistent with some workbook counts,
but other counts disagree. An amount-matched electricity entry appears to apply tax
again to an already tax-inclusive invoice amount. These are reconciliation flags,
not permission to rewrite history. PDF text evidence is not a completed visual audit.

Input contract:

- `profile: 'presence-v1'`, `currency: 'SGD'` and explicit
  `rounding: 'member-largest-remainder-v1'` are required. Rounding is an opt-in
  calculation policy, not inferred from Excel or silently selected for a household.
- `members`: unique `id`, `roomId`, and `stays: [{ start, end }]`. Stays represent
  presence; inclusive endpoints are clipped and merged for each bill. Null/missing
  end means ongoing. One room per member per invocation; room moves are not supported.
- `bills`: unique `id`, `category`, `currency`, final non-negative `amountCents`,
  `start`, `end`, and explicit `participantIds`. Participants determine fixed-charge
  eligibility; absence alone does not remove them. No implicit household-wide roster.
- Optional per-bill `method`: `person-days`, `room-max-days`, `room-union-days`,
  `equal-rooms`, or `equal-people`. Defaults follow the observed category rules above.
  Actual room union is an explicit alternative, never a silent replacement for MAX.
- Room-based methods require `roomSplits: { roomId: { memberId: integerWeight } }`
  for every shared participating room. Weights must cover exactly its participants,
  be non-negative and have positive sum. No default 50/50 split is invented.
- Final amounts must already reconcile to source invoices. The engine rejects a
  `multiplier` field: tax extraction, invoice-level category/tax reconciliation,
  credits/refunds and balance-forward treatment remain separate unfinished work.
- Bounds: 1,000 members/bills/intervals, 366 days per bill, 100,000,000 cents per
  bill and 1,000,000 per split weight. Only SGD is supported in this version.

Exact member quotas use BigInt arithmetic. Largest fractional remainders receive
leftover cents, with ASCII stable member IDs breaking ties. This is member-level
reconciliation, not room-first rounding. Room totals are sums of member payable
amounts. Zero denominators are rejected even for zero-value bills.

Output contains profile/engine/rounding versions, bill dates, chosen methods,
denominators, eligible days, split weights, exact fractional cents, payable cents,
and rounding increments relative to floor. Member/room/household totals reconcile.
The bill `shares` shape is accepted by `summarizeSettlement`; callers must keep its
single-currency boundary. Published records must eventually snapshot these inputs
and results; changing a future UI selector must only recalculate drafts.

Tenancy-based profiles, manual payable overrides, rent weights, invoice tax
reconciliation are not implemented by this engine. The local UI now exposes the
supported per-bill method selector, explicit split weights and rounding selection.

## Shared-service gates and historical integration checklist

The October 15 local workflow above supersedes the earlier UI integration checklist
below. Consult IMPLEMENTATION_STATUS.md for current evidence; the server-side gates
remain required even when a browser-local journey works.

1. Collect explicit shared-room splits and household rounding selection; define
   absence approvals and verify date boundaries against source bills.
2. Add bill-date/stay UI and per-bill attendance; preserve manual historical mode.
3. Integrate the presence engine's reconciled individual cents with the application
   settlement workflow. Do not use display-rounded workbook amounts as payable amounts.
4. Define negative bill credit/refund handling and partial/split provider funding.
   Current settlement rejects these rather than inventing a creditor or refund rule;
   workbook calculation continues to support signed utility amounts.
5. Add authenticated, household-scoped persistence and confirmation permissions.
6. Add payment entry UI, outstanding-by-recipient views and desktop/phone E2E tests.

## Persistence contract to implement

- utility_bills: service dates, currency, amount, rule and revision.
- occupancies/attendance_entries: stay intervals and approved absences/overrides.
- published statement lines: resident, bill, exact rule version and payable cents.
- bill_payments: household, bill, payer, amount, paid date, reference, recorded-by,
  recorded-at and confirmation/reversal history.
- reimbursements: household, sender, recipient, currency, amount, paid date,
  reference, recorder, timestamps and confirmation/reversal history.
- reimbursement_allocations: transfer and immutable bill/member obligation target.

Enforce household-scoped relationships, positive transfer amounts, currency matching,
atomic confirmation, overpayment prevention, revision checks and idempotency. Do not
store an independently editable balance. Membership removal must not erase history.
Corrections must not silently redirect creditors or orphan prior reimbursements.
No business-table migrations or public write endpoints are enabled by this step.
