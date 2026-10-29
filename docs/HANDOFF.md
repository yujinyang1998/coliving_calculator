# Continue after the v3-only production release

Updated 29 October 2026 (Singapore). Branch: **`codex/checkpoint-v3-cleanup-20261028`**.
The latest pushed application checkpoint before the release documentation is `8ebf328`; inspect Git HEAD for later commits.

Read [CLINE.md](../CLINE.md), [release status and inventory](V3_ONLY_RELEASE.md),
[database maintenance](DATABASE.md) and [capacity policy](BILLING_V3_FREE_CAPACITY.md).
The release record owns current evidence and the historical study timeline.

## Current state

The optimized v3 application is live in production at version
`c997bb3e-5bc4-4015-a674-53967220d73e`. Saves are enabled at household revision
**2**. All **34 legacy tables** and obsolete receipts were removed transactionally;
the thirteen current application tables match the initial unpaused capture exactly,
47 current schema objects are unchanged, four current receipts remain and FK errors
are zero. Native isolated D1 restoration and the guarded pause/resume sequence passed.
A contingency resume during evidence review was followed by fresh capture/drill and
re-pause; no old-model application or data rollback occurred.

Fresh verification passed 490 application tests and build; staging passed
376 preflight/authentication, 638 financial, 41 historical and 142 browser checks,
740 performance measurements and five identical cold deployments. Strict staging
CPU passed: gateway max/P95 9/2 ms; object 755/391 ms. Production's post-cleanup
seventy authenticated reads, seventy strict body proofs and strict native checks
passed. Earlier production strict failures remain failed; a separate exact
completed-body assessment applies the existing user-approved method with zero
successful coverage credit for the recorded canceled gateway.

Original staging's Worker, exclusively owned Durable Object namespace and D1 were
confirmed removed. V3 staging and both Firebase projects remain. The exact-file
purge removed 7,691 files / 456,491,220 bytes, 24 links and 976 empty directories,
with zero skips; protected and unlisted files remain. The fresh account inventory
has two Workers, two D1 databases and two Durable Object namespaces. Local browser
cleanup removed the two legacy databases and preserved current v3 storage. Visible
inspection found no retired storage names at production, v3 staging or retired
staging in the reachable in-app profile. Hosted session checks cover the inspected
tab; suspended/closed sessions, other profiles/devices and hostname aliases remain
outside demonstrated coverage. Do not claim a global purge.

Current private evidence: `.private/current-v3/release-20261028-testing-01/`.
Start with `production-final-closure-01.json`, `testing-native-01-assessment.json`,
`production-pre02-completed-body-assessment-01.json`, original strict reports,
retirement `after.json`, `final-environment-inventory-02.json`,
`local-final-inventory-01.json`, `browser-cleanup-coverage-final-01.json` and
`private-purge-apply-02.json`. Preserve every original
attempt, source, timing, recovery packet and its exact hashes. Reinspect live state
before relying on a historical deployment or replaying any command.

## Work remaining

- The post-release source cleanup is local and not deployed: unused composer/loaders and completed original-staging deletion tooling were removed, with 478 application tests and the web build passing. See the [release record](V3_ONLY_RELEASE.md#post-release-source-cleanup-29-october-local). Inspect the working diff before continuing; retain `c5a8028` and prior evidence for exact deployed-source provenance.
- Complete **Free qualification before 23 November 2026**. This paid testing
  release does not establish Free eligibility. The prior Worker-meter discrepancies
  remain 1,332 versus 1,351 and 1,340 versus 1,355; conditional prior D1 costs exceed
  the fivefold Free read budget if representative. The storage scheduling fix
  applies to future collection only. Measure the optimized representative workload,
  resolve or retain attribution findings, collect timely stable storage and apply
  unchanged account use/reserves, fivefold headroom and 30-day growth formulas.
- Use the new private transfer catalogue under
  `.private/current-v3/checkpoints/20261029-release/`; refresh it after new work.
  Copy entire listed folders to include evidence created after a catalogue's
  timestamp. Do not restart the complete Free study solely to approve this
  completed paid release, or rerun completed deletion/retirement/purge operations.

Production is a testing environment on the current paid plan. Gateway CPU maximum
is 11 ms inclusive and P95 remains below 5 ms; object limits are unchanged. Keep
financial, authentication, browser, performance, recovery and data-preservation
checks. A changed artifact needs fresh evidence. Never relabel Paid as Free,
rewrite original failed/pending reports, post the local diagnostic report publicly,
change billing or reset/provision identities implicitly.

## Another computer and credentials

Use Node.js 24.16.0 for retained harnesses (the app permits Node >=24):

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
`127.0.0.1:5173`, API `5184`, and persists in `.wrangler/local-billing-v3`.
Preserve that dataset across transfer. `npm run dev:reset` deliberately resets only
that fictional dataset; stop the server first and do not run it for continuation.

Securely transfer the ignored root `.env`, active `.private/firebase/`,
`.private/deploy-configs/`, `.private/current-v3/` and exact external evidence
referenced by frozen catalogues. Retain original workbooks and active configuration.
Use `.private/current-v3/checkpoints/20261029-release/README.md` and its newest
catalogue. The older `20261028` manifest predates the completed release. All 183
original source references are preserved, with the original UI verifier in
`preserved-sources/checkpoint-ed2610d-supplement-01/`. Never publish private data
or credentials to GitHub.

The six existing hosted credential keys are:

~~~text
COLIVING_STAGING_OWNER_EMAIL
COLIVING_STAGING_OWNER_PASSWORD
COLIVING_STAGING_RESIDENT_EMAIL
COLIVING_STAGING_RESIDENT_PASSWORD
COLIVING_PRODUCTION_OWNER_EMAIL
COLIVING_PRODUCTION_OWNER_PASSWORD
~~~

Obtain their values through a secure copy of the existing private `.env` or the
owner's password manager. Firebase cannot reveal existing passwords; ask the owner
if a value is missing. Do not rotate passwords or provision replacement identities.
Active Firebase client configuration is in `.private/firebase/firebase-staging.json`
and `firebase-production.json`; preserve both projects and matching configuration.

Wrangler authorization is machine-local: sign in and verify the actual pinned
account and targets. Existing gcloud credentials do not authorize the staging
Firebase project; do not change IAM implicitly. Frozen evidence uses absolute paths
rooted at `C:\Users\lshar\OneDrive\桌面\coliving_calculator`: preserve that path
or use a verified read-only mapping. Never rewrite frozen paths/hashes to relocate it.
