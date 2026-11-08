import { readFileSync, writeFileSync, openSync, closeSync, mkdirSync, ftruncateSync } from 'node:fs';
import { dirname, basename, resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { HOSTED_V3_TARGET, validateHostedTarget } from '../../tools/verification/billing-v3-hosted.js';
import { diagnosticSnapshot } from '../../tools/verification/hosted-diagnostics.js';
import { observeHostedApiReads, readHostedBrowserJson } from '../../tools/verification/hosted-browser.mjs';
import { recordHostedFailure, superviseHostedCli, freezeHostedWorkload, hostedCheckpoint, boundedHostedOperation, hostedTimeout, hostedCleanup, launchHostedBrowser } from '../../tools/verification/hosted-runtime.js';
import { stagingUiBudget } from '../../tools/verification/hosted-budget.js';
import { privateEvidencePath } from '../../tools/verification/capture-cloud-cpu.js';
import { hash } from '../../tools/migration/billing-v3-operator.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const usage = 'node tests/e2e/billing-v3-hosted-ui.mjs --output .private/verification/new-hosted-ui.json [--headed]. Read-only genuine staging logins; no Save, confirmation, dismissal or other household mutation.';
class Failure extends Error { constructor(code) { super(code); this.code = code; } }
const stop = code => { throw new Failure(code); };

export function parseHostedUiArguments(args, env = {}) {
  const options = { headed: false, playwrightModuleDir: env.BILLING_UI_PLAYWRIGHT_DIR, executablePath: env.BILLING_UI_BROWSER_EXECUTABLE }, seen = new Set();
  if (args.length === 1 && args[0] === '--help') return { help: true };
  for (let index = 0; index < args.length; index++) {
    const key = args[index]; if (seen.has(key)) throw new Error(usage); seen.add(key);
    if (key === '--headed') options.headed = true;
    else if (key === '--output' && args[index + 1] && !args[index + 1].startsWith('--')) options.output = args[++index];
    else throw new Error(usage);
  }
  if (!options.output) throw new Error(usage); return options;
}

/** Only an app-API GET can leave the browser's API route guard. Firebase's
 * genuine SDK traffic is never intercepted, fulfilled or replaced. */
export function hostedUiRequestAllowed(url, method) {
  const target = new URL(url);
  if (target.origin !== HOSTED_V3_TARGET.origin || !/^\/api(?:\/|$)/.test(target.pathname) || target.username || target.password) return false;
  return method === 'GET';
}

export function residentProjectionIsPrivate(value) {
  if (value?.apiVersion !== 3 || value.environment !== 'staging' || !value.actor || !value.data) return false;
  const data = value.scope === 'startup' ? value.data.page : value.data, scope = value.scope === 'startup' ? value.data.section : value.scope;
  if (!data || typeof data !== 'object') return false;
  const forbidden = new Set(['sourceEvidence', 'commandHistory', 'requestJson', 'beforeJson', 'afterJson', 'loginIdentities']);
  function containsPrivate(item) {
    return !!item && typeof item === 'object' && Object.entries(item).some(([key, child]) => forbidden.has(key) || containsPrivate(child));
  }
  if (containsPrivate(data) || data.attendance?.some(row => row.memberId !== value.actor)
    || data.historicalCounts?.some(row => row.memberId !== value.actor)) return false;
  if (scope === 'balances' && ((data.payments || []).some(row => row.fromId !== value.actor && row.toId !== value.actor)
    || (data.obligations || []).some(row => row.fromId !== value.actor && row.toId !== value.actor))) return false;
  return true;
}

function assertSettings(settings) {
  if (!settings || Object.entries(HOSTED_V3_TARGET).some(([key, value]) => settings[key] !== value)) stop('PINNED_STAGING_TARGET_REQUIRED');
}

async function pageReady(page, section) {
  await page.waitForFunction(expected => {
    const shell = document.querySelector('.v3-shell[data-load-state="ready"][data-content-ready="true"]');
    const main = shell?.querySelector('.v3-main'), content = shell?.querySelector('.v3-content');
    if (!main || !content || content.disabled || main.getBoundingClientRect().width <= 0) return false;
    const section = main.querySelector('h1')?.textContent.trim().toLowerCase();
    if (expected && section !== expected) return false;
    const headings = [...content.querySelectorAll('h2')].map(node => node.textContent.trim());
    if (section === 'home') return !!content.querySelector('.overview-grid') && !content.textContent.includes('Opening saved records');
    if (section === 'bills') return !!content.querySelector('.invoice-heading') || content.textContent.includes('No bills in this period');
    if (section === 'attendance') return headings.includes('Your attendance calendar') && !!content.querySelector('#v3-attendance-start-control');
    if (section === 'balances') return headings.includes('You owe') && headings.includes('Payment history');
    if (section === 'notifications') return headings.includes('Active notices') || headings.includes('Notification history');
    return headings.includes('Residents and responsibility dates');
  }, section, { timeout: hostedTimeout(20000) });
}
async function navigate(page, section) {
  if (section === 'notifications') await page.getByRole('button', { name: 'Open notifications', exact: true }).filter({ visible: true }).click();
  else {
    const selector = await page.locator('.v3-bottom').isVisible() ? '.v3-bottom' : '.v3-sidebar';
    await page.locator(selector).getByRole('button', { name: section[0].toUpperCase() + section.slice(1), exact: true }).click();
  }
  await pageReady(page, section);
}
async function measureLayout(page) {
  return page.evaluate(() => {
    const visible = node => { const box = node.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== 'hidden'; };
    const controls = [...new Set([...document.querySelectorAll('.v3-shell uni-button,.v3-shell button,.v3-shell input,.v3-shell select')].map(node => node.matches('input') ? node.closest('uni-input') || node : node))].filter(visible);
    return { width: innerWidth, contentWidth: document.documentElement.scrollWidth,
      undersizedControls: controls.filter(node => node.getBoundingClientRect().height < 43.5).length,
      bottomNavigationVisible: [...document.querySelectorAll('.v3-bottom')].some(visible),
      sidebarVisible: [...document.querySelectorAll('.v3-sidebar')].some(visible) };
  });
}
async function enlargeText(page, enable) {
  await page.evaluate(on => {
    if (on) {
      const nodes = [...document.querySelectorAll('.v3-shell,.v3-shell *,[role=dialog],[role=dialog] *')];
      window.__billingUiFontRestore = nodes.map(node => ({ node, value: node.style.getPropertyValue('font-size'), priority: node.style.getPropertyPriority('font-size'), pixels: parseFloat(getComputedStyle(node).fontSize) }));
      for (const { node, pixels } of window.__billingUiFontRestore) if (Number.isFinite(pixels)) node.style.setProperty('font-size', `${pixels * 2}px`, 'important');
    } else {
      for (const { node, value, priority } of window.__billingUiFontRestore || []) if (value) node.style.setProperty('font-size', value, priority); else node.style.removeProperty('font-size');
      delete window.__billingUiFontRestore;
    }
  }, enable);
  // Allow the app's ResizeObserver to recompute the taller phone navigation.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/** Genuine deployed UI only. All credentials/tokens and raw read models stay
 * in memory. Screenshots may contain private household data and go only into
 * the caller's freshly reserved .private evidence directory. */
export async function hostedUiJourney({ settings, credentials, runtime, executablePath, headed = false, screenshotDir, now = () => new Date().toISOString(), onFailure = () => {} } = {}) {
  const report = { formatVersion: 1, kind: 'billing-v3-genuine-hosted-ui-read-only', environment: 'staging', startedAt: now(), status: 'running', checks: [], layouts: [], screenshots: [], apiErrorDetails: [], backupReads: { attempted: 0, completed: 0, failed: 0 },
    scope: 'Independent Chromium browser contexts with genuine deployed Firebase SDK login. No household writes. Responsive and text-size simulations; not physical iPhone/Android or CPU/quota certification.',
    counters: { apiReads: 0, blockedMutations: 0, javascriptErrors: 0, failedApiReads: 0, privacyFailures: 0 } };
  const check = (condition, code) => { report.checks.push({ id: code, passed: !!condition }); if (!condition) stop(code); };
  let browser; const contexts = {}, tokens = {}, sessions = {}, observers = new Map(), networkObservers = new Set();
  try {
    assertSettings(settings);
    if (!screenshotDir || !runtime?.chromium || !credentials?.owner?.password || !credentials?.resident?.password
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(credentials.owner.email || '') || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(credentials.resident.email || '')
      || credentials.owner.email.toLowerCase() === credentials.resident.email.toLowerCase()) stop('DISTINCT_STAGING_CREDENTIALS_REQUIRED');
    freezeHostedWorkload(stagingUiBudget());
    browser = await launchHostedBrowser(runtime.chromium, { headless: !headed, ...(executablePath ? { executablePath } : {}) });
    report.browser = browser.version?.();
    async function drain() { for (const observer of observers.values()) await observer.drain(); }
    async function screenshot(page, label) {
      if (!await page.locator('.v3-shell').filter({ visible: true }).count() || await page.locator('.password-login').filter({ visible: true }).count()) return;
      const filename = `${label}.png`; await page.screenshot({ path: join(screenshotDir, filename), fullPage: true }); report.screenshots.push(filename);
    }
    async function attach(role) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' }); contexts[role] = context;
      const networkObserver = globalThis.__capacityObserveBrowserContext?.(context, { role });
      if (networkObserver) networkObservers.add(networkObserver);
      let observer;
      await context.route(url => url.origin === settings.origin && /^\/api(?:\/|$)/.test(url.pathname), async route => {
        const request = route.request();
        if (hostedUiRequestAllowed(request.url(), request.method())) return route.continue({ headers: await observer.requestHeaders(request, await request.allHeaders()) });
        report.counters.blockedMutations++; return route.abort('blockedbyclient');
      });
      const page = await context.newPage(); page.setDefaultTimeout(hostedTimeout(20000)); page.setDefaultNavigationTimeout(hostedTimeout(30000));
      page.on('pageerror', () => { report.counters.javascriptErrors++; });
      const counters = { get apiErrors() { return report.counters.failedApiReads; }, set apiErrors(value) { report.counters.failedApiReads = value; } };
      observer = observeHostedApiReads({ page, context, origin: settings.origin, role, width: 'varied', counters, errors: report.apiErrorDetails,
        accept(value) { report.counters.apiReads++; if (role === 'resident' && !residentProjectionIsPrivate(value)) report.counters.privacyFailures++; },
        async afterSettle() { if (networkObserver && !(await networkObserver.drain()).complete) stop('BODY_PROOF_INCOMPLETE'); } });
      observers.set(page, observer);
      return page;
    }
    async function signIn(page, role, initial) { return boundedHostedOperation(() => signInWork(page, role, initial), { timeoutMs: 30000, name: 'sdk-sign-in' }); }
    async function signInWork(page, role, initial) {
      report.stage = `${role}-${initial ? 'initial-login' : 'relogin'}`; hostedCheckpoint(report.stage, { completed: report.layouts.length, total: 36 });
      if (initial) await page.goto(settings.origin + '/#/');
      await page.locator('#password-email-control').waitFor();
      await page.locator('#password-email-control').fill(credentials[role].email);
      await page.locator('#password-email-control').press('Enter');
      check(await page.locator('#password-value-control').evaluate(node => document.activeElement === node), `${role}-email-enter-focuses-password`);
      await page.locator('#password-value-control').fill(credentials[role].password);
      const response = page.waitForResponse(row => new URL(row.url()).origin === settings.origin && ['/api/v3/startup', '/api/v3/periods'].includes(new URL(row.url()).pathname) && row.status() === 200);
      await page.locator('#password-value-control').press('Enter'); const observed = await response, value = await observed.json(); await pageReady(page);
      // Use only the genuine SDK's successful authenticated bootstrap request, retained in
      // memory for two owner backup reads; never forge or persist a token.
      const authorization = (await observed.request().allHeaders()).authorization;
      if (!authorization?.startsWith('Bearer ')) stop('REAL_SDK_SESSION_REQUEST_REQUIRED'); tokens[role] = authorization;
      check(value.apiVersion === 3 && value.environment === 'staging' && !!value.actor && !value.household.writesPaused, `${role}-genuine-sdk-session`);
      const member = value.members.find(row => row.id === value.actor);
      check(member?.active && member.current && (role === 'owner' ? value.household.primaryOwnerId === value.actor && member.role === 'owner' : member.role === 'resident'), `${role}-approved-role`);
      if (sessions[role]) check(sessions[role].actor === value.actor && sessions[role].household.id === value.household.id, `${role}-relogin-same-identity`);
      sessions[role] = value; return value;
    }
    async function backup(page, operation) {
      report.stage = operation; hostedCheckpoint(operation, { completed: report.layouts.length, total: 36 });
      if (!tokens.owner) stop('REAL_OWNER_SESSION_REQUIRED');
      return readHostedBrowserJson({ request: page.request, origin: settings.origin, role: 'owner', operation,
        headers: { authorization: tokens.owner, 'X-Coliving-Request': '1', Origin: settings.origin },
        browser, context: contexts.owner, counts: report.backupReads, onFailure() { report.counters.failedApiReads++; },
        onResponse(response) { check(response.status() === 200, 'authenticated-backup-read'); },
        validate(value) { check(value.formatVersion === 3 && value.source === 'shared-d1' && value.state?.household.id === sessions.owner.household.id, 'current-d1-backup'); return value.state; } });
    }
    const owner = await attach('owner'), resident = await attach('resident');
    await signIn(owner, 'owner', true); await signIn(resident, 'resident', true);
    check(contexts.owner !== contexts.resident && sessions.owner.actor !== sessions.resident.actor && sessions.owner.household.id === sessions.resident.household.id, 'independent-contexts-and-identities');
    const before = await backup(owner, 'baseline-backup'); report.baselineSha256 = hash(before); report.baselineRevision = before.household.revision;
    for (const [role, page] of [['owner', owner], ['resident', resident]]) for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      for (const section of ['home', 'bills', 'attendance', 'balances', 'notifications']) {
        report.stage = `${role}-${section}-${width}`; hostedCheckpoint(report.stage, { completed: report.layouts.length, total: 36 });
        await navigate(page, section); await drain();
        const measured = await measureLayout(page); report.layouts.push({ role, section, ...measured });
        check(measured.contentWidth <= width + 1, `${role}-${section}-${width}-no-page-overflow`);
        check(measured.undersizedControls === 0, `${role}-${section}-${width}-touch-targets`);
        check(width <= 390 ? measured.bottomNavigationVisible && !measured.sidebarVisible : measured.sidebarVisible && !measured.bottomNavigationVisible, `${role}-${section}-${width}-responsive-navigation`);
        if (role === 'resident') {
          check(await page.getByRole('button', { name: /^(Add bill|Edit|Calculate split|Publish settlement|Record actual provider payment|Review historical repayment)$/ }).filter({ visible: true }).count() === 0, `resident-${section}-${width}-owner-actions-hidden`);
          if (section === 'attendance') check(await page.getByRole('combobox', { name: 'Resident', exact: true }).count() === 0, `resident-${width}-attendance-picker-private`);
        }
        await screenshot(page, `${role}-${section}-${width}`);
      }
    }
    report.stage = 'unsaved-composer-keyboard';
    await owner.setViewportSize({ width: 390, height: 900 }); await navigate(owner, 'home');
    await owner.getByRole('button', { name: 'Add bill', exact: true }).click();
    const amount = owner.locator('.composer').getByRole('textbox', { name: 'Amount (SGD)', exact: true }); await amount.waitFor();
    await amount.fill('17.43'); await amount.press('Tab');
    const focused = await owner.evaluate(() => { const element = document.activeElement, style = getComputedStyle(element); return { visible: element.getBoundingClientRect().height > 0, outline: style.outlineStyle, width: parseFloat(style.outlineWidth) }; });
    check(focused.visible && focused.outline !== 'none' && focused.width >= 2, 'keyboard-focus-visible');
    await owner.locator('.composer').getByRole('button', { name: 'Use billing month dates', exact: true }).click();
    const calendar = owner.locator('.composer').getByRole('button', { name: /^Open service period calendar/ });
    await calendar.focus(); await calendar.press('Enter'); await owner.getByRole('dialog', { name: 'Choose service period', exact: true }).waitFor();
    await owner.keyboard.press('Tab'); check(await owner.evaluate(() => !!document.activeElement.closest('[role=dialog]')), 'calendar-keyboard-focus-contained');
    await owner.keyboard.press('Escape'); await owner.getByRole('dialog', { name: 'Choose service period', exact: true }).waitFor({ state: 'hidden' });
    check(await calendar.evaluate(node => node === document.activeElement), 'calendar-escape-restores-focus');
    for (const width of [1280, 390, 320]) {
      await owner.setViewportSize({ width, height: 900 });
      for (const enlarged of [false, true]) {
        report.stage = `composer-${width}-${enlarged ? 'enlarged' : 'normal'}`;
        if (enlarged) await enlargeText(owner, true);
        const save = owner.locator('.composer .sticky-save').getByRole('button', { name: 'Save bill', exact: true }); await save.scrollIntoViewIfNeeded();
        const geometry = await save.evaluate(node => {
          const box = node.getBoundingClientRect(), nav = document.querySelector('.v3-bottom'), navBox = nav.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, height: box.height, viewport: innerHeight, navTop: navBox.height > 0 ? navBox.top : innerHeight };
        });
        const measured = await measureLayout(owner); report.layouts.push({ role: 'owner', section: 'unsaved-composer', enlargedText200Percent: enlarged, ...measured });
        check(measured.contentWidth <= width + 1 && geometry.height >= 44 && geometry.top >= 0 && geometry.bottom <= geometry.viewport + 1 && (width > 600 || geometry.bottom <= geometry.navTop + 1), `composer-${width}-${enlarged ? 'enlarged' : 'normal'}-save-visible`);
        await screenshot(owner, `owner-composer-${width}-${enlarged ? 'text200' : 'normal'}`);
        if (enlarged) await enlargeText(owner, false);
      }
    }
    report.stage = 'draft-recovery';
    await navigate(owner, 'home'); await owner.getByRole('button', { name: 'Add bill', exact: true }).click(); check(await amount.inputValue() === '17.43', 'draft-survives-navigation');
    await observers.get(owner).settle(); await owner.reload({ timeout: hostedTimeout(30000) }); await pageReady(owner); await owner.getByRole('button', { name: 'Add bill', exact: true }).click(); check(await amount.inputValue() === '17.43', 'draft-survives-refresh');
    const ownerKey = `coliving-billing-v3:staging:${encodeURIComponent(sessions.owner.household.id)}:${encodeURIComponent(sessions.owner.actor)}`;
    const residentIsolated = await resident.evaluate(key => !localStorage.getItem(key), ownerKey); check(residentIsolated, 'independent-resident-draft-storage');
    await observers.get(owner).settle(); await owner.getByRole('button', { name: 'Sign out', exact: true }).click(); await owner.locator('#password-email-control').waitFor();
    check(await owner.locator('.v3-shell').filter({ visible: true }).count() === 0, 'signout-hides-private-household');
    await observers.get(resident).settle(); await resident.reload({ timeout: hostedTimeout(30000) }); await pageReady(resident); check(await resident.locator('.v3-shell').isVisible(), 'owner-signout-leaves-resident-signed-in');
    await signIn(owner, 'owner', false); await owner.getByRole('button', { name: 'Add bill', exact: true }).click(); check(await amount.inputValue() === '17.43', 'draft-survives-genuine-relogin');
    report.stage = 'final-preservation';
    const after = await backup(owner, 'final-backup'); await drain(); report.finalSha256 = hash(after); report.finalRevision = after.household.revision;
    check(report.finalSha256 === report.baselineSha256, 'all-household-records-unchanged');
    for (const observer of observers.values()) await observer.settle();
    check(report.counters.blockedMutations === 0, 'no-household-mutation-attempts'); check(report.counters.privacyFailures === 0, 'resident-response-privacy');
    check(report.counters.javascriptErrors === 0 && report.counters.failedApiReads === 0, 'no-browser-or-api-read-failures');
    report.status = 'passed';
  } catch (error) { report.status = 'failed'; report.failure = error instanceof Failure ? error.code : 'BROWSER_CHECK_FAILED'; onFailure(report); recordHostedFailure('HOSTED_BROWSER_CHECK_FAILED', 'staging-browser'); }
  finally {
    for (const observer of observers.values()) {
      try { await observer.close({ settled: true, cleanup: true }); }
      catch { report.status = 'failed'; report.failure ||= 'HOSTED_TEARDOWN_FAILED'; report.counters.failedApiReads++; }
    }
    for (const observer of networkObservers) {
      try { if (!(await boundedHostedOperation(() => observer.drain(), { timeoutMs: 3000, name: 'response-proof', cleanup: true })).complete) throw new Error('Incomplete response proof'); }
      catch { report.status = 'failed'; report.failure ||= 'BODY_PROOF_INCOMPLETE'; report.counters.failedApiReads++; }
    }
    try { if (browser) await hostedCleanup('browser-close', () => browser.close()); } catch { report.status = 'failed'; report.failure ||= 'HOSTED_TEARDOWN_FAILED'; } report.endedAt = now();
    report.diagnostics = diagnosticSnapshot();
    report.counters.checks = report.checks.length; report.counters.passedChecks = report.checks.filter(row => row.passed).length;
    // No storageState, cookies, token dumps, raw HTML or error stack is saved.
    for (const role of Object.keys(tokens)) delete tokens[role];
  }
  return report;
}

