# Cross-computer handoff — 28 October 2026 (Singapore)

This is a work-in-progress checkpoint for `codex/checkpoint-v3-cleanup-20261028`.
The public implementation checkpoint is `cd98bb9`; later documentation commits
record validation progress separately.
It is not production release approval. Read [CLINE.md](../CLINE.md),
[release status](V3_ONLY_RELEASE.md), [database maintenance](DATABASE.md) and
[capacity policy](BILLING_V3_FREE_CAPACITY.md) before continuing.

## Resumed implementation update

On 28 October, the resumed staging recovery captured the genuine owner backup
and all thirteen current tables at revision 755, with the exact state hash in
the table below. Restoration into empty isolated native D1 passed, preserving
raw values, ordering, identities and snapshots. No hosted records were changed.

The maintenance tool now captures ordered rowsets instead of one oversized
household JSON value. Its atomic guard compares each complete ordered scalar
row once, preserving raw JSON text and nulls. The integrated data/schema/receipt
guard passed on hosted staging with zero writes. Cleanup still uses 40 of the
unchanged 50-statement budget. Fresh `npm test` passed **441/441**.

The merge input cap is now 64; every original per-file, event, provenance and
CPU limit remains unchanged. Frozen study 13 retains 22 prior current-artifact
captures with zero new MAIN coverage and six earlier-artifact captures separately.
Its 115 frozen files passed 123 root integration checks. Exact staging backup
GETs use the declared native HTTPS streaming client. Other exact staging
`/api/v3/*` requests delegate original
Node fetch with copied `Connection: close` headers. Original deadlines, body
limits, authentication, browser networking and application code remain unchanged.
These test-client choices establish no transport cause or release waiver.

Study 12 then froze 114 verification files, passed all 740 browser measurements
and reached 337 passing financial assertions across 117 requests. Its next
Balances GET failed with `ECONNRESET` before HTTP headers, after 171 ms. It
attempted no application saves; settled metering confirms zero D1 writes.
All three collectors closed and all pinned files remained unchanged. The
original study stays failed; later cohorts did not run. Its closure is
`study-12-closure-root-01.json`. This failure used ordinary Node fetch; the
separate native HTTPS backup reads completed. Connection reuse and the reset's
cause remain unproven.

Study 13 and its separately frozen `capacity-continuation-13-01/` completed all
four workloads. The continuation closed at 09:42:10.571 UTC without collector
errors; all nine rest captures closed. Original cohort results are:

| Cohort | Completed operations | Original cohort status |
| --- | --- | --- |
| `full131` | 740 browser measurements; 602 financial assertions / 48 commits; 41 historical assertions / two commits; 45 reads; five cold uploads | Pending |
| `full132` | 740 browser measurements; 614 financial assertions / 223 requests / 48 commits; 41 historical assertions / two commits; 45 reads; five cold uploads | Pending |
| `paced131` | 100 navigations; 40 successful commands plus two setup commits; planned retry/conflict checks; meter and storage checks | Passed |
| `burst131` | 100 navigations; 40 successful commands plus two setup commits; planned retry/conflict checks; meter and storage checks | Passed |

The full-cohort blockers remain: Worker meters report 1,332 versus 1,351 observed
application requests for `full131`, and 1,340 versus 1,355 for `full132`.
The original reports also lack their required timely stable D1 observations.
Two supplemental `full132` observations inside its original 09:02–09:17 UTC
window report 14,495,744 bytes, 127.197 seconds apart. Their separate root proof
is in `root-study13-supplemental-inventory-01/`; no strict report, count or
deadline was rewritten, and neither pending cohort is waived.

The actual offline assessment at 10:16:27.624 UTC is in
`root-release-assessment-13-02/actual-02-separate-assessment.json`. Native CPU
and request-error evidence is eligible under the approved method: all seven
current canceled gateways have exact complete body/preservation proof and zero
successful coverage credit. Current gateway/object samples number 2,618/2,575,
with maximum/P95 CPU of 9/2 ms and 786/354 ms, and no unavailable timings. The
six earlier-artifact sources separately satisfy numeric limits. Overall release
status remains **blocked** solely by the two full cohorts' incomplete cost,
meter and storage-growth evidence. Original strict outputs remain unchanged.

