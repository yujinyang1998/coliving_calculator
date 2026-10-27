import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import assert from 'node:assert/strict';
import { build } from '../../node_modules/esbuild/lib/main.js';
import { emptyModel } from '../../packages/billing-v3/storage-schema.js';
import { executeWorkflow, repeatSourceFingerprint } from '../../packages/billing-v3/workflow.js';
import { calculateOrdinaryBill } from '../../packages/billing-v3/calculations.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = path.join(root, '.private/loading-benchmark');
const require = createRequire(path.join(root, 'apps/client/package.json'));
const hash = value => createHash('sha256').update(value).digest('hex');

export async function captureBundle(label) {
  if (!['baseline', 'candidate'].includes(label)) throw new Error('Choose baseline or candidate.');
  fs.mkdirSync(output, { recursive: true });
  const destination = path.join(output, label + '.json');
  if (fs.existsSync(destination)) throw new Error(`Immutable ${label} capture already exists.`);
  const compiler = require('@vue/compiler-sfc'), styles = [], sources = new Map();
  const bundle = await build({
    stdin: { contents: `import {createApp} from 'vue';import PrimeVue from 'primevue/config';import Shell from './apps/client/src/BillingV3Shell.vue';const p=new URLSearchParams(location.search);window.__identityToken='owner-token';createApp(Shell,{section:p.get('section')||'home',billId:p.get('billId')||'',invoiceId:p.get('invoiceId')||''}).use(PrimeVue).mount('#app');`, resolveDir: root },
    bundle: true, write: false, platform: 'browser', format: 'esm', metafile: true,
    nodePaths: [path.join(root, 'apps/client/node_modules')],
    plugins: [{ name: 'benchmark-sfc', setup(builder) {
      builder.onResolve({ filter: /firebase-auth\.js$/ }, () => ({ path: 'benchmark-auth', namespace: 'benchmark-auth' }));
      builder.onLoad({ filter: /.*/, namespace: 'benchmark-auth' }, () => ({ contents: `export const firebaseAuthConfigured=true;export const firebaseAuth={currentUser:()=>({uid:'benchmark-owner',emailVerified:true}),ready:async()=>({uid:'benchmark-owner',emailVerified:true}),subscribe:()=>()=>{},getIdToken:async()=>window.__identityToken,signOut:async()=>{window.__signedOut=true}};`, loader: 'js' }));
      builder.onResolve({ filter: /^@dcloudio\/uni-app$/ }, () => ({ path: 'benchmark-uni', namespace: 'benchmark-uni' }));
      builder.onLoad({ filter: /.*/, namespace: 'benchmark-uni' }, () => ({ contents: `import {onMounted,onBeforeUnmount} from 'vue';export const onShow=onMounted,onHide=onBeforeUnmount,onUnload=onBeforeUnmount;`, loader: 'js', resolveDir: path.join(root, 'apps/client') }));
      builder.onLoad({ filter: /\.vue$/ }, args => {
        const source = fs.readFileSync(args.path, 'utf8'); sources.set(path.relative(root, args.path), hash(source));
        const id = hash(path.relative(root, args.path)).slice(0, 12), { descriptor } = compiler.parse(source, { filename: args.path });
        const compiled = compiler.compileScript(descriptor, { id, inlineTemplate: true, genDefaultAs: 'component' });
        for (const style of descriptor.styles) {
          const result = compiler.compileStyle({ source: style.content, id: 'data-v-' + id, scoped: style.scoped });
          if (result.errors.length) throw result.errors[0]; styles.push(result.code);
        }
        return { contents: compiled.content + `\ncomponent.__scopeId='data-v-${id}';export default component;`, loader: 'js', resolveDir: path.dirname(args.path) };
      });
      builder.onLoad({ filter: /\.css$/ }, args => { const source = fs.readFileSync(args.path, 'utf8'); sources.set(path.relative(root, args.path), hash(source)); styles.push(source); return { contents: '', loader: 'js' }; });
    } }],
  });
  for (const input of Object.keys(bundle.metafile.inputs)) {
    if (input.includes('node_modules') || input.startsWith('<') || input.startsWith('benchmark-')) continue;
    const absolute = path.resolve(root, input);
    if (fs.existsSync(absolute)) sources.set(path.relative(root, absolute), hash(fs.readFileSync(absolute)));
  }
  const javascript = bundle.outputFiles[0].text, css = styles.join('\n');
  const record = { version: 1, label, capturedAt: new Date().toISOString(), auth: 'synthetic', sourceHashes: Object.fromEntries([...sources].sort()), javascriptHash: hash(javascript), cssHash: hash(css), javascript, css };
  fs.writeFileSync(destination, JSON.stringify(record), { flag: 'wx' });
  console.log(JSON.stringify({ label, path: destination, javascriptHash: record.javascriptHash, sources: sources.size }));
  return record;
}

