# Billing v3 verification record

Current release progress and artifact-bound approval belong in
[release status](V3_ONLY_RELEASE.md). The 28 October testing release retains
financial, authentication, browser, native performance and exact recovery gates;
Free qualification is a separate follow-up before 23 November 2026.

Use the configured `npm test` and `npm run build:web` commands. Current storage
checks are in [operator tests](../tests/billing-v3-operator.test.js) and
[native tests](../tests/billing-v3-native.test.js); current-only captures and
restoration use [database maintenance](DATABASE.md). Remote financial checks
must use the explicitly pinned staging target and new private outputs.

## Historical verification through 25 October 2026

The dated evidence below records the previous v3 rollout. Its test counts,
artifact numbers, retired source paths and Free results are historical; they do
not approve the changed cleanup artifact. Original source/result evidence stays
retained privately and in Git history. The implementation contract is
[Billing v3](BILLING_V3.md).

**Historical 25 October rollout: verified within the scope below.** The reviewed 09
artifact passed **693 tests**, **142 independent-browser checks**, the
**623-check / 31-command** financial follow-up, **358 native CPU samples** and the
complete staging Free-platform gate. That gate has a narrow fivefold D1 reserve;
it must be rolled forward through production operations, not treated as unlimited.

Production uses Firebase password login and v3 shared storage. Two independent
owner browser contexts passed **34 read-only checks** with every legacy/v3 row
exact at revision 1; saving then resumed. The approved factual save advanced
**1→2** with nine assertions and 57 confirmed count rows, retaining exact financial
records and zero payment/calendar-date rows. Final SQL/consistent-capture/API
equality, scoped successful-read CPU and the complete post-cutover Free-capacity
gate pass. The whole native capture remains pending for anonymous-request
correlation; missing telemetry is not inferred. Earlier failed and
incomplete captures remain below; staging writes are separate from production
reads and the approved nonfinancial factual save.

## Evidence boundaries

- **Local** means executable tests against pure commands, SQLite, HTTP adapters or
  the client. It does not imply that a person signed into the hosted site.
- **Native** means real local workerd, SQLite-backed Durable Objects and D1, with
  synthetic signed Firebase identities and controlled account-status responses.
  This checks the runtime path without bypassing the application verifier; it is
  not a genuine Firebase account sign-in or Cloudflare production CPU measurement.
- **Private source** means the existing corrected workbook extracts were used
  locally. No names, financial values, credentials or raw extracts are committed.
- **Hosted baseline** means the isolated database import, exact comparisons,
  identity provisioning, deployment and anonymous probes. It is separate from
  the labelled operational test writes and their retained history.
- **Hosted owner checks** use one genuine verified account. They establish that
  owner's sign-in and retained-draft behavior, not resident permissions, shared
  payment correctness or two-device acceptance.
- **Hosted independent sessions** means two genuine Firebase identities with
  separate browser storage. Deployment 04 has ordinary API financial evidence;
  deployment 05 has ordinary/imported API and read-only responsive-browser evidence.
  Deployment 08 has the expanded ordinary API journey and current-baseline imported
  receipt follow-up; 09 has fresh responsive-browser evidence and a focused
  31-command financial follow-up. These
  scopes and artifacts are not interchangeable, and none is a physical-phone check.

## Feature-by-feature matrix

Unless explicitly stated otherwise, the hosted journey column is **pending**.
The test files linked here contain the specific assertions and synthetic examples.

