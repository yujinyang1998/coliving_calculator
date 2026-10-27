import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { setTimeout as pause } from 'node:timers/promises';
import { HOSTED_V3_TARGET, validateHostedTarget } from '../../tools/verification/billing-v3-hosted.js';
import { residentProjectionIsPrivate } from './billing-v3-hosted-ui.mjs';
import { runtimeDirectory, browserExecutable, navigate } from './performance-pass-shared.mjs';
import { MODEL_CONTRACT, encodeRecord, decodeRecord } from '../../packages/billing-v3/storage-schema.js';
import { executeWorkflow, outstandingObligations } from '../../packages/billing-v3/workflow.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const PRIVATE = path.join(ROOT, '.private', 'development-capacity-20261026-01');
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
export const manualHash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(stable(value))).digest('hex');
const clone = value => structuredClone(value);
const roles = ['owner', 'resident'];
const day = (value, offset) => new Date(Date.parse(value + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
const month = (value, offset) => new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1 + offset, 1)).toISOString().slice(0, 7);
const fail = code => { throw new Error(code); };
const fingerprintFields = value => { const { commandId, expectedRevision, householdId, ...fields } = value; return fields; };
const usage = 'node tests/e2e/development-manual-cohort.mjs --phase manual-paced|manual-burst --run-id NEW_TAG --pins NEW_PRIVATE_PINS --output NEW_PRIVATE_JSON [--pace-ms 1100]';

export function manualArguments(args) {
  const result = { paceMs: 1100 }, seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (!['--phase', '--run-id', '--pins', '--output', '--pace-ms'].includes(key) || seen.has(key) || !args[i + 1]) throw new Error(usage);
    seen.add(key); result[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = args[++i];
  }
  result.paceMs = Number(result.paceMs);
  if (!['manual-paced', 'manual-burst'].includes(result.phase) || !/^[a-z0-9][a-z0-9-]{0,19}$/.test(result.runId || '')
    || !Number.isInteger(result.paceMs) || result.paceMs < 0 || result.paceMs > 5000 || !result.pins || !result.output) throw new Error(usage);
  for (const key of ['pins', 'output']) {
    result[key] = path.resolve(result[key]);
    if (!result[key].startsWith(PRIVATE + path.sep)) throw new Error('New development evidence directory required.');
  }
  return result;
}

/** Counts describe user intentions; post-save refreshes and fixture traffic are
 * separately visible, never subtracted from the account meter. */
export function manualProfile() {
  const visits = [{ kind: 'cold-login', section: 'home' }];
  for (let cycle = 0; cycle < 7; cycle++) for (const section of ['bills', 'attendance', 'balances', 'notifications', 'household', 'home']) visits.push({ kind: 'navigation', section });
  visits.push({ kind: 'invoice-link', section: 'bills' }, { kind: 'balances-link', section: 'balances' }, { kind: 'reload', section: 'balances' },
    { kind: 'period-second', section: 'bills' }, { kind: 'period-return', section: 'bills' }, { kind: 'tab-refocus', section: 'bills' }, { kind: 'navigation', section: 'home' });
  const mutations = [
    ...['createInvoice', 'updateBill', 'correctProviderPayment', 'updateBill', 'correctProviderPayment'].map(type => ({ role: 'owner', type })),
    { role: 'resident', type: 'confirmAttendance' },
    ...['confirmAttendance', 'confirmAttendance', 'publishSettlement'].map(type => ({ role: 'owner', type })),
    ...Array.from({ length: 13 }, () => ({ role: 'resident', type: 'confirmAttendance' })),
    ...Array.from({ length: 6 }, () => [{ role: 'resident', type: 'recordTransfer' }, { role: 'owner', type: 'confirmTransfer' }, { role: 'owner', type: 'reverseTransfer' }]).flat()
  ];
  return { id: 'internal-development-v1', visits, mutations, expected: { navigationPerRole: { owner: 50, resident: 50 }, successfulCommandsPerRole: { owner: 20, resident: 20 } },
    setup: ['createInvoice', 'setPeriodChecklist'], recovery: ['exact-retry-after-real-response-discard', 'held-stale-command-and-explicit-review'], fingerprint: manualHash({ visits, mutations }) };
}

export function normalizeManualModel(model, { sortArrays = true } = {}) {
  return Object.fromEntries(Object.entries(model).map(([key, value]) => [key, !Object.hasOwn(MODEL_CONTRACT, key) ? value : key === 'household'
    ? decodeRecord(key, encodeRecord(key, value)) : (() => { const rows = value.map((row, ordinal) => decodeRecord(key, encodeRecord(key, row, model.household.id, ordinal))); return sortArrays ? rows.sort((a, b) => a.id.localeCompare(b.id)) : rows; })()]));
}
export function manualDifferences(before, after, prefix = '') {
  if (manualHash({ value: before }) === manualHash({ value: after })) return [];
  if (before && after && typeof before === 'object' && typeof after === 'object') {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap(key => manualDifferences(before[key], after[key], prefix ? `${prefix}.${key}` : key));
  }
  return [prefix];
}
export function manualPreservation(before, after) {
  const failures = [];
  for (const [name, rows] of Object.entries(before)) if (Array.isArray(rows)) {
    const current = new Map(after[name].map(row => [row.id, row]));
    if (rows.some(row => manualHash(row) !== manualHash(current.get(row.id) || null))) failures.push(name);
  }
  const previous = clone(before.household), current = clone(after.household), presets = previous.entryPresets || [];
  delete previous.revision; delete current.revision; delete previous.entryPresets; delete current.entryPresets;
  if (manualHash(previous) !== manualHash(current) || presets.some(row => manualHash(row) !== manualHash(after.household.entryPresets?.find(next => next.id === row.id) || null))) failures.push('household-settings');
  return { exactOriginalRows: failures.length === 0, failures };
}