const fixedTime = '2026-10-26T04:00:00.000Z';
function fixture() {
  let state = emptyModel({ id: 'benchmark-household', revision: 0, primaryOwnerId: 'A', name: 'Benchmark household', currency: 'SGD', writesPaused: false,
    policies: Object.fromEntries(['electricity', 'water', 'gas', 'refuse', 'internet'].map(category => [category, { method: 'equal-people' }])),
    roomNames: { room: 'Benchmark room' }, entryPresets: [], checklistTemplate: ['internet'] });
  state.members = [{ id: 'A', name: 'Benchmark Owner', role: 'owner', active: true, current: true, roomId: 'room' },
    { id: 'B', name: 'Benchmark Resident', role: 'resident', active: true, current: true, roomId: 'room' }];
  for (const [suffix, month, amount, end] of [['a', '2026-09', '20.00', '30'], ['b', '2026-10', '30.00', '31']]) {
    state = executeWorkflow(state, 'A', { type: 'createInvoice', commandId: 'seed-' + suffix, expectedRevision: state.household.revision,
      invoice: { id: 'invoice-' + suffix, billingMonth: month, paidOn: month + '-26', bills: [{ id: 'bill-' + suffix, category: 'internet', amount,
        taxBasis: 'inclusive', start: month + '-01', end: month + '-' + end, participantIds: ['A', 'B'] }] } }, { now: () => fixedTime }).state;
  }
  state.billingPeriods.sort((a, b) => a.month.localeCompare(b.month));
  state.billingPeriods[0].label = 'Benchmark September'; state.billingPeriods[1].label = 'Benchmark October';
  state.attendance = ['2026-10-03', '2026-10-07'].map((date, i) => ({ id: 'attendance-' + i, mode: 'calendar', memberId: 'A', date, present: false, revision: state.household.revision }));
  const balance = { obligations: [{ id: 'obligation-a', rootId: 'obligation-a', billId: 'bill-a', invoiceId: 'invoice-a', fromId: 'A', toId: 'B', kind: 'charge', status: 'open', amountCents: 1234, remainingCents: 1234 }], payments: [], paymentAllocations: [], settlements: [] };
  const envelope = (scope, data) => ({ apiVersion: 3, actor: 'A', household: state.household, members: state.members, environment: 'staging', scope, data });
  return { state, read(url) {
    const scope = url.pathname.split('/').at(-1); let data = {};
    if (scope === 'periods') data = { billingPeriods: state.billingPeriods };
    else if (scope === 'period') {
      const periodId = url.searchParams.get('periodId') || state.bills.find(row => row.id === url.searchParams.get('billId'))?.periodId || state.invoices.find(row => row.id === url.searchParams.get('invoiceId'))?.periodId;
      const bills = state.bills.filter(row => row.periodId === periodId);
      data = { period: state.billingPeriods.find(row => row.id === periodId), bills, invoices: state.invoices.filter(row => row.periodId === periodId).map(row => ({ ...row, repeatFingerprint: repeatSourceFingerprint(state, row.id) })),
        attendance: [], payments: state.payments.filter(row => bills.some(bill => bill.id === row.billId)), settlements: [], calculations: bills.map(bill => ({ ...calculateOrdinaryBill(state, bill) })) };
    } else if (scope === 'attendance') data = { attendance: state.attendance.filter(row => row.memberId === url.searchParams.get('memberId')) };
    else if (scope === 'balances') data = balance;
    else if (scope === 'notifications') data = { notifications: [] };
    else if (scope !== 'session') throw new Error('Unexpected synthetic read: ' + scope);
    return envelope(scope, data);
  } };
}

