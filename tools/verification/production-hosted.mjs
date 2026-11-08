import { openSync, writeFileSync, closeSync, ftruncateSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSetupTargets, validateSetupFirebase } from '../setup-cloud.js';
import { readSetupEnv, readSetupFirebase } from '../setup-files.js';
import { resolveBrowserRuntime } from '../browser-runtime.js';
import { MAINTENANCE_TARGETS, hash } from '../migration/billing-v3-operator.js';
import { privateEvidencePath } from './capture-cloud-cpu.js';
import { diagnosticSnapshot } from './hosted-diagnostics.js';
import { observeHostedApiReads, readHostedBrowserJson } from './hosted-browser.mjs';
import { productionUiBudget } from './hosted-budget.js';
import { recordHostedFailure, superviseHostedCli, freezeHostedWorkload, hostedCheckpoint, boundedHostedOperation, hostedTimeout, hostedCleanup, launchHostedBrowser } from './hosted-runtime.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const productionHostedUsage = 'node tools/verification/production-hosted.mjs --output .private/verification/new-production.json. Genuine primary-owner login; production app API is GET-only.';
const pinned = MAINTENANCE_TARGETS.production;
class Failure extends Error { constructor(code) { super(code); this.code = code; } }
const stop = code => { throw new Failure(code); };

export function parseProductionHostedArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  if (args.length !== 2 || args[0] !== '--output' || !args[1] || args[1].startsWith('--')) throw Error(productionHostedUsage);
  return { output: args[1] };
}
export function productionHostedRequestAllowed(url, method) {
  const target = new URL(url);
  return method === 'GET' && target.origin === pinned.origin && !target.username && !target.password && /^\/api(?:\/|$)/.test(target.pathname);
}
export function assertProductionHostedTarget(target) {
  if (target?.environment !== 'production' || target.projectId !== pinned.firebaseProjectId || target.origin !== pinned.origin
    || target.accountId !== pinned.accountId || target.worker !== pinned.worker || target.databaseId !== pinned.databaseId || target.databaseName !== pinned.databaseName) stop('PINNED_PRODUCTION_TARGET_REQUIRED');
}

/** Passwords, SDK headers and raw household models live only in memory. No
 * storageState, screenshots, HTML or browser error text enters this report. */
