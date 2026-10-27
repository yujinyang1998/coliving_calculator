import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { assertLocalUiTarget, uiHarnessOptions } from './billing-v3-ui.mjs';

// Inspect the real uni-app output. Synthetic credential requests are intercepted
// before the network; this test does not certify a hosted authentication login.
export async function verifyCompiledPasswordLogin(options = {}) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const buildRoot = path.join(root, 'apps/client/dist/build/h5');
  if (!fs.existsSync(path.join(buildRoot, 'index.html'))) throw new Error('Build the v3 web app before running its compiled login check.');
  const require = createRequire(path.join(root, 'apps/client/package.json'));
  const runtime = options.playwrightModuleDir
    ? createRequire(path.join(path.resolve(options.playwrightModuleDir), 'package.json'))('playwright') : require('playwright');
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const target = path.resolve(buildRoot, '.' + decodeURIComponent(url.pathname));
    if (target !== buildRoot && !target.startsWith(buildRoot + path.sep)) { response.writeHead(404).end(); return; }
    const file = fs.existsSync(target) && fs.statSync(target).isFile() ? target : path.join(buildRoot, 'index.html');
    response.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html');
    response.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = assertLocalUiTarget(`http://127.0.0.1:${server.address().port}`);
  let browser;
  const report = { mode: 'compiled-uni-local', authenticationVerified: false, externalNetworkBlocked: true, checks: [] };
  const output = path.join(root, '.private/ui-qa'); fs.mkdirSync(output, { recursive: true });
  try {
    browser = await runtime.chromium.launch({ headless: true, ...(options.executablePath ? { executablePath: options.executablePath } : {}) });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } }), attempts = [];
    await context.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      if (url.pathname.includes('accounts:signInWithPassword')) attempts.push(JSON.parse(request.postData()));
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage(); page.setDefaultTimeout(10000);
    report.runtimeErrors = []; page.on('pageerror', error => report.runtimeErrors.push(error.message));
    await page.goto(origin); await page.locator('#password-email-control').waitFor();
    const controls = await page.locator('#password-email-control,#password-value-control').evaluateAll(nodes => nodes.map(input => ({
      id: input.id, type: input.type, name: input.name, autocomplete: input.autocomplete, required: input.required,
      label: input.getAttribute('aria-label'), maxLength: input.maxLength,
    })));
    assert.deepEqual(controls.map(row => [row.type, row.name, row.autocomplete, row.required, row.label, row.maxLength]), [
      ['email', 'username', 'username', true, 'Email', 254], ['password', 'password', 'current-password', true, 'Password', 4096],
    ]);
    report.controls = controls; report.checks.push('native types, names, autocomplete, required and accessible labels');
    await page.getByRole('button', { name: 'Set up or reset password', exact: true }).click();
    assert.equal(await page.locator('#password-email-control').evaluate(node => document.activeElement === node), true);
    report.checks.push('empty reset focuses actual email input');
    await page.locator('#password-email-control').fill('synthetic-owner@example.test');
    await page.locator('#password-email-control').press('Enter');
    assert.equal(await page.locator('#password-value-control').evaluate(node => document.activeElement === node), true);
    await page.locator('#password-value-control').fill('Synthetic-Only-Password!');
    await page.locator('#password-value-control').press('Enter');
    await page.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('temporarily unavailable'));
    assert.equal(attempts.length, 1); assert.equal(attempts[0].email, 'synthetic-owner@example.test');
    report.checks.push('email Enter advances; password Enter calls SDK sign-in once');
    await page.evaluate(() => {
      document.querySelector('#password-email-control').value = 'autofill-owner@example.test';
      document.querySelector('#password-value-control').value = 'Autofill-Synthetic-Password!';
    });
    const secondRequest = page.waitForRequest(request => new URL(request.url()).pathname.includes('accounts:signInWithPassword'));
    await page.locator('#password-sign-in').click();
    report.submitState = await page.evaluate(() => ({
      buttonDisabled: document.querySelector('#password-sign-in').getAttribute('disabled'),
      buttonText: document.querySelector('#password-sign-in').textContent,
      emailRetained: document.querySelector('#password-email-control').value === 'autofill-owner@example.test',
      passwordRetained: document.querySelector('#password-value-control').value === 'Autofill-Synthetic-Password!',
      error: document.querySelector('[role=alert]')?.textContent,
    }));
    await secondRequest;
    await page.waitForFunction(() => document.querySelector('[role=alert]')?.textContent.includes('temporarily unavailable'));
    assert.equal(attempts.length, 2); assert.equal(attempts[1].email, 'autofill-owner@example.test');
    assert.equal(attempts[1].password, 'Autofill-Synthetic-Password!');
    assert.equal(await page.locator('#password-email-control').inputValue(), 'autofill-owner@example.test');
    assert.equal(await page.locator('#password-value-control').inputValue(), 'Autofill-Synthetic-Password!');
    report.checks.push('compiled submit reads latest autofill values and retains them after failure');
    await page.screenshot({ path: path.join(output, 'password-login-compiled-390.png'), fullPage: true });
    fs.writeFileSync(path.join(output, 'password-login-compiled.json'), JSON.stringify(report, null, 2));
    return report;
  } catch (error) {
    fs.writeFileSync(path.join(output, 'password-login-compiled.json'), JSON.stringify(report, null, 2));
    throw error;
  } finally {
    await browser?.close(); await new Promise(resolve => server.close(resolve));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(await verifyCompiledPasswordLogin(uiHarnessOptions(process.argv.slice(2), process.env))));
}