// The same observer runs against both immutable bundles. It never reads Vue state.
function installObserver() {
  const NativeDate = Date, instant = NativeDate.parse('2026-10-26T04:00:00.000Z');
  globalThis.Date = class extends NativeDate { constructor(...args) { super(...(args.length ? args : [instant])); } static now() { return instant; } };
  const originalFetch = globalThis.fetch;
  const visible = node => !!node && !!(node.getBoundingClientRect().width && node.getBoundingClientRect().height) && getComputedStyle(node).visibility !== 'hidden';
  const usable = node => visible(node) && !node.matches(':disabled') && !node.closest('[inert]');
  const controls = () => [...document.querySelectorAll('.v3-main button,.v3-main input,.v3-main select,.v3-main textarea')];
  const text = () => document.querySelector('.v3-main')?.innerText || '';
  const byText = value => controls().find(node => node.textContent.trim() === value);
  const api = [], current = { value: null };
  globalThis.__bench = { api, current, begin(spec) {
    current.value = { ...spec, start: null, from: api.length, visibleAt: null, freshAt: null, safeAt: null, emptyFrames: 0, prematureFrames: 0, done: false };
  } };
  const startInteraction = () => { const m = current.value; if (m && !m.cold && m.start === null) m.start = performance.now(); };
  document.addEventListener('click', startInteraction, true); document.addEventListener('change', startInteraction, true);
  const parameters = new URLSearchParams(location.search), section = parameters.get('section') || 'home';
  __bench.begin({ name: parameters.get('measure') || 'initial-home', kind: section === 'invoice-detail' ? 'bill-b' : section,
    required: section === 'balances' ? ['balances', 'period'] : ['period'], cold: true });
  globalThis.fetch = async (...args) => {
    const url = new URL(typeof args[0] === 'string' ? args[0] : args[0].url, location.href);
    if (!url.pathname.startsWith('/api/')) return originalFetch(...args);
    const record = { path: url.pathname + url.search, startedAt: performance.now(), doneAt: null, bytes: 0, status: null };
    api.push(record);
    if (current.value?.cold && current.value.start === null) current.value.start = record.startedAt;
    try {
      const response = await originalFetch(...args); const body = await response.clone().text();
      record.bytes = new TextEncoder().encode(body).length; record.status = response.status; record.doneAt = performance.now();
      return response;
    } catch (cause) { record.doneAt = performance.now(); record.error = String(cause); throw cause; }
  };
  function frame() {
    const m = current.value;
    if (m && !m.done && m.start !== null) {
      const body = text(), h1 = document.querySelector('.v3-main h1')?.textContent.trim().toLowerCase();
      let correct = false, action;
      if (m.kind === 'home') {
        const card = [...document.querySelectorAll('.overview-grid article')].find(node => node.querySelector('.eyebrow')?.textContent.trim() === 'Current period');
        correct = h1 === 'home' && visible(card) && card.querySelector('h2')?.textContent.trim() === 'Benchmark September'
          && card.textContent.includes('1 charges · 1 invoices') && document.querySelector('[aria-label="Billing period"]')?.value === 'month-2026-09';
        action = byText('Add bill');
      }
      if (m.kind === 'bill-a' || m.kind === 'bill-b') { correct = h1 === 'bills' && visible(document.querySelector('#v3-bill-' + m.kind)) && !visible(document.querySelector('#v3-bill-' + (m.kind === 'bill-a' ? 'bill-b' : 'bill-a'))); action = byText('Add bill'); }
      if (m.kind === 'balances') { correct = h1 === 'balances' && body.includes('Benchmark Resident') && body.includes('12.34'); action = byText('Record transfer'); }
      if (m.kind === 'attendance') { correct = h1 === 'attendance' && body.includes('24 present days in this range.'); action = byText('Save and confirm attendance'); }
      const elapsed = performance.now() - m.start;
      if (correct && m.visibleAt === null) m.visibleAt = elapsed;
      const requests = api.slice(m.from), pending = requests.some(row => row.doneAt === null);
      const missing = (m.required || []).some(scope => !requests.some(row => row.path.split('?')[0].endsWith('/' + scope) && row.status === 200));
      if (correct && !pending && !missing && m.freshAt === null) m.freshAt = elapsed;
      if (correct && !pending && !missing && usable(action) && m.safeAt === null) m.safeAt = elapsed;
      if (!correct && (/Start your first bill|0 charges · 0 invoices/.test(body) || m.kind === 'balances' && body.includes('No outstanding published charges.'))) m.emptyFrames++;
      const editing = controls().some(node => usable(node) && (node.matches('input,textarea,select') && node.getAttribute('aria-label') !== 'Billing period'
        || /^(Add bill|Save|Record |Confirm receipt|Edit$|Calculate split|Publish settlement|Repeat invoice|Change invoice|Not due|Set |Home every day|Away every day|Mark time away|Review historical repayment|Reject$|Cancel entry$|Reverse receipt)/.test(node.textContent.trim())));
      if ((!correct || pending || missing) && editing) m.prematureFrames++;
      if (m.safeAt !== null) m.done = true;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

const runtimeRoot = process.env.BILLING_UI_PLAYWRIGHT_DIR || path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const browserExecutable = process.env.BILLING_UI_BROWSER_EXECUTABLE || path.join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe');
const title = value => value[0].toUpperCase() + value.slice(1);
async function navigate(page, section) {
  const selector = await page.locator('.v3-bottom').isVisible() ? '.v3-bottom' : '.v3-sidebar';
  await page.locator(selector).getByRole('button', { name: title(section), exact: true }).click();
}
async function finish(page) {
  await page.waitForFunction(() => globalThis.__bench.current.value?.done, null, { timeout: 15000, polling: 'raf' });
  return page.evaluate(() => {
    const m = __bench.current.value, requests = __bench.api.slice(m.from);
    return { name: m.name, visibleMs: m.visibleAt, freshMs: requests.length ? m.freshAt : null, safeMs: m.safeAt, revalidated: requests.length > 0, reads: requests.length, bytes: requests.reduce((sum, row) => sum + row.bytes, 0),
      duplicates: requests.length - new Set(requests.map(row => row.path)).size, emptyFrames: m.emptyFrames, prematureFrames: m.prematureFrames, requests };
  });
}
async function measure(page, spec, action) {
  await page.evaluate(spec => __bench.begin(spec), spec); await action(); return finish(page);
}

async function cycle(browser, origin, variant, width, delay, data, sample) {
  const context = await browser.newContext({ viewport: { width, height: width === 1280 ? 900 : 844 }, timezoneId: 'Asia/Singapore', reducedMotion: 'reduce' });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'));
  const page = await context.newPage(), results = [], failures = [];
  page.setDefaultTimeout(15000); page.on('pageerror', error => failures.push(error.message));
  await page.addInitScript(installObserver);
  const base = `${origin}/?variant=${variant}&delay=${delay}`;
  const cold = async (name, kind, query, required) => {
    await page.goto(base + query + '&measure=' + name); const result = await finish(page); results.push(result); return result;
  };
  try {
    await cold('initial-home', 'home', '', ['period']);
    // Reload retains auth/drafts but discards the in-memory read cache.
    await page.reload(); results.push({ ...await finish(page), name: 'reload' });
    results.push(await measure(page, { name: 'balances-first', kind: 'balances', required: ['balances'] }, () => navigate(page, 'balances')));
    results.push(await measure(page, { name: 'home-revisit', kind: 'home', required: [] }, () => navigate(page, 'home')));
    results.push(await measure(page, { name: 'balances-repeat', kind: 'balances', required: ['balances'] }, () => navigate(page, 'balances')));
    results.push(await measure(page, { name: 'attendance-first', kind: 'attendance', required: ['attendance'] }, () => navigate(page, 'attendance')));
    await navigate(page, 'home'); await page.waitForFunction(() => __bench.api.every(row => row.doneAt !== null));
    results.push(await measure(page, { name: 'attendance-repeat', kind: 'attendance', required: ['attendance'] }, () => navigate(page, 'attendance')));
    await navigate(page, 'bills'); await page.waitForFunction(() => __bench.api.every(row => row.doneAt !== null));
    const picker = page.getByLabel('Billing period', { exact: true });
    const a = data.state.billingPeriods[0].id, b = data.state.billingPeriods[1].id;
    results.push(await measure(page, { name: 'period-b-first', kind: 'bill-b', required: ['period'] }, () => picker.selectOption(b)));
    results.push(await measure(page, { name: 'period-a-return', kind: 'bill-a', required: ['period'] }, () => picker.selectOption(a)));
    // Cold routes have fresh contexts, so no prior app/session cache can help.
    const clean = async (name, kind, query, required) => {
      const fresh = await browser.newContext({ viewport: { width, height: width === 1280 ? 900 : 844 }, timezoneId: 'Asia/Singapore', reducedMotion: 'reduce' });
      await fresh.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'));
      const target = await fresh.newPage(); target.on('pageerror', error => failures.push(error.message));
      await target.addInitScript(installObserver);
      try { await target.goto(base + query + '&measure=' + name); results.push(await finish(target)); } finally { await fresh.close(); }
    };
    await clean('direct-invoice', 'bill-b', '&section=invoice-detail&invoiceId=invoice-b', ['period']);
    await clean('direct-balances', 'balances', '&section=balances', ['balances', 'period']);
    assert.deepEqual(failures, []);
    return results.map(row => ({ variant, width, delay, sample, ...row }));
  } catch (cause) {
    const diagnostics = await page.evaluate(() => ({ measurement: __bench?.current.value, reads: __bench?.api, body: document.body.innerText })).catch(() => ({}));
    fs.writeFileSync(path.join(output, `failure-${variant}.json`), JSON.stringify({ error: String(cause), failures, diagnostics }, null, 2));
    throw cause;
  } finally { await context.close(); }
}

export async function runComparison({ smoke = false, baselineOnly = false } = {}) {
  const variants = baselineOnly ? ['baseline'] : ['baseline', 'candidate'];
  const captures = Object.fromEntries(variants.map(label => [label, JSON.parse(fs.readFileSync(path.join(output, label + '.json'), 'utf8'))]));
  for (const value of Object.values(captures)) { assert.equal(hash(value.javascript), value.javascriptHash); assert.equal(hash(value.css), value.cssHash); }
  const data = fixture();
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/api/')) {
      if (request.method !== 'GET') { response.writeHead(405).end('Read-only fixture'); return; }
      const referer = new URL(request.headers.referer), delay = Number(referer.searchParams.get('delay'));
      if (![0, 250].includes(delay)) { response.writeHead(400).end(); return; }
      try { const body = JSON.stringify(data.read(url)); if (delay) await new Promise(resolve => setTimeout(resolve, delay)); response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(body); }
      catch (cause) { response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: cause.message })); }
      return;
    }
    const variant = url.searchParams.get('variant') || new URL(request.headers.referer || 'http://127.0.0.1').searchParams.get('variant');
    const bundle = captures[variant]; if (!bundle) { response.writeHead(404).end(); return; }
    if (url.pathname === '/bundle.js') { response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }).end(bundle.javascript); return; }
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}view{display:block}${bundle.css}</style><body><div id="app"></div><script type="module" src="/bundle.js?variant=${variant}"></script></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const runtime = createRequire(path.join(path.resolve(runtimeRoot), 'package.json'))('playwright');
  const browser = await runtime.chromium.launch({ headless: true, executablePath: browserExecutable });
  const report = { formatVersion: 1, kind: 'controlled-local-synthetic-loading-comparison', status: 'running', authenticationVerified: false, fixedTime, fixtureHash: hash(JSON.stringify(data.state)), browser: browser.version(),
    startedAt: new Date().toISOString(), definitions: { visibleMs: 'Actual click/change or first API request to correct fixture content rendered.', freshMs: 'Same start to correct fixture content rendered after all required successful reads complete.', safeMs: 'Same start to correct fresh content and relevant action enabled.', bytes: 'Uncompressed UTF-8 JSON response body bytes; excludes HTTP headers, app assets, and Firebase traffic.', emptyFrames: 'Animation frames exposing known false empty/zero text before the correct nonempty fixture.', prematureFrames: 'Animation frames with sampled main-panel editing or financial controls available while required data is absent or refreshing. Teleported dialogs are covered by the separate functional UI suite.' },
    warmups: smoke ? 0 : 3, repetitions: smoke ? 1 : 20, sourceCaptures: Object.fromEntries(variants.map(label => [label, { javascriptHash: captures[label].javascriptHash, cssHash: captures[label].cssHash, sourceHashes: captures[label].sourceHashes }])), results: [] };
  try {
    for (const width of smoke ? [1280] : [1280, 390]) for (const delay of smoke ? [250] : [0, 250]) {
      for (let sample = -report.warmups; sample < report.repetitions; sample++) {
        const order = sample % 2 ? [...variants].reverse() : variants;
        for (const variant of order) {
          const rows = await cycle(browser, origin, variant, width, delay, data, sample);
          if (sample >= 0) report.results.push(...rows);
        }
        console.log(JSON.stringify({ width, delay, sample, complete: true }));
        fs.writeFileSync(path.join(output, smoke ? 'smoke.json' : 'raw-results.json'), JSON.stringify(report, null, 2));
      }
    }
    if (!smoke && !baselineOnly) {
      report.screenshots = await captureScreenshots(browser, origin, variants);
      report.checks = validateComparison(report.results);
      writeComparison(report);
      assert.ok(report.checks.every(check => check.passed), 'One or more comparison assertions failed; see comparison.md.');
    }
    report.status = 'passed';
  } catch (cause) {
    report.status = 'failed'; report.failure = String(cause); throw cause;
  } finally {
    report.endedAt = new Date().toISOString();
    fs.writeFileSync(path.join(output, smoke ? 'smoke.json' : 'raw-results.json'), JSON.stringify(report, null, 2));
    await browser.close(); await new Promise(resolve => server.close(resolve));
  }
  return report;
}