| Feature / invariant | Implementation | Passing local or native evidence | Hosted status |
| --- | --- | --- | --- |
| Thirteen active tables, typed financial relationships and retained snapshot JSON | [schema](../packages/billing-v3/storage-schema.js), [SQL](../database/billing-v3/0001_model.sql) | retired migration tests (historical source): table count, independent reconstruction, real D1 constraints | Isolated schema verified; production v3 active, original records retained and saving resumed after two independent owner browser reads. |
| Every old bill, count, payment, allocation, snapshot, identity, audit and retry receipt survives mapping | retired mapper (Git history), [repository](../packages/billing-v3/repository.js) | Migration tests compare records independently, including reversed receipts, collision aliases and zero attendance | Fresh source/import equality verified; production backfill, two-browser reads and resume preserve every original row. The subsequent factual save changes only its reviewed evidence/confirmation metadata. |
| Empty-target import, wrong-target rejection and committed-response-loss recovery | retired import operator (Git history) | [operator tests](../tests/billing-v3-operator.test.js): pinned target, parent-first foreign keys, late rollback and exact retry | Isolated import and production schema/pause/backfill/index/activation/read/resume gates passed. No original database reset or staging test-ledger copy. |
| All 19 periods and 95 corrected categories, signed credits, multipliers and named room/household totals | [calculation adapter](../packages/billing-v3/calculations.js) | retained private-source tests (historical evidence) compare every period/category/room to the corrected extracts; 23 original private tests and corrected-source verifier also pass | All-period owner/resident API charge transparency passed; exact source comparison is private/local, not a visual audit of every amount |
| Historical source counts and missing service dates never become invented calendar dates or cash entries | Mapper and calculation adapter | Private tests assert no fabricated payments/calendar rows; [workflow tests](../tests/billing-v3-workflow.test.js) distinguish counts from dates | Initial imports and approved factual saves retain zero payments/calendar-date rows. Production factual revision 1→2 preserves all financial records. |
| Password sign-in, verified email, exact approved UID mapping and future provider-independent member identities | [Firebase verifier](../apps/api/firebase.js), [browser auth](../apps/client/src/firebase-auth.js), [identity operator](../tools/migration/provision-billing-v3-identities.js) | [Firebase tests](../tests/firebase-auth.test.js), [identity tests](../tests/billing-v3-identities.test.js): real signatures, issuer/audience, revoked/disabled/wrong UID rejection, no email-only linking | Genuine independent staging owner/resident logins passed. Production approved-owner password login passed in two independent SDK browser contexts after confirmed Access removal; no staging identity gained production access. |
| Password reset, email verification and logout | Browser auth | Firebase tests check official SDK calls, generic reset response, approved return origin, verification refresh and local sign-out | Delivered-link verification and independent logout/re-login passed. The later official email/reset API run completed recovery, rejected the old token and restored the same approved owner with revision 98 unchanged; browser login/private clear then passed. Browser reset-form entry remains separate |
| New individual/grouped bills are already provider-paid, with explicit alternate payer | [workflow](../packages/billing-v3/workflow.js), [composer](../apps/client/src/billing-v3-client.js) | Workflow/client/native tests: charges and full funding save atomically; actual payer and date retained | Individual/grouped entry and different payers passed on 08; the earlier genuine owner browser save/independent resident read passed on 05 at revision 98. |
| Mixed GST, shared/per-charge settings, unique-period autofill, fixed/variable repeats and preserved stable IDs | Composer and workflow | [client tests](../tests/billing-v3-client.test.js): current roster, separate period selection, mixed GST, previous-amount shortcut, source fingerprint and actual preset validator | Fixed/variable repeat and stable IDs passed on 08; mixed-GST/per-charge cases retain local evidence only. |
| Invoice-month edits affect all draft children atomically and lock after publication | Workflow | Workflow tests verify target children, checklist moves, stable funding and finalized lock | Passed on 08: grouped children move together and back, exact provider funding retained, post-publication changes rejected. |
| Expected-bill checklist, explicit Not due reason, ordered prefix of periods | Workflow | Workflow tests reject missing categories/reasons and prevent bypassing an earlier incomplete period | Passed on 08: required checklist, Not due with required reason, ordered readiness and retained carryover. |
| One personal attendance calendar, inclusive coverage, leap day, explicit zero and unknown dates | Workflow and calculation adapter | Workflow/migration tests cover leap dates, zero, unknown dates and conflicts between old per-bill submissions; no silent selection | Missing, submitted zero and amended calendar answers passed on 08; leap/legacy conflict cases remain local. |
| Owner attendance corrections require reasons; only amendments notify the other party | Workflow | Workflow tests check unauthorized edits, owner reason, recipient scope, unchanged saves and silent coverage extensions | Required reason, amendment notification and retained dismissed notice passed on 08. |
| Manual counts remain attached to the service range they describe | Workflow and calculation adapter | Workflow/review tests: changing ordinary service endpoints marks counts for review, retains old evidence, requires explicit rebinding and rejects a falsely confirmed mismatched range | Pending |
| Historical statement counts stay independent of provider service dates | Workflow | Workflow test preserves count rows and statement endpoints when independent imported provider dates change | Pending |
| Former/current residents retain identities and explicit tenancy bounds | Mapper, workflow and calculation adapter | Review/workflow tests reject disjoint service ranges for fixed and attendance methods, including future starts; inclusive overlap remains valid without invented fixed-charge proration | Pending |
| Explicit shared-room weights, preserved room-MAX/category policies, exact member/room/invoice cents | Calculation adapter | Workflow tests cover signed combined invoices; private tests reconcile every imported invoice using explicitly test-only weights | Imported copy passed exact reconciled totals with explicit test-only weights on 05; actual missing household weights remain owner review items |
| Settlement preview freezes revision/targets; publication retains immutable evidence and charge snapshots | Workflow, repository, [API](../apps/api/billing-v3.js) | Workflow/API/native tests reject changed revisions/targets and preserve snapshots across edits/payments/corrections | Ordinary frozen review/publication and immutable snapshots passed on 08. Imported publication passed in both earlier labelled-copy journeys; the 08 follow-up reverified the second copy's exact snapshot. |
| Original/finalized funding IDs survive; later funding activates unchanged legacy snapshot amounts | Workflow and mapper | Workflow/review tests reactivate exact ordinary/imported shares without recalculation; changing a retained payer requires review even after reversal or when the old snapshot had no self-debt | Pending |
| Pending partial transfer leaves debt unchanged; recipient confirmation reduces it; reversal restores it | Workflow and API | API/native journey verifies synthetic $10 owed → $4 pending/$10 owed → confirmed/$6 owed → reversed/$10 owed, with retained history | The labelled $10/$4/$6 sequence passed on 08 and seven fresh cycles on 09; all old balances restored after reversals. Multi-invoice allocation evidence remains the separate 08 journey. |
| Sender-only ordinary entry/cancellation; recipient-only confirmation; owner cannot confirm another recipient's receipt | Workflow and API | Workflow/API/native tests reject sender/unrelated confirmation, unauthorized entry/cancellation and historical authority applied to ordinary charges | Sender/refund-sender confirmation, another-sender entry and ordinary historical-authority attempts returned expected 403; overpayment returned 422 on 08. |
| Rejection/reversal requires reason and retains history; withdrawn obligations cannot accept cash | Workflow | Workflow/review tests check recipient/owner authority, required reason, invalid transitions, void debt and original balance | Cancellation, rejection, reversal and retained history passed on 08; void-root edge cases remain local. |
| Amendment before any repayment; later correction preserves every original snapshot/allocation | Workflow | Workflow tests retain old versions, notify all members and latch correction mode after a cancelled prior transfer | Passed on 08: replacement before any repayment supersedes the old settlement while retaining its immutable snapshot; subsequent corrections retain earlier allocations. |
| Pending $10 followed by corrected $6 may confirm actual $10 once and create a $4 refund | Workflow | Workflow tests check the original pending ceiling, competing pending transfers, duplicate receipts and refund/reversal chains without double credit | Correction while pending, confirmation of the actual transfer, refund confirmation/reversal and source reversal passed on 08 without duplicate credit. |
| Immediate or next-settlement correction, carryover by identity, no automatic opposite-debt netting | Workflow | Workflow tests retain original obligation/allocation IDs, activate scheduled correction once, reject changed sources and preserve opposing debts | Passed on 08: immediate correction and deferred activation exactly once, immutable replacement snapshot, stable carryover IDs and separate payer directions. |
| Historical repayment assertions block duplicate requests until actual receipts are reviewed | Workflow and composer | Workflow/client tests require real dates/amounts/allocations; atomic publication can reconcile actual imported receipts or existing receipt IDs; excess needs explicit review | Approved facts saved in staging at 2→3 and production at 1→2, both without cash entries. Real receipt dates/amounts and explicit review remain necessary before historical settlement. |
| Imported verification never completes or overwrites actual historical evidence | [test-copy operator](../tools/migration/billing-v3-test-copy.js), [imported runner](../tools/verification/billing-v3-imported-hosted.js) | [operator tests](../tests/billing-v3-test-copy.test.js) cover pinned target, exact baseline, oversized audit fields, atomic rollback and retries; [runner tests](../tests/billing-v3-imported-hosted.test.js) cover the real command/repository path | Full review/funding/publication/receipt/reversal passed for two separate labelled copies. On 08, 89 checks append/retry/reverse one receipt on the second reviewed copy; exact current baseline, original source, snapshots and counts retained. |
| In-app notices persist until recipient dismissal and remain in history | Workflow and API | Workflow tests verify dismissal authority and retained payload/history; API tests project current payment status after confirmation/reversal | Dismissal/history passed on 08; current 09 scoped reads preserve recipient-only DTOs and correct current payment status. Native tests preserve unselected notices and reject generated-ID collisions atomically. |
| Residents see charge/room totals while others' attendance, raw evidence and unrelated transfers remain private | API and scoped repository | API/native tests check owner backups, private attendance denial, safe settlement projection and unrelated transfer exclusion | All-period API charge/input privacy passed on 08; current 09 independent responsive browsers passed resident response/input privacy with the full revision-213 state unchanged. |
| Atomic revision checks, retries, storage failure, object restart and lost successful response | Repository, workflow and gateway | Migration/API/native tests: concurrent CAS, late-trigger rollback, exact retry result, changed-payload conflict, object eviction and D1 reload | Lost-response/exact retry and rejection cases passed on 08/09. Five identical-code 09 restarts retained full revision 244 state; injected storage failures remain native/local. |
| Earlier drafts and links survive, with environment/household/member isolation | Composer and client shell | Client tests retain old drafts/IDs, reject mismatched receipts, preserve reviewed retry payload and resolve old bill/invoice/recipient links; local browser checks cover refresh, navigation, stale drafts and lost-response retry | Current 09 navigation/refresh/genuine logout/re-login and independent draft storage passed. Earlier financial stale-draft/save proof is retained separately; the current 09 browser run made no ledger writes. |
| Desktop, 390px, 320px, keyboard, enlarged text and sticky actions | [client shell](../apps/client/src/BillingV3Shell.vue) | Twenty local synthetic checks include correct invoice opening/focus after save/retry, room-label fallback and disabled pending amendment fields | Current 09 passed 142 read-only checks at 1280/390/320px, keyboard/calendar focus and 200% composer text. Physical devices and every financial action at every viewport remain separate. |
| Sanitized native gateway/object CPU, v3 storage metadata and separate authentication wall diagnostics | [telemetry](../apps/api/telemetry.js), [CPU tools](../tools/verification/cloud-cpu.js) | Capture/report/enrichment tests refuse missing/fabricated CPU, conflicting records, mixed artifacts, wrong staging targets and leaked inputs | Staging 09 passes 358 samples with all required coverage. Production scoped assessment passes all 70 observed timings and every successful read/facts pair; the original whole capture remains pending for anonymous-request correlation and missing counterparts. |
| Free-plan workload including the reads performed after each Save | [capacity reporter](../tools/verification/free-capacity.js) | Current capacity tests cover v3 initial/detail/preview/attendance/balance/notification reads plus post-save refreshes | Final complete post-cutover gate passes at 5.0171x headroom: 4,986,696/5M after current usage, remaining reserve and fivefold forecast. Only 13,304 reads remain beyond that total; the bounded workload/storage horizon must be monitored. |
| Additive indexes and bounded period reads preserve every projection | [period indexes](../database/billing-v3/0002_read_indexes.sql), [preview index](../database/billing-v3/0003_preview_payment_index.sql), [API](../apps/api/billing-v3.js) | Ten native and 20 affected tests pass. Final private revision-213 comparison preserves 78 DTOs: 30 period pages, 30 ordered previews and 18 amendment/correction previews. Active historical receipts/refund roots and all saved records remain exact. | All five indexes installed in staging and production; exact index/source/row checks and production authenticated reads/resume passed. |