export async function productionHostedJourney({ settings, credential, runtime, executablePath, now = () => new Date().toISOString(), onFailure = () => {} } = {}) {
  const report = { formatVersion: 1, kind: 'production-owner-genuine-browser-read-only', environment: 'production', startedAt: now(), status: 'running',
    scope: 'Genuine primary-owner Firebase SDK login, six pages at three widths, refresh, logout/relogin and unchanged canonical household backup. GET-only app API. Browser emulation does not establish physical-device or capacity acceptance.',
    checks: [], layouts: [], apiErrorDetails: [], backupReads: { attempted: 0, completed: 0, failed: 0 },
    counters: { apiReads: 0, apiErrors: 0, javascriptErrors: 0, blockedMutations: 0, envelopeFailures: 0, teardownFailures: 0 } };
  let browser, context, observer, authorization, initialSession, currentSession;
  const check = (condition, id) => { report.checks.push({ id, passed: !!condition }); if (!condition) stop(id); };
  const stage = name => { report.stage = name; hostedCheckpoint(name, { completed: report.layouts.length, total: 18 }); };
  try {
    assertProductionHostedTarget(settings);
    if (!runtime?.chromium || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(credential?.email || '') || typeof credential.password !== 'string' || !credential.password) stop('PRODUCTION_OWNER_CREDENTIALS_REQUIRED');
    freezeHostedWorkload(productionUiBudget());
    browser = await launchHostedBrowser(runtime.chromium, { headless: true, ...(executablePath ? { executablePath } : {}) });
    report.browser = browser.version?.();
    context = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Asia/Singapore', reducedMotion: 'reduce', serviceWorkers: 'block' });
    await context.route(url => /^\/api(?:\/|$)/.test(url.pathname), async route => {
      if (productionHostedRequestAllowed(route.request().url(), route.request().method())) {
        if (!observer) { if (diagnosticSnapshot()) stop('HOSTED_OBSERVER_REQUIRED'); return route.continue(); }
        return route.continue({ headers: await observer.requestHeaders(route.request(), await route.request().allHeaders()) });
      }
      report.counters.blockedMutations++; return route.abort('blockedbyclient');
    });
    const networkObserver = globalThis.__capacityObserveBrowserContext?.(context, { role: 'production-owner' });
    const page = await context.newPage();
    page.setDefaultTimeout(hostedTimeout(30000)); page.setDefaultNavigationTimeout(hostedTimeout(45000));
    page.on('pageerror', () => report.counters.javascriptErrors++);
    observer = observeHostedApiReads({ page, context, origin: settings.origin, role: 'production-owner', width: 'varied', counters: report.counters, errors: report.apiErrorDetails,
      async afterSettle() { if (networkObserver && !(await networkObserver.drain()).complete) stop('BODY_PROOF_INCOMPLETE'); },
      accept(value, header) {
        report.counters.apiReads++;
        const member = value.members?.find(row => row.id === value.actor);
        const valid = value.apiVersion === 3 && value.environment === 'production' && value.actor && value.household?.id
          && Number.isSafeInteger(value.household.revision) && member?.active === true && member.role === 'owner'
          && value.actor === value.household.primaryOwnerId;
        if (!valid || initialSession && (value.actor !== initialSession.actor || value.household.id !== initialSession.household.id)) report.counters.envelopeFailures++;
        if (valid) { currentSession = value; if (header?.startsWith('Bearer ')) authorization = header; }
      } });
    async function ready(section) {
      await page.waitForFunction(expected => {
        const shell = document.querySelector('.v3-shell[data-load-state="ready"][data-content-ready="true"]');
        const main = shell?.querySelector('.v3-main'), content = shell?.querySelector('.v3-content');
        if (!main || !content || content.disabled || main.getBoundingClientRect().width <= 0 || main.querySelector('h1')?.textContent.trim().toLowerCase() !== expected) return false;
        const headings = [...content.querySelectorAll('h2')].map(node => node.textContent.trim());
        if (expected === 'home') return !!content.querySelector('.overview-grid') && !content.textContent.includes('Opening saved records');
        if (expected === 'bills') return !!content.querySelector('.invoice-heading') || content.textContent.includes('No bills in this period');
        if (expected === 'attendance') return headings.includes('Your attendance calendar') && !!content.querySelector('#v3-attendance-start-control');
        if (expected === 'balances') return headings.includes('You owe') && headings.includes('Payment history');
        if (expected === 'notifications') return headings.includes('Active notices') || headings.includes('Notification history');
        return headings.includes('Residents and responsibility dates');
      }, section, { timeout: hostedTimeout(45000) });
    }
    async function navigate(section) { return boundedHostedOperation(() => navigateWork(section), { timeoutMs: 60000, name: 'browser-navigation' }); }
    async function navigateWork(section) {
      if (section === 'notifications') await page.locator('.v3-header').getByRole('button', { name: 'Open notifications', exact: true }).click();
      else if (section === 'household') await page.locator('.v3-header').getByRole('button', { name: 'Household', exact: true }).click();
      else {
        const navigation = await page.locator('.v3-bottom').isVisible() ? '.v3-bottom' : '.v3-sidebar';
        await page.locator(navigation).getByRole('button', { name: section[0].toUpperCase() + section.slice(1), exact: true }).click();
      }
      await ready(section); await observer.settle();
    }
    async function login(initial) { return boundedHostedOperation(() => loginWork(initial), { timeoutMs: 45000, name: 'sdk-sign-in' }); }
    async function loginWork(initial) {
      if (initial) await page.goto(settings.origin + '/#/');
      await page.locator('#password-email-control').waitFor();
      await page.locator('#password-email-control').fill(credential.email);
      await page.locator('#password-email-control').press('Enter');
      check(await page.locator('#password-value-control').evaluate(node => document.activeElement === node), `${initial ? 'initial' : 'repeat'}-email-enter-focuses-password`);
      await page.locator('#password-value-control').fill(credential.password);
      const bootstrap = page.waitForResponse(response => new URL(response.url()).origin === settings.origin
        && ['/api/v3/startup', '/api/v3/periods'].includes(new URL(response.url()).pathname) && response.status() === 200);
      await page.locator('#password-value-control').press('Enter');
      const response = await bootstrap;
      const value = await boundedHostedOperation(() => response.json(), { timeoutMs: 30000, name: 'sdk-session-body' });
      await ready('home'); await observer.settle();
      const member = value.members?.find(row => row.id === value.actor);
      check(value.apiVersion === 3 && value.environment === 'production' && member?.active === true && member.role === 'owner'
        && value.actor === value.household?.primaryOwnerId && !value.household.writesPaused, `${initial ? 'initial' : 'repeat'}-genuine-primary-owner-session`);
      const header = (await response.request().allHeaders()).authorization;
      check(header?.startsWith('Bearer '), `${initial ? 'initial' : 'repeat'}-genuine-sdk-authenticated-request`);
      authorization = header;
      if (initial) initialSession = value;
      else check(value.actor === initialSession.actor && value.household.id === initialSession.household.id, 'relogin-same-owner-and-household');
      check(await page.locator('.password-login').count() === 0, `${initial ? 'initial' : 'repeat'}-password-form-hidden`);
    }
    async function backup(operation) {
      check(authorization?.startsWith('Bearer '), 'genuine-owner-bearer-in-memory');
      return readHostedBrowserJson({ request: context.request, origin: settings.origin, role: 'owner', operation,
        headers: { Authorization: authorization, Origin: settings.origin, 'X-Coliving-Request': '1' },
        browser, context, counts: report.backupReads, onFailure() { report.counters.apiErrors++; },
        onResponse(response) { check(response.status() === 200, 'owner-backup-http-200'); },
        onBody(bytes) { check(bytes.length <= 16 * 1024 * 1024, 'owner-backup-bounded'); },
        validate(value) { check(value.formatVersion === 3 && value.source === 'shared-d1' && value.state?.modelVersion === 3
          && value.state.household.id === initialSession.household.id, 'owner-backup-current-model');
          return { sha256: hash(value.state), revision: value.state.household.revision }; } });
    }
    async function measure(width, section) {
      const layout = await page.evaluate(() => {
        const visible = node => { const box = node.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== 'hidden'; };
        const controls = [...new Set([...document.querySelectorAll('.v3-shell uni-button,.v3-shell button,.v3-shell input,.v3-shell select')].map(node => node.matches('input') ? node.closest('uni-input') || node : node))].filter(visible);
        return { width: innerWidth, contentWidth: document.documentElement.scrollWidth,
          undersizedControls: controls.filter(node => node.getBoundingClientRect().height < 43.5).length,
          bottomNavigationVisible: [...document.querySelectorAll('.v3-bottom')].some(visible), sidebarVisible: [...document.querySelectorAll('.v3-sidebar')].some(visible),
          visibleAlerts: [...document.querySelectorAll('.v3-shell [role=alert]')].filter(visible).length };
      });
      report.layouts.push({ section, ...layout });
      check(layout.contentWidth <= width + 1, `${section}-${width}-no-document-overflow`);
      check(layout.undersizedControls === 0, `${section}-${width}-touch-targets`);
      check(width <= 390 ? layout.bottomNavigationVisible && !layout.sidebarVisible : layout.sidebarVisible && !layout.bottomNavigationVisible, `${section}-${width}-responsive-navigation`);
      check(layout.visibleAlerts === 0, `${section}-${width}-no-visible-alerts`);
      check(await page.getByRole('button', { name: 'Add bill', exact: true }).isVisible(), `${section}-${width}-owner-action-present`);
    }
    stage('initial-genuine-owner-login'); await login(true);
    stage('baseline-owner-backup'); const baseline = await backup('baseline-backup');
    report.baselineSha256 = baseline.sha256; report.baselineRevision = baseline.revision;
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      for (const section of ['home', 'bills', 'attendance', 'balances', 'notifications', 'household']) {
        stage(`navigate-${section}-${width}`); await navigate(section); await measure(width, section);
      }
    }
    stage('refresh-retains-login'); await page.setViewportSize({ width: 1280, height: 900 }); await navigate('home');
    await observer.settle(); currentSession = null;
    await page.reload({ timeout: hostedTimeout(45000) }); await ready('home'); await observer.settle();
    check(await page.locator('.password-login').count() === 0 && currentSession?.actor === initialSession.actor
      && currentSession.household.id === initialSession.household.id, 'refresh-retains-same-owner-login');
    stage('signout-hides-private-ui'); await observer.settle();
    await page.locator('.v3-header').getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.locator('#password-email-control').waitFor(); await observer.settle();
    check(await page.locator('.v3-shell').count() === 0, 'signout-removes-private-shell');
    authorization = null; currentSession = null;
    stage('fresh-genuine-owner-relogin'); await login(false);
    stage('final-owner-backup'); const finalState = await backup('final-backup');
    report.finalSha256 = finalState.sha256; report.finalRevision = finalState.revision;
    check(report.finalSha256 === report.baselineSha256, 'full-household-state-unchanged');
    check(report.finalRevision === report.baselineRevision, 'household-revision-unchanged');
    await observer.settle();
    check(report.counters.blockedMutations === 0, 'no-production-mutation-attempts');
    check(report.counters.javascriptErrors === 0, 'no-uncaught-browser-errors');
    check(report.counters.apiErrors === 0, 'no-api-read-observation-failures');
    check(report.counters.envelopeFailures === 0, 'all-responses-same-approved-production-owner');
    report.status = 'passed'; stage('complete');
  } catch (error) { report.status = 'failed'; report.failure = error instanceof Failure ? error.code : 'PRODUCTION_BROWSER_CHECK_FAILED'; report.failedStage = report.stage; onFailure(report); recordHostedFailure('HOSTED_BROWSER_CHECK_FAILED', 'production-browser'); }
  finally {
    try {
      if (observer) await observer.close({ settled: true, cleanup: true });
      else if (context) await hostedCleanup('context-close', () => context.close());
    } catch { report.counters.teardownFailures++; report.status = 'failed'; report.failure ||= 'RESPONSE_TEARDOWN_FAILED'; }
    try { if (browser) await hostedCleanup('browser-close', () => browser.close()); }
    catch { report.counters.teardownFailures++; report.status = 'failed'; report.failure ||= 'BROWSER_TEARDOWN_FAILED'; }
    authorization = null; initialSession = null; currentSession = null;
    report.diagnostics = diagnosticSnapshot(); report.endedAt = now(); report.counters.checks = report.checks.length; report.counters.passedChecks = report.checks.filter(row => row.passed).length;
  }
  return report;
}

