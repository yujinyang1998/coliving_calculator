# Owner mobile design decisions

Last updated: 1 November 2026. This folder is the saved design source for the mobile owner experience. Continue from these files and decisions when changing the preview; earlier chat attachments are historical references.

## Current files

| File | Purpose |
| --- | --- |
| `period-strip.html` | Shared sliding period controls and persistent position bar for Bills and Attendance. |
| `owner-shell.html` | Overview, Attendance, shared navigation and the integration with Bills. |
| `bills.html` | The full approved compact Bills flow. |
| `payments.html` | Owner Payments, approved Header action/Add payment and local sample repayment state. |
| `settings.html` | Approved owner Settings: personal phone alerts, appearance and export controls. |
| `settings-exports.html` | Local sample Excel workbook and complete JSON export helpers. |
| `household-rules.html` | Approved Household rules presentation with expected-category switches and local split-rule editors. |
| `people-rooms.html` | People & rooms visual proposal with local residents, rooms and dated assignment history. |
| `household-setup.html` | First-time household creation and setup proposal with local rooms, residents, optional owner occupancy and personal invitations. |
| `notifications.html` | Bell dropdown, sample notifications, deep links and the three notification layouts. |
| `start.html` | Starts the combined preview. |
| `owner-mobile.html` | Combined editable preview fragment: the ten owner sources plus the separate, initially hidden household-setup flow. Grouped updates is the approved notification style. |
| `index.html` | Standalone browser preview. |
| `build-preview.cjs` | Rebuilds the combined and standalone previews from the saved sources. |
| `verify-preview.cjs` | Checks the saved combined preview's navigation, drawer, attendance toggle and preserved Bills controls. |
| `notification-options-layout.html`, `notification-options-start.html` | Source for the notification comparison carousel and initially open dropdowns. |
| `notification-options.html`, `notification-options-preview.html` | Generated comparison of three complete, independently interactive app prototypes. |
| `verify-notifications.cjs` | Checks all three dropdowns, exact deep links, draft preservation and mobile layout. |
| `payments-preview-start.html` | Opens the Payments proposal for review without changing the app's Overview landing default. |
| `payments-preview.html`, `payments-preview-browser.html` | Generated full-app preview starting on Payments. |
| `payment-entry-preview-start.html`, `payment-entry-preview.html`, `payment-entry-preview-browser.html` | Full-app review preview starting in Add payment to demonstrate the resident strip and amount defaults. |
| `verify-payments.cjs` | Checks balances, partial reporting, recipient permissions, retained history/drafts, source links and protected published versions. |
| `verify-payment-coverage.cjs` | Checks published bill composition, combined receipts, carried balances and live allocation previews. |
| `verify-payment-navigation.cjs` | Checks the slide-up preview, one-step Back, scroll/focus restoration and draft preservation. |
| `verify-received-payments.cjs` | Checks owner-recorded receipts, oldest-first allocation, pending-report conflicts, provenance and reversal. |
| `payment-action-*-config.html`, `payment-action-wording-controls.html` | Historical comparison placement and wording settings for the payment action. |
| `payment-action-options-layout.html`, `payment-action-options.html`, `payment-action-options-preview.html` | Saved comparison of three full-app designs; Header action with Add payment is approved. |
| `verify-payment-action-options.cjs` | Checks each comparison's global payment entry, payer drafts, review, navigation, financial behavior and mobile layout. |
| `verify-resident-payment-picker.cjs` | Checks the approved resident strip, full-balance defaults, edited drafts, changed balances, gestures, focus and mobile layout. |
| `settings-preview-start.html`, `settings-preview.html`, `settings-preview-browser.html` | Full-app review preview opening Settings; normal login still lands on Overview. |
| `verify-settings.cjs` | Checks Settings navigation, preferences, specific previews, export contents/downloads and mobile layout. |
| `rules-preview-start.html`, `rules-preview.html`, `rules-preview-browser.html` | Full-app review preview opening Household rules; normal login still lands on Overview. |
| `verify-household-rules.cjs` | Checks the Rules proposal, local drafts, explicit shared-room weights, navigation, preserved financial state and mobile layout. |
| `people-preview-start.html`, `people-preview.html`, `people-preview-browser.html` | Full-app review preview opening People & rooms; normal login still lands on Overview. |
| `verify-people-rooms.cjs` | Checks local resident/room flows, dated moves, identity/history, drafts, preserved source data and mobile layout. |
| `invitation-preview-start.html`, `invitation-preview.html`, `invitation-preview-browser.html` | Full-app review preview opening Jay's sample invitation, with Back through the resident detail to People & rooms. |
| `verify-people-invitations.cjs` | Checks local invitation lifecycle, immediate acceptance fixtures, preserved resident/history identity, drafts and mobile layout; does not verify live authentication or delivery. |
| `household-setup-preview-start.html`, `household-setup-preview.html`, `household-setup-preview-browser.html` | Full-app review preview opening first-time setup while retaining the complete existing owner example in its original context. |
| `verify-household-setup.cjs` | Checks setup forms, owner occupancy, retained drafts, invitation-session isolation and mobile layout. |
| `verify-household-entry.cjs` | Checks both drawer entry points, contextual Create/Resume/View labels, saved setup forms and return to the original People/Bills page. |
| `ARCHIVE.md` | Earlier designs, their status and exact archived copies. |

Run `node work/design/mobile-owner/build-preview.cjs` from the repository root after changing the source fragments. Rebuild the outputs instead of editing generated copies independently.

The build uses Node, Python and the installed Visualize renderer. If its installation moves, set `VISUALIZE_RENDERER` to the current skill's `scripts/render.py`; `PYTHON` can select a Python executable.

The design is a local interactive prototype with sample data. Saving these files preserves the design and its decisions. It does not save real household records or make prototype entries durable across reloads. Production application and billing backend changes are separate work.

## Keep these decisions

- Design the owner experience first; the resident experience remains a separate view to design later.
- Login lands on **Overview**. A review preview may initially open Bills to show the work being discussed.
- Primary navigation is **Overview, Bills, Attendance, Payments**. There is no separate Split page; settlement review belongs to Bills.
- The top-left menu **slides in from the left**, with People & rooms, Household rules, Settings, Notifications and Account. Do not replace it with a centered dialog. Use the same menu presentation across pages.
- Keep a simple **notification bell at the top right** across pages. It opens a **dropdown/popover under the bell, never a separate Notifications page**. Each notification jumps directly to the relevant record or dates. Do not add an invented unread count to the bell.
- Keep mobile actions visibly tappable, using native buttons, switches, date fields and dropdowns. Retain accessible labels, keyboard operation and useful touch targets.
- Preserve accepted controls and flows when simplifying a screen. A reduced summary cannot replace an already designed page.
- Period/month navigation uses the sliding strip and position bar only. **Do not add period dropdowns or dropdown chevrons.** The latest instruction supersedes the earlier decision to retain them inside selected chips. Other bill-entry dropdowns, such as category and payer, remain appropriate.
- **Show no more than one calendar month into the future**, relative to today's month in **Asia/Singapore**. Clamp stale saved or linked attendance selections to that limit, reject out-of-range navigation, and filter future billing/history entries from the displayed selectors without deleting stored records. For example, on 30 October 2026 the last selectable calendar month is November 2026. Handle year rollover. This limits period navigation/creation, not the independently entered actual service dates of an individual bill.

## Overview

