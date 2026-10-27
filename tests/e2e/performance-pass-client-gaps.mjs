// Functional release checks against an immutable, complete compiled candidate.
// This deliberately imports the read-only benchmark fixture and never builds,
// changes a household, or supplies synthetic authentication to application code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createPerformanceFixture, createCompiledFixtureServer, syntheticNetwork, buildManifest } from './performance-pass-local.mjs';
import { runtimeDirectory, browserExecutable, installPerformanceObserver, navigate } from './performance-pass-shared.mjs';
import { createInvoiceComposer, composerCommand, prepareBillingCommand } from '../../apps/client/src/billing-v3-client.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const fixedTime = '2026-10-26T04:00:00.000Z';
const storageKey = 'coliving-billing-v3:staging:benchmark-household:A';
const usage = 'node tests/e2e/performance-pass-client-gaps.mjs --candidate COMPLETE_BUILD --output NEW_PRIVATE_DIRECTORY';
function optionsFor(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!['--candidate', '--output'].includes(flag) || options[flag.slice(2)] || !args[i + 1]) throw new Error(usage);
    options[flag.slice(2)] = path.resolve(args[++i]);
  }
  if (!options.candidate || !fs.existsSync(path.join(options.candidate, 'index.html'))
    || !options.output?.startsWith(path.join(ROOT, '.private') + path.sep)) throw new Error(usage);
  return options;
}
const copy = value => JSON.parse(JSON.stringify(value));
function pendingDraft(data) {
  let counter = 0;
  const composer = createInvoiceComposer({ actor: 'A', members: data.state.members, periods: data.state.billingPeriods,
    month: '2026-10', makeId: prefix => `${prefix}-gap-check-${++counter}` });
  Object.assign(composer, { start: '2026-10-01', end: '2026-10-31', paidOn: '2026-10-26', reviewedRevision: data.state.household.revision });
  composer.rows[0].amount = '17.43';
  const draft = { selectedPeriod: data.state.billingPeriods[1].id, operationalMonth: '2026-10', composerOpen: true, composer,
    attendanceEdits: {}, pending: null, pendingFields: null, pendingRejected: false };
  prepareBillingCommand(draft, { household: data.state.household }, composerCommand(composer), () => 'command-gap-check-preserved');
  return draft;
}
async function stored(page) { return page.evaluate(key => JSON.parse(localStorage.getItem(key))?.draft, storageKey); }
async function seed(context, draft) {
  await context.addInitScript(({ key, draft }) => {
    // A reload must restore what the application actually persisted. Re-seeding
    // on every document would hide a loss of the pending submission identity.
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 1, draft }));
  }, { key: storageKey, draft });
}
async function signIn(page, origin, route = '/#/') {
  await page.goto(origin + route);
  await page.locator('#password-email-control').fill('owner@example.test');
  await page.locator('#password-value-control').fill('synthetic-password');
  await page.locator('#password-value-control').press('Enter');
}
async function ready(page, section) {
  await page.waitForFunction(section => document.querySelector('.v3-shell[data-load-state="ready"] .v3-main h1')?.textContent.trim().toLowerCase() === section, section);
}
async function tabTo(page, text) {
  for (let step = 0; step < 100; step++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(text => document.activeElement?.matches('button,uni-button') && document.activeElement.textContent.trim() === text, text)) return;
  }
  throw new Error(`The keyboard could not reach ${text}.`);
}
async function frames(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
async function waitForFault(fault) {
  // Node timers do not perturb a held browser request or unblock a loading gate.
  for (let step = 0; step < 200 && !fault.requests; step++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(fault.requests > 0, 'The selected real compiled asset must have been requested.');
}
function retainedSubmission(actual, expected) {
  assert.deepEqual(actual.pending, expected.pending, 'Control recovery must retain the exact command, identity and expected revision.');
  assert.deepEqual(actual.pendingFields, expected.pendingFields, 'Control recovery must retain the exact retry fields.');
  assert.equal(actual.composer.reviewedRevision, expected.composer.reviewedRevision, 'Loading controls must not silently review a form.');
  assert.equal(actual.composer.rows[0].amount, '17.43');
}

export async function runClientGapChecks(options) {
  fs.mkdirSync(options.output, { recursive: false });
  const manifest = buildManifest(options.candidate), data = createPerformanceFixture();
  const service = Object.keys(manifest).find(name => /\/ServicePeriodField\.[^.]+\.js$/.test(name));
  const css = Object.entries(manifest).filter(([name]) => name.endsWith('.css')).sort((a, b) => b[1].rawBytes - a[1].rawBytes)[0]?.[0];
  assert.ok(service && css, 'The complete candidate must include separate optional JS and CSS.');
  const requests = [], read = data.read;
  data.state.attendance.push({ id: 'gap-resident-away', mode: 'calendar', memberId: 'B', date: '2026-09-06', present: false, revision: data.state.household.revision });
  data.read = url => {
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
    const envelope = read(url);
    // The benchmark needs a stable fixed calendar count; these restoration
    // checks exercise the real endpoint's member/range filter instead.
    if (url.pathname === '/api/v3/startup' && url.searchParams.get('section') === 'attendance') {
      envelope.data.page.attendance = data.state.attendance.filter(row => row.memberId === (url.searchParams.get('memberId') || 'A')
        && row.date >= url.searchParams.get('start') && row.date <= url.searchParams.get('end'));
    }
    return envelope;
  };
  const { server, origin } = await createCompiledFixtureServer(options.candidate, data);
  const runtime = createRequire(path.join(runtimeDirectory, 'package.json'))('playwright');
  const browser = await runtime.chromium.launch({ headless: true, executablePath: browserExecutable });
  const report = { startedAt: new Date().toISOString(), buildDirectory: options.candidate, manifest, browserVersion: browser.version(),
    fixture: { revision: data.state.household.revision, date: fixedTime }, checks: [], limitations: [
      'These checks use the genuine compiled application and Firebase SDK with synthetic network responses; they do not measure real Firebase sign-in.',
      'A retained hidden composer conservatively keeps editing blocked on other pages until its controls finish loading. Cached values and navigation are checked separately.'
    ], status: 'running' };
  async function check(name, configure, action) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Singapore', reducedMotion: 'reduce', serviceWorkers: 'block' });
    const fault = { path: '', requests: 0, fail: false, gate: null };
    let release;
    const hold = resource => { fault.path = resource; fault.gate = new Promise(resolve => { release = resolve; }); };
    const unblock = () => { release?.(); fault.gate = null; };
    await syntheticNetwork(context, origin, fault);
    await context.addInitScript({ content: `(${installPerformanceObserver.toString()})({freezeTime:'${fixedTime}'});` });
    const page = await context.newPage(), javascriptErrors = [], mutations = [];
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => javascriptErrors.push(error.message));
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') mutations.push(request.method()); });
    try {
      await configure?.({ context, page, fault, hold });
      const details = await action({ context, page, fault, hold, unblock });
      assert.deepEqual(javascriptErrors, [], 'Compiled chunk handling must not throw an uncaught browser error.');
      assert.deepEqual(mutations, [], 'Functional loading checks must be read-only.');
      await page.screenshot({ path: path.join(options.output, `${name}.png`) });
      report.checks.push({ name, passed: true, assetRequests: fault.requests, ...details });
    } catch (cause) {
      report.checks.push({ name, passed: false, error: String(cause), javascriptErrors, mutations });
      fs.writeFileSync(path.join(options.output, `${name}-failure.json`), JSON.stringify({ error: String(cause), javascriptErrors, mutations,
        body: await page.locator('body').innerText().catch(() => ''), stored: await stored(page).catch(() => null) }, null, 2));
      await page.screenshot({ path: path.join(options.output, `${name}-failure.png`) }).catch(() => {});
    } finally { unblock(); await context.close(); fs.writeFileSync(path.join(options.output, 'results.json'), JSON.stringify(report, null, 2)); }
  }
  try {
    await check('reduced-motion-and-initial-keyboard-guard', ({ hold }) => hold('/api/v3/startup'), async ({ page, fault, unblock }) => {
      await signIn(page, origin); await waitForFault(fault);
      await page.locator('.v3-opening .loading-spinner').waitFor();
      assert.equal(await page.locator('.v3-opening .loading-spinner').evaluate(node => getComputedStyle(node).animationName), 'none');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), 'Sign out');
      assert.equal(await page.locator('.v3-content').count(), 0);
      unblock(); await ready(page, 'home');
      return { animation: 'none', initialTabTarget: 'Sign out' };
    });
    for (const [kind, resource] of [['javascript', service], ['stylesheet', css]]) {
      for (const action of ['navigate', 'logout']) {
        await check(`${kind}-pending-${action}`, ({ hold }) => hold('/' + resource), async ({ page, fault, unblock }) => {
          await signIn(page, origin); await ready(page, 'home');
          if (action === 'navigate') { await navigate(page, 'balances'); await ready(page, 'balances'); await navigate(page, 'home'); await ready(page, 'home'); }
          // The shared theme belongs to the calendar. Basic bill-entry text
          // fields can be ready without it, so only hold it on Attendance.
          if (kind === 'stylesheet') await navigate(page, 'attendance');
          else await page.getByRole('button', { name: 'Add bill', exact: true }).click();
          await waitForFault(fault);
          await page.waitForFunction(() => document.querySelector('.v3-shell')?.getAttribute('data-load-state') !== 'ready');
          if (kind === 'javascript') await page.waitForFunction(key => !!JSON.parse(localStorage.getItem(key))?.draft?.composer, storageKey);
          const unavailable = page.locator('.v3-content');
          assert.ok(!await unavailable.count() || await unavailable.evaluate(node => node.disabled), 'Required unavailable controls must block editing.');
          if (action === 'logout') {
            await page.locator('.v3-header').getByRole('button', { name: 'Sign out', exact: true }).click();
            await page.locator('#password-value-control').waitFor(); unblock();
            await page.waitForFunction(resource => performance.getEntriesByType('resource').some(row => new URL(row.name).pathname === '/' + resource && row.responseEnd > 0), resource);
            await frames(page);
            assert.equal(await page.locator('.v3-main,.composer,[role="dialog"]').count(), 0, 'Late controls must not restore authenticated content or dialogs.');
            assert.ok((await stored(page))?.[kind === 'javascript' ? 'composer' : 'attendance'], 'Sign out must keep unfinished input.');
          } else {
            await navigate(page, 'balances');
            await page.getByRole('heading', { name: 'Balances', exact: true }).waitFor();
            const content = page.locator('.v3-content'); await content.waitFor();
            assert.match(await content.innerText(), /12\.34/, 'A cached page must keep its matching values browsable.');
            if (kind === 'javascript') assert.equal(await content.evaluate(node => node.disabled), true, 'Required controls still loading must block edits.');
            assert.equal(await page.locator('.composer,[role="dialog"]').count(), 0);
            unblock(); await ready(page, 'balances'); await frames(page);
            assert.equal(await page.locator('.composer,[role="dialog"]').count(), 0, 'Late controls must not reopen the hidden composer.');
            assert.equal(await page.evaluate(() => !!document.activeElement?.closest('.composer,[role="dialog"]')), false, 'Late controls must not steal focus.');
            assert.ok((await stored(page))?.[kind === 'javascript' ? 'composer' : 'attendance'], 'Navigating away must retain unfinished input.');
          }
          return { selectedRoutePreserved: true, lateAuthenticatedContent: false };
        });
      }
    }
    for (const [kind, resource] of [['javascript', service], ['stylesheet', css]]) {
      const expected = pendingDraft(data);
      await check(`${kind}-keyboard-recovery-preserves-pending-command`, async ({ context, fault }) => { await seed(context, expected); fault.path = '/' + resource; fault.fail = true; }, async ({ page, fault }) => {
        await signIn(page, origin, '/#/pages/bills/index');
        await page.getByRole('button', { name: 'Retry loading', exact: true }).first().waitFor(); retainedSubmission(await stored(page), expected);
        assert.equal(await page.locator('.v3-content').count(), 0, 'Restored controls must not be revealed after a chunk failure.');
        fault.fail = false;
        await tabTo(page, 'Retry loading'); await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.v3-shell')?.getAttribute('data-load-state') === 'ready' || [...document.querySelectorAll('button,uni-button')].some(node => node.textContent.trim() === 'Reload controls'));
        let documentReload = false;
        if (await page.getByRole('button', { name: 'Reload controls', exact: true }).count()) {
          await tabTo(page, 'Reload controls');
          await page.evaluate(() => { globalThis.__gapDocumentIdentity = 'before-control-reload'; });
          await page.keyboard.press('Enter'); await ready(page, 'bills');
          documentReload = await page.evaluate(() => globalThis.__gapDocumentIdentity === undefined);
          assert.equal(documentReload, true, 'Explicit controls recovery must load a new document when the browser cached a failed module.');
        } else await ready(page, 'bills');
        const amount = page.locator('.composer input[aria-label="Amount (SGD)"]'); await amount.waitFor();
        assert.equal(await amount.inputValue(), '17.43'); assert.equal(await amount.isDisabled(), true, 'An unconfirmed submission must keep its form immutable.');
        retainedSubmission(await stored(page), expected);
        if (kind === 'stylesheet') assert.equal(await page.evaluate(resource => [...document.styleSheets].some(sheet => sheet.href && new URL(sheet.href).pathname === '/' + resource), resource), true);
        return { commandId: expected.pending.commandId, expectedRevision: expected.pending.expectedRevision, reviewedRevision: expected.composer.reviewedRevision, keyboardOnlyRecovery: true, documentReload };
      });
    }
    const expected = pendingDraft(data);
    await check('storage-failure-refuses-control-reload', async ({ context, fault }) => { await seed(context, expected); fault.path = '/' + css; fault.fail = true; }, async ({ page, fault }) => {
      await signIn(page, origin, '/#/pages/bills/index'); await page.getByRole('button', { name: 'Retry loading', exact: true }).first().waitFor();
      await page.evaluate(() => {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) { if (String(key).startsWith('coliving-billing-v3:')) throw new DOMException('Synthetic quota failure', 'QuotaExceededError'); return original.call(this, key, value); };
        globalThis.__gapDocumentIdentity = 'must-remain-open';
      });
      fault.fail = false; await tabTo(page, 'Retry loading'); await page.keyboard.press('Enter');
      await page.getByRole('button', { name: 'Reload controls', exact: true }).first().waitFor();
      await tabTo(page, 'Reload controls'); await page.keyboard.press('Enter');
      await page.getByText('Keep this page open: your unfinished entries could not be saved in this browser.', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => globalThis.__gapDocumentIdentity), 'must-remain-open', 'A failed synchronous draft save must refuse document reload.');
      retainedSubmission(await stored(page), expected);
      return { reloadRefused: true, commandId: expected.pending.commandId };
    });
    const attendanceDraft = { selectedPeriod: data.state.billingPeriods[0].id, operationalMonth: '2026-10', attendanceEdits: {},
      attendance: { memberId: 'B', start: '2026-09-04', end: '2026-09-10', absentDates: ['2026-09-06'], mode: 'absent', reason: 'Retained owner correction', edited: true, reviewedRevision: data.state.household.revision } };
    await check('restored-attendance-selection-follow-up', async ({ context }) => { await seed(context, attendanceDraft); }, async ({ page }) => {
      const from = requests.length;
      await signIn(page, origin, '/#/pages/attendance/index'); await ready(page, 'attendance');
      const reads = requests.slice(from).filter(row => row.path === '/api/v3/startup');
      assert.equal(reads.length, 2, 'Authentication must be followed by exactly one restored-selection read.');
      assert.equal(reads[0].query.section, 'attendance'); assert.equal(reads[0].query.memberId, undefined);
      assert.equal(reads[0].query.start, '2026-10-01'); assert.equal(reads[0].query.end, '2026-10-26');
      assert.equal(reads[1].query.memberId, 'B'); assert.equal(reads[1].query.start, '2026-09-04'); assert.equal(reads[1].query.end, '2026-09-10');
      assert.equal(await page.getByLabel('Resident', { exact: true }).inputValue(), 'B');
      assert.equal(await page.locator('#v3-attendance-start-control').inputValue(), '2026-09-04');
      assert.equal(await page.locator('#v3-attendance-end-control').inputValue(), '2026-09-10');
      assert.deepEqual((await stored(page)).attendance, attendanceDraft.attendance, 'Restoration must retain the edited dates, correction reason and reviewed revision.');
      assert.match(await page.locator('.v3-content').innerText(), /6 present days in this range/);
      return { startupReads: reads, reviewedRevision: attendanceDraft.attendance.reviewedRevision };
    });
    report.status = report.checks.every(check => check.passed) ? 'passed' : 'failed';
  } finally {
    report.endedAt = new Date().toISOString();
    fs.writeFileSync(path.join(options.output, 'results.json'), JSON.stringify(report, null, 2));
    await browser.close(); await new Promise(resolve => server.close(resolve));
  }
  return report;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const report = await runClientGapChecks(optionsFor(process.argv.slice(2))); console.log(JSON.stringify({ status: report.status, checks: report.checks.map(({ name, passed }) => ({ name, passed })) })); if (report.status !== 'passed') process.exitCode = 1; }
  catch (cause) { console.error('Client compiled verification stopped: ' + cause.message); process.exitCode = 1; }
}