The private room-weight experiment explicitly supplies equal weights only inside
an in-memory calculation test. It does not mark real attendance complete, select
the household's actual weights, publish settlements or write payments.

## Dated execution results

| Check | Actual result / scope |
| --- | --- |
| Final production backup, `production-final-v3-09/final-v3-summary.json` | 15:17:23 UTC: SQL export, live consistent capture and current API agree at revision **2**. Legacy source and approved factual changes exact; 19 periods, 95 categories, 76 count rows, zero payments; schema/foreign keys pass. Initial local import-order failure retained; only a temporary local inspection used import-time foreign keys off, followed by mandatory final checks |
| Scoped production native CPU, `production-native-scoped-assessment-09.json` | All **70 observed timings** meet CPU limits: gateway maximum/p95 **2/2ms**, object **34/19ms**. All 40 successful events form 20 complete pairs: 18 zero-write reads and two factual-command attempts. Normal SQL maximum 18 statements; backup 16. Original whole-capture report remains pending for anonymous correlation, five missing action labels and two missing object counterparts; missing timing is not inferred |
| Final post-cutover Free gate, `platform-post-cutover-09-report.json` | **Passed**: observed reads **1,079,928** + remaining reserve **19,568** + fivefold forecast **3,887,200** = **4,986,696 / 5M**, **5.0171x** workload headroom. All three D1 databases total **9,015,296 B**. Object duration **193.21 / 13,000 GB-s**, forecast **995.328 GB-s/day**. Complete request/write/storage/Firebase checks pass within the declared workload and 30-day storage horizon |
| Routine production check, `production-routine-check-09.log` | The updated `npm run deploy:check` v3 production alias passed **693 tests**, web build and Wrangler dry run. No deployment or live-site request |
| Post-cutover Firebase observations, `firebase-production-metrics-post-cutover-09.txt` and `firebase-staging-metrics-post-cutover-09.txt` | Production: **31** Identity Toolkit requests, zero errors (24 lookups, four password sign-ins, one email action, one account update, one signup). Staging remains 1,253 observed requests. These observed requests are included in the separately passing complete post-cutover platform report |
| Production public protection, `production-public-protection-09.log` and `production-public-protection-09-retry.log` | Approved Worker-specific Access removal completed. Initial propagation-time 302 remains recorded; the full retry passed public generic shell and anonymous private API 401 checks |
| Production genuine browser reads, `production-two-browser-read-09-report.json` | **34/34 checks**, two independent genuine SDK owner contexts at desktop/390px, 16 reads, zero mutations or JavaScript errors. Exact original legacy checksum and every v3 row matched paused revision **1** |
| Production resumption, `production-resume-09.result.json` | Explicit artifact/read-bound resume passed with exact preserved data, active v3 storage and `writesPaused:false`; legacy saving remains disabled |
| Production approved facts, `production-facts-09-evidence.json` | 15:07:39 UTC: stable command and exact retry saved **1→2**, nine assertions and 57 confirmed count rows. All financial records unchanged; 19 periods/95 categories, **zero payments/calendar-date rows**. No inferred historical cash |
| Current focused financial journey, `scoped09-hosted.json` | 11:43:27–11:47:10 UTC: **623/623 checks**, 135 requests, **31 commands**, **213→244**. Provider funding/replacement, publication, partial pending/confirmed/reversed receipts, imported reconciliation/reversal, exact retries and private projections; prior rows/settings/balances preserved |
| Current native CPU, `cpu-complete-09-report.json` | **Passed 358 samples**: gateway maximum/p95 **4/2ms**, object **196/136ms**; cold activations **9/8**, warm reads **113/106**, warm writes **35/35**; all eight required payment actions, no unexpected errors |
| Current restart preservation, `cold-redeploy-09-report.json` | Five identical-code deployments/restarts retain revision **244** and its whole-state checksum. Qualifying cold requests start with an application session read, not a backup |
| Current complete Free-platform gate, `platform-capacity-09-final.json` | **Passed** at 12:00:44 UTC. Forecast **777,440** reads/day; actual **1,041,220**, other remaining reserve **55,000**, fivefold forecast **3,887,200**: total **4,983,420 / 5,000,000**, available headroom **5.0213x**. Duration/storage and Firebase gates pass; only **16,580** D1 reads remain beyond the reserved total |
| Earlier paused production checkpoint, `production-cutover-09-checkpoint.json` | 12:14:58 UTC: schema, pause, exact backfill, all five indexes and activation verified at revision **1**, with legacy records retained. Protected deployment `90845569-c895-40e3-9ee0-4c3948a28234` passed 693 tests/build/dry run/Access redirects and matches the staging artifact. Access remains enabled and saves paused; Firebase browser reads, explicit resume and approved factual-evidence replay remain pending |
| Current deployment 09, `deployment-09.log` | **693 tests passed**, zero failed/skipped; build, dry run, deployment and anonymous API 401 checks passed; version `ababe9bc-50b3-48e2-8879-9dc9c182c11d`. A separate production-configuration dry run also passed without deployment |
| Current independent-browser checks, `hosted-ui-09.json` | 11:38:42–11:39:10 UTC: **142/142**, 34 API reads, zero mutation attempts/errors/privacy failures; desktop/390px/320px, keyboard/calendar and 200% text. Revision **213** and complete state checksum unchanged |
| Current private source checks, `private-verification-09.log` and `corrected-source-09.log` | **25/25 tests** passed, zero failed/skipped; 20 corrected worksheets and seven guarded corrections verified, original source hashes unchanged. Unsupported source values remain explicitly unverified |
| Explicit 0003 installation, `preview-index-09-evidence.json` | 11:36:31 UTC: fresh SQL decoded to the revision-213 API baseline; model checksum unchanged after index installation, zero foreign-key errors |
| Final preview/notification native checks | `preview-notification-native-final.log`: **10/10**; `preview-notification-affected.log`: **20/20**. Active historical receipt/refund roots, internal notification context privacy, revision/retry/rollback and complete saved-state preservation pass |
| Final private response/cost comparison | `preview-receipts-current-proof.json`: **78 exact responses** at revision 213 (30 period pages, 30 through-period reviews and 18 amendment/correction reviews); preview **578→469 rows**. `notification-context-audit.json`: exact owner **383→207**, resident **394→210**. Without 0003, narrowed preview costs 737 rows; index installation is required |
| Retained 08 CPU, `cpu-complete-08-report.json` | **406 samples**, gateway/object maxima **3/189ms**, zero failed CPU checks or unexpected errors; qualifying cold activations **2/3**, below five each. **Pending**: cold backup requests do not qualify |
| Retained 08 account-capacity failure | Request-only forecast 872,633 reads/day; fivefold workload plus current account usage and reserve totals **5.42 million**, above 5 million. It fails the complete reserve gate despite the request-only reporter's passed status; the later 09 pass uses fresh measurements |
| Earlier deployment 08, `deployment-08.log` | **690 tests passed**, zero failed/skipped; build, dry run, deployment and anonymous API protection passed; version `46861868-9cee-4ad7-acdc-45b1a7f0509c` |
| Deployment-08 ordinary hosted API journey, `hosted-writes-04.json` | 11:02:13–11:07:10 UTC: **452/452 checks**, 169 requests, 48 committed commands, **163→211**. Includes invoice-month moves/lock, reasoned Not due, before-repayment replacement and deferred correction activation, plus the earlier financial/retry/privacy cases. Every prior financial/source record retained |
| Deployment-08 imported receipt follow-up, `receipt-04-report.json` | 11:10:05–11:10:27 UTC: **89/89 checks**, 12 requests, two commands, **211→213**. Uses a fresh current baseline and only the retained labelled copy; exact retry, partial owner reconciliation and reversal preserve every prior row/header, snapshot and provider record |
| Earlier second imported-copy publication, `imported-copy-02-writes.json` | 10:27:32–10:28:27 UTC: **87/87 checks**, 33 requests, 14 commands, **99→113**. Full review/count confirmation/provider funding/publication/partial receipt/reversal on a separate labelled copy; this copy is the target of the later 08 receipt-only verification |
| Retained deployment-07 CPU failure, `cpu-financial-07-report.json` | 359 native samples; one gateway backup sample **14ms**, above 10ms; two successful cold activations per layer, below five. Report remains **failed**, not discarded or relabelled |
| Local command-notification optimization | `notification-scope-native.log`: 8/8 native; `notification-scope-affected.log`: 20/20 affected. `notification-scope-rev163.json`: frozen local read phase **684→509 rows**, no writes/revision change. Successful-command tests also preserve all notices and enforce recipient dismissal/collision rollback |
| Explicit production-v3 deployment tooling | 41 local tests passed, including target guards and byte-identical Worker/source-map compilation across target configuration. No production migration or deployment implied |
| `npm run deploy:v3:staging` recorded in `.private/simplification-20261025/deployment-02.log` | 579 application tests passed, zero failed/skipped; web build and Wrangler dry run passed; deployment and anonymous API protection passed |
| Deployment from that log | `43f1c258-9fa7-49d6-81eb-486c03c41138`; superseded by deployments 03 and 04 below |
| Deployment 03, `.private/simplification-20261025/deployment-03.log` | 623 application tests passed, zero failed/skipped; build, Wrangler dry run, deployment and anonymous API protection passed; version `d3e6a4f7-135c-4121-81e2-4e7b6e85f98a` |
| Earlier deployment 04, `.private/simplification-20261025/deployment-04.log` | 625 application tests passed, zero failed/skipped; build, Wrangler dry run, deployment and anonymous API protection passed; version `38f05d7a-cf5f-4524-afcb-dca67a3cb2b0` |
| Earlier deployment 05, `.private/simplification-20261025/deployment-05.log` | 652 application tests passed, zero failed/skipped; build, Wrangler dry run, deployment and anonymous API protection passed; version `f94201b6-68de-494d-b2d7-56d168b4599d` |
| Later local check-only run 06, `.private/simplification-20261025/deploy-check-v3-06.log` | 658 application tests passed, zero failed/skipped; web build and Wrangler dry run passed. No deployment or live-site request was made by that check; 05 was live at that time |
| Production configuration dry run, `.private/simplification-20261025/production-dry-run-04.log` | 625 tests passed, zero failed/skipped; build and Wrangler dry run passed. No production deployment or live-site request was made |
| `node --test tests/cloud-cpu.test.js tests/capture-cloud-cpu.test.js tests/enrich-cloud-cpu.test.js tests/merge-cloud-cpu.test.js tests/free-capacity.test.js tests/firebase-auth.test.js` | 79 passed, zero failed/skipped; offline and local native authentication checks, no remote requests |
| `node --test tests/billing-v3-native.test.js tests/durable-api.test.js` | 15 passed, zero failed/skipped; v3 and existing v2 workerd paths both exercised |
| Latest affected-path run: `node --test tests/billing-v3-workflow.test.js tests/billing-v3-review.test.js tests/billing-v3-private.test.js tests/billing-v3-api.test.js tests/billing-v3-client.test.js tests/billing-v3-native.test.js tests/billing-v3-migration.test.js` | 73 passed, zero failed/skipped, after manual-count endpoint, tenancy and changed-payer regression fixes; includes the two private-source tests |
| Original private workbook and corrected-source checks | 23 private tests passed; corrected-source verifier passed 20 worksheets and seven guarded corrections; separate v3 private tests passed |
| Earlier private verification, `.private/simplification-20261025/private-verification-06.log` and `corrected-source-06.log` | 25 tests passed, zero failed/skipped: 23 existing private checks plus two v3 corrected-source/reconciliation tests. The corrected-source verifier separately passed 20 worksheets and seven guarded corrections; original source hashes unchanged |
| Guarded hosted-harness checks: `node --test tests/billing-v3-hosted.test.js tests/billing-v3-workflow.test.js tests/billing-v3-review.test.js tests/billing-v3-private.test.js tests/billing-v3-api.test.js tests/billing-v3-native.test.js` | 54 passed, zero failed/skipped; six harness tests use an offline transport with the real command/API/repository path. No hosted financial write was run by this check |
| Client tests and local browser journeys | All 20 `billing-v3-client.test.js` tests are included in the passing deployment suite. The local browser harness initially passed 15 synthetic checks and was subsequently extended to 20 (recorded below); authentication is explicitly not verified by that harness |
| Latest compiled form controls | `.private/ui-qa/compiled-billing-controls.json` records seven passing checks at 08:45:50.125 UTC against deployment 04's compiled client: native labels/focus/validation, latest input on Save, pending-save mouse/keyboard lock and 1280/390/320px widths; amount target 46px and zero JavaScript errors. `.private/ui-qa/password-login-compiled.json` records four separate passing checks for native login semantics, Enter behavior and retained autofill after failure. Both block external network and do not prove live authentication/database saves |
| Genuine owner browser checks | `.private/simplification-20261025/owner-browser-checks.json`, 08:35:15.460 UTC, deployment 03: password sign-in, delivered-link email verification, refresh, navigation draft retention, logout clearing private data, Enter re-login, owner role and staging label passed. Resident sign-in and hosted financial writes had not yet run at that point |
| Latest owner refresh | `.private/simplification-20261025/owner-browser-deployment-04.json`, 08:44:43.530 UTC, deployment 04: owner identity, staging label, Bills page and retained unfinished draft verified after refresh. This is not a fresh two-user login/payment journey |
| Independent authentication review | 53 local/native tests passed with no review findings; read-only source/authentication-path review, not hosted authentication or financial acceptance |
| Genuine independent API preflight on 04, `hosted-preflight-01.json` | 08:55:30–08:56:56 UTC: 136/136 checks across 51 requests; revision 3 unchanged; all 19 periods checked for shared charge transparency and private input restrictions |
| Ordinary hosted API writes on 04, `hosted-writes-01.json` | 08:57:24–09:01:01 UTC: 333/333 checks, 127 requests, 38 committed test commands, revision 3→41. Every pre-existing record, source input and payment history preserved; exact snapshot, retry, partial-payment, correction/refund and authorization checks passed |
| Local regression checks for later browser findings | 43 API/client/native/harness tests passed; `.private/ui-qa/billing-v3-smoke.json` now records 20 passing synthetic browser checks, including save/retry opening the correct invoice, room names and locked pending amendment inputs |
| Genuine independent browser checks on 05, `hosted-ui-05.json` | 09:22:39–09:23:47 UTC: 142/142 checks, 34 API reads, zero mutation attempts, JavaScript errors, failed API reads or privacy failures. Owner/resident views at 1280/390/320px and 200% composer text passed; full-state checksum and revision 44 exactly unchanged |
| Password-change/session evidence on 05, `password-reset-browser-proof.json` | 09:24:07 UTC: old owner session rejected, private UI cleared, new-password login and retained draft verified. Resident recheck at 09:24:32 UTC confirmed its session remained signed in after initialization. The password was already effective; this run did not submit the reset or prove completion of a newly issued reset email |
| Imported test-copy preflight on 05, `imported-copy-01-preflight.json` | 09:29:54–09:30:07 UTC: 14/14 checks, seven requests, exact fresh seed at revision 45; no ledger writes |
| Imported test-copy writes on 05, `imported-copy-01-writes.json` | 09:30:26–09:31:22 UTC: 87/87 checks, 33 requests and 14 committed commands, revision 45→59. Three test provider payments, one partial owner-reconciled receipt and its retained reversal; immutable snapshot, exact original-record preservation and no invented calendar dates |
| Ordinary hosted API repeat on 05, `hosted-writes-02.json` | 09:31:43–09:35:46 UTC: 357/357 checks, 135 requests and 38 committed test commands, revision 59→97. Fixed/grouped entry, attendance, partial receipts, refunds, reversals, permissions, retries and exact baseline preservation passed. Final counts: 25 periods, 115 bills, 71 invoices, 104 attendance records, 36 payments, seven settlements and 98 command receipts; these include retained labelled staging tests |
| Genuine browser invoice save on 05, `browser-save-05.json` | 09:42:35 UTC: stale revision rejected, explicit reload/review, retained draft, save from historical view with atomic provider funding, invoice focus and named rooms passed. Independent resident saw the exact saved bill without edit controls at 09:43:18 UTC. One labelled artificial invoice reached revision 98 |
| Official API password recovery on 05, `password-reset-api-02.json` | Requested 09:54:09 UTC; completion verified 09:56:15 UTC. Delivered-email/resetPassword API completed, old owner token rejected, new password returned the same approved UID, complete household revision 98/checksum unchanged. Browser 10:03 UTC confirmed old private session clear and new owner login/private attendance read. Browser reset-form entry was not performed |
| Fresh pre-index SQL/API comparison, `v3-before-read-indexes-evidence.json` | 10:05:30 UTC: current SQL export equals authenticated API model at revision 98, zero foreign-key errors |
| Deployment 05 final native CPU, `cpu-final-05-report.json` | Passed 380 samples, 190 per layer; gateway maximum 4ms / p95 1ms, object maximum 129ms / p95 66ms; 12/9 cold activations, 99/102 warm reads and 53/55 warm writes. Required payment actions covered; expected rejections/cancellations retained and classified |
| Additive read-index native/affected checks | `read-index-native-tests.log`: 7 passed; `read-index-affected-tests.log`: 27 passed; final focused query-plan check 1 passed. `read-cost-audit-current-proof.json`: private revision 98 all 25 period responses exactly unchanged, 341→97 maximum read rows, 518→412 preview, full saved state unchanged |

