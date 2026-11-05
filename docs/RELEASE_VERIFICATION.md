# Staging release verification

Use `npm run verify:staging` to coordinate the existing release checks. It deploys
the candidate to isolated v3 staging, runs the financial and browser journeys,
manages native collectors and records checkpoints. Production promotion remains
a separate operation. [Release status](V3_ONLY_RELEASE.md) owns the current
accepted artifact and [the engineering plan](ENGINEERING_PLAN.md) owns the gates.

## Prepare once

With Node.js 24 or newer and a cloned checkout, start with the guided command:

~~~text
npm run setup
~~~

It prepares root/client dependencies and matching Chromium, guides Cloudflare
and Google authorization, fetches both existing Firebase app configurations
(with a private-file import fallback), and fills the ignored root `.env` through
hidden password prompts. It also performs read-only application sign-in/role
checks. Existing valid settings can be reused on later runs. Setup never deploys
or writes household data, and does not create the release plan or historical
evidence below.

`npm run setup -- --check` inspects local prerequisites without installations,
login, network requests or file changes. It is separate from the release-plan
check described under [Check, then run](#check-then-run).

Staging verification uses the approved staging owner and resident credentials.
The required keys remain `COLIVING_STAGING_OWNER_EMAIL`,
`COLIVING_STAGING_OWNER_PASSWORD`, `COLIVING_STAGING_RESIDENT_EMAIL` and
`COLIVING_STAGING_RESIDENT_PASSWORD`. The identities must be distinct.

Keep the matching private Firebase configuration at
`.private/firebase/firebase-staging.json`, or select it with
`COLIVING_FIREBASE_CONFIG`. A full run also needs current Wrangler authorization
for the pinned staging deployment, D1 inspection and native capture.

The coordinator normally discovers the repository's pinned Playwright package and
its managed Chromium installed by setup. No machine-specific browser paths are
needed. Existing advanced installations may still override discovery with:

~~~powershell
$env:BILLING_UI_PLAYWRIGHT_DIR = 'C:\path\to\node_modules\playwright'
$env:BILLING_UI_BROWSER_EXECUTABLE = 'C:\path\to\browser.exe'
~~~

The runtime directory contains Playwright's `package.json`. These optional
settings may also be supplied in the ignored `.env`. The release coordinator
does not install a browser or dependency; run setup if either is missing.

Create `.private/verification/release-plan.json` with the following shape:

~~~json
{
  "formatVersion": 1,
  "allowStagingWrites": true,
  "allowStagingDeployments": true,
  "historicalTarget": ".private/verification/reviewed-historical-target.json",
  "testPaidOn": "2026-10-29"
}
~~~

Choose an explicit valid test payment date. `historicalTarget` must identify an
existing, reviewed current-baseline target accepted by
[the historical verifier](../tools/verification/billing-v3-historical-hosted.js).
It must refer to the labelled staging test copy and its immutable source and
settlement evidence. The example path is a placeholder, not a supplied fixture.
The coordinator does not create a new historical copy, reset staging or prepare
database maintenance. Plans and evidence stay under the ignored `.private/`
directory; do not put credentials or household records in public documentation.

## Check, then run

Check the plan and local prerequisites without authenticating or contacting a
cloud service:

~~~text
npm run verify:staging -- --check
~~~

This checks local configuration, credential presence, dependencies, browser
paths and provenance inputs. It does not establish that credentials work, that
the historical target still matches staging, or that any hosted gate passes.

After reviewing the private plan, start the complete workflow:

~~~text
npm run verify:staging
~~~

Use `--plan .private/path/to/plan.json` for another private plan. A full run
performs these stages in order:

1. Inspect the current staging deployment and state, then run the existing
   guarded staging deployment: application tests, staging web build and Wrangler
   dry run once, followed by upload and anonymous protection checks.
2. Run genuine owner/resident authentication and API preflight, then check the
   reviewed historical target against current staging before any financial test
   writes begin.
3. Run financial writes with a unique staging label, followed by the reviewed
   historical transfer/reversal journey. Existing records and test history remain
   retained.
4. Capture an API-equal current staging snapshot and prove exact restoration into
   an empty isolated native local D1 database.
5. Run the genuine read-only hosted UI journey and the full performance journey.
6. Perform five uploads of the frozen candidate, proving matching native
   artifact/runtime bindings, cold startup pairs and unchanged household/schema.
7. Merge retained native captures and run the existing strict CPU reporter.

The full command changes staging: it uploads the candidate, retains labelled
financial test records and uploads five further identical versions. It does not
promote production or run migration cleanup. Do not run the separate staging
check/deploy commands first merely to repeat the same local gates.

The console prints the current stage, a heartbeat every thirty seconds and the
run ID. Reports, process logs, captures and source/input hashes are retained in
`.private/verification/releases/RUN_ID/`. Each attempt has `started.json` and,
when finalized, `completed.json`; the command prints its new `summary-*.json`
path. A passing local build or collector exit alone does not pass a hosted gate.

The native assessment automatically includes earlier managed attempts for the
same native script/runtime artifact, including failed captures and slow samples.
A new run ID does not clear those failures. Captures proven to be a different
artifact stay separate. The existing 64-capture merge limit is enforced without
dropping evidence.

The final native report keeps separate `current` and `retained` strict reports.
Historical successes cannot supply current-run coverage. The current response
trace inventory is reconciled with native gateway/object records; missing pairs
stay pending even when the minimum sample counts pass. Unsupported rejection
annotations appear as explicit findings, with missing native fields left
unchanged and original failures retained.

When continuing a release whose evidence predates this coordinator, add every
relevant same-artifact capture and its original artifact/runner proofs through
the optional `retainedEvidence` plan field. For example:

~~~json
"retainedEvidence": [
  {
    "captures": [".private/older-run/native.json"],
    "artifacts": ".private/older-run/artifacts.json",
    "reports": [".private/older-run/financial.json"]
  }
]
~~~

These are placeholders for existing private evidence, not files supplied by the
coordinator. Arbitrary private archives are not searched automatically. Keep the
original runner report for deliberate rejections and the tested lost-response
case. Conflicting, missing or different artifact proofs stop assessment. All
consumed original files are hashed into the checkpoint and checked on resume.

The unchanged strict CPU reporter rejects gateway samples **at or above 10 ms**.
The historical release's approved **11 ms inclusive** exception is recorded
separately in release status; this command does not apply or silently extend
that exception. Missing metrics, incomplete coverage and target misses remain
nonpassing results. Physical-device testing is separate from browser emulation.

## Continue after a stop

~~~text
npm run verify:staging -- --resume RUN_ID
~~~

Pass the same `--plan` if the run used a custom plan. The coordinator verifies
retained evidence hashes and the completed stage prefix against local
source/runtime, emitted assets, private inputs, active deployment and staging
state. It reuses only completed stages whose checks still match. Changes require
a newly reviewed run rather than treating old evidence as current acceptance.

A failed or interrupted financial write or upload is never replayed by resume.
Inspect current state and command receipts before preparing a new run. Do not
delete an attempt to force replay. A read-only stage can be attempted again when
its checkpoint guards still match; its previous captures remain retained, and a
recorded failure keeps the run failed even if later attempts succeed. An
interrupted timed journey starts a fresh complete attempt rather than stitching
partial samples together. The command does not resume an expired capacity
collection window.

Production deployment remains an explicit separate command under
[the hosting procedures](CLOUD_SETUP.md). Database pause, cleanup and resume use
[the maintenance runbook](DATABASE.md), not the release coordinator.

If the provider rejects an asset-upload session, preserve the failed run and
inspect the active staging version and data before preparing another attempt.
An unchanged deployment does not pass the failed deployment gate or authorize
skipping it; downstream verification remains unexecuted.

## Assess existing Free-capacity evidence

Free qualification remains a separate workflow. Create
`.private/verification/capacity-plan.json` identifying existing private evidence:

~~~json
{
  "formatVersion": 1,
  "cpu": ".private/verification/existing-native-cpu.json",
  "cohorts": ".private/verification/existing-cohorts.json",
  "accountUsage": ".private/verification/existing-account-usage.json",
  "fixedScripts": ".private/verification/existing-fixed-scripts.json",
  "platformUsage": ".private/verification/existing-platform-usage.json"
}
~~~

~~~text
npm run verify:capacity
~~~

Use `--plan .private/path/to/capacity-plan.json` for another plan. This command
runs the existing native CPU, development-capacity and complete platform-capacity
reporters offline. It saves new reports and `summary.json` under
`.private/verification/capacity/`, with input hashes and an aggregate
`passed`, `pending` or `failed` result. Exit codes are 0, 2 and 1 respectively.

This is an assessment of supplied evidence, not a full Free traffic collector.
It does not run the required workload cohorts, obtain account counters, settle
meters or storage readings, change billing or refresh old observations. Existing
freshness limits, fixed windows, declared reserves, fivefold headroom and missing
evidence rules still apply. A staging release pass does not qualify Free usage;
see [capacity policy](BILLING_V3_FREE_CAPACITY.md) and current release status.
