// Local private-source journey. Expected names and amounts are read at runtime;
// no workbook values are committed or returned in verification evidence.
async (page) => {
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await context.newPage(), checks = [], errors = [];
  p.on('pageerror', error => errors.push(error.message));
  const check = (condition, label) => { if (!condition) throw Error(label); checks.push(label); };
  const read = expression => p.evaluate(async expression => {
    const url = performance.getEntriesByType('resource').filter(r => /\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1)?.name;
    return Function('s', 'return (' + expression + ')')(await import(url || '/src/household-preview-store.js'));
  }, expression);
  const go = async url => {
    await p.evaluate(url => new Promise((resolve, reject) => uni.reLaunch({ url, success: resolve, fail: reject })), url);
    await p.locator('.main-content:visible').waitFor();
  };
  const login = async account => {
    await p.setViewportSize({ width: 1440, height: 1000 });
    if (await read('s.actor.value')) { await p.locator('#logout:visible').waitFor(); await p.locator('#logout:visible').click(); }
    await p.locator('#login-email input').fill(account.email);
    await p.locator('#login-password input').fill('demo-only');
    await p.locator('#login-submit').click();
    await p.locator('.main-content:visible').waitFor();
  };
  const commit = async selector => {
    const revision = await read('s.state.value.revision');
    await p.locator(selector + ':visible').click();
    await p.waitForFunction(async revision => {
      const url = performance.getEntriesByType('resource').filter(r => /\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1)?.name;
      const s = await import(url || '/src/household-preview-store.js');
      if (s.error.value) throw Error(s.error.value);
      return s.state.value.revision > revision && !s.saving.value;
    }, revision);
  };
  try {
    const response = await context.request.get('http://127.0.0.1:5173/__local/household-history', { headers: { 'X-Local-Verification': '1' } });
    check(response.ok(), 'verified source is available');
    const source = await response.json(), owner = source.profile.accounts.find(account => account.id === source.profile.primaryOwnerId);
    const roomCounts = Object.fromEntries(source.profile.residents.map(person => [person.roomId, source.profile.residents.filter(other => other.roomId === person.roomId).length]));
    const resident = source.profile.accounts.find(account => account.id !== owner.id && roomCounts[source.profile.residents.find(person => person.id === account.id).roomId] === 1);
    await p.goto('http://127.0.0.1:5173/?dataset=workbook');
    await p.locator('#login-submit').waitFor();
    const choices = await p.locator('.account-choice').allTextContents();
    check(source.profile.accounts.every(account => choices.some(text => text.includes(account.name))), 'all real current accounts appear on sign-in');
    await login(owner);
    await p.locator('#history-period-picker:visible').waitFor();
    check(await read('s.view.value.isPrimaryOwner') && await read('s.state.value.members.filter(m=>m.role==="owner").length') === 1, 'configured account is the sole primary owner');
    check(await read('s.state.value.bills.length') === 0, 'real dataset starts without sample bills');
    check(await p.locator('#history-period-picker:visible').inputValue() === source.periods[0].id && source.periods[0].periodStart === '2025-01-14', 'default history starts on 14 January 2025');
    check(await p.locator('#history-period-picker:visible option').count() === 19, 'all nineteen non-template periods are selectable');
    for (const period of source.periods) {
      await p.locator('#history-period-picker:visible').selectOption(period.id);
      check((await p.locator('#history-period-label:visible').innerText()).includes(period.periodLabel), 'statement dates match period ' + period.sheet);
      check(await p.locator('#history-total:visible').innerText() === '$' + period.totalDisplay, 'corrected household total matches period ' + period.sheet);
      for (const bill of period.bills) {
        const row = await p.locator('#history-bill-' + bill.category + ':visible').innerText();
        check(row.includes('$' + bill.amountDisplay) && row.includes(bill.amount + ' × ' + bill.multiplier), 'category amount and multiplier match period ' + period.sheet + ' ' + bill.category);
      }
      const rooms = await p.locator('#history-room-breakdown:visible').innerText();
      check(period.rooms.every(room => rooms.includes(room.name) && rooms.includes(room.totalDisplay)) && period.roster.every(person => rooms.includes(person.name)), 'named combined room totals match period ' + period.sheet);
    }
    const selected = source.periods.find(period => period.sheet === 13);
    await p.locator('#history-period-picker:visible').selectOption(selected.id);
    await p.locator('#history-source-details:visible > summary').click();
    check((await p.locator('#history-source-details:visible').innerText()).includes(selected.original.totalDisplay), 'owner can disclose original values and correction evidence');
    await p.locator('#nav-bills:visible').click();
    check(await p.locator('#history-period-picker:visible').inputValue() === selected.id, 'selected period follows navigation');
    await p.locator('#history-bill-water:visible').click();
    check((await p.locator('#history-period-label:visible').innerText()).includes(selected.periodLabel), 'category detail identifies the selected historical period');
    check((await p.locator('#history-category-total:visible').innerText()).includes(selected.bills.find(bill => bill.category === 'water').amountDisplay), 'category detail retains exact display amount');
    await p.locator('#history-back:visible').click();
    check(await p.locator('#history-period-picker:visible').inputValue() === selected.id, 'historical detail Back preserves period');
    await go('/pages/attendance/index');
    check(await p.locator('.attendance-record:visible').count() === selected.roster.length, 'owner can see all recorded historical day counts');
    check(await p.locator('.p-datepicker:visible').count() === 0, 'historical day counts do not fabricate a calendar');
    await go('/pages/balances/index');
    check(await read('s.view.value.settlement.obligations.length') === 0, 'all historical statements create no settlement obligations');
    await login(resident);
    await go('/pages/attendance/index');
    await p.locator('#show-history:visible').click();
    check(await p.locator('.attendance-record:visible').count() === 1 && await p.locator('.attendance-record:visible').getAttribute('data-resident-id') === resident.id, 'resident sees only own historical attendance');
    check(await p.locator('#history-source-details:visible').count() === 0, 'resident cannot disclose other private source inputs');
    await go('/pages/index/index');
    const residentRooms = await p.locator('#history-room-breakdown:visible').innerText();
    check(selected.roster.every(person => residentRooms.includes(person.name)), 'resident can review everyone’s named room charges');
    check(await read('s.historicalView.value.periods.every(p=>p.roster.every(r=>r.id===s.actor.value || !("days" in r)) && !("original" in p) && !("changes" in p))'), 'resident read model excludes others’ attendance and correction inputs');

    await login(owner);
    await go('/pages/bills/index');
    await p.locator('#show-new-bills:visible').click();
    await p.locator('#add-bill-link:visible').click();
    await p.locator('[id^="charge-category-"]:visible').selectOption({ label: 'Refuse' });
    await p.locator('[id^="charge-amount-"]:visible input').fill('30.00');
    await p.locator('#invoice-period-start:visible input').fill('2025-01-14');
    await p.locator('#invoice-period-end:visible input').fill('2025-01-16');
    await p.locator('#change-invoice-defaults:visible').click();
    check((await p.locator('#invoice-participants:visible').innerText()).includes(owner.name), 'new bill participants use the current real names');
    await go('/pages/people/index');
    check(source.profile.residents.every(person => person.name) && (await p.locator('.room-grid:visible').innerText()).includes(resident.name), 'household settings show real current residents');
    await go('/pages/bill-add/index');
    check(await p.locator('[id^="charge-amount-"]:visible input').inputValue() === '30.00', 'real unsaved new bill survives navigation');
    await commit('#save-invoice');
    const billId = await read('s.state.value.bills.at(-1).id');
    const invoiceId = await read('s.state.value.invoices.at(-1).id');
    await p.locator('#room-shares-' + billId + ':visible').waitFor();
    check(await p.locator('#finalize-invoice:visible').getAttribute('disabled') !== null, 'room-based bill cannot finalize with invented shared-room weights');
    const weights = p.locator('#room-shares-' + billId + ':visible .weight-fields input');
    check(await weights.count() === 2 && (await weights.evaluateAll(nodes => nodes.map(node => node.value))).every(value => value === ''), 'shared-room weights start explicitly unconfigured');
    for (const input of await weights.all()) await input.fill('1');
    await commit('#save-room-shares-' + billId);
    await commit('#finalize-invoice');
    const snapshot = await read('JSON.stringify(s.state.value.bills.at(-1).snapshot)');
    check(await read('s.view.value.settlement.obligations.length') === 0, 'unpaid new finalized bill has charges but no invented payer debt');
    await p.locator('#provider-payment-open-' + invoiceId + ':visible').click();
    await p.locator('#provider-payment-date-' + invoiceId + ':visible input').fill('2025-01-17');
    await commit('#provider-payment-save-' + invoiceId);
    check(await read('s.state.value.bills.at(-1).payerId') === owner.id, 'real owner recording I paid becomes the provider payer');
    await login(resident);
    await go('/pages/balances/index');
    await p.locator('#record-transfer-to-' + owner.id + ':visible').click();
    await p.locator('#reimbursement-date:visible input').fill('2025-01-18');
    await p.locator('.allocation-list:visible > summary').click();
    await p.locator('#allocation-' + billId + ':visible input').fill('5.00');
    await commit('#submit-reimbursement');
    const transferId = await read('s.state.value.reimbursements.at(-1).id');
    check(await read('s.view.value.settlement.members[0].owesCents') === 1000, 'real pending partial reimbursement does not reduce debt');
    await login(owner);
    await go('/pages/balances/index');
    await commit('#confirm-' + transferId);
    await login(resident);
    await go('/pages/balances/index');
    check(await read('s.view.value.settlement.members[0].owesCents') === 500, 'recipient confirmation settles only the explicit partial allocation');
    await p.reload();
    await p.locator('#login-submit').waitFor();
    check(await read('s.actor.value') === null, 'refresh signs out the real simulated account');
    await login(resident);
    await go('/pages/balances/index');
    check(await read('s.view.value.settlement.members[0].owesCents') === 500, 'real bill and confirmed transfer survive refresh and login');
    await login(owner);
    await go('/pages/balances/index');
    await p.locator('.transfer-history > summary:visible').click();
    await p.getByText('Correct this receipt', { exact: true }).click();
    await p.getByText('Reverse receipt', { exact: true }).click();
    await p.locator('#transfer-reason-' + transferId + ':visible input').fill('Local journey correction');
    await commit('#reverse-' + transferId);
    check(await read('JSON.stringify(s.state.value.bills.at(-1).snapshot)') === snapshot, 'payment and receipt correction leave new charge snapshot immutable');

    await go('/pages/bill-add/index');
    await p.locator('[id^="charge-category-"]:visible').selectOption({ label: 'Water' });
    await p.locator('[id^="charge-amount-"]:visible input').fill('12.00');
    await p.locator('#invoice-period-start:visible input').fill('2025-01-14');
    await p.locator('#invoice-period-end:visible input').fill('2025-01-16');
    await commit('#save-invoice');
    const waterId = await read('s.state.value.bills.at(-1).id');
    await p.locator('#finalize-invoice:visible').waitFor();
    for (const account of source.profile.accounts) {
      await login(account);
      await go('/pages/attendance/index?billId=' + waterId);
      if (account.id !== owner.id) await p.setViewportSize({ width: 390, height: 844 });
      await p.locator('#save-attendance-' + waterId + '-' + account.id + ':visible').waitFor();
      check(await p.locator('.p-datepicker:visible').count() === 1, 'new bill opens its actual attendance calendar for current resident ' + source.profile.accounts.indexOf(account));
      await p.locator('#attendance-every-day:visible').click();
      await commit('#save-attendance-' + waterId + '-' + account.id);
    }
    await login(owner);
    await go('/pages/bill-detail/index?billId=' + waterId);
    check(await read('Object.values(s.state.value.bills.at(-1).attendanceEntries).every(entry=>entry.status==="submitted" && entry.presentDates.length===3)'), 'real residents save independent bill-specific dates');
    await commit('#finalize-invoice');
    check(await read('Object.values(s.view.value.bills.at(-1).calculation.shares).every(cents=>cents===300)'), 'real named participants reconcile to the new attendance-based bill total');
    await go('/pages/bills/index');
    await p.locator('#show-history:visible').click();
    check(await p.locator('#history-period-picker:visible option').count() === 19, 'operational payments preserve all historical periods');
    check(await p.locator('#add-bill-link:visible').count() === 1, 'owner can add a bill directly from historical Bills');
    await p.locator('#show-new-bills:visible').click();
    await p.locator('.month-field:visible .month-button').click();
    await p.locator('.p-monthpicker-month:visible').nth(1).click();
    const operationalMonth = await read('s.selectedMonth.value');
    check(operationalMonth.endsWith('-02'), 'owner manually selects a different operational billing month');
    await p.locator('#show-history:visible').click();
    await p.locator('#history-period-picker:visible').selectOption(source.periods.at(-1).id);
    await p.locator('#show-new-bills:visible').click();
    check(await read('s.selectedMonth.value') === operationalMonth && (await p.locator('.month-field:visible .month-button').innerText()).includes('February'), 'History period changes preserve the selected New bills month');
    await p.locator('#add-bill-link:visible').click();
    await p.locator('#invoice-month:visible .month-button').click();
    await p.locator('.p-monthpicker-month:visible').nth(2).click();
    await p.locator('[id^="charge-amount-"]:visible input').fill('13.45');
    const draftMonth = await read('s.editorDrafts.value["invoice-composer"].billingMonth');
    check(draftMonth.endsWith('-03'), 'owner selects a separate month in the unsaved bill composer');
    await go('/pages/bills/index');
    await p.locator('#show-history:visible').click();
    await p.locator('#history-period-picker:visible').selectOption(source.periods[0].id);
    await go('/pages/index/index');
    check(await p.locator('#add-bill-link:visible').count() === 1, 'owner can add a bill directly from historical Home');
    await p.locator('#add-bill-link:visible').click();
    check(await read('s.editorDrafts.value["invoice-composer"].billingMonth') === draftMonth
      && (await p.locator('#invoice-month:visible .month-button').innerText()).includes('March')
      && await p.locator('[id^="charge-amount-"]:visible input').inputValue() === '13.45', 'unsaved composer month and amount survive historical navigation');
    check(await read('s.selectedMonth.value') === operationalMonth, 'unsaved composer changes do not replace the selected operational overview month');
    await login(resident);
    await go('/pages/index/index');
    await p.locator('#show-history:visible').click();
    check(await p.locator('#add-bill-link:visible').count() === 0, 'resident has no Add bill action in historical Home');
    await go('/pages/bills/index');
    check(await p.locator('#add-bill-link:visible').count() === 0, 'resident has no Add bill action in historical Bills');
    check(!errors.length, 'no uncaught browser errors');
    return { passed: checks.length, checks };
  } finally { await context.close(); }
}
