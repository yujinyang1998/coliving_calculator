import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { assertLocalUiTarget, uiHarnessOptions } from './billing-v3-ui.mjs';

/** Actual uni-app compiled controls with loopback-only synthetic auth/API data.
 * This checks browser semantics, not hosted identity or database correctness. */
export async function verifyCompiledBillingControls(options = {}) {
  const root = fileURLToPath(new URL('../../', import.meta.url)), buildRoot = path.join(root, 'apps/client/dist/build/h5');
  const require = createRequire(path.join(root, 'apps/client/package.json'));
  const runtime = options.playwrightModuleDir ? createRequire(path.join(path.resolve(options.playwrightModuleDir), 'package.json'))('playwright') : require('playwright');
  const commands = [], report = { mode: 'compiled-uni-local-synthetic', recordedAt: new Date().toISOString(), authenticationVerified: false, databaseVerified: false, externalNetworkBlocked: true, checks: [] };
  const envelope = (scope, data) => ({ apiVersion: 3, actor: 'A', environment: 'staging', scope,
    household: { id: 'compiled-controls-fixture', name: 'Synthetic compiled controls', revision: 0, primaryOwnerId: 'A', currency: 'SGD', writesPaused: false, policies: {}, roomNames: { room: 'Shared room' }, entryPresets: [], checklistTemplate: ['internet'] },
    members: [{ id: 'A', name: 'Synthetic owner', role: 'owner', active: true, current: true, roomId: 'room' }, { id: 'B', name: 'Synthetic resident', role: 'resident', active: true, current: true, roomId: 'room' }], data });
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (url.pathname.startsWith('/api/')) {
        response.setHeader('content-type', 'application/json');
        if (request.method === 'POST') {
          let body = ''; for await (const chunk of request) body += chunk;
          commands.push(JSON.parse(body)); response.statusCode = 503;
          response.end(JSON.stringify({ error: 'Synthetic unavailable: retain this pending submission.', code: 'UNAVAILABLE' })); return;
        }
        const scope = url.pathname.split('/').at(-1);
        response.end(JSON.stringify(envelope(scope, scope === 'startup' ? { section: url.searchParams.get('section') || 'home', billingPeriods: [], selectedPeriodId: '', page: { bills: [], invoices: [], payments: [], settlements: [], calculations: [], historicalBreakdown: null, chargeCount: 0, invoiceCount: 0 } } : scope === 'periods' ? { billingPeriods: [] } : { attendance: [], payments: [], obligations: [] }))); return;
      }
      const target = path.resolve(buildRoot, '.' + decodeURIComponent(url.pathname));
      if (target !== buildRoot && !target.startsWith(buildRoot + path.sep)) { response.writeHead(404).end(); return; }
      const file = fs.existsSync(target) && fs.statSync(target).isFile() ? target : path.join(buildRoot, 'index.html');
      let data = fs.readFileSync(file);
      if (file.endsWith('.js') && /^(PageShell|BillingV3Entry)\./.test(path.basename(file))) {
        report.compiledPageSha256 = createHash('sha256').update(data).digest('hex');
        let text = data.toString(); const actor = text.match(/getAccessToken:\(\)=>\s*(\w+)\.getIdToken\(\)/)?.[1];
        if (!actor) throw new Error('Compiled auth boundary changed; review the local fixture adapter.');
        // Replace calls only in this local HTTP response. Never modify the build
        // on disk, deploy these bytes, or run this harness against a hosted URL.
        text = text.replaceAll(actor + '.getIdToken()', 'Promise.resolve("synthetic-controls-token")')
          .replaceAll(actor + '.currentUser()', '({uid:"synthetic-controls-owner",emailVerified:true})')
          .replaceAll(actor + '.currentUser?.()', '({uid:"synthetic-controls-owner",emailVerified:true})')
          .replaceAll(actor + '.ready()', 'Promise.resolve({uid:"synthetic-controls-owner",emailVerified:true})')
          .replaceAll(actor + '.subscribe(', '(()=>()=>{})(');
        data = Buffer.from(text);
      }
      response.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'); response.end(data);
    } catch { response.writeHead(500).end('Synthetic fixture unavailable.'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = assertLocalUiTarget(`http://127.0.0.1:${server.address().port}`); let browser;
  const output = path.join(root, '.private/ui-qa'); fs.mkdirSync(output, { recursive: true });
  try {
    browser = await runtime.chromium.launch({ headless: true, ...(options.executablePath ? { executablePath: options.executablePath } : {}) });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort('blockedbyclient'));
    const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(10000);
    await page.goto(origin + '/#/pages/bill-add/index');
    const composer = page.locator('.composer'), amount = composer.getByRole('textbox', { name: 'Amount (SGD)', exact: true });
    await amount.waitFor(); assert.equal(await amount.evaluate(node => node.tagName), 'INPUT');
    assert.equal(await composer.getByLabel('Category', { exact: true }).evaluate(node => node.tagName), 'SELECT');
    assert.equal(await composer.getByLabel('Who paid the provider?', { exact: true }).evaluate(node => node.tagName), 'SELECT');
    report.checks.push('compiled native amount/category/payer controls have accessible names');
    await amount.evaluate(node => node.closest('uni-label').click());
    assert.equal(await amount.evaluate(node => document.activeElement === node), true);
    report.checks.push('clicking the compiled label focuses its native field');
    await composer.getByRole('button', { name: 'Use billing month dates', exact: true }).click();
    await amount.fill('not-an-amount'); await composer.getByRole('button', { name: 'Save bill', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.composer input[aria-label="Amount (SGD)"]')?.getAttribute('aria-invalid') === 'true');
    assert.ok(await amount.getAttribute('aria-describedby')); assert.equal(commands.length, 0);
    report.checks.push('native validation feedback is forwarded without making a save');
    await amount.fill('1.00');
    await page.waitForFunction(() => document.querySelector('.composer .sticky-save strong')?.textContent.includes('1.00'));
    // Reproduce two keystrokes and an immediate action inside uni-input's
    // 100ms model-update throttle window. The actual native field is current.
    await page.evaluate(() => {
      const input = document.querySelector('.composer input[aria-label="Amount (SGD)"]'); input.focus();
      input.value = '2'; input.dispatchEvent(new Event('input', { bubbles: true }));
      input.value = '20.75'; input.dispatchEvent(new Event('input', { bubbles: true })); input.blur();
      [...document.querySelectorAll('.composer uni-button')].find(node => node.textContent.trim() === 'Save bill').click();
    });
    await page.waitForFunction(() => [...document.querySelectorAll('[role=alert]')].some(node => node.textContent.includes('Synthetic unavailable')));
    assert.equal(commands.length, 1); report.capturedSyntheticAmount = commands[0].invoice.bills[0].amount;
    if (report.capturedSyntheticAmount === '20.75') report.checks.push('immediate save captures the latest full native amount');
    const add = composer.getByRole('button', { name: '+ Add another charge', exact: true });
    assert.equal(await composer.locator('fieldset').evaluate(node => node.disabled), true);
    assert.equal(await add.getAttribute('aria-disabled'), 'true'); assert.equal(await add.getAttribute('tabindex'), '-1');
    const before = await composer.locator('.charge-row').count();
    await add.evaluate(node => { node.click(); node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    assert.equal(await composer.locator('.charge-row').count(), before);
    report.checks.push('pending-save fieldset blocks mouse and keyboard mutations');
    await composer.locator('fieldset').evaluate(node => { node.disabled = false; });
    await page.waitForFunction(() => [...document.querySelectorAll('.composer uni-button')].find(node => node.textContent.trim() === '+ Add another charge')?.getAttribute('aria-disabled') === 'false');
    assert.equal(await add.getAttribute('tabindex'), '0');
    await add.evaluate(node => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    assert.equal(await composer.locator('.charge-row').count(), before + 1);
    report.checks.push('reenabling a fieldset restores keyboard activation exactly once');
    report.layouts = [];
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const layout = await page.evaluate(() => ({ width: innerWidth, contentWidth: document.documentElement.scrollWidth,
        amountHeight: document.querySelector('.composer input[aria-label="Amount (SGD)"]').getBoundingClientRect().height }));
      assert.ok(layout.contentWidth <= layout.width, `Unexpected overflow at ${width}px`);
      assert.ok(layout.amountHeight >= 44, `Native amount target is too short at ${width}px`);
      report.layouts.push(layout);
    }
    report.checks.push('compiled native amount target and page width at desktop,390px,320px');
    assert.deepEqual(errors, []); report.javascriptErrors = 0;
    report.passed = report.capturedSyntheticAmount === '20.75';
    fs.writeFileSync(path.join(output, `compiled-billing-controls-${report.recordedAt.replace(/[:.]/g, '-')}-${report.passed ? 'pass' : 'fail'}.json`), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(output, 'compiled-billing-controls.json'), JSON.stringify(report, null, 2));
    assert.equal(report.capturedSyntheticAmount, '20.75'); return report;
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(await verifyCompiledBillingControls(uiHarnessOptions(process.argv.slice(2), process.env))));
}
