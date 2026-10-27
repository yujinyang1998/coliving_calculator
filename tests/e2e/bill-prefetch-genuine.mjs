// Real Firebase SDK password sign-in and existing staging API, with two frozen
// client builds served locally. This is not a candidate hosted deployment.
// Responses and credentials stay in memory; evidence contains timings/hashes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import { HOSTED_V3_TARGET, validateHostedTarget } from '../../tools/verification/billing-v3-hosted.js';
import { buildManifest } from './performance-pass-local.mjs';
import { hash, summary, runtimeDirectory, browserExecutable } from './performance-pass-shared.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const usage = 'node tests/e2e/bill-prefetch-genuine.mjs --baseline BUILD --candidate BUILD --output NEW_PRIVATE_DIRECTORY [--samples 1..10] [--warmups 0..3] [--width 1280|390] [--preserve-snapshot]';
const allowedApi = new Set(['/api/v3/startup', '/api/v3/period', '/api/backup']);
function optionsFor(args) {
  const options = { samples: 10, warmups: 2, width: 1280 }, seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === '--preserve-snapshot' && !seen.has(key)) { seen.add(key); options.preserveSnapshot = true; continue; }
    if (!['--baseline', '--candidate', '--output', '--samples', '--warmups', '--width'].includes(key) || seen.has(key) || !args[i + 1]) throw new Error(usage);
    seen.add(key); options[key.slice(2)] = args[++i];
  }
  for (const key of ['samples', 'warmups', 'width']) options[key] = Number(options[key]);
  if (!Number.isInteger(options.samples) || options.samples < 1 || options.samples > 10 || !Number.isInteger(options.warmups) || options.warmups < 0 || options.warmups > 3 || ![1280, 390].includes(options.width)) throw new Error(usage);
  for (const key of ['baseline', 'candidate', 'output']) { if (!options[key]) throw new Error(usage); options[key] = path.resolve(options[key]); }
  if (!options.output.startsWith(path.join(root, '.private') + path.sep)) throw new Error(usage);
  for (const key of ['baseline', 'candidate']) if (!fs.existsSync(path.join(options[key], 'index.html'))) throw new Error(usage);
  return options;
}
function loadPinnedConfig() {
  const read = name => JSON.parse(fs.readFileSync(path.resolve(root, name), 'utf8'));
  const variables = parseEnv(fs.readFileSync(path.join(root, '.env'), 'utf8'));
  const firebase = read('.private/firebase/firebase-staging.json');
  const settings = validateHostedTarget(read('wrangler.billing-v3-staging.jsonc'), read('wrangler.billing-v3-production.jsonc'), firebase, { ...process.env, ...variables });
  if (settings.origin !== HOSTED_V3_TARGET.origin) throw new Error('PINNED_STAGING_REQUIRED');
  const credentials = { email: variables.COLIVING_STAGING_OWNER_EMAIL, password: variables.COLIVING_STAGING_OWNER_PASSWORD };
  if (!credentials.email || !credentials.password) throw new Error('STAGING_OWNER_CREDENTIALS_REQUIRED');
  return { settings, firebase, credentials };
}
export function parseGenuineServerTiming(header) {
  const names = ['auth', 'firebase_lookup', 'repo_identity', 'd1', 'projection', 'serialization', 'app'];
  return String(header || '').split(',').flatMap(part => {
    const name = part.trim().match(/^([a-z_][a-z\d_-]*)(?:\s*;|$)/i)?.[1];
    const duration = part.match(/(?:^|;)\s*dur=([\d.]+)(?:\s*;|\s*$)/);
    const value = Number(duration?.[1]);
    return names.includes(name) && duration && Number.isFinite(value) && value >= 0 ? [{ name, duration: value }] : [];
  });
}

