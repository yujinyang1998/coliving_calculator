# Co-living Cost Calculator

Household billing with personal attendance, owner-published settlements, directed repayments, and retained financial history. The application uses one v3 model and thirteen Cloudflare D1 application tables. Hosted sign-in uses Firebase email/password and exact approved identity mappings.

To continue after the 29 October release on another computer, start with the
[handoff guide](docs/HANDOFF.md). It records completed work, remaining Free
qualification and the private files needed for hosted verification.

## Maintainer setup

After cloning this repository, use Node.js 24 or newer and run:

~~~text
npm run setup
~~~

On a Mac, use macOS 14 (Sonoma) or newer with Node.js 24+. Both Apple Silicon
and Intel use Playwright's matching Chromium download. See the
[Mac verification steps](docs/CLOUD_SETUP.md#verify-setup-on-a-mac) for the checks
to run on the actual machine; Windows test results do not establish Mac support.

The guided command prepares both existing hosted environments. It installs
missing project dependencies and matching Chromium, guides Cloudflare and Google
authorization, fetches the Firebase app configurations, and prompts for the
existing staging owner, staging resident and production owner logins. Password
entry is hidden; the command fills the ignored `.env` without requiring you to
edit variable names. Existing valid settings can be reused. If Firebase discovery
is unavailable, import the existing private configuration files when prompted.

Setup checks the logins using read-only application requests and reports each
prerequisite separately. It never deploys or changes household records. A full
release still needs its reviewed private plan and historical evidence; see
[release verification](docs/RELEASE_VERIFICATION.md).

To inspect local prerequisites without installing, logging in, contacting a
service or changing files:

~~~text
npm run setup -- --check
~~~

## Local development

Use Node.js 24 or newer:

~~~text
npm ci
npm ci --prefix apps/client
npm run dev
~~~

Open http://127.0.0.1:5173. Choose a fictional owner or resident in the local account picker. The frontend and local API use the same billing workflow and D1 schema as the hosted application. Local data persists on this machine; it does not synchronize with hosted data and requires no Firebase or Cloudflare credentials.

Stop the development server before resetting its fictional household:

~~~text
npm run dev:reset
~~~

The supported client is the responsive website. Weixin support and the previous IndexedDB preview have been retired. Current v3 form drafts remain isolated by environment, household and member.

## Hosted environments

| Environment | Website | Data |
| --- | --- | --- |
| Production | [Household](https://coliving-calculator.yujinyang1998.workers.dev) | Current household; approved Firebase identities only |
| Staging | [V3 test household](https://coliving-calculator-v3-staging.yujinyang1998.workers.dev) | Isolated test data and Firebase project |

[Release status](docs/V3_ONLY_RELEASE.md) records verification and the original staging retirement. Local and staging test transactions never enter production.

## Verify and deploy

Run local application checks with `npm test`. For complete staging acceptance,
prepare the private plan in [release verification](docs/RELEASE_VERIFICATION.md),
then use:

~~~text
npm run verify:staging -- --check
npm run verify:staging
~~~

The full staging command runs the existing guarded deployment once, followed by
authentication, labelled financial/historical test writes, native recovery,
browser/performance checks and five identical cold uploads. It retains private
progress and evidence and supports guarded `--resume RUN_ID`. Read the guide
before running it; `--check` validates local prerequisites without cloud calls.

The `deploy:staging:check` and `deploy:staging` commands remain available
for deployment-only work. Production checking (`npm run deploy:check`) and
deployment (`npm run deploy`) are separate choices under the hosting procedures.
Each deployment runs its own tests, web build and Wrangler dry run; the commands
are not a sequence that must all be run.

Use `npm run deploy:verify` for a production shell/API protection check without
deploying. The former `deploy:v3:*` aliases are retired. Full read-only account
and browser checks use `npm run verify:hosted`; add `-- --diagnose` for required
Cloudflare collection and strict persisted-native reconciliation.

The approved testing release on the current paid plan requires fresh financial,
authentication, browser, native CPU and recovery evidence. The separate
`npm run verify:capacity` command assesses existing Free-capacity evidence offline;
it does not collect a complete Free study. Qualification remains required before
paid access ends on 23 November 2026; see release status for unresolved findings.

Active Firebase web configuration is private under .private/firebase/firebase-production.json and firebase-staging.json. Set COLIVING_FIREBASE_CONFIG to select an explicit matching file. The files contain projectId, apiKey, authDomain, appId and appOrigin; they must match the chosen target. Passwords and approved identity mappings never belong in browser assets or source control. Hosted verification reads authorized credentials from the Git-ignored root .env only after validating its pinned target.

[Database and maintenance](docs/DATABASE.md) documents the table graph, backup/restore and schema adoption. [Billing behavior](docs/BILLING_V3.md) defines financial and historical workflows. [Hosting](docs/CLOUD_SETUP.md) documents the two retained environments. Original workbooks, bills, credentials, captures and private financial evidence stay outside committed code.