/** A fresh current-state plan. No old imported-copy plan or historical ledger is
 * reused. Services/attendance lie strictly after existing calendar/bill dates. */
export function manualFixture(before, actors, runId, today) {
  if (before.modelVersion !== 3 || before.household.writesPaused || before.household.primaryOwnerId !== actors.owner
    || before.household.policies?.internet?.method !== 'equal-people') fail('CURRENT_WRITABLE_EQUAL_PEOPLE_BASELINE_REQUIRED');
  const participants = roles.map(role => actors[role]), people = participants.map(id => before.members.find(row => row.id === id));
  if (people.some(person => !person?.active || person.current === false) || new Set(participants).size !== 2) fail('CURRENT_DISTINCT_ACTORS_REQUIRED');
  const dates = [today, ...people.map(row => row.tenancyStart), ...before.bills.map(row => row.end), ...before.attendance.filter(row => row.mode === 'calendar').map(row => row.date)].filter(Boolean).sort();
  const start = day(dates.at(-1), 1), end = day(start, 2);
  if (people.some(row => row.tenancyEnd && row.tenancyEnd < end)) fail('UNUSED_ATTENDANCE_WINDOW_REQUIRED');
  const earliest = before.billingPeriods.map(row => row.start).filter(Boolean).sort()[0];
  if (!earliest) fail('SAVED_PERIOD_BASELINE_REQUIRED');
  let billingMonth = month(earliest, -1);
  while (before.billingPeriods.some(row => row.month === billingMonth)) billingMonth = month(billingMonth, -1);
  if (billingMonth < '1900-01' || end > '2100-12-31') fail('SUPPORTED_CALENDAR_RANGE_REQUIRED');
  const prefix = `STAGING-MANUAL-${runId}`, reference = `${prefix}; illustrative verification only; no money transferred`;
  if (Object.values(before).some(rows => Array.isArray(rows) && rows.some(row => String(row.id).startsWith(prefix) || String(row.commandId || '').startsWith(prefix)))) fail('FRESH_RUN_ID_REQUIRED');
  return { prefix, reference, month: billingMonth, periodId: `month-${billingMonth}`, start, end, paidOn: today, participants,
    seedInvoiceId: prefix + '-seed-invoice', seedBillId: prefix + '-seed-bill', userBillId: null, userInvoiceId: null, paymentIds: [] };
}

export function setupManualCommands(before, fixture, owner) {
  const command = (index, type, fields) => ({ householdId: before.household.id, commandId: fixture.prefix + '-setup-' + index, expectedRevision: before.household.revision + index - 1, type, ...fields });
  return [command(1, 'createInvoice', { invoice: { id: fixture.seedInvoiceId, billingMonth: fixture.month, payerId: owner, paidOn: fixture.paidOn, reference: fixture.reference,
    bills: [{ id: fixture.seedBillId, category: 'internet', amount: '0.02', method: 'equal-people', taxBasis: 'inclusive', start: fixture.start, end: fixture.end, participantIds: fixture.participants }] } }),
  command(2, 'setPeriodChecklist', { periodId: fixture.periodId, categories: ['internet'], reason: fixture.reference })];
}

async function waitUntil(test, code, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (test()) return; await pause(20); }
  fail(code);
}
async function ready(page, section) {
  await page.waitForFunction(section => document.querySelector('.v3-shell[data-load-state="ready"][data-content-ready="true"] .v3-main h1')?.textContent.trim().toLowerCase() === section
    && !document.querySelector('.v3-content')?.disabled, section, { timeout: 60000 });
}
async function formState(page) {
  return page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i); if (key.startsWith('coliving-billing-v3:staging:')) return JSON.parse(localStorage.getItem(key))?.draft; }
    return null;
  });
}
async function chooseMonth(page, value) {
  await page.locator('.composer').getByRole('button', { name: /^Billing month:/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose billing month', exact: true }), target = Number(value.slice(0, 4));
  for (let i = 0; i < 210; i++) {
    const displayed = Number((await dialog.locator('.month-context').innerText()).match(/^\d{4}/)?.[0]);
    if (displayed === target) break;
    await dialog.locator(displayed > target ? '.p-datepicker-prev' : '.p-datepicker-next').click();
    if (i === 209) fail('BILLING_MONTH_NOT_REACHABLE');
  }
  await dialog.locator('.p-monthpicker-month').nth(Number(value.slice(5)) - 1).click();
  await dialog.waitFor({ state: 'hidden' });
}

async function nativeManualBrowser(runtime, executablePath, runId, role, headless) {
  const profile = fs.mkdtempSync(path.join(PRIVATE, `browser-profile-${runId}-${role}-`));
  const child = spawn(executablePath, ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-component-update',
    // These are the pinned Playwright runtime's ordinary rendering switches.
    // They keep background RAF/actionability running without focus emulation;
    // genuine hidden/visible tab events remain mandatory below.
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--allow-pre-commit-input',
    '--window-position=' + (role === 'owner' ? '32,32' : '1100,32'), ...(headless ? ['--headless=new'] : []), 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let diagnostic = '';
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('OWNED_BROWSER_START_TIMEOUT')), 30000);
    child.once('error', () => { clearTimeout(timer); reject(new Error('OWNED_BROWSER_START_FAILED')); });
    child.once('exit', () => { clearTimeout(timer); reject(new Error('OWNED_BROWSER_EXITED_BEFORE_CONNECTION')); });
    child.stderr.on('data', bytes => {
      diagnostic = (diagnostic + bytes.toString('utf8')).slice(-16000);
      const found = diagnostic.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-z\d-]+)/i);
      if (found) { clearTimeout(timer); resolve(found[1]); }
    });
  }).catch(cause => { child.kill(); throw cause; });
  // Supported noDefaults applies to the default context. Each identity gets its
  // own browser process and fresh profile; no primary focus override is added.
  const browser = await runtime.chromium.connectOverCDP(endpoint, { noDefaults: true });
  const context = browser.contexts()[0];
  if (!context) { child.kill(); fail('NATIVE_DEFAULT_CONTEXT_REQUIRED'); }
  return { browser, context, child, profile };
}

