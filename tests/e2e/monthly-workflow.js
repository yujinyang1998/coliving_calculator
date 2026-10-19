// Playwright MCP journey. All business changes use the UI in an isolated browser
// context. Store access below is read-only, for deterministic waits/invariants.
async (page) => {
  // Import before polling a synchronous predicate; asynchronous module-loading
  // predicates did not wait for actual model/transaction completion in this harness.
  const waitForState = async (tab, predicate, argument) => {
    await tab.evaluate(async () => {
      const url = performance.getEntriesByType('resource').filter(row => /\/src\/household-preview-store\.js(?:\?|$)/.test(row.name)).at(-1)?.name;
      window.__billingQaStore = await import(url || '/src/household-preview-store.js');
    });
    return tab.waitForFunction(predicate, argument);
  };

  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(() => sessionStorage.setItem('coliving-preview-dataset', 'synthetic'));
  const p = await context.newPage(), checks = [], errors = [];
  p.on('pageerror', error => errors.push(error.message));
  const check = (ok, message) => { if (!ok) throw Error(message); checks.push(message); };
  const read = expression => p.evaluate(async expression => { const url = performance.getEntriesByType('resource').filter(r => /\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1)?.name; const store = await import(url || '/src/household-preview-store.js'); return Function('s', 'return (' + expression + ')')(store); }, expression);
  const go = async url => {
    await p.evaluate(url => new Promise((resolve, reject) => uni.reLaunch({ url, success: () => resolve(), fail: reject })), url);
    await p.locator('.main-content:visible').waitFor();
  };
  const login = async id => {
    await p.setViewportSize({ width: 1440, height: 1000 });
    if (await p.locator('#logout:visible').count()) await p.locator('#logout:visible').click();
    await p.locator('#login-email input').fill(id.toLowerCase() + '@example.test');
    await p.locator('#login-password input').fill('demo-only');
    await p.locator('#login-submit').click();
    await p.locator('.main-content:visible').waitFor();
    if (['C', 'D'].includes(id)) await p.setViewportSize({ width: 390, height: 844 });
  };
  const commit = async selector => {
    const revision = await read('s.state.value.revision');
    await p.locator(selector + ':visible').click();
    await waitForState(p, revision=>{ const s=window.__billingQaStore;
      if (s.error.value) throw Error(s.error.value);
      return s.state.value.revision > revision && !s.saving.value;
    }, revision);
  };
  try {
    await p.goto('http://127.0.0.1:5173/?dataset=synthetic');
    await login('A');
    await go('/pages/bill-detail/index?billId=water');
    await p.locator('#edit-bill-water > summary:visible').click();
    await p.locator('#house-amount-water:visible input').fill('110.00');
    await p.evaluate(() => new Promise((resolve,reject) => uni.navigateTo({url:'/pages/attendance/index?billId=water',success:resolve,fail:reject}))); 
    await p.locator('.attendance-editor:visible').waitFor();
    await p.goBack();
    if (!(await p.locator('#house-amount-water:visible input').count())) await p.locator('#edit-bill-water > summary:visible').click();
    check(await p.locator('#house-amount-water:visible input').inputValue() === '110.00', 'unsaved bill survives navigation and Back');
    await p.locator('#house-amount-water:visible input').fill('100.00');

    await go('/pages/bill-add/index');
    await p.locator('[id^="charge-category-"]:visible').selectOption('1');
    await p.locator('[id^="charge-amount-"]:visible input').fill('12.00');
    await p.locator('#invoice-period-start:visible input').fill('2026-01-01');
    await p.locator('#invoice-period-end:visible input').fill('2026-01-03');
    await commit('#save-invoice');
    await p.locator('#finalize-invoice:visible').waitFor();
    const billId = await read('s.state.value.bills.at(-1).id');
    const invoiceId = await read('s.state.value.invoices.at(-1).id');
    check(await read('s.state.value.bills.at(-1).paidCents') === 0, 'new bill is explicitly unpaid');
    check(await p.locator('#finalize-invoice:visible').getAttribute('disabled') !== null, 'missing attendance blocks finalization');

    for (const id of ['A', 'B', 'C', 'D']) {
      if (id !== 'A') await login(id);
      await go('/pages/attendance/index?billId=' + billId);
      await p.locator('#save-attendance-' + billId + '-' + id + ':visible').waitFor();
      if (id === 'D') await p.locator('#attendance-no-days:visible').click();
      else {
        await p.locator('#attendance-every-day:visible').click();
        if (id === 'C') {
          await p.locator('#attendance-choose-dates:visible').click();
          const selection = 'Object.values(s.editorDrafts.value).find(d=>d.billIds?.includes(' + JSON.stringify(billId) + ')&&Array.isArray(d.presentDates)).presentDates';
          const before = await read(selection);
          await p.getByText('Select absent dates', { exact: true }).click();
          check(JSON.stringify(await read(selection)) === JSON.stringify(before), 'present/absent view preserves canonical dates');
          await p.locator('.p-datepicker-calendar:visible td:not(.p-datepicker-other-month) > span').filter({ hasText: /^2$/ }).click();
          check(await read(selection + '.length') === 2, 'phone calendar selects an actual absence');
          const secondDay = p.locator('.p-datepicker-calendar:visible td:not(.p-datepicker-other-month) > span').filter({ hasText: /^2$/ });
          await secondDay.focus();
          await secondDay.press('Enter');
          check(await read(selection + '.length') === 3, 'calendar date supports keyboard selection');
          await secondDay.press('Enter');
          check(await read(selection + '.length') === 2, 'calendar keyboard toggling preserves the intended attendance');
          check(await p.locator('#attendance-resident:visible').count() === 0, 'resident cannot select another resident attendance');
          for (const width of [390, 320]) {
            await p.setViewportSize({ width, height: 900 });
            const targets = await p.locator('.p-datepicker-calendar:visible td > span').evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return { x: r.x, right: r.right, width: r.width, height: r.height }; }));
            check(targets.every(r => r.width >= 44 && r.height >= 44 && r.x >= 0 && r.right <= width), 'calendar has seven visible 44px touch targets at ' + width);
          }
        }
      }
      await commit('#save-attendance-' + billId + '-' + id);
    }
    check(await read('s.state.value.bills.at(-1).attendanceEntries.D.status') === 'submitted', 'zero days is an explicit saved submission');
    await login('A');
    await go('/pages/bill-detail/index?billId=' + billId);
    check((await p.locator('#share-' + billId + '-C:visible').innerText()).includes('$3.00'), 'saved dates produce expected reconciled share');
    await commit('#finalize-invoice');
    const snapshot = await read('JSON.stringify(s.state.value.bills.at(-1).snapshot)');
    check(await read('s.view.value.settlement.obligations.length') === 0, 'unpaid finalized charges create no invented creditor');
    await p.locator('#provider-payment-open-' + invoiceId + ':visible').click();
    await p.locator('#provider-payment-date-' + invoiceId + ':visible input').fill('2026-01-04');
    await commit('#provider-payment-save-' + invoiceId);
    check(await read('JSON.stringify(s.state.value.bills.at(-1).snapshot)') === snapshot, 'later provider payment preserves finalized snapshot');

    await login('C');
    await go('/pages/bill-detail/index?billId=' + billId);
    check(await p.locator('#share-' + billId + '-A:visible').count() === 1, 'resident sees everyone’s charge breakdown');
    check(await p.locator('#house-amount-' + billId + ':visible').count() === 0, 'resident bill detail is read-only');
    await go('/pages/balances/index');
    await p.locator('#record-transfer-to-A:visible').click();
    await p.locator('#reimbursement-date:visible input').fill('2026-01-05');
    await p.locator('.allocation-list > summary:visible').click();
    await p.locator('#allocation-' + billId + ':visible input').fill('1.00');
    await p.locator('#reimbursement-reference:visible input').fill('Synthetic browser journey');
    await commit('#submit-reimbursement');
    const transferId = await read('s.state.value.reimbursements.at(-1).id');
    check(await read('s.view.value.settlement.members[0].owesCents') === 300, 'pending partial transfer leaves debt unchanged');
    await login('B');
    await go('/pages/balances/index');
    check(await p.locator('#confirm-' + transferId + ':visible').count() === 0, 'another owner cannot confirm the recipient’s receipt');
    await login('A');
    await go('/pages/balances/index');
    await commit('#confirm-' + transferId);
    await login('C');
    await go('/pages/balances/index');
    check(await read('s.view.value.settlement.members[0].owesCents') === 200, 'recipient confirmation reduces only the allocated debt');
    await p.reload();
    await p.locator('#login-email input').waitFor();
    check(await read('s.actor.value') === null, 'refresh does not persist login session');
    await login('C');
    check(await read('s.view.value.settlement.members[0].owesCents') === 200, 'saved statement and transfer survive refresh');
    await login('B');
    await go('/pages/balances/index');
    await p.locator('.transfer-history > summary:visible').click();
    await p.locator('.secondary-actions > summary:visible').click();
    await p.getByText('Reverse receipt', { exact: true }).click();
    await p.locator('#transfer-reason-' + transferId + ':visible input').fill('Recipient reported mistaken confirmation');
    await commit('#reverse-' + transferId);
    check(await read('s.state.value.reimbursements.at(-1).status') === 'reversed', 'owner correction preserves a reversed transfer');
    check(await read('JSON.stringify(s.state.value.bills.at(-1).snapshot)') === snapshot, 'settlement corrections never rewrite charges');
    await p.locator('.receipt-history > summary:visible').click();
    check((await p.locator('.transfer-history:visible').innerText()).includes('Recipient reported mistaken confirmation'), 'correction reason is visible in transfer history');

    for (const width of [1440, 1024, 390, 320]) {
      await p.setViewportSize({ width, height: 900 });
      for (const route of ['index', 'bills', 'attendance', 'balances', 'people', 'splitting']) {
        if (route === 'bills') await go('/pages/bill-detail/index?billId=' + billId);
        await go('/pages/' + route + '/index');
        check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no document overflow: ' + route + ' at ' + width);
        if (route === 'bills') {
          const row = p.locator('.invoice-card:visible').first();
          const title = await row.locator('strong.category').boundingBox(), amount = await row.locator('.amount').boundingBox();
          check(amount.x > title.x && Math.abs(amount.y - title.y) < 25, 'invoice title and amount align in their columns at ' + width);
        }
      }
    }
    check(!errors.length, 'no uncaught browser errors: ' + errors.join('; '));
    return { passed: checks.length, checks };
  } finally { await context.close(); }
}
