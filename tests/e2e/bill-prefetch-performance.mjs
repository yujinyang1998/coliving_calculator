import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createPerformanceFixture, createCompiledFixtureServer, syntheticNetwork, buildManifest } from './performance-pass-local.mjs';
import { hash, summary, runtimeDirectory, browserExecutable } from './performance-pass-shared.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixedTime = '2026-10-26T04:00:00.000Z';
const usage = 'node tests/e2e/bill-prefetch-performance.mjs --baseline BUILD --candidate BUILD --output NEW_PRIVATE_DIRECTORY [--delay 0|250] [--smoke]';
function optionsFor(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--smoke') { options.smoke = true; continue; }
    if (!['--baseline', '--candidate', '--output', '--delay'].includes(args[i]) || !args[i + 1]) throw new Error(usage);
    const key = args[i].slice(2), value = args[++i];
    options[key] = key === 'delay' ? Number(value) : path.resolve(value);
  }
  if (options.delay !== undefined && ![0, 250].includes(options.delay)) throw new Error(usage);
  if (!options.output?.startsWith(path.join(root, '.private') + path.sep)) throw new Error(usage);
  for (const dir of [options.baseline, options.candidate]) if (!dir || !fs.existsSync(path.join(dir, 'index.html'))) throw new Error('Complete frozen compiled builds are required.');
  return options;
}

