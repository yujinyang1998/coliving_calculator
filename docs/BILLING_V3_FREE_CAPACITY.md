# Billing v3 supplementary Free-plan acceptance

This offline check supplements the existing request/D1 row forecast. It does not
contact a cloud service, collect credentials, deploy, import, reset or change a
plan. Missing measurements produce **pending**, not a zero-usage assumption.
Keep actual execution results in [the verification record](BILLING_V3_VERIFICATION.md).

```text
node tools/verification/free-platform-capacity.js .private/native-cpu.json .private/request-capacity-report.json .private/platform-usage.json
```

Exit codes are 0 passed, 2 pending and 1 failed. The second input must be the
JSON report from `free-capacity.js`, produced from the exact first input; its
CPU-source hash is checked. Both prior CPU and request-capacity gates must pass.
The command prints only fixed labels, numbers, statuses and evidence hashes.
It never prints extra input fields or underlying household records.

## Calculation and scope

The model retains 1,000 page loads and 100 saves/day: at least **4,500 API calls**
and therefore 4,500 Firebase account lookups, or **22,500 lookups at fivefold load**.
It does not divide the daily average by minutes to claim a safe burst rate.

For each resource it reserves all current observed use, plus explicitly reserved
future use from other activity, before checking five times the modeled app cost:

```text
observed use + future other-use reserve + 5 × app forecast <= effective limit
```

Observed use includes this app's activity already consumed. No test traffic is
silently subtracted, so some double-counting is intentional. Other-use reserves
must cover the rest of the relevant day or peak minute and all other projects
sharing the allowance. Existing production, earlier staging and retained databases
remain included. The result is a bounded forecast, not a guarantee against unknown
future use, abuse traffic or provider outages.

