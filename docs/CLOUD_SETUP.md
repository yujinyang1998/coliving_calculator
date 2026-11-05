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

For a read-only genuine staging preflight:

~~~text
node tools/verification/billing-v3-hosted.js --output .private/current-v3/NEW-PREFLIGHT.json
~~~

Financial verification requires the explicit --writes --run-id UNIQUE arguments and is restricted to staging. Production receives read-only owner/resident checks; no synthetic financial transactions are created there.

The original Access-based staging Worker, D1 database and exclusively owned Durable Object were retired and their removal verified on 29 October 2026. See the [release inventory](V3_ONLY_RELEASE.md). The completed one-time retirement command was removed from current tooling; its exact source and tests remain in Git at commit c5a8028. Do not replay that operation. Both current environments and their Firebase projects are retained.