These sets overlap. Do not add the counts together or describe the 579-test
deployed artifact as containing later telemetry, count-endpoint, tenancy or payer fixes.
The 625-test deployment 04, 652-test deployment 05 and 690-test deployment 08
are recorded separately.
The initial CPU evidence belongs to 03; the first ordinary financial run belongs
to 04. The later independent-browser, imported-copy and ordinary-repeat results belong to 05.
All shortened private evidence names in this table are within
`.private/simplification-20261025/`. The 658-test check-only run did not itself deploy or produce hosted results;
the separately recorded later deployments supersede 05.
The subsequent native suite also checks actual safe action/authentication stage
markers. Application wall timers do not establish hosted CPU consumption.

The owner browser record notes an initial navigation race. The local synthetic
browser evidence separately verifies initial-load navigation gating and that
subsequent navigation is not reset. The later 05 browser run establishes only the
specific navigation, authentication and layout assertions it records.

## Hosted import and preservation evidence

The isolated v3 database was compared with the current verified source before
testing: revision 1, 19 periods, 95 category records, 76 count records, 57 invoice
records and five stable member identities. This step did not create provider or
resident payments, settlements or notifications. Historical residents are retained
without becoming current login/participant choices.

Two approved exact Firebase UID mappings were then added in an attributed,
revision-checked operation. The saved revision became 2; exact financial-state
comparison was unchanged. Original identity mappings remain retained. Production
and the original staging database remain unchanged by these isolated operations.