The new private `release-assessment-13-02/` corrects only manual-report
environment reading; the original `13-01` core and blocked assessment remain
retained. All 37 core/wrapper offline checks passed again. The final inventory
contains 47 raw captures, including 22 retained captures, and ten new identical
cold-upload versions; all 115 frozen files and application/build pins still match.

Fresh whole-account collection at 09:45:14.816 UTC passed, including consumed
test traffic: upper observed use is 4,423 Worker requests and 1,198,090 D1 rows
read; the complete inventory has three databases totaling 19,869,696 bytes.
Fresh complete Firebase filters, counters, quotas and Spark plan, plus the actual
Workers Paid plan, were verified with no actual-plan blockers. Observed MAU 2
is kept separate from the conservative UTC-month request bound of 28,201; the
UTC-day active-user bound is 4. These observations do not establish the still
unverified Free forecast while full-cohort cost and growth evidence is incomplete.

Recovery evidence is under `staging-recovery-755-02/`; preparation evidence is
under `root-study12-preparation-01/` and `root-study13-preparation-01/`, inside
the private release directory. The revision-755 recovery proof precedes study
13's synthetic writes; it is not a capture of the later staging state.
Production is unchanged with saves enabled. All four release stages remain open.

## Resume on another computer

Use Node.js 24.16.0 to reproduce the existing private harness environment
(the package permits Node 24 or newer; observed built-in Undici was 7.25.0).

~~~text
git clone -c core.autocrlf=false --branch codex/checkpoint-v3-cleanup-20261028 https://github.com/yujinyang1998/coliving_calculator.git
cd coliving_calculator
npm ci
npm ci --prefix apps/client
npm test
npm run build:web
npm run dev
~~~

The clone setting preserves the exact source bytes used by the private release
hashes. Keep existing line endings when comparing this checkpoint with its pins.
Private frozen catalogues also contain the original absolute workspace path,
`C:\Users\lshar\OneDrive\桌面\coliving_calculator`. Preserve that path or use
a separately verified read-only path mapping. Never edit frozen manifests or
their hashes to accommodate another computer.

Local development serves the fictional frontend at `127.0.0.1:5173` and API at
port `5184`, using the real v3 API, repository, workflow and D1 schema. It needs
no hosted credentials. `npm run dev:web` is equivalent. Local data persists in
`.wrangler/local-billing-v3`; preserve the existing dataset if copying it.
Stop the server before `npm run dev:reset`, which resets only that fictional data.

Hosted continuation also needs private files that are deliberately absent from
GitHub. Securely access the existing OneDrive workspace or transfer these
separately, preserving their relative paths:

- Root `.env` with the already approved hosted identities; never commit it.
- `.private/firebase/` and `.private/deploy-configs/` for active target configuration.
- `.private/current-v3/` for current backups, retained evidence, private runners,
  release decisions and the classified purge tooling.
- The retained capacity declaration
  `.private/development-capacity-20261026-01/local-input-b6742f10-2f1-platform-input.json`.
- Any other exact evidence files referenced by the retained catalogues. Original
  source workbooks stay private; ordinary local development does not need them.

A checkpoint private transfer inventory is saved at
`.private/current-v3/checkpoints/20261028/private-transfer-manifest.json`.
It lists evidence/configuration paths without packaging their contents; refresh
the inventory before transferring later study and continuation outputs.

Provider CLI authentication is machine-local. Sign in on the new computer as
needed, then verify the actual account and target before hosted operations.
Do not invent missing private evidence or replace missing observations with zero.

## Approved outcome and completed implementation

Make v3 the sole implementation, combined with the pending startup/loading work.
Preserve every current v3 record and feature: imported history, attendance,
reconciliation, identity aliases, source evidence, immutable snapshots and
payment history. Keep Git history and the `bv3_` physical table names.

- Worker routes directly to v3. Legacy APIs/repositories/UI, Access paths,
  IndexedDB preview recovery and Weixin tooling are removed from active graphs.
