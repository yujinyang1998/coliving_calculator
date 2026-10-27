// Read-only checks against a complete compiled application. Firebase and API
// responses are synthetic; browser code, components and styles are unchanged.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createPerformanceFixture, createCompiledFixtureServer, syntheticNetwork, buildManifest } from './performance-pass-local.mjs';
import { runtimeDirectory, browserExecutable, installPerformanceObserver, navigate } from './performance-pass-shared.mjs';
import { createInvoiceComposer, composerCommand, prepareBillingCommand } from '../../apps/client/src/billing-v3-client.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixedTime = '2026-10-26T04:00:00.000Z';
const usage = 'node tests/e2e/bill-prefetch-checks.mjs --candidate COMPLETE_BUILD --output NEW_PRIVATE_DIRECTORY [--baseline-gap] [--case CHECK_NAME]';
function optionsFor(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--baseline-gap' && !options.baselineGap) { options.baselineGap = true; continue; }
    if (flag === '--case' && !options.caseName && args[i + 1]) { options.caseName = args[++i]; continue; }
    if (!['--candidate', '--output'].includes(flag) || options[flag.slice(2)] || !args[i + 1]) throw new Error(usage);
    options[flag.slice(2)] = path.resolve(args[++i]);
  }
  if (!options.candidate || !fs.existsSync(path.join(options.candidate, 'index.html'))
    || !options.output?.startsWith(path.join(root, '.private') + path.sep)) throw new Error(usage);
  return options;
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, message, timeout = 6000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await predicate()) return; await pause(20); }
  assert.fail(message);
}
async function ready(page, section = 'home') {
  await page.waitForFunction(section => document.querySelector('.v3-shell[data-load-state="ready"] .v3-main h1')?.textContent.trim().toLowerCase() === section, section);
}
async function idle(page) {
  // A painted ready page is the public prerequisite. Hold optional work until
  // the test deliberately gives the browser an idle opportunity.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => window.__runPrefetchIdle());
  await pause(40);
}
async function signIn(page, origin) {
  await page.goto(origin + '/#/');
  await page.locator('#password-email-control').fill('owner@example.test');
  await page.locator('#password-value-control').fill('synthetic-password');
  await page.locator('#password-value-control').press('Enter');
  await ready(page);
}