Object duration uses the maximum captured native object wall time for every
forecast API request, multiplied by **0.128 GB**. This includes Firebase/D1 I/O
and overcounts overlapping requests conservatively. It does not substitute CPU,
apply an invented per-request rounding increment, or infer zero idle billing.
Passing requires a code/lifecycle review establishing that no work remains which
prevents hibernation. Cloudflare documents 13,000 GB-s/day on Free, 128MB per
object, unbilled eligible idle time, and nonzero empty SQLite storage.
[Official duration/storage rules](https://developers.cloudflare.com/durable-objects/platform/pricing/),
[hibernation conditions](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/).

Storage forecasts add planned new storage plus reviewed daily growth over an
explicit horizon. Current bytes are reserved first; fivefold headroom applies to
that additional growth. Include tables, indexes, snapshots, history, receipts,
retained databases and planned deployment copies. Unknown growth remains pending.
D1 and SQLite-backed Objects each have separate 5GB account storage allowances.
**Each individual D1 database on Free also has a 500MB limit.** A passing account
total cannot replace that check. The verifier conservatively uses decimal
500,000,000 bytes for each database and 5,000,000,000 bytes for the account.
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/),
[D1 database limits](https://developers.cloudflare.com/d1/platform/limits/),
[Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).

## Exact measurements to supply

`platform-usage.json` must have `formatVersion: 1` and `observedAt`, an ISO UTC
timestamp from today, no later than the check. It contains these objects:

| Object | Required fields and evidence |
| --- | --- |
| `plans` | `workersFree: true`, `firebaseSpark: true`, and `firebaseIdentityPlatform` as observed true/false or explicit `"unknown-conservative"`; observe current account/project plans |
| `scope` | `cloudflareAccountComplete`, `firebaseProjectMatchesDeployment`, `projectQuotasReviewed`, `otherUsageReviewed`, `passwordProviderOnly`, `hibernationEligible`, `noObjectStorageCalls`; each must be true after review. `firebaseEmailFlowReviewed: true` is additionally required when using the shared email observation below |
| `workload` | Nonnegative integer `peakApiRequestsPerMinute`, `peakAdditionalIdentityQueriesPerMinute`, `peakTokenExchangesPerMinute`, `dailyResetEmails`, `dailyVerificationEmails`; these are declared burst/workload bounds, not inferred from a quiet dashboard |
| `storageGrowth` | `reviewed: true`, positive integer `horizonDays`, integer `d1BytesPerDay`, `objectBytesPerDay`, `plannedD1Bytes`, `plannedObjectBytes`, and explicit `d1Databases` allocations below; use measured representative growth or documented conservative upper bounds |
| `d1DatabaseInventory` | `observedAt`, `measurement: "complete-inventory"`, `completeAccount: true`, and `databases: [{ id, usedBytes }]`; enumerate every measured D1 database, including retained production/staging copies |
| `resources` | One observation per resource in the table below, using the record shape below |

### Per-database storage allocation

The database inventory timestamp must be from today in UTC, no later than the
overall observation or check. `usedBytes` must come from a complete current
inventory; do not substitute the number of financial rows or JSON payload size.
Keep database IDs in the private input. Reports refer to inventory positions and
do not print IDs or names.

Supply one `storageGrowth.d1Databases` entry for **each** measured database:

```text
{ id, plannedBytes, bytesPerDay, otherReserved }
```

All three quantities are explicit nonnegative integers. `plannedBytes` covers
additional known copies/tables/indexes before growth, such as adding the v3 copy
alongside retained production tables. `bytesPerDay` covers the declared app save
mix in that database. `otherReserved` covers other future activity over the same
horizon, including activity in retained staging. Zero is accepted only as an
explicit reviewed declaration; an omitted/null field remains pending. No database
may be silently omitted, duplicated, or invented to distribute growth across
nonexistent capacity.

The allocations must reconcile exactly:

| Sum over databases | Must equal |
| --- | --- |
| `usedBytes` | `resources` row `d1StorageBytes.used` |
| `plannedBytes` | `storageGrowth.plannedD1Bytes` |
| `bytesPerDay` | `storageGrowth.d1BytesPerDay` |
| `otherReserved` | `resources` row `d1StorageBytes.otherReserved` |

Each database must satisfy:

```text
usedBytes + otherReserved + 5 × (plannedBytes + bytesPerDay × horizonDays) <= 500,000,000
```

The existing account check applies the same formula to the summed budgets with
the 5GB limit. These are two independent constraints on the same bytes; database
forecasts are not added again to the account forecast. If production and staging
will each receive the full declared workload, explicitly allocate its growth to
both databases and double the account growth accordingly. A retained database
still requires an explicit future-use reserve. Missing observations produce
pending; known limit violations fail even when another required forecast is absent.

### Measured growth and the current bounded assumption

An offline replay of 53 saved hosted commands at revisions 44–98 through the
workflow/repository SQL and current indexes reproduced the exact deployment-05
final model hash. It measured 868,352 bytes of physical growth (mean 16,384,
p95 94,208, maximum 217,088 bytes). The deployment-07 counterfactual, which keeps
existing period orders, measured 462,848 bytes (mean 8,733, p95 49,152, maximum
94,208). The ordinary 39-command subset averaged 9,452.31 bytes, with p95 90,112
and maximum 94,208 bytes. Existing history, snapshots and payments remained exact;
final payments and obligations matched. Period-order and newly written audit
metadata intentionally differed in the counterfactual.

The approved forecast uses **24KiB (six SQLite pages) per save**, approximately
2.6 times that ordinary mean. It is a representative-mix allowance, **not a
per-command maximum**. At 100 saves/day over 30 days, fivefold headroom reserves
368,640,000 bytes of growth in each database assigned that workload, in addition
to measured current bytes and explicit planned/reserved bytes. Both the 500MB
database and 5GB account constraints still apply. Exceptionally large commands or
a changed workload mix require remeasurement. This offline comparison does not
establish hosted storage acceptance; current deployment-07 traffic and a fresh
complete inventory must support the final report. The earlier 128KiB/save
illustration would reserve 1,966,080,000 bytes of growth and fails the individual
database limit even if the account total fits.

`peakAdditionalIdentityQueriesPerMinute` includes all SDK sign-ins, account
reloads/verification and reset operations beyond the one server lookup per API
call. `peakTokenExchangesPerMinute` covers SDK refreshes in all active profiles.
The per-user bound conservatively assigns the entire project burst to one user.
Email-link sign-in, phone auth, OIDC/SAML and automatic account creation are not
part of this password-only model; adding them requires a new quota review.

Each resource record has `resource`, numeric `used`, nonnegative `otherReserved`,
`measurement`, `window` and `period`. Daily/minute/storage observations use today's
UTC `YYYY-MM-DD`; monthly counters use `YYYY-MM`. `measurement` is `platform-meter`,
or `complete-inventory` for storage only. A missing/empty aggregate is neither:
leave the observation unavailable and report pending. A genuine measured zero is
valid. Each Firebase row also needs an applicable effective `limit` and
`quotaConfirmed: true`; the lower of that limit and the published cap is used.
For configurable API quotas, capture the actual project's quota page. For fixed
Spark email limits or the stricter active-user caps applied in conservative mode,
the observed Spark plan plus the applicable official limit is sufficient: label
that evidence as a published fixed service cap, never an observed custom quota.
Do not include emails, UIDs, tokens, private household values or raw API responses.

| `resource` | `window` | Required collection |
| --- | --- | --- |
| `workerRequests`, `durableObjectRequests`, `d1RowsRead`, `d1RowsWritten` | `day` | Current complete account counters; cannot be below the linked row report |
| `durableObjectDurationGbSeconds` | `day` | Account billed/metered duration across all namespaces; do not substitute the CPU sum |
| `durableObjectRowsRead`, `durableObjectRowsWritten` | `day` | Account Object SQL/KV/alarm row counters; application forecast is zero only after the no-storage-call review |
| `durableObjectStorageBytes`, `d1StorageBytes` | `stored` | Complete current billable storage/inventory across all applicable namespaces/databases |
| `firebaseIdentityQueriesPerMinute`, `firebaseUserQueriesPerMinute` | `minute` | Current project/per-user usage or observed peak and effective operation quotas, including token-authenticated `accounts:lookup` |
| `firebaseTokenExchangesPerMinute` | `minute` | Token Service usage and effective quota |
| `firebaseResetEmails`, `firebaseVerificationEmails` | `day` | Email quota counters or the complete shared `sendOobCode` request bound below; include manual setup/test sends |
| `firebaseResetLinks`, `firebaseVerificationLinks` | `day` | Link counters or the same complete shared `sendOobCode` request bound; include operator requests |
| `firebaseDailyActiveUsers` | `day` | Required for Identity Platform and unknown-conservative mode; also supply `workload.dailyActiveUsers` |
| `firebaseMonthlyActiveUsers` | `month` | Required for Identity Platform and unknown-conservative mode; also supply `workload.monthlyActiveUsers` |

Firebase's published Spark email delivery limits are 150 password resets and
1,000 verifications/day; link-generation quotas are separate. General Identity
Toolkit and Token Service limits apply too. Do not borrow the much larger
admin-only `GetAccountInfo` allowance for our end-user-token lookup. Inspect the
actual project's configurable effective quotas; public defaults alone are not an
observation of those settings.
Identity Platform adds distinct instrumentless daily-user and monthly-user limits;
standard Firebase must not be silently treated as upgraded.
[Authentication limits](https://firebase.google.com/docs/auth/limits),
[Spark pricing](https://firebase.google.com/pricing).

When the project is visibly on Spark but its Identity Platform upgrade status is
not established, `firebaseIdentityPlatform: "unknown-conservative"` applies
**both** the standard Spark checks and the stricter daily/monthly active-user
checks. This classification appears in the report; it is not an observation that
the project was upgraded. Missing active-user counts, workload bounds or applicable
quotas still produce pending. Neither standard nor user limits are skipped.

### Obtain Firebase observations without changing the project

In the existing Firebase project's Google Cloud console, open **APIs & Services**,
select the service below, and read **Metrics** and **Quotas**. Do not enable a paid
service, edit quotas, enable additional logs, or create a service account for this
check. A complete whole-project peak minute is also a conservative upper bound
for any single user's traffic; a DAU/MAU chart does not measure API requests.
[Official quota monitoring procedure](https://docs.cloud.google.com/identity-platform/docs/quota-management).

| Observed service | Use in this report |
| --- | --- |
| Identity Toolkit API, `identitytoolkit.googleapis.com` | Whole-project request peak per minute, including `accounts:lookup`, password sign-in and account/email operations |
| Token Service API, `securetoken.googleapis.com` | Token-exchange request peak per minute; the SDK refresh endpoint is `/v1/token` |
| Identity Toolkit `accounts:sendOobCode` | Complete UTC-day request count across all callers and outcomes; use the shared conservative bound below if separate email/link counters are unavailable |

The SDK uses the documented [Token Service refresh endpoint](https://firebase.google.com/docs/reference/rest/auth#section-refresh-token).
Metric method labels may use their full RPC names; record only the fixed normalized
service/method identifiers below, plus numeric counts. Never include request bodies.

The reviewed browser wrapper calls `sendPasswordResetEmail` and
`sendEmailVerification`, both using `accounts:sendOobCode`. It does not use an Admin
SDK or `returnOobLink`. The official method also supports returning an action link
instead of sending an email, with separate OAuth authorization. Counting **all**
project calls therefore conservatively covers both ordinary emails and operator
link requests, without asserting how many emails were delivered.
[Official sendOobCode contract](https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/accounts/sendOobCode).

To use that single measured count, add this object to the input (the count shown
is an example, not live evidence):

```json
{
  "firebaseOobCodeObservation": {
    "service": "identitytoolkit.googleapis.com",
    "method": "accounts:sendOobCode",
    "measurement": "platform-meter",
    "completeProject": true,
    "window": "day",
    "period": "2026-10-25",
    "used": 7
  }
}
```

After reviewing that the app's email paths and all operator activity are covered,
set `scope.firebaseEmailFlowReviewed: true`. For each of the four email/link
resource rows, use `measurement: "send-oob-code-upper-bound"` and omit `used`.
Keep its individual `otherReserved`, `window`, `period`, `limit` and
`quotaConfirmed` fields. The report assigns all seven example requests to **each**
of the four limits. If a row includes a higher independently observed `used`,
that higher count is retained. Each limit still has its separate fivefold future
workload reserve and effective-quota check.

This is not a substitute for an unavailable request count: missing, partial,
wrong-method, stale or empty aggregates remain pending. A count covering only the
two test users is insufficient unless it is demonstrably the complete project's
activity. The shared email observation cannot stand in for Identity Toolkit or
Token Service request rates. Separate inaccessible link-generation meters are
unnecessary when the complete shared request bound is available.

Published limits were reviewed on **25 October 2026**. Recheck those sources when
the project configuration or platform limits change. Current Free-plan labels
alone do not prove that all required measurements are available.

## Interpretation

Report CPU, request/D1 capacity, this supplementary platform gate, and financial
correctness separately. If duration/storage or project quota counters cannot be
obtained, retain the other successful evidence and state this gate as pending.
Do not fill missing counters with zero or upgrade a paid plan to obtain a pass.
An explicit no-storage-call review is about this implementation only; it never
establishes zero account storage or zero activity in other object namespaces.
