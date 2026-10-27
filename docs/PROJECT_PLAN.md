# Project plan — household billing v3

This document owns product scope and accepted requirements. The [settlement plan](SETTLEMENT_PLAN.md) owns financial rules, the [engineering plan](ENGINEERING_PLAN.md) owns technical acceptance, and [implementation status](IMPLEMENTATION_STATUS.md) separates capabilities from verification. The [V3-only release record](V3_ONLY_RELEASE.md) alone owns live deployment, release gates and environment cleanup status.

## Supported product

Deliver a responsive web application for shared household utility billing, personal attendance, published settlements and manually recorded repayments. Billing v3 is the sole application model. Firebase supplies hosted authentication; typed D1 records are authoritative. Historical records, source evidence, former residents and immutable snapshots remain part of this product.

Local development uses an isolated fictional household through the same v3 routes, schema and workflow. It must not require private household files or hosted credentials. Current setup and commands belong in the [README](../README.md) and [cloud setup](CLOUD_SETUP.md).

Web comes first. Android/iOS packaging and physical-device acceptance remain separate work. The Weixin target is retired. Document uploads, OCR/object-storage ingestion, bank/payment processing, SMS login, automatic offline command replay and regional replication are outside current delivery.

## Household workflow

1. Configure expected utility categories and explicit split rules. Each opened period snapshots its checklist; missing items need bills or a reasoned Not due decision.
2. Owners enter an individual bill or grouped invoice with explicit service dates, participants, tax basis, actual payer and payment date. New ordinary invoices are provider-paid on save; their charges, payments and reusable entry settings commit together. Previously imported unpaid records stay visible as funding/review items.
3. Residents confirm personal attendance over a date range without choosing bills. Unconfirmed dates remain unknown; submitted zero attendance is valid. Historical counts remain counts rather than invented dates.
4. Calculate through a selected ending period, including earlier unresolved periods. Show checklist, attendance, funding and shared-room blockers before publishing an exact reviewed settlement.
5. Publish immutable versions and carry existing debt by identity. Keep new charges, carried obligations, pending transfers, confirmed receipts and refunds distinguishable.
6. Senders record actual transfers, including partial amounts and allocations to the same recipient. Pending entries do not reduce debt. Only the recipient confirms an ordinary receipt; reasoned correction and historical reconciliation permissions remain distinct.
7. Support replacement before any repayment has ever existed and linked corrections afterwards. Preserve the original charge chain, payment history and separate refunds without offsetting unrelated opposing debts.
8. Keep attendance-amendment and payment/settlement notices until individually dismissed, with history and current status available.

Financial residents and former members do not automatically receive login access. Approved Firebase issuer/subject mappings, active membership and server permissions determine access. Residents see household charge transparency and only their own private attendance and related transfer details; owners have the broader reviewed household view. Membership changes must preserve creator, payer, recipient and historical identities.

## Entry and review requirements

- Keep service dates separate from billing month and actual payment date. Use inclusive date-only ranges and Asia/Singapore defaults. New-entry operational month defaults independently of history navigation; startup's earliest-period display selection is a separate rule.
- Explain category methods, eligible participants, explicit shared-room weights, exact cents and reconciliation. Never invent an equal room split, source date, historical payment or a replacement payer.
- Preserve entered values, convenience-source identities, reviewed revisions, target/allocation IDs and an unconfirmed command's retry identity through navigation, interrupted replies and failures. Restoring a draft never saves it. A conflict requires fresh records and explicit review before preparing a changed submission.
- Reduce repeated input with invoice repetition, stable presets/row identities, explicit fixed versus variable amounts and suggested periods. Prefill an amount only when explicitly fixed; variable rows start blank and offer Use previous amount. Whenever an amount is reused, keep its latest preset basis/category/participants coherent; editing an older invoice must not roll newer settings back. Prefer an unambiguous target-month period; an explicit next-period suggestion starts the day after the old end and ends one calendar month after that end, preserving month-end. Fill only pristine/empty endpoints, never overwrite edits. Repetition copies input settings, not payment transactions, attendance or publication; its eventual save follows the provider-paid v3 rule.
- Show the source of reused inputs, require review of changed participants/settings, and retain existing composer work. Any cross-category room-weight reuse must match the same named occupants, remain a proposal until explicit Save, and leave other category policies unchanged. Further convenience acceptance remains pending where current v3 evidence is incomplete; older per-bill attendance shortcuts do not replace personal attendance coverage.
- Prefer View pending transfer when appropriate while keeping another genuine transfer available. This navigation choice never confirms cash or changes debt.

