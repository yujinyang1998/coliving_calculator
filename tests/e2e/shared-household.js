// Requires tools/verification/shared-ui-host.js and a production web build.
// Disposable browser context and loopback in-memory state; no user data writes.
async page => {
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await context.newPage(), checks = [], errors = [], base = 'http://127.0.0.1:5184';
  const check = (value, label) => { if (!value) throw Error(label); checks.push(label); };
  p.on('pageerror', error => errors.push(error.message));
  const control = async input => (await context.request.post(base + '/__qa/control', { data: input })).json();
  const projection = async () => (await context.request.get(base + '/api/session', { headers: { 'X-Coliving-Request': '1' } })).json();
  const go = async url => { await p.evaluate(url => { location.hash = '#' + url; }, url); await p.locator('.main-content:visible').waitFor(); };
  const field = id => p.locator('#' + id + ':visible').locator('input,textarea').or(p.locator('input#' + id + ':visible,textarea#' + id + ':visible')).first();
  const amountField = () => p.locator('[id^="charge-amount-"]:visible input');
  try {
    await control({ reset: true, role: 'owner', failure: '' });
    await p.goto(base + '/?dataset=synthetic');
    await p.locator('#billing-period-picker:visible').waitFor();
    check(await p.locator('#login-submit,.account-choice:visible').count() === 0, 'Verified owner opens shared Home without simulated login');
    check((await p.locator('.local-label:visible').innerText()).includes('saved online'), 'Hosted shell identifies shared saving');
    check(await p.locator('#billing-period-picker:visible option[value^="history-"]').count() === 19, 'Hosted Home loads all nineteen imported periods despite a synthetic query');
    check((await p.locator('#history-period-label:visible').innerText()).includes('2025'), 'Hosted Home opens the first imported period');
    check((await p.evaluate(() => indexedDB.databases())).length === 0, 'Shared mode opens no browser household database');
    const initial = await projection();
    check(initial.view.importedPeriods.reduce((sum, period) => sum + period.bills.length, 0) === 95, 'Server projection includes ninety-five imported categories');
    check(initial.state.bills === undefined && initial.state.importedPeriods === undefined, 'Browser receives safe metadata instead of raw household state');
    for (const width of [1440, 390, 320]) {
      await p.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
      check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Shared Home fits ' + width + 'px');
      await p.locator('#billing-period-picker:visible').focus(); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter');
      check(await p.locator('#billing-period-picker:visible').inputValue() !== initial.view.importedPeriods[0].id, 'Period selection supports keyboard at ' + width + 'px');
      await p.locator('#billing-period-picker:visible').selectOption(initial.view.importedPeriods[0].id);
      await p.keyboard.press('Escape'); await p.locator('.household-label:visible').click();
      await p.screenshot({ path: '.private/verification/ui/shared-home-' + width + '.png', fullPage: false });
    }
    await go('/pages/account/index');
    check(await p.locator('#reset-household:visible,#switch-dataset:visible').count() === 0, 'Hosted account offers no reset, workbook restore or sample switch');
    await go('/pages/bill-add/index');
    await field('invoice-period-start').fill('2026-10-01'); await field('invoice-period-end').fill('2026-10-31'); await amountField().fill('13.00');
    await control({ failure: 'storage' }); await p.locator('#save-invoice:visible').click(); await p.locator('#household-error:visible').waitFor();
    check(await amountField().inputValue() === '13.00', 'Storage failure retains visible amount and unsaved form');
    const failed = await control({}); check(failed.billCount === 0, 'Failed save creates no bill');
    check(failed.lastCommand.actor === undefined && failed.lastCommand.actorId === undefined, 'Shared command sends no selected or injected actor');
    await control({ failure: 'lost-reply' }); await p.locator('#save-invoice:visible').click();
    await p.getByText('The request reply was interrupted. Retry using the same saved entry.', { exact: true }).first().waitFor();
    check((await control({})).billCount === 1, 'Interrupted reply can leave one server commit without reporting UI success');
    await p.locator('#save-invoice:visible').click(); await p.locator('.invoice-detail:visible').waitFor();
    const retry = await control({});
    check(retry.billCount === 1 && retry.lastCommand.commandId === failed.lastCommand.commandId, 'Retry keeps stable command ID and creates exactly one bill');
    check((await projection()).view.bills[0].amount === '13.00', 'Saved amount matches the displayed input');
    await go('/pages/bills/index'); await p.locator('#billing-period-picker:visible').selectOption(initial.view.importedPeriods[0].id);
    await p.locator('#history-bill-water:visible').click(); await p.locator('#imported-edit-water-open:visible').click();
    await field('imported-edit-water-amount').fill('27.00'); await field('imported-edit-water-reason').fill('Isolated shared revision verification');
    await control({ bump: true }); await p.locator('#imported-edit-water-save:visible').click(); await p.locator('#household-error:visible').waitFor();
    check(await field('imported-edit-water-amount').inputValue() === '27.00', 'Stale revision retains historical correction values');
    await p.locator('#household-error:visible').getByText('Reload saved changes and review drafts', { exact: true }).click(); await p.locator('#imported-edit-water-review:visible').waitFor();
    check(await field('imported-edit-water-reason').inputValue() === 'Isolated shared revision verification', 'Reload preserves correction reason for explicit review');
    await p.locator('#imported-edit-water-review:visible').click(); await p.locator('#imported-edit-water-save:visible').click(); await p.locator('#imported-edit-water-open:visible').waitFor();
    check((await projection()).view.importedPeriods[0].bills.find(bill => bill.category === 'water').amount === '27.00', 'Reviewed correction commits through the shared API');
    await go('/pages/bill-add/index'); await amountField().fill('19.50'); await amountField().blur();
    await go('/pages/index/index'); await go('/pages/bill-add/index');
    check(await amountField().inputValue() === '19.50', 'Navigation preserves unfinished composer');
    const beforeIdentityChange = await control({ role: 'resident' }); await p.locator('#save-invoice:visible').click();
    await p.getByText(/Your signed-in account changed/).waitFor();
    check((await control({})).revision === beforeIdentityChange.revision, 'Changed Access account rejects an old tab command without mutation');
    check(await p.locator('.main-content:visible').count() === 0, 'Changed account hides the old private view pending session reload');
    await control({ role: 'owner' }); await p.reload(); await p.locator('#restore-draft:visible').waitFor(); await p.locator('#restore-draft:visible').click();
    check(await amountField().inputValue() === '19.50', 'Returning to the reviewed account restores its unchanged draft');
    await control({ failure: 'expired' }); await p.locator('#save-invoice:visible').click();
    await p.locator('#sign-in-again').waitFor();
    check(await p.locator('.main-content:visible').count() === 0, 'Expired sign-in closes the private household view');
    await control({ role: 'owner', failure: '' }); await p.reload(); await p.locator('#restore-draft:visible').waitFor(); await p.locator('#restore-draft:visible').click();
    check(await amountField().inputValue() === '19.50', 'Sign-in reload recovers the same owner unfinished draft');
    await control({ bump: true }); await p.locator('#save-invoice:visible').click(); await p.locator('#household-error:visible').waitFor();
    const oldSession = await projection(); let releaseRead, interceptedRead;
    const intercepted = new Promise(resolve => { interceptedRead = resolve; });
    await p.route('**/api/session', async route => { await new Promise(resolve => { releaseRead = resolve; interceptedRead(); }); await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(oldSession) }); });
    // A 204 navigation intentionally keeps the original document alive, making
    // an otherwise brief logout/read race observable without changing the app.
    await p.route('**/cdn-cgi/access/logout', route => route.fulfill({ status: 204, body: '' }));
    await p.locator('#household-error:visible').getByText('Reload saved changes and review drafts', { exact: true }).click(); await intercepted;
    await p.locator('.mobile-menu:visible > summary').click(); await p.locator('.menu-panel:visible').getByRole('button', { name: /Log out/ }).click();
    const readFinished = p.waitForResponse(response => response.url().endsWith('/api/session')); releaseRead(); await readFinished; await p.waitForTimeout(100);
    check(await p.locator('.main-content:visible').count() === 0, 'Logout discards a delayed session read instead of restoring the old private view');
    await p.unroute('**/api/session'); await p.unroute('**/cdn-cgi/access/logout');
    await p.reload(); await p.locator('#restore-draft:visible').waitFor(); await p.locator('#restore-draft:visible').click();
    check(await amountField().inputValue() === '19.50', 'Ignored post-logout response leaves original draft recovery intact');
    if (await p.locator('#review-recovered-draft:visible').count()) await p.locator('#review-recovered-draft:visible').click();
    await go('/pages/account/index'); await p.getByRole('button', { name: 'Log out', exact: true }).last().click(); await p.getByRole('heading', { name: 'Signed out' }).waitFor();
    await control({ role: 'resident', failure: '' }); await p.goto(base + '/'); await p.locator('#billing-period-picker:visible').waitFor();
    check(await p.locator('#restore-draft:visible').count() === 0, 'Resident does not receive owner draft recovery');
    const resident = await projection();
    check(resident.view.privateInputsRestricted && Object.values(resident.view.policies).every(policy => policy.roomSplits === undefined), 'Resident server projection excludes private room weights');
    check(resident.view.importedPeriods[0].roster.filter(person => Number.isInteger(person.days)).every(person => person.id === resident.actor), 'Resident projection excludes other attendance counts');
    check(await p.locator('#add-bill-link:visible').count() === 0, 'Resident Home hides owner bill entry');
    await go('/pages/attendance/index');
    check(await p.locator('[id^="imported-edit-"][id$="-open"]:visible').count() === 0, 'Resident cannot open imported correction controls');
    await go('/pages/splitting/index');
    check(!(await p.locator('.main-content:visible').innerText()).includes('Unconfigured'), 'Restricted resident weights are not mislabelled as unconfigured');
    await p.addStyleTag({ content: 'html{font-size:200% !important}' });
    check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Resident layout fits 320px with enlarged base text');
    await control({ failure: 'forbidden' }); await p.reload(); await p.getByText('Household access needed', { exact: true }).waitFor();
    check(await p.locator('.main-content:visible,#login-submit:visible,#reset-household:visible').count() === 0, 'Forbidden account fails closed without sample fallback');
    check(errors.length === 0, 'Production shared journey has no browser runtime errors');
    return { passed: checks.length, checks };
  } finally { await context.close(); }
}