const quantile = (values, fraction) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * fraction) - 1)];
const median = values => { const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2; };
function summarize(rows, key) { const values = rows.map(row => row[key]).filter(value => value !== null); return values.length ? { median: median(values), p90: quantile(values, .9), min: Math.min(...values), max: Math.max(...values) } : { median: null, p90: null, min: null, max: null }; }
function validateComparison(rows) {
  const candidate = rows.filter(row => row.variant === 'candidate'), checks = [];
  for (const [name, expected] of [['initial-home', 2], ['reload', 2], ['direct-invoice', 2], ['direct-balances', 3]]) {
    const observed = candidate.filter(row => row.name === name);
    checks.push({ name: name + '-read-count', passed: observed.length > 0 && observed.every(row => row.reads === expected), expected });
  }
  checks.push({ name: 'no-candidate-false-empty-frames', passed: candidate.every(row => row.emptyFrames === 0) });
  checks.push({ name: 'no-candidate-premature-main-panel-editing', passed: candidate.every(row => row.prematureFrames === 0) });
  for (const name of ['balances-repeat', 'attendance-repeat', 'period-a-return']) checks.push({ name: name + '-preview-before-refresh', passed: candidate.filter(row => row.name === name && row.delay === 250).every(row => row.visibleMs < row.freshMs) });
  return checks;
}
function writeComparison(report) {
  const lines = ['# Loading performance comparison', '', 'Controlled local browser measurements using synthetic household data and mocked authentication. These are not production or genuine Firebase sign-in timings.', '',
    `Browser: ${report.browser}. Fixed date: ${fixedTime}. Three warm-up runs and 20 measured runs per variant/scenario/profile/viewport; variants alternate order.`, '',
    'The 250 ms profile adds exactly 250 ms before each API response; it does not emulate bandwidth, CPU, packet loss, or real Firebase latency. API bytes below count uncompressed JSON response bodies only.', '',
    'Starts: first household API request for initial/reload scenarios; captured click/change event for navigation. Correct content excludes previous-period values and false empty states. Ready requires the correct content, all required reads complete, and the relevant financial/editing control enabled.', '',
    '## Timings', '', 'Values are median / p90 milliseconds. Positive savings mean faster. Cached-visible time is separate from fresh/ready time.', ''];
  const summary = [];
  for (const width of [1280, 390]) for (const delay of [0, 250]) {
    lines.push(`### ${width}px viewport · ${delay} ms added per API read`, '', '| Scenario | Visible before → after | Fresh before → after | Ready before → after | Ready saved ms (%) | Reads before → after | Bytes before → after |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
    const names = [...new Set(report.results.map(row => row.name))];
    for (const name of names) {
      const before = report.results.filter(row => row.variant === 'baseline' && row.width === width && row.delay === delay && row.name === name);
      const after = report.results.filter(row => row.variant === 'candidate' && row.width === width && row.delay === delay && row.name === name);
      const metrics = Object.fromEntries(['visibleMs', 'freshMs', 'safeMs', 'reads', 'bytes', 'duplicates', 'emptyFrames', 'prematureFrames'].map(key => [key, { before: summarize(before, key), after: summarize(after, key) }]));
      const saved = metrics.safeMs.before.median - metrics.safeMs.after.median, percent = saved / metrics.safeMs.before.median * 100;
      const format = metric => metric.median === null ? 'not revalidated' : `${metric.median.toFixed(1)} / ${metric.p90.toFixed(1)}`;
      const timing = key => `${format(metrics[key].before)} → ${format(metrics[key].after)}`;
      lines.push(`| ${name} | ${timing('visibleMs')} | ${timing('freshMs')} | ${timing('safeMs')} | ${saved.toFixed(1)} (${percent.toFixed(1)}%) | ${metrics.reads.before.median} → ${metrics.reads.after.median} | ${metrics.bytes.before.median} → ${metrics.bytes.after.median} |`);
      summary.push({ width, delay, name, samples: before.length, metrics, readySavedMs: saved, readySavedPercent: percent });
    }
    lines.push('');
  }
  lines.push('## Presentation and safety', '', 'Control exposure is sampled in the main panel; teleported dialogs and keyboard journeys are covered by the separate functional UI suite.', '', '| Variant | Runs with false empty/zero exposure | Runs with premature sampled main-panel controls | Duplicate reads |', '| --- | ---: | ---: | ---: |');
  for (const variant of ['baseline', 'candidate']) { const rows = report.results.filter(row => row.variant === variant); lines.push(`| ${variant} | ${rows.filter(row => row.emptyFrames).length}/${rows.length} | ${rows.filter(row => row.prematureFrames).length}/${rows.length} | ${rows.reduce((sum, row) => sum + row.duplicates, 0)} |`); }
  lines.push('', '## Assertions', '', ...report.checks.map(check => `- ${check.passed ? 'PASS' : 'FAIL'}: ${check.name}`), '',
    '## Interpretation', '', 'The baseline already retains Balances and Attendance values in memory during ordinary navigation. Revisit improvements must be assessed against that existing behavior. Added revalidation can increase request counts and fresh/ready latency even while remembered content is visible immediately. The tables report these regressions rather than treating the spinner as a speed improvement.', '',
    '## Screenshot sequences', '', 'Screenshots are captured outside timing runs. Their recorded elapsed times are approximate observations because screenshot capture itself takes time.', '');
  for (const shot of report.screenshots || []) lines.push(`- [${shot.variant}, ${shot.width}px, ${shot.scenario}, ${shot.phase} (${Math.round(shot.elapsedMs)} ms)](${shot.file})`);
  lines.push('', 'Raw samples, all request paths/timings, fixture hash, source hashes, and browser bundle hashes are in [raw-results.json](raw-results.json). The frozen baseline and candidate browser artifacts are retained beside it.', '');
  fs.writeFileSync(path.join(output, 'comparison.md'), lines.join('\n'));
  fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify(summary, null, 2));
}
async function captureScreenshots(browser, origin, variants) {
  const records = [];
  for (const width of [1280, 390]) for (const variant of variants) {
    const context = await browser.newContext({ viewport: { width, height: width === 1280 ? 900 : 844 }, timezoneId: 'Asia/Singapore', reducedMotion: 'reduce' });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'));
    const page = await context.newPage(); await page.addInitScript(installObserver);
    async function shot(scenario, phase) {
      const elapsedMs = await page.evaluate(() => performance.now() - __bench.current.value.start);
      const file = `${variant}-${width}-${scenario}-${phase}.png`;
      await page.screenshot({ path: path.join(output, file) }); records.push({ variant, width, scenario, phase, elapsedMs, file });
    }
    async function until(ms) { const elapsed = await page.evaluate(() => performance.now() - __bench.current.value.start); if (elapsed < ms) await new Promise(resolve => setTimeout(resolve, ms - elapsed)); }
    try {
      await page.goto(`${origin}/?variant=${variant}&delay=250`);
      await shot('initial', 'opening'); await until(125); await shot('initial', 'pending');
      await finish(page); await shot('initial', 'ready');
      await measure(page, { name: 'warm', kind: 'balances', required: ['balances'] }, () => navigate(page, 'balances'));
      await navigate(page, 'home'); await page.waitForFunction(() => __bench.api.every(row => row.doneAt !== null));
      await page.evaluate(() => __bench.begin({ name: 'revisit', kind: 'balances', required: ['balances'] })); await navigate(page, 'balances');
      await shot('revisit', 'opening'); await until(125); await shot('revisit', 'pending');
      await finish(page); await shot('revisit', 'ready');
    } finally { await context.close(); }
  }
  return records;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--capture' && process.argv.length === 4) await captureBundle(process.argv[3]);
  else if (process.argv[2] === '--run') await runComparison({ smoke: process.argv.includes('--smoke'), baselineOnly: process.argv.includes('--baseline-only') });
  else throw new Error('Use --capture baseline|candidate, or --run [--smoke] [--baseline-only].');
}
