import { readFileSync, openSync, writeFileSync, closeSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { HOSTED_V3_TARGET, validateHostedTarget } from './billing-v3-hosted.js';
import { privateEvidencePath } from './capture-cloud-cpu.js';
import { safeApiPath, safeApiAction, safeTraceId } from '../../apps/api/telemetry.js';
import { validateImportedTestPlan, verifyImportedTestCopy } from '../migration/billing-v3-test-copy.js';
import { canonicalJSON as canonical, hash } from '../migration/billing-v3-operator.js';

import { importedBudget } from './hosted-budget.js';
import { superviseHostedCli, freezeHostedWorkload, hostedCheckpoint, hostedTimeout } from './hosted-runtime.js';
import { readHostedJson, fetchHosted } from './hosted-http.js';
import { diagnosticSnapshot } from './hosted-diagnostics.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const same = (a, b) => canonical(a) === canonical(b);
const usage = 'node tools/verification/billing-v3-imported-hosted.js --plan PRIVATE_REVIEWED_TEST_COPY_PLAN --output PRIVATE_NEW_EVIDENCE [--writes --test-paid-on YYYY-MM-DD | --receipts-only --run-id UNIQUE_ID --test-paid-on YYYY-MM-DD] [--partial-cents 100] [--pace-ms 1100]. Default: read-only; pinned v3 staging test copy only.';
const runPattern = /^[A-Za-z0-9-]{1,20}$/;
class Failure extends Error { constructor(code) { super(code); this.code = code; } }
const stop = code => { throw new Failure(code); };
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

export function parseImportedArguments(args) {
  const result = { mode: 'preflight', paceMs: 1100, partialCents: 100 }, seen = new Set();
  if (args.length === 1 && args[0] === '--help') return { help: true };
  for (let n = 0; n < args.length; n++) {
    const key = args[n]; if (seen.has(key)) throw new Error(usage); seen.add(key);
    if (key === '--writes') { result.mode = 'writes'; continue; }
    if (key === '--receipts-only') { result.mode = 'receipts-only'; continue; }
    if (!['--plan', '--output', '--test-paid-on', '--partial-cents', '--pace-ms', '--run-id'].includes(key) || !args[n + 1] || args[n + 1].startsWith('--')) throw new Error(usage);
    const value = args[++n];
    if (key === '--plan') result.planPath = value;
    if (key === '--output') result.output = value;
    if (key === '--run-id') result.runId = value;
    if (key === '--test-paid-on') result.testPaidOn = value;
    if (key === '--partial-cents') result.partialCents = /^\d+$/.test(value) ? Number(value) : NaN;
    if (key === '--pace-ms') result.paceMs = /^\d+$/.test(value) ? Number(value) : NaN;
  }
  if (!result.planPath || !result.output || !Number.isInteger(result.paceMs) || result.paceMs < 0 || result.paceMs > 2000
    || !Number.isSafeInteger(result.partialCents) || result.partialCents < 1 || result.partialCents > 10000
    || result.mode !== 'preflight' && !validDate(result.testPaidOn)
    || seen.has('--writes') && seen.has('--receipts-only')
    || result.mode === 'receipts-only' && !runPattern.test(result.runId || '')
    || result.runId !== undefined && result.mode !== 'receipts-only') throw new Error(usage);
  return result;
}

async function json(response, request) {
  const maxBytes = request?.method === 'GET' && request.url === HOSTED_V3_TARGET.origin + '/api/backup' ? 16 * 1024 * 1024 : 8 * 1024 * 1024;
  try { return await readHostedJson(response, { maxBytes }); }
  catch (error) {
    if (error.code === 'INVALID_JSON_RESPONSE') stop('INVALID_RESPONSE');
    if (['EMPTY_RESPONSE', 'RESPONSE_TOO_LARGE'].includes(error.code)) stop(error.code);
    throw error;
  }
}
// Official Firebase REST password sign-in and current-account lookup. These
// tokens stay in memory; the deployed API still verifies their real signatures.
async function signIn(role, credential, settings, fetcher, now) {
  if (!credential || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(credential.email || '') || typeof credential.password !== 'string' || !credential.password || credential.password.length > 10000) stop('STAGING_CREDENTIALS_REQUIRED');
  async function auth(action, body) {
    let response;
    try { response = await fetchHosted(fetcher, `https://identitytoolkit.googleapis.com/v1/accounts:${action}?key=${encodeURIComponent(settings.apiKey)}`, {
      method: 'POST', redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(hostedTimeout(15000)), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 15000,
      { role, operation: action === 'lookup' ? 'firebase-account-lookup' : 'firebase-password-sign-in' }); }
    catch { stop('FIREBASE_SIGN_IN_UNAVAILABLE'); }
    if (response.status !== 200) { void response.body?.cancel().catch(() => {}); stop('FIREBASE_SIGN_IN_REJECTED'); }
    return json(response);
  }
  const signed = await auth('signInWithPassword', { email: credential.email, password: credential.password, returnSecureToken: true });
  let claims;
  try { claims = JSON.parse(Buffer.from(signed.idToken.split('.')[1], 'base64url').toString('utf8')); } catch { stop('INVALID_FIREBASE_RESPONSE'); }
  if (claims.iss !== `https://securetoken.google.com/${settings.projectId}` || claims.aud !== settings.projectId || claims.sub !== signed.localId
    || claims.email_verified !== true || String(claims.email).toLowerCase() !== credential.email.toLowerCase()
    || !Number.isSafeInteger(claims.exp) || claims.exp * 1000 < Date.parse(now()) + 15 * 60000) stop('VERIFIED_STAGING_EMAIL_REQUIRED');
  const account = await auth('lookup', { idToken: signed.idToken });
  if (account.users?.length !== 1 || account.users[0].localId !== claims.sub || account.users[0].emailVerified !== true
    || account.users[0].disabled === true || String(account.users[0].email).toLowerCase() !== credential.email.toLowerCase()) stop('VERIFIED_STAGING_EMAIL_REQUIRED');
  return { token: signed.idToken, subject: claims.sub };
}

function originalRecordsPreserved(before, after) {
  for (const [name, rows] of Object.entries(before)) if (Array.isArray(rows)) {
    const current = new Map(after[name].map(row => [row.id, row]));
    if (rows.some(row => !same(row, current.get(row.id)))) return false;
  }
  const previous = { ...before.household }, current = { ...after.household };
  delete previous.revision; delete current.revision;
  return same(previous, current);
}

/** No fixture-seeding endpoint or authentication bypass exists. The reviewed
 * operator must have appended a separate labelled copy before this can run. */
export async function importedHostedJourney({ plan, mode = 'preflight', runId, settings, credentials, testPaidOn, partialCents = 100,
  paceMs = 1100, fetcher = globalThis.fetch, now = () => new Date().toISOString(), pause = delay, onProgress = () => {} } = {}) {
  const report = { formatVersion: 1, kind: 'billing-v3-imported-test-copy-api', environment: 'staging', mode, startedAt: now(), status: 'running', checks: [], requests: [], counts: {},
    scope: 'Only labelled imported test-copy ledger writes. No actual historical payment assertion, original-record edit, browser acceptance or CPU/quota certification.' };
  function check(condition, id) { report.checks.push({ id, passed: !!condition }); if (!condition) stop(id); }
  let revision, householdId, calls = 0;
  try {
    if (!['preflight', 'writes', 'receipts-only'].includes(mode) || mode !== 'preflight' && !validDate(testPaidOn)
      || mode === 'receipts-only' && !runPattern.test(runId || '') || runId !== undefined && mode !== 'receipts-only'
      || !Number.isSafeInteger(partialCents) || partialCents < 1 || partialCents > 10000
      || !Number.isInteger(paceMs) || paceMs < 0 || paceMs > 2000) stop('INVALID_IMPORTED_JOURNEY_OPTIONS');
    if (settings?.origin !== HOSTED_V3_TARGET.origin || settings.worker !== HOSTED_V3_TARGET.worker || settings.projectId !== HOSTED_V3_TARGET.projectId
      || settings.databaseId !== HOSTED_V3_TARGET.databaseId || !/^[A-Za-z0-9_-]{20,128}$/.test(settings.apiKey || '')) stop('PINNED_STAGING_TARGET_REQUIRED');
    validateImportedTestPlan(plan);
    const budget = importedBudget({ mode, invoices: plan.manifest.invoiceIds.length, attendance: plan.manifest.attendanceIds.length, paceMs });
    report.verification = { budget }; freezeHostedWorkload(budget);
    if (credentials?.owner?.email?.toLowerCase() === credentials?.resident?.email?.toLowerCase()) stop('DISTINCT_TEST_IDENTITIES_REQUIRED');
    const contexts = { owner: await signIn('owner', credentials?.owner, settings, fetcher, now), resident: await signIn('resident', credentials?.resident, settings, fetcher, now) };
    check(contexts.owner.subject !== contexts.resident.subject, 'independent-verified-identities');
    async function request(role, path, { body, expected = 200, phase = 'read' } = {}) {
      if (!path.startsWith('/api/') || new URL(path, settings.origin).origin !== settings.origin || calls >= budget.counts.requests) stop('FORBIDDEN_OR_EXCESSIVE_REQUEST');
      if (calls++ && paceMs) await pause(paceMs);
      const context = contexts[role], entry = { phase, startedAt: now(), method: body ? 'POST' : 'GET', path: safeApiPath(new URL(path, settings.origin).pathname),
        action: body ? safeApiAction(body.type) || 'read' : path === '/api/backup' ? 'backup' : 'read', expectedStatus: expected };
      report.requests.push(entry); hostedCheckpoint('imported-request', { completed: calls - 1, total: budget.counts.requests }); let response;
      try { response = await fetchHosted(fetcher, settings.origin + path, { method: entry.method, redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(hostedTimeout(15000)),
        headers: { 'X-Coliving-Request': '1', 'X-Coliving-Trace': randomUUID(), Origin: settings.origin, ...(context ? { Authorization: `Bearer ${context.token}` } : {}),
          ...(body ? { 'Content-Type': 'application/json', 'X-Coliving-Actor': context.actor } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }, 15000,
        { role, operation: body ? 'imported-api-command' : path === '/api/backup' ? 'imported-owner-backup' : 'imported-api-read' }); }
      catch (error) { entry.endedAt = now(); entry.status = 0; entry.failureCode = /^(?:HTTP|HOSTED)_[A-Z_]+$/.test(error.code || '') ? error.code : 'HTTP_FETCH_FAILED'; stop('API_REQUEST_UNAVAILABLE'); }
      entry.endedAt = now(); entry.status = response.status; entry.traceId = safeTraceId(response.headers.get('X-Coliving-Trace')) || null;
      if (response.status !== expected) { void response.body?.cancel().catch(() => {}); stop('UNEXPECTED_HTTP_STATUS'); }
      if (!entry.traceId) { void response.body?.cancel().catch(() => {}); stop('NATIVE_TRACE_HEADER_REQUIRED'); }
      const value = await json(response, { url: settings.origin + path, method: entry.method });
      if (expected === 200 && path !== '/api/backup') {
        check(value.apiVersion === 3 && value.environment === 'staging' && Number.isSafeInteger(value.household?.revision), 'staging-envelope');
        if (context.actor) check(value.actor === context.actor && value.household.id === householdId, 'session-identity-stable');
      }
      return value;
    }
    const owner = await request('owner', '/api/v3/session'), resident = await request('resident', '/api/v3/session');
    householdId = owner.household.id; revision = owner.household.revision; contexts.owner.actor = owner.actor; contexts.resident.actor = resident.actor;
    check(owner.actor === owner.household.primaryOwnerId && owner.household.writesPaused === false, 'approved-owner-saving-enabled');
    check(resident.household.id === householdId && resident.household.revision === revision && resident.actor !== owner.actor
      && resident.members.some(row => row.id === resident.actor && row.role === 'resident' && row.active && row.current), 'approved-independent-resident');
    await request(null, '/api/v3/session', { expected: 401, phase: 'anonymous-protection' });
    const backup = await request('owner', '/api/backup'), before = backup.state;
    check(backup.formatVersion === 3 && backup.source === 'shared-d1' && before.household.id === householdId, 'current-d1-test-copy-baseline');
    verifyImportedTestCopy(plan, before, { allowLaterChanges: mode === 'receipts-only' });
    const manifest = plan.manifest, { periodId, invoiceIds, billIds, attendanceIds } = manifest;
    const period = before.billingPeriods.find(row => row.id === periodId), counts = before.attendance.filter(row => attendanceIds.includes(row.id));
    check(before.household.revision === revision && same(period.sourceEvidence.baseline, before.billingPeriods.find(row => row.id === manifest.sourcePeriodId).sourceEvidence.baseline), 'exact-immutable-source-baseline');
    if (mode !== 'receipts-only') check(!before.settlements.some(row => row.billIds.some(id => billIds.includes(id))) && !before.payments.some(row => invoiceIds.includes(row.invoiceId)), 'fresh-test-copy-has-no-financial-history');
    else check(['invoices', 'bills', 'attendance'].every(name => {
      const cloneIds = name === 'invoices' ? invoiceIds : name === 'bills' ? billIds : attendanceIds;
      return cloneIds.every(id => same(before[name].find(row => row.id === id)?.sourceEvidence, plan.seedModel[name].find(row => row.id === id)?.sourceEvidence));
    }), 'reviewed-test-copy-source-markers-retained');
    const publicPath = `/api/v3/period?periodId=${encodeURIComponent(periodId)}`, publicOwner = await request('owner', publicPath), publicResident = await request('resident', publicPath);
    check(same(publicOwner.data.historicalBreakdown, publicResident.data.historicalBreakdown) && publicResident.data.attendance.every(row => row.memberId === resident.actor)
      && !JSON.stringify(publicResident.data).includes('"sourceEvidence"'), 'imported-charge-transparency-private-counts');
    report.baselineSha256 = hash(before); report.counts.baselineRevision = revision; report.counts.cloneInvoices = invoiceIds.length; report.counts.cloneBills = billIds.length;
    if (mode === 'preflight') { check(hash((await request('owner', '/api/backup')).state) === hash(before), 'imported-preflight-read-only'); report.status = 'passed'; return report; }
    onProgress('Reviewed imported test copy verified. Only its labelled test ledger will change.');
    const prefix = mode === 'receipts-only' ? `STAGING-${runId}-imported-receipts` : `STAGING-${manifest.runId}-imported`;
    const reason = `STAGING TEST COPY ${manifest.runId}${mode === 'receipts-only' ? ` RECEIPTS ${runId}` : ''}: illustrative verification only; not actual household attendance or cash history`;
    if (mode === 'receipts-only') check(!Object.values(before).some(rows => Array.isArray(rows) && rows.some(row => String(row.id).startsWith(prefix) || String(row.commandId || '').startsWith(prefix))), 'fresh-receipt-run-no-overwrite');
    let commandNumber = 0;
    const prepare = (type, fields = {}) => ({ householdId, commandId: `${prefix}-c${++commandNumber}`, expectedRevision: revision, type, ...structuredClone(fields) });
    async function commit(role, type, fields = {}, options = {}) {
      const command = options.command || prepare(type, fields), expected = options.expected || 200;
      const value = await request(role, '/api/v3/commands', { body: command, expected, phase: options.phase || type });
      if (expected !== 200) return { command, value };
      check(value.receipt?.id === command.commandId && value.receipt.revision > command.expectedRevision && value.receipt.revision <= value.household.revision, 'verified-imported-save-receipt');
      revision = value.household.revision; report.counts.lastConfirmedRevision = revision;
      report.counts.committedCommands = revision - before.household.revision;
      return { command, value, result: value.data.result };
    }
    let settlementId, snapshotHash;
    if (mode === 'receipts-only') {
      const matching = before.settlements.filter(row => row.billIds.some(id => billIds.includes(id)));
      check(matching.length === 1 && matching[0].status === 'published' && same(matching[0].periodIds, [periodId])
        && same([...matching[0].billIds].sort(), [...billIds].sort()), 'existing-published-test-snapshot-only');
      const saved = matching[0], calculation = saved.snapshot?.calculation;
      check(Array.isArray(calculation) && calculation.length === invoiceIds.length && same(calculation.map(row => row.invoiceId).sort(), [...invoiceIds].sort())
        && calculation.every(row => row.billIds?.every(id => billIds.includes(id)) && Number.isSafeInteger(row.amountCents) && row.amountCents > 0
          && Object.values(row.shares).every(value => Number.isSafeInteger(value) && value >= 0)
          && Object.values(row.shares).reduce((a, b) => a + b, 0) === row.amountCents && row.rooms.reduce((a, b) => a + b.amountCents, 0) === row.amountCents), 'existing-imported-snapshot-exact-cents');
      check(calculation.every(row => {
        const funded = before.payments.filter(payment => payment.kind === 'provider' && payment.invoiceId === row.invoiceId && payment.status === 'confirmed');
        return funded.length === 1 && funded[0].id === row.providerPaymentId && funded[0].amountCents === row.amountCents && funded[0].fromId === row.payerId;
      }), 'existing-full-provider-funding-unchanged');
      settlementId = saved.id; snapshotHash = hash(saved.snapshot);
      onProgress('Existing published test-copy snapshot and funding verified; only one new partial receipt and its reversal will be recorded.');
    } else {
    const preview = async () => (await request('owner', '/api/v3/preview', { body: { householdId, throughPeriodId: periodId }, phase: 'imported-preview' })).data.review;
    await commit('owner', 'setPeriodChecklist', { periodId, categories: [...new Set(before.bills.filter(row => billIds.includes(row.id)).map(row => row.category))], reason });
    const roomSplits = Object.fromEntries([...new Set(period.sourceEvidence.baseline.roster.map(row => row.roomId))].map(roomId => [roomId,
      Object.fromEntries(period.sourceEvidence.baseline.roster.filter(row => row.roomId === roomId).map(row => [row.id, 1]))]));
    const firstInvoice = before.invoices.find(row => row.id === invoiceIds[0]);
    await commit('resident', 'reviewImportedInvoice', { invoiceId: firstInvoice.id, amountCents: firstInvoice.amountCents, roomSplits, reason }, { expected: 403, phase: 'resident-imported-review-denied' });
    check((await preview()).blockers.length > 0, 'unreviewed-imported-copy-blocked');
    for (const count of counts) await commit('owner', 'confirmHistoricalCount', { memberId: count.memberId, periodId, days: count.days, reason });
    for (const invoiceId of invoiceIds) {
      const invoice = before.invoices.find(row => row.id === invoiceId);
      await commit('owner', 'reviewImportedInvoice', { invoiceId, amountCents: invoice.amountCents, roomSplits, reason });
    }
    check((await preview()).blockers.some(row => /provider payment|mismatch/i.test(row.message)), 'imported-provider-funding-required');
    for (const invoiceId of invoiceIds) await commit('owner', 'recordProviderPayment', { invoiceId, id: `${prefix}-provider-${invoiceIds.indexOf(invoiceId)}`, payerId: owner.actor, paidOn: testPaidOn, reference: reason, reason });
    const review = await preview();
    check(review.blockers.length === 0 && same(review.periodIds, [periodId]) && same([...review.billIds].sort(), [...billIds].sort()), 'imported-review-only-frozen-test-targets');
    check(review.calculation.length === invoiceIds.length && review.calculation.every(row => Object.values(row.shares).reduce((a, b) => a + b, 0) === row.amountCents
      && row.rooms.reduce((a, b) => a + b.amountCents, 0) === row.amountCents), 'exact-imported-member-room-invoice-cents');
    const publication = await commit('owner', 'publishSettlement', { review, reason }); settlementId = publication.result.settlementId;
    const published = (await request('owner', '/api/backup')).state; snapshotHash = hash(published.settlements.find(row => row.id === settlementId).snapshot);
    }
    const balances = async () => (await request('owner', '/api/v3/balances')).data.obligations;
    const debts = (await balances()).filter(row => invoiceIds.includes(row.invoiceId) && row.kind === 'charge' && row.toId === owner.actor && row.remainingCents > partialCents);
    const debt = debts.find(row => row.fromId === resident.actor) || debts[0]; check(!!debt, 'imported-partial-transfer-target');
    if (mode === 'receipts-only') {
      const allocation = before.settlements.find(row => row.id === settlementId).snapshot.calculation.find(row => row.invoiceId === debt.invoiceId);
      check(debt.settlementId === settlementId && allocation?.payerId === debt.toId && allocation.shares[debt.fromId] === debt.amountCents
        && !plan.baseline.invoices.some(row => row.id === debt.invoiceId), 'receipt-target-is-exact-labelled-copy-charge');
    }
    const fields = { id: `${prefix}-partial`, fromId: debt.fromId, toId: debt.toId, paidOn: testPaidOn, amountCents: partialCents,
      allocations: [{ obligationId: debt.id, amountCents: partialCents }], reference: reason, reason };
    await commit('resident', 'recordHistoricalTransfer', fields, { expected: 403, phase: 'resident-historical-authority-denied' });
    const payment = await commit('owner', 'recordHistoricalTransfer', fields);
    const repeated = await commit('owner', null, {}, { command: payment.command, phase: 'historical-exact-retry' });
    check(repeated.result.paymentId === payment.result.paymentId && (await balances()).find(row => row.id === debt.id)?.remainingCents === debt.remainingCents - partialCents, 'owner-reconciled-partial-once');
    await commit('owner', 'reverseTransfer', { paymentId: payment.result.paymentId, reason });
    check((await balances()).find(row => row.id === debt.id)?.remainingCents === debt.remainingCents, 'historical-reversal-restores-outstanding');
    const end = (await request('owner', '/api/backup')).state, savedPayment = end.payments.find(row => row.id === payment.result.paymentId);
    check(savedPayment.kind === 'owner-reconciled' && savedPayment.status === 'reversed' && savedPayment.history.length === 2
      && end.paymentAllocations.filter(row => row.paymentId === savedPayment.id).length === 1, 'historical-receipt-reversal-history-retained');
    check(hash(end.settlements.find(row => row.id === settlementId).snapshot) === snapshotHash, 'imported-snapshot-immutable-after-payment');
    check(originalRecordsPreserved(plan.baseline, end), 'every-original-record-unchanged');
    if (mode === 'receipts-only') {
      check(originalRecordsPreserved(before, end), 'every-existing-receipt-and-financial-record-unchanged');
      const added = name => end[name].filter(row => !before[name].some(previous => previous.id === row.id));
      check(Object.entries(before).filter(([, rows]) => Array.isArray(rows)).every(([name]) => ['payments', 'paymentAllocations', 'notifications', 'commandHistory'].includes(name) || added(name).length === 0)
        && added('payments').length === 1 && added('payments')[0].id === savedPayment.id
        && added('paymentAllocations').length === 1 && added('paymentAllocations')[0].paymentId === savedPayment.id
        && added('notifications').every(row => row.targetPaymentId === savedPayment.id)
        && added('commandHistory').length === 2 && added('commandHistory').every(row => row.commandId.startsWith(prefix))
        && revision === before.household.revision + 2, 'receipt-only-append-scope-exact');
      report.retainedTestRun = runId;
    }
    check(same(end.billingPeriods.find(row => row.id === periodId).sourceEvidence, period.sourceEvidence)
      && counts.every(row => end.attendance.find(item => item.id === row.id)?.days === row.days), 'test-copy-source-and-count-values-retained');
    check(end.attendance.filter(row => row.mode === 'calendar').length === before.attendance.filter(row => row.mode === 'calendar').length, 'no-invented-calendar-dates');
    const ownerEnd = await request('owner', '/api/v3/session'), residentEnd = await request('resident', '/api/v3/session');
    check(ownerEnd.household.revision === revision && residentEnd.household.revision === revision, 'independent-imported-saved-revision');
    report.counts.finalRevision = revision; report.counts.committedCommands = revision - before.household.revision;
    report.counts.testProviderPayments = end.payments.filter(row => invoiceIds.includes(row.invoiceId)).length;
    report.counts.testHistoricalReceipts = 1; report.snapshotSha256 = snapshotHash; report.status = 'passed'; return report;
  } catch (error) { report.status = 'failed'; report.failure = error instanceof Failure ? error.code : 'REVIEWED_TEST_COPY_OR_LOCAL_FAILURE'; return report; }
  finally { report.diagnostics = diagnosticSnapshot(); report.endedAt = now(); report.counts.requests = report.requests.length; report.counts.checks = report.checks.length; report.counts.passedChecks = report.checks.filter(row => row.passed).length; }
}

export async function runImportedVerification(options, { root = ROOT, env = process.env, loadEnv = process.loadEnvFile, fetcher = globalThis.fetch, log = console.log, pause, now } = {}) {
  const read = name => JSON.parse(readFileSync(resolve(root, name), 'utf8'));
  const settings = validateHostedTarget(read('wrangler.billing-v3-staging.jsonc'), read('wrangler.billing-v3-production.jsonc'), read(env.COLIVING_FIREBASE_CONFIG || '.private/firebase/firebase-staging.json'), env);
  const plan = JSON.parse(readFileSync(privateEvidencePath(root, options.planPath), 'utf8')); validateImportedTestPlan(plan);
  const output = privateEvidencePath(root, options.output); let descriptor;
  try { descriptor = openSync(output, 'wx', 0o600); } catch { throw new Error('Choose a new private evidence file; existing evidence was not overwritten.'); }
  let report;
  try {
    loadEnv(resolve(root, '.env'));
    const credentials = { owner: { email: env.COLIVING_STAGING_OWNER_EMAIL, password: env.COLIVING_STAGING_OWNER_PASSWORD }, resident: { email: env.COLIVING_STAGING_RESIDENT_EMAIL, password: env.COLIVING_STAGING_RESIDENT_PASSWORD } };
    report = await importedHostedJourney({ ...options, plan, settings, credentials, fetcher, pause, now, onProgress: log });
    writeFileSync(descriptor, JSON.stringify(report, null, 2) + '\n');
  } finally { closeSync(descriptor); }
  log(`Imported test-copy ${options.mode || 'preflight'}: ${report.status}; ${report.counts.passedChecks}/${report.counts.checks} checks. Committed test history is retained.`);
  return { report, exitCode: report.status === 'passed' ? 0 : 1 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const options = parseImportedArguments(process.argv.slice(2)); if (options.help) console.log(usage); else process.exitCode = (await superviseHostedCli({ name: 'imported-api', root: ROOT, output: options.output }, () => runImportedVerification(options))).exitCode; }
  catch { console.error('Imported verification stopped. Review the pinned config, private test-copy plan, credentials and new output path. No private details were printed.'); process.exitCode = 1; }
}
