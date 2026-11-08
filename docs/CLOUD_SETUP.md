# Hosted v3 configuration

The application retains two Firebase-backed environments. See [release status](V3_ONLY_RELEASE.md) for completed checks and live retirement status, [database maintenance](DATABASE.md) for schema operations, and [billing behavior](BILLING_V3.md) for the current financial contract.

## Set up a maintainer's computer

With Node.js 24 or newer and a cloned checkout, run:

~~~text
npm run setup
~~~

The helper prepares dependencies and Chromium, guides machine-local Cloudflare
and Google authorization, and retrieves configuration for the two existing
Firebase projects. It offers private JSON import when discovery is unavailable.
Hidden password prompts collect the existing staging owner, staging resident and
production owner logins, then read-only session checks validate their roles.
Rerunning setup reuses completed settings and lets you update credentials.

Use `npm run setup -- --check` for local prerequisite checks only. It does not
install dependencies, request browser login, contact cloud services or write
files. Setup readiness does not replace a reviewed release plan or release
verification. Setup never provisions resources, resets passwords, changes
permissions/billing, deploys or writes household data.

### Verify setup on a Mac

Use macOS 14 (Sonoma) or newer and Node.js 24+, on Apple Silicon or Intel.
Playwright selects the matching Chromium binary; the browser requirements are
documented in [Playwright's system requirements](https://playwright.dev/docs/intro#system-requirements).
Use a normal interactive Terminal window, then run from the updated checkout:

~~~text
node --version
npm run setup
npm run setup -- --check
npm run build:web
npm test
~~~

The setup command launches Chromium and checks the actual cloud/account access.
The subsequent `--check` is local only. The build verifies compilation, and the
test suite uses isolated fictional fixtures; its provider-failure cases simulate
responses rather than contacting live accounts.

While using setup, check that passwords remain hidden and Backspace corrects a
typo. Cancel once at a password prompt with Ctrl-C and rerun setup to check that
completed settings are reused. Firebase import paths accept `~/Downloads/...`
and paths enclosed in single or double quotes, including spaces.

The implementation has been exercised on Windows, including real terminal and
Chromium checks, read-only Cloudflare access and the three existing app-account
sign-ins. Native Mac terminal, browser installation and provider authorization
remain unverified until these steps pass on a Mac. POSIX file-permission checks
run on macOS/Linux; the Windows-specific replacement-failure test is skipped
there. Do not treat those platform-specific skips as coverage of the other OS.

Share the command that failed and its sanitized error if a check fails. Do not
share `.env`, private configuration files, passwords, tokens or provider debug logs.

## Existing environments

| Target | Worker | D1 | Firebase |
| --- | --- | --- | --- |
| production | coliving-calculator | coliving-calculator-household | coliving-auth-production |
| staging | coliving-calculator-v3-staging | coliving-calculator-billing-v3-staging | coliving-auth-staging |

Production uses wrangler.billing-v3-production.jsonc; staging uses wrangler.billing-v3-staging.jsonc. Both pin the existing account, database, origin and SQLite Durable Object. The object serializes authenticated API work; D1 stores household records. Public assets contain only the login shell/application code. Every private API requires a valid verified Firebase account and its approved exact identity mapping.

Setup saves web configuration under `.private/firebase/firebase-production.json`
and `firebase-staging.json`. Each file contains `projectId`, `apiKey`, `authDomain`,
`appId` and `appOrigin`, validated against its explicit target.
`COLIVING_FIREBASE_CONFIG` remains an optional override for another matching file.
Credentials are separate Git-ignored `.env` values and never loaded by ordinary
local development or deployed in assets. Obtain the existing passwords through a
secure handoff or password manager; Firebase cannot reveal them. Firebase owns
passwords/reset; D1 contains no passwords. No service-account administrator key is
needed for runtime authentication.

Run npm run deploy:staging:check or npm run deploy:check for tests, build and a dry run. npm run deploy:staging and npm run deploy deploy only the selected current target, using the same frozen reviewed config for dry run/upload. Deployment never automatically applies SQL, changes authentication policy, or restores data. It validates anonymous shell/API protection afterwards. The approved paid testing release also requires fresh authenticated correctness, browser, native performance and recovery evidence. Free qualification remains separate before 23 November 2026; see the release status for its unresolved findings.

Use `npm run deploy:verify` to check production shell/API protection without
deploying. The former `deploy:v3:*` aliases are retired; use these current
commands for deployment work and `npm run verify:hosted` for full read-only
account/browser verification.

For a read-only genuine staging preflight:

~~~text
node tools/verification/billing-v3-hosted.js --output .private/current-v3/NEW-PREFLIGHT.json
~~~

Financial verification requires the explicit --writes --run-id UNIQUE arguments and is restricted to staging. Production receives read-only owner/resident checks; no synthetic financial transactions are created there.

The original Access-based staging Worker, D1 database and exclusively owned Durable Object were retired and their removal verified on 29 October 2026. See the [release inventory](V3_ONLY_RELEASE.md). The completed one-time retirement command was removed from current tooling; its exact source and tests remain in Git at commit c5a8028. Do not replay that operation. Both current environments and their Firebase projects are retained.

The completed legacy-browser purge helper is also retired. Current local reset
remains `npm run dev:reset`, which targets only the fixed fictional dataset;
current drafts, authentication and other browser storage are not cleanup targets.

## Read-only deployed account checks

Run `npm run verify:hosted` for full read-only account checks, or use
`-- --target staging` / `-- --target production` to choose one environment.
Add `-- --diagnose` (or `-- --target staging --diagnose`) for the same full
attempt with required correlated Cloudflare collectors. Existing Wrangler
authorization must permit read-only tail sessions on every selected Worker;
the runner validates the pinned targets and positively checks each collector
before account journeys. Default diagnostic selection includes staging and
production, with one anonymous readiness probe per target. Collector setup
also verifies read-only access to persisted Workers Logs for strict reconciliation
of silent live-tail misses. Cloudflare requires Workers Observability Write;
if Wrangler lacks it, use a private local token file through
`COLIVING_HOSTED_OBSERVABILITY_TOKEN_FILE` as described in the verification guide.
The runner never grants access or records the token or file path. Recovered
native records retain explicit provenance; stream errors remain failures. Collector setup
failure stops before journey work. The runner makes one attempt, stops on its
first failure, and retains private client/cloud diagnostic artifacts after
bounded finalization. It never deploys, changes authentication policy, sends
password recovery, or retries the journey. See the
[diagnostic evidence contract](RELEASE_VERIFICATION.md#deadlines-and-cleanup).
The default covers both staging accounts across every period, the full staging
browser journey and the production owner across six pages at 1280, 390 and 320
pixels, including refresh and logout/relogin. Before/after household hashes must
match. The production route guard blocks API mutations. Production uses
`COLIVING_PRODUCTION_OWNER_EMAIL` and `COLIVING_PRODUCTION_OWNER_PASSWORD` in
the ignored `.env`, plus `.private/firebase/firebase-production.json`.

Hosted commands acquire temporary sleep protection before cloud calls. Mac needs
`caffeinate`; Windows uses PowerShell with `SetThreadExecutionState`; Linux needs
`systemd-inhibit` and accessible logind. Missing or denied inhibition stops
preflight. Screen locking and permanent settings remain unchanged. Use the
[shared runner](RELEASE_VERIFICATION.md#deadlines-and-cleanup) for custom probes.