- Shared calculation, fingerprint and invoice-preset functions preserve the
  existing formulas and outputs. Historical `kind: "legacy"` is a valid current
  v3 record type and must remain.
- Fictional persistent local development, development-only account selection,
  hosted-build exclusion, labels and exact reset tooling are implemented.
- Current backup/capture, guarded baseline adoption, forward cleanup, isolated
  native D1 recovery, original-staging retirement and selective purge tools exist.
- The schema has 13 application tables, 24 indexes and 10 triggers: 47 application
  schema objects. Platform tables and `d1_migrations` are additional bookkeeping.
- Existing v3 staging adopted the three verified baseline receipts and the
  cleanup migration without changing current records. It had no legacy tables.
- A fresh `npm test` at this checkpoint passed all 441 tests. Web build and
  staging deployment checks passed earlier for the pinned application source.
  These checks do not complete the pending hosted release gates.

The startup cache stores only bounded raw startup rows: 64 entries / 16 MiB
estimated retained strings per D1 binding. Every request still freshly checks
primary identity, membership, revision and pause state. Commands and backups
bypass the cache. Local native D1 evidence showed 86→6 rows for an 80-period read.

## Last observed hosted state

Reinspect live state before relying on these observations:

| Item | Last observed value |
| --- | --- |
| V3 staging Worker | `coliving-calculator-v3-staging` |
| Study-13 initial pinned deployment | `a5cfa37a-29e8-461c-8b7d-64d5c71f9511`; subsequent identical cold uploads change the active version |
| Application source SHA-256 | `0f2e472b39bbe428f95a5c66c80b430a28ad052e71b1d4d3b0fa2870fb4455e4` |
| Native script etag | `e87ac6ef147a27e0a2f712d821b293446df52427dc58a26efe9aa59ac151a9f3` |
| Runtime/binding SHA-256 | `4fee26671381c0771b390bd3d2d5c6c564727191314d65123bb645667c9b02eb` |
| Final study-13 revision/version | `939`; `6e284e26-4830-41cd-995d-c2aeb31095be`; full cohorts pending, manual cohorts passed |
| Revision-939 completed-workload state SHA-256 | `23f7bed0073832029a80e9ce850d7479ba539ad6fc47c43eaba536050a4cf52d` |
| Revision-755 recovery baseline state SHA-256 | `aaed0f59fe2e32bb1f24eb750a69682053979b22600531d2ba994188248c7a8b` |
| Revision-755 compact owner backup size | `11,671,765` bytes |
| Production | Unchanged by this cleanup; saves enabled; no baseline adoption, pause, deployment or legacy removal |
| Original staging / private and browser purge | Still present; no real purge performed |

Production still has its 13 current tables plus 33 legacy application/provenance
tables and `schema_metadata`: 34 legacy tables to remove. Keep both active
Firebase projects. Retire only the original `coliving-calculator-staging` Worker,
its exclusively owned Durable Object namespace and its D1 database, after the
production cutover succeeds.

The saved genuine revision-755 owner backup is under
`.private/current-v3/release-20261026/backup-encoding-comparison-01/baseline755-owner-backup-02.json`.
Its file SHA-256 is
`1fdc48256d185b7d0dc87cab9cad56561359baabbe24a00d86ff539a321e8dda`.
It is not a fresh paused-production recovery capture.

## Retained evidence and remaining blockers

Private evidence is under `.private/current-v3/release-20261026/`.
Study 11 passed 740 browser measurements and 426 financial checks, then failed
while reading an owner backup at the unchanged 15-second deadline. Its 21
confirmed synthetic staging commands advanced revision 734→755. No uncertain
write or command replay occurred. The second full and both manual cohorts did
not run. All five collectors closed. Its 103 frozen files and 70 application
files were unchanged at closure (`study-11-closure-root-01.json`).

Short backup comparisons, including another Internet connection, default versus
identity encoding and two freshly resolved IPv4 destinations, completed exact
state checks with zero writes. One earlier comparison captured an actual early
connection reset. None establishes the cause or supplies release coverage.
Transport experiments are closed at the user's direction to avoid spending too
long on this issue; no broader release waiver was granted.