export async function runPrefetchChecks(options) {
  fs.mkdirSync(options.output, { recursive: false });
  const playwright = createRequire(path.join(runtimeDirectory, 'package.json'))('playwright');
  const browser = await playwright.chromium.launch({ headless: true, executablePath: browserExecutable });
  const report = { startedAt: new Date().toISOString(), status: 'running', build: options.candidate,
    manifest: buildManifest(options.candidate), browser: browser.version(), mode: 'compiled-synthetic-network', authenticationVerified: false,
    checks: [], limitations: ['No hosted deployment, real Firebase latency measurement or financial mutation is performed.',
      'reads records successful fixture-server responses; requests records every browser API fetch start, including failures and unfinished work.'] };
  async function check(name, action, { resident = false, idleSupported = true } = {}) {
    if (options.caseName && options.caseName !== name) return;
    const data = createPerformanceFixture(), reads = [], read = data.read;
    data.read = url => {
      reads.push({ scope: url.pathname.split('/').at(-1), query: Object.fromEntries(url.searchParams) });
      const result = read(url); if (resident) result.actor = 'B'; return result;
    };
    const { server, origin } = await createCompiledFixtureServer(options.candidate, data);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Singapore', reducedMotion: 'reduce', serviceWorkers: 'block' });
    await syntheticNetwork(context, origin);
    await context.addInitScript({ content: `(${installPerformanceObserver.toString()})({freezeTime:'${fixedTime}'});
      (()=>{const fetch=window.fetch;window.fetch=(...args)=>{const index=__performancePass.api.length,result=fetch(...args),record=__performancePass.api[index];if(record){const url=new URL(typeof args[0]==='string'?args[0]:args[0].url,location.href);record.path=url.pathname;record.parameters=Object.fromEntries(url.searchParams)}return result}})();
      ${idleSupported ? '(()=>{const queued=new Map();let next=0;window.requestIdleCallback=callback=>{queued.set(++next,callback);return next};window.cancelIdleCallback=id=>queued.delete(id);window.__runPrefetchIdle=()=>{const run=[...queued.values()];queued.clear();for(const callback of run)callback({didTimeout:false,timeRemaining:()=>50})}})();' : 'window.requestIdleCallback=undefined;'}` });
    const page = await context.newPage(), errors = [], mutations = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') mutations.push(request.method()); });
    const periods = () => reads.filter(row => row.scope === 'period');
    const expected = [...new Set([data.state.billingPeriods[0].id, ...data.state.billingPeriods.filter(row => row.month === '2026-10').map(row => row.id)])];
    const allWarm = () => expected.every(id => periods().some(row => row.query.periodId === id));
    let release;
    const holdPeriod = async ({ status = 200, advance = false } = {}) => {
      let calls = 0;
      const gate = new Promise(resolve => { release = resolve; });
      await context.route('**/api/v3/period?*', async route => {
        calls++;
        if (calls !== 1) return route.continue();
        await gate;
        if (advance) data.state.household.revision++;
        if (status !== 200) return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic preload interruption', code: status === 401 ? 'AUTH' : 'UNAVAILABLE' }) });
        return route.continue();
      });
      return () => calls;
    };
    try {
      const details = await action({ data, reads, page, context, origin, periods, expected, allWarm, holdPeriod, unblock: () => release?.() });
      assert.deepEqual(errors, [], 'No uncaught browser errors.');
      assert.deepEqual(mutations, [], 'Loading and update notices must not submit a financial command.');
      await page.screenshot({ path: path.join(options.output, `${name}.png`) });
      report.checks.push({ name, passed: true, reads, ...details });
    } catch (cause) {
      report.checks.push({ name, passed: false, error: String(cause), reads, errors, mutations });
      await page.screenshot({ path: path.join(options.output, `${name}-failure.png`) }).catch(() => {});
      fs.writeFileSync(path.join(options.output, `${name}-failure.txt`), await page.locator('body').innerText().catch(() => 'Page unavailable'));
    } finally {
      const requests = await page.evaluate(() => __performancePass.api.map(({ scope, path, parameters, startedMs, completedMs, status, bytes }) => ({ scope, path, parameters, startedMs, completedMs, status, bytes }))).catch(() => null);
      const result = report.checks.at(-1);
      result.requests = requests;
      result.apiCallsStarted = requests?.length ?? null;
      result.apiCallsCompleted = requests?.filter(row => row.completedMs !== null).length ?? null;
      result.apiCallsInFlight = requests?.filter(row => row.completedMs === null).length ?? null;
      release?.(); await context.close(); await new Promise(resolve => server.close(resolve)); fs.writeFileSync(path.join(options.output, 'results.json'), JSON.stringify(report, null, 2));
    }
  }
  try {
    await check('home-ready-before-data-prefetch', async ({ page, origin, periods, allWarm, expected }) => {
      await signIn(page, origin);
      assert.equal(periods().length, 0, 'Login readiness must precede speculative period reads.');
      await idle(page);
      await until(allWarm, 'Idle Home must preload the selected and operational-month bill data.', options.baselineGap ? 1200 : 6000);
      await ready(page);
      assert.equal(await page.getByRole('button', { name: 'Add bill', exact: true }).isEnabled(), true);
      assert.deepEqual(periods().map(row => row.query.periodId).sort(), expected.sort());
      const count = periods().length;
      await page.getByRole('button', { name: 'Add bill', exact: true }).click();
      await page.getByLabel('Amount (SGD)', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('Amount (SGD)', { exact: true }).isEnabled(), true);
      assert.equal(periods().length, count, 'A fully warmed form must require no additional API reads.');
      return { requiredPeriodCount: count };
    });
    if (!options.baselineGap) {
      await check('resident-home-does-not-prefetch', async ({ page, origin, periods }) => {
        await signIn(page, origin); await idle(page); await pause(150);
        assert.equal(periods().length, 0); assert.equal(await page.getByRole('button', { name: 'Add bill', exact: true }).count(), 0);
      }, { resident: true });
      await check('timer-fallback-still-runs-after-home-ready', async ({ page, origin, periods, allWarm }) => {
        await signIn(page, origin); assert.equal(periods().length, 0);
        await until(allWarm, 'Browsers without requestIdleCallback must eventually warm bill data.'); await ready(page);
      }, { idleSupported: false });
      await check('immediate-click-shares-pending-preload', async ({ page, origin, holdPeriod, unblock }) => {
        const calls = await holdPeriod(); await signIn(page, origin); await idle(page);
        await until(() => calls() === 1, 'Background data request must start after idle.');
        assert.equal(await page.getByRole('button', { name: 'Add bill', exact: true }).isEnabled(), true);
        await page.getByRole('button', { name: 'Add bill', exact: true }).click(); await pause(80);
        assert.equal(calls(), 1, 'The immediate click must join the existing selected-period read.');
        unblock(); await page.getByLabel('Amount (SGD)', { exact: true }).waitFor();
        assert.equal(await page.getByLabel('Amount (SGD)', { exact: true }).isEnabled(), true);
      });
      await check('home-revisit-reuses-same-revision-data', async ({ page, origin, periods, allWarm }) => {
        await signIn(page, origin); await idle(page); await until(allWarm, 'First Home visit must warm bill data.');
        const count = periods().length;
        await navigate(page, 'balances'); await ready(page, 'balances'); await navigate(page, 'home'); await ready(page);
        await idle(page); await pause(100); assert.equal(periods().length, count, 'Unchanged Home revisits must not repeat bill-detail reads.');
      });
      await check('navigation-cancels-queued-prefetch', async ({ page, origin, periods }) => {
        await signIn(page, origin); await navigate(page, 'balances'); await ready(page, 'balances');
        await idle(page); await pause(100); assert.equal(periods().length, 0, 'Leaving Home before idle must cancel its speculative work.');
      });
      await check('interrupted-preload-resumes-missing-periods-on-home-return', async ({ page, origin, periods, allWarm, holdPeriod, unblock, expected }) => {
        const calls = await holdPeriod(); await signIn(page, origin); await idle(page);
        await until(() => calls() === 1, 'The first background read must start.');
        await navigate(page, 'balances'); await ready(page, 'balances'); unblock();
        await until(() => periods().length === 1, 'The already-started selected-period read may finish in cache.'); await pause(60);
        assert.equal(calls(), 1, 'The retired Home generation must not continue to later periods.');
        await navigate(page, 'home'); await ready(page); await idle(page);
        await until(allWarm, 'Returning Home must warm the remaining operational-month data.');
        assert.equal(periods().filter(row => row.query.periodId === expected[0]).length, 1, 'The completed same-revision read must be reused.');
        assert.equal(periods().length, expected.length);
      });
      await check('late-newer-prefetch-invalidates-current-page-without-replacing-it', async ({ page, origin, periods, holdPeriod, unblock }) => {
        const calls = await holdPeriod({ advance: true }); await signIn(page, origin); await idle(page);
        await until(() => calls() === 1, 'The Home background read must start.');
        await navigate(page, 'balances'); await ready(page, 'balances'); unblock();
        await until(() => periods().length === 1, 'The retired response must finish in the shared cache.');
        await until(async () => /Household data changed/.test(await page.locator('.v3-main').innerText()), 'A late newer preload must notify the current page instead of leaving obsolete values editable.', 1200);
        assert.equal(await page.locator('.v3-main h1').textContent(), 'Balances', 'The late Home response must not replace the selected page.');
        assert.equal(await page.getByRole('button', { name: 'Record transfer', exact: true }).isDisabled(), true, 'Older visible records must become read-only.');
        assert.equal(await page.getByRole('button', { name: 'Add bill', exact: true }).isDisabled(), true);
        const refresh = page.getByRole('button', { name: 'Refresh saved records', exact: true });
        assert.equal(await refresh.isEnabled(), true); await refresh.click(); await ready(page, 'balances');
        assert.match(await page.locator('.v3-content').innerText(), /12\.34/);
      });
      await check('network-prefetch-failure-keeps-home-usable-and-retries-on-click', async ({ page, origin, holdPeriod, unblock }) => {
        const calls = await holdPeriod({ status: 503 }); await signIn(page, origin); await idle(page);
        await until(() => calls() === 1, 'Background read must start.'); unblock(); await pause(100); await ready(page);
        assert.equal(await page.locator('.notice.error').count(), 0, 'An optional network failure must not present a Home error.');
        await page.getByRole('button', { name: 'Add bill', exact: true }).click();
        await page.getByLabel('Amount (SGD)', { exact: true }).waitFor(); assert.ok(calls() >= 2, 'Demand loading must retry failed speculative work.');
      });
      await check('preload-auth-failure-signs-out', async ({ page, origin, holdPeriod, unblock }) => {
        const calls = await holdPeriod({ status: 401 }); await signIn(page, origin); await idle(page);
        await until(() => calls() === 1, 'Background read must start.'); unblock();
        await page.locator('#password-email-control').waitFor(); assert.equal(await page.locator('.v3-shell').count(), 0);
      });
      await check('logout-retires-in-flight-prefetch', async ({ page, origin, holdPeriod, unblock, reads }) => {
        const calls = await holdPeriod(); await signIn(page, origin); await idle(page);
        await until(() => calls() === 1, 'Background read must start.');
        await page.getByRole('button', { name: 'Sign out', exact: true }).click(); await page.locator('#password-email-control').waitFor();
        const count = reads.length; unblock(); await pause(150);
        assert.equal(await page.locator('.v3-shell').count(), 0); assert.equal(reads.length - count <= 1, true, 'Retired preload must not continue to later periods.');
      });
      await check('newer-background-data-refreshes-home-without-a-draft', async ({ page, origin, data, holdPeriod, unblock, reads }) => {
        const calls = await holdPeriod({ advance: true }); await signIn(page, origin); await idle(page);
        await until(() => calls() === 1, 'Background read must start.'); unblock();
        await until(() => reads.filter(row => row.scope === 'startup').length >= 2, 'A newer preload must safely revalidate Home.');
        await ready(page);
        assert.equal(await page.getByRole('button', { name: 'Add bill', exact: true }).isEnabled(), true);
        assert.match(await page.locator('.v3-main').innerText(), /Household data changed/);
        const settledReads = reads.length, previousRead = data.read;
        // Continuing household changes must not turn an optional preload into
        // a self-renewing request/refresh loop after this automatic refresh.
        data.read = url => { if (url.pathname === '/api/v3/period') data.state.household.revision++; return previousRead(url); };
        await idle(page); await idle(page); await pause(80);
        assert.equal(reads.length, settledReads, 'A prefetch-triggered refresh must not automatically start another preload cycle.');
      });
      await check('newer-background-data-prompts-and-preserves-an-unopened-draft', async ({ page, context, origin, data, holdPeriod, unblock }) => {
        const composer = createInvoiceComposer({ actor: 'A', members: data.state.members, periods: data.state.billingPeriods, month: '2026-10', makeId: prefix => prefix + '-preserved-test' });
        composer.rows[0].amount = '19.23'; composer.reviewedRevision = data.state.household.revision;
        await context.addInitScript(composer => localStorage.setItem('coliving-billing-v3:staging:benchmark-household:A', JSON.stringify({ version: 1, draft: { composer, composerOpen: false } })), composer);
        const calls = await holdPeriod({ advance: true }); await signIn(page, origin); await idle(page);
        await until(() => calls() === 1, 'Background read must start.'); unblock();
        const refresh = page.getByRole('button', { name: 'Refresh saved records', exact: true });
        await refresh.waitFor(); assert.equal(await refresh.isEnabled(), true, 'Newer background data must have an actionable refresh path.');
        const retained = await page.evaluate(() => JSON.parse(localStorage.getItem('coliving-billing-v3:staging:benchmark-household:A')).draft.composer);
        assert.equal(retained.rows[0].amount, '19.23'); assert.equal(retained.reviewedRevision, composer.reviewedRevision);
        await refresh.click();
        const acknowledge = page.getByRole('button', { name: 'I reviewed my retained entries', exact: true }).first();
        await acknowledge.waitFor();
        const refreshed = await page.evaluate(() => JSON.parse(localStorage.getItem('coliving-billing-v3:staging:benchmark-household:A')).draft.composer);
        assert.equal(refreshed.rows[0].amount, '19.23'); assert.equal(refreshed.reviewedRevision, composer.reviewedRevision, 'Refresh requires explicit review before the draft revision advances.');
        await acknowledge.click();
        const acknowledged = await page.evaluate(() => JSON.parse(localStorage.getItem('coliving-billing-v3:staging:benchmark-household:A')).draft.composer);
        assert.equal(acknowledged.reviewedRevision, data.state.household.revision);
        assert.equal(acknowledged.rows[0].amount, '19.23'); assert.equal(acknowledged.id, composer.id); assert.equal(acknowledged.rows[0].id, composer.rows[0].id);
      });
      await check('focus-update-preserves-unfinished-bill', async ({ page, origin, data, allWarm }) => {
        await signIn(page, origin); await idle(page); await until(allWarm, 'Bill data must warm.');
        await page.getByRole('button', { name: 'Add bill', exact: true }).click(); await page.getByLabel('Amount (SGD)', { exact: true }).fill('42.37');
        const before = await page.evaluate(() => JSON.parse(localStorage.getItem('coliving-billing-v3:staging:benchmark-household:A')).draft);
        data.state.household.revision++;
        const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v3/startup');
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await refreshed;
        await page.waitForFunction(() => !document.querySelector('.v3-shell[data-load-state="updating"]'));
        await until(async () => /updated|newer|changed/i.test(await page.locator('.v3-main').innerText()), 'A foreground revision change must produce an understandable update notice.');
        const after = await page.evaluate(() => JSON.parse(localStorage.getItem('coliving-billing-v3:staging:benchmark-household:A')).draft);
        assert.equal(after.composer.rows[0].amount, '42.37'); assert.equal(after.composer.reviewedRevision, before.composer.reviewedRevision, 'Background refresh cannot silently review a retained form.');
        assert.match(await page.locator('.v3-main').innerText(), /review/i);
      });
      await check('update-notice-preserves-an-unconfirmed-save-exactly', async ({ page, context, origin, data, allWarm }) => {
        const composer = createInvoiceComposer({ actor: 'A', members: data.state.members, periods: data.state.billingPeriods, month: '2026-10', makeId: prefix => prefix + '-pending-test' });
        Object.assign(composer, { start: '2026-10-01', end: '2026-10-31', paidOn: '2026-10-26', reviewedRevision: data.state.household.revision });
        composer.rows[0].amount = '23.19';
        const draft = { composer, composerOpen: false, pending: null, pendingFields: null, pendingRejected: false };
        prepareBillingCommand(draft, { household: data.state.household }, composerCommand(composer), () => 'command-pending-preserved-test');
        await context.addInitScript(draft => localStorage.setItem('coliving-billing-v3:staging:benchmark-household:A', JSON.stringify({ version: 1, draft })), draft);
        await signIn(page, origin); await idle(page); await until(allWarm, 'Bill data must warm without submitting a pending command.');
        data.state.household.revision++;
        const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v3/startup');
        await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await refreshed;
        await page.waitForFunction(() => !document.querySelector('.v3-shell[data-load-state="updating"]'));
        await page.getByText(/Household data changed/).waitFor();
        const retained = await page.evaluate(() => JSON.parse(localStorage.getItem('coliving-billing-v3:staging:benchmark-household:A')).draft);
        assert.deepEqual(retained.pending, draft.pending); assert.deepEqual(retained.pendingFields, draft.pendingFields);
        assert.equal(retained.composer.id, composer.id); assert.equal(retained.composer.rows[0].amount, '23.19'); assert.equal(retained.composer.reviewedRevision, composer.reviewedRevision);
        assert.equal(await page.getByRole('button', { name: 'I reviewed my retained entries', exact: true }).count(), 0, 'An unknown save outcome cannot be cleared by the new-data review action.');
        const retry = page.getByRole('button', { name: 'Retry same save', exact: true });
        await retry.waitFor(); assert.equal(await retry.isEnabled(), true, 'The new-data notice must retain an actionable exact-save retry.');
      });
    }
    report.status = report.checks.length > 0 && report.checks.every(row => row.passed) ? 'passed' : 'failed';
    report.endedAt = new Date().toISOString(); fs.writeFileSync(path.join(options.output, 'results.json'), JSON.stringify(report, null, 2));
    return report;
  } finally { await browser.close(); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runPrefetchChecks(optionsFor(process.argv.slice(2)));
  console.log(JSON.stringify({ status: result.status, checks: result.checks.map(({ name, passed, error }) => ({ name, passed, error })) }, null, 2));
  if (result.status !== 'passed') process.exitCode = 1;
}