- Default chart measure: **total household costs**.
- Keep the selected total, comparison, history chart and **cost breakdown immediately below history**.
- Keep the compact month/period buttons shown with the history chart. The user explicitly likes this presentation.
- **Swipe horizontally** to reach more history; do not add previous/next arrows to Overview. The chart and month buttons move together continuously in a shared horizontal strip, with native touch momentum and support for dragging with a mouse. Keep the selected total, comparison, chart selection and breakdown in sync without replacing the scrolling track mid-gesture.
- **Always default to the latest available period** when opening/reloading Overview or returning to it from another page. An older saved selection must not override this default.
- The current sample includes eight fictional periods, Feb–Mar through Sep–Oct 2026, to demonstrate reaching older history. Show about four period buttons at once. Every period must remain selectable by swiping as well as by tapping its button. Navigation is bounded by available history; it does not create bills or invent real household records.
- **Approved swipe cue:** The user approved a partially visible neighbouring month plus a slim persistent position bar below the month strip, replacing the extra "Swipe months" caption. At the latest period an older month peeks in from the left; at the oldest period a newer month peeks in from the right. Use this pattern consistently on Overview, Bills and Attendance.
- The position bar tracks the actual scroll offset. Its thumb width represents the visible portion of history. It can be dragged or tapped, and supports keyboard arrows and Home/End through a native range control with a 44px hit area. Hide it when there is no horizontal overflow. Keep chart, selection, totals and breakdown synchronized.
- Break down Electricity, Water, Gas, Refuse and Internet, with matching category colors, amounts and shares. Totals must reconcile.
- Use the same saved bill amounts as Bills. Distinguish a bill not yet recorded from a bill explicitly marked not due; do not invent a zero-value bill.
- Retain the shortcut to settlement review.

## Bills

The user chose **Compact toolbar**. Restore and preserve the full flow from `bills.html`; do not substitute a read-only category summary.

- **Add bill** is the primary button in the Bills heading.
- Period selection uses the approved **sliding month strip, peeking neighbours and persistent position bar**, replacing the old previous/next arrow pair. Every chip is a normal selectable button with its short label and year. **No period dropdown or chevron remains.** Show exact dates beneath the strip/bar, such as **16 Sep–15 Oct 2026**.
- Swiping and the bar navigate only existing allowed periods. They must not silently create a new one.
- Put **Add next period** as a secondary outlined button in the exact-date caption row beneath the strip, separate from the primary **Add bill** header action. It opens the same compact date dialog with an explicit **Create period** action.
- Offer creation only when the suggested closing month is within next month's limit. Once the latest allowed period exists, hide the creation action. Bound the dialog's date inputs and validate the limit in the save handler as well, so changing HTML attributes cannot bypass it. Do not delete any existing future records; keep them outside the currently available navigation range.
- Suggest the next period from the previous period: start one day after its end and carry its closing day into the next month. Clamp short months and preserve month-end behavior.
- Adding a bill allows its own service start/end dates. For the same category, suggest start = previous bill end + one day and carry the previous closing day into the selected bill month. The user chose the **previous closing day**, not automatic calendar month-end. Preserve manually entered dates.
- If there is no usable prior bill, offer an explicit fallback to the selected billing-period dates. If prior bill ranges are ambiguous, let the owner choose a source or enter dates.
- **Amount includes GST** is a true toggle switch for each charge when adding or editing. Preserve the original entered amount and GST basis when reopening, without adding GST twice.
- Warn when the category already exists in the selected period. A matching category, dates and gross total receives a stronger duplicate warning. An intentional additional bill remains possible.
- Keep **Delete draft**, **Undo**, **Continue draft** and unfinished entries scoped to their period. Do not rename the action to Discard draft. Preserve entered fields when navigating away.
- Do not ask for an actual provider payment date or reference. Routine provider-payment review is removed; show **Fix payment record** only for a genuine recorded mismatch.
- Confirmed edits retain the amount, GST toggle and date range. Published corrections require a reason and preserve prior versions and payment history.
- Keep review of earlier unresolved periods, missing-bill/not-due handling and publication guards. Attendance integration must not remove existing financial checks.
- Bills now exposes the same eight fictional historical sample periods as Overview. The six older chart-only fixtures have matching published invoice fixtures for demonstration, using the same keys and amounts to avoid duplicate history or unresolved fake past bills. These are not imports of real household records.

## Attendance

The user chose **Bottom controls** from the calendar layout alternatives. Older carousel selection metadata is not a new approval or a reason to change that choice.

- Use a calendar and compact resident buttons, not large resident cards or a range-entry form.
- The **Present/Away toggle is above the calendar**. Choose a mode, then tap dates directly.
- A second tap on a day already marked in the active mode **unselects it to Unconfirmed**. A tap on the opposite state applies the active mode. Clearing a saved day remains an unsaved change until Save; it must restore the required-attendance blocker when saved.
- Automatic earlier-day filling preserves deliberately cleared draft dates. The explicit **Fill unconfirmed** button includes those cleared dates as well as previously blank dates.
- The drag action is fixed by its starting date. Starting on a date already marked in the active mode **clears the crossed range to Unconfirmed**. Starting on an unconfirmed date or the opposite state paints the active mode. Erasing does not auto-fill earlier days. Keep reverse drag, crossing calendar rows, backtracking to shorten the range, cancel, and one-step Undo behavior.
- Marking an Away day fills earlier **unconfirmed** days in the displayed month as Present, clipped to tenancy. Preserve earlier recorded or draft Away dates, and leave later dates unchanged.
- The **sliding month strip, peeking neighbours and persistent position bar** stay directly **below the calendar**, replacing its previous/next arrow pair. Every month chip is a normal button; **no native month dropdown remains**. Keep the year visible. Attendance uses calendar months independently of billing periods, including months with no bills. Preserve access to earlier months while clipping the rolling month window at next month's limit; selecting a new year must not reveal further future months.
- Bills and Attendance commit a swiped month after the gesture settles, preserving the scrolling controls during the gesture. Keep native touch momentum, mouse dragging and keyboard/range controls. Attendance retains its per-month drafts and selected month; the latest-period default remains an Overview rule.
- Preserve independent drafts by resident and month, owner reasons, saved versus unsaved states, and published history.
- The owner can record anyone's attendance; saving another resident's entry requires a reason. Tenancy limits which dates can be entered.
- Unknown dates stay unknown. Do not convert historical totals into invented daily records or fill holes merely because two selected dates surround them.

## Attendance notice and settlement review

- Keep Overview focused on costs, history and breakdown.
- In Bills, use one quiet line beside settlement review, for example **Attendance missing for 2 people**.
- In settlement review, show the affected names and exact missing dates with buttons opening the correct resident and calendar month.
- Block publication until all required saved attendance is present. Draft dates do not resolve the blocker. Keep the check in the publish action as well as the disabled button.
- Require attendance only for the participating residents and actual service dates of attendance-based bills, clipped to tenancy. Fixed-share bills do not require attendance. Later unrecorded calendar dates must not block an earlier service period.
- Retain published attendance/calculation snapshots and correction history.
- Do not reintroduce the rejected dashboard attendance cards, readiness checklist, action dock, attendance task badge/bell or separate attendance action inbox. The newly requested general notification bell is a separate navigation shortcut.

## Notification dropdowns — Grouped updates approved

The user explicitly chose **Grouped updates**. Use it in the main preview. Keep the other named options as references; do not infer a new approval merely from a carousel selection:

- **Compact list:** concise rows with icon, title, context and an unread dot; historical alternative.
- **Grouped updates:** the approved version, distinguishing Needs attention from Recent updates inside the dropdown.
- **Detailed previews:** larger tappable previews with more context and explicit action labels.

All three use the same behavior:

- Open under the top-right bell over the current page, with no route change or full-page notification screen. Close using the bell, close button, Escape or an outside interaction within the product. Focus returns to the bell when appropriate. The dropdown is nonmodal; it does not make the underlying app inert.
- Preserve the current Overview selection, attendance draft/reason and unfinished bill values when opening and closing. A jump can navigate to the destination, but must retain the unfinished entries on the source page.
- Sample events use real targets within the fictional prototype data: Jay's 6–15 October attendance reminder, the Sep–Oct Electricity charge and the Aug–Sep published settlement. They do not send emails, push notifications or messages.
- Attendance opens the correct resident and calendar month, respecting the future limit. Bill activity opens the invoice and highlights its relevant charge without immediately entering edit mode. Published-settlement activity opens its retained published review.
- Clicking marks the activity read and keeps it in the dropdown history; read state and a resolved attendance reminder are distinct. No dashboard readiness card, task counter or extra notification permission flow is introduced.
- Keep the full approved app in every comparison option. Each candidate has unique DOM IDs and its own app/controller state; do not replace previously designed Bills/Attendance pages with simplified mock destination screens.

