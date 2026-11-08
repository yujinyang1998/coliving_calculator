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

## Deadlines and cleanup

Hosted API, browser, performance, native capture and release entry points use
`tools/verification/hosted-runtime.js`. A separate supervisor acquires task-scoped
sleep protection before cloud work. Missing or denied protection stops preflight
with no unprotected fallback. Mac uses `caffeinate -i`, Windows holds
`ES_SYSTEM_REQUIRED | ES_CONTINUOUS`, and Linux uses
`systemd-inhibit --what=idle:sleep --mode=block`. Display, screen lock and permanent
settings stay unchanged. A detected host pause invalidates the attempt.

Discovery has a 120-second allowance and reuses existing authentication and
inventory reads. The frozen, versioned workload budget is fixed waits plus three
times estimated variable work and a separate 15-second total cleanup allowance.
Pacing, API quiet waits and collector attachment/flush durations count once.
Release envelopes sum child allowances without tripling them again. Children
cannot exceed the parent's deadline. Fifteen-second heartbeats show progress,
elapsed time and the deadline; progress never extends it.

Full coverage remains the default. No period, warmup, repetition, viewport or
intentional idempotency case is dropped. The API request ceiling is `2P + 13`
for preflight or `2P + 113` for financial mode, up to 100 periods/313 requests.
Unsupported workloads fail before writes. A full release needs room for the two
labelled periods its financial journey creates.

Private `.supervision.json` evidence records the primary failure before cleanup.
Progress includes phase names, counts, budgets and timings, never credentials,
identities or raw household responses. No test attempt is retried automatically.
Cancellation requests cooperative shutdown, then escalates only against owned
processes with matching creation identities, including detached Chromium.
Context/browser close calls each have at most three seconds inside the shared
cleanup allowance. Forced termination or incomplete response evidence fails the
attempt; cleanup errors preserve the primary failure. Progress is finalized
before release completion hashes are recorded.

Custom hosted probes must use `superviseHostedCli`, `freezeHostedWorkload` with a
budget from `hosted-budget.js`, operation checkpoints, `launchHostedBrowser` for
Chromium, `registerHostedProcess` for native children and `hostedCleanup` for
terminal teardown. Do not run unsupervised one-off browser scripts. The
`hosted-http.js` helpers bound complete bodies as well as headers. Local unit
commands retain their normal behavior.

`npm run verify:hosted` runs full read-only account/browser checks without deploys
or financial writes. Add `-- --diagnose` to retain correlated Cloudflare evidence
for the same complete attempt; `--target staging` or `--target production` still
selects that environment, and the default remains both. Diagnostic mode requires
each selected collector to acquire its ephemeral tail, configure its connection,
and observe its own anonymous `/api/v3/session` HTTP401 probe before any journey
starts. Discovery also checks access to persisted Workers Logs, which Cloudflare
labels Workers Observability Write even for dry read-only queries. The existing
Wrangler credential is reused; if it lacks that scope, set
`COLIVING_HOSTED_OBSERVABILITY_TOKEN_FILE` to a private local file containing an
account-scoped token with that permission. The token and file path stay out of
reports. The file must be private on POSIX systems. No permissions are granted by
the verification command. Missing authorization, a failed handshake or an unmatched readiness nonce
stops the attempt. No collector reconnect, journey replay or automatic retry is
permitted. Read-only tail creation/deletion does not deploy or change application
policy.

To isolate collection, run `npm run verify:hosted -- --target production
--diagnose --preflight-only`. This mode requires `--diagnose`, supports the same
target selection, and checks collector attachment, nonce proof and bounded
finalization without signing in or starting account journeys. Its report is a
cloud preflight with account verification explicitly `not-run`; a passing result
does not pass the deployed account checks. Discovery has its own 120-second
allowance, each collector readiness operation remains capped at 42 seconds, and
the shared cleanup allowance remains 15 seconds. Use the normal full diagnostic
command after the isolated collector check passes.

Client diagnostics distinguish Chromium, Playwright APIRequestContext and Node
fetch. Private evidence contains operation/route labels, bounded socket and body
milestones, allowlisted errors, response correlation and runtime/proxy presence
metadata. A Playwright API request resolves after its complete body; a rejected
request alone does not prove that headers never arrived. Never capture raw errors,
headers, proxy URLs, cookies, Firebase query strings, tokens or household bodies.
The summary retains the original failure code and references separate diagnostic
artifacts. Collector finalization is awaited after success, failure or cancellation;
the collectors share one five-second drain inside the existing total 15-second
cleanup allowance. A collection or finalization failure fails the attempt without
replacing an earlier primary failure.

Collector reports also count every received WebSocket frame, byte total, first
and last receipt time, and its registered, unregistered, missing-nonce, native,
unmarked or ignored disposition. These counters contain no raw payloads. A
completed browser response with no native match does not identify where the
native event was lost; absence from a tail alone never proves that the request
did not reach the Worker.

