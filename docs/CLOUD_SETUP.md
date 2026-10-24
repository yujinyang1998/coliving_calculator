# Cloudflare hosting, sign-in and household migration

Updated October 24, 2026. The Free-plan CPU change has passed protected staging
payment and native CPU acceptance and is deployed to production. Genuine owner
reads in two independent browsers, exact data preservation and native production
read CPU checks pass. The production address is
[coliving-calculator.yujinyang1998.workers.dev](https://coliving-calculator.yujinyang1998.workers.dev).
The protected [staging copy](https://coliving-calculator-staging.yujinyang1998.workers.dev)
was populated from a fresh production export: revision 1, 19 periods and 95 category
records, with exact financial-state equality verified before testing. Staging has two
explicit test identity mappings. No staging records flow back into production.

**Staging payment/CPU checks and production deployment/read/preservation checks pass.**
Genuine independent owner/resident staging sessions completed the financial journeys.
The accepted 193 native invocations meet gateway and object sample counts and CPU
targets, and observed usage is within Free allowances. Production deployment passed
356 application tests, build, dry run and all four anonymous protection probes. The
production script matches the verified staging code; read-only owner sessions and a
fresh full SQL export confirm unchanged household and identity data. Complete
production read telemetry measures gateway CPU below 2ms and object CPU at most
49ms; no financial commands ran in production. See
[implementation status](IMPLEMENTATION_STATUS.md) for exact native precision,
GraphQL lag, capture selection and limitations. A deployment or Access redirect
alone does not prove authenticated saving.

## Architecture and boundaries

- Workers serves the compiled webpage. Its thin API gateway forwards `/api` and
  `/api/*`, including request/response streams, to the stable internal
  `household-api` object in that environment's `HOUSEHOLD_API` namespace.
- The SQLite-backed `HouseholdApi` Durable Object runs JWT verification, permissions,
  calculations, projections and the existing D1 repository. D1 remains the sole
  financial database. The object writes no financial records to its own storage and
  reads D1 again after eviction/restart. D1 schema and household records are unchanged.
- The gateway does not parse household commands or run the billing engine. It returns
  a retryable error if the object fails, with no expensive fallback or automatic
  command retry. The same submission ID resolves an uncertain committed response.
  No alarms, background polling or keep-alive timers are introduced.
- Worker-level Cloudflare Access protects the whole site with a 24-hour session,
  using the existing Cloudflare account identity provider. The API independently
  verifies the Access JWT and resolves its email/issuer/subject to an existing member.
- The initial approved mapping is the owner's connected real email. Store it only in
  the private identity mapping and D1. Other residents remain in the financial roster but
  cannot sign in until their actual addresses are approved and mapped.
- `a@example.test`, `b@example.test`, `c@example.test`, `d@example.test` and password
  `demo-only` are local synthetic examples only. They cannot receive emailed codes
  and are not hosted authentication credentials. Production retains its existing
  identity provider and login policy. Staging alone uses email One-time PIN, with an
  exact two-address policy for the approved owner and approved test alias. The alias
  maps to one current resident only in staging. Keep both addresses out of source.
- Production builds always use shared storage. A synthetic URL parameter cannot
  enable demo login or bypass the API. Missing authentication/storage is an error,
  never a fallback to an empty or fictional household.
- D1 contains a validated schema-5 JSON household aggregate, revision, identity
  mappings and migration receipt. It does not yet contain the separately normalized
  business tables proposed in earlier plans. The aggregate cap is 1,800,000 bytes.
- Normal API responses contain safe metadata and actor-specific read models. The
  complete household, private baselines and unrelated financial history are not
  exposed to residents. An explicit full-backup download is restricted to owners.
- There is no public seed/import endpoint, raw-state replacement command, hosted
  reset, source-file upload or anonymous financial endpoint.

The deployment uses Cloudflare Free within its allowances and a provided `workers.dev`
address. No paid plan, purchased domain or billing upgrade is authorized.
Check current [Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[static asset billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)
and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) before deployment.
The HTTP Worker retains its 10ms CPU allowance. SQLite-backed Durable Objects are
available on Free with a separate default 30-second CPU limit per request. Current
Free allowances include 100,000 object requests and 13,000 GB-s of duration per day;
exceeding an allowance fails operations rather than authorizing a paid upgrade.
See [object limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
and [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).

The old single-Worker implementation measured 64ms CPU cold and 11ms on both warm
attempts on October 23, despite HTTP 200 responses. That evidence explains this
architecture change; it does not measure the new object/gateway split. Future account onboarding
may require Cloudflare's payment-details step for a Free plan; do not
substitute a paid subscription or an unapproved account.

## Routine deployment

The existing Worker, Access application and D1 database are already provisioned.
Routine releases update code and static assets only. Install Node.js 24 or newer,
then run `npm ci` and `npm ci --prefix apps/client` from the repository root after a
fresh clone. Dependencies are pinned in the two lockfiles; the deployment script
uses installed tooling and never installs packages itself.

Authorize a new development machine separately:

```text
npx --no-install wrangler login
npx --no-install wrangler whoami
```

Complete Cloudflare authorization in the browser. Verify the intended account;
`wrangler.jsonc` pins the existing account, Worker, D1 binding, Access issuer/audience
and application origin. Keep Wrangler-managed credentials outside the repository.
The script rejects a conflicting `CLOUDFLARE_ACCOUNT_ID` environment variable.
It also rejects `CLOUDFLARE_ENV`; use the explicit production/staging command instead
of a hidden Wrangler environment override.
Review the printed Worker, account, database and website before deployment.

```text
npm run deploy:check
npm run deploy
npm run deploy:staging:check
npm run deploy:staging
```

| Command | Stages |
| --- | --- |
| `npm run deploy:check` | Validate Node, installed tools and configuration → application tests → web build → Wrangler dry run. No remote deployment or HTTP probes. |
| `npm run deploy` | The same checks → actual Worker/assets deployment → anonymous Access checks → print hosted URL. |
| `npm run deploy:staging:check` | The same dry-run checks using `wrangler.staging.jsonc`; rejects production target IDs. |
| `npm run deploy:staging` | Check and deploy the isolated test site, then verify its own Access redirects. |

The dependency-free Node script in `tools/deploy.js` launches subprocesses with
argument arrays, including on Windows and paths containing spaces. It stops at the
first failing stage with a specific next step. Before checks begin, it saves the
full validated config under ignored `.private/deploy-configs/`, resolving entry,
asset and migration paths against the repository root. Dry run and deployment use
that same frozen config, so edits during a long build cannot redirect staging to a
production resource. These files are local review artifacts, not household backups.
The validated entry point is also passed explicitly from the repository working
directory, preserving Wrangler's original build root and byte-identical Worker
output. A real local Wrangler regression test compares both code and source maps.
The script does not apply local or remote
migrations, import or reset households, change Access policies, enable billing,
modify Git, or make financial commands. A schema change needs its own reviewed
migration procedure before deployment.

After a successful deployment, the script makes credential-free requests to `/`,
`/api/session`, `/api/household` and `/api/backup`. Each must redirect to the exact
configured Access issuer. Requests time out after 10 seconds and do not follow
redirects; authentication query strings and response bodies are not printed. An
unexpected response reports **deployment succeeded, protection check failed**,
exits unsuccessfully, and does not pretend the code deployment was rolled back.
Inspect Worker Access protection and configuration before using that release.

These probes verify anonymous protection only. They do not log in, exercise a save,
check database contents or certify Free-plan CPU headroom. Continue with the
[acceptance checks](#deployment-and-acceptance) for a release that changes those paths.
`deploy:check` is the appropriate no-release check for documentation or tooling work.

## Local verification

```text
npm test
npm run build:web
npm run verify:workbook
node tools/verification/verify-corrections.js
npx --no-install wrangler d1 migrations apply DB --local
npm run dev:cloud
```

These optional commands are separate from routine deployment. `dev:cloud` is a
low-level Worker/D1 server: it does not create a verified Cloudflare Access session,
seed data or offer a turnkey authenticated local login. Never add a production
authentication bypass to make it work locally.

Migration 0001 creates metadata; 0002 adds the aggregate, identity and migration
tables. `/api/health` reports schema readiness only. It is not proof of login,
membership, migrated records or successful authenticated writes.

The production client expects verified API responses. For isolated UI checks,
`tools/verification/shared-ui-host.js` and `tests/e2e/shared-household.js` provide a
loopback-only test host with in-memory data. This host is never deployed and is not
an authentication bypass in the Worker. `VITE_SHARED_BACKEND=true` selects the shared
adapter during Vite development; production selects it automatically.

## Fresh hosted backup and isolated recovery

The original browser export is the October 23 cutover source. It is not a current
shared-database backup. Before a hosted recovery drill or this CPU rollout, run the
read-only operator export from the repository root using current Node.js 24:

```text
node tools/migration/export-hosted.js .private/hosted-backups/new-capture
node tools/migration/hosted-backup-cli.js verify .private/hosted-backups/new-capture/production-backup.json
```

Choose a new directory each time; existing directories/files are never overwritten.
The exporter pins the production account, Worker and D1 ID from the reviewed config.
It writes a new private minimal target config and passes that frozen binding to
Wrangler, so concurrent repository-config edits cannot redirect the export.
It captures Wrangler authorization inside the process, never prints tokens, obtains
a full SQL export, and reads the household, identity mappings and migration receipt
in one D1 statement. No household commands or database writes run during export.
Raw SQL, full mappings and normalized hosted backups stay under ignored `.private/`.
Keep a separate secure copy outside the repository and Cloudflare as well.

The exporter validates SQL in transient SQLite memory, with attachments, extensions,
unexpected objects and filesystem escape operations denied. It checks schema 2 and
one-household scope, then compares the SQL content with the consistent hosted read.
If production changed between captures, both private artifacts remain available and
the tool refuses to certify them as the same snapshot. Investigate, then capture
again into a new directory; do not overwrite newer production work.

`production-summary.json` records export SHA-256, canonical state/collection/snapshot
checksums, revision, source/category counts and ledger/receipt counts without names,
emails, tokens or financial amounts. `production-backup.json` retains original row
timestamps, state, identity subjects and migration provenance. This hosted format is
distinct from a browser backup and does not relabel D1 data as IndexedDB data.

### Provision a staging copy once

Staging has its own Worker, SQLite Durable Object namespace, D1 database and Access
application. `wrangler.staging.jsonc` contains only public resource/configuration
identifiers. The `household-api-v1` namespace migration creates `HouseholdApi` as a
SQLite class; it does not migrate D1 or copy financial data into object storage.

Inspect existing resources before provisioning anything. Use the existing Free
account, protect all staging traffic with Access, and use a distinct Access audience.
Restrict its email-code policy to the approved owner address and approved test alias.
Keep production's existing login provider and policies unchanged. Authentication
still requires email-code entry by the account holder; tests must not inject a
fabricated session or bypass Access. If these resources already exist, do not create
duplicates or reapply account setup during routine deployment.

For a newly created empty staging D1 database only, apply the existing reviewed SQL
migrations with the explicit staging config:

```text
npx --no-install wrangler d1 migrations apply DB --remote --config wrangler.staging.jsonc
npm run deploy:staging:check
npm run deploy:staging
```

Before importing private data, verify all four anonymous Access redirects and the
exact allowlist/provider in the staging Access application. Set `APP_ENV=staging`
server-side; the shared client displays a persistent test-copy notice. A query
parameter cannot turn production into staging or grant a different identity.

Create two private operator files. `staging-identities.json` uses the existing mapping
shape shown in the original-cutover section below, with exactly the primary owner and
one active resident. Use the approved real owner address and test alias; never use
placeholder addresses on the hosted site. The restore intentionally starts their
staging subject bindings at `null`. Original production subjects stay in the backup.
`staging-target.json` has this shape, using actual reviewed staging values:

```json
{
  "environment": "staging",
  "accountId": "<existing-account-id>",
  "databaseId": "<staging-database-id>",
  "databaseName": "coliving-calculator-staging",
  "worker": "coliving-calculator-staging",
  "origin": "https://coliving-calculator-staging.yujinyang1998.workers.dev"
}
```

Prepare and execute an empty-target restore:

```text
node tools/migration/hosted-backup-cli.js prepare-staging .private/hosted-backups/new-capture/production-backup.json .private/staging-identities.json .private/staging-target.json .private/staging-copy
node tools/migration/restore-staging.js .private/staging-copy.prepared.json
```

The wrapper validates the reviewed plan, staging config and exact database IDs, then
checks anonymous Access protection before a single atomic Wrangler file import. It
executes against a newly written private config containing the frozen reviewed target.
Concurrent edits to the repository config cannot switch that import to production. It
rejects the production database, the source database, mismatched mappings and any
nonempty target without the exact prior import receipt. Ordered 30KB SQL chunks
preserve the source JSON exactly. Failed writes roll back the entire import. An
identical retry leaves subsequent staging saves untouched. Never execute selected
SQL lines, manually change resource IDs to evade a guard, or run the generated SQL
against production. There is no production restore command in this workflow.

Read staging through the approved operator D1 interface into a private capture with
the same `source` and `household` row shape; include `environment: "staging"` in its
source. Compare it before any test entries:

```text
node tools/migration/hosted-backup-cli.js verify-staging .private/hosted-backups/new-capture/production-backup.json .private/staging-capture.json .private/staging-target.json
```

This checks the exact source/target IDs and canonical financial-state equality,
including snapshots, payment/transfer history and command receipts. Staging identity
mappings intentionally differ. The original migration receipt is retained in the
private source backup; staging's new `hosted-…` receipt links the exact source checksum
and reviewed test mapping. A failed equality check requires investigation, never an
automatic reset or restoration over saved work.

## Original browser cutover (completed October 23)

The following historical procedures document the initial local-to-shared cutover.
Do not repeat them as part of deployment or substitute their older backup for a
fresh hosted capture. Use the hosted recovery workflow above for staging; never
overwrite the current shared household or reset the original browser.

### Preserve the original browser before cutover

1. Keep the original browser and all unfinished tabs open. Save any forms the user
   wants committed, or retain them as separate drafts. Do not reset either dataset.
2. In the same origin and tab as the existing household, open
   `http://127.0.0.1:5173/migration-backup.html` and choose **Download backup**.
   It reads `coliving-workbook-household` / `households` / `current` in a readonly
   transaction. It aborts database creation/upgrades instead of invoking the normal
   application loader.
3. The export includes the exact saved envelope and only that household's workbook
   draft-recovery strings from the current tab. Login state, raw workbook responses
   and synthetic data are excluded. Other tabs' drafts require their own export.
4. Keep the downloaded original and copy it into ignored `.private/migration/`.
   Do not edit it, commit it or paste it into chat. Check integrity and counts:

```text
node tools/migration/verify-backup.js .private/migration/household-backup.json
```

The verifier requires all 19 corrected periods and 95 categories, validates household
contracts and reports only checksums/counts. A failed checksum, unsupported shape or
unexpected record count stops preparation; there is no fictional fallback.

The browser stays unchanged. Drafts are preserved as local recovery artifacts, not
uploaded as saved financial transactions. Crossing from localhost to the hosted
origin does not copy sessionStorage automatically. Review/re-enter any remaining
drafts from the backup before retiring the local browser; their reviewed revisions
and retry IDs must not be silently rebased or submitted.

### Provision the Free resources and Access

1. Run `npx --no-install wrangler login`, authorize in the user's browser and verify
   the intended existing account with `npx --no-install wrangler whoami`. Do not
   paste tokens into chat or source.
2. Inspect existing resources before creating a D1 database. Preserve separate local
   verification data; never point tests at the live household. Create the selected
   database only if it does not already exist.
3. Configure `wrangler.jsonc` for the intended Worker, DB binding, web assets and
   reviewed migrations. Account/database IDs, the Access issuer/audience and site
   origin are public configuration identifiers, not credentials. Real identity
   email mappings, tokens and other secrets remain private and excluded from Git.
4. Complete Cloudflare Zero Trust Free onboarding and enable Worker-level Access
   for the chosen address. The current deployment uses the existing Cloudflare
   account identity provider; D1 separately restricts application access to the
   approved owner email. Do not treat a successful Access login as household
   membership. Do not configure dummy `.test` addresses as real identities.
5. Record the Access application audience and exact issuer. Set Worker
   `ACCESS_ISSUER` to `https://<team>.cloudflareaccess.com`, `ACCESS_AUD` to the
   application's audience, and `APP_ORIGIN` to the exact deployed HTTPS origin.
   These settings must agree with the Access application and identity mapping.
6. Apply reviewed migrations to the intended remote DB. Confirm the target binding
   and account before executing:

```text
npx --no-install wrangler d1 migrations apply DB --remote
```

Cloudflare instructions: [workers.dev access](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
and optional [email codes](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/).
The current remote database and migrations are provisioned; these instructions are
also the reproducible procedure for a future isolated recovery environment.

### Prepare and import the saved household

Create a private JSON identity mapping using actual member IDs from the validated
backup and the approved real email. Its shape is:

```json
{
  "issuer": "https://<team>.cloudflareaccess.com",
  "identities": [
    { "memberId": "<existing-primary-owner-id>", "email": "<approved-real-email>" }
  ]
}
```

The placeholders are deliberately not working login identities. Only the owner mapping
is required initially. Every supplied mapping must identify an active existing member;
former residents gain no account. Preserve unmapped current residents in the aggregate.

```text
node tools/migration/prepare-household.js .private/migration/household-backup.json .private/migration/identities.json .private/migration/initial-import
```

This writes new files exclusively, refusing to overwrite prior artifacts:

- `.prepared.json`: upgraded clone, exact original envelope, separate draft copies,
  identity mapping, source checksum, stable migration ID and preservation evidence.
- `.sql`: guarded atomic initial import.
- `.summary.json`: reviewable counts/checksums without private names or amounts.

Original IDs, revisions, snapshots, ledgers, source baselines and command receipts must
survive unchanged. Migration is not an Excel re-import and creates no payment records.
The stable migration ID covers both the original envelope checksum and identity mapping.
An identical receipt permits a retry without overwriting later shared saves; a different
household, source or mapping causes failure.

The actual saved household exceeds D1's 100KB SQL-statement limit. The prepared file
uses ordered 30KB chunks in a newly created migration-specific staging table, assembles
the exact aggregate and removes the staging table before commit. Run the whole file,
never selected lines. Cloudflare documents rollback on failed remote file imports in
its [D1 getting-started guide](https://developers.cloudflare.com/d1/get-started/).

```text
npx --no-install wrangler d1 execute DB --remote --file .private/migration/initial-import.sql
```

The internal `seedD1Household` helper also supports prepared statements in one D1
`batch()` transaction; it has no public HTTP endpoint. Never replace an atomic file
or batch with separately executed individual inserts.

Verify exact saved-state equality and the evidence checksums after import. Check
19/95 source counts, all retained IDs, snapshots, ledger totals, command receipts,
the single intended login mapping and absence of staging rows. Keep private query
results off the console. Test a duplicate retry and verify that no records multiply.

## Deployment and acceptance

Use `npm run deploy:staging:check` and `npm run deploy:staging` for this change first.
Inspect assets for private files/names/financial fixtures. The script's anonymous
probes are only the first check. Complete the following gates on the protected copy
before deploying the verified artifact to production:

- Unauthenticated or unapproved callers cannot read household records or save.
- The actual owner completes Access sign-in and sees the migrated household.
- Logout/relogin and two browser sessions retain shared saves.
- Permission checks, revision conflicts, lost-reply retries and storage failures keep
  drafts while rejecting unsafe writes. Ordinary confirmations remain recipient-only.
- Owner backup export works; resident requests for it are denied. Backups can be
  restored into an isolated recovery target without changing the live household.
- Requests fit the chosen Free limits with the actual imported household, including
  allocation and finalization. Inspect desktop, 390px and 320px, then test real iPhone
  Safari and Android Chrome separately.

Use independent browser contexts with separate genuine Access logins, cookies and
draft storage. Verify owner saving/editing and resident refresh, logout/relogin,
stale simultaneous edits and retained drafts. Complete ordinary attendance and
fixed-charge flows, grouped payments and an imported-invoice reconciliation/reversal.
For a labelled $20 two-person test bill, the resident owes $10; a $4 pending transfer
leaves $10 outstanding, recipient confirmation changes it to $6, and reversal
restores $10 with history. Reject sender confirmation, unrelated actions,
overpayments and historical-owner authority on ordinary reimbursements. Retry both
duplicate requests and a committed command whose response was lost. All artificial
financial writes stay in staging; no money is sent.

Collect native Cloudflare CPU and wall-time records separately for gateway and object.
Application markers contain generated correlation/activation IDs, an allowlisted
route and action type only. Never log tokens, emails, command fields or financial
payloads. Obtain at least five cold activation samples and thirty warm read/write
samples across changed revisions and payment actions. Require every gateway sample
below 10ms, target gateway p95 below 5ms, and target object CPU below one second.
Record errors, sample counts and actual Free request/duration quota usage. Local
timings, combined traces or HTTP 200 responses cannot substitute for these results.

After staging passes, take a fresh production backup and deploy with `npm run deploy`.
Verify real production login, two-session reads, CPU and financial-state equality
against the pre-rollout backup. Do not create artificial production bills/transfers.
If the data changed, investigate whether it is a legitimate concurrent save; do not
restore the old snapshot over it. Roll back compatible code if needed while retaining
the object namespace, D1 schema and newer household state. Record staging write
evidence separately from production read evidence.

### Reproduce hosted checks and native CPU evidence

The operator harness in `tests/e2e/hosted-staging.js` is a Playwright function,
not a command that signs users in. Open two independent browser contexts, complete
genuine owner and resident Access sign-ins, and retain their separate cookies and
draft storage. With the browser attached as `page.colivingTestBrowser`, set
`page.colivingVerificationOptions = { phase: 'preflight' }` and run the function.
Run the documented phases in order: `owner-ui`, `fixed-payments`,
`attendance-group`, `imported`, `layouts`, `drafts-and-conflict`,
`logout-start`, human owner sign-in, then `logout-resume`. The `report` phase
returns sanitized results. Frozen retry commands and private snapshots remain in
memory; do not print or commit that harness state. Local guard tests validate the
runner but are not evidence that these hosted phases passed.

Capture native telemetry during successful journeys and performance samples:

```text
node tools/verification/capture-cloud-cpu.js --output .private/verification/staging-cpu.json --seconds 600 --artifacts .private/verification/deployment-artifacts.json
node tools/verification/cloud-cpu.js .private/verification/staging-cpu.json
```

Use a new output path each time. The bounded collector targets staging only, disables
Wrangler disk logging, discards raw invocation logs in memory, and records only
allowlisted native metrics and correlation labels. Type `stop` in its terminal or
press Ctrl+C to finish early. Missing native CPU, wall time or deployment identity
keeps acceptance pending; browser elapsed time cannot fill those fields. Deliberate
permission/validation rejections must be identified from the test ledger with their
expected status, or kept in a separate correctness capture. Never suppress 429/5xx.

Run `warm-samples` after `owner-ui`, at most two cycles per call until five cycles
complete. Those cycles create thirty representative staging writes with real
revision changes. Native tail delivery may omit events under rapid traffic; retain
an incomplete capture and repeat a complete performance run rather than filling
missing events with browser timings. The accepted run used explicit operator
options `{ phase: 'warm-samples', cycles: 1, paceMs: 3000, extraReadSamples: 0 }`.
The harness bounds pacing to 0–5000ms and extra reads to 0–10 (defaults 0 and 10);
every command still performs an authenticated read. This only paces finite operator
requests; it adds no application keep-alive, polling or background timer. Retain all
events from the performance run, plus a documented selection of cold activations
from the correctness capture, with source hashes. Do not cherry-pick fast samples.
Obtain five actual cold activations separately; do not relabel
a warm request as cold. When combining captures across identical deployments, the
private artifact manifest must map each actual version ID to its native
`resources.script.etag` and a SHA-256 of its canonical runtime/bindings metadata.
Every version must match. Different artifacts require separate acceptance runs.
Record quota usage from Cloudflare separately; missing usage is unavailable, not zero.

If native tail timing fields are unavailable, the optional offline joiner can use
a sanitized capture and a native GraphQL export:

```text
node tools/verification/enrich-cloud-cpu.js .private/verification/staging-cpu.json .private/verification/native-samples.json .private/verification/staging-cpu-enriched.json
```

It fills missing timing fields only when exactly one captured invocation and one
unsampled native request match the execution kind, deployed version and native
second, with matching CPU quantiles. Existing native timings are preserved. Missing
timestamps, sampled data and ambiguous groups remain unresolved. GraphQL aggregates
alone cannot prove per-action or cold-activation acceptance; this fallback was not
needed for the current native capture.

### Physical phone checklist (separate acceptance)

Run this later on an actual iPhone with Safari and an Android phone with Chrome,
using the staging address and approved test accounts:

- Complete email-code login, refresh, logout/login and opening a new tab; check the
  staging notice and shared saved revision.
- Add/edit a test bill with the keyboard open. Reach dates, amount and sticky Save
  without hidden controls; check portrait, landscape, safe areas and enlarged text.
- Use calendar shortcuts and date selection, close/reopen dialogs, and use browser
  Back. Focus returns correctly and unfinished inputs remain available.
- Record a staging transfer on one phone and confirm it with the recipient on the
  other. Refresh both, check exact outstanding amounts and retained reversal history.
- Interrupt a save with poor connectivity. Keep the draft, reconnect and retry the
  same submission; verify one ledger record rather than a duplicate.

Desktop emulation at 390px/320px is independent-browser evidence, not completion of
this physical-device checklist or uncoached usability testing.

Use the hosted address for new shared work only after cutover verification. Local
IndexedDB does not synchronize automatically after migration; preserve it as the
original backup and avoid splitting new work between independent local/shared copies.
Keep additional private backups outside Cloudflare; Free D1 Time Travel is limited.

## Superseded bootstrap record

Before October 23, the Worker exposed metadata readiness only, rejected all data
routes, and the UI used simulated sign-in and IndexedDB exclusively. Earlier notes
that authentication/repositories had no implementation are superseded by this code
milestone. They remain accurate evidence of that earlier state, not the current code.
No earlier local migration or dry run is evidence of a real hosted household.
