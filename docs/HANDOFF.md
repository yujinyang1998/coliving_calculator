# Continue the v3-only cleanup

Updated 28 October 2026 (Singapore). Branch: `codex/checkpoint-v3-cleanup-20261028`.
The prior pushed checkpoint is `ed2610d`; consult Git HEAD for the current implementation.
This document is continuation guidance, not production release approval.

Read [CLINE.md](../CLINE.md), [release status](V3_ONLY_RELEASE.md),
[database maintenance](DATABASE.md) and [capacity policy](BILLING_V3_FREE_CAPACITY.md).
The release record owns current progress and final environment inventory.

## Current decisions

- Production is a testing environment. The owner approved a release on the
  current paid plan after financial, authentication, browser, performance,
  recovery and exact data-preservation checks.
- Optimize large-history reads before cutover. Preserve the 64-entry / 16 MiB
  cache bounds, fresh authorization and every current v3 record and feature.
- Free qualification is a separate follow-up before paid access ends on
  **23 November 2026**. Existing quotas, consumed use, reserves, fivefold
  headroom and 30-day growth formulas remain unchanged. Never report Paid as Free.
- Gateway CPU maximum is **11 ms inclusive**, P95 stays below 5 ms; object
  target and hard limits remain unchanged. A changed artifact needs fresh coverage.
- Completed corrected cohorts can establish request errors, while all failed
  attempts and every observed timing remain retained. Missing proof is not inferred.
- Preserve every original study source/result/timing. Keep the diagnostic report
  local. No new billing change, public post or old-model rollback is authorized.

## Work in progress

The approved implementation narrows read-only startup scopes, shares compact
notification status lookups, removes unused startup settlement reads, consolidates
remote captures onto ordered rowsets, removes proven dead files and corrects the
collector's sequential meter/storage scheduling. Projected records must never
enter financial writes. Final integrated tests and hosted verification remain
required; do not treat the prior artifact's results as coverage for these changes.

The local reproduction identified aggregate cache eviction: several individually
valid large entries exceed the shared budget when combined. Inert synthetic
settlement evidence reproduced repeated reads without changing any response.
This does not explain Cloudflare's separate Worker-count discrepancy.

## Last completed hosted checkpoint

Staging was revision **939**, deployment
`6e284e26-4830-41cd-995d-c2aeb31095be`, state SHA-256
`23f7bed0073832029a80e9ce850d7479ba539ad6fc47c43eaba536050a4cf52d`.
Reinspect before relying on it. Production was unchanged by the cleanup with
saves enabled; no cleanup cutover, original-staging retirement or actual purge
had occurred at that checkpoint.

Study 13 completed all four workloads. The two full cohorts remain pending for
meter/storage evidence; both manual cohorts passed. The original assessment
`root-release-assessment-13-02/actual-02-separate-assessment.json` remains blocked
under its original policy, while native CPU/request-error evidence qualified
under the approved method. Preserve it unchanged. Free qualification remains
unverified under the newly approved separate follow-up.

Raw D1 readings also imply the prior development forecast would exceed its
fivefold Free read budget if accepted as representative. That conditional
calculation is not a completed capacity assessment. Fixing collection alone
must not be presented as Free eligibility.

The exact durable prior state is saved privately at
`.private/current-v3/checkpoints/20261028-study13/continuation-state.json`.
Revision-755 current-only capture/restoration evidence is under
`.private/current-v3/release-20261026/staging-recovery-755-02/`; it predates
later synthetic writes and cannot substitute for a fresh production capture.
All prior runners are closed. Never blindly replay an interrupted command.

## Remaining release sequence

1. Finish the read optimization, tooling repair and dead-code cleanup. Run
   integrated local checks and freeze the final source/build identity.
2. Verify fresh staging financial/history, authentication, browser and native
   performance coverage on that artifact. Record testing-release eligibility
   separately from deferred Free qualification.
3. Inspect production, capture current v3, adopt the verified baseline and pause
   saves at the reviewed revision. Capture all thirteen tables and prove exact
   restoration into empty isolated native D1.
4. Deploy the verified compatible build, check authenticated reads, remove exactly
   the 34 legacy tables/obsolete receipts transactionally, prove current data and
   schema unchanged with correct receipts and no FK errors, then resume saves.
5. Verify exclusive ownership and retire original staging's Worker/DO/D1. Apply
   the reviewed exact-file/browser purge and publish final inventory/evidence.

Use `npm run deploy:v3:production`, which injects the matching private Firebase
configuration. Finish staging asset capture before the production build replaces
shared build output. If a production step fails, stop destructive follow-up;
resume only after compatibility and fresh recovery guards pass.

## Another computer and credentials

Use Node.js 24.16.0 for the retained harnesses (the app permits Node >=24):

~~~text
git clone -c core.autocrlf=false --branch codex/checkpoint-v3-cleanup-20261028 https://github.com/yujinyang1998/coliving_calculator.git
cd coliving_calculator
npm ci
npm ci --prefix apps/client
npm test
npm run build:web
npm run dev
~~~

Fictional local development needs no hosted credentials. It serves frontend
`127.0.0.1:5173`, API port `5184`, and persists in
`.wrangler/local-billing-v3`. Stop it before intentional `npm run dev:reset`.
Preserve the existing local dataset when transferring it.

Securely transfer the ignored root `.env`, active `.private/firebase/` and
`.private/deploy-configs/`, `.private/current-v3/`, and exact external evidence
referenced by frozen catalogues. The earlier transfer manifest under
`.private/current-v3/checkpoints/20261028/` needs refreshing for new outputs.
Never publish private data or credentials to GitHub.

Required credential keys are `COLIVING_STAGING_OWNER_EMAIL/PASSWORD`,
`COLIVING_STAGING_RESIDENT_EMAIL/PASSWORD`, and
`COLIVING_PRODUCTION_OWNER_EMAIL/PASSWORD` (each slash denotes two keys).
Copy values securely from the existing private `.env` or user password manager.
Firebase cannot reveal existing passwords; ask the owner if missing rather than
implicitly provisioning identities or rotating credentials.

Wrangler authorization is machine-local: sign in and verify the actual pinned
account/targets. Existing gcloud credentials do not authorize the staging Firebase
project; do not silently change IAM. Frozen evidence includes absolute paths rooted
at `C:\Users\lshar\OneDrive\桌面\coliving_calculator`: preserve that path or
use a verified read-only mapping. Never rewrite frozen paths/hashes for relocation.