After successful journeys, a missing live match may be reconciled with persisted
native invocation evidence. The coordinator reads only its finalized client
diagnostics, waits at most the remainder of Cloudflare's documented two-minute
log visibility interval, and makes one dry query per missing request. This work
runs before cleanup and is frozen in the workload budget. The original method,
route, response trace and Ray must match a unique gateway marker joined to a
native provider invocation with matching deployment, status and complete timing
metadata. Sampling, contradictory or incomplete records fail acceptance.
Reports preserve live-tail missing counts and explicitly label recovered
`persisted-native` evidence, including whether the provider retained the nonce.
An explicit stream error, sampling warning, disconnection or missed pong still
fails; persisted records cannot clear it. The five-second final drain and
15-second total cleanup allowance are unchanged.

The completed incident-specific historical query helper and its tests have been
retired. Their recorded evidence and source snapshots remain preserved. Routine
diagnostics use the generic persisted-native reconciliation above through
`npm run verify:hosted -- --diagnose`; they do not replay an application request
to obtain missing logs.

Node fetch additionally uses passive Undici diagnostic channels inside hosted
operation scopes. Request-object events distinguish creation, the start of a
header write, local write completion, response headers and body completion.
Connection events retain independent identities and explicitly unknown request
association; only an observed actual socket establishes request/socket linkage.
First tracked socket use remains unknown; reuse requires another observed
request on the same socket. These observations never prove remote acceptance.
Control-plane requests use a fixed Cloudflare alias and normalized tail route,
without account, Worker, session, URL, header or body values.

Cloudflare tail sockets use the provider's normal explicit transport stop only
after the evidence drain completes, every registered request has matching native
invocation evidence, and deletion of the owned tail session is confirmed. Reports
record the coverage counts and shutdown mode. The socket must still close within
three seconds and the total cleanup allowance remains 15 seconds. This verified
provider stop is distinct from fallback termination: missing evidence, a stream
gap, unconfirmed deletion, close timeout, or forced worker/browser termination
still fails the attempt. A failed journey keeps its original failure.

Hosted CLI workers honor explicit HTTP(S) proxy environment settings. On macOS,
when none are provided, they reuse static system HTTP(S) proxy settings for that
run. Node starts with environment proxy support, and Playwright receives the
same proxy for browser and associated API requests. Loopback connections remain
bypassed. Persistent proxy and TLS settings are unchanged; reports retain only
configuration presence and source, never proxy URLs or credentials. An explicit
`NODE_USE_ENV_PROXY=0` disables automatic system-proxy discovery. PAC-only or
SOCKS-only system configurations stop preflight rather than silently using a
different route.

A direct-route comparison also requires explicit HTTP(S)/ALL proxy environment
values to be absent: the opt-out does not disable the tail socket's explicit
proxy agent. Record this as a separate attempt and preserve failures from both
routes. A collector-only pass proves attachment and cleanup for those probes;
it does not establish a full account pass or identify a historical reset's peer.

Removing explicit proxy variables does not bypass an OS VPN or TUN interface.
Verify the actual routing and DNS address class before calling two paths
independent. Keep raw addresses and proxy configuration out of evidence.
`node tools/verification/hosted-tls-check.js --profile default --target all`
provides a supervised, TLS-only comparison against the pinned endpoints without
HTTP requests or credentials. Its `classical` and `compact` profiles are diagnostic
experiments, not changes to the account verifier's TLS policy. Each invocation
freezes one handshake per selected target and stops at its first failure. A
passing profile alone does not establish a cause; preserve the failed controls
and require full account verification after a demonstrated fix.

The `without-hybrid` TLS-only profile removes just the hybrid supported group
for a controlled comparison. It is diagnostic only; short handshake passes did
not establish a reliable fix in the full account run. Account verification
retains its original TLS policy.

For diagnostic budgets, each selected environment adds one readiness probe,
two tail control requests (create/delete), and one persisted-access query,
separate from the inner `2P + 13` API
preflight count. After configuring the socket, each collector waits 12 seconds
for attachment propagation before its single readiness probe. This wait counts
once per target; waiting alone never proves readiness. The five-second drain
counts once. Readiness has a 42-second operation ceiling (the attachment wait plus
the existing 30-second allowance); the ceiling adds no further workload
margin. Discovery retains its 120-second ceiling, and child envelopes are not
tripled again. Full diagnostic budgets also reserve one potential proof query per
planned account request and one shared 120-second maximum visibility wait. Only
missing live matches cause these queries; each is attempted once. These
observations diagnose an attempt; they do not establish a
capacity, latency or release gate pass.

Linux cloud verification must use the candidate branch and
diff and transfer no `.env` or private household files. A VM without logind can
prove strict preflight refusal and supervision, but cannot prove successful
native inhibition. Native Windows validation remains separate from simulated
adapter tests. No CI workflow is added for this hardening work.
