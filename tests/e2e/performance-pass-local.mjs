import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { emptyModel } from '../../packages/billing-v3/storage-schema.js';
import { executeWorkflow, repeatSourceFingerprint } from '../../packages/billing-v3/workflow.js';
import { calculateOrdinaryBill } from '../../packages/billing-v3/calculations.js';
import { hash, summary, runtimeDirectory, browserExecutable, installPerformanceObserver, begin, finish, measure, navigate } from './performance-pass-shared.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url)), fixedTime = '2026-10-26T04:00:00.000Z';
const usage = 'node tests/e2e/performance-pass-local.mjs --baseline BUILD_DIR --candidate BUILD_DIR --output NEW_PRIVATE_DIRECTORY [--smoke]';
function argumentsFor(args) {
  const result = {}, seen = new Set();
  for (let i = 0; i < args.length; i++) { const key = args[i]; if (seen.has(key)) throw new Error(usage); seen.add(key);
    if (key === '--smoke') { result.smoke = true; continue; }
    if (key === '--chunks-only') { result.chunksOnly = true; continue; }
    if (key === '--first-use') { result.firstUse = true; continue; }
    if (!['--baseline', '--candidate', '--output'].includes(key) || !args[i + 1]) throw new Error(usage); result[key.slice(2)] = path.resolve(args[++i]); }
  if (!result.baseline || !result.candidate || !result.output?.startsWith(path.join(ROOT, '.private') + path.sep)) throw new Error(usage);
  for (const dir of [result.baseline, result.candidate]) if (!fs.existsSync(path.join(dir, 'index.html'))) throw new Error('A complete compiled build is required.');
  return result;
}
function fixture() {
  let state = emptyModel({ id: 'benchmark-household', revision: 0, primaryOwnerId: 'A', name: 'Benchmark household', currency: 'SGD', writesPaused: false,
    policies: Object.fromEntries(['electricity', 'water', 'gas', 'refuse', 'internet'].map(category => [category, { method: 'equal-people' }])),
    roomNames: { room: 'Benchmark room' }, entryPresets: [], checklistTemplate: ['internet'] });
  state.members = [{ id: 'A', name: 'Benchmark Owner', role: 'owner', active: true, current: true, roomId: 'room' }, { id: 'B', name: 'Benchmark Resident', role: 'resident', active: true, current: true, roomId: 'room' }];
  for (const [suffix, month, amount, end] of [['a', '2026-09', '20.00', '30'], ['b', '2026-10', '30.00', '31']]) state = executeWorkflow(state, 'A', {
    type: 'createInvoice', commandId: 'seed-' + suffix, expectedRevision: state.household.revision,
    invoice: { id: 'invoice-' + suffix, billingMonth: month, paidOn: month + '-26', bills: [{ id: 'bill-' + suffix, category: 'internet', amount, taxBasis: 'inclusive', start: month + '-01', end: month + '-' + end, participantIds: ['A', 'B'] }] } }, { now: () => fixedTime }).state;
  state.billingPeriods.sort((a, b) => a.month.localeCompare(b.month)); state.billingPeriods[0].label = 'Benchmark September'; state.billingPeriods[1].label = 'Benchmark October';
  state.attendance = ['2026-10-03', '2026-10-07'].map((date, i) => ({ id: 'attendance-' + i, mode: 'calendar', memberId: 'A', date, present: false, revision: state.household.revision }));
  const balance = { obligations: [{ id: 'obligation-a', rootId: 'obligation-a', billId: 'bill-a', invoiceId: 'invoice-a', billLabel: 'Internet', fromId: 'A', toId: 'B', kind: 'charge', status: 'open', amountCents: 1234, remainingCents: 1234 }], payments: [], paymentAllocations: [], settlements: [] };
  const envelope = (scope, data) => ({ apiVersion: 3, actor: 'A', household: state.household, members: state.members, environment: 'staging', scope, data });
  function period(query) {
    const periodId = query.get('periodId') || state.bills.find(row => row.id === query.get('billId'))?.periodId || state.invoices.find(row => row.id === query.get('invoiceId'))?.periodId || state.billingPeriods[0].id;
    const bills = state.bills.filter(row => row.periodId === periodId);
    return { period: state.billingPeriods.find(row => row.id === periodId), bills, invoices: state.invoices.filter(row => row.periodId === periodId).map(row => ({ ...row, repeatFingerprint: repeatSourceFingerprint(state, row.id) })),
      attendance: [], payments: state.payments.filter(row => bills.some(bill => bill.id === row.billId)), settlements: [], calculations: bills.map(bill => ({ ...calculateOrdinaryBill(state, bill) })) };
  }
  return { state, read(url) {
    const scope = url.pathname.split('/').at(-1), query = url.searchParams; let data = {};
    if (scope === 'periods') data = { billingPeriods: state.billingPeriods };
    if (scope === 'period') data = period(query);
    if (scope === 'attendance') data = { attendance: state.attendance.filter(row => row.memberId === (query.get('memberId') || 'A')) };
    if (scope === 'balances') data = balance;
    if (scope === 'notifications') data = { notifications: [] };
    if (scope === 'startup') {
      const section = query.get('section') || 'home', selected = period(query); let page = {};
      if (section === 'home') page = { period: selected.period, chargeCount: selected.bills.length, invoiceCount: selected.invoices.length, historicalBreakdown: null };
      if (section === 'bills') page = selected;
      if (section === 'attendance') page = { attendance: state.attendance, historicalCounts: [] };
      if (section === 'balances') page = { obligations: balance.obligations, payments: [] };
      if (section === 'notifications') page = { notifications: [] };
      data = { section, billingPeriods: state.billingPeriods, selectedPeriodId: selected.period.id, page };
    }
    return envelope(scope, data);
  } };
}
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = () => { const seconds = Date.parse(fixedTime) / 1000; return b64({ alg: 'RS256', typ: 'JWT', kid: 'synthetic' }) + '.' + b64({ iss: 'https://securetoken.google.com/coliving-auth-staging', aud: 'coliving-auth-staging', sub: 'benchmark-owner', user_id: 'benchmark-owner', email: 'owner@example.test', email_verified: true, auth_time: seconds, iat: seconds, exp: seconds + 3600, firebase: { sign_in_provider: 'password', identities: { email: ['owner@example.test'] } } }) + '.c3ludGhldGlj'; };
async function syntheticNetwork(context, origin, fault) {
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === origin) {
      if (fault?.path && url.pathname === fault.path) {
        fault.requests++;
        if (fault.fail) return route.fulfill({ status: 503, body: 'Synthetic component delivery failure' });
        if (fault.gate) await fault.gate;
      }
      return route.continue();
    }
    const json = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.hostname === 'identitytoolkit.googleapis.com') {
      if (url.pathname.endsWith('accounts:signInWithPassword')) return json({ localId: 'benchmark-owner', email: 'owner@example.test', displayName: 'Benchmark Owner', idToken: token(), refreshToken: 'synthetic-refresh', expiresIn: '3600', registered: true });
      if (url.pathname.endsWith('accounts:lookup')) return json({ users: [{ localId: 'benchmark-owner', email: 'owner@example.test', displayName: 'Benchmark Owner', emailVerified: true, providerUserInfo: [{ providerId: 'password', federatedId: 'owner@example.test', email: 'owner@example.test' }], createdAt: '1700000000000', lastLoginAt: '1700000000000' }] });
      if (url.pathname.includes('/projects')) return json({ authorizedDomains: ['127.0.0.1', 'localhost'] });
    }
    if (url.hostname === 'securetoken.googleapis.com') return json({ access_token: token(), expires_in: '3600', token_type: 'Bearer', refresh_token: 'synthetic-refresh', id_token: token(), user_id: 'benchmark-owner', project_id: 'coliving-auth-staging' });
    return route.abort('blockedbyclient');
  });
}
function buildManifest(directory) {
  const result = {};
  const walk = current => { for (const name of fs.readdirSync(current)) { const file = path.join(current, name); if (fs.statSync(file).isDirectory()) walk(file); else { const bytes = fs.readFileSync(file); result[path.relative(directory, file).replaceAll('\\', '/')] = { sha256: hash(bytes), rawBytes: bytes.length, gzipBytes: zlib.gzipSync(bytes).length }; } } };
  walk(directory); return result;
}
async function serverFor(directory, data) {
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      if (request.method !== 'GET') { response.writeHead(405, { 'content-type': 'application/json' }); response.end('{"error":"Read-only fixture"}'); return; }
      const delay = Number(request.headers.cookie?.match(/(?:^|; )benchmark-delay=(\d+)/)?.[1] || 0); if (delay) await pause(delay);
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(data.read(url))); return;
    }
    const target = path.resolve(directory, '.' + decodeURIComponent(url.pathname));
    if (target !== directory && !target.startsWith(directory + path.sep)) { response.writeHead(404).end(); return; }
    const file = fs.existsSync(target) && fs.statSync(target).isFile() ? target : path.join(directory, 'index.html');
    const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.woff2') ? 'font/woff2' : 'text/html';
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' }); response.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
async function cycle(browser, origin, variant, width, delay, data, sample, screenshots, output) {
  const context = await browser.newContext({ viewport: { width, height: width === 1280 ? 900 : 844 }, reducedMotion: 'reduce', timezoneId: 'Asia/Singapore', serviceWorkers: 'block' });
  await syntheticNetwork(context, origin); await context.addCookies([{ name: 'benchmark-delay', value: String(delay), url: origin }]);
  await context.addInitScript({ content: `(${installPerformanceObserver.toString()})({freezeTime:'${fixedTime}'});const cold=new URLSearchParams(location.search).get('performance-cold');if(cold)__performancePass.begin({name:cold,section:cold==='direct-invoice'?'bills':'balances',billId:cold==='direct-invoice'?'bill-b':null,fromFirstApi:true,requireNonempty:true});else if(sessionStorage.getItem('performance-pass-reload'))__performancePass.begin({name:'reload',section:sessionStorage.getItem('performance-section')||'home',fromFirstApi:true,requireNonempty:true});` });
  const page = await context.newPage(), failures = [], results = []; page.on('pageerror', error => failures.push(error.message)); page.setDefaultTimeout(30000);
  const add = row => results.push({ variant, width, delay, sample, ...row });
  const ready = async section => page.waitForFunction(section => document.querySelector('.v3-shell[data-load-state="ready"] .v3-main h1')?.textContent.trim().toLowerCase() === section, section, { timeout: 30000 });
  try {
    await page.goto(origin + '/#/'); await page.locator('#password-email-control').fill('owner@example.test'); await page.locator('#password-value-control').fill('synthetic-password');
    await begin(page, { name: 'initial-home', section: 'home', fromFirstApi: true, requireNonempty: true }); await page.locator('#password-value-control').press('Enter');
    const initial = await finish(page);
    await page.waitForTimeout(150);
    initial.assetsAt150MsAfterReady = await page.evaluate(() => performance.getEntriesByType('resource').filter(row => new URL(row.name).origin === location.origin && new URL(row.name).pathname.startsWith('/assets/')).map(row => ({ path: new URL(row.name).pathname, startMs: row.startTime, durationMs: row.duration, transferBytes: row.transferSize, encodedBytes: row.encodedBodySize, decodedBytes: row.decodedBodySize })));
    add(initial);
    await page.evaluate(() => { sessionStorage.setItem('performance-pass-reload', '1'); sessionStorage.setItem('performance-section', 'home'); }); await page.reload(); add(await finish(page));
    for (const section of ['bills', 'balances', 'attendance', 'home', 'balances', 'attendance']) add(await measure(page, { name: section + (results.some(row => row.name === section + '-first') ? '-repeat' : '-first'), section, requireNonempty: true }, () => navigate(page, section)));
    await navigate(page, 'bills'); await ready('bills'); const picker = page.getByLabel('Billing period', { exact: true });
    add(await measure(page, { name: 'period-b-first', section: 'bills', periodId: data.state.billingPeriods[1].id, billId: 'bill-b' }, () => picker.selectOption(data.state.billingPeriods[1].id)));
    add(await measure(page, { name: 'period-a-return', section: 'bills', periodId: data.state.billingPeriods[0].id, billId: 'bill-a' }, () => picker.selectOption(data.state.billingPeriods[0].id)));
    const openForm = async name => {
      const initial = await page.evaluate(() => ({ started: performance.now(), from: __performancePass.api.length })); await page.getByRole('button', { name: 'Add bill', exact: true }).click();
      await page.locator('.composer input[aria-label="Amount (SGD)"]').waitFor();
      await page.waitForFunction(() => { const input = document.querySelector('.composer input[aria-label="Amount (SGD)"]'); return input && !input.closest('fieldset[disabled],[inert]') && document.querySelector('.v3-shell')?.getAttribute('data-load-state') === 'ready'; });
      const observed = await page.evaluate(initial => { const reads = __performancePass.api.slice(initial.from); return { readyMs: performance.now() - initial.started, apiReads: reads.length, apiBytes: reads.reduce((sum, row) => sum + row.bytes, 0), requests: reads.map(row => ({ ...row, startedMs: row.startedMs - initial.started, completedMs: row.completedMs - initial.started })) }; }, initial);
      add({ name, visibleMs: observed.readyMs, freshMs: observed.apiReads ? observed.readyMs : null, ...observed, emptyFrames: 0, prematureFrames: 0, resources: await page.evaluate(() => performance.getEntriesByType('resource').filter(row => row.initiatorType === 'script' || row.name.endsWith('.css')).map(row => ({ path: new URL(row.name).pathname, transferBytes: row.transferSize, decodedBytes: row.decodedBodySize, startMs: row.startTime, durationMs: row.duration }))) });
    };
    await openForm('bill-entry-first');
    const calendar = page.locator('.composer').getByRole('button', { name: /^Open service period calendar/ });
    const started = await page.evaluate(() => performance.now()); await calendar.click(); await page.getByRole('dialog', { name: 'Choose service period', exact: true }).waitFor();
    add({ name: 'calendar-first', visibleMs: await page.evaluate(start => performance.now() - start, started), freshMs: null, readyMs: await page.evaluate(start => performance.now() - start, started), apiReads: 0, apiBytes: 0, emptyFrames: 0, prematureFrames: 0 });
    await page.keyboard.press('Escape'); await navigate(page, 'home'); await ready('home'); await openForm('bill-entry-repeat');
    await page.locator('.composer input[aria-label="Amount (SGD)"]').fill('17.43');
    await page.evaluate(() => sessionStorage.setItem('performance-section', 'home')); await page.reload(); const restored = await finish(page); restored.name = 'restored-draft'; add(restored);
    await page.getByRole('button', { name: 'Add bill', exact: true }).click(); await page.locator('.composer input[aria-label="Amount (SGD)"]').waitFor();
    if (await page.locator('.composer input[aria-label="Amount (SGD)"]').inputValue() !== '17.43') throw new Error('Retained form changed.');
    if (sample === 0) { const file = `${variant}-${width}-${delay}-restored.png`; await page.screenshot({ path: path.join(output, file) }); screenshots.push(file); }
    for (const [name, section, destination, billId] of [['direct-invoice', 'bills', '/#/pages/invoice-detail/index?invoiceId=invoice-b', 'bill-b'], ['direct-balances', 'balances', '/#/pages/balances/index', null]]) {
      const target = await context.newPage(); target.on('pageerror', error => failures.push(error.message));
      try {
        await target.goto(origin + '/?performance-cold=' + name + destination.slice(1)); add(await finish(target));
      } finally { await target.close(); }
    }
    if (failures.length) throw new Error('Compiled browser error.');
    return results;
  } catch (cause) {
    fs.writeFileSync(path.join(output, `failed-${variant}-${width}-${delay}-${sample}.json`), JSON.stringify({ variant, width, delay, sample, completedMeasurements: results,
      failure: String(cause), javascriptErrors: failures, body: await page.locator('body').innerText().catch(() => ''),
      current: await page.evaluate(() => __performancePass.current.value).catch(() => null) }, null, 2), { flag: 'wx' });
    throw cause;
  } finally { await context.close(); }
}
async function verifyChunks(browser, origin, manifest, output) {
  const service = Object.keys(manifest).find(name => /\/ServicePeriodField\.[^.]+\.js$/.test(name));
  const css = Object.entries(manifest).filter(([name]) => name.endsWith('.css')).sort((a, b) => b[1].rawBytes - a[1].rawBytes)[0]?.[0];
  if (!service || !css) throw new Error('Expected separate optional component and CSS artifacts.');
  const checks = [];
  for (const [kind, resource] of [['javascript', service], ['stylesheet', css]]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Singapore', reducedMotion: 'reduce', serviceWorkers: 'block' });
    let release; const fault = { path: '/' + resource, requests: 0, fail: false, gate: new Promise(resolve => { release = resolve; }) };
    await syntheticNetwork(context, origin, fault);
    await context.addInitScript({ content: `(${installPerformanceObserver.toString()})({freezeTime:'${fixedTime}'});` });
    const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.name)); page.setDefaultTimeout(30000);
    let phase = 'sign-in';
    try {
      await page.goto(origin + '/#/'); await page.locator('#password-email-control').fill('owner@example.test'); await page.locator('#password-value-control').fill('synthetic-password');
      await page.locator('#password-value-control').press('Enter'); await page.locator('.v3-shell[data-load-state="ready"]').waitFor();
      phase = 'held-control';
      if (kind === 'stylesheet') await navigate(page, 'attendance'); else await page.getByRole('button', { name: 'Add bill', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('.v3-shell')?.getAttribute('data-load-state') !== 'ready');
      const blocked = !await page.locator('.v3-content').count() || await page.locator('.v3-content').evaluate(node => node.disabled);
      if (!blocked) throw new Error('Slow component left editing enabled.');
      phase = 'release-control'; release(); fault.gate = null;
      if (kind === 'stylesheet') { await page.locator('.v3-shell[data-load-state="ready"]').waitFor(); await page.getByRole('button', { name: 'Add bill', exact: true }).click(); }
      const amount = page.locator('.composer input[aria-label="Amount (SGD)"]'); await amount.waitFor();
      await page.waitForFunction(() => document.querySelector('.v3-shell')?.getAttribute('data-load-state') === 'ready');
      await amount.fill('17.43'); await amount.press('Tab');
      phase = 'failed-reload'; fault.fail = true;
      await page.reload(); await page.getByRole('button', { name: 'Retry loading', exact: true }).first().waitFor();
      if (await page.locator('.v3-shell[data-load-state="ready"]').count()) throw new Error('Failed component was declared ready.');
      phase = 'retry-controls'; fault.fail = false;
      await page.getByRole('button', { name: 'Retry loading', exact: true }).first().click();
      await page.waitForFunction(() => document.querySelector('.v3-shell')?.getAttribute('data-load-state') === 'ready' || [...document.querySelectorAll('button,uni-button')].some(node => node.textContent.trim() === 'Reload controls'));
      const reload = page.getByRole('button', { name: 'Reload controls', exact: true }); if (await reload.count()) await reload.first().click();
      phase = 'verify-recovery'; await page.locator('.v3-shell[data-load-state="ready"]').waitFor(); await page.getByRole('button', { name: 'Add bill', exact: true }).click(); await amount.waitFor();
      if (await amount.inputValue() !== '17.43') throw new Error('Chunk retry lost unfinished input.');
      if (kind === 'stylesheet' && !await page.evaluate(resource => [...document.styleSheets].some(sheet => sheet.href && new URL(sheet.href).pathname === '/' + resource), resource)) throw new Error('Retry declared controls ready without their stylesheet.');
      if (errors.length) throw new Error('Unexpected JavaScript error during component recovery.');
      checks.push({ name: kind + '-delay-blocks-editing-and-failure-retry-preserves-draft', passed: true, requests: fault.requests });
    } catch (cause) {
      fs.writeFileSync(path.join(output, `chunk-${kind}-failure.json`), JSON.stringify({ phase, requests: fault.requests, errors,
        body: await page.locator('body').innerText(), ui: await page.evaluate(() => ({ loadState: document.querySelector('.v3-shell')?.getAttribute('data-load-state'), fieldsetDisabled: document.querySelector('.v3-content')?.disabled })) }, null, 2));
      await page.screenshot({ path: path.join(output, `chunk-${kind}-failure.png`) }); throw cause;
    } finally { release(); await context.close(); }
  }
  return checks;
}
export async function captureSequences(options) {
  const data = fixture(), runtime = createRequire(path.join(runtimeDirectory, 'package.json'))('playwright');
  const servers = { baseline: await serverFor(options.baseline, data), candidate: await serverFor(options.candidate, data) };
  const browser = await runtime.chromium.launch({ headless: true, executablePath: browserExecutable }), records = [];
  try {
    for (const width of [1280, 390]) for (const variant of ['baseline', 'candidate']) {
      const origin = servers[variant].origin, context = await browser.newContext({ viewport: { width, height: width === 1280 ? 900 : 844 }, timezoneId: 'Asia/Singapore', reducedMotion: 'reduce', serviceWorkers: 'block' });
      await syntheticNetwork(context, origin); await context.addCookies([{ name: 'benchmark-delay', value: '250', url: origin }]);
      await context.addInitScript({ content: `(${installPerformanceObserver.toString()})({freezeTime:'${fixedTime}'});` });
      const page = await context.newPage(); page.setDefaultTimeout(30000);
      const screenshot = async (scenario, phase) => {
        const elapsedMs = await page.evaluate(() => performance.now() - __performancePass.current.value.start);
        const file = `${variant}-${width}-${scenario}-${phase}.png`; await page.screenshot({ path: path.join(options.output, file) }); records.push({ variant, width, scenario, phase, elapsedMs, file });
      };
      const pending = async () => { const elapsed = await page.evaluate(() => performance.now() - __performancePass.current.value.start); if (elapsed < 125) await pause(125 - elapsed); };
      try {
        await page.goto(origin + '/#/'); await page.locator('#password-email-control').fill('owner@example.test'); await page.locator('#password-value-control').fill('synthetic-password');
        await begin(page, { name: 'initial', section: 'home', fromFirstApi: true, requireNonempty: true });
        const first = page.waitForRequest(request => new URL(request.url()).origin === origin && new URL(request.url()).pathname.startsWith('/api/'));
        await page.locator('#password-value-control').press('Enter'); await first;
        await screenshot('initial', 'opening'); await pending(); await screenshot('initial', 'pending'); await finish(page); await screenshot('initial', 'ready');
        await measure(page, { name: 'prepare-balances', section: 'balances', requireNonempty: true }, () => navigate(page, 'balances'));
        await measure(page, { name: 'prepare-home', section: 'home', requireNonempty: true }, () => navigate(page, 'home'));
        await begin(page, { name: 'revisit', section: 'balances', requireNonempty: true }); await navigate(page, 'balances');
        await screenshot('revisit', 'opening'); await pending(); await screenshot('revisit', 'pending'); await finish(page); await screenshot('revisit', 'ready');
      } finally { await context.close(); }
    }
  } finally { await browser.close(); for (const item of Object.values(servers)) await new Promise(resolve => item.server.close(resolve)); }
  return records;
}
export async function runFirstUseSupplement(options) {
  fs.mkdirSync(options.output);
  const data = fixture(), runtime = createRequire(path.join(runtimeDirectory, 'package.json'))('playwright');
  const servers = { baseline: await serverFor(options.baseline, data), candidate: await serverFor(options.candidate, data) };
  const browser = await runtime.chromium.launch({ headless: true, executablePath: browserExecutable });
  const report = { kind: 'compiled-pristine-first-use-supplement', status: 'running', startedAt: new Date().toISOString(), fixedTime,
    warmups: options.smoke ? 0 : 3, repetitions: options.smoke ? 1 : 20, fixtureHash: hash(data.state), browser: browser.version(),
    condition: 'Every cold route starts in a fresh BrowserContext with empty SDK/draft/cache storage. Full compiled assets are unchanged; Firebase HTTP responses are synthetic. Browser idle callbacks are deliberately held to model an immediate first action before optional warm-up; explicit required imports run normally.',
    builds: { baseline: buildManifest(options.baseline), candidate: buildManifest(options.candidate) }, results: [] };
  async function fresh(variant, width, delay, spec, destination, action) {
    const origin = servers[variant].origin, context = await browser.newContext({ viewport: { width, height: width === 1280 ? 900 : 844 }, timezoneId: 'Asia/Singapore', reducedMotion: 'reduce', serviceWorkers: 'block' });
    await syntheticNetwork(context, origin); await context.addCookies([{ name: 'benchmark-delay', value: String(delay), url: origin }]);
    await context.addInitScript({ content: `(${installPerformanceObserver.toString()})({freezeTime:'${fixedTime}'});let nextIdle=0;const heldIdle=new Map();window.requestIdleCallback=callback=>{const id=++nextIdle;heldIdle.set(id,callback);return id};window.cancelIdleCallback=id=>heldIdle.delete(id);window.__heldIdleCount=()=>heldIdle.size;` });
    const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.name)); page.setDefaultTimeout(30000);
    try {
      await page.goto(origin + destination); await page.locator('#password-email-control').fill('owner@example.test'); await page.locator('#password-value-control').fill('synthetic-password');
      await begin(page, { ...spec, fromFirstApi: true, requireNonempty: true }); await page.locator('#password-value-control').press('Enter');
      const initial = await finish(page);
      const rows = action ? await action(page, initial) : [initial];
      if (errors.length) throw new Error('Compiled first-use JavaScript error.');
      return rows;
    } finally { await context.close(); }
  }
  async function surface(page, name, kind, action) {
    await begin(page, { name, section: 'bills' });
    await page.evaluate(kind => {
      const m = __performancePass.current.value;
      const visible = node => node && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0;
      function tick() {
        let node;
        if (kind === 'composer') {
          const composer = document.querySelector('.composer');
          if (composer?.querySelectorAll('.service-period input').length >= 2) node = composer.querySelector('input[aria-label="Amount (SGD)"]');
        } else node = [...document.querySelectorAll('[role=dialog]')].find(dialog => dialog.querySelector('h2')?.textContent.trim() === 'Choose service period')?.querySelector('.p-datepicker-calendar');
        if (m.start !== null && visible(node)) {
          if (m.surfaceVisibleMs === undefined) m.surfaceVisibleMs = performance.now() - m.start;
          if (!node.closest('fieldset[disabled],[inert]') && document.querySelector('.v3-shell')?.getAttribute('data-load-state') === 'ready' && __performancePass.api.slice(m.from).every(row => row.completedMs !== null && row.status === 200)) { m.surfaceReadyMs = performance.now() - m.start; return; }
        }
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }, kind);
    await action(); await page.waitForFunction(() => __performancePass.current.value.surfaceReadyMs !== undefined, null, { timeout: 30000 });
    return page.evaluate(() => {
      const m = __performancePass.current.value, requests = __performancePass.api.slice(m.from);
      return { name: m.name, startedAt: new Date(performance.timeOrigin + m.start).toISOString(), visibleMs: m.surfaceVisibleMs, freshMs: requests.length ? m.surfaceReadyMs : null,
        readyMs: m.surfaceReadyMs, apiReads: requests.length, apiBytes: requests.reduce((sum, row) => sum + row.bytes, 0), requests: requests.map(row => ({ ...row, startedMs: row.startedMs - m.start, completedMs: row.completedMs - m.start })),
        emptyFrames: 0, prematureFrames: 0, idleCallbacksStillHeld: __heldIdleCount() };
    });
  }
  try {
    for (const width of [1280, 390]) for (const delay of [0, 250]) for (let sample = -report.warmups; sample < report.repetitions; sample++) {
      for (const variant of sample % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
        const common = { variant, width, delay, sample, freshBrowserContext: true };
        for (const [name, section, destination, billId] of [['pristine-direct-invoice', 'bills', '/#/pages/invoice-detail/index?invoiceId=invoice-b', 'bill-b'], ['pristine-direct-balances', 'balances', '/#/pages/balances/index', null]]) {
          const rows = await fresh(variant, width, delay, { name, section, ...(billId ? { billId } : {}) }, destination);
          if (variant === 'candidate' && rows[0].apiReads !== 1) throw new Error('Pristine startup did not use exactly one read.');
          if (sample >= 0) report.results.push(...rows.map(row => ({ ...common, ...row })));
        }
        const rows = await fresh(variant, width, delay, { name: 'pristine-home-before-action', section: 'home' }, '/#/', async (page, initial) => {
          const first = await surface(page, 'immediate-home-bill-entry', 'composer', () => page.getByRole('button', { name: 'Add bill', exact: true }).click());
          first.initialHomeReadyMs = initial.readyMs; first.initialHomeApiReads = initial.apiReads;
          const calendar = await surface(page, 'immediate-calendar', 'calendar', () => page.locator('.composer').getByRole('button', { name: /^Open service period calendar/ }).click());
          await page.keyboard.press('Escape'); await page.locator('.composer').getByRole('button', { name: 'Keep draft and close', exact: true }).click();
          const repeat = await surface(page, 'repeat-bill-entry-after-immediate', 'composer', () => page.getByRole('button', { name: 'Add bill', exact: true }).click());
          return [first, calendar, repeat];
        });
        if (sample >= 0) report.results.push(...rows.map(row => ({ ...common, ...row })));
      }
      fs.writeFileSync(path.join(options.output, 'raw-results.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ phase: 'pristine-first-use', width, delay, sample, complete: true }));
    }
    report.status = 'passed';
  } catch (cause) { report.status = 'failed'; report.failure = String(cause); throw cause; }
  finally { report.endedAt = new Date().toISOString(); fs.writeFileSync(path.join(options.output, 'raw-results.json'), JSON.stringify(report, null, 2)); await browser.close(); for (const item of Object.values(servers)) await new Promise(resolve => item.server.close(resolve)); }
  return report;
}
export function writeSummary(report, output) {
  const lines = ['# Complete-build performance comparison', '', 'Controlled local compiled uni-app builds. Authentication and API data use isolated synthetic network responses. Actual emitted JS/CSS/font files are served unchanged. No production latency claim.', '',
    `Fixed date ${fixedTime}; browser ${report.browser}; ${report.repetitions} measured repetitions plus ${report.warmups} warm-ups. Route interception disables HTTP cache; asset transfers, SDK restoration and tab-memory previews are recorded separately.`, '',
    '| Viewport / API delay | Scenario | Visible median/p90 before → after (ms) | Fresh median/p90 before → after (ms) | Ready median/p90 before → after (ms) | Visible median saved ms (%) | Ready median saved ms (%) | API reads before → after (saved) | JSON bytes before → after (saved) |', '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'];
  const groups = [];
  for (const width of [1280, 390]) for (const delay of [0, 250]) for (const name of [...new Set(report.results.map(row => row.name))]) {
    const sides = ['baseline', 'candidate'].map(variant => report.results.filter(row => row.variant === variant && row.width === width && row.delay === delay && row.name === name));
    const metrics = Object.fromEntries(['readyMs', 'visibleMs', 'freshMs', 'apiReads', 'apiBytes'].map(field => [field, sides.map(rows => summary(rows, field))]));
    const deltas = Object.fromEntries(Object.entries(metrics).map(([field, sides]) => {
      const before = sides[0].median, after = sides[1].median;
      return [field, { saved: before === null || after === null ? null : before - after,
        percent: before === null || before === 0 || after === null ? null : (before - after) / before * 100 }];
    }));
    groups.push({ width, delay, name, metrics, deltas });
    const fmt = (metric, tail = false) => metric.median === null ? '—' : metric.median.toFixed(1) + (tail ? '/' + metric.p90.toFixed(1) : '');
    const delta = field => deltas[field].saved === null ? '—' : `${deltas[field].saved.toFixed(1)} (${deltas[field].percent === null ? '—' : deltas[field].percent.toFixed(1) + '%'})`;
    const count = field => `${metrics[field].map(m => m.median ?? '—').join(' → ')} (${deltas[field].saved ?? '—'})`;
    const displayName = ({ 'home-first': 'home-revisit', 'direct-invoice': 'restored-session-direct-invoice', 'direct-balances': 'restored-session-direct-balances', 'bill-entry-first': 'bill-entry-first-after-browsing', 'calendar-first': 'calendar-first-after-browsing' })[name] || name;
    lines.push(`| ${width}px / ${delay}ms | ${displayName} | ${metrics.visibleMs.map(m => fmt(m, true)).join(' → ')} | ${metrics.freshMs.map(m => fmt(m, true)).join(' → ')} | ${metrics.readyMs.map(m => fmt(m, true)).join(' → ')} | ${delta('visibleMs')} | ${delta('readyMs')} | ${count('apiReads')} | ${count('apiBytes')} |`);
  }
  lines.push('', 'First-form and calendar timings are interaction-to-visible-control durations. Initial/reload data timings start at the first household API request; resource entries additionally retain complete navigation-relative download timing. API bytes are uncompressed JSON bodies.', '', 'Source build manifests and individual samples are retained in raw-results.json.');
  lines.push('', '## Full timing changes', '', 'Changes are after minus before; positive values are regressions. Percentages use the matching baseline statistic.', '',
    '| Viewport / API delay | Scenario | Visible median / p90 change | Fresh median / p90 change | Ready median / p90 change | API reads median change | JSON bytes median change |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |');
  const change = (before, after, suffix = ' ms') => before === null || after === null ? '—' : `${(after - before).toFixed(1)}${suffix} (${before ? ((after - before) / before * 100).toFixed(1) + '%' : 'n/a'})`;
  for (const row of groups) {
    const timing = field => ['median', 'p90'].map(stat => change(row.metrics[field][0][stat], row.metrics[field][1][stat])).join(' / ');
    lines.push(`| ${row.width}px / ${row.delay}ms | ${row.name} | ${timing('visibleMs')} | ${timing('freshMs')} | ${timing('readyMs')} | ${change(row.metrics.apiReads[0].median, row.metrics.apiReads[1].median, '')} | ${change(row.metrics.apiBytes[0].median, row.metrics.apiBytes[1].median, ' B')} |`);
  }
  if (report.firstUseSupplement) {
    lines.push('', '## Immediate first-form tradeoff', '', 'Compact Home data saves initial traffic but needs detailed form dependencies on the first immediate Add Bill action. This can add a request and latency after the click; the regression is retained. The following sums stage medians for orientation and are not end-to-end distribution statistics.', '',
      '| Viewport / API delay | Home ready plus immediate form ready, before → after (ms) | Total reads before → after | Form-only ready before → after (ms) |', '| --- | ---: | ---: | ---: |');
    for (const width of [1280, 390]) for (const delay of [0, 250]) {
      const home = groups.find(row => row.width === width && row.delay === delay && row.name === 'initial-home');
      const form = groups.find(row => row.width === width && row.delay === delay && row.name === 'immediate-home-bill-entry');
      if (home && form) lines.push(`| ${width}px / ${delay}ms | ${[0, 1].map(side => (home.metrics.readyMs[side].median + form.metrics.readyMs[side].median).toFixed(1)).join(' → ')} | ${[0, 1].map(side => home.metrics.apiReads[side].median + form.metrics.apiReads[side].median).join(' → ')} | ${form.metrics.readyMs.map(row => row.median.toFixed(1)).join(' → ')} |`);
    }
  }
  lines.push('', '## Initial asset window', '', 'Resources completed by the observed ready frame are separated from the snapshot taken 150 ms later. These are observed delivery windows, not a claim that every downloaded resource was a rendering dependency or that deferred resources were permanently removed.', '',
    '| Viewport / API delay | Variant | JS completed by ready, median bytes | CSS completed by ready, median bytes | All assets completed by ready, median bytes | All assets present 150 ms later, median bytes | First API start from navigation, median ms |', '| --- | --- | ---: | ---: | ---: | ---: | ---: |');
  for (const width of [1280, 390]) for (const delay of [0, 250]) for (const variant of ['baseline', 'candidate']) {
    const rows = report.results.filter(row => row.variant === variant && row.width === width && row.delay === delay && row.name === 'initial-home');
    const values = rows.map(row => ({ completed: row.assetsCompletedByReady?.encodedBytes, later: (row.assetsAt150MsAfterReady || []).reduce((sum, item) => sum + item.encodedBytes, 0), firstApi: row.firstApiStartMs,
      js: row.resources.filter(item => item.phase === 'completed-by-ready' && item.path.endsWith('.js')).reduce((sum, item) => sum + item.encodedBytes, 0),
      css: row.resources.filter(item => item.phase === 'completed-by-ready' && item.path.endsWith('.css')).reduce((sum, item) => sum + item.encodedBytes, 0) }));
    lines.push(`| ${width}px / ${delay}ms | ${variant} | ${summary(values, 'js').median?.toFixed(0) ?? '—'} | ${summary(values, 'css').median?.toFixed(0) ?? '—'} | ${summary(values, 'completed').median?.toFixed(0) ?? '—'} | ${summary(values, 'later').median?.toFixed(0) ?? '—'} | ${summary(values, 'firstApi').median?.toFixed(1) ?? '—'} |`);
  }
  lines.push('', '## Emitted entry artifacts', '', 'Disk byte counts and gzip sizes are separate from the actual loopback Resource Timing transfers above. Optional chunks are deferred, not automatically eliminated from total session traffic.', '', '| Variant | Artifact | Raw bytes | gzip bytes | SHA256 |', '| --- | --- | ---: | ---: | --- |');
  for (const variant of ['baseline', 'candidate']) for (const [name, entry] of Object.entries(report.builds[variant]).filter(([name]) => /\/((PageShell|BillingV3Entry)[.-].*\.(js|css)|index-.*\.js)$/.test(name))) lines.push(`| ${variant} | ${name} | ${entry.rawBytes} | ${entry.gzipBytes} | ${entry.sha256} |`);
  lines.push('', '## Regressions', '', 'Every median-ready regression is listed, including small differences that may be ordinary local noise. No failing or slower samples are removed.', '');
  for (const group of groups.filter(group => group.deltas.readyMs.saved < 0)) lines.push(`- ${group.width}px / ${group.delay}ms / ${group.name}: ${(-group.deltas.readyMs.saved).toFixed(1)} ms slower (${(-group.deltas.readyMs.percent).toFixed(1)}%).`);
  lines.push('', '## Functional chunk checks', '', ...(report.chunkChecks || []).map(check => `- ${check.passed ? 'PASS' : 'FAIL'}: ${check.name}`));
  if (report.sequences?.length) lines.push('', '## Matching screenshot sequences', '', 'Captured separately after performance measurements; screenshot elapsed times include capture overhead.', '', ...report.sequences.map(shot => `- [${shot.variant} ${shot.width}px ${shot.scenario} ${shot.phase} (${Math.round(shot.elapsedMs)} ms)](${shot.file})`));
  if (report.firstUseSupplement) lines.push('', '## Pristine first-use supplement', '', report.firstUseSupplement.condition, '', `Supplement raw evidence: ${report.firstUseSupplement.path}; SHA256 ${report.firstUseSupplement.sha256}.`, '',
    'The main-cycle direct routes follow a restored composer and share browser storage; they are labeled restored-session routes. Only pristine-direct-* rows prove ordinary empty-storage one-request startup. Main-cycle first form opening follows Bills browsing; immediate-home-bill-entry separately measures a true first action before idle warm-up.');
  fs.writeFileSync(path.join(output, 'comparison.md'), lines.join('\n')); fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify(groups, null, 2));
}
export async function runLocalPerformance(options) {
  fs.mkdirSync(options.output);
  const data = fixture(), runtime = createRequire(path.join(runtimeDirectory, 'package.json'))('playwright');
  const servers = { baseline: await serverFor(options.baseline, data), candidate: await serverFor(options.candidate, data) };
  const browser = await runtime.chromium.launch({ headless: true, executablePath: browserExecutable });
  const report = { kind: options.chunksOnly ? 'compiled-chunk-functional-verification' : 'compiled-local-performance', status: 'running', startedAt: new Date().toISOString(), fixedTime, fixtureHash: hash(data.state), browser: browser.version(), authenticationVerified: false,
    warmups: options.smoke ? 0 : 3, repetitions: options.smoke ? 1 : 20,
    builds: { baseline: buildManifest(options.baseline), candidate: buildManifest(options.candidate) }, screenshots: [], results: [] };
  try {
    if (!options.chunksOnly) for (const width of [1280, 390]) for (const delay of [0, 250]) for (let sample = -report.warmups; sample < report.repetitions; sample++) {
      for (const variant of sample % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
        const rows = await cycle(browser, servers[variant].origin, variant, width, delay, data, sample, report.screenshots, options.output); if (sample >= 0) report.results.push(...rows);
      }
      console.log(JSON.stringify({ phase: 'local', width, delay, sample, complete: true })); fs.writeFileSync(path.join(options.output, 'raw-results.json'), JSON.stringify(report, null, 2));
    }
    report.chunkChecks = await verifyChunks(browser, servers.candidate.origin, report.builds.candidate, options.output);
    report.status = 'passed'; if (!options.chunksOnly) writeSummary(report, options.output);
  } catch (cause) { report.status = 'failed'; report.failure = String(cause); throw cause; }
  finally { report.endedAt = new Date().toISOString(); fs.writeFileSync(path.join(options.output, 'raw-results.json'), JSON.stringify(report, null, 2)); await browser.close(); for (const item of Object.values(servers)) await new Promise(resolve => item.server.close(resolve)); }
  return report;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const options = argumentsFor(process.argv.slice(2)); await (options.firstUse ? runFirstUseSupplement(options) : runLocalPerformance(options)); } catch (cause) { console.error('Local compiled performance stopped: ' + cause.message); process.exitCode = 1; }
}
export { fixture as createPerformanceFixture, serverFor as createCompiledFixtureServer, syntheticNetwork, buildManifest };