At 08:29:25.453 UTC, the approved household-facts command saved nine attributed
assertions and advanced revision **2→3**. The recorded comparison still contains
19 periods and 95 categories, with **zero payment records and zero calendar-date
records**; existing financial records are unchanged. This stores owner-provided
evidence for subsequent review, not fabricated receipts, provider dates or
attendance selections. The evidence is
`.private/simplification-20261025/household-facts-evidence.json`.

The first ordinary genuine-auth journey subsequently committed 38 explicitly
labelled test commands, reaching revision 41. It verified every record present at
revision 3 was retained. Later browser work used revision 44; the deployment-05
read-only browser run compared identical full-state checksums at that revision.

The imported-copy operator then appended one separate labelled copy at revision
45. Its source period dates, monetary inputs, multipliers, roster and original
baseline are retained exactly; all copied counts and invoice settings start in
review. Publication only targets those copied IDs. Test-only count confirmation,
room weights and cash dates do not modify the corresponding real statement or
the user's repayment assertions. The subsequent 87-check journey reached revision
59 while preserving every pre-seed record exactly and leaving no invented calendar
dates. Its partial owner-reconciled test receipt remains in history as reversed.
The initial real import, ordinary test writes and imported test-copy writes must
therefore be reported separately.

The second ordinary financial journey on deployment 05 then advanced revision
59→97 with 38 labelled test commands. Its 357 checks include exact preservation of
all baseline records, including the earlier imported-copy snapshot and reversed
receipt. The isolated database now contains 36 retained payment records; these
are staging test entries, not evidence that real household cash was reconciled.