export async function runHostedUi(options, { root = ROOT, env = process.env, loadEnv = process.loadEnvFile, read = name => JSON.parse(readFileSync(resolve(root, name), 'utf8')),
  journey = hostedUiJourney, loadRuntime, log = console.log } = {}) {
  const settings = validateHostedTarget(read('wrangler.billing-v3-staging.jsonc'), read('wrangler.billing-v3-production.jsonc'), read(env.COLIVING_FIREBASE_CONFIG || '.private/firebase/firebase-staging.json'), env);
  const output = privateEvidencePath(root, options.output); const descriptor = openSync(output, 'wx', 0o600);
  let report;
  try {
    const screenshotDir = join(dirname(output), basename(output, '.json') + '-screenshots'); mkdirSync(screenshotDir, { mode: 0o700 });
    loadEnv(resolve(root, '.env'));
    const credentials = { owner: { email: env.COLIVING_STAGING_OWNER_EMAIL, password: env.COLIVING_STAGING_OWNER_PASSWORD }, resident: { email: env.COLIVING_STAGING_RESIDENT_EMAIL, password: env.COLIVING_STAGING_RESIDENT_PASSWORD } };
    const runtime = loadRuntime ? await loadRuntime(options) : createRequire(options.playwrightModuleDir ? join(resolve(options.playwrightModuleDir), 'package.json') : join(root, 'apps/client/package.json'))('playwright');
    report = await journey({ ...options, settings, credentials, runtime, screenshotDir, onFailure: partial => writeFileSync(output, JSON.stringify(partial, null, 2)) }); ftruncateSync(descriptor, 0); writeFileSync(descriptor, JSON.stringify(report, null, 2) + '\n');
  } catch { report = { formatVersion: 1, kind: 'billing-v3-genuine-hosted-ui-read-only', status: 'failed', failure: 'LOCAL_HOSTED_UI_SETUP_FAILED' }; ftruncateSync(descriptor, 0); writeFileSync(descriptor, JSON.stringify(report, null, 2) + '\n'); }
  finally { closeSync(descriptor); }
  log(`Hosted staging UI read-only verification: ${report.status}; ${report.counters?.passedChecks || 0}/${report.counters?.checks || 0} checks. Private evidence retained.`);
  return { report, exitCode: report.status === 'passed' ? 0 : 1 };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const options = parseHostedUiArguments(process.argv.slice(2), process.env); if (options.help) console.log(usage); else process.exitCode = (await superviseHostedCli({ name: 'staging-ui', root: ROOT, output: options.output }, () => runHostedUi(options))).exitCode; }
  catch { console.error('Hosted UI verification stopped before execution. Check the pinned staging config, private output path and browser runtime settings. No private details were printed.'); process.exitCode = 1; }
}
