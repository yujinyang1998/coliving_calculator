# Cloudflare hosting, sign-in and household migration

Updated October 24, 2026. Hosting and remote migration were verified on October 23 at
[coliving-calculator.yujinyang1998.workers.dev](https://coliving-calculator.yujinyang1998.workers.dev).
Owner sign-in and refresh were verified on October 23. **Free-plan CPU headroom
remains unresolved; live financial writes and cross-device acceptance have not been
verified.** These are prior results, not evidence from a new deployment. See
[implementation status](IMPLEMENTATION_STATUS.md) for actual results. A deployment
or successful Access redirect alone does not prove that authenticated saves work.

## Architecture and boundaries

- Workers serves the compiled webpage and same-origin API; D1 stores shared records.
- Worker-level Cloudflare Access protects the whole site with a 24-hour session,
  using the existing Cloudflare account identity provider. The API independently
  verifies the Access JWT and resolves its email/issuer/subject to an existing member.
- The initial approved mapping is the owner's connected real email. Store it only in
  the private identity mapping and D1. Other residents remain in the financial roster but
  cannot sign in until their actual addresses are approved and mapped.
- `a@example.test`, `b@example.test`, `c@example.test`, `d@example.test` and password
  `demo-only` are local synthetic examples only. They cannot receive emailed codes
  and are not hosted authentication credentials. Email One-time PIN is an optional
  future provider choice, not the currently configured login flow.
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
On October 23, final measured reads used 64ms CPU cold and 11ms on both warm attempts,
all above the documented Free 10ms allowance despite successful HTTP 200 responses.
Do not assume sufficient headroom from HTTP success alone. Future account onboarding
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
Review the printed Worker, account, database and website before deployment.

```text
npm run deploy:check
npm run deploy
```

| Command | Stages |
| --- | --- |
| `npm run deploy:check` | Validate Node, installed tools and configuration → application tests → web build → Wrangler dry run. No remote deployment or HTTP probes. |
| `npm run deploy` | The same checks → actual Worker/assets deployment → anonymous Access checks → print hosted URL. |

The dependency-free Node script in `tools/deploy.js` launches subprocesses with
argument arrays, including on Windows and paths containing spaces. It stops at the
first failing stage with a specific next step. It does not apply local or remote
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

## One-time setup and recovery

The following provisioning and initial-import steps were completed for the live
household on October 23. Do not repeat them as part of deployment. Use a separately
reviewed, isolated target for a recovery drill; never overwrite the current shared
household or reset the original browser.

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

Use `npm run deploy:check` to validate the code and build without publishing. Inspect
the assets for private files/names/financial fixtures, then use `npm run deploy` for
a reviewed release. The script's anonymous probes are only the first check. After
actual deployment, independently verify:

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