The subsequent genuine browser save added one labelled test invoice and its
provider payment, reaching revision 98. The later official password recovery
and fresh SQL/API export comparison preserved that complete saved state.

On deployment 08, the expanded ordinary journey advanced **163→211**
while retaining every earlier financial/source record. The separate receipt-only
check then captured that current baseline and advanced **211→213**. It validated
the original imported-copy plan, unchanged source markers, existing exact snapshot
and provider funding before touching one labelled test obligation. Its new partial
owner receipt, exact retry and reversal added only the reviewed payment/allocation,
notices and two history records. Every prior row and household setting stayed
exact. This current-baseline procedure does not weaken the older test-copy plan's
settings guard, re-import data, publish a new settlement or alter real history.

### Approved factual evidence replayed in production

The original v2 production backup does not contain the nine facts recorded later
in isolated staging. Preservation of that backup alone does not install the
approved tenancy, attendance-completeness and already-repaid context.

This replay completed at 15:07:39 UTC after authenticated production read checks
and explicit write resumption. `production-facts-09-evidence.json` records exact
allowed-delta equality, stable retry, revision **1→2**, nine assertions and **57**
confirmed count rows. All financial records remain unchanged; no payment or
calendar-date rows were created. The procedure used was:

1. Take a fresh authenticated production backup. Review the member/period IDs and
   immutable source baselines against the prepared production mapping.
2. Reuse only the approved `entries` and attributed `reason` from the private
   `confirmed-household-facts-command.json`. Prepare a new stable production
   command ID and the current reviewed revision for `recordHistoricalEvidence`.
   Do not copy any staging household, settlement, payment or notification state.
3. Locally preview the command and verify its allowed changes: nine attributed
   assertions, the reviewed tenancy boundaries, and confirmation metadata for
   existing count rows wholly within the approved cutoffs. The partially filled
   attendance remains limited to the approved April cutoff; count values never
   become calendar dates or inferred cash.
4. Submit through the ordinary authenticated owner API. Preserve the same ID,
   body and reviewed revision on a retry; a stale conflict requires fresh review.
5. Compare the complete saved result. Exact bill amounts, recorded count values,
   snapshots, payments, allocations and calendar rows must remain unchanged.
   Verify the correct people/cutoffs and nine attributed assertions, plus the
   retained command receipt and expected revision increment.

