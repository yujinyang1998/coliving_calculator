# Co-living Cost Calculator

A multi-household utility calculator being developed with uni-app for a responsive webpage and future mobile apps. Business logic and reliable data entry come first.

## Project status

This is a development prototype, not a production-ready service. See
[implementation status](docs/IMPLEMENTATION_STATUS.md) for authoritative capabilities,
integration gaps and verification evidence.

Business logic comes first; uni-app supports the web/mobile direction and keeps
optional future WeChat support available. See the [project plan](docs/PROJECT_PLAN.md)
for priorities and decisions.

## Documentation

Start with the [documentation map](docs/README.md), which assigns one owner to each
topic and distinguishes requirements, current status and historical evidence.

Implementation refinements are in `docs/ENGINEERING_PLAN.md`; development tooling is documented in `docs/MCP_SETUP.md`. Iteration one excludes document upload. Supplied workbooks and bills are private verification sources, not application data committed for distribution.

The plan explicitly distinguishes confirmed requirements from proposed decisions. Provider limits recorded there are planning assumptions from the preceding discussion, not a verified current pricing commitment.

## Development

Agent guidance is in [CLINE.md](CLINE.md). The project rule in
`.clinerules/00-project-guide.md` directs Cline to read it; check that the rule is
enabled in Cline's Rules panel. File installation does not prove host activation.

Project-local agent skills and their provenance are documented in `docs/SKILLS_SETUP.md`.
Validate the installed skills with `python tools\skills\verify_skills.py`.

Requires Node.js 24 or newer. The active client uses uni-app/Vue; the standalone calculation package has no external runtime dependencies.

```text
npm test
npm run dev:web
npm run build:web
npm run db:migrate:local
```

Open the local address printed by the development server. The default household uses
the verified private workbook's current residents and source-configured primary owner.
Choose a named account on the sign-in page; local aliases use the public password
`demo-only`. Home and Bills open corrected historical statements starting in January
2025. History retains each period's roster, recorded day counts, credits and combined
room allocations. It does not create payments or reimbursement debts.

Switch to **New bills** for attendance calendars, monthly charge review, finalization,
provider payments and reimbursement recording/confirmation. Owners can also choose
**Add bill** directly from historical Home or Bills. Enter one category and amount,
then use **Add another charge** for a grouped invoice. Shared dates, GST and participants
can be overridden per charge. The operational billing month starts in the current
Singapore month and remains separate from historical period selection.

Matching attendance periods can be submitted once for selected bills. Review allocations
and finalize ready charges together; incomplete charges remain drafts. Record provider
payments from the invoice, and reimbursements from the recipient's balance. Outstanding
allocations are prefilled, with partial amounts available under **Change amounts or bills**.
Pending transfers stay outstanding until the recipient confirms receipt.

The synthetic developer
sample remains available under Developer tools with its separate saved browser dataset.
Its accounts remain `a@example.test`, `b@example.test`, `c@example.test`, and
`d@example.test`, also using `demo-only`.
Refresh signs you out but retains saved household records in this browser's IndexedDB.
Unsaved form edits are retained while navigating, not after logout/refresh.
This is a local role simulation: real authentication, shared storage and document
uploads remain unavailable. Private history must be available locally; missing or stale
extracts show an error and never silently substitute sample records. Do not expose it
as a production service.
`npm run dev` serves the older plain-browser verification harness;
`npm run dev:cloud` runs the local Worker and D1 after building/migrating.

For a persistent interactive phone layout, open
`http://127.0.0.1:5173/mobile-preview.html?width=390` while the web development server
is running. Choose 320, 390 or 430 pixels above the live app. The frame stays in place
through app navigation and its width survives refresh. Open it in another tab to keep
an existing unsaved desktop draft; local sign-in starts separately in the phone frame.

Follow the authorization and provisioning procedure in [cloud setup](docs/CLOUD_SETUP.md). Local
migration success does not mean the hosted database exists. No credentials belong in chat.

For private workbook verification, with the supplied workbook available locally:

```text
python tools\verification\inspect_workbook.py
npm run verify:workbook
```

Derived workbook data stays in the ignored `.private` directory. Do not publish
inspector output or originals. See `docs/IMPLEMENTATION_STATUS.md` for verification
coverage and remaining work.

The default history additionally requires the verified label extract, correction audit,
invoice evidence and `.private/verification/household-profile.json`. That local profile
contains `version: 1`, the verified workbook `sourceHash`, and the explicitly approved
`primaryOwnerName`. Ownership is never inferred from row order. Keep this configuration
private; refreshing an extract alone does not reapprove stale corrections or ownership.

Browser journeys live in `tests/e2e/` and run through the local Playwright harness against
the development server. `workbook-workflow.js`, `workbook-storage.js` and
`workbook-layout.js` use isolated contexts and read expected private values at runtime.
The monthly, routes, storage and resilience journeys use the current invoice UI and
explicitly select the synthetic developer dataset. `invoice-workflow.js`,
`invoice-review.js`, `attendance-groups.js` and `payment-actions.js` cover grouped
commands, retained reviews, calendar controls and direct payment actions in isolated
contexts. They never reset or create test bills in the user's existing browser dataset.
