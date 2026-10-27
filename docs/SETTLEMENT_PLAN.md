# Settlement contract — household billing v3

This document owns financial and date semantics. The [v3 model](BILLING_V3.md) defines the workflow and tables; [project scope](PROJECT_PLAN.md) owns pending product extensions. Hosted removal, release acceptance and live operational state belong only in [V3-only release status](V3_ONLY_RELEASE.md).

## Dates, participants and exact money

- Service periods, billing months and actual payment dates are separate fields. Use inclusive date-only endpoints; merge and clip real attendance to each bill's service range. Date shortcuts use Asia/Singapore without timezone-dependent midnight arithmetic.
- Participation is explicit. Absence does not silently remove a participant from a fixed split. Preserve current/former membership and period-specific rosters; membership removal must not erase financial history. Supported ongoing stays/tenancies may keep an open end; a bill still needs its explicit closed service range.
- Supported methods are person-days, room maximum days, room union days, equal rooms and equal people. Room union requires real dates and is an explicit alternative to maximum days, never a conversion invented from historical counts.
- Shared participating rooms need explicit nonnegative individual weights with a positive total and complete participant coverage. Do not assume 50/50 or silently replace the household's selected policy.
- Current ordinary payable calculations use SGD minor units, exact intermediate quotas and deterministic member-level largest-remainder reconciliation with stable-ID tie breaks. Member shares sum to the bill; room totals sum member shares. Reject unresolved zero denominators rather than inventing shares.
- Preserve explicit GST-inclusive/exclusive entry and the current nine-percent exclusive conversion with bill-level half-up rounding. Imported source multipliers and invoice reconciliation remain separately evidenced inputs. Display rounding and workbook cache agreement do not by themselves establish payable amounts.
- Snapshot calculation inputs, participant/rule choices, exact results and versions at publication. Later settings or attendance changes cannot silently rewrite an issued snapshot.

The `presence-v1` engine retains its explicit SGD/rounding profile, at most 1,000 members/bills and 1,000 stay intervals per member, 366 days per bill, 100,000,000 cents per bill and 1,000,000 per split weight. These profile bounds do not convert historical counts or credits into ordinary input. Changes to limits, currencies, rounding, room moves, tenancy/rent policies or source tax treatment require a separate reviewed change; they are not implied by editing this plan.

## Bills, invoices and provider funding

Only authorized owners enter/edit bill values and category policies. Preserve creator and actual-payer attribution when a co-owner edits a bill. New ordinary invoices are already provider-paid: default payer is the recording owner, with an explicit alternative payer and actual payment date supported. Saving a grouped invoice creates all child charges and full provider-payment records atomically. An invalid child rejects the entire command.

Each charge retains category, service range, amount/tax basis, participants and any explicit method/room-weight overrides. Ordered invoice rows group input without combining different service dates into a fictitious common range. Moving a draft invoice between billing months remains revision-checked and is locked after publication; history is not regrouped automatically.

Imported or migrated unpaid records remain unfunded review items. No owner title, worksheet paid note or historical assertion invents a provider payment or creditor. A later supported funding/correction command must preserve actual payer, full amount, date, references and audit history. Resolve pending or confirmed dependent repayments before reversing their provider payment; correction/reversal must not redirect a creditor or orphan repayments, and must retain the required reason/history. Partial or split provider funding is a separate pending extension.

Repetition and presets reuse input only: create new invoice/charge identities, preserve stable preset/row identities and explicit fixed/variable choices, and review roster/source changes. Do not copy payment transactions, attendance, settlements or confirmation status. A repeated form is unsaved input; its eventual ordinary save still creates the required full provider payment.

## Personal attendance

Residents save their own coverage ranges without selecting bills. Saving declares the chosen absent dates and confirms the other days in that submitted range as present. Outside confirmed coverage, attendance stays unknown. Missing, explicitly zero, and needs-review are distinct states.

Range/calendar actions edit the draft; explicit Save submits it. Present/absent display mode must not invert the canonical data. A resident's confirmation cannot expose or amend another resident's private dates. Owner corrections require the applicable reason and notify the other party; initial entries and unchanged confirmations do not create amendment notices.

Historical attendance is typed count evidence, not guessed dates. Attendance-dependent methods require complete, valid coverage/count evidence for their exact service ranges; fixed methods do not. Changed source/range inputs require review. Calculation must not infer that unsubmitted days were present or stretch counts into dates.

## Expected bills and publication

Opening a period snapshots the configured expected-category checklist. Each item needs matching bill/category targets or an explicit Not due reason. Changing expectations must preserve relevant bill links and reasons and obey the current command's review restrictions.

Calculate through an ending period, including earlier unresolved periods. Missing bills, required attendance, unresolved funding or shared-room review block publication. A preview is not a debt or a payment. The server calculates from authoritative records rather than accepting client totals.