/** Exported for the account-meter wrapper. Loading this module never signs in,
 * starts a browser or contacts a remote service. Production targets are refused. */
export async function runManualCohort(options) {
  const profile = manualProfile(), pins = options.pinsData || JSON.parse(fs.readFileSync(options.pins, 'utf8'));
  const output = path.resolve(options.output);
  if (!output.startsWith(PRIVATE + path.sep)) fail('NEW_PRIVATE_OUTPUT_REQUIRED');
  const descriptor = fs.openSync(output, 'wx', 0o600), screenshots = output.slice(0, -5) + '-screenshots'; fs.mkdirSync(screenshots);
  const settings = options.settings || validateHostedTarget(JSON.parse(fs.readFileSync(path.join(ROOT, 'wrangler.billing-v3-staging.jsonc'), 'utf8')),
    JSON.parse(fs.readFileSync(path.join(ROOT, 'wrangler.billing-v3-production.jsonc'), 'utf8')), JSON.parse(fs.readFileSync(process.env.COLIVING_FIREBASE_CONFIG || path.join(ROOT, '.private/firebase/firebase-staging.json'), 'utf8')), process.env);
  const local = options.localHarness;
  if (settings.origin !== HOSTED_V3_TARGET.origin && !(local && /^http:\/\/127\.0\.0\.1:\d+$/.test(settings.origin))) fail('PINNED_STAGING_ONLY');
  if (local && !/^http:\/\/127\.0\.0\.1:\d+$/.test(settings.origin)) fail('SYNTHETIC_HARNESS_LOOPBACK_ONLY');
  if (!['manual-paced', 'manual-burst'].includes(options.phase)) fail('FIXED_MANUAL_PHASE_REQUIRED');
  const versionId = pins.deployment?.find(row => row.worker === HOSTED_V3_TARGET.worker)?.versionId;
  const report = { formatVersion: 1, kind: 'development-manual-cohort', profile: profile.id, phase: options.phase, runTag: options.runId, startedAt: new Date().toISOString(),
    artifact: pins.artifact || { ...pins.artifactByDeployment?.[versionId], sourceSha256: pins.appSourceManifestHash },
    scope: { ...pins.scope, accountId: pins.scope?.accountId || pins.scope?.account, environment: 'staging', scriptName: HOSTED_V3_TARGET.worker },
    deploymentId: versionId, sourcePinsSha256: manualHash(pins), profileSha256: profile.fingerprint,
    driverSha256: manualHash(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')), authenticationVerified: !local, validationOnly: !!local,
    paceMs: options.phase === 'manual-paced' ? options.paceMs ?? 1100 : 0, status: 'running',
    scopeNote: 'Two compiled UI identities, fixed 100 visits/40 unique successful user commands. Cold means fresh browser storage, not a proven server activation. Setup/support/retry/auth are extra and all remain metered. No original ledger row/settings edits, production transactions, reset or cleanup.',
    operations: [], requests: [], networkEvents: [], checks: [], screenshots: [], counts: { navigationPerRole: { owner: 0, resident: 0 }, successfulCommandsPerRole: { owner: 0, resident: 0 }, setupCommands: 0, retries: 0, conflicts: 0, blockedMutations: 0, javascriptErrors: 0, privacyFailures: 0 } };
  const check = (condition, id) => { report.checks.push({ id, passed: !!condition }); if (!condition) fail(id); };
  const save = () => { const json = JSON.stringify(report, null, 2); fs.writeSync(descriptor, json, 0, 'utf8'); fs.ftruncateSync(descriptor, Buffer.byteLength(json)); };
  const contexts = {}, pages = {}, sessions = {}, tokens = {}, latestPages = {}, active = {}, tasks = new Set(), eventRows = new Map(), accepted = new Map();
  let runtime, baseline, fixture, lastActivity = 0;
  const ownedBrowsers = [];
  const heldReleases = new Set();
  async function drain() { while (tasks.size) await Promise.all([...tasks]); }
  async function pace() { if (options.phase === 'manual-paced' && lastActivity) await pause(options.paceMs ?? 1100); lastActivity = Date.now(); }
  function network(request, role) {
    const url = new URL(request.url()); let kind, method;
    if (url.origin === settings.origin && url.pathname.startsWith('/api/')) { kind = 'application'; method = request.method() === 'GET' ? 'read' : url.pathname === '/api/v3/preview' ? 'preview' : 'command'; }
    else if (url.hostname === 'identitytoolkit.googleapis.com') { kind = 'identity'; method = url.pathname.endsWith('accounts:signInWithPassword') ? 'password' : url.pathname.endsWith('accounts:lookup') ? 'lookup' : 'sdk-other'; }
    else if (url.hostname === 'securetoken.googleapis.com') { kind = 'token'; method = 'exchange'; }
    if (kind) { const row = { kind, method, startedAt: new Date().toISOString(), endedAt: null, status: null, role }; report.networkEvents.push(row); eventRows.set(request, row); }
  }
  function remember(role, body, value, category = 'user') {
    check(value.receipt?.id === body.commandId && value.receipt.revision > body.expectedRevision && value.receipt.revision <= value.household.revision, 'verified-command-receipt');
    if (!accepted.has(body.commandId)) { accepted.set(body.commandId, { role, body: clone(body), value: clone(value), category }); if (category === 'user') report.counts.successfulCommandsPerRole[role]++; else report.counts.setupCommands++; }
  }
  function allowed(role, body, op) {
    if (!op || body.householdId !== baseline?.household.id || body.type !== op.type) return false;
    if (body.type === 'createInvoice') return role === 'owner' && body.invoice?.reference === fixture.reference && body.invoice.billingMonth === fixture.month && body.invoice.bills?.length === 1
      && body.invoice.bills[0].category === 'internet' && body.invoice.bills[0].amount === '20.00' && manualHash([...body.invoice.bills[0].participantIds].sort()) === manualHash([...fixture.participants].sort());
    if (body.type === 'updateBill') return body.billId === fixture.userBillId && ['12.00', '20.00'].includes(body.patch?.amount) && body.reason === fixture.reference;
    if (body.type === 'correctProviderPayment') return body.paymentId === op.paymentId && body.reason === fixture.reference && body.payerId === sessions.owner.actor;
    if (body.type === 'confirmAttendance') return body.memberId === sessions[role].actor && body.start === fixture.start && body.end === fixture.end && body.absentDates.every(value => value >= fixture.start && value <= fixture.end);
    if (body.type === 'publishSettlement') return role === 'owner' && manualHash([...body.review?.billIds || []].sort()) === manualHash([fixture.seedBillId, fixture.userBillId].sort());
    if (body.type === 'recordTransfer') return role === 'resident' && body.toId === sessions.owner.actor && body.reference === fixture.reference && body.allocations?.length === 1 && body.allocations[0].obligationId === fixture.debtId && body.allocations[0].amountCents === 100;
    return ['confirmTransfer', 'reverseTransfer'].includes(body.type) && fixture.paymentIds.includes(body.paymentId) && (body.type !== 'reverseTransfer' || body.reason === fixture.reference);
  }
  async function attach(role) {
    const owned = await nativeManualBrowser(runtime, options.executablePath || browserExecutable, options.runId, role, options.headless === true);
    ownedBrowsers.push(owned); const { browser, context } = owned;
    report.browserVersion ||= browser.version();
    contexts[role] = context;
    if (process.env.CAPACITY_NETWORK_EVENTS_FILE) {
      const observe = options.observeBrowserContext || globalThis.__capacityObserveBrowserContext;
      if (typeof observe !== 'function') fail('PRELOADED_BROWSER_NETWORK_OBSERVER_REQUIRED');
      observe(context, { role });
    }
    if (local) await local.configureContext(context, role);
    await context.route(url => url.origin === settings.origin && url.pathname.startsWith('/api/'), async route => {
      const request = route.request(), url = new URL(request.url());
      if (request.method() === 'GET') return route.continue();
      if (url.pathname === '/api/v3/preview' && role === 'owner' && active[role]?.type === 'publishSettlement') return route.continue();
      const op = active[role], body = request.postDataJSON();
      if (url.pathname !== '/api/v3/commands' || !allowed(role, body, op)) { report.counts.blockedMutations++; return route.abort('blockedbyclient'); }
      op.attempts.push(body); op.requested?.();
      if (op.hold) { await op.hold; op.hold = null; }
      if (op.drop) {
        op.drop = false; const response = await route.fetch({ maxRedirects: 0, timeout: 30000 });
        const row = eventRows.get(request); if (row) Object.assign(row, { endedAt: new Date().toISOString(), status: response.status(), delivery: 'intentionally-discarded-response' });
        const value = await response.json(); check(response.status() === 200, 'real-response-committed-before-discard'); remember(role, body, value);
        report.requests.push({ role, category: 'retry-original-discard', phase: 'manual-response-discard-original', method: 'POST', path: '/api/v3/commands', expectedStatus: 200,
          action: body.type, status: response.status(), traceId: response.headers()['x-coliving-trace'] || null, commandSha256: manualHash(body), startedAt: row?.startedAt, endedAt: row?.endedAt });
        return route.abort('failed');
      }
      return route.continue();
    });
    const page = context.pages()[0] || await context.newPage(); pages[role] = page;
    await page.setViewportSize({ width: role === 'owner' ? 1280 : 390, height: role === 'owner' ? 900 : 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    page.setDefaultTimeout(30000); page.setDefaultNavigationTimeout(60000);
    page.on('request', request => network(request, role));
    page.on('requestfailed', request => { const row = eventRows.get(request); if (row && !row.endedAt) Object.assign(row, { endedAt: new Date().toISOString(), status: 0 }); });
    page.on('pageerror', () => { report.counts.javascriptErrors++; });
    page.on('response', response => {
      const request = response.request(), row = eventRows.get(request);
      if (row) Object.assign(row, { endedAt: new Date().toISOString(), status: response.status() });
      const url = new URL(response.url()); if (url.origin !== settings.origin || !url.pathname.startsWith('/api/')) return;
      const op = active[role];
      const task = (async () => {
        const value = await response.json(), body = request.method() === 'POST' ? request.postDataJSON() : null;
        const safe = { role, category: op ? 'user-support' : 'navigation-support', phase: 'manual-user-support', path: url.pathname, method: request.method(), expectedStatus: 200,
          action: body?.type || (url.pathname === '/api/backup' ? 'backup' : 'read'), status: response.status(), traceId: response.headers()['x-coliving-trace'] || null,
          startedAt: row?.startedAt, endedAt: row?.endedAt, ...(body?.commandId ? { commandSha256: manualHash(body) } : {}) }; report.requests.push(safe);
        if (value.apiVersion === 3 && response.status() === 200) {
          const auth = (await request.allHeaders()).authorization; if (auth?.startsWith('Bearer ')) tokens[role] = auth;
          sessions[role] = value;
          if (value.scope === 'startup') latestPages[role] = value;
          if (role === 'resident' && !residentProjectionIsPrivate(value)) report.counts.privacyFailures++;
        }
        if (url.pathname === '/api/v3/commands' && op) {
          op.responses.push({ status: response.status(), body, value, safe });
          if (response.status() === 200) remember(role, body, value);
        } else if (response.status() >= 400) fail('UNEXPECTED_READ_FAILURE');
      })().catch(cause => { report.observerFailure = cause.message; }).finally(() => tasks.delete(task)); tasks.add(task);
    });
    return page;
  }
  async function api(role, pathname, body, category) {
    const entry = { kind: 'application', method: body ? 'command' : 'read', role, startedAt: new Date().toISOString(), endedAt: null, status: null }; report.networkEvents.push(entry);
    const response = await fetch(settings.origin + pathname, { method: body ? 'POST' : 'GET', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(60000),
      headers: { authorization: tokens[role], Origin: settings.origin, 'X-Coliving-Request': '1', 'X-Coliving-Trace': randomUUID(), ...(body ? { 'Content-Type': 'application/json', 'X-Coliving-Actor': sessions[role].actor } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    Object.assign(entry, { status: response.status, endedAt: new Date().toISOString() });
    const value = await response.json(); report.requests.push({ role, category, phase: 'manual-' + category, path: pathname, method: body ? 'POST' : 'GET', expectedStatus: 200,
      action: body?.type || 'backup', status: response.status, traceId: response.headers.get('X-Coliving-Trace'), startedAt: entry.startedAt, endedAt: entry.endedAt });
    check(response.status === 200, 'successful-extra-' + category); if (body) remember(role, body, value, 'setup'); return value;
  }
  async function visit(role, spec, index) {
    await pace(); const page = pages[role], startedAt = new Date().toISOString(), from = report.networkEvents.length;
    let refocusRevalidated;
    if (spec.kind === 'cold-login') {
      await page.bringToFront(); await page.goto(settings.origin + '/#/'); await page.locator('#password-email-control').fill(options.credentials[role].email);
      await page.locator('#password-value-control').fill(options.credentials[role].password); await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    } else if (spec.kind === 'navigation') await navigate(page, spec.section);
    else if (spec.kind === 'invoice-link') await page.goto(settings.origin + '/#/pages/invoice-detail/index?invoiceId=' + encodeURIComponent(fixture.seedInvoiceId));
    else if (spec.kind === 'balances-link') await page.goto(settings.origin + '/#/pages/balances/index');
    else if (spec.kind === 'reload') await page.reload();
    else if (spec.kind === 'period-second' || spec.kind === 'period-return') {
      await navigate(page, 'bills'); await ready(page, 'bills');
      await page.getByLabel('Billing period', { exact: true }).selectOption(spec.kind === 'period-second' ? baseline.billingPeriods[0].id : fixture.periodId);
    } else {
      await page.evaluate(() => {
        globalThis.__manualFocusEvidence = [];
        const record = event => globalThis.__manualFocusEvidence.push({ event: event.type, trusted: event.isTrusted, visibility: document.visibilityState, focused: document.hasFocus() });
        window.addEventListener('focus', record); window.addEventListener('blur', record); document.addEventListener('visibilitychange', record);
      });
      // Actual tab activation, rather than a fabricated DOM event.
      const cdp = await contexts[role].newCDPSession(page);
      // Playwright enables focus emulation for every main frame by default;
      // remove that automation override before observing real browser events.
      await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
      const blank = await contexts[role].newPage(), blankCdp = await contexts[role].newCDPSession(blank);
      await blankCdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
      await blank.goto('about:blank'); await blank.bringToFront(); await pause(100);
      const background = await page.evaluate(() => ({ visibility: document.visibilityState, focused: document.hasFocus() }));
      await page.bringToFront(); await pause(100);
      const foreground = await page.evaluate(() => ({ visibility: document.visibilityState, focused: document.hasFocus(), events: globalThis.__manualFocusEvidence }));
      report.refocusEvidence ||= []; report.refocusEvidence.push({ role, background, foreground }); save();
      await blankCdp.detach(); await blank.close(); await cdp.detach();
      check(background.visibility === 'hidden' && foreground.visibility === 'visible'
        && foreground.events.some(row => row.event === 'visibilitychange' && row.trusted && row.visibility === 'hidden')
        && foreground.events.some(row => row.event === 'visibilitychange' && row.trusted && row.visibility === 'visible'), 'trusted-native-hidden-visible-transition');
      await waitUntil(() => report.networkEvents.slice(from).some(row => row.role === role && row.kind === 'application'), 'REAL_TAB_REFOCUS_DID_NOT_REVALIDATE', 5000);
      refocusRevalidated = true;
    }
    await ready(page, spec.section); await drain(); report.counts.navigationPerRole[role]++;
    report.operations.push({ category: 'navigation', role, index, kind: spec.kind, section: spec.section, startedAt, endedAt: new Date().toISOString(),
      ...(refocusRevalidated === undefined ? {} : { refocusRevalidated, explicitRefreshFallback: !refocusRevalidated }) }); report.lastOperationAt = new Date().toISOString(); save();
  }
  async function support(role, section) { await pages[role].bringToFront(); await navigate(pages[role], section); await ready(pages[role], section); await drain(); }
  async function submit(role, type, trigger, extra = {}) {
    await pace(); const page = pages[role], op = { type, attempts: [], responses: [], ...extra }; active[role] = op;
    const startedAt = new Date().toISOString();
    try {
      await trigger();
      if (extra.drop) {
        await page.getByRole('button', { name: 'Retry same save', exact: true }).first().waitFor(); const saved = await formState(page);
        check(saved.pending?.commandId === op.attempts[0]?.commandId && manualHash(saved.pending) === manualHash(op.attempts[0]), 'lost-response-retains-exact-pending-command');
        report.counts.retries++; await page.getByRole('button', { name: 'Retry same save', exact: true }).first().click();
      }
      await waitUntil(() => op.responses.length || report.observerFailure, 'COMMAND_RESPONSE_NOT_OBSERVED');
      if (op.responses.at(-1)?.status === 409) {
        report.counts.conflicts++; const denied = op.responses.at(-1), saved = await formState(page), rejected = denied.body;
        check(saved.pendingRejected && saved.pending?.commandId === rejected.commandId && manualHash(saved.pendingFields) === manualHash(fingerprintFields(rejected)), 'stale-response-retains-command-and-fields');
        const reviewed = saved.attendance?.reviewedRevision;
        await page.getByRole('button', { name: 'Reload saved records', exact: true }).first().click(); await ready(page, 'attendance');
        const loaded = await formState(page); check(loaded.pending?.commandId === rejected.commandId && loaded.attendance?.reviewedRevision === reviewed, 'reload-does-not-rebase-retained-review');
        await page.getByRole('button', { name: 'I reviewed my retained entries', exact: true }).first().click();
        check(!(await formState(page)).pending, 'explicit-review-releases-rejected-command');
        const count = op.responses.length; await trigger(); await waitUntil(() => op.responses.length > count, 'REVIEWED_COMMAND_RESPONSE_NOT_OBSERVED');
        check(op.responses.at(-1).body.commandId !== rejected.commandId, 'reviewed-submission-uses-new-identity');
        denied.safe.phase = 'manual-stale-attendance-denied'; denied.safe.expectedStatus = 409;
        denied.safe.recovery = { retainedFields: true, reloadPreservedReview: true, explicitReview: true, newSubmissionIdentity: true };
      }
      check(op.responses.at(-1)?.status === 200 && !report.observerFailure, 'successful-user-' + type);
      await page.getByText('Saved to the shared household.', { exact: true }).waitFor(); await drain();
      if (extra.drop) check(op.attempts.length === 2 && manualHash(op.attempts[0]) === manualHash(op.attempts[1]), 'same-save-exact-wire-retry');
      const result = op.responses.at(-1).value.data.result;
      report.operations.push({ category: 'mutation', role, action: type, startedAt, endedAt: new Date().toISOString(), attempts: op.attempts.length,
        fieldsSha256: manualHash(fingerprintFields(op.responses.at(-1).body)), commandSha256: manualHash(op.responses.at(-1).body) }); report.lastOperationAt = new Date().toISOString(); save(); return result;
    } finally { delete active[role]; }
  }
  async function attendanceForm(role, away) {
    await support(role, 'attendance'); const page = pages[role];
    if (role === 'owner') await page.getByLabel('Resident', { exact: true }).selectOption(sessions.owner.actor);
    await page.locator('#v3-attendance-start-control').fill(fixture.start); await page.locator('#v3-attendance-end-control').fill(fixture.end);
    await page.getByRole('button', { name: 'Load saved attendance for these dates', exact: true }).click(); await ready(page, 'attendance');
    await page.getByRole('button', { name: away ? 'Away every day' : 'Home every day', exact: true }).click();
  }
  try {
    if (!options.credentials) { process.loadEnvFile(path.join(ROOT, '.env')); options.credentials = { owner: { email: process.env.COLIVING_STAGING_OWNER_EMAIL, password: process.env.COLIVING_STAGING_OWNER_PASSWORD }, resident: { email: process.env.COLIVING_STAGING_RESIDENT_EMAIL, password: process.env.COLIVING_STAGING_RESIDENT_PASSWORD } }; }
    check(roles.every(role => options.credentials[role]?.password) && options.credentials.owner.email !== options.credentials.resident.email, 'distinct-password-identities');
    runtime = options.runtime || createRequire(path.join(runtimeDirectory, 'package.json'))('playwright');
    report.browserMode = options.headless ? 'headless' : 'headed-native-focus';
    for (const role of roles) await attach(role);
    for (const role of roles) await visit(role, profile.visits[0], 0);
    check(sessions.owner.environment === 'staging' && sessions.owner.household.id === sessions.resident.household.id && sessions.owner.actor === sessions.owner.household.primaryOwnerId
      && sessions.owner.actor !== sessions.resident.actor && sessions.resident.members.find(row => row.id === sessions.resident.actor)?.role === 'resident', 'independent-current-staging-roles');
    baseline = (await api('owner', '/api/backup', null, 'preservation-before')).state;
    report.before = { revision: baseline.household.revision, sha256: manualHash(baseline) };
    fixture = manualFixture(baseline, Object.fromEntries(roles.map(role => [role, sessions[role].actor])), options.runId, new Date().toISOString().slice(0, 10));
    for (const body of setupManualCommands(baseline, fixture, sessions.owner.actor)) await api('owner', '/api/v3/commands', body, 'fixture-setup');
    for (let index = 1; index < profile.visits.length; index++) {
      if (options.phase === 'manual-burst' && profile.visits[index].kind !== 'tab-refocus') await Promise.all(roles.map(role => visit(role, profile.visits[index], index)));
      else for (const role of roles) await visit(role, profile.visits[index], index);
    }
    const owner = pages.owner, resident = pages.resident;
    await support('owner', 'bills'); await owner.getByLabel('Billing period', { exact: true }).selectOption(fixture.periodId); await ready(owner, 'bills');
    await owner.getByRole('button', { name: 'Add bill', exact: true }).click(); const composer = owner.locator('.composer'); await composer.waitFor();
    await chooseMonth(owner, fixture.month); await ready(owner, 'bills');
    await composer.locator('#service-period-start-control').fill(fixture.start); await composer.locator('#service-period-end-control').fill(fixture.end);
    await composer.getByLabel('Category', { exact: true }).selectOption('internet'); await composer.getByLabel('Amount (SGD)', { exact: true }).fill('20.00');
    await composer.locator('summary').filter({ hasText: /^GST / }).click();
    const composerPeople = sessions.owner.members.filter(person => person.current !== false && person.active !== false);
    const participantButtons = composer.locator('.participant-list').getByRole('button');
    for (let index = 0; index < composerPeople.length; index++) {
      const person = composerPeople[index], form = await formState(owner);
      if (!fixture.participants.includes(person.id) && form.composer.participantIds.includes(person.id)) await participantButtons.nth(index).click();
    }
    check(manualHash([...(await formState(owner)).composer.participantIds].sort()) === manualHash([...fixture.participants].sort()), 'exact-two-reviewed-participants');
    await composer.locator('summary').filter({ hasText: 'Add reference (optional)' }).click(); await composer.getByLabel('Reference', { exact: true }).fill(fixture.reference);
    await composer.locator('#v3-invoice-paid-control').fill(fixture.paidOn);
    const created = await submit('owner', 'createInvoice', () => composer.getByRole('button', { name: 'Save bill', exact: true }).click(), { drop: true });
    fixture.userInvoiceId = created.invoiceId; fixture.userBillId = created.billIds[0];
    for (const amount of ['12.00', '20.00']) {
      await support('owner', 'bills'); await owner.locator('#v3-bill-' + fixture.userBillId).getByRole('button', { name: 'Edit', exact: true }).click();
      const edit = owner.getByRole('dialog', { name: 'Amend bill', exact: true }); await edit.getByLabel('Recorded amount', { exact: true }).fill(amount); await edit.getByLabel('Reason', { exact: true }).fill(fixture.reference);
      await submit('owner', 'updateBill', () => edit.getByRole('button', { name: 'Save amendment', exact: true }).click());
      const invoiceCard = owner.locator('section.card').filter({ has: owner.locator('#v3-invoice-' + fixture.userInvoiceId) });
      const payment = latestPages.owner.data.page.payments.find(row => row.billId === fixture.userBillId && row.kind === 'provider' && row.status === 'confirmed');
      await invoiceCard.getByRole('button', { name: /^Resolve payment mismatch/ }).click(); const provider = owner.getByRole('dialog', { name: 'Record provider payment', exact: true });
      await provider.getByLabel('Reason for correcting the payment', { exact: true }).fill(fixture.reference);
      await submit('owner', 'correctProviderPayment', () => provider.getByRole('button', { name: 'Save provider payment', exact: true }).click(), { paymentId: payment.id });
    }
    // Hold an already-prepared real wire command; the other genuine user saves
    // first. The resulting server conflict is recovered by explicit UI review.
    await attendanceForm('owner', true);
    let release, requested; const hold = new Promise(resolve => { release = resolve; heldReleases.add(resolve); }), observed = new Promise(resolve => { requested = resolve; });
    const held = submit('owner', 'confirmAttendance', () => owner.getByRole('button', { name: 'Save and confirm attendance', exact: true }).click(), { hold, requested });
    await observed; await attendanceForm('resident', true); await submit('resident', 'confirmAttendance', () => resident.getByRole('button', { name: 'Save and confirm attendance', exact: true }).click()); release(); await held;
    await attendanceForm('owner', false); await submit('owner', 'confirmAttendance', () => owner.getByRole('button', { name: 'Save and confirm attendance', exact: true }).click());
    await support('owner', 'home'); await owner.getByLabel('Billing period', { exact: true }).selectOption(fixture.periodId); await ready(owner, 'home');
    active.owner = { type: 'publishSettlement' }; await owner.getByRole('button', { name: 'Calculate split', exact: true }).click(); await owner.getByRole('button', { name: 'Publish settlement', exact: true }).waitFor(); delete active.owner;
    const published = await submit('owner', 'publishSettlement', () => owner.getByRole('button', { name: 'Publish settlement', exact: true }).click()); fixture.settlementId = published.settlementId;
    for (let i = 1; i < 14; i++) { await attendanceForm('resident', i % 2 === 0); await submit('resident', 'confirmAttendance', () => resident.getByRole('button', { name: 'Save and confirm attendance', exact: true }).click()); }
    for (let cycle = 0; cycle < 6; cycle++) {
      await support('resident', 'balances');
      const obligation = latestPages.resident.data.page.obligations.find(row => row.billId === fixture.userBillId && row.fromId === sessions.resident.actor && row.toId === sessions.owner.actor);
      check(obligation?.remainingCents === 1000, 'fixture-debt-restored-before-cycle'); fixture.debtId = obligation.id;
      const recipient = resident.locator('.balance-recipient').filter({ hasText: sessions.owner.members.find(row => row.id === sessions.owner.actor).name }); await recipient.getByRole('button', { name: 'Record transfer', exact: true }).click();
      const transfer = resident.getByRole('dialog', { name: 'Record an actual transfer', exact: true });
      for (const input of await transfer.locator('input[inputmode="decimal"]').all()) await input.fill('0');
      const transferDraft = await formState(resident), targetIndex = transferDraft.transfer.rows.findIndex(row => row.id === fixture.debtId);
      check(targetIndex >= 0, 'exact-fixture-debt-in-transfer-form');
      await transfer.locator('input[inputmode="decimal"]').nth(targetIndex).fill('1.00'); await transfer.getByLabel('Reference (optional)', { exact: true }).fill(fixture.reference);
      const paid = await submit('resident', 'recordTransfer', () => transfer.getByRole('button', { name: 'Save transfer', exact: true }).click()); fixture.paymentIds.push(paid.paymentId);
      await support('owner', 'balances'); const pending = owner.locator('#v3-pending .payment-row').filter({ hasText: fixture.reference });
      await submit('owner', 'confirmTransfer', () => pending.getByRole('button', { name: 'Confirm receipt', exact: true }).click());
      const displayedHistory = latestPages.owner.data.page.payments.filter(row => row.kind !== 'provider' && row.status !== 'pending');
      const paymentIndex = displayedHistory.findIndex(row => row.id === paid.paymentId); check(paymentIndex >= 0, 'exact-fixture-payment-in-displayed-history');
      const history = owner.locator('section.card').filter({ has: owner.getByRole('heading', { name: 'Payment history', exact: true }) }).locator('.payment-row').nth(paymentIndex);
      await history.getByRole('button', { name: 'Reverse receipt', exact: true }).click();
      const correction = owner.getByRole('dialog', { name: 'Review correction', exact: true }); await correction.getByLabel('Reason', { exact: true }).fill(fixture.reference);
      await submit('owner', 'reverseTransfer', () => correction.getByRole('button', { name: 'Save correction', exact: true }).click());
    }
    for (const role of roles) { await support(role, 'balances'); const filename = `${role}-final.png`; await pages[role].screenshot({ path: path.join(screenshots, filename), fullPage: true }); report.screenshots.push(filename); }
    const after = (await api('owner', '/api/backup', null, 'preservation-after')).state;
    let expected = baseline;
    for (const entry of accepted.values()) {
      const receipt = after.commandHistory.find(row => row.commandId === entry.body.commandId); check(!!receipt, 'all-accepted-commands-have-immutable-receipts');
      const next = executeWorkflow(expected, entry.body.type === 'setPeriodChecklist' ? sessions.owner.actor : sessions[entry.role].actor, entry.body, { now: () => receipt.occurredAt }).state;
      // The next command reads persisted records. Preserve nested JSON evidence
      // exactly; only the existing top-level SQL codec is applied each time.
      expected = normalizeManualModel(next, { sortArrays: false });
    }
    report.after = { revision: after.household.revision, sha256: manualHash(after) }; report.preservation = manualPreservation(baseline, after);
    report.replayFieldDifferences = manualDifferences(normalizeManualModel(expected), normalizeManualModel(after));
    check(manualHash(normalizeManualModel(expected)) === manualHash(normalizeManualModel(after)), 'complete-persisted-state-equals-exact-workflow');
    check(report.preservation.exactOriginalRows, 'all-original-rows-source-snapshots-and-settings-exact');
    check(after.household.revision - baseline.household.revision === 42 && report.counts.setupCommands === 2, 'exact40user-plus2setup-revisions');
    check(manualHash(report.counts.navigationPerRole) === manualHash(profile.expected.navigationPerRole) && manualHash(report.counts.successfulCommandsPerRole) === manualHash(profile.expected.successfulCommandsPerRole), 'fixed-per-user-operation-counts');
    check(fixture.paymentIds.every(id => after.payments.find(row => row.id === id)?.status === 'reversed') && outstandingObligations(after).find(row => row.id === fixture.debtId)?.remainingCents === 1000, 'all-six-test-receipts-reversed-and-debt-restored');
    check(!report.observerFailure && !report.counts.blockedMutations && !report.counts.javascriptErrors && !report.counts.privacyFailures && report.counts.retries === 1 && report.counts.conflicts === 1, 'complete-browser-private-recovery-checks');
    report.status = 'passed';
  } catch (cause) {
    report.status = 'failed'; report.failure = cause.message;
    for (const role of roles) if (pages[role]) { const filename = role + '-failure.png'; await pages[role].screenshot({ path: path.join(screenshots, filename), fullPage: true }).then(() => report.screenshots.push(filename)).catch(() => {}); }
  } finally {
    for (const release of heldReleases) release();
    for (const owned of ownedBrowsers) {
      try { const cdp = await owned.browser.newBrowserCDPSession(); await cdp.send('Browser.close'); } catch {}
      await owned.browser.close().catch(() => {});
      if (owned.child.exitCode === null) await Promise.race([new Promise(resolve => owned.child.once('exit', resolve)), pause(5000)]);
      if (owned.child.exitCode === null) owned.child.kill();
      // Only a freshly-created browser profile under this new evidence root is
      // transient. Household evidence, screenshots and failed runs stay intact.
      const absolute = path.resolve(owned.profile);
      if (absolute.startsWith(PRIVATE + path.sep) && path.basename(absolute).startsWith('browser-profile-')) {
        try { fs.rmSync(absolute, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { report.temporaryProfileCleanupPending = true; }
      }
    }
    await drain();
    for (const row of report.networkEvents) if (!row.endedAt) { row.endedAt = new Date().toISOString(); row.status = 0; }
    const application = report.networkEvents.filter(row => row.kind === 'application'), identity = report.networkEvents.filter(row => row.kind === 'identity'), token = report.networkEvents.filter(row => row.kind === 'token');
    report.auth = { complete: true, authenticatedApiRequests: application.length, serverAccountLookups: application.length, sdkIdentityQueries: identity.length, sdkTokenExchanges: token.length, passwordLogins: identity.filter(row => row.method === 'password').length };
    report.counts.apiRequests = application.length; report.counts.SDKcalls = identity.length + token.length; report.counts.passwordLogins = report.auth.passwordLogins;
    report.endedAt = new Date().toISOString(); save(); fs.closeSync(descriptor);
    for (const role of roles) delete tokens[role];
  }
  return report;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const report = await runManualCohort(manualArguments(process.argv.slice(2))); console.log(JSON.stringify({ status: report.status, phase: report.phase, counts: report.counts, failure: report.failure })); if (report.status !== 'passed') process.exitCode = 1; }
  catch (cause) { console.error('Manual cohort setup stopped: ' + cause.message); process.exitCode = 1; }
}