## Loading, navigation and background work

The six startup sections are Home, Bills, Attendance, Balances, Household and Notifications. Each receives the authenticated household/member context and only its selected page projection. Empty households stay empty. An initial page ordinarily selects the earliest ordered period; a restored selection may trigger one follow-up read only after its authenticated draft scope is established.

Initial loading stays behind an accessible loading state until required data succeeds. Failure offers Retry and sign-out without presenting temporary zeroes as saved facts. Matching prior tab-memory data may display read-only during revalidation. Editing, dialogs and calendar controls stay blocked until fresh dependencies agree on revision and required controls/styles are ready. Home summary counts cannot substitute for detailed Bills form data.

After Home is interactive, owners may warm selected-period details and other periods needed by the form's operational month. Residents do not preload those details. Pending reads are shared; matching same-revision data may be reused. Navigation, form opening, saving and logout cancel queued work. Started requests may finish and remain counted. Optional network failure leaves Home usable; access failures follow the signed-out path.

A newer saved revision produces an accessible update notice without rewriting retained inputs, reviewed targets or pending submission identities. With no retained form, Home may revalidate once; that refresh must not start another speculative preload cycle. No polling or push synchronization is implied.

## Phone and accessibility acceptance

Support wide layouts and 390px/320px phone widths, portrait/landscape, safe areas and enlarged text without page overflow or obscured actions. Keep editable text at least 16px, primary action targets at least 48px and calendar cells 44px so seven columns fit 320px; preserve pinch zoom. Support keyboard focus/activation and errors attached to the actual input. Values changed in the last focused field must reach validation before Save reads them.

Dialogs must trap and return focus, keep background content inert, and handle nested Back/Forward steps without losing drafts or leaving stale scroll/focus locks. Keyboard occlusion must keep the focused field and Save visible. Hidden retained pages must not mount active overlays.

Automated browser widths and simulated keyboard geometry do not establish physical-phone usability. Actual iPhone Safari and Android Chrome, VoiceOver/TalkBack, interruption, keyboard/toolbar changes and uncoached owner/resident journeys remain explicit acceptance work.

## Accepted work requiring separate completion

| Area | Requirement and boundary |
| --- | --- |
| Ownership administration | Multiple owners are allowed. The creator is the initial primary owner; only the current primary may grant/revoke ownership or transfer primary ownership to another active member. Transfer requires confirmation/revision checks, promotes the recipient, keeps the former primary as an ordinary owner, and cannot erase creator/payer history. Protect the primary and last owner. Current v3 capability must not be described as a completed role-management UI/API. |
| Identity lifecycle | Invitations, MFA, account recovery and additional real login provisioning need their own design, approval and genuine authentication evidence. A financial membership record is not an invitation. |
| Input convenience | Verify remaining repeated-entry, fixed-preset, source-review and autofill details against v3, preserving the paid-on-save and personal-attendance rules. Do not reintroduce retired workflows to satisfy an old shortcut. |
| Financial extensions | Standalone negative ordinary invoices, partial/split provider funding, rent/tenancy alternatives and room moves need explicit rules before enablement. This does not defer implemented linked correction refunds or signed historical category arithmetic inside reviewed positive invoices. |
| Source/policy decisions | Real source-bill dates/tax reconciliation, household-specific weights, any new absence-approval policy, and retention/recovery objectives require evidence or an explicit decision. Unknown facts remain review items. |
| Delivery | Complete matching correctness, authentication, native CPU, account-capacity, preservation/recovery and device acceptance for the exact candidate. Deployment or a local build alone does not complete these gates. |

The approved internal development capacity profile is two full hosted verification passes daily, plus two manual testers each making up to fifty visits and twenty saves. Use the unchanged fivefold reserves, account usage/other-use allowances and thirty-day retained-storage horizon. Current acceptance and any blocker belong solely in the [release record](V3_ONLY_RELEASE.md).
