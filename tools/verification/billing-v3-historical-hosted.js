// Current-baseline historical verification, promoted from the frozen study13
// historical-cohort/target modules. No migration, new copy or private imports.
import { readFileSync, openSync, writeFileSync, closeSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { HOSTED_V3_TARGET, validateHostedTarget } from './billing-v3-hosted.js';
import { privateEvidencePath } from './capture-cloud-cpu.js';
import { bodyLimitForPath } from './response-proof.js';
import { safeTraceId } from '../../apps/api/telemetry.js';
import { MODEL_CONTRACT, encodeRecord, decodeRecord } from '../../packages/billing-v3/storage-schema.js';
import { executeWorkflow, outstandingObligations } from '../../packages/billing-v3/workflow.js';
import { hash } from '../migration/billing-v3-operator.js';

import { historicalBudget } from './hosted-budget.js';
import { superviseHostedCli, freezeHostedWorkload, hostedCheckpoint, hostedTimeout } from './hosted-runtime.js';
import { readHostedJson, fetchHosted as fetchWithDeadline } from './hosted-http.js';
import { diagnosticSnapshot } from './hosted-diagnostics.js';

const fetchHosted = (fetcher, url, options, diagnostics) => fetchWithDeadline(fetcher, url, options, 20000, diagnostics);
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const fileHash = text => createHash('sha256').update(text).digest('hex');
const briefState = state => ({ revision: state.household.revision, sha256: hash(state) });
const modelHash = model => hash(Object.fromEntries(Object.entries(model).map(([key, value]) => [key, Array.isArray(value) ? [...value].sort((a, b) => a.id.localeCompare(b.id)) : value])));
const persisted = model => Object.fromEntries(Object.entries(model).map(([key, value]) => [key, !Object.hasOwn(MODEL_CONTRACT, key) ? value
  : key === 'household' ? decodeRecord(key, encodeRecord(key, value)) : value.map((row, index) => decodeRecord(key, encodeRecord(key, row, model.household.id, index)))]));
const runPattern = /^[a-z0-9][a-z0-9-]{0,29}$/;
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
class Failure extends Error {}
const stop = code => { throw new Failure(code); };
const usage = 'node tools/verification/billing-v3-historical-hosted.js --target PRIVATE_CURRENT_BASELINE_TARGET --output PRIVATE_NEW_EVIDENCE --run-id NEW_LABEL [--writes --test-paid-on YYYY-MM-DD] [--partial-cents 100] [--pace-ms 1100]. Default: read-only; pinned v3 staging only.';

export function parseHistoricalArguments(args) {
  const result = { mode: 'preflight', partialCents: 100, paceMs: 1100 }, seen = new Set();
  if (args.length === 1 && args[0] === '--help') return { help: true };
  for (let n = 0; n < args.length; n++) {
    const key = args[n]; if (seen.has(key)) throw Error(usage); seen.add(key);
    if (key === '--writes') { result.mode = 'writes'; continue; }
    if (!['--target', '--output', '--run-id', '--test-paid-on', '--partial-cents', '--pace-ms'].includes(key) || !args[n + 1] || args[n + 1].startsWith('--')) throw Error(usage);
    const value = args[++n];
    if (key === '--target') result.targetPath = value;
    if (key === '--output') result.output = value;
    if (key === '--run-id') result.runId = value;
    if (key === '--test-paid-on') result.testPaidOn = value;
    if (key === '--partial-cents') result.partialCents = /^\d+$/.test(value) ? Number(value) : NaN;
    if (key === '--pace-ms') result.paceMs = /^\d+$/.test(value) ? Number(value) : NaN;
  }
  if (!result.targetPath || !result.output || !runPattern.test(result.runId || '') || !Number.isSafeInteger(result.partialCents) || result.partialCents < 1 || result.partialCents > 10000
    || !Number.isInteger(result.paceMs) || result.paceMs < 0 || result.paceMs > 2000
    || result.mode === 'writes' && !validDate(result.testPaidOn) || result.testPaidOn !== undefined && !validDate(result.testPaidOn)) throw Error(usage);
  return result;
}

export function targetShape(value) {
  return value?.formatVersion === 1 && value.kind === 'current-v3-historical-cohort-target'
    && ['householdId', 'settlementId', 'periodId', 'runId'].every(key => typeof value[key] === 'string' && value[key])
    && ['settlementSha256', 'sourceMarkersSha256'].every(key => /^[a-f\d]{64}$/.test(value[key] || ''))
    && ['invoiceIds', 'billIds'].every(key => Array.isArray(value[key]) && value[key].length && new Set(value[key]).size === value[key].length
      && value[key].every(id => typeof id === 'string' && id));
}
export function historicalTarget(model, settlementId) {
  if (model.modelVersion !== 3 || model.household.writesPaused) stop('CURRENT_WRITABLE_STAGING_BASELINE_REQUIRED');
  const settlement = model.settlements.find(row => row.id === settlementId);
  if (!settlement || settlement.status !== 'published' || settlement.periodIds?.length !== 1 || !settlement.billIds?.length) stop('PUBLISHED_HISTORICAL_COPY_REQUIRED');
  const period = model.billingPeriods.find(row => row.id === settlement.periodIds[0]), marker = period?.sourceEvidence?.testOnly;
  if (marker?.label !== 'STAGING TEST COPY' || !marker.runId || !period.sourceEvidence.baseline) stop('LABELLED_HISTORICAL_COPY_REQUIRED');
  const bills = model.bills.filter(row => row.periodId === period.id), invoices = model.invoices.filter(row => row.periodId === period.id);
  if (!bills.length || bills.some(row => row.sourceKind !== 'workbook' || row.sourceEvidence?.testOnly?.runId !== marker.runId)
    || hash(bills.map(row => row.id).sort()) !== hash([...settlement.billIds].sort())) stop('COMPLETE_HISTORICAL_COPY_REQUIRED');
  if (!invoices.length || invoices.some(row => row.kind !== 'imported' || row.sourceEvidence?.testOnly?.runId !== marker.runId)
    || bills.some(bill => !invoices.some(invoice => invoice.id === bill.invoiceId))) stop('HISTORICAL_INVOICE_GROUPING_CHANGED');
  return { formatVersion: 1, kind: 'current-v3-historical-cohort-target', householdId: model.household.id, settlementId,
    settlementSha256: hash(settlement), periodId: period.id, runId: marker.runId,
    invoiceIds: invoices.map(row => row.id), billIds: bills.map(row => row.id),
    sourceMarkersSha256: hash({ period: period.sourceEvidence, invoices: invoices.map(row => [row.id, row.sourceEvidence]), bills: bills.map(row => [row.id, row.sourceEvidence]) }) };
}
export function validateHistoricalTarget(pinned, model) {
  if (!targetShape(pinned) || hash(historicalTarget(model, pinned.settlementId)) !== hash(pinned)) stop('PINNED_HISTORICAL_TARGET_CHANGED');
  return { eligible: true, testCopyOnly: true, currentRevision: model.household.revision };
}

async function boundedJson(response, path = '') {
  const value = await readHostedJson(response, { maxBytes: bodyLimitForPath(path, 'GET'), timeoutMs: 20000 });
  return { data: value, bytes: Buffer.byteLength(JSON.stringify(value)) };
}
// Genuine Firebase password sign-in and current-account lookup; tokens remain
// in memory and the deployed API independently validates their signatures.
async function signIn(credentials, settings, fetcher, now) {
  const credential = credentials?.owner;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(credential?.email || '') || typeof credential.password !== 'string' || !credential.password || credential.password.length > 10000) stop('STAGING_CREDENTIALS_REQUIRED');
  async function auth(action, body) {
    const response = await fetchHosted(fetcher, `https://identitytoolkit.googleapis.com/v1/accounts:${action}?key=${encodeURIComponent(settings.apiKey)}`, {
      method: 'POST', redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(hostedTimeout(15000)), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
      { role: 'owner', operation: action === 'lookup' ? 'firebase-account-lookup' : 'firebase-password-sign-in' });
    if (response.status !== 200) { void response.body?.cancel().catch(() => {}); stop('FIREBASE_SIGN_IN_REJECTED'); }
    return (await boundedJson(response)).data;
  }
  const signed = await auth('signInWithPassword', { email: credential.email, password: credential.password, returnSecureToken: true });
  let claims; try { claims = JSON.parse(Buffer.from(signed.idToken.split('.')[1], 'base64url').toString('utf8')); } catch { stop('INVALID_FIREBASE_RESPONSE'); }
  if (claims.iss !== `https://securetoken.google.com/${settings.projectId}` || claims.aud !== settings.projectId || claims.sub !== signed.localId
    || claims.email_verified !== true || String(claims.email).toLowerCase() !== credential.email.toLowerCase() || !Number.isSafeInteger(claims.exp)
    || claims.exp * 1000 < Date.parse(now()) + 15 * 60000) stop('VERIFIED_STAGING_EMAIL_REQUIRED');
  const account = await auth('lookup', { idToken: signed.idToken });
  if (account.users?.length !== 1 || account.users[0].localId !== claims.sub || account.users[0].disabled === true || account.users[0].emailVerified !== true
    || String(account.users[0].email).toLowerCase() !== credential.email.toLowerCase()) stop('VERIFIED_STAGING_EMAIL_REQUIRED');
  return signed.idToken;
}

export async function historicalHostedJourney({ targetPlan, mode = 'preflight', runId, testPaidOn, partialCents = 100, paceMs = 1100,
  settings, credentials, planSha256 = hash(targetPlan ?? null), fetcher = globalThis.fetch, now = () => new Date().toISOString(), pause = delay } = {}) {
  const report = { formatVersion: 1, kind: 'billing-v3-current-baseline-historical-api', environment: 'staging', mode, startedAt: now(), status: 'running',
    requests: [], checks: [], counts: {}, planSha256, retainedTestRun: runId };
  const check = (condition, id) => { report.checks.push({ id, passed: !!condition }); if (!condition) stop(id); };
  let actor, current, baseline, calls = 0;
  try {
    if (!['preflight', 'writes'].includes(mode) || !runPattern.test(runId || '') || mode === 'writes' && !validDate(testPaidOn)
      || !Number.isSafeInteger(partialCents) || partialCents < 1 || partialCents > 10000 || !Number.isInteger(paceMs) || paceMs < 0 || paceMs > 2000 || !targetShape(targetPlan)) stop('INVALID_HISTORICAL_OPTIONS');
    if (!Object.entries(HOSTED_V3_TARGET).every(([key, value]) => settings?.[key] === value) || !/^[A-Za-z0-9_-]{20,128}$/.test(settings?.apiKey || '')) stop('PINNED_STAGING_TARGET_REQUIRED');
    const budget = historicalBudget({ mode, paceMs }); report.verification = { budget }; freezeHostedWorkload(budget);
    const token = await signIn(credentials, settings, fetcher, now);
    async function request(path, { body, phase = 'read' } = {}) {
      if (!['/api/v3/startup?section=household', '/api/backup', '/api/v3/commands'].includes(path)
        || body && (mode !== 'writes' || !['recordHistoricalTransfer', 'reverseTransfer'].includes(body.type) || ![runId + '-c1', runId + '-c2'].includes(body.commandId))
        || ++calls > 12) stop('OUTSIDE_LABELLED_HISTORICAL_COHORT');
      if (calls > 1 && paceMs) await pause(paceMs);
      const entry = { phase, path: path.split('?')[0], method: body ? 'POST' : 'GET', action: body ? body.type : path === '/api/backup' ? 'backup' : 'read', expectedStatus: 200, startedAt: now() };
      report.requests.push(entry); hostedCheckpoint('historical-request', { completed: calls - 1, total: budget.counts.requests });
      try {
        const response = await fetchHosted(fetcher, settings.origin + path, { method: entry.method, redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(hostedTimeout(20000)),
          headers: { Authorization: 'Bearer ' + token, Origin: settings.origin, 'X-Coliving-Request': '1', 'X-Coliving-Trace': randomUUID(),
            ...(body ? { 'Content-Type': 'application/json', 'X-Coliving-Actor': actor } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) },
          { role: 'owner', operation: body ? 'historical-api-command' : path === '/api/backup' ? 'historical-owner-backup' : 'historical-owner-context' });
        entry.status = response.status; entry.traceId = safeTraceId(response.headers.get('X-Coliving-Trace'));
        const value = await boundedJson(response, path); entry.bytes = value.bytes;
        check(entry.status === 200 && !!entry.traceId, 'successful-traced-' + phase); return value.data;
      } finally { entry.endedAt = now(); if (entry.status === undefined) entry.status = 0; }
    }
    const context = await request('/api/v3/startup?section=household', { phase: 'owner-context' }); actor = context.actor;
    check(actor === context.household.primaryOwnerId && context.environment === 'staging' && !context.household.writesPaused, 'genuine-current-primary-owner');
    const initial = await request('/api/backup', { phase: 'pinned-current-baseline' }); check(initial.formatVersion === 3 && initial.source === 'shared-d1', 'complete-current-backup');
    baseline = current = initial.state; report.baseline = briefState(baseline);
    report.preconditions = validateHistoricalTarget(targetPlan, baseline); check(report.preconditions.eligible, 'exact-reviewed-copy-and-original-records');
    const m = targetPlan, settlements = baseline.settlements.filter(row => row.billIds.some(id => m.billIds.includes(id)));
    check(settlements.length === 1 && settlements[0].status === 'published' && hash(settlements[0].periodIds) === hash([m.periodId])
      && hash([...settlements[0].billIds].sort()) === hash([...m.billIds].sort()), 'exact-labelled-published-snapshot');
    const settlement = settlements[0], calculation = settlement.snapshot.calculation;
    check(calculation.length === m.invoiceIds.length && hash(calculation.map(row => row.invoiceId).sort()) === hash([...m.invoiceIds].sort())
      && calculation.every(row => row.billIds.every(id => m.billIds.includes(id)) && Object.values(row.shares).reduce((a, b) => a + b, 0) === row.amountCents
        && row.rooms.reduce((a, b) => a + b.amountCents, 0) === row.amountCents), 'exact-allocation-cents');
    check(calculation.every(row => { const providers = baseline.payments.filter(payment => payment.kind === 'provider' && payment.invoiceId === row.invoiceId && payment.status === 'confirmed');
      return providers.length === 1 && providers[0].id === row.providerPaymentId && providers[0].amountCents === row.amountCents && providers[0].fromId === row.payerId; }), 'exact-provider-funding');
    const debt = outstandingObligations(baseline).find(row => m.invoiceIds.includes(row.invoiceId) && row.kind === 'charge' && row.toId === actor && row.remainingCents > partialCents);
    const allocation = debt && calculation.find(row => row.invoiceId === debt.invoiceId);
    check(!!debt && debt.settlementId === settlement.id && baseline.invoices.find(row => row.id === debt.invoiceId)?.sourceEvidence?.testOnly?.label === 'STAGING TEST COPY'
      && allocation.payerId === debt.toId && allocation.shares[debt.fromId] === debt.amountCents, 'copy-only-partial-receipt-target');
    const prefix = 'STAGING-' + runId;
    check(!Object.values(baseline).some(rows => Array.isArray(rows) && rows.some(row => String(row.id).startsWith(prefix) || String(row.commandId || '').startsWith(runId))), 'unique-cohort-no-overwrite');
    if (mode === 'preflight') {
      const unchanged = (await request('/api/backup', { phase: 'preflight-verification' })).state;
      check(hash(unchanged) === hash(baseline), 'preflight-no-state-change'); report.after = briefState(unchanged); report.status = 'passed'; return report;
    }
    const reason = 'STAGING TEST COPY current-v3 ' + runId + ': illustrative verification; no historical cash assertion';
    const command = { householdId: baseline.household.id, commandId: runId + '-c1', expectedRevision: baseline.household.revision, type: 'recordHistoricalTransfer', id: prefix + '-receipt',
      fromId: debt.fromId, toId: debt.toId, paidOn: testPaidOn, amountCents: partialCents, allocations: [{ obligationId: debt.id, amountCents: partialCents }], reference: reason, reason };
    async function commit(body, phase) {
      const before = current; executeWorkflow(before, actor, body);
      const response = await request('/api/v3/commands', { body, phase }), backup = await request('/api/backup', { phase: phase + '-verification' });
      check(backup.formatVersion === 3 && backup.source === 'shared-d1', 'complete-backup-' + phase);
      const after = backup.state, receipt = after.commandHistory.find(row => row.commandId === body.commandId);
      check(!!receipt && after.household.revision === before.household.revision + 1 && response.receipt?.id === body.commandId && response.receipt.revision === after.household.revision, 'exact-revision-' + phase);
      const expected = executeWorkflow(before, actor, body, { now: () => receipt.occurredAt });
      check(modelHash(persisted(expected.state)) === modelHash(after) && hash(expected.result) === hash(response.data.result) && hash(receipt.resultJson) === hash(response.data.result), 'exact-persisted-state-and-result-' + phase);
      current = after; report.counts.committedCommands = current.household.revision - baseline.household.revision; return expected.result;
    }
    const saved = await commit(command, 'recordHistoricalTransfer');
    check(outstandingObligations(current).find(row => row.id === debt.id).remainingCents === debt.remainingCents - partialCents, 'exact-100-cent-partial-receipt');
    const beforeRetry = briefState(current), replay = await request('/api/v3/commands', { body: command, phase: 'exact-idempotent-retry' });
    const unchanged = (await request('/api/backup', { phase: 'retry-verification' })).state;
    check(replay.receipt?.id === command.commandId && replay.receipt.revision === beforeRetry.revision && hash(saved) === hash(replay.data.result) && hash(briefState(unchanged)) === hash(beforeRetry), 'exact-retry-no-state-or-result-change'); current = unchanged;
    await commit({ householdId: baseline.household.id, commandId: runId + '-c2', expectedRevision: current.household.revision, type: 'reverseTransfer', paymentId: saved.paymentId, reason }, 'reverseTransfer');
    check(outstandingObligations(current).find(row => row.id === debt.id).remainingCents === debt.remainingCents, 'original-debt-restored');
    check(current.payments.find(row => row.id === saved.paymentId).status === 'reversed', 'retained-reversal-history');
    for (const [name, rows] of Object.entries(baseline)) if (Array.isArray(rows)) check(rows.every(row => hash(row) === hash(current[name].find(next => next.id === row.id) || null)), 'preexisting-' + name + '-unchanged');
    const h1 = { ...baseline.household }, h2 = { ...current.household }; delete h1.revision; delete h2.revision;
    check(hash(h1) === hash(h2), 'household-settings-unchanged');
    const added = name => current[name].filter(row => !baseline[name].some(old => old.id === row.id));
    check(added('payments').length === 1 && added('paymentAllocations').length === 1 && added('commandHistory').length === 2
      && added('notifications').every(row => row.targetPaymentId === saved.paymentId)
      && Object.entries(baseline).filter(([, value]) => Array.isArray(value)).every(([name]) => ['payments', 'paymentAllocations', 'commandHistory', 'notifications'].includes(name) || added(name).length === 0), 'exact-append-only-scope');
    check(hash(current.settlements.find(row => row.id === settlement.id).snapshot) === hash(settlement.snapshot), 'immutable-snapshot');
    report.after = briefState(current); report.status = 'passed';
  } catch (error) { report.status = 'failed'; report.failure = error instanceof Failure ? error.message : 'CURRENT_BASELINE_HISTORICAL_FAILURE'; }
  finally { report.diagnostics = diagnosticSnapshot(); report.endedAt = now(); report.counts.requests = report.requests.length; report.counts.checks = report.checks.length; report.counts.passedChecks = report.checks.filter(row => row.passed).length; }
  return report;
}

export async function runHistoricalVerification(options, { root = ROOT, env = process.env, loadEnv = process.loadEnvFile, fetcher = globalThis.fetch, now, pause, log = console.log } = {}) {
  const read = name => JSON.parse(readFileSync(resolve(root, name), 'utf8'));
  const settings = validateHostedTarget(read('wrangler.billing-v3-staging.jsonc'), read('wrangler.billing-v3-production.jsonc'), read(env.COLIVING_FIREBASE_CONFIG || '.private/firebase/firebase-staging.json'), env);
  const targetText = readFileSync(privateEvidencePath(root, options.targetPath), 'utf8'), targetPlan = JSON.parse(targetText);
  if (!targetShape(targetPlan)) throw Error('A reviewed current-baseline historical target is required.');
  const output = privateEvidencePath(root, options.output); let descriptor;
  try { descriptor = openSync(output, 'wx', 0o600); } catch { throw Error('Choose a new private output; existing evidence was not overwritten.'); }
  let report;
  try {
    loadEnv(resolve(root, '.env'));
    const credentials = { owner: { email: env.COLIVING_STAGING_OWNER_EMAIL, password: env.COLIVING_STAGING_OWNER_PASSWORD } };
    report = await historicalHostedJourney({ ...options, targetPlan, planSha256: fileHash(targetText), settings, credentials, fetcher, now, pause });
    writeFileSync(descriptor, JSON.stringify(report, null, 2) + '\n');
  } finally { closeSync(descriptor); }
  log(`Current-baseline historical ${options.mode || 'preflight'}: ${report.status}; ${report.counts.passedChecks}/${report.counts.checks} checks. Test history is retained.`);
  return { report, exitCode: report.status === 'passed' ? 0 : 1 };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const options = parseHistoricalArguments(process.argv.slice(2)); if (options.help) console.log(usage); else process.exitCode = (await superviseHostedCli({ name: 'historical-api', root: ROOT, output: options.output }, () => runHistoricalVerification(options))).exitCode; }
  catch { console.error('Historical verification stopped. Review the staging config, private current-baseline target, credentials and new output path. No private details were printed.'); process.exitCode = 1; }
}