// Same readiness definitions as the local comparison: optional requests do not
// extend Home readiness. Unlike the local observer, the real clock is retained.
function installGenuineObserver() {
  const original = globalThis.fetch, observed = globalThis.__genuineBillTiming = { requests: [], loginAt: null, homeReadyAt: null, clickAt: null, formReadyAt: null };
  const usable = node => !!node && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0 && !node.matches(':disabled,[disabled]') && node.getAttribute('aria-disabled') !== 'true' && !node.closest('fieldset[disabled],[inert]');
  document.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target?.id === 'password-value-control') observed.loginAt = performance.now(); }, true);
  document.addEventListener('click', event => {
    const button = event.target?.closest('.v3-main .heading button,.v3-main .heading uni-button');
    if (button?.textContent.trim() === 'Add bill') observed.clickAt = performance.now();
  }, true);
  globalThis.fetch = async (...args) => {
    const url = new URL(typeof args[0] === 'string' ? args[0] : args[0].url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return original(...args);
    const record = { scope: url.pathname.split('/').at(-1), startedMs: performance.now(), completedMs: null, status: null, bytes: 0 };
    observed.requests.push(record);
    try {
      const response = await original(...args), body = await response.clone().text();
      record.completedMs = performance.now(); record.status = response.status; record.bytes = new TextEncoder().encode(body).length;
      record.serverTiming = globalThis.__parseGenuineServerTiming(response.headers.get('Server-Timing'));
      return response;
    } catch (cause) { record.completedMs = performance.now(); record.status = 0; throw cause; }
  };
  function frame() {
    const shell = document.querySelector('.v3-shell'), content = shell?.querySelector('.v3-content');
    const ready = shell?.getAttribute('data-load-state') === 'ready' && usable(content);
    const title = shell?.querySelector('.v3-main h1')?.textContent.trim().toLowerCase();
    const add = shell?.querySelector('.v3-main .heading button,.v3-main .heading uni-button');
    if (observed.loginAt !== null && observed.homeReadyAt === null && ready && title === 'home' && usable(add)) observed.homeReadyAt = performance.now();
    const amount = document.querySelector('.composer input[aria-label="Amount (SGD)"]');
    if (observed.clickAt !== null && observed.formReadyAt === null && ready && usable(amount)) observed.formReadyAt = performance.now();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
const observerSource = () => `globalThis.__parseGenuineServerTiming=(${parseGenuineServerTiming.toString()});(${installGenuineObserver.toString()})();`;

async function limitedBody(response, request) {
  if (!response.body) throw new Error('EMPTY_UPSTREAM_RESPONSE');
  const limit = request?.method === 'GET' && request.url === HOSTED_V3_TARGET.origin + '/api/backup' ? 16 * 1024 * 1024 : 8 * 1024 * 1024;
  const reader = response.body.getReader(), parts = []; let length = 0;
  while (true) {
    const { value, done } = await reader.read(); if (done) break;
    length += value.length; if (length > limit) { void reader.cancel().catch(() => {}); throw new Error('UPSTREAM_RESPONSE_TOO_LARGE'); }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}
function approvedToken(authorization, settings, email) {
  if (!/^Bearer [A-Za-z0-9._-]{100,8192}$/.test(authorization || '')) throw new Error('FIREBASE_TOKEN_REQUIRED');
  const claims = JSON.parse(Buffer.from(authorization.slice(7).split('.')[1], 'base64url').toString('utf8'));
  if (claims.aud !== settings.projectId || claims.iss !== `https://securetoken.google.com/${settings.projectId}` || claims.email_verified !== true
    || String(claims.email).toLowerCase() !== email.toLowerCase() || !Number.isSafeInteger(claims.exp) || claims.exp * 1000 < Date.now() + 60000) throw new Error('PINNED_VERIFIED_OWNER_TOKEN_REQUIRED');
  return authorization;
}
export async function localProxy(directory, configuration, label, report, preservationDirectory, { fetcher = globalThis.fetch } = {}) {
  const { settings, credentials } = configuration, manifest = buildManifest(directory);
  if (settings.origin !== HOSTED_V3_TARGET.origin) throw new Error('PINNED_STAGING_REQUIRED');
  const scripts = Object.keys(manifest).filter(name => name.endsWith('.js')).map(name => fs.readFileSync(path.join(directory, name), 'utf8')).join('\n');
  if (![configuration.firebase.apiKey, configuration.firebase.projectId, configuration.firebase.appId].every(value => scripts.includes(value))) throw new Error('REAL_PINNED_FIREBASE_BUILD_REQUIRED');
  let lastAuthorization = '', identity;
  const privateCatalog = [];
  const pending = new Set();
  async function upstream(route, authorization, phase) {
    authorization = approvedToken(authorization, settings, credentials.email);
    const target = new URL(route, settings.origin);
    if (target.origin !== settings.origin || !allowedApi.has(target.pathname) || target.hash) throw new Error('APP_READ_NOT_ALLOWLISTED');
    const record = { variant: label, phase, scope: target.pathname === '/api/backup' ? 'backup' : target.pathname.split('/').at(-1),
      selectorSha256: hash([...target.searchParams.entries()].sort()), startedAt: new Date().toISOString(), endedAt: null, wallMs: null, status: null, bytes: 0 };
    report.proxyRequests.push(record); const started = performance.now();
    if (preservationDirectory) privateCatalog.push({ variant: label, phase, role: 'owner', scope: record.scope, path: target.pathname,
      parameters: Object.fromEntries([...target.searchParams].filter(([key]) => ['section', 'periodId', 'billId', 'invoiceId'].includes(key))), selectorSha256: record.selectorSha256 });
    let response, body;
    try {
      response = await fetcher(target, { method: 'GET', credentials: 'omit', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(60000),
        headers: { Authorization: authorization, 'X-Coliving-Request': '1', Origin: settings.origin } });
      body = await limitedBody(response, { url: target.href, method: 'GET' }); record.status = response.status; record.bytes = body.length;
      record.responseSha256 = hash(body); record.traceSha256 = hash(response.headers.get('X-Coliving-Trace') || '');
      if (response.status !== 200) report.counters.apiErrors++;
      if (response.status === 200 && target.pathname !== '/api/backup') {
        const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)), member = value.members?.find(row => row.id === value.actor);
        if (value.apiVersion !== 3 || value.environment !== 'staging' || !value.household?.id || !Number.isSafeInteger(value.household.revision)
          || member?.role !== 'owner' || member.active === false || value.household.primaryOwnerId !== value.actor) throw new Error('PINNED_OWNER_RESPONSE_REQUIRED');
        const nextIdentity = hash([value.environment, value.household.id, value.actor]);
        if (identity && identity !== nextIdentity) throw new Error('HOUSEHOLD_IDENTITY_CHANGED');
        identity = nextIdentity; lastAuthorization = authorization;
        record.revision = value.household.revision; record.identitySha256 = identity;
      }
      return { response, body };
    } catch { record.status ??= 0; report.counters.proxyFailures++; throw new Error('PINNED_STAGING_READ_FAILED'); }
    finally { record.endedAt = new Date().toISOString(); record.wallMs = performance.now() - started; }
  }
  const server = http.createServer((request, response) => {
    const task = (async () => {
      const target = new URL(request.url, 'http://127.0.0.1');
      if (target.pathname.startsWith('/api/')) {
        if (request.method !== 'GET' || !allowedApi.has(target.pathname)) {
          report.counters.blockedAppRequests++; response.writeHead(405).end(); return;
        }
        try {
          const value = await upstream(target.pathname + target.search, request.headers.authorization, 'application');
          response.writeHead(value.response.status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'server-timing': value.response.headers.get('Server-Timing') || '' });
          response.end(value.body);
        } catch { response.writeHead(502, { 'content-type': 'application/json' }).end('{"error":"Read-only staging probe failed","code":"PROBE_FAILED"}'); }
        return;
      }
      if (request.method !== 'GET') { report.counters.blockedAppRequests++; response.writeHead(405).end(); return; }
      const relative = decodeURIComponent(target.pathname).replace(/^\/+/, '') || 'index.html';
      if (!Object.hasOwn(manifest, relative)) { response.writeHead(404).end(); return; }
      const file = path.join(directory, relative), type = relative.endsWith('.js') ? 'text/javascript' : relative.endsWith('.css') ? 'text/css' : relative.endsWith('.woff2') ? 'font/woff2' : 'text/html';
      response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); response.end(fs.readFileSync(file));
    })().catch(() => { report.counters.proxyFailures++; if (!response.headersSent) response.writeHead(500); response.end(); });
    pending.add(task); task.finally(() => pending.delete(task));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { manifest, privateCatalog, origin: `http://127.0.0.1:${server.address().port}`,
    async backup(phase) {
      const { body, response } = await upstream('/api/backup', lastAuthorization, phase);
      if (response.status !== 200) throw new Error('PRESERVATION_BACKUP_FAILED');
      const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      if (value.formatVersion !== 3 || !value.state?.household?.id || !Number.isSafeInteger(value.state.household.revision)) throw new Error('PRESERVATION_BACKUP_INVALID');
      if (preservationDirectory) fs.writeFileSync(path.join(preservationDirectory, phase === 'preservation-before' ? 'preservation-before.json' : 'preservation-after.json'), body, { flag: 'wx', mode: 0o600 });
      return { revision: value.state.household.revision, householdSha256: hash(value.state), identitySha256: hash(value.state.household.id) };
    },
    async close() { while (pending.size) await Promise.all([...pending]); await new Promise(resolve => server.close(resolve)); }
  };
}
async function attach(browser, origin, width, report, settings) {
  const context = await browser.newContext({ viewport: { width, height: width === 1280 ? 900 : 844 }, timezoneId: 'Asia/Singapore', reducedMotion: 'reduce', serviceWorkers: 'block' });
  const authRequests = new WeakMap();
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin) {
      if (url.pathname.startsWith('/api/') && (request.method() !== 'GET' || !allowedApi.has(url.pathname))) { report.counters.blockedAppRequests++; return route.abort('blockedbyclient'); }
      return route.continue();
    }
    const auth = url.protocol === 'https:' && !url.port && !url.username && !url.password && (
      url.hostname === 'identitytoolkit.googleapis.com' && (/^\/v1\/accounts:(signInWithPassword|lookup)$/.test(url.pathname) || /^\/v1\/projects(?:\/[^/]+\/config)?$/.test(url.pathname))
      || url.hostname === 'securetoken.googleapis.com' && url.pathname === '/v1/token'
      || url.hostname === `${settings.projectId}.firebaseapp.com` && url.pathname === '/__/auth/iframe' && request.method() === 'GET');
    if (auth) {
      report.counters.firebaseSdkRequests++;
      const record = { kind: url.pathname.endsWith(':signInWithPassword') ? 'password' : url.pathname.endsWith(':lookup') ? 'account-lookup' : url.hostname === 'securetoken.googleapis.com' ? 'token' : 'project-or-iframe', startedAt: new Date().toISOString(), status: null };
      report.firebaseRequests.push(record); authRequests.set(request, record); return route.continue();
    }
    report.counters.blockedExternalRequests++; return route.abort('blockedbyclient');
  });
  await context.addInitScript({ content: observerSource() });
  const page = await context.newPage(); page.setDefaultTimeout(90000); page.setDefaultNavigationTimeout(60000);
  page.on('pageerror', () => { report.counters.javascriptErrors++; });
  page.on('response', response => { const record = authRequests.get(response.request()); if (record) record.status = response.status(); });
  page.on('requestfailed', request => { const record = authRequests.get(request); if (record) record.status = 0; });
  return { context, page };
}
async function settled(page, minimumMs = 2500) {
  await page.waitForTimeout(minimumMs);
  await page.waitForFunction(() => {
    const requests = __genuineBillTiming.requests, last = requests.at(-1);
    return requests.every(row => row.completedMs !== null) && (!last || performance.now() - last.completedMs >= 500);
  }, null, { timeout: 60000 });
}
async function capture(page, labels) {
  return page.evaluate(labels => {
    const value = __genuineBillTiming, start = value.loginAt;
    return { ...labels, loginReadyMs: value.homeReadyAt - start, addBillReadyMs: value.formReadyAt === null ? null : value.formReadyAt - value.clickAt,
      clickAfterHomeMs: value.clickAt === null ? null : value.clickAt - value.homeReadyAt, windowMs: performance.now() - start,
      requests: value.requests.map(row => ({ ...row, startedMs: row.startedMs - start, completedMs: row.completedMs === null ? null : row.completedMs - start,
        phase: row.startedMs < value.homeReadyAt ? 'before-home-ready' : value.clickAt === null || row.startedMs < value.clickAt ? 'background-before-click' : 'after-form-click' })) };
  }, labels);
}
function writeComparison(report, output) {
  const lines = ['# Genuine Firebase and staging API comparison', '',
    '**Scope:** frozen baseline/candidate assets served locally, genuine Firebase SDK password login, and a GET-only loopback proxy to the existing pinned staging API. This is not a candidate hosted deployment. No synthetic authentication or household responses are used.', '',
    `Status: **${report.status}**. ${report.samples} measured paired samples after ${report.warmups} warm-up pairs; order alternates baseline/candidate, then candidate/baseline. Desktop/mobile-width profile: ${report.width}px. HTTP asset caching is disabled by the request firewall.`, '',
    '| Scenario | Login median / p90 before → after, ms | Add Bill median / p90 before → after, ms | Full-window API reads before → after | JSON bytes before → after |',
    '| --- | ---: | ---: | ---: | ---: |'];
  report.groups = [];
  const fmt = value => value.median === null ? '—' : `${value.median.toFixed(1)} / ${value.p90.toFixed(1)}`;
  for (const scenario of ['home-only', 'add-bill-after-idle']) {
    const sides = ['baseline', 'candidate'].map(variant => report.measurements.filter(row => row.variant === variant && row.scenario === scenario));
    const metrics = Object.fromEntries(['loginReadyMs', 'addBillReadyMs', 'apiReads', 'apiBytes', 'backgroundReads'].map(field => [field, sides.map(rows => summary(rows, field))]));
    report.groups.push({ scenario, samples: sides.map(rows => rows.length), metrics });
    lines.push(`| ${scenario} | ${metrics.loginReadyMs.map(fmt).join(' → ')} | ${metrics.addBillReadyMs.map(fmt).join(' → ')} | ${metrics.apiReads.map(row => row.median).join(' → ')} | ${metrics.apiBytes.map(row => row.median).join(' → ')} |`);
  }
  lines.push('', 'Home-only includes an equal minimum 2.5-second post-ready observation window plus request settlement, including unused preloads. The subsequent Add Bill row shares that session and includes all calls through the settled form. First-use requests, warm-ups, preservation backups and failed requests remain in proxyRequests in raw-results.json.', '',
    'Household revision and complete-state SHA256 must match before and after. Any API error, blocked mutation, identity change, JavaScript error, or incomplete sample count fails the study. Separate native captures are needed for billed D1 rows, Durable Object duration and CPU; proxy wall time does not prove those costs.', '',
    `Shared observer SHA256: ${report.observerSha256}.`, `Preservation matched: ${report.preservationMatched === true}.`, `Authentication verified: ${report.authenticationVerified === true}.`);
  if (report.privateSnapshotEvidence) lines.push('', 'Explicit private evidence exception: the already-fetched preservation backup bodies and allowlisted request selectors are retained only in preservation-before.json, preservation-after.json and request-catalog.json for local database-cost replay. No extra hosted request is made to save them. Credentials, tokens and authorization headers are never saved; this report remains timing/hash metadata.');
  fs.writeFileSync(path.join(output, 'comparison.md'), lines.join('\n'));
}
export async function runGenuinePrefetch(options) {
  const configuration = loadPinnedConfig();
  fs.mkdirSync(options.output, { recursive: false });
  const report = { formatVersion: 1, kind: 'genuine-firebase-local-assets-staging-api', status: 'running', startedAt: new Date().toISOString(),
    samples: options.samples, warmups: options.warmups, width: options.width, environment: 'staging', authenticationVerified: false,
    observerSha256: hash(observerSource()), measurements: [], warmupMeasurements: [], proxyRequests: [], firebaseRequests: [],
    counters: { blockedAppRequests: 0, blockedExternalRequests: 0, apiErrors: 0, javascriptErrors: 0, proxyFailures: 0, firebaseSdkRequests: 0 },
    limitations: ['Assets are local, and application requests pass through a loopback GET proxy to the existing staging deployment.', 'This study does not establish candidate hosted asset delivery, native CPU, billed D1 rows, Durable Object duration, or a Free-tier gate pass.'] };
  const save = () => fs.writeFileSync(path.join(options.output, 'raw-results.json'), JSON.stringify(report, null, 2));
  let baseline, candidate, browser, lastPasswordAt = 0, stage = 'setup';
  try {
    const preservationDirectory = options.preserveSnapshot ? options.output : undefined;
    baseline = await localProxy(options.baseline, configuration, 'baseline', report, preservationDirectory); candidate = await localProxy(options.candidate, configuration, 'candidate', report, preservationDirectory);
    if (preservationDirectory) report.privateSnapshotEvidence = { backups: ['preservation-before.json', 'preservation-after.json'], requestCatalog: 'request-catalog.json' };
    report.builds = { baseline: baseline.manifest, candidate: candidate.manifest };
    const runtime = createRequire(path.join(runtimeDirectory, 'package.json'))('playwright');
    browser = await runtime.chromium.launch({ headless: true, executablePath: browserExecutable }); report.browser = browser.version();
    async function signIn(page, origin) {
      const wait = 3000 - (Date.now() - lastPasswordAt); if (wait > 0) await pause(wait);
      await page.goto(origin + '/#/'); await page.locator('#password-email-control').fill(configuration.credentials.email);
      await page.locator('#password-value-control').fill(configuration.credentials.password); lastPasswordAt = Date.now();
      await page.locator('#password-value-control').press('Enter');
      await page.waitForFunction(() => __genuineBillTiming.homeReadyAt !== null, null, { polling: 'raf', timeout: 90000 });
      report.authenticationVerified = true;
    }
    stage = 'preservation-before';
    const preflight = await attach(browser, baseline.origin, options.width, report, configuration.settings);
    try { await signIn(preflight.page, baseline.origin); report.before = await baseline.backup('preservation-before'); }
    finally { await preflight.context.close(); }
    for (let pair = -options.warmups; pair < options.samples; pair++) {
      const order = (pair + options.warmups) % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
      for (const variant of order) {
        const proxy = variant === 'baseline' ? baseline : candidate, attached = await attach(browser, proxy.origin, options.width, report, configuration.settings);
        try {
          stage = pair < 0 ? 'warmup' : 'measurement'; await signIn(attached.page, proxy.origin); await settled(attached.page);
          const labels = { variant, sample: Math.max(0, pair), warmup: pair < 0, width: options.width };
          const home = await capture(attached.page, { ...labels, scenario: 'home-only' });
          await attached.page.getByRole('button', { name: 'Add bill', exact: true }).click();
          await attached.page.waitForFunction(() => __genuineBillTiming.formReadyAt !== null, null, { polling: 'raf', timeout: 90000 });
          await settled(attached.page, 500);
          const form = await capture(attached.page, { ...labels, scenario: 'add-bill-after-idle' });
          for (const row of [home, form]) {
            row.apiReads = row.requests.length; row.apiBytes = row.requests.reduce((sum, request) => sum + request.bytes, 0);
            row.backgroundReads = row.requests.filter(request => request.phase === 'background-before-click').length;
            (pair < 0 ? report.warmupMeasurements : report.measurements).push(row);
          }
          assert.ok([home, form].every(row => row.requests.every(request => request.status === 200)));
          assert.equal(report.counters.apiErrors + report.counters.proxyFailures + report.counters.javascriptErrors + report.counters.blockedAppRequests, 0);
          save();
        } finally { await attached.context.close(); }
      }
    }
    stage = 'preservation-after'; report.after = await candidate.backup('preservation-after');
    report.preservationMatched = report.before.revision === report.after.revision && report.before.householdSha256 === report.after.householdSha256;
    assert.equal(report.preservationMatched, true);
    assert.equal(report.measurements.length, options.samples * 4);
    assert.equal(report.counters.apiErrors + report.counters.proxyFailures + report.counters.javascriptErrors + report.counters.blockedAppRequests, 0);
    report.status = 'passed';
  } catch {
    report.status = 'failed'; report.failure = { stage, code: 'GENUINE_READ_ONLY_STUDY_FAILED' };
    // An operational failure still gets a best-effort financial-preservation
    // read; errors are represented by a fixed code, never raw credential logs.
    if (candidate && !report.after) try { report.after = await candidate.backup('preservation-after-failure'); report.preservationMatched = report.before?.householdSha256 === report.after.householdSha256 && report.before?.revision === report.after.revision; } catch { report.preservationMatched = null; }
  } finally {
    await browser?.close(); await baseline?.close(); await candidate?.close();
    if (options.preserveSnapshot) fs.writeFileSync(path.join(options.output, 'request-catalog.json'), JSON.stringify([...(baseline?.privateCatalog || []), ...(candidate?.privateCatalog || [])], null, 2), { flag: 'wx', mode: 0o600 });
    report.endedAt = new Date().toISOString(); writeComparison(report, options.output); save();
  }
  return report;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runGenuinePrefetch(optionsFor(process.argv.slice(2)));
    console.log(JSON.stringify({ status: result.status, samples: result.samples, measurements: result.measurements.length, preservationMatched: result.preservationMatched, failure: result.failure }));
    if (result.status !== 'passed') process.exitCode = 1;
  } catch { console.error('The pinned read-only genuine study could not start. No sensitive diagnostics were printed.'); process.exitCode = 1; }
}
