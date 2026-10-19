// Run through Playwright MCP against the local synthetic development preview.
// A fresh browser context isolates saved data and login state from user sessions.
async (page) => {
  const context = await page.context().browser().newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() => sessionStorage.setItem('coliving-preview-dataset', 'synthetic'));
  const p = await context.newPage(), checks = [], errors = [];
  p.on('pageerror', error => errors.push(error.message));
  const check = (ok, label) => { if (!ok) throw Error(label); checks.push(label); };
  const visible = selector => p.locator(selector + ':visible');
  const routeURL = route => 'http://127.0.0.1:5173/?dataset=synthetic#/pages/' + route;
  const openDirect = async route => { await p.goto(routeURL(route)); await p.reload(); };
  const waitRoute = route => p.waitForURL(url => url.hash.startsWith('#/pages/' + route) || route === 'index/index' && ['#/', ''].includes(url.hash), { timeout: 8000 }).catch(error => { throw Error('Expected route ' + route + '; received ' + p.url() + '; ' + error.message); });
  const login = async (id = 'A') => {
    await p.locator('#login-email input').waitFor();
    await p.locator('#login-email input').fill(id.toLowerCase() + '@example.test');
    await p.locator('#login-password input').fill('demo-only');
    // Native input confirmation is part of the supported keyboard login path.
    await p.locator('#login-password input').press('Enter');
    await visible('.main-content').waitFor();
  };
  const protectedRoutes = [
    ['index/index', 'Monthly overview'], ['bills/index', 'Bills'],
    ['bill-add/index', 'Add a bill'], ['bill-detail/index?billId=water', 'water'],
    ['invoice-detail/index?invoiceId=water', 'water'],
    ['splitting/index', 'Splitting rules'], ['attendance/index?billId=water', 'Attendance'],
    ['balances/index', 'Balances'], ['people/index', 'People & rooms'],
    ['settings/index', 'Household settings'], ['households/index', 'My households'],
    ['household-add/index', 'Create household'], ['join/index', 'Join household'],
    ['account/index', 'My account'], ['reimbursements/index', 'Balances'],
  ];
  try {
    // Full document navigation intentionally clears the simulated login. The
    // login guard must retain the requested page, including a bill identifier.
    for (const [route, heading] of protectedRoutes) {
      await openDirect(route);
      await p.locator('#login-email input').waitFor();
      check(await visible('.main-content').count() === 0, 'signed-out guard: ' + route);
      await login();
      await waitRoute(route);
      await p.waitForFunction(heading => [...document.querySelectorAll('.main-content')].some(element => element.offsetParent && element.textContent.toLowerCase().includes(heading.toLowerCase())), heading, { timeout: 8000 }).catch(() => { throw Error('Heading missing for ' + route); });
      check((await visible('.main-content').innerText()).toLowerCase().includes(heading.toLowerCase()), 'destination restored: ' + route);
      if (route.startsWith('bill-detail/') || route.startsWith('invoice-detail/')) await visible('#edit-bill-water').waitFor();
      if (route.startsWith('attendance/')) await visible('#save-attendance-water-A').waitFor();
    }
    for (const [route, title] of [['login', 'Welcome to your household'], ['register', 'Registration'], ['recovery', 'Account recovery']]) {
      await openDirect(route + '/index');
      await visible('.auth-card').waitFor();
      check((await visible('.auth-card').innerText()).includes(title), 'public route: ' + route);
    }

    // Native form Tab order, Enter-to-submit, visible focus, and keyboard links.
    await openDirect('bill-detail/index?billId=water');
    const email = p.locator('#login-email input'), password = p.locator('#login-password input');
    await email.waitFor();
    await email.fill('a@example.test');
    await email.focus();
    await p.keyboard.press('Tab');
    check(await password.evaluate(element => document.activeElement === element), 'Tab moves email to password');
    await password.fill('demo-only');
    await password.press('Tab');
    const loginButton = visible('#login-submit');
    check(await loginButton.evaluate(element => document.activeElement === element && element.getAttribute('role') === 'button'), 'login button participates in keyboard Tab order');
    await p.keyboard.press('Space');
    await visible('#edit-bill-water').waitFor();
    if (await visible('#edit-bill-water').getAttribute('open') === null) await visible('#edit-bill-water').locator('summary').click();
    await visible('#house-amount-water').waitFor();
    check(p.url().includes('billId=water'), 'keyboard login preserves direct bill detail');
    const billsLink = p.locator('#nav-bills:visible a');
    await p.keyboard.press('Tab');
    await billsLink.focus();
    check(await billsLink.evaluate(element => { const styles = [getComputedStyle(element), getComputedStyle(element.closest('uni-navigator'))]; return document.activeElement === element && styles.some(style => style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2); }), 'focused navigation has a visible focus outline');
    await billsLink.press('Enter');
    await visible('#open-invoice-water').waitFor();
    check(await visible('#nav-bills').getAttribute('aria-current') === 'page', 'Bills navigation exposes current page');
    await p.locator('#open-invoice-water:visible a').focus();
    await p.keyboard.press('Enter');
    await visible('#edit-bill-water').waitFor();
    if (await visible('#edit-bill-water').getAttribute('open') === null) await visible('#edit-bill-water').locator('summary').click();
    await visible('#house-amount-water').waitFor();
    await p.locator('#house-amount-water:visible input').fill('110.00');
    await p.locator('#nav-attendance:visible a').focus();
    await p.keyboard.press('Enter');
    await visible('#attendance-resident').waitFor();
    await p.goBack();
    await visible('#edit-bill-water').waitFor();
    if (await visible('#edit-bill-water').getAttribute('open') === null) await visible('#edit-bill-water').locator('summary').click();
    await visible('#house-amount-water').waitFor();
    check(await p.locator('#house-amount-water:visible input').inputValue() === '110.00', 'keyboard navigation and Back preserve an unsaved draft');
    await p.locator('#house-amount-water:visible input').fill('100.00');
    const save = visible('#save-bill-water');
    await p.waitForFunction(() => [...document.querySelectorAll('#save-bill-water')].some(element => element.offsetParent && (element.getAttribute('aria-disabled') === 'true' || element.hasAttribute('disabled'))));
    check(await save.getAttribute('aria-disabled') === 'true' || await save.getAttribute('disabled') !== null, 'unchanged bill save is disabled');
    check(await save.getAttribute('tabindex') === '-1', 'disabled action is excluded from Tab order');
    await save.evaluate(element => { element.__qaClicks = 0; element.addEventListener('click', () => element.__qaClicks++); element.focus(); });
    await p.keyboard.press('Enter');
    await p.keyboard.press('Space');
    check(await save.evaluate(element => element.__qaClicks === 0), 'disabled action ignores Enter and Space');

    // Custom uni buttons must be discoverable and usable without a pointer.
    await p.locator('#nav-bills:visible a').press('Enter');
    await visible('#month-label').waitFor();
    const previous = visible('#previous-month');
    check(await previous.getAttribute('role') === 'button' && await previous.getAttribute('tabindex') === '0', 'custom action buttons are keyboard focusable');
    await previous.focus();
    check(await previous.evaluate(element => { const style = getComputedStyle(element); return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2; }), 'custom action button shows keyboard focus outline');
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => [...document.querySelectorAll('#month-label')].some(element => element.offsetParent && element.textContent.includes('December 2025')));
    check((await visible('#month-label').innerText()).includes('December 2025'), 'Enter activates previous month');
    await visible('#next-month').focus();
    await p.keyboard.press('Space');
    await p.waitForFunction(() => [...document.querySelectorAll('#month-label')].some(element => element.offsetParent && element.textContent.includes('January 2026')));
    check((await visible('#month-label').innerText()).includes('January 2026'), 'Space activates next month once');
    await visible('.month-button').focus();
    await p.keyboard.press('Enter');
    await visible('.p-monthpicker').waitFor();
    const january = p.locator('.p-monthpicker-month:visible').filter({ hasText: /^Jan/ }).first();
    await january.focus();
    await january.press('Enter');
    check(await visible('.p-monthpicker').count() === 0, 'month picker supports keyboard selection and closes');
    check((await visible('#month-label').innerText()).includes('January 2026'), 'keyboard month selection retains a valid billing month');
    check(await visible('.month-button').evaluate(element => document.activeElement === element), 'month selection restores focus to its trigger');

    // Native select fields expose complete keyboard operation, including
    // category changes, owner attendance selection, and participant toggles.
    await p.locator('#add-bill-link:visible a').press('Enter');
    const category = p.getByRole('combobox', { name: 'Charge 1 category', exact: true });
    await category.waitFor();
    await category.focus();
    await category.press('ArrowDown');
    check(await category.inputValue() === '1', 'category selector changes from Electricity to Water with ArrowDown');
    await p.locator('#change-invoice-defaults:visible').click();
    const gst = p.locator('#invoice-gst:visible');
    await gst.focus();
    await gst.press('End');
    check(await gst.inputValue() === 'exclusive', 'GST selector supports keyboard End selection');
    const participant = p.getByRole('checkbox', { name: 'Drew participates', exact: true });
    await participant.focus();
    await participant.press('Space');
    await p.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Drew participates"]')?.getAttribute('aria-checked') === 'false');
    check(await participant.getAttribute('aria-checked') === 'false', 'participant checkbox toggles off with Space');
    await participant.press('Enter');
    await p.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Drew participates"]')?.getAttribute('aria-checked') === 'true');
    check(await participant.getAttribute('aria-checked') === 'true', 'participant checkbox toggles on with Enter');
    await p.locator('#invoice-defaults-dialog').getByRole('button', { name: 'Done', exact: true }).click();
    await p.locator('#invoice-defaults-dialog').waitFor({ state: 'hidden' });
    await p.locator('#nav-attendance:visible a').press('Enter');
    const attendanceResident = p.getByRole('combobox', { name: 'Attendance resident', exact: true });
    await attendanceResident.waitFor();
    await attendanceResident.focus();
    await attendanceResident.press('End');
    await visible('#attendance-water-D').waitFor();
    check(await visible('#attendance-reason-water-D').count() === 1, 'owner keyboard resident selection exposes required correction reason');

    // Resident direct-route login preserves bill context and hides other dates.
    await openDirect('attendance/index?billId=water');
    await login('C');
    await visible('#save-attendance-water-C').waitFor();
    check(p.url().includes('billId=water'), 'resident login preserves direct attendance bill');
    check(await visible('#attendance-resident').count() === 0 && await visible('#attendance-water-D').count() === 0, 'resident attendance is restricted to their own entry');
    await p.locator('#nav-bills:visible a').click();
    await visible('#open-invoice-water').click();
    await visible('#share-water-C').waitFor();
    check(await visible('#house-amount-water').count() === 0, 'resident bill detail is read-only');
    check(await visible('#share-water-A').count() === 1 && await visible('#share-water-D').count() === 1, 'residents can review everyone’s charge shares');

    // A synthetic account without membership cannot gain access via a deep link.
    await openDirect('bill-detail/index?billId=water');
    await login('new');
    await waitRoute('households/index');
    check((await visible('.main-content').innerText()).includes('No household membership'), 'unlinked account is redirected to household selection');
    check(await visible('#charges-water').count() === 0, 'unlinked account has no statement access');
    check(errors.length === 0, 'no browser page errors');
    return { isolatedContext: true, protectedRoutes: protectedRoutes.length, publicRoutes: 3, checkCount: checks.length, checks, browserErrors: errors };
  } catch (error) { throw Error(error.message + '\nCurrent route: ' + p.url() + '\nVisible page: ' + (await p.locator('body').innerText()).slice(-2500)); }
  finally { await context.close(); }
}