Publish exactly the reviewed targets and results under the reviewed household revision. Preserve immutable settlement versions, evidence and notification targets. Existing obligations carry by identity; a later publication does not charge an old bill again. A payer's own share is not a debt to themselves.

Before any repayment has ever existed, a retained replacement settlement version is allowed. Afterwards, use linked corrections. Reversing or cancelling a repayment does not erase that it once existed or reopen replacement as a shortcut. Corrections retain original snapshot versions and the charge chain.

## Transfers, receipts and refunds

Obligations remain directed to the actual payer. Never automatically offset unrelated opposing debts, reroute creditors or store a separately editable balance. Grouping a transfer to one recipient is a convenience; exact obligation-level allocations remain recorded.

Senders record genuine transfers with positive amount, actual date, recipient, allocations and optional reference. Support partial repayments within the current allocation rules. Pending entries remain visible and do not reduce outstanding debt. Prefilling an amount or prioritizing View pending transfer is not a confirmation or another transaction.

Only the recipient confirms an ordinary receipt. A sender may cancel their pending entry. A recipient or authorized owner may reject a pending transfer or reverse a confirmed one with a reason and retained history; ownership does not confer ordinary confirmation authority for someone else's receipt. Status changes, allocations, notices and command receipt commit together.

Honor a previously valid pending allocation after a linked correction. For example, if a valid pending $10 transfer is confirmed after the corrected charge becomes $6, record the actual $10 receipt and create a separate $4 refund obligation. Never pretend only $6 was received, discard the extra cash or net the refund against an unrelated debt.

Refunds, corrections and reversals remain within their original obligation chain. New transfers must satisfy the current allocation/capacity checks; the retained-pending confirmation rule is not permission to enter arbitrary new overpayments. Preserve confirmed, pending, rejected, cancelled and reversed history.

## Historical invoices and reconciliation

Keep stable period/member/invoice/bill identities, original source evidence, reviewed adjustments, immutable snapshots, historical funding and receipt allocations. Such records remain valid v3 data even where a field describes a legacy source. Removing an earlier implementation does not remove historical capabilities or original audit evidence.

Historical workbook mathematics retains its evidenced category amounts, multipliers and count-based denominators, including signed category credits. A payable imported invoice requires an explicitly reviewed positive full provider control total, exact category membership and explicit named shared-room weights. Normalize reviewed invoice room/member proportions to that control total in exact cents. Do not create a standalone negative obligation or silently allocate unresolved residuals.

Source changes invalidate the applicable review; hash-only changes with identical normalized content must not invent financial differences. Preserve saved historical evidence independently of the source files' availability. Published inputs remain immutable; later supported corrections require reasons and renewed review without rewriting earlier snapshots.

Only the specific owner-authorized historical reconciliation workflow may record imported historical receipts, using the actual sender and recipient, date, amount, target allocations and reason. This is distinct from ordinary recipient confirmation. Historical repayment assertions are evidence, not cash transactions. Unknown dates, amounts, counts or allocations remain unresolved and must not trigger duplicate payment requests.

Source documents and cached workbook output are verification evidence, not policy approval. Record unmatched, ambiguous or visually unverified source facts explicitly. Never substitute inferred tenancy, default room weights or a worksheet paid annotation for missing evidence.

## Persistence, privacy and review

The authoritative database stores typed household-scoped records plus settings, source evidence and immutable snapshot JSON. All child targets must belong to the authenticated household. Preserve stable identities, currency, record history and source provenance during maintenance; the [database runbook](DATABASE.md) owns actual migrations and recovery procedures.

Each write checks active verified identity, command permission, reviewed revision and its exact target/allocation constraints. Commit financial changes, audit history and command receipt atomically. Identical retries reuse the original command ID and return the retained result. Reusing an ID for different input or silently overwriting a stale revision must fail.

Browser drafts are separate from saved financial state. Restore never commits, and storage failure never becomes a success message. Retain unconfirmed submission identities and reviewed target/revision metadata until exact retry or explicit fresh review resolves them. Changed drafts must not reuse an earlier uncertain command as if it described new input.

Residents may inspect household charge/room totals without receiving another resident's private attendance, unrelated transfer details, raw audit inputs or private preset settings. Owners' broader access still requires verified identity and command-specific permissions. Dismissal retains notification history; it does not alter payment or settlement status.

## Explicit remaining boundaries

Standalone negative ordinary invoices, partial/split provider funding, room moves, rent/tenancy alternatives and new absence-approval rules require separate policy and implementation. Current linked correction refunds and reviewed historical signed-category arithmetic are supported and must not be labelled unfinished credit handling.

Primary-owner role administration, invitations/MFA and recovery objectives remain accepted work whose exact current implementation/evidence must be read from the [project plan](PROJECT_PLAN.md) and [implementation status](IMPLEMENTATION_STATUS.md). No earlier per-bill attendance or individual-finalization workflow is a current alternative.