Build the previews with `node work/design/mobile-owner/build-preview.cjs`. The module's `style` value is `grouped`; the comparison builder can still produce all three styles.

## Payments — approved current design

The user approved the current Payments design on 31 October 2026 after reviewing Header action/Add payment, the sliding resident picker and automatic full-balance defaults. Preserve this baseline and the accepted breakdown, Back and oldest-first allocation behavior when making later changes.

- Keep all outstanding published obligations together, including earlier unpaid balances. A calendar filter must not make carried debt disappear. Show the originating period(s) on each balance and retain a link to its published settlement.
- The current proposal offers **Yours**, **Household** and **History** views, compact transfer rows and separate To receive / To pay totals. Opposing directed debts remain separate; do not silently net them.
- Derive balances from retained published snapshots through `bills.html`'s `getPaymentContext()`, deduplicating periods sharing one settlement. Unpublished Sep–Oct bills are not payable.
- Ordinary payment reports are recorded by their sender and confirmed by their actual recipient. The owner can also record money personally received through **Add payment**. This retains the resident as sender and the owner as the receipt's actual recorder; it does not impersonate the resident or authorize recording money paid to another creditor.
- Pending reports do not reduce outstanding debt. Display their amounts and whose confirmation is needed separately. Confirmation reduces only the corresponding directed obligation and can cover a partial payment.
- Recording an existing transfer uses its actual amount and date sent, defaulting to today. Do not add a reference field or a pretend bank-transfer action. Preserve unfinished amount/date entries across notification dropdowns and navigation.
- Keep status history for confirmed, pending, cancelled, rejected and reversed records. Cancellation is sender-only while pending. Rejecting or reversing requires a reason and the relevant recipient/owner authority. Never delete or silently edit a receipt.
- Source rules are in `CONTEXT.md` and `packages/billing-v3/workflow.js`, especially `recordTransfer`, `changeTransfer`, `obligationBalance` and `publishSettlement`.
- The Payments sample is fictional: older obligations are mostly settled, one Jul–Aug amount remains carried, and recent reported/confirmed transfers illustrate the normal states. The Aug–Sep invoice fixture now excludes Lin, whose tenancy starts on 25 September; costs, provider payers and version stay the same.
- The initial proposal shows **$353.72 to receive** and **$16.64 to pay**, separately. The incoming total includes Jay's **$40 awaiting confirmation**; it decreases to $313.72 only after Alex confirms that receipt. Maya's balance includes a $20 carry from Jul–Aug. A new $5 Alex-to-Maya report remains pending and does not reduce Alex's $16.64 debt until Maya confirms it.
- Balance rows and payment details link to their actual published settlement. Payment amount/date drafts and correction reasons are retained by their specific transfer/action when navigating away or opening notifications.
- Once any repayment has been recorded, preserve that settlement and require a linked correction rather than overwriting it with an amendment. The first prototype guards that boundary; creating linked corrections is not part of this Payments design pass.

### Combined payments and carried balances

The user asked to combine the periods/bills covered by a payment, including several months paid together. This is part of the current approved Payments baseline.

- Group outstanding balances by the same sender and recipient across published settlements. One actual payment may allocate to several of those obligations. Opposing debts and different recipients remain separate.
- Show earlier unpaid amounts explicitly as **Carried forward**, retaining their originating billing period and identity. Do not copy an old charge into the latest period or count it twice.
- Open a billing period's breakdown using a normal button to see the published bill categories, individual service dates and original debtor shares. Different bill ranges may overlap or have gaps; do not replace them with a misleading continuous coverage span.
- **Applies to** shows the exact amount of a payment assigned to each period. Unpaid published balances accumulate for the same resident and recipient. Receipt allocation always clears the oldest outstanding period first, ordered by its closing date, before applying the remainder to newer periods. There is no manual period chooser or allocation override. This fixed rule supersedes the earlier suggestion that covered periods could be changed. Stored payment allocations remain visible in history after confirmation, cancellation or reversal.
- A partial receipt is allocated to a period/pair obligation. The bill list shows that obligation's original composition before payments; it must not invent a per-category allocation of a partial receipt or attribute an unspecified remaining amount to a particular bill.
- Derive bill components from the same retained published invoice rows, participant order and exact-cent share calculation used for obligation totals. Live edits must not rewrite the source breakdown of a published debt.
- Retain the original billing-period metadata and each invoice's source period when publishing. A shared settlement may include multiple billing periods; keep its combined allocation amount together and show the original periods/dates without inventing subperiod allocations. Bill service dates do not determine which billing period owns the charge.
- The refined fictional sample adds a **$100 Maya → Alex** report covering **$20 Jul–Aug + $80 Aug–Sep**. Initial outstanding totals remain **$353.72 to receive** and **$16.64 to pay**; incoming reports awaiting confirmation total **$140** including Jay's existing $40. Confirmation of the combined $100 clears the old $20 and leaves $101.86 of Maya's Aug–Sep balance. Pending reports do not reduce either period's outstanding balance.

### Settlement preview and Back — approved

The user chose the **slide-up preview** and explicitly asked Back to return to the originating screen. This supersedes the earlier direct settlement link into Bills and the Payments Back shortcut to its main list.

- Replace the competing **Show bills** / **View settlement** buttons with one **View breakdown** action. It opens a read-only slide-up preview over Payments, retaining its selected bottom-navigation item.
- Show the selected period's retained bills, actual service dates and original shares, alongside the amount applied by this payment when opening from a receipt. Keep partial payment allocations distinct from the original bill composition.
- Close, Escape, backdrop dismissal, a downward swipe on the header/handle and browser Back dismiss the preview first. Restore the exact originating screen, scroll position and triggering control; preserve drafts and expanded sections. Keep a visible Close button and keyboard access.
- Ordinary Payments Back returns one step: payment review to the originating resident balance or History, then to the previous list. Record and issue forms return to their own starting screen, retaining unfinished values.
- **Open in Bills** is an explicit secondary action inside the preview. Its settlement view offers **Back to payment**, which returns to the original payment context and restores the previously selected Bills presentation. Normal navigation and notification settlement links keep their own behavior.
- Keep this behavior in the full combined app and all saved notification comparison candidates. All payment balances, confirmation permissions, exact-cent allocations and retained history remain unchanged.

### Direct receipt entry and accumulated balances — approved

The user approved direct receipt entry and confirmed that accumulated debt always clears the earliest months first. The later **Header action + Add payment** selection supersedes the original Record received label and per-row placement.

- Offer **Add payment** in the Payments heading, with an optional contextual entry from a resident's balance. The actual recipient is fixed to the logged-in owner. Use **Payment received**, **Amount received**, **Date received** (Today initially), the read-only **Applies to** breakdown and **Save payment**. Keep drafts separate from outgoing reports, including through Back, navigation, notifications and the slide-up preview.
- Save one immediately confirmed, recipient-recorded receipt with the original resident sender, actual received amount/date, exact oldest-first allocations and an audit entry identifying the owner. Show this provenance in receipt details and preserve it on reversal. The owner cannot record a receipt addressed to someone else.
- Plan received money against the complete remaining debt after confirmed receipts. A pending report does not clear old debt and must not cause a receipt to silently skip an earlier period.
- Preserve pending allocations. A new receipt conflicts only when its planned amount plus pending reports for an obligation would exceed that obligation's remaining balance. Offer the relevant reported payments for review; never silently rewrite reports or confirm a different payment. A matching amount is only a possible duplicate, so confirming its existing report is an explicit action. A distinct receipt can coexist with pending reports when both still fit the balances.
- Confirmation of a report must also follow the current oldest-first plan. Resolve earlier outstanding reports rather than clearing newer debt first. Keep recorded allocations immutable; reversals restore their original obligations and the next receipt again applies oldest first.
- This is a new capability in the design prototype. Production `recordTransfer` remains sender-only and the imported-history reconciliation exception is unchanged; implementing recipient-recorded receipts in the real app/backend is separate work.

