# Owner mobile design decisions

Last updated: 30 October 2026. This folder is the saved design source for the mobile owner experience. Continue from these files and decisions when changing the preview; earlier chat attachments are historical references.

## Current files

| File | Purpose |
| --- | --- |
| `owner-shell.html` | Overview, Attendance, shared navigation and the integration with Bills. |
| `bills.html` | The full approved compact Bills flow. |
| `start.html` | Starts the combined preview. |
| `owner-mobile.html` | Combined editable preview fragment, generated from the three source fragments. |
| `index.html` | Standalone browser preview. |
| `build-preview.cjs` | Rebuilds the combined and standalone previews from the saved sources. |
| `verify-preview.cjs` | Checks the saved combined preview's navigation, drawer, attendance toggle and preserved Bills controls. |
| `ARCHIVE.md` | Earlier designs, their status and exact archived copies. |

Run `node work/design/mobile-owner/build-preview.cjs` from the repository root after changing the source fragments. Rebuild the outputs instead of editing generated copies independently.

The build uses Node, Python and the installed Visualize renderer. If its installation moves, set `VISUALIZE_RENDERER` to the current skill's `scripts/render.py`; `PYTHON` can select a Python executable.

The design is a local interactive prototype with sample data. Saving these files preserves the design and its decisions. It does not save real household records or make prototype entries durable across reloads. Production application and billing backend changes are separate work.

## Keep these decisions

- Design the owner experience first; the resident experience remains a separate view to design later.
- Login lands on **Overview**. A review preview may initially open Bills to show the work being discussed.
- Primary navigation is **Overview, Bills, Attendance, Payments**. There is no separate Split page; settlement review belongs to Bills.
- The top-left menu **slides in from the left**, with People & rooms, Household rules, Settings, Notifications and Account. Do not replace it with a centered dialog. Use the same menu presentation across pages.
- Keep mobile actions visibly tappable, using native buttons, switches, date fields and dropdowns. Retain accessible labels, keyboard operation and useful touch targets.
- Preserve accepted controls and flows when simplifying a screen. A reduced summary cannot replace an already designed page.

## Overview

- Default chart measure: **total household costs**.
- Keep the selected total, comparison, history chart and **cost breakdown immediately below history**.
- Keep the compact month/period buttons shown with the history chart. The user explicitly likes this presentation.
- Provide previous/next controls to reach more history while keeping a compact visible group of period buttons. The selected total, comparison, chart selection and breakdown must update together.
- The current sample includes eight fictional periods, Feb–Mar through Sep–Oct 2026, to demonstrate reaching older history. Show four period buttons at once and move that window as the selected period changes. Disable navigation at the oldest/newest available period; do not create bills or invent real household history when navigating.
- Break down Electricity, Water, Gas, Refuse and Internet, with matching category colors, amounts and shares. Totals must reconcile.
- Use the same saved bill amounts as Bills. Distinguish a bill not yet recorded from a bill explicitly marked not due; do not invent a zero-value bill.
- Retain the shortcut to settlement review.

## Bills

The user chose **Compact toolbar**. Restore and preserve the full flow from `bills.html`; do not substitute a read-only category summary.

- **Add bill** is the primary button in the Bills heading.
- The billing-period selector stays a **dropdown** with short labels such as **Sep–Oct**. Show exact dates beneath it, such as **16 Sep–15 Oct 2026**.
- Group previous/next period buttons beside the dropdown. The next arrow navigates existing periods; it must not silently create one.
- Put **Add next period** inside the period dropdown. It opens a compact date dialog with an explicit **Create period** action, rather than competing with Add bill in the header.
- Suggest the next period from the previous period: start one day after its end and carry its closing day into the next month. Clamp short months and preserve month-end behavior.
- Adding a bill allows its own service start/end dates. For the same category, suggest start = previous bill end + one day and carry the previous closing day into the selected bill month. The user chose the **previous closing day**, not automatic calendar month-end. Preserve manually entered dates.
- If there is no usable prior bill, offer an explicit fallback to the selected billing-period dates. If prior bill ranges are ambiguous, let the owner choose a source or enter dates.
- **Amount includes GST** is a true toggle switch for each charge when adding or editing. Preserve the original entered amount and GST basis when reopening, without adding GST twice.
- Warn when the category already exists in the selected period. A matching category, dates and gross total receives a stronger duplicate warning. An intentional additional bill remains possible.
- Keep **Delete draft**, **Undo**, **Continue draft** and unfinished entries scoped to their period. Do not rename the action to Discard draft. Preserve entered fields when navigating away.
- Do not ask for an actual provider payment date or reference. Routine provider-payment review is removed; show **Fix payment record** only for a genuine recorded mismatch.
- Confirmed edits retain the amount, GST toggle and date range. Published corrections require a reason and preserve prior versions and payment history.
- Keep review of earlier unresolved periods, missing-bill/not-due handling and publication guards. Attendance integration must not remove existing financial checks.

## Attendance

The user chose **Bottom controls** from the calendar layout alternatives. Older carousel selection metadata is not a new approval or a reason to change that choice.

- Use a calendar and compact resident buttons, not large resident cards or a range-entry form.
- The **Present/Away toggle is above the calendar**. Choose a mode, then tap dates directly.
- A second tap on a day already marked in the active mode **unselects it to Unconfirmed**. A tap on the opposite state applies the active mode. Clearing a saved day remains an unsaved change until Save; it must restore the required-attendance blocker when saved.
- Automatic earlier-day filling preserves deliberately cleared draft dates. The explicit **Fill unconfirmed** button includes those cleared dates as well as previously blank dates.
- Dragging paints one inclusive contiguous range in the active mode. It must not toggle every crossed cell. Keep reverse drag, crossing calendar rows, cancel, and one-step Undo behavior.
- Marking an Away day fills earlier **unconfirmed** days in the displayed month as Present, clipped to tenancy. Preserve earlier recorded or draft Away dates, and leave later dates unchanged.
- Month selection and previous/next buttons stay directly **below the calendar**. Attendance uses calendar months independently of billing periods, including months with no bills.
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
- Do not reintroduce the rejected dashboard attendance cards, readiness checklist, action dock, badge/bell or separate attendance action inbox.

## Unfinished scope

Payments, People & rooms, household rules, settings and the resident experience have not received the same page-by-page design review. Do not describe their placeholders as completed designs. The prototype's sample equal-share settlement is not a replacement for the production financial model.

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