A Cloudflare incident overlapped the final study-11 failure and was resolved at
15:12 UTC on 27 October (23:12 Singapore). Applicability to this computer is
unproven, and earlier failures predate that incident. The stored public incident
record is `backup-observability-01/public-cloudflare-incident-01.json`.

The failed earlier recovery remains at
`staging-recovery-755-01/native-capture01.json`, with every observed timing and
zero D1 writes retained. The later `staging-recovery-755-02/` capture and isolated
native D1 restore succeeded; neither erases the failed attempt.

Frozen study 12 and its failed reports remain in `capacity-runner-12/`.
Frozen study 13 and all four closed original cohort reports remain in
`capacity-runner-13/`; the continuation closure is in
`capacity-continuation-13-01/`. The original `root-release-assessment-13-01/`
blocked result and strict outputs are retained alongside the separate `13-02`
result. Fresh provider inputs are in `final-provider-evidence-13-01/` and
`root-firebase-observation-13-01/`. All pending cost/meter/growth conditions
continue to block production; no interrupted controller or command is replayed.

## Decisions that still bind continuation

- Gateway maximum CPU may be **11 ms inclusive** for the unchanged release.
  Gateway P95 stays below 5 ms, object CPU below 1,000 ms, and all other limits stay.
- Completed corrected cohorts may determine request errors while every failed
  attempt and every observed CPU timing remains retained and checked. Missing
  status/timing/body evidence is never inferred.
- Keep all Free numerical quotas, actual account consumption, reserves, fivefold
  headroom and 30-day storage growth formulas; never subtract consumed test traffic.
- Workers Paid is temporary development/testing headroom, canceled effective
  23 November 2026. Normal production must fit Free thereafter. Record the actual
  Paid plan truthfully; the fresh actual-plan assessment has no blockers, while
  the incomplete capacity evidence still blocks the release.
- Keep the provider/community diagnostic report local. No public support message
  was authorized. No new timeout, privacy, preservation or backup/restore waiver exists.
- Keep prior artifacts separate. In particular, earlier `6add` and current `E87`
  provider etags remain distinct despite identical exported module bytes. Prior
  successes provide no coverage for a changed artifact.

## Four remaining release stages

1. Resolve staging's incomplete full-cohort meter and storage-growth evidence
   under the unchanged Free-capacity requirements. Both full workloads and both
   manual workflows passed operations; native and actual-plan assessments have
   no remaining blockers. Retain both original pending full-cohort reports and
   every strict output. Complete acceptable cost/growth evidence and its exact
   input-bound assessment before any production work.
2. Capture production's 13 current tables, adopt only the exactly verified
   baseline, pause saves with the household revision guard, recapture all raw
   values/ordinals/identities/snapshots and prove restoration into empty local D1.
3. Deploy the verified build, check authenticated reads, transactionally remove
   exactly the 34 legacy tables and obsolete receipts, prove identical paused
   current data/schema, current receipts and zero foreign-key errors, then resume.
4. Retire original staging, apply the classified private-file and exact reachable-
   browser purge, and publish the final actual environment/table inventory.

Use [DATABASE.md](DATABASE.md) for the guarded commands and fresh-proof limits.
Use `npm run deploy:v3:production`, which injects the matching private Firebase
configuration; a direct upload of the public template omits required bindings.
Finish staging asset/evidence capture before a production build overwrites the
shared build output. Never blindly resume old controllers or replay interrupted
commands. Reinspect actual state and create new evidence/output names.

The prepared purge manifest is
`.private/current-v3/purge/manifest-required-evidence-01.json`: 7,691 eligible
files / 456,491,220 bytes, 189 preserved files and 24 eligible links; dry-run only.
Its copied executor requires that explicit new manifest path. A fresh production
and retirement proof gate is still required before real Apply. Preserve original
workbooks, active credentials, current v3 recovery and required release evidence.

If any production step fails, stop destructive follow-up work. Resume saves only
after proving compatible deployed v3 code/database state and fresh recovery guards.
Never restore an old-model application over current v3 data or create a legacy archive.