The earlier staging evidence for this exact factual payload is
`household-facts-evidence.json` with its before/after backups: revision 2→3,
57 of 76 count rows confirmed, zero payments/calendar rows, unchanged financial
records. Derive production expectations from its fresh source rather than
assuming those earlier counts remain current. Actual receipt review still blocks
duplicate historical payment requests until dates/amounts are supplied.

Private operator evidence is under `.private/simplification-20261025/`, including
`production-before/`, `staging-before/`, `production-to-v3-plan.json` and
`firebase-provision-plan.json`. These are local evidence locations, not committed
fixtures or public download links. Raw SQL, household records, authentication
identities, source values and credentials stay private.

## Free-plan observation and remaining performance gate

Cloudflare Workers showed **Free — Current plan** at 07:42 UTC on 25 October;
the screenshot is `.private/simplification-20261025/cloudflare-free-plan.png`.
The Firebase console separately showed Spark/Free. No paid upgrade is part of
this work. Plan status is an observation, not inferred from a configuration flag.

The account-wide snapshot at **07:45:18.719 UTC** is retained in
`.private/verification/relational-quota-v3-initial-snapshot.json`, with daily
counters in `relational-quota-v3-initial-usage.json`:

| Observed resource | Value | Qualification |
| --- | ---: | --- |
| Worker requests | 1,148 | Adaptive estimate; source sampling interval retained |
| Durable Object requests | 1,113 | Adaptive estimate; source sampling interval retained |
| D1 rows read | 705,200 | Source sampling interval 1 |
| D1 rows written | 7,319 | Source sampling interval 1 |
| Combined D1 storage | 4,866,048 bytes | Across three account databases |
| Object duration | 71.504280448 GB-s | Account-wide observation |
| Object namespaces | 3 | Isolated v3 namespace is additional |
| Billable object storage bytes | Unavailable | Empty application tables do not establish zero billable storage |

The initial browser CPU report is
`.private/simplification-20261025/cpu-initial-browser-report.json`, for deployment
03 only. Its 34 native samples comprise 17 gateway and 17 object invocations.
Maximum/p95 CPU was **4/4 ms** at the gateway and **44/44 ms** in the object, with
zero unexpected errors and no failed CPU checks. The covered write is the
household-facts command, not a payment. Gateway cold coverage is **4/5**;
successful warm reads are **10/30** gateway and **8/30** object; warm writes are
**1/30** each. All eight required payment action samples are missing. The report
therefore remains **pending**, and its quota observations are unavailable.
Account-lookup wall diagnostics (234–816 ms) are separate from native CPU and
remain included in object wall time; they are not CPU measurements.

These counters do not establish v3 request cost. Acceptance still needs at least
five distinct cold activations and thirty successful warm reads and writes per
execution kind, including all required payment actions. Gateway CPU must remain
below 10 ms with p95 below 5 ms; object CPU target is below one second. Capture
native CPU/wall/response/deployment metadata, not browser elapsed-time substitutes.
Firebase account lookup wall time is a separate optional diagnostic included in
the native object duration. Cloudflare quota evidence does not establish Firebase
allowances; confirm both services independently.

Deployment 04's shared-journey capture and deployment 05's earlier diagnostic
capture remain separate (`cpu-shared-01*.json` and `cpu-timer-fix-01.json`). The
first raw 04 report includes expected negative-test responses before classification.
The earlier 05 diagnostic remains failed/incomplete and includes 16.401s object
wall time; it is not silently discarded or converted to a CPU pass.

The separate `cpu-final-05-report.json` passes with 380 native samples from the
same verified deployment-05 artifact. Each layer has 190 samples; gateway
maximum/p95 is 4ms/1ms, object maximum/p95 129ms/66ms. Gateway/object coverage is
12/9 distinct cold activations, 99/102 warm reads and 53/55 warm writes, with all
required payment actions covered. Fifteen expected rejection cases per layer
are retained. Two gateway client cancellations retain their native outcome and
timing, and are excluded from successful cold/warm coverage. No unexpected error,
conflicting sample or incomplete sample remains in that final report.

This is deployment-05 native CPU evidence. The later 07 capture failed on a
14ms gateway backup invocation and retained incomplete cold coverage. Its failure
remains visible; successful financial responses do not override the CPU limit.
The later 08 report retains 406 native samples: gateway/object maxima 3/189ms,
no failed CPU checks and zero unexpected errors, but only 2/3 qualifying cold
activations. Backup-first activations do not count as cold application reads.
Its request-only forecast passed, while the complete fivefold-plus-account reserve
reached 5.42 million reads/day and failed the five-million limit. Both limitations
remain recorded. The separate current 09 report passes: 358 native samples, gateway maximum/p95
4/2ms and object 196/136ms, 9/8 qualifying cold activations, 113/106 warm reads
and 35 warm writes per layer. All eight required payment actions are covered.
Five identical-code restarts preserve the full revision-244 state.

The complete platform report also passes the unchanged workload and fivefold
target. Its D1 calculation is 1,041,220 observed reads + 55,000 remaining-account
reserve + (5 × 777,440 forecast) = 4,983,420 of 5,000,000. The resulting 5.0213x
available workload headroom is narrow, leaving 16,580 reads beyond the reserved
total. Duration/storage and Firebase quotas pass independently. This is measured
staging acceptance with explicit capacity bounds. The final post-cutover report
also passes: 1,079,928 observed reads + 19,568 remaining reserve + (5 × 777,440)
= 4,986,696 of 5,000,000, or **5.0171x** headroom. It includes all three hosted
environments, 9,015,296 bytes of D1 storage and 193.21 GB-s observed object duration;
the conservative duration forecast is 995.328 GB-s/day against the 13,000 allowance.
Only 13,304 read rows remain beyond the reserved total. These are bounded workload
and storage-horizon forecasts; no paid upgrade or unlimited growth is implied.

Production's scoped native assessment verifies all 70 observed timings and every
successful request pair: 18 zero-write reads plus two approved factual attempts.
Gateway maximum/p95 is 2/2ms; object is 34/19ms. The unchanged whole-capture report
remains pending because 30 anonymous 401 events are not bound to exact negative
checks, five action labels are absent and two gateway events lack captured object
counterparts. The source forwards APIs into the object, so these are missing
observations, not proven early gateway rejection. No missing CPU is estimated.
Independent anonymous protection checks passed, but their logs lack trace IDs;
that functional check cannot complete native correlation.

Explicit v3 capture and offline processing:

```text
node tools/verification/capture-cloud-cpu.js --billing-v3 --output .private/verification/v3-capture.json --seconds 600
node tools/verification/enrich-cloud-cpu.js PRIVATE_CAPTURE PRIVATE_NATIVE_SAMPLES PRIVATE_ENRICHED_OUTPUT
node tools/verification/merge-cloud-cpu.js --billing-v3 --output .private/verification/v3-merged.json --native-versions PRIVATE_NATIVE_VERSIONS PRIVATE_CAPTURE
node tools/verification/cloud-cpu.js PRIVATE_MERGED_EVIDENCE
node tools/verification/free-capacity.js PRIVATE_MERGED_EVIDENCE PRIVATE_CURRENT_ACCOUNT_USAGE
```

Use the same ignored Firebase configuration as deployment when capturing. Capture
listens to native events; it does not generate traffic. Enrichment accepts only
unsampled single-request native groups. Merge requires matching script and runtime
proof for all versions and retains errors/collection gaps. Both capture and merge
require the explicit v3 option and reject other Workers; evidence from the two
staging sites must not be mixed.

The v3 capacity profile includes initial `session → periods → period` reads,
extra detail/attendance/balance/notification reads, read-only preview and up to
four reads after each explicit Save. Evaluate the unchanged declared workload of
1,000 page loads plus 100 saves/day with fivefold headroom. Missing native row
metadata, routes, representative saves, current usage or Free-plan confirmation
produce a pending result, not a zero-cost assumption.

## Guarded genuine-auth API journey

[The hosted harness](../tools/verification/billing-v3-hosted.js) defaults to a
read-only preflight. It is pinned to the new v3 staging Worker, Firebase project
and D1 identifier; it cannot select production or the original staging site.
It uses [Firebase's official password REST sign-in](https://firebase.google.com/docs/reference/rest/auth#section-sign-in-email-password)
and current-account lookup, requires verified email before requesting private
household APIs, then checks the server's actual member mapping and permissions.
Tokens remain in memory. This does not create users or bypass authentication.

Keep the already authorized staging credentials in the ignored repository `.env`
file under these keys; never put their values in documentation or command lines:

```text
COLIVING_STAGING_OWNER_EMAIL
COLIVING_STAGING_OWNER_PASSWORD
COLIVING_STAGING_RESIDENT_EMAIL
COLIVING_STAGING_RESIDENT_PASSWORD
```

On Node 24 the runner calls `process.loadEnvFile('.env')` only after validating
the pinned deployment and private Firebase configuration. Read-only execution:

```text
node tools/verification/billing-v3-hosted.js --output .private/verification/v3-preflight-NEW.json
```

After the correct deployed artifact and both real verified identities are ready,
start native capture separately, then explicitly authorize a new test run:

```text
node tools/verification/billing-v3-hosted.js --writes --run-id UNIQUE_RUN_ID --output .private/verification/v3-journey-NEW.json
```

The runner never overwrites an evidence file, resets the database or removes its
test entries. A failed run leaves committed records available for inspection.
Use a fresh unique run ID only after reviewing an interrupted run; it is not an
automatic retry/recovery strategy. Within a run, intentional lost-response and
duplicate submissions reuse the exact command ID, payload and reviewed revision.

Test billing months precede the earliest existing period so unsettled real
history does not enter an artificial settlement. Their service dates are chosen
separately inside both participants' actual tenancy, after existing dates, so no
saved attendance is overwritten. Test invoice/charge IDs and provider/transfer
references carry `STAGING` labels. Household rules and real source records are
not changed. The final comparison permits only new test records, added test
presets, revision increments and period display-order changes; existing financial
records, identities, source evidence and payment history must remain identical.

The journey exercises fixed and grouped entry, independent payer directions,
zero and amended attendance, required owner reasons, notice dismissal history,
repeat settings, multi-bill partial transfers, recipient confirmation, reversal,
pending-$10/corrected-$6/refund-$4, cancellation/rejection, stale saves and exact
retries. Its imported-record work is read-only; actual historical receipts and
imported publication remain a separate, explicitly reviewed journey.

Evidence contains check results, counts, a baseline checksum and an action
timeline with timestamps, HTTP statuses and the gateway's returned trace UUIDs.
It omits names, emails, passwords, bearer tokens, financial payloads and query
strings. Default 1,100 ms pacing separates native per-second samples; it is
bounded test execution, not application polling. API success does not certify
browser layout, password-manager behavior, hosted native CPU or Free quotas.

## Remaining limitations and ongoing checks

- Production password authentication, public-shell/private-401 protection, two
  independent owner browser reads, exact preservation, resume, approved facts,
  final backups and scoped successful-read CPU pass. The complete post-cutover
  Free forecast passes. The whole native capture's anonymous-request correlation
  remains incomplete; do not call it fully passed or infer missing samples.
- Official API password recovery and subsequent browser sign-in/private clearing
  passed on 05. Browser reset-form entry remains a separate UI check; no further
  reset or account change is implicit in continuing verification.
- Retain all labelled test payments and corrections. Original historical count,
  weight and receipt review requirements remain unresolved where actual evidence
  is missing; a passing test copy does not resolve them.
- Hosted read-only desktop/390px/320px, focus/calendar and enlarged-text checks
  passed. Complete any remaining feature-specific financial UI journeys from the
  matrix; do not turn a layout/read pass into a claim that every action was
  exercised on every viewport.
- Keep locally verified edge cases labelled as local: manual-count range
  rebinding, independent imported provider dates, exact tenancy boundaries,
  leap/conflicting legacy calendars, legacy funding reactivation, void obligations
  and mixed GST/per-charge overrides have not each been exercised in a hosted
  financial journey. Do not call the full feature matrix remotely verified.
- Staging native CPU and complete Free-capacity gates pass for the reviewed 09
  artifact; production read CPU and post-cutover capacity have separate passing
  scopes. Retain ongoing quota monitoring at the documented workload. The remaining
  D1 reserve is narrow; do not lower the forecast or discard slow/error samples.
- Retain the original and final production SQL/API backups with exact source/read/
  resume proofs. Never restore old data over newer saved work.
- Historical factual assertions are now retained, but actual receipt dates/amounts,
  missing counts and explicit room weights still need owner review. Test-copy
  receipts are not evidence of real household payments.
- Keep physical iPhone/Android testing distinct: password autofill, calendar,
  software keyboard, rotation, enlarged text, sticky Save, refresh and a second
  device's saved revision. Uncoached household usability testing is also separate.

The deployed rollout is verified within the explicit staging-write, production-read,
backup and capacity scopes above. Remaining physical-device, uncoached usability,
feature-specific hosted edge cases and anonymous telemetry gaps are not claimed as
complete. Missing real household evidence remains a product review requirement.
