# Continue after the 29 October cleanup deployment

Release state recorded 29 October 2026 (Singapore); workstation setup instructions updated 5 November 2026. Branch: **`codex/checkpoint-v3-cleanup-20261028`**. Cleanup source commit: **`8d49be3422365dcaf47146addbc3d9dcb622e157`**; inspect Git HEAD for later changes.

Read [CLINE.md](../CLINE.md), [release evidence](V3_ONLY_RELEASE.md), [database maintenance](DATABASE.md) and [capacity policy](BILLING_V3_FREE_CAPACITY.md). Do not replay completed deletion, retirement or purge operations.

## Current state

Production is deployed at `ead6fa27-2045-4871-8d4a-31c963ea1249`, saves enabled, revision **3**. V3 staging is `f0d318ec-7aa7-4cd2-a26f-cf7b62125a18`, saves enabled, revision **1039**. Both have the same thirteen current application tables, 47 current schema objects, four current receipts, no legacy tables and zero foreign-key errors. The production raw thirteen-table hash before/after promotion is exactly `a83b127d40d9f31afab9683cea5bb32d26f1f403ee42c3dace1e802379d056fa`; all current records survived the guarded pause, native recovery drill, deployment and resume.

The cleanup removed unused composer/loaders and completed original-staging deletion tooling, preserving current calculations, drafts, routes and imported history. Fresh checks passed 478 application tests/build; staging 388 auth/preflight, 650 financial, 41 historical, 142 browser checks, 740 performance measurements and five complete identical cold deployments. Native staging eligibility passed under the existing approved method: gateway max/P95 9/2 ms, object 795/342 ms, 2,375 current invocations. Failed cold/raw strict/blocked assessment attempts and every timing/source remain intact. Persisted single-invocation native records recovered live-tail gaps; eight canceled gateways retain zero successful coverage. This is not a claim that the original strict staging reports passed.

Production passed 70 authenticated body-validated reads and strict native verification (140 invocations, gateway/object maxima 3/23 ms). The final genuine browser smoke passed 98 checks / 28 API reads in two independent owner contexts at desktop/mobile widths with identical backups and saves enabled. Its first mobile Household selector failure and exact verifier source are retained. No approved production resident credentials were available; genuine resident coverage is staging-only. No identities were provisioned, credentials reset, billing changed or diagnostic report posted publicly.

Current evidence: `.private/current-v3/release-20261029-cleanup-01/`. Start with `release-completion-01.json`, `production-preservation-01.json`, `final-01.json`, `production-ui-prod02.json`, `native-02-assessment.json`, `backfill02-proof.json`, original strict/blocked reports and source catalogues. Exact staging inputs are preserved under `staging-frozen-sources-01/`; verifier source supplements preserve earlier failed-attempt bytes. Cold labels `clean29cold01` (failed) and `clean29cold02` (passed) remain in the existing `release-20261026/capacity-runner-13/` folder. Production tag `cleanup29post01` remains in existing production-check/body-proof folders. Copy the complete current-v3 tree, not just the newest folder.

Original staging Worker/D1/Durable Object retirement and the earlier classified purge remain completed. The local fictional dataset is preserved; do not reset it. Earlier browser-purge coverage bounds and original sources/recovery evidence remain as recorded in the release history. No new purge was performed for this deployment.

## Work remaining and limits

- Complete **Free qualification before 23 November 2026**. It remains deferred/unverified: prior meter discrepancies are 1,332 versus 1,351 and 1,340 versus 1,355, and prior conditional read costs exceed the fivefold budget if representative. Measure the optimized workload/growth and retain unchanged account consumption, reserves, fivefold headroom and 30-day formulas. Do not restart the full study merely to approve this completed paid testing release.
- Future native financial collection must account for the observed live-tail omission. This release used exact persisted native metrics with single-invocation counts and trace/marker/action joins. The connected Cloudflare reader had access; current Wrangler OAuth returned 403 for the query API, while the older connector event view failed schema validation. Do not infer timings or weaken coverage if equivalent read access is unavailable on another PC.
- Keep genuine production resident and physical-device coverage limits explicit. No production financial test writes were created; all synthetic financial testing remained in staging.
- Use the newest transfer catalogue under `.private/current-v3/checkpoints/20261029-release/` and refresh with a new label after changes. Preserve original `c5a8028`/earlier Git history and every frozen attempt, source, native timing and recovery packet. Do not rewrite old failed/pending reports or frozen absolute paths.