### Payment action placement and wording — Header action approved

The user rejected the stacked **Review** / **Record received** row presentation and the **Record received** phrasing. Direct receipt entry and automatic oldest-first allocation remain required. The user asked for a separate page action, similar to **Add bill**, and several designs informed by web research.

The user explicitly chose **Header action** with **Add payment**. It is now the main design. The saved comparison retains the following treatments as historical references:

- **Header action (approved):** a primary **Add payment** button beside Payments, matching Bills. Pending reports keep a quieter contextual **Review payment** action; creation is removed from resident rows.
- **Floating action (historical alternative):** one labelled bottom action above the existing navigation, with safe space for content. A compact **Needs confirmation** list separates reported transfers from ordinary balance rows.
- **Action strip (historical alternative):** a full-width action below the totals, followed by the confirmation list and then plain balances.

All use one **Payment received** form with resident selection, amount, date, read-only oldest-first breakdown and **Save payment**. Resident selection stays inside the form. The newer instruction below replaces the original native resident dropdown with the shared sliding picker. Each resident's unfinished values remain separate. Historical comparison wording controls still offer Add payment, Record payment and Log payment; the approved canonical label remains **Add payment**. **Confirm received** stays inside reported-payment review.

The default payment configuration is now Header action/Add payment. Each comparison option still includes the complete application with unique IDs and independent state. The user's written choice is the approval; a carousel selection or wording experiment alone remains insufficient.

Research informing these proposals:

- [GOV.UK Button guidance](https://design-system.service.gov.uk/components/button/) recommends one main call to action and warns that too many competing actions make the next step harder to identify.
- [Android layout actions](https://developer.android.com/design/ui/mobile/guides/layout-and-content/layout-and-nav-patterns) supports one prominent floating action and placing secondary actions near the related content. The floating candidate adapts that principle for this mobile web prototype.
- [Apple button guidance](https://developer.apple.com/design/human-interface-guidelines/buttons) recommends concise labels that communicate the action, often beginning with a verb.
- [QuickBooks payment recording](https://quickbooks.intuit.com/learn-support/en-us/help-article/invoicing/record-invoice-payments-quickbooks-online/L4ZadDW7F_US_en_US) distinguishes entering an already received payment from processing it, and offers a create action followed by customer selection. Our form keeps the app's fixed oldest-first allocation instead of borrowing its manual invoice selection.

The layout recommendations were inferred from that guidance, not a usability study. The user subsequently chose Header action/Add payment explicitly.

### Resident picker and amount defaults — approved

The user explicitly accepted the completed presentation with "Okay I like this" on 31 October 2026. Keep the following behavior as the saved baseline.

- In Add payment, select a resident using the same native horizontal button strip as the month picker, with peeking neighbours and a persistent position bar when there is overflow. No resident dropdown or previous/next arrows. Two residents fit cleanly without a redundant bar; larger households can swipe or use the bar. Keep names and owed amounts visible on the buttons with full accessible names.
- Opening the global action does not silently choose a resident. The amount and save action become available after selection. A contextual action from a resident's balance can preselect that resident.
- On a fresh selection, fill the resident's **full current outstanding balance owed to this owner**, including earlier carried amounts. Pending reports are still unpaid, so do not subtract them from this default. The sample is Maya **$201.86** and Jay **$151.86** initially.
- The amount remains editable for partial payments. Preserve a resident's explicitly edited amount, intentional blank and date when switching residents or returning through Back, notifications, Bills and the breakdown preview. An untouched automatic amount follows a changed balance; a saved receipt starts the next entry from the new balance.
- Selecting another resident remains the same form/navigation step and updates the amount and oldest-first breakdown after the swipe settles. Keep the scrolling track intact during the gesture and clean up its controller when the form is replaced or suspended.
- Use the shared strip's optional unselected mode for this form; month pickers retain their existing selected-month behavior. Keep pending-report conflict handling, recipient permissions, exact allocations and reversal history unchanged.

## Household rules — approved presentation

- Keep this as a separate drawer destination, as explicitly requested. Its agreed scope is expected bill categories and category split rules. People, rooms and tenancy belong to People & rooms.
- Confirm the intended category methods before presenting configurable financial defaults as approved. The authoritative model's existing mapping is Electricity: room maximum days; Water/Gas: person-days; Refuse: equal rooms; Internet: equal people. This is existing source evidence, not a new user approval of current policy or occupant weights.
- Expected bill defaults affect newly created periods; each existing period retains its checklist. Split policy changes affect unpublished ordinary bills and future bills, subject to explicit bill overrides. Published settlements retain their original snapshots; corrections stay explicit.
- Room maximum days is the largest individual attendance count in a room; room union days counts dates with anyone present. Room-based methods require explicitly named occupant weights for shared rooms. Do not assume equal occupant shares or infer a date union from historical counts.
- The current mobile Bills prototype uses equal participant shares and treats non-Internet categories as needing attendance. Introducing functional rule editing needs a scoped calculation/blocker integration, including fixed-room Refuse, while preserving existing published snapshots and payments. Do not claim that adding a Rules form alone implements the production financial model.
- The user approved the visual presentation and asked to move to the next view. Preserve the compact category list, expected switches and focused method editor. The sample mapping is not a production policy change or approval of real household occupant weights.
- The user explicitly requested to see the design before confirming the methods. Show the existing model's category mapping as **sample values for visual review**, not as approved real household preferences. Preserve the original Overview/Bills/Attendance/Payments/Settings pages in the combined preview.
- The proposal uses one compact list of five category rows. Each category has an **Expected bill** switch and its current **Split rule** button, avoiding duplicated category lists. Tap the method to enter a focused editor, then use **Save rule** and **Back**. Preserve per-category drafts across Back, the bell and navigation.
- All five supported methods are available in the editor with short, accurate explanations. Show named occupant-weight fields only when the actual sample roster has a shared room; do not invent roommates or equal weights. An explicit Equal shares action may fill equal named weights. Validate integer weights and a nonzero room total.
- Rules saves in this proposal change the local design configuration only. They do not recalculate the existing Bills sample, alter attendance blockers, change expected-bill checklists or rewrite published settlements/payments. Functional integration is separate work after review. Include the local Rules configuration in the complete sample JSON export, keeping the financial source unchanged.
- Fresh `verify-household-rules.cjs`, `verify-settings.cjs` and `verify-preview.cjs` checks pass. Verified five sample defaults, tap/keyboard switches, all method choices, retained per-category drafts, explicit shared-room validation, unchanged Bills/payment/snapshot/blocker data, comparison isolation, unique IDs and 320/390/736px layouts. Full-phone list and editor screenshots were visually checked. Both comparison fragments remain below 1 MB.

## Household creation and setup — approved presentation

- On **1 November 2026**, the user accepted the end-to-end journey and requested the household creation/setup UI. Begin this design after sign-in and email verification; the review uses fictional Alex's existing account. Account signup/sign-in screens remain separate design work, and no real account or household is created.
- Keep four short steps: **Household → Rooms → Residents → Invitations**. Show a quiet step indicator, one main forward action and native Back controls. **Save & exit / Resume setup** retain unfinished form values. Do not add a permanent onboarding checklist or readiness cards to Overview.
- Household creation asks for the household name. The creator gets owner access. **I also live here** is an optional On/Off switch, initially Off; owner access does not itself establish occupancy or a share of household costs.
- Add editable room names with stable identities. Require a room before assigning residents, allow several residents in the same room, and prevent removing a room while a setup resident uses it. Blank or duplicate room names must be resolved explicitly.
- Add residents with name, room and move-in date, keeping compact rows and focused Add/Edit forms. Each new resident has their own identity and can exist without a login. If the owner also lives here, collect their room and move-in date and show their account as already linked. An owner who does not live here is not inserted as an occupant.
- Invitations are optional and personal to each existing setup resident. Reuse the accepted Share-first invitation design, seven-day expiry, QR/code alternatives, replacement/revocation and immediate verified-account acceptance. Setup can finish with no invitations sent or accepted; accountless residents are valid.
- The current proposal ends on **Household ready** with the newly entered roster and actions to edit residents/review invitations. The ordinary established-household app still lands on Overview. A new household's empty Overview and its first-bill handoff are separate state integration work; do not show the old sample household's costs or debts under the new name.
- The new setup is a separate local sample context. Its scoped invitation session temporarily mounts its own People data and then restores the original owner example's People state, drafts and navigation. It must never replace the original roster, attendance, financial samples or published history. Do not use host-state events as an internal data-import shortcut.
- Keep the full owner app in the combined preview. Historical notification/payment comparisons continue to contain all current owner pages; the pre-household setup entry is outside those component comparisons to avoid duplicating an unrelated flow and exceeding the inline size limit.
- The user approved this presentation on **1 November 2026** with "I like this". Preserve the four steps and their current controls. Its local setup state is saved through the preview's state mechanism, not production persistence. No live creation, email, invitation delivery, authentication or cross-household data migration is implemented.
- Setup does not lock the roster. **People & rooms** remains the ongoing place to add residents, edit names, move rooms and record an inclusive move-out date. A departure moves someone to Former while retaining their own attendance, charges, payments and outstanding balances; it does not delete their financial history or transfer debt to the next occupant.
- **Creation entry proposal, 1 November 2026:** A new owner without a household reaches setup after sign-in/verification; an arrival through a personal invitation continues joining instead. In an existing owner household, the left drawer offers **Create household**, consistently from shared pages and Bills. This is a proposed UI entry rule, not implemented production authentication routing.
- The drawer action becomes **Resume household setup** for an unfinished setup and **View household setup** for the saved completed one. Opening it never silently resets an entered roster. Creating another new household after the saved setup is complete would need its own household-context design; do not claim the current single-setup prototype implements a household switcher.
- When launched from an existing owner page, **Save & exit** returns to that exact page with its original drafts, focus and scroll retained. The drawer's Resume action opens the saved setup form directly. Completed setup offers **Back to household**. The dedicated first-time setup review retains its approved pause/resume screen and completion presentation.
- Drawer controls appear only when the setup module is available. The historical component comparisons omit the pre-household module, so they must not gain a nonfunctional creation button.
- Fresh `verify-household-entry.cjs` passes: both drawers' Create/Resume/View states, return to the exact Overview/People/Bills context, retained resident and bill drafts, household-name protection when leaving a setup resident form, one-step resumption of that form, completed-roster preservation and 320/390/736px controls. The People list and open drawer were visually checked. Combined-preview, People and standalone setup checks pass after the entry changes; production routing remains unchanged.
- Fresh `verify-household-setup.cjs` passes on the rebuilt source: household/room/date validation, optional owner occupancy, shared rooms, stable resident identities, exact Back/Save-and-resume drafts, uninterrupted sequential typing, stable invitation rendering through host-state echoes, immediate verified acceptance, completion without invitations or residents, original financial/People state and draft restoration, and 320/390/736px layouts. First-step, room, resident, invitation and completion screenshots were visually checked. Combined-preview, People and existing invitation checks also pass; all generated inline fragments remain below 1 MB.

### Multiple households — navigation proposal under discussion

- On **1 November 2026**, the user asked how to switch among several households and create another. The current single saved setup and contextual Create/Resume/View entry do not provide this capability. Do not describe them as a working household switcher.
- Proposed placement: a household-name button at the **top of the existing left drawer** opens a compact list of the account's households, with the current one identified and its role visible. Keep the approved drawer sliding from the left. People & rooms and the other household pages remain below this account-level selector.
- Keep **Create household** available independently of existing households or completed setups. It starts a fresh household setup without replacing another household's roster. An unfinished setup gets its own **Resume setup** entry beside its household rather than taking over the Create action.
- Proposed switching behavior: preserve each household's unfinished forms and saved records, then open the selected household's Overview at its latest available period. Remember the last selected household for ordinary entry; notification/invitation links still target their explicit household and record. Each membership's role and access remain household-scoped.
- Creating another household must keep the previous one intact. Finishing a new setup should enter that new household's empty Overview; leaving unfinished setup should return to its origin and leave a resumable entry. These are proposed flows, not implemented UI or authentication behavior.
- The existing hardcoded financial example cannot be renamed to simulate switching. A later implementation needs separate household contexts for roster, bills, attendance, payments, rules, notifications and drafts. Preserve the complete approved source while designing that boundary.
- The user rejected **Record move-out** and chose **Set move-out date** on **1 November 2026**. Use that label for the resident action and form heading, **Change move-out date** when a date is already saved, and **Save date** for the form's primary action. The inclusive date and retained-history behavior stay unchanged. The household-switching proposal remains a separate pending design choice.

## People & rooms — visual proposal for review

- This is the next owner drawer destination after the approved Household rules page. Keep it separate from Household rules, Settings and Account. Use the existing left drawer, top-right bell and four primary bottom-navigation destinations.
- Use compact **Residents / Rooms** button tabs. The heading offers **Add resident** in Residents and **Add room** in Rooms, avoiding competing primary actions. Residents has current/upcoming entries and access to former residents; do not invent an initial former resident or financial records.
- Start from the same four saved sample people and room labels. Add a resident with a name, room and move-in date. Every new resident receives a new stable identity, including a replacement in the same room; never transfer the former resident's debt, attendance or receipt history.
- Resident detail shows room assignments and move-in/move-out dates. Support a name correction, a dated room move and recording move-out. A move closes the old room assignment on the preceding day and opens the new one on the chosen date, preserving the same resident identity and earlier assignments. Move-out dates are inclusive; a future end remains a planned departure until it passes.
- Approved departure wording: **Set move-out date**, then **Change move-out date** once an end date is saved. The form heading matches the action and its primary button is **Save date**. This replaces the rejected Record move-out label throughout active previews; internal action identifiers and tenancy behavior are unchanged.
- Rooms has compact occupant rows and focused Add/Rename controls. Keep room identity stable through renaming. Multiple occupants may share a room; do not invent capacity restrictions or reject valid roommates. Roommates' financial proportions remain Household rules controls.
- Use native buttons/date inputs and focused forms with Back. Retain form drafts across Back, the bell and section navigation. Require a name and known room, validate date order and reject a room move that would create an invalid old assignment.
- Keep former people and assignment history. The first proposal omitted invitations and account linking; the user's later request below expands the design discussion to cover those flows. Do not add Delete resident, bulk removal, password/role/ownership changes, rent or deposits without a new decision.
- All edits affect the local People & rooms design state only. The original roster used by Attendance, Bills, Payments, exports' financial sheets and the existing Rules sample remains unchanged. Include the local proposal state separately in complete JSON; production roster management and cross-page financial integration are separate work.
- The user has not reviewed or approved this presentation yet.
- Fresh `verify-people-rooms.cjs` passes on the final rebuilt source: stable new identities, preserved dated assignments, valid roommate admission, inclusive/future move-out, retained drafts, room rename references, exact original financial/attendance data, independent comparisons and 320/390/736px layouts. The prior combined-preview, Household rules and Settings checks pass. The compact resident list and resident-detail screenshots were visually checked; both comparison fragments remain below 1 MB.

### Resident accounts and linking — direction agreed

- The user asked how to handle a resident without an account and how to link an account, then explicitly invoked Grill Me. The linking decisions are now settled; the expanded People & rooms presentation remains for visual review.
- Existing-source facts: a financial resident/member identity is separate from a login identity. Attendance, charges and repayments can refer to a resident without a login. A connection must retain that same resident ID and existing history, rather than creating a second resident or copying debts.
- The current app exposes sign-in, email verification and password reset, but no signup, invitation acceptance or owner-facing account-linking flow. Authentication requires an active, exact verified issuer/UID/email mapping to an active member. The operator provisioning tool is not an end-user linking flow.
- Moving out or marking a person non-current currently does not itself revoke login access. Former-resident access and account revocation need their own product decisions, separate from tenancy history. The current database also binds a Firebase account to one member/household; multi-household access is not implemented.
- The user chose an **owner-issued invitation** with resident acceptance through an **expiring link or code**, and a Create account prompt when the recipient has no account. These are two ends of the same flow, not alternative invitation models. Existing users must have Sign in available; signed-in users can continue to review/accept. Preserve the invitation through signup and email verification, then recheck its validity at final acceptance.
- The user accepted **one reusable login account with separate household memberships/resident records**. Old tenancy, role, attendance, charges, payments and debt remain scoped to their original household; a new household must not inherit or see them. This requires extending the current one-household-per-login mapping, not repointing it or merging residents. The design decision is recorded in `docs/adr/0002-account-household-memberships.md`; it is not implemented in production.
- On **1 November 2026**, the user accepted **personal, single-use invitations for an existing resident**, **seven-day expiry**, owner revocation/replacement, and former-resident access to **their own historical records and the actions needed to settle outstanding payments**. New household activity remains private. Do not re-ask these settled choices or treat an ended tenancy as deletion of old records.
- On **1 November 2026**, after the delivery research, the user chose **Share invitation first** and explicitly requested **immediate joining by link**. Share can offer the device's messaging/mail destinations; Copy link is the fallback. QR and a short code are secondary ways to open the **same** personal invitation, with the same validity and immediate acceptance behavior. Do not add separate invitation systems or an email-first form.
- A valid invitation authorizes the accepting **signed-in, verified account** to connect immediately to that existing resident record. There is **no owner approval queue and no intended-email matching requirement**. This explicitly supersedes the earlier optional-email/otherwise-owner-approval recommendation. Invitation possession is the accepted admission mechanism; a matching name alone is not. Never silently replace an existing account link, duplicate a resident, merge balances or grant owner privileges.
- Expired/revoked/replaced/used invitations, signup/verification return, retries and duplicate submissions are routine states, not additional product-policy questions. Replacement invalidates the previous unused link, QR and code; final acceptance must recheck validity and single use. Repeating an already completed acceptance must not create another membership.
- Use compact **Account access** information within the resident detail, with **Not linked**, **Invitation pending** and **Linked** states. Add resident remains available without an account. Keep invite management on demand rather than crowding the resident list. This presentation is proposed for review, not yet visually approved.
- No live invitation, account creation, identity mapping, access revocation, email or authentication action has been performed. New invitation interactions affect local sample design state only; real authentication and delivery remain future implementation work.
- The saved owner proposal now includes a focused invitation page with primary **Share invitation**, secondary **Copy link / Show QR**, a copyable join code, exact expiry and **Replace invitation / Revoke invitation**. Back from QR returns to the invitation, then resident detail and the originating list. Alex alone begins with a clearly fictional linked account; other initial residents and newly added residents can be invited without first creating a login.
- The preview uses `.invalid` sample links. Sharing displays a local demonstration message; Copy selects the sample field for manual copying. QR encodes that same sample link through a pinned lazy static library, with an honest link/code fallback when unavailable. No native share, clipboard write or live authentication API is called. Local acceptance fixtures demonstrate immediate verified-account linking; the resident-facing Join/signup screens remain for the later resident design.
- Fresh invitation and People checks verify seven-day expiry including the exact expiry instant, single use, replacement/revocation, verified immediate acceptance, linked-account protection, same-link QR/code, a blocked-library fallback, original resident/financial identity, retained navigation/drafts and 320/390/736px layouts. The invitation and QR screenshots were visually checked. Shared preview, notifications, payment-action comparisons, Settings and Household rules checks pass after rebuilding the complete app.

Invitation delivery research, **1 November 2026**:

- [WhatsApp group invitations](https://faq.whatsapp.com/3242937609289432/?cms_platform=mac-desktop&helpref=platform_switcher) offers Share, Copy and QR within the invitation flow and can reset the link. [Microsoft Teams joining](https://support.microsoft.com/en-us/teams/teams-channels/use-a-link-or-code-to-join-a-team-in-microsoft-teams?ad=us&rs=en-us&ui=en-us) supports links and typed/pasted codes; private-team joining can require owner approval. These support offering multiple representations of one invitation, not separate resident-linking systems.
- [Slack invitations](https://slack.com/help/articles/201330256-invite-new-members-to-your-workspace) distinguishes addressed email invitations from shareable links. Its reusable-link limits and expiry are Slack's policy, not the policy accepted for this app.
- [GitHub invitations](https://docs.github.com/en/organizations/managing-membership-in-your-organization/inviting-users-to-join-your-organization) requires an accepting account to have a matching verified email when invited by address. [Splitwise joining](https://kb.splitwise.com/groups/how-do-i-join-an-existing-group) documents signing into an existing account from an invite when contact details differ. An email delivery channel alone does not supply verified-recipient binding; our invitation must apply that policy explicitly if chosen.
- [Native web sharing](https://developer.mozilla.org/en-US/docs/Web/API/Web_Share_API) can offer the phone's available messaging/mail targets. A Copy link fallback is needed where native sharing is unavailable. [Apple QR scanning](https://support.apple.com/en-gb/102680) describes scanning a code and opening its link; the in-person owner-phone-to-resident-phone case is the clearest fit.
- Accepted delivery direction: **Share invitation** as the primary owner action, **Show QR** secondary for in-person joining, a short code as a recipient fallback, and email available through sharing. A QR opens the same personal invitation URL; all formats share the accepted single-use, seven-day expiry and revoke/replace behavior.
- The recommendations were design inferences from official product patterns, not a usability study. The user's subsequent answers approve share-first and immediate verified-account acceptance, overriding the proposed email binding/owner approval gate.

## Settings — approved

- The user explicitly kept **Household rules** separate from Settings. Expected bill categories and split rules belong to Household rules; do not merge that drawer destination into Settings.
- Settings contains **notification preferences, display preferences and exporting data**. The user confirmed the behavior through the seven scope questions of the requested Grill Me workflow, then approved the revised presentation with its master notification toggle and removed Preview control. Preserve this approved design.
- The user accepted **optional phone notifications alongside the in-app bell**. Email was not requested. Phone alerts cover **payments needing review, missing attendance blocking a settlement and published settlement changes**. Routine bill activity remains in the bell. Send one alert per issue, with no daily repeats initially. Personal alert preferences must not erase underlying financial records or activity history.
- **Phone notifications uses a master On/Off toggle** beside its heading, matching the topic switches. Remove the former Enable/Turn off buttons and the Preview button beside the heading. The toggle shows Off and remains unavailable when setup or browser permission prevents enabling; retain the relevant Set up/How to allow action. A failed setup stays Off and can be retried with the toggle.
- The user chose **specific phone previews**, superseding the suggested generic messages. Show the resident's name, amount or missing dates, and relevant billing period. Tapping opens the exact payment, resident/date range or retained settlement. Examples must derive from current sample records and must not show an already resolved issue as still requiring action.
- The user accepted **System / Light / Dark** appearance, defaulting to System. Respect device/browser accessibility preferences automatically.
- The user accepted **Excel-first export plus a full-data download**. Excel defaults to **All history**, with **Selected periods** as an option, and contains separate **Bills, Attendance, Settlements and Payments** sheets. A complete JSON copy always includes all saved prototype data; do not imply a restore feature. A PDF statement is outside the accepted first version.
- Keep People & rooms and Account as their existing separate destinations. Do not move residents, tenancy, login or payment details into Settings without a new user decision.
- Keep Settings as one compact page using the existing left drawer and bell, outside the four primary bottom-navigation destinations. Group the controls without large explanatory cards. Keep the Excel period chooser and conditional notification setup help on demand. Do not reintroduce an in-product notification Preview control; specific phone-alert content remains the agreed behavior for actual notifications.
- This is a sample-data design prototype. Phone permission/delivery states are simulated fixtures; they do not enable real phone delivery or request browser permissions. Export downloads contain the saved sample records only. Real preference persistence, push subscriptions and production exports are separate implementation work.

Research informing the agreed behavior:

- [Android Settings guidance](https://developer.android.com/design/ui/mobile/guides/patterns/settings) supports a manageable set of grouped preferences, visible current values, system preferences and contextual placement of frequent actions.
- [Splitwise notification settings](https://kb.splitwise.com/account-issues/why-am-i-not-receiving-email-notifications) are personal and distinguish notifications from the activity record. [Apple notification guidance](https://developer.apple.com/design/human-interface-guidelines/notifications) advises timely, useful updates without repeated alerts for the same event. The user chose important phone alerts and no daily repeats for this version.
- [YNAB display options](https://support.ynab.com/en_us/changing-the-appearance-of-your-plan-BJzo3HlRc) offer Light, Dark or matching the system. The user has now accepted these three options with System as the default.
- [Splitwise exports](https://kb.splitwise.com/account-issues/how-do-i-export-my-splitwise-data) distinguish readable spreadsheet exports from full JSON data. [YNAB exports](https://support.ynab.com/en_us/how-to-export-plan-data-Sy_CouWA9) support full and selected transaction data. The user chose reviewing in Excel and retaining a complete copy; PDF statements are deferred.
- These are recommendations inferred from guidance and comparable products, not a usability study or claims that new notification/display/spreadsheet-export features already exist in production.

Phone notification setup facts to reflect in the later prototype:

- [WebKit's mobile Web Push guidance](https://webkit.org/blog/13878/) requires an iPhone/iPad Home Screen web app (iOS/iPadOS 16.4+) and a direct user interaction before requesting permission. An ordinary browser-tab visit needs Add to Home Screen instructions before enabling notifications. [Android Chrome's help](https://support.google.com/chrome/answer/3220216?co=GENIE.Platform%3DAndroid&hl=en) documents site notification permissions and blocked/quiet delivery states.
- The proposed entry must distinguish available/off, setup required, enabled, blocked, unsupported and setup failed. Do not display On before permission and delivery setup succeed; retain the bell in every permission state. These platform-driven states are design requirements, not a claim that the prototype can send real notifications.
- Use the user's visible action on the master toggle to begin enabling and conditional How to allow instructions for a blocked browser. Do not promise a universal deep link to phone settings.

Export information must remain faithful to the saved source:

- Keep service dates, billing-period dates and actual payment dates distinct. Bills retains current saved values and published snapshots with explicit record type/version columns; do not combine versions into one total.
- Export each transfer amount once. Its allocation and status-history rows remain separate, including all original allocations when a selected-period export includes a payment covering several periods. Pending reports contribute no received money. Opposing directed obligations remain separate.
- Export saved attendance booleans only, with tenancy limits. Unknown dates and unsaved calendar edits must not become Present rows. Selected-period attendance includes the selected cycles and their actual bill service dates.
- Full household data includes all stored sample periods, retained versions, attendance audit, payments/allocations and preferences, even when a period is hidden by navigation's future limit. Explicit period selection remains bounded to currently allowed periods.
- The workbook uses a pinned, lazily loaded SheetJS writer. Downloads report initiation, not confirmation that a file has been saved to the phone. Standalone previews permit sample downloads; an inline host may apply its own restrictions.
- Verified the combined Settings proposal at 320/390/736px, including drawer entry from Bills and shared pages, appearance across both shells, personal phone fixtures, exact preview targets, focus/scroll return and independent comparison state. Actual Excel downloads were parsed independently as Office XML to verify four sheets, exact money, retained versions and multi-period allocations; complete JSON matches the saved source. The eight earlier page/payment checks and `verify-settings.cjs` pass. Phone permission/push APIs are never called.

## Unfinished scope

The current Payments, Settings, Household rules and first-time household setup presentations are approved. People & rooms has a visual proposal for review; its roster, the setup roster and Rules' local configuration are not integrated with the prototype billing calculation. A newly created household's empty Overview/first-bill handoff, Account and the resident experience still need page-by-page design. Do not describe those states or placeholders as completed designs. The prototype's sample equal-share settlement and local repayment records are not a replacement for the production financial model.

## Continuity checklist

1. Read this file and inspect the current source before editing. New user instructions take precedence.
2. Change only the requested area; keep prior accepted work functional through navigation.
3. Rebuild and check the combined preview, including Bills, Overview and Attendance, rather than validating each fragment alone.
4. Check useful mobile widths, touch/calendar interactions and settlement guards after relevant changes.
5. Update this decision log when the user accepts a change. Archive a meaningful superseded baseline before replacing it, with its approval status clearly labelled.
6. Link or show the current combined preview, not an old variant or reduced experiment. Never infer approval from saved carousel state alone.

## Recent corrections

- **30 October 2026:** Retained compact Bills toolbar and restored the full Add/Edit bill work after an incomplete summary accidentally replaced it in a preview. Kept the Overview monthly selector, cost breakdown and chosen attendance calendar controls.
- **30 October 2026 follow-up:** Added date unselect on a second tap, previous/next Overview history navigation, the left slide-out menu across the shared pages, and repository-backed source, decision log and archive. Preserve these requirements in subsequent revisions.
- **30 October 2026 swipe revision:** Replaced Overview arrows with a shared sliding chart/month strip, defaulting to the latest period on entry. Extended date clearing to drag ranges starting on an already marked date. Added a general top-right notification bell. These newer instructions supersede the earlier Overview arrow and always-paint-drag decisions.
- **30 October 2026 discoverability proposal:** Added the requested persistent horizontal position bar and a partial neighbouring month as the recommended cue. Kept native chart/month swiping, latest-period default, notification bell and all earlier page work. The pre-indicator baseline is archived.
- **30 October 2026 consistent month controls:** The user approved the peek plus bar and asked for it on Bills and Attendance. Added it to both pages. Kept Bills' dropdown inside the selected chip, Add bill and Add next period; kept Attendance controls below the calendar and its native picker. This supersedes the older separate arrow controls on those pages. Saved the previously approved Overview-only baseline before extending it.
- **30 October 2026 strip-only revision:** The user removed the need for the retained month dropdowns and limited navigation to one calendar month into the future. Removed both period dropdowns, moved Add next period below the Bills strip, and enforced the Singapore month limit for displayed history, attendance selections, saved/deep-linked months and new period creation. This supersedes the retained-dropdown and future-year-expansion decisions above.
- **30 October 2026 notification choices:** Replaced the separate Notifications page with bell dropdowns and direct links. Saved Compact list, Grouped updates and Detailed previews for the user to compare; no presentation is approved yet. Preserved the existing full application and saved the prior separate-page baseline in the archive.
- **30 October 2026 Payments proposal:** The user selected **Grouped updates** and asked to design Payments next. Saved that notification choice and began the owner Payments proposal using published obligations, reported transfers and recipient confirmation. This supersedes the pending notification-choice status above.
- **30 October 2026 Payments verification:** The saved first proposal supports review/confirmation, partial recording, cancellation and reasoned correction history. Checked pending-versus-received totals, sender/recipient guards, old balance carry, source-settlement links, draft/reason isolation, protected published versions and 320/390/736px layouts. No production payment processing or live data was changed.
- **30 October 2026 combined-payment refinement:** Added visible carried balances, expandable published bill shares/service dates and exact coverage for a payment spanning several periods. The live oldest-first preview and save use the same allocation planner. Added a fictional $100 incoming report covering $20 Jul–Aug plus $80 Aug–Sep. All four saved verification scripts pass, including combined confirmation/reversal, unchanged source coverage after bill edits, partial preview/save equality and the full navigation/notification regressions. The presentation remains a proposal for review.
- **30 October 2026 contextual preview approved:** The user selected a slide-up preview and proper Back navigation. **View breakdown** now opens the read-only preview over the current payment, balance or unfinished record form. Close, backdrop, Escape, touch dismissal and browser Back retain the underlying screen, scroll and focus. Back returns one level through balance, receipt, History and forms; **Open in Bills** returns via UI or browser Back and restores the prior Bills presentation. All five verification scripts pass, including rapid reopen after touch dismissal, navigation during pending close, exact draft preservation, original financial guards, month controls and the three notification layouts. The pre-sheet baseline is archived; no production app or backend was changed.
- **31 October 2026 Record received approved:** Added direct receipt entry to incoming owner balances and their details. Confirmed money clears accumulated published debt oldest first, with a read-only period breakdown. New receipts retain actual sender/recipient, owner provenance, received date, exact allocations and reversal history. Pending reports are reviewed explicitly when they conflict; they do not cause the new receipt to skip old debt. All six verification scripts pass, including multi-period receipt/reversal, confirmation reuse, coexistence with pending reports, strict FIFO confirmation, amount/date/recipient guards and preserved mobile navigation. The production backend remains unchanged.
- **31 October 2026 payment action alternatives:** The user rejected the stacked per-resident action buttons and the **Record received** wording, asking for web-informed choices. Saved Header action, Floating action and Action strip as three complete independent app candidates, each using a global payment action and one form with resident selection. Optional wording controls compare Add payment, Record payment and Log payment. No candidate is approved yet. The existing six checks and the new comparison check pass for payment behavior, drafts, contextual navigation, independent IDs/state, full app navigation and mobile widths; the comparison also checks floating placement and live wording changes.
- **31 October 2026 Header action selected and resident picker approved:** The user chose **Header action + Add payment** explicitly, superseding the pending-choice status above. It is the canonical default. Resident selection now reuses the month strip, and fresh selections fill the full current amount owed: Maya $201.86 and Jay $151.86 in the sample. Manual partial amounts, intentional blanks and dates survive switching and navigation; untouched defaults follow changed balances. All eight verification scripts pass, including first-chip selection from an unselected form, overflow/peek/bar gestures, keyboard controls, larger-household and long-name fixtures, amount refresh, retained financial guards and all prior page/navigation checks. The entry-focused review preview contains the entire saved app and opens Add payment without changing the normal Overview landing page.

- **31 October 2026 completed Payments presentation accepted:** The user explicitly approved the latest preview. Header action/Add payment, the month-style resident strip, automatic full outstanding amount, editable partial amounts and the previously accepted payment flows are the current baseline. This supersedes the earlier overall "first proposal awaiting review" status; no visual or payment behavior changes were needed for this acceptance.

- **31 October 2026 Settings boundary agreed:** The user kept Household rules separate and assigned notification preferences, display preferences and exporting data to Settings. Expected bills and split rules stay under Household rules. Research and the remaining design questions are saved above; no Settings presentation is approved yet.

- **31 October 2026 Settings direction accepted:** The user agreed to optional phone notifications alongside the bell, System/Light/Dark with System default, and Excel-first export plus a full-data download. Remaining questions concern which updates reach the phone, phone-preview detail and export range; the Settings interface remains under discussion.

- **31 October 2026 Settings behavior confirmed:** The user accepted important phone alerts without daily repeats, requested specific names/amounts/date ranges in previews, and agreed to All history/Selected periods with four Excel sheets and a complete full-data copy. These answers settle the scope questions; the saved full-app Settings proposal implements this agreed behavior for visual review. Phone delivery remains simulated and production code is unchanged.

- **31 October 2026 Settings preview verified:** Saved the full Settings proposal and its entry-focused preview without changing the normal Overview landing page. All nine saved verification scripts pass, including actual sample Excel/JSON downloads and all prior page/payment behavior. The download anchor preserves its native action instead of being consumed by the preview's external-link handler. The Settings visual presentation is awaiting the user's review; its agreed scope and behavior remain the baseline.

- **31 October 2026 Settings toggle revision:** The user requested an On/Off toggle for phone notifications and removal of the adjacent Preview control. The saved Settings source and combined previews now use the master switch, retain conditional setup/blocked help, and preserve the existing topic choices, appearance, exports and other pages. The prior Settings proposal is archived. Fresh Settings and combined-preview checks pass, including tap/Space/Enter, retained state, conditional help, independent comparisons, exports and 320/390/736px layouts; the updated full-phone screenshot was visually checked.

- **31 October 2026 Settings presentation approved:** The user accepted the revised Settings screen and asked to move to the next design. Preserve the master notification toggle, removed Preview control, appearance and exports. Begin Household rules with its already agreed scope of expected bills and split rules; confirm intended category methods before treating new financial defaults as approved.

- **31 October 2026 Household rules visual proposal requested:** The user asked to see the design before confirming the category methods. Added the compact category list and focused method editor using sample model defaults. Expected switches and saved rule edits affect local design state only; the existing financial samples and published history remain unchanged. Settings stays approved. The prior full-app baseline is archived.

- **31 October 2026 Household rules approved; People & rooms next:** The user accepted the Household rules presentation and requested the next view. Preserve that design and begin the compact People & rooms proposal. Keep resident and room identities/history intact; all roster edits remain local design state with the existing financial samples retained. The last complete approved baseline is archived.

- **1 November 2026 account and invitation decisions accepted:** The user agreed to a reusable account with separate household memberships, per-resident single-use invitations, seven-day expiry and retained access to their own former-household history/unsettled payments. Recorded the domain boundary and accepted direction. At that point email binding versus owner approval was the final open choice; the later answer below settles it. No UI or live identity changes were made during that interview.

- **1 November 2026 invitation delivery and acceptance settled:** After reviewing link/QR/email research, the user accepted **Share invitation first** and asked for immediate joining by a valid invitation. This supersedes the earlier optional-email/otherwise-owner-approval recommendation. Saved the owner Account access and invitation-management proposal, preserving the complete app and a pre-invitation archive. Link, QR and code represent one personal seven-day, single-use invitation. There is no intended-email gate or owner approval queue; final sign-in/verification and validity checks still apply. The expanded presentation awaits visual review, and live authentication/delivery is separate work.

- **1 November 2026 household setup flow accepted and UI requested:** The user accepted the complete creation-to-invitation journey and requested its design. Saved a four-step mobile setup proposal with optional owner occupancy, compact rooms/residents, resumable drafts and the existing invitation controls in an isolated setup context. Finish shows the newly entered roster without importing old example finances. Archived the prior complete app, rebuilt every saved preview and verified both the setup and preserved owner flows. The setup's visual presentation awaits review; production onboarding and the new-household financial handoff remain separate work.

- **1 November 2026 household setup presentation approved:** The user liked the saved UI and asked whether residents can be added or removed later. Recorded setup approval and clarified continuing roster management through People & rooms. Add residents whenever needed; record move-out for departures while preserving history and outstanding payments. No UI behavior changed for this acceptance.

- **1 November 2026 resident management and creation entry shown:** The user requested the resident-management UI and asked where household creation starts. Preserved People & rooms and added a contextual Create/Resume/View household setup action to both left drawers. Setup opened from an existing owner page returns there through Save & exit or Back to household, preserving that household's data and drafts. The creation-entry placement is proposed for review; first-time authentication routing remains design direction only.

- **1 November 2026 move-out wording chosen:** The user selected Set move-out date. Updated the resident action and focused form, using Change move-out date for an existing date and Save date for submission. Saved and rebuilt the combined previews. Fresh People regression and actual-browser checks pass for the initial/planned labels, retained inclusive date, unchanged financial records and 320/390/736px layouts. Multi-household switching remains a navigation proposal under discussion.

## Research for the swipe cue

- [Apple HIG: Scroll views](https://developer.apple.com/design/human-interface-guidelines/scroll-views) recommends using partial content to reveal scrollability because indicators can be hidden. Its platform guidance also describes indicators as communicating relative position. Applying those principles to this mobile web chart is a design recommendation, not a usability test of this prototype.
- [NN/G: The Illusion of Completeness](https://www.nngroup.com/articles/illusion-of-completeness/) (17 January 2016) explains why complete-looking content can hide the possibility of horizontal scrolling and recommends content continuing off-screen as a cue.
- [Apple HIG: Page controls](https://developer.apple.com/design/human-interface-guidelines/page-controls) describes page indicators for discrete pages. A continuous position bar better matches this moving timeline; avoid adding a row of dots that duplicates its month buttons.