// Installed unchanged in both builds. Readiness follows usable rendered UI;
// optional in-flight preloads do not falsely extend the login timing.
function installObserver(instant) {
  const NativeDate = Date, fixed = NativeDate.parse(instant);
  globalThis.Date = class extends NativeDate { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } };
  const fetcher = globalThis.fetch;
  const state = globalThis.__billPrefetchTiming = { requests: [], loginAt: null, homeReadyAt: null, clickAt: null, formReadyAt: null, emptyFrames: 0, prematureFrames: 0 };
  const usable = node => !!node && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0 && !node.matches(':disabled,[disabled]') && node.getAttribute('aria-disabled') !== 'true' && !node.closest('fieldset[disabled],[inert]');
  document.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target?.id === 'password-value-control') state.loginAt = performance.now(); }, true);
  document.addEventListener('click', event => {
    const target = event.target?.closest('.v3-main .heading button,.v3-main .heading uni-button');
    if (target?.textContent.trim() === 'Add bill') state.clickAt = performance.now();
  }, true);
  globalThis.fetch = async (...args) => {
    const url = new URL(typeof args[0] === 'string' ? args[0] : args[0].url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return fetcher(...args);
    const record = { scope: url.pathname.split('/').at(-1), path: url.pathname, parameters: Object.fromEntries(url.searchParams), startedMs: performance.now(), completedMs: null, status: null, bytes: 0 };
    state.requests.push(record);
    try {
      const response = await fetcher(...args), text = await response.clone().text();
      record.completedMs = performance.now(); record.status = response.status; record.bytes = new TextEncoder().encode(text).length;
      return response;
    } catch (error) { record.completedMs = performance.now(); record.status = 0; throw error; }
  };
  function frame() {
    const shell = document.querySelector('.v3-shell'), content = shell?.querySelector('.v3-content');
    const ready = shell?.getAttribute('data-load-state') === 'ready' && usable(content);
    const title = shell?.querySelector('.v3-main h1')?.textContent.trim().toLowerCase();
    const add = shell?.querySelector('.v3-main .heading button,.v3-main .heading uni-button');
    if (state.loginAt !== null && state.homeReadyAt === null && ready && title === 'home' && (!add || usable(add))) state.homeReadyAt = performance.now();
    const amount = document.querySelector('.composer input[aria-label="Amount (SGD)"]');
    if (state.clickAt !== null && state.formReadyAt === null && ready && usable(amount)) state.formReadyAt = performance.now();
    if (state.loginAt !== null && state.homeReadyAt === null && /Start your first bill|0 charges · 0 invoices/.test(content?.textContent || '')) state.emptyFrames++;
    if (amount && usable(amount) && !ready) state.prematureFrames++;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

async function attach(browser, origin, width, delay) {
  const context = await browser.newContext({ viewport: { width, height: width === 1280 ? 900 : 844 }, reducedMotion: 'reduce', timezoneId: 'Asia/Singapore', serviceWorkers: 'block' });
  await syntheticNetwork(context, origin);
  await context.addCookies([{ name: 'benchmark-delay', value: String(delay), url: origin }]);
  await context.addInitScript(installObserver, fixedTime);
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(30000); page.on('pageerror', error => errors.push(error.message));
  return { context, page, errors };
}
async function login(page, origin) {
  await page.goto(origin + '/#/');
  await page.locator('#password-email-control').fill('owner@example.test');
  await page.locator('#password-value-control').fill('synthetic-password');
  await page.locator('#password-value-control').press('Enter');
  await page.waitForFunction(() => __billPrefetchTiming.homeReadyAt !== null, null, { polling: 'raf' });
}
async function openBill(page) {
  await page.getByRole('button', { name: 'Add bill', exact: true }).click();
  await page.waitForFunction(() => __billPrefetchTiming.formReadyAt !== null, null, { polling: 'raf' });
}
async function capture(page, labels) {
  return page.evaluate(labels => {
    const observed = __billPrefetchTiming, start = observed.loginAt;
    const requests = observed.requests.map(row => ({ ...row, startedMs: row.startedMs - start, completedMs: row.completedMs === null ? null : row.completedMs - start,
      phase: row.startedMs < observed.homeReadyAt ? 'before-home-ready' : observed.clickAt === null || row.startedMs < observed.clickAt ? 'background-before-click' : 'after-form-click' }));
    const background = observed.requests.filter(row => row.startedMs >= observed.homeReadyAt && (observed.clickAt === null || row.startedMs < observed.clickAt));
    return { ...labels, loginReadyMs: observed.homeReadyAt - start, addBillReadyMs: observed.formReadyAt === null ? null : observed.formReadyAt - observed.clickAt,
      clickAfterHomeMs: observed.clickAt === null ? null : observed.clickAt - observed.homeReadyAt,
      fullWindowMs: performance.now() - start, requests, apiReads: requests.length, apiBytes: requests.reduce((sum, row) => sum + row.bytes, 0),
      startupReads: requests.filter(row => row.phase === 'before-home-ready').length,
      afterReadyReads: requests.filter(row => row.phase !== 'before-home-ready').length,
      backgroundReads: background.length, backgroundBytes: background.reduce((sum, row) => sum + row.bytes, 0), emptyFrames: observed.emptyFrames, prematureFrames: observed.prematureFrames };
  }, labels);
}
async function ownerCycle(browser, origin, labels, output) {
  const rows = [], settle = labels.delay ? 3000 : 2200;
  const warm = await attach(browser, origin, labels.width, labels.delay);
  try {
    await login(warm.page, origin);
    await warm.page.waitForTimeout(settle);
    rows.push(await capture(warm.page, { ...labels, role: 'owner', scenario: 'home-only' }));
    await openBill(warm.page);
    rows.push(await capture(warm.page, { ...labels, role: 'owner', scenario: 'add-bill-after-idle' }));
    if (labels.sample === 0) await warm.page.screenshot({ path: path.join(output, `${labels.variant}-${labels.width}-${labels.delay}-warm-form.png`) });
    if (warm.errors.length) throw new Error('Compiled browser error: ' + warm.errors.join('; '));
  } finally { await warm.context.close(); }
  const immediate = await attach(browser, origin, labels.width, labels.delay);
  try {
    await login(immediate.page, origin); await openBill(immediate.page);
    // No further interaction: include late queued work after the first click.
    await immediate.page.waitForTimeout(settle);
    rows.push(await capture(immediate.page, { ...labels, role: 'owner', scenario: 'add-bill-immediate' }));
    if (labels.sample === 0) await immediate.page.screenshot({ path: path.join(output, `${labels.variant}-${labels.width}-${labels.delay}-immediate-form.png`) });
    if (immediate.errors.length) throw new Error('Compiled browser error: ' + immediate.errors.join('; '));
  } finally { await immediate.context.close(); }
  return rows;
}
async function residentCycle(browser, origin, labels) {
  const attached = await attach(browser, origin, labels.width, labels.delay);
  try {
    await login(attached.page, origin); await attached.page.waitForTimeout(labels.delay ? 3000 : 2200);
    if (await attached.page.getByRole('button', { name: 'Add bill', exact: true }).count()) throw new Error('Resident received owner controls.');
    if (attached.errors.length) throw new Error('Compiled resident browser error.');
    return capture(attached.page, { ...labels, role: 'resident', scenario: 'home-only' });
  } finally { await attached.context.close(); }
}
function writeComparison(report, output) {
  const groups = [];
  for (const role of ['owner', 'resident']) for (const width of [1280, 390]) for (const delay of report.delays) for (const scenario of role === 'owner' ? ['home-only', 'add-bill-after-idle', 'add-bill-immediate'] : ['home-only']) {
    const sides = ['baseline', 'candidate'].map(variant => report.results.filter(row => row.role === role && row.width === width && row.delay === delay && row.scenario === scenario && row.variant === variant));
    if (!sides.every(rows => rows.length)) continue;
    const metrics = Object.fromEntries(['loginReadyMs', 'addBillReadyMs', 'apiReads', 'apiBytes', 'startupReads', 'afterReadyReads', 'backgroundReads', 'backgroundBytes', 'clickAfterHomeMs'].map(field => [field, sides.map(rows => summary(rows, field))]));
    groups.push({ role, width, delay, scenario, samples: sides.map(rows => rows.length), metrics });
  }
  const lines = ['# Bill-form background preload comparison', '',
    'Complete frozen compiled uni-app H5 builds with unchanged Firebase SDK. Authentication and household responses are synthetic loopback fixtures; these are **local measurements, not genuine hosted login or Durable Object duration measurements**. Each API request receives the stated 0/250 ms simulated delay. Both builds use identical instrumentation, fixed data/date, disabled HTTP asset cache and alternating version order.', '',
    `Owner profiles: ${report.repetitions} measured repetitions after ${report.warmups} warm-ups per version/viewport/delay; resident request-cost controls: ${report.residentRepetitions} repetitions. Measured API-delay profiles: ${report.delays.join(', ')} ms. Login starts at password-submit Enter and ends at rendered usable Home, independently of optional background requests. Add Bill starts at its click and ends with usable amount controls.`, '',
    'Home-only observes an equal post-ready window in both versions (2.2 seconds at 0 ms/read, 3 seconds at 250 ms/read), including unused preloads. The after-idle form row shares that Home-only session. The immediate form uses a separate fresh browser context; the click delay after readiness is retained so it is not falsely described as a zero-delay click. Every request through the full window, including late queued work, is retained in raw-results.json.', '',
    '| Role / viewport / delay | Scenario | Login median / p90 before → after, ms | Add Bill median / p90 before → after, ms | Home startup reads before → after | Full-window API reads before → after | Full-window JSON bytes before → after |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |'];
  const fmt = value => value.median === null ? '—' : `${value.median.toFixed(1)} / ${value.p90.toFixed(1)}`;
  for (const group of groups) lines.push(`| ${group.role} / ${group.width}px / ${group.delay}ms | ${group.scenario} | ${group.metrics.loginReadyMs.map(fmt).join(' → ')} | ${group.metrics.addBillReadyMs.map(fmt).join(' → ')} | ${group.metrics.startupReads.map(row => row.median).join(' → ')} | ${group.metrics.apiReads.map(row => row.median).join(' → ')} | ${group.metrics.apiBytes.map(row => row.median).join(' → ')} |`);
  lines.push('', '## Integrity', '', `- Report status: ${report.status}.`, `- Household fixture SHA256: ${report.fixtureHash}.`, `- API responses other than HTTP 200: ${report.results.flatMap(row => row.requests).filter(row => row.status !== 200).length}.`, `- False empty Home frames: ${report.results.reduce((sum, row) => sum + row.emptyFrames, 0)}.`, `- Premature editable form frames: ${report.results.reduce((sum, row) => sum + row.prematureFrames, 0)}.`, '', 'Disk build manifests, raw samples, request selectors and matching screenshots are retained. Counts do not establish Cloudflare D1 billable rows, native CPU, duration or an account-wide capacity pass. Capacity analysis must account for preload on visits that never open the form.');
  fs.writeFileSync(path.join(output, 'comparison.md'), lines.join('\n'));
  fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify(groups, null, 2));
  fs.writeFileSync(path.join(output, 'request-summary.json'), JSON.stringify({ kind: 'local-synthetic-request-cost', fixtureHash: report.fixtureHash, groups: groups.map(({ role, width, delay, scenario, samples, metrics }) => ({ role, width, delay, scenario, samples, apiReads: metrics.apiReads, apiBytes: metrics.apiBytes, backgroundReads: metrics.backgroundReads })), exampleTraces: groups.flatMap(group => ['baseline', 'candidate'].map(variant => report.results.find(row => row.role === group.role && row.width === group.width && row.delay === group.delay && row.scenario === group.scenario && row.variant === variant))) }, null, 2));
}
export async function runBillPrefetchPerformance(options) {
  fs.mkdirSync(options.output);
  const data = createPerformanceFixture();
  const resident = { read(url) { const result = structuredClone(data.read(url)); result.actor = 'B'; for (const key of ['policies', 'entryPresets', 'checklistTemplate']) delete result.household[key]; return result; } };
  const servers = {};
  for (const variant of ['baseline', 'candidate']) servers[variant] = { owner: await createCompiledFixtureServer(options[variant], data), resident: await createCompiledFixtureServer(options[variant], resident) };
  const runtime = createRequire(path.join(runtimeDirectory, 'package.json'))('playwright'), browser = await runtime.chromium.launch({ headless: true, executablePath: browserExecutable });
  const report = { kind: 'compiled-bill-prefetch-performance', status: 'running', authentication: 'synthetic-real-SDK', startedAt: new Date().toISOString(), fixedTime, fixtureHash: hash(data.state), browser: browser.version(),
    harnessSha256: hash(fs.readFileSync(fileURLToPath(import.meta.url))), buildDirectories: { baseline: options.baseline, candidate: options.candidate },
    delays: options.delay === undefined ? [0, 250] : [options.delay],
    warmups: options.smoke ? 0 : 3, repetitions: options.smoke ? 1 : 20, residentRepetitions: options.smoke ? 1 : 3,
    builds: Object.fromEntries(['baseline', 'candidate'].map(variant => [variant, buildManifest(options[variant])])), results: [] };
  try {
    profiles: for (const width of [1280, 390]) for (const delay of report.delays) for (let sample = -report.warmups; sample < report.repetitions; sample++) {
      for (const variant of sample % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
        const rows = await ownerCycle(browser, servers[variant].owner.origin, { variant, width, delay, sample }, options.output);
        if (sample >= 0) report.results.push(...rows);
        if (sample >= 0 && sample < report.residentRepetitions) report.results.push(await residentCycle(browser, servers[variant].resident.origin, { variant, width, delay, sample }));
      }
      fs.writeFileSync(path.join(options.output, 'raw-results.json'), JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ width, delay, sample, measured: report.results.length }));
      if (fs.existsSync(path.join(options.output, 'PAUSE'))) {
        report.status = 'interrupted'; report.interruptionReason = 'A PAUSE sentinel requested stopping after the complete paired sample.';
        break profiles;
      }
    }
    if (report.status !== 'interrupted') {
      if (report.results.some(row => row.requests.some(request => request.status !== 200) || row.emptyFrames || row.prematureFrames)) throw new Error('A browser integrity observation failed; raw evidence retained.');
      report.status = 'passed';
    }
  } catch (cause) { report.status = 'failed'; report.failure = String(cause); throw cause; }
  finally {
    report.endedAt = new Date().toISOString(); fs.writeFileSync(path.join(options.output, 'raw-results.json'), JSON.stringify(report, null, 2)); writeComparison(report, options.output);
    await browser.close(); for (const version of Object.values(servers)) for (const value of Object.values(version)) await new Promise(resolve => value.server.close(resolve));
  }
  return report;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const report = await runBillPrefetchPerformance(optionsFor(process.argv.slice(2))); if (report.status === 'interrupted') process.exitCode = 2; } catch (cause) { console.error('Bill-prefetch measurement stopped: ' + cause.message); process.exitCode = 1; }
}