Gateway CPU maximum remains 11 ms inclusive, P95 below 5 ms; object limits are unchanged. Keep correctness, auth, browser, performance, recovery and preservation checks for changed artifacts. This deployment did not establish Free eligibility.
## Another computer and credentials

Use Node.js 24 or newer for current setup (the retained harnesses were recorded
with Node.js 24.16.0):

~~~text
git clone -c core.autocrlf=false --branch codex/checkpoint-v3-cleanup-20261028 https://github.com/yujinyang1998/coliving_calculator.git
cd coliving_calculator
npm run setup
~~~

The helper prepares dependencies and matching Chromium, guides Cloudflare and
Google authorization for both existing environments, and retrieves their
Firebase configurations. If discovery is unavailable, import the existing
private Firebase files when prompted. Enter the three existing app-account
logins through hidden password prompts: staging owner, staging resident and
production owner. The helper fills `.env`, preserves unrelated entries and
comments, and validates account roles with read-only application requests.
Rerun it to reuse completed steps or update credentials.

For local checks without installations, login, network requests or file changes,
use `npm run setup -- --check`. Setup does not deploy, change household data,
provision identities, reset passwords or change permissions/billing. A complete
release still needs its reviewed private plan and historical evidence; follow
[release verification](RELEASE_VERIFICATION.md) separately.

Fictional local development needs no hosted credentials. It serves frontend
`127.0.0.1:5173`, API `5184`, and persists in `.wrangler/local-billing-v3`.
Preserve that dataset across transfer. `npm run dev:reset` deliberately resets only
that fictional dataset; stop the server first and do not run it for continuation.
Use `npm run dev` after installing dependencies as described in the
[local development quickstart](../README.md#local-development); cloud setup is
optional for that workflow.

For retained release work, securely transfer `.private/deploy-configs/`,
`.private/current-v3/` and the exact external evidence referenced by frozen
catalogues. Existing `.env` and `.private/firebase/` files can also be transferred
securely for reuse by setup; they are not required to be copied when starting
with known account logins and authorized Firebase discovery. Retain original
workbooks and active configuration.
Use `.private/current-v3/checkpoints/20261029-release/README.md` and its newest
catalogue. The older `20261028` manifest predates the completed release. All 183
original source references are preserved, with the original UI verifier in
`preserved-sources/checkpoint-ed2610d-supplement-01/`. Never publish private data
or credentials to GitHub.

For compatibility, setup writes the six existing hosted credential keys:

~~~text
COLIVING_STAGING_OWNER_EMAIL
COLIVING_STAGING_OWNER_PASSWORD
COLIVING_STAGING_RESIDENT_EMAIL
COLIVING_STAGING_RESIDENT_PASSWORD
COLIVING_PRODUCTION_OWNER_EMAIL
COLIVING_PRODUCTION_OWNER_PASSWORD
~~~

Obtain the account logins through a secure copy of the existing private `.env` or
the owner's password manager. Firebase cannot reveal existing passwords; ask the
owner if one is missing. Setup does not rotate passwords or provision replacement
identities. Active Firebase client configuration remains in
`.private/firebase/firebase-staging.json` and `firebase-production.json`;
preserve both projects and matching configuration.

Wrangler authorization is machine-local; setup guides login and verifies the
actual pinned account and targets. Existing gcloud credentials do not authorize
the staging Firebase project; discovery requires an authorized Google account,
or use the private-file import fallback. Do not change IAM implicitly. Frozen evidence uses absolute paths
rooted at `C:\Users\lshar\OneDrive\桌面\coliving_calculator`: preserve that path
or use a verified read-only mapping. Never rewrite frozen paths/hashes to relocate it.
