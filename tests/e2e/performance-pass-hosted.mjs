import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { setTimeout as pause } from 'node:timers/promises';
import { validateHostedTarget } from '../../tools/verification/billing-v3-hosted.js';
import { diagnosticSnapshot } from '../../tools/verification/hosted-diagnostics.js';
import { observeHostedApiReads, recordHostedTeardownFailure } from '../../tools/verification/hosted-browser.mjs';
import { recordHostedFailure, superviseHostedCli, freezeHostedWorkload, hostedCheckpoint, boundedHostedOperation, hostedTimeout, hostedCleanup, launchHostedBrowser } from '../../tools/verification/hosted-runtime.js';
import { fetchHosted, readHostedJson } from '../../tools/verification/hosted-http.js';
import { performanceBudget } from '../../tools/verification/hosted-budget.js';
import { privateEvidencePath } from '../../tools/verification/capture-cloud-cpu.js';
import { residentProjectionIsPrivate } from './billing-v3-hosted-ui.mjs';
import { hash, runtimeDirectory, browserExecutable, installPerformanceObserver, begin, finish, measure, navigate } from './performance-pass-shared.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const usage = 'node tests/e2e/performance-pass-hosted.mjs --variant baseline|candidate --output .private/.../new.json --deployment UUID [--smoke] [--role owner|resident] [--width 1280|390]';
export function parseArguments(args) {
  const options = { smoke: false }, seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i]; if (seen.has(key)) throw new Error(usage); seen.add(key);
    if (key === '--smoke') { options.smoke = true; continue; }
    if (!['--variant', '--output', '--deployment', '--role', '--width'].includes(key) || !args[i + 1]) throw new Error(usage);
    options[key.slice(2)] = args[++i];
  }
  if (!['baseline', 'candidate'].includes(options.variant) || !options.output || !/^[a-f\d-]{36}$/i.test(options.deployment || '')) throw new Error(usage);
  if (options.role && !['owner', 'resident'].includes(options.role) || options.width && !['1280', '390'].includes(options.width)) throw new Error(usage);
  return options;
}
async function ready(page, section = 'home') {
  await page.waitForFunction(section => {
    const shell = document.querySelector('.v3-shell[data-load-state="ready"][data-content-ready="true"]');
    return shell?.querySelector('h1')?.textContent.trim().toLowerCase() === section && !shell.querySelector('.v3-content')?.disabled;
  }, section, { timeout: hostedTimeout(60000) });
}

export { observeHostedApiReads, recordHostedTeardownFailure, settleHostedBackgroundScheduling } from '../../tools/verification/hosted-browser.mjs';