export async function runProductionHosted(options, { root = ROOT, env = process.env, targets = readSetupTargets, firebase = readSetupFirebase,
  credentials = readSetupEnv, browserRuntime = resolveBrowserRuntime, loadRuntime, journey = productionHostedJourney, log = console.log } = {}) {
  const settings = targets(root, env).find(value => value.environment === 'production');
  assertProductionHostedTarget(settings); validateSetupFirebase(settings, firebase(root, 'production'));
  const output = privateEvidencePath(root, options.output), descriptor = openSync(output, 'wx', 0o600);
  let report;
  try {
    const values = { ...credentials(root).values, ...env };
    const credential = { email: values.COLIVING_PRODUCTION_OWNER_EMAIL, password: values.COLIVING_PRODUCTION_OWNER_PASSWORD };
    const config = browserRuntime({ root, env });
    const runtime = loadRuntime ? await loadRuntime(config) : createRequire(join(config.moduleDir, 'package.json'))('playwright');
    report = await journey({ settings, credential, runtime, executablePath: config.executablePath,
      onFailure: partial => writeFileSync(output, JSON.stringify(partial, null, 2) + '\n') });
  } catch { report = { formatVersion: 1, kind: 'production-owner-genuine-browser-read-only', status: 'failed', failure: 'LOCAL_PRODUCTION_HOSTED_SETUP_FAILED' }; }
  finally { if (report) { ftruncateSync(descriptor, 0); writeFileSync(descriptor, JSON.stringify(report, null, 2) + '\n'); } closeSync(descriptor); }
  log(`Hosted production read-only verification: ${report.status}; ${report.counters?.passedChecks || 0}/${report.counters?.checks || 0} checks. Private evidence retained.`);
  return { report, exitCode: report.status === 'passed' ? 0 : 1 };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseProductionHostedArguments(process.argv.slice(2));
    if (options.help) console.log(productionHostedUsage);
    else process.exitCode = (await superviseHostedCli({ name: 'production-ui', root: ROOT, output: options.output }, () => runProductionHosted(options))).exitCode;
  } catch { console.error('Production hosted verification stopped. Review the pinned target, local account configuration and private evidence path.'); process.exitCode = 1; }
}
