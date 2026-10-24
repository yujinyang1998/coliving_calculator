# Co-living Cost Calculator

A multi-household utility calculator being developed with uni-app for a responsive webpage and future mobile apps. Business logic and reliable data entry come first.

## Run locally

Install Node.js 24 or newer, then run these commands from the repository root:

```text
npm ci
npm ci --prefix apps/client
npm run dev:web
```

For a fresh clone without private workbook files, open
[the synthetic development household](http://127.0.0.1:5173/?dataset=synthetic#/).
Sign in with `a@example.test`, `b@example.test`, `c@example.test` or
`d@example.test`, using password `demo-only`. These dummy credentials work only in
local development. Port 5173 is fixed: if Vite reports it is occupied, reuse the
already-running app server or stop that server before starting another.

| Environment | Open | Data and sign-in |
| --- | --- | --- |
| Local synthetic development | `http://127.0.0.1:5173/?dataset=synthetic#/` | Included fictional accounts; saves stay in a separate browser IndexedDB dataset. No private files or Cloudflare login required. |
| Local workbook household | `http://127.0.0.1:5173/?dataset=workbook#/` | First import requires verified private extracts; local sign-in simulates roles. Saved imports remain usable if source refresh fails. |
| Hosted household | [Live webpage](https://coliving-calculator.yujinyang1998.workers.dev) | Verified Cloudflare sign-in and shared D1 saves. Only approved real email mappings can sign in. |
| Hosted staging | [Test copy](https://coliving-calculator-staging.yujinyang1998.workers.dev) | Separate Access application, database and object namespace. Approved test identities only; test ledger entries never reach production. |

The default local URL opens the workbook household. A fresh clone does not contain
its private extracts and will show an actionable loading error; use the explicit
synthetic URL above for development. Local and hosted records do not synchronize.
For shared household work, use the hosted address.

## Deploy

After the one-time account, Access and database setup in
[cloud setup](docs/CLOUD_SETUP.md), use:

```text
npm run deploy:check
npm run deploy
```

For the isolated test site, use `npm run deploy:staging:check` and
`npm run deploy:staging`. These select `wrangler.staging.jsonc` and reject production
resource IDs. Complete the staged payment and CPU acceptance gates in
[cloud setup](docs/CLOUD_SETUP.md#deployment-and-acceptance) before releasing the
Durable Object change to production.

`deploy:check` validates prerequisites and the pinned Cloudflare configuration,
runs application tests, builds the webpage, then runs Wrangler's deployment dry run.
`deploy` performs those same checks, deploys the Worker and assets, checks that four
anonymous routes redirect to the configured Access issuer, and prints the hosted URL.
The commands use installed tooling, stop on failure and never install dependencies,
import/migrate/reset data, change Access or billing settings, or run Git commands.
Run them from the repository root after installing both dependency sets above.

Authorization is a separate one-time step: run `npx --no-install wrangler login`,
then `npx --no-install wrangler whoami` to verify the intended account. The deployment
script targets the account in `wrangler.jsonc`; it does not select another account
from your login automatically. A successful dry run does not deploy, and an Access
redirect does not establish that authenticated saves or Free-plan CPU capacity work.

## Project status

This is a development prototype, not a production-ready service. See
[implementation status](docs/IMPLEMENTATION_STATUS.md) for authoritative capabilities,
integration gaps and verification evidence.

The Cloudflare shared-service implementation now includes Workers static hosting,
verified Cloudflare Access sign-in, a D1 household repository and the connected client.
The [hosted webpage](https://coliving-calculator.yujinyang1998.workers.dev) and shared
database are provisioned, and the saved household has been migrated and verified.
Owner sign-in and refresh were verified on October 23, 2026. That day's original
single-Worker reads exceeded the 10ms CPU allowance despite returning HTTP 200.
The gateway/object change below now passes staging CPU acceptance. Production
financial writes were deliberately not exercised against the migrated household.

The Free-plan fix is deployed to production and protected staging: a thin HTTP gateway
delegates the authenticated API to a SQLite-backed Durable Object while D1 remains
the only household database. A fresh production export and staging financial-state
equality were verified before testing. Genuine owner/resident Access sessions have
now passed staging saves, payments, corrections, retries and retained-draft journeys
in independent browsers. **Staging CPU and observed Free quota checks pass:** the
193-invocation native acceptance set measured gateway maximum 4ms/p95 3ms and object
maximum 142ms/p95 113ms. Production deployment passed 356 tests, build, dry run and
anonymous protection checks. Owner reads in two independent browsers and byte-for-byte
equal before/after SQL exports verify that the existing household was preserved.
Complete production read telemetry also passes: gateway CPU below 2ms and object
CPU at most 49ms. Financial writes were tested only in staging. Physical
iPhone/Android checks remain separate. See the
[current evidence record](docs/IMPLEMENTATION_STATUS.md) for sample selection,
native precision, counter lag and limitations.
See [cloud setup](docs/CLOUD_SETUP.md) for the deployment and migration checklist.

Business logic comes first; uni-app supports the web/mobile direction and keeps
optional future WeChat support available. See the [project plan](docs/PROJECT_PLAN.md)
for priorities and decisions.

## Documentation

Start with the [documentation map](docs/README.md), which assigns one owner to each
topic and distinguishes requirements, current status and historical evidence.

Implementation refinements are in `docs/ENGINEERING_PLAN.md`; development tooling is documented in `docs/MCP_SETUP.md`. Iteration one excludes document upload. Supplied workbooks and bills are private verification sources, not application data committed for distribution.

The plan explicitly distinguishes confirmed requirements from proposed decisions.
The selected deployment uses Cloudflare's Free services within their allowances;
no paid upgrade is part of this setup. Provider limits can change.

## Shared hosting and login

Production builds use the same-origin authenticated API. The server verifies the
Cloudflare Access token, maps its approved email to an existing household account,
and enforces permissions again for every command. Successful saves update shared D1;
another device sees the same saved records on load/reload. Unfinished forms remain
local, and there is no automatic offline write queue or live push synchronization.
The hosted app never substitutes synthetic data when authentication or storage fails.

The initial approved login uses the owner's existing Cloudflare account. Its real
connected email appears only in the private identity mapping and D1. The other current
residents remain in the household; they cannot sign in until their actual emails
are explicitly mapped and allowed by Access. Historical identities gain no login.

For **local synthetic development only**, use `a@example.test`, `b@example.test`,
`c@example.test` or `d@example.test` with password `demo-only`. These are dummy
addresses, cannot receive emailed codes, and must never be configured as hosted
Cloudflare Access identities. Production has no demo-password sign-in.

Before migration, open `/migration-backup.html` in the original local browser tab
and download the saved household and its draft recovery copies. The export reads
IndexedDB without changing it. Offline tools validate SHA-256 integrity and preserve
the original envelope, identities, snapshots, payment history and command receipts.
The initial D1 import is atomic and retry-safe; it never overwrites an existing
different household. Keep backups, email mappings and prepared SQL under `.private/`.

## Development

Agent guidance is in [CLINE.md](CLINE.md). The project rule in
`.clinerules/00-project-guide.md` directs Cline to read it; check that the rule is
enabled in Cline's Rules panel. File installation does not prove host activation.

Project-local agent skills and their provenance are documented in `docs/SKILLS_SETUP.md`.
Validate the installed skills with `python tools\skills\verify_skills.py`.

The active client uses uni-app/Vue; the standalone calculation package has no external
runtime dependencies. Install dependencies with the quick start above before these
additional commands:

```text
npm test
npm run dev:web
npm run build:web
npm run db:migrate:local
```

Open the local address printed by the development server. The default household uses
the verified private workbook's current residents and source-configured primary owner.
Choose a named account on the sign-in page; local aliases use the public password
`demo-only`. Home opens the earliest corrected statement, beginning January 14, 2025,
then retains your selected period. All 19 periods and 95 categories are saved locally
alongside newly entered invoices in one Bills interface. Imported statements retain
their rosters, recorded day counts, credits, original evidence and combined room charges.
Owners can correct imported inputs with a reason, review provider invoices and named
room shares, and finalize exact payable amounts. Actual provider payments require a
selected payer and date. Past reimbursements can be recorded as **Owner reconciled**
with explicit allocations and a reason; corrections retain reversal history. Importing
or finalizing never creates assumed payments or reimbursement debts.

Choose **Add bill** directly from Home or Bills for new operational invoices with
attendance calendars and the existing recipient-confirmed transfer workflow. Enter one category and amount,
then use **Add another charge** for a grouped invoice. Shared dates, GST and participants
can be overridden per charge. The operational billing month starts in the current
Singapore month and remains separate from historical period selection.

Fresh bills reuse an existing service period when the selected operational month has
one unambiguous period, with the source shown beside Change. Conflicting periods offer
choices. **Repeat invoice** prepares next month's draft with reusable settings: mark
amounts fixed explicitly to carry them forward, or enter variable amounts. Review roster
changes and any proposed next period. Repeated drafts always start unpaid; attendance,
payments and finalized charges are never copied into new financial records.

Select service dates in one calendar with visible start/end dates and an inclusive
day count, or type YYYY-MM-DD. Attendance offers **Mark time away** and **Mark days
present** for a whole interval, followed by the existing explicit Save. An unchecked
**I was home on all other days** option sets the rest of that period as present without
leaving the time-away panel. Payment and
transfer dates offer **Today** and **Yesterday** in Singapore time. Billing-month
selection uses the same keyboard-accessible phone panel as the other date controls.

Matching attendance periods can be submitted once for selected bills. Agreeing saved
attendance for your identical period is offered automatically in a pristine draft;
different saved answers require a choice, and nothing is submitted until Save. Review allocations
and finalize ready charges together; incomplete charges remain drafts. Record provider
payments from the invoice, and reimbursements from the recipient's balance. Outstanding
allocations are prefilled, with partial amounts available under **Change amounts or bills**.
Pending transfers stay outstanding until the recipient confirms receipt. When pending
entries already cover the amount owed, View pending transfer becomes the primary action.

The synthetic developer
sample remains available under Developer tools with its separate saved browser dataset.
Its accounts remain `a@example.test`, `b@example.test`, `c@example.test`, and
`d@example.test`, also using `demo-only`.
Refresh signs you out but retains saved household records in this browser's IndexedDB.
Unsubmitted billing, attendance and transfer inputs are also kept in a separate
tab-local recovery cache. After refresh, sign in as the same account and choose
Restore draft or Discard. Recovery never submits a command. Logout clears that
account's recovery copy; a closed tab is recoverable only if the browser restores
its session storage. Policy, household and finalization forms remain navigation-only.
This development mode remains a local role simulation. The shared-service build uses
the separate authenticated API described above; document uploads remain unavailable.
A first local import requires verified private extracts locally;
saved imports remain usable when the source cannot be refreshed. Changed source values
require owner review and never silently overwrite edits or snapshots. Missing or stale
extracts never substitute sample records. Do not expose it
as an unauthenticated production service.
`npm run dev` serves the older plain-browser verification harness;
`npm run dev:cloud` is a low-level local Worker/D1 development server after building
and applying local migrations. It does not create an Access session, seed a household
or provide a turnkey authenticated local login. See the isolated verification options
in [cloud setup](docs/CLOUD_SETUP.md#local-verification).

For a persistent interactive phone layout, open
`http://127.0.0.1:5173/mobile-preview.html?width=390` while the web development server
is running. The frame opens Home. Choose 320, 390 or 430 pixels above the live app. The frame stays in place
through app navigation and its width survives refresh. Open it in another tab to keep
an existing unsaved desktop draft; local sign-in starts separately in the phone frame.

Phone forms use readable input text, a keyboard-aware Save bar and shared settings
and calendar panels. Browser Back closes the active panel first. The preview frame
checks layout width, not iPhone/Android keyboard or screen-reader behaviour. The
local server and private history are loopback-only; this address is not a physical
phone or shared deployment. See the mobile acceptance checks in
[engineering and verification](docs/ENGINEERING_PLAN.md).

Follow [cloud setup](docs/CLOUD_SETUP.md) for authorization, routine deployment and
recovery procedures. Local migration success is not proof of remote migration. Keep
credentials out of source, logs and chat.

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
`workbook-source-review.js` verifies reasoned source acknowledgement after partial finalization.
The monthly, routes, storage and resilience journeys use the current invoice UI and
explicitly select the synthetic developer dataset. `invoice-workflow.js`,
`invoice-review.js`, `attendance-groups.js` and `payment-actions.js` cover grouped
commands, retained reviews, calendar controls and direct payment actions in isolated
contexts. They never reset or create test bills in the user's existing browser dataset.
`date-selection.js` exercises date ranges, month/payment controls and attendance
interval edits; `mobile-usability.js` covers phone layout, focus/Back and draft recovery.