export async function runHostedPerformance(options) {
  const read = name => JSON.parse(fs.readFileSync(path.resolve(ROOT, name), 'utf8'));
  const settings = validateHostedTarget(read('wrangler.billing-v3-staging.jsonc'), read('wrangler.billing-v3-production.jsonc'), read(process.env.COLIVING_FIREBASE_CONFIG || '.private/firebase/firebase-staging.json'), process.env);
  const output = privateEvidencePath(ROOT, options.output), descriptor = fs.openSync(output, 'wx', 0o600);
  const directory = output.slice(0, -5) + '-screenshots'; fs.mkdirSync(directory, { mode: 0o700 });
  const report = { formatVersion: 1, kind: 'genuine-staging-performance', variant: options.variant, deploymentId: options.deployment,
    startedAt: new Date().toISOString(), status: 'running', authenticationVerified: true,
    environment: 'staging', loginSamples: options.smoke ? 1 : 10, repetitions: options.smoke ? 1 : 20, warmups: options.smoke ? 0 : 3,
    scope: 'Real Firebase SDK and pinned staging API. App API requests are GET-only. Route firewall disables HTTP cache; tab memory, SDK session restoration and observed server activation remain distinct. Before document reload or teardown, app frame/idle scheduling and 1500ms API quiet settle outside timing samples. All background reads remain observed. Server coldness requires separately correlated native telemetry.',
    measurements: [], screenshots: [], apiErrorDetails: [], apiErrorDetailsDropped: 0, teardownFailures: 0,
    counters: { blockedWrites: 0, apiErrors: 0, privacyFailures: 0, javascriptErrors: 0 } };
  let browser, lastPasswordAt = 0;
  const observers = new Set(), tokens = {}, sessions = {};
  try {
    process.loadEnvFile(path.join(ROOT, '.env'));
    const credentials = { owner: { email: process.env.COLIVING_STAGING_OWNER_EMAIL, password: process.env.COLIVING_STAGING_OWNER_PASSWORD },
      resident: { email: process.env.COLIVING_STAGING_RESIDENT_EMAIL, password: process.env.COLIVING_STAGING_RESIDENT_PASSWORD } };
    if (!credentials.owner.password || !credentials.resident.password || credentials.owner.email === credentials.resident.email) throw new Error('Distinct staging credentials required.');
    const runtime = createRequire(path.join(runtimeDirectory, 'package.json'))('playwright');
    browser = await launchHostedBrowser(runtime.chromium, { headless: true, executablePath: browserExecutable }); report.browser = browser.version();
    async function drain() { for (const observer of observers) await observer.drain(); }
    async function attach(role, width = 1280) {
      const context = await browser.newContext({ viewport: { width, height: width === 1280 ? 900 : 844 }, timezoneId: 'Asia/Singapore', reducedMotion: 'reduce', serviceWorkers: 'block' });
      const networkObserver = globalThis.__capacityObserveBrowserContext?.(context, { role });
      let observer;
      await context.route(url => url.origin === settings.origin && url.pathname.startsWith('/api/'), async route => {
        if (route.request().method() === 'GET') return route.continue({ headers: await observer.requestHeaders(route.request(), await route.request().allHeaders()) });
        report.counters.blockedWrites++; return route.abort('blockedbyclient');
      });
      await context.addInitScript({ content: `(${installPerformanceObserver.toString()})();if(sessionStorage.getItem('performance-pass-reload'))__performancePass.begin({name:'session-reload',section:'home',navigationStart:true});` });
      const page = await context.newPage(); page.setDefaultTimeout(hostedTimeout(60000)); page.setDefaultNavigationTimeout(hostedTimeout(60000));
      page.on('pageerror', () => { report.counters.javascriptErrors++; });
      observer = observeHostedApiReads({ page, context, origin: settings.origin, role, width,
        counters: report.counters, errors: report.apiErrorDetails, onDetailDropped: () => { report.apiErrorDetailsDropped++; },
        async afterSettle() {
          if (networkObserver && !(await networkObserver.drain()).complete) throw new Error('Response body evidence did not settle before teardown.');
        }, accept(value, authorization) {
          if (authorization?.startsWith('Bearer ')) tokens[role] = authorization;
          sessions[role] = value;
          if (role === 'resident' && !residentProjectionIsPrivate(value)) report.counters.privacyFailures++;
        } });
      observers.add(observer);
      return { context, page, settle: observer.settle, async close() { await observer.close(); observers.delete(observer); } };
    }
    async function signIn(page, role, name) { return boundedHostedOperation(() => signInWork(page, role, name), { timeoutMs: 60000, name: 'sdk-sign-in' }); }
    async function signInWork(page, role, name) {
      const wait = 3000 - (Date.now() - lastPasswordAt); if (wait > 0) await pause(wait);
      await page.goto(settings.origin + '/#/'); await page.locator('#password-email-control').waitFor();
      await page.locator('#password-email-control').fill(credentials[role].email);
      await page.locator('#password-value-control').fill(credentials[role].password);
      await begin(page, { name, section: 'home' }); lastPasswordAt = Date.now();
      await page.locator('#password-value-control').press('Enter');
      const measurement = await finish(page); await drain();
      const session = sessions[role], member = session?.members?.find(row => row.id === session.actor);
      if (!tokens[role] || session?.environment !== 'staging' || !member?.active || member.role !== (role === 'owner' ? 'owner' : 'resident')) throw new Error('Genuine staging identity could not be confirmed.');
      return measurement;
    }
    async function backup() {
      if (!tokens.owner || !sessions.owner) throw new Error('Owner session required.');
      const response = await fetchHosted(fetch, settings.origin + '/api/backup', { headers: { authorization: tokens.owner, 'X-Coliving-Request': '1', Origin: settings.origin }, signal: AbortSignal.timeout(hostedTimeout(60000)) }, 60000, { role: 'owner', operation: 'preservation-backup' });
      if (response.status !== 200) throw new Error('Household preservation read failed.');
      const value = await readHostedJson(response, { timeoutMs: 60000 }); if (!value.state?.household?.id || value.formatVersion !== 3) throw new Error('Invalid household capture.');
      return { sha256: hash(value.state), revision: value.state.household.revision, periods: value.state.billingPeriods?.length || 0 };
    }
    // Establish preservation before the measurement windows. This warms the
    // server; fresh browser sessions below are never labeled server-cold.
    const preflight = await attach('owner'); await signIn(preflight.page, 'owner', 'preflight');
    report.before = await boundedHostedOperation(backup, { timeoutMs: 60000, name: 'baseline-backup' });
    freezeHostedWorkload(performanceBudget({ roles: options.role ? 1 : 2, widths: options.width ? 1 : 2,
      logins: report.loginSamples, warmups: report.warmups, repetitions: report.repetitions, periods: report.before.periods }));
    await preflight.close();
    for (const role of options.role ? [options.role] : ['owner', 'resident']) {
      for (let sample = 0; sample < report.loginSamples; sample++) {
        const { page, close } = await attach(role);
        try { const row = await signIn(page, role, 'password-login'); report.measurements.push({ role, width: 1280, sample, browserState: 'fresh-storage', ...row }); }
        finally { await close(); }
        hostedCheckpoint('password-login', { completed: sample + 1, total: report.loginSamples });
      }
      for (const width of options.width ? [Number(options.width)] : [1280, 390]) {
        const { page, close, settle } = await attach(role, width);
        try {
          await signIn(page, role, 'navigation-setup');
          const add = row => { if (sample >= 0) report.measurements.push({ role, width, sample, browserState: 'restored-sdk-or-tab-memory', ...row }); };
          let sample;
          for (sample = -report.warmups; sample < report.repetitions; sample++) {
            // Reload reuses SDK persistence and discards the tab-memory cache.
            // Finish the old document's scheduled reads before disposing it;
            // this wait precedes the new document's reload timing marker.
            await settle();
            await page.evaluate(() => sessionStorage.setItem('performance-pass-reload', '1'));
            await page.reload({ timeout: hostedTimeout(60000) }); const restored = await finish(page); add(restored);
            for (const section of ['bills', 'attendance', 'balances', 'notifications', 'household', 'home']) {
              add(await measure(page, { name: 'navigate-' + section, section }, () => navigate(page, section)));
            }
            // Visit a previous period without persisting any financial change.
            await navigate(page, 'bills'); await ready(page, 'bills');
            const picker = page.getByLabel('Billing period', { exact: true });
            const ids = await picker.locator('option').evaluateAll(nodes => nodes.slice(0, 2).map(node => node.value));
            if (ids.length === 2) {
              add(await measure(page, { name: 'period-second', section: 'bills', periodId: ids[1] }, () => picker.selectOption(ids[1])));
              add(await measure(page, { name: 'period-return', section: 'bills', periodId: ids[0] }, () => picker.selectOption(ids[0])));
            }
            if (sample === 0) {
              const file = `${role}-${width}-ready.png`; await page.screenshot({ path: path.join(directory, file), fullPage: true }); report.screenshots.push(file);
            }
            await drain();
            hostedCheckpoint('navigation', { completed: sample + report.warmups + 1, total: report.warmups + report.repetitions });
          }
        } finally { await close(); }
      }
    }
    const final = await attach('owner'); await signIn(final.page, 'owner', 'final-preservation');
    report.after = await boundedHostedOperation(backup, { timeoutMs: 60000, name: 'final-backup' }); await final.close(); await drain();
    if (report.before.sha256 !== report.after.sha256 || report.before.revision !== report.after.revision) throw new Error('Household changed during the comparison window.');
    if (Object.values(report.counters).some(value => value !== 0)) throw new Error('Timing journey encountered a browser, read, privacy or mutation failure.');
    report.status = 'passed';
  } catch (cause) { report.status = 'failed'; report.failure ||= 'HOSTED_TIMING_FAILED'; fs.writeFileSync(output, JSON.stringify(report, null, 2)); recordHostedFailure('HOSTED_TIMING_FAILED', 'hosted-performance'); }
  finally {
    const closed = await Promise.allSettled([...observers].map(observer => observer.close({ settled: true, cleanup: true })));
    const failures = closed.filter(result => result.status === 'rejected').length;
    if (failures) recordHostedTeardownFailure(report, failures);
    try { if (browser) await hostedCleanup('browser-close', () => browser.close()); } catch { recordHostedTeardownFailure(report); }
    if (Object.values(report.counters).some(value => value !== 0)) { report.status = 'failed'; report.failure ||= 'HOSTED_TIMING_FAILED'; }
    report.diagnostics = diagnosticSnapshot(); report.endedAt = new Date().toISOString();
    for (const role of Object.keys(tokens)) delete tokens[role];
    fs.ftruncateSync(descriptor, 0); fs.writeFileSync(descriptor, JSON.stringify(report, null, 2)); fs.closeSync(descriptor);
  }
  console.log(JSON.stringify({ status: report.status, variant: options.variant, samples: report.measurements.length, counters: report.counters }));
  return report;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const options = parseArguments(process.argv.slice(2)); const result = await superviseHostedCli({ name: 'hosted-performance', root: ROOT, output: options.output }, async () => { const report = await runHostedPerformance(options); return { report, exitCode: report.status === 'passed' ? 0 : 1 }; }); process.exitCode = result.exitCode; }
  catch { console.error('Hosted performance setup stopped; review pinned configuration and the new private evidence path.'); process.exitCode = 1; }
}
