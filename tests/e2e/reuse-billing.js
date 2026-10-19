// Isolated synthetic reuse journey. Fixture commands create prior records; the
// shortcuts and saves under review are exercised through visible controls.
async page => {
  // Import before polling a synchronous predicate; asynchronous module-loading
  // predicates did not wait for actual model/transaction completion in this harness.
  const waitForState = async (tab, predicate, argument) => {
    await tab.evaluate(async () => {
      const url = performance.getEntriesByType('resource').filter(row => /\/src\/household-preview-store\.js(?:\?|$)/.test(row.name)).at(-1)?.name;
      window.__billingQaStore = await import(url || '/src/household-preview-store.js');
    });
    return tab.waitForFunction(predicate, argument);
  };

  const context = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const p = await context.newPage(), checks = [], errors = [];
  const taskActions = { knownPeriodBill: { actions: 3, steps: ['Add bill', 'Enter amount', 'Save'], calendarActions: 0 }, reusedAttendance: { actions: 2, steps: ['Open matching task', 'Save'] }, timeAwayFromMissing: { actions: 6, steps: ['Mark time away', 'Home on other days', 'First date', 'Last date', 'Apply', 'Save'], sheets: 1, reopenActions: 0 }, homeBlocker: { actions: 1, steps: ['Open the relevant field'] } };
  const screenshots = [];
  p.on('pageerror', error => errors.push(error.message));
  const check = (ok, label) => { if (!ok) throw Error(label); checks.push(label); };
  const run = body => p.evaluate(async body => {
    const url = performance.getEntriesByType('resource').filter(row => /\/src\/household-preview-store\.js(?:\?|$)/.test(row.name)).at(-1)?.name;
    return Function('s', 'return (async()=>{' + body + '})()')(await import(url || '/src/household-preview-store.js'));
  }, body);
  const read = expression => run('return (' + expression + ');');
  const go = async url => { await p.evaluate(url => new Promise((resolve, reject) => uni.reLaunch({ url, success: resolve, fail: reject })), url); await p.locator('.main-content:visible').waitFor(); };
  const login = async id => { await run(`s.logout();s.login('${id.toLowerCase()}@example.test','demo-only');`); };
  const commit = async selector => {
    const revision = await read('s.state.value.revision'); await p.locator(selector + ':visible').click();
    await waitForState(p, revision=>{ const s=window.__billingQaStore; if (s.error.value) throw Error(s.error.value);
      return s.state.value.revision > revision && !s.saving.value;
    }, revision);
  };
  const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  const focused = selector => p.locator(selector).evaluate(node => node === document.activeElement);
  const pick = async (scope, date) => {
    for (let attempt = 0; attempt < 15; attempt++) {
      const cell = scope.locator('td[data-date="' + date + '"]:not(.p-datepicker-other-month)>span');
      if (await cell.count()) { await cell.click(); return; }
      const current = await scope.locator('td[data-date]:not(.p-datepicker-other-month)').first().getAttribute('data-date');
      await scope.locator(date < current ? '.p-datepicker-prev' : '.p-datepicker-next').click();
    }
    throw Error('Calendar did not reach ' + date);
  };
  try {
    await p.goto('http://127.0.0.1:5173/?dataset=synthetic');
    await p.locator('#login-email input').fill('a@example.test'); await p.locator('#login-password input').fill('demo-only');
    await p.locator('#login-submit').click(); await p.locator('.main-content:visible').waitFor();

    // A direct Home action opens the actual blocker. Copying agreed room weights
    // remains a preview until the category's explicit Save.
    await run(`
      if(!await s.act('setPolicy',{category:'electricity',method:'room-max-days',roomSplits:{shared:{A:2,B:1}}}))throw Error(s.error.value);
      if(!await s.act('setPolicy',{category:'refuse',method:'equal-rooms',roomSplits:{}}))throw Error(s.error.value);
      if(!await s.act('createInvoice',{invoice:{id:'shortcut-invoice',billingMonth:'2029-01',paid:true,paidOn:'2029-01-31',bills:[
        {id:'shortcut-room',category:'refuse',amount:'30.00',start:'2029-01-01',end:'2029-01-31',participantIds:['A','B','C','D']},
        {id:'shortcut-funding',category:'internet',amount:'20.00',start:'2029-01-01',end:'2029-01-31',participantIds:['A','C']}
      ]}}))throw Error(s.error.value);
      if(!await s.act('editBill',{billId:'shortcut-funding',patch:{amount:'24.00'}}))throw Error(s.error.value);
      s.selectedMonth.value='2029-01';
    `);
    await go('/pages/index/index');
    await p.locator('[data-blocker="room-shares"]:visible').click();
    await p.waitForFunction(() => document.activeElement?.closest('#weight-shortcut-room-A'));
    check(await focused('#weight-shortcut-room-A input'), 'Home Set room shares reaches the named weight in one action');
    const weightsRevision = await read('s.state.value.revision');
    await p.locator('#copy-room-shares-shortcut-room-electricity').focus(); await p.keyboard.press('Enter');
    await p.waitForFunction(() => document.querySelector('#weight-shortcut-room-A input')?.value === '2' && document.querySelector('#weight-shortcut-room-B input')?.value === '1');
    check(await p.locator('#weight-shortcut-room-A input').inputValue() === '2' && await p.locator('#weight-shortcut-room-B input').inputValue() === '1', 'Room-share shortcut copies the agreed named weights');
    check((await p.locator('#copied-room-shares-shortcut-room').innerText()).includes('Electricity'), 'Copied room weights identify their source before Save');
    check(await read('s.state.value.revision') === weightsRevision && await read('Object.keys(s.state.value.policies.refuse.roomSplits).length') === 0, 'Copying weights does not commit category policy');
    for (const width of [1440, 390, 320]) { await p.setViewportSize({ width, height: 900 }); check(await fits(), 'Room-share shortcut and preview fit ' + width + 'px'); }
    await commit('#save-room-shares-shortcut-room');
    check(await read('s.state.value.policies.refuse.method') === 'equal-rooms' && await read('s.state.value.policies.refuse.roomSplits.shared.A') === 2, 'Saving copied weights preserves the target category method');
    await go('/pages/index/index'); await p.locator('[data-blocker="funding-mismatch"]:visible').click();
    await p.waitForFunction(() => document.activeElement?.closest('#funded-shortcut-funding'));
    check(await focused('#funded-shortcut-funding input') && await p.locator('#payment-correction-shortcut-funding').getAttribute('open') !== null, 'Home payment mismatch opens and focuses the exact correction');

    // Pending transfers change emphasis, not debt. The pending view is scoped to
    // this recipient; recording an additional transfer remains available.
    await run(`
      if(!await s.act('createInvoice',{invoice:{id:'pending-a',billingMonth:'2029-01',paid:true,paidOn:'2029-01-31',bills:[{id:'pending-a-bill',category:'internet',amount:'20.00',start:'2029-01-01',end:'2029-01-31',participantIds:['A','C']}]}}))throw Error(s.error.value);
      if(!await s.act('finalizeBills',{billIds:['pending-a-bill']}))throw Error(s.error.value);
      s.logout();s.login('b@example.test','demo-only');
      if(!await s.act('createInvoice',{invoice:{id:'pending-b',billingMonth:'2029-01',paid:true,paidOn:'2029-01-31',bills:[{id:'pending-b-bill',category:'internet',amount:'12.00',start:'2029-01-01',end:'2029-01-31',participantIds:['B','C']}]}}))throw Error(s.error.value);
      if(!await s.act('finalizeBills',{billIds:['pending-b-bill']}))throw Error(s.error.value);
      s.logout();s.login('c@example.test','demo-only');
      for(const [id,toId,billId,amountCents] of [['pending-to-a','A','pending-a-bill',1000],['pending-to-b','B','pending-b-bill',300]])if(!await s.act('submitReimbursement',{id,toId,paidOn:'2029-02-01',allocations:[{billId,amountCents}]}))throw Error(s.error.value);
      s.selectedMonth.value='2029-01';
    `);
    await go('/pages/balances/index');
    check(await p.locator('#view-pending-to-A:visible').count() === 1 && await p.locator('#view-pending-to-B:visible').count() === 0, 'Only fully covered recipients make View pending transfer primary');
    check((await p.locator('#record-transfer-to-A').innerText()).includes('Record another transfer'), 'A covered balance still offers another transfer as a secondary action');
    await go('/pages/index/index');
    const pendingHome = p.locator('.person-line:visible').filter({ hasText: 'Alex' });
    check((await pendingHome.innerText()).includes('View pending transfer'), 'Home points a covered recipient to their pending entry');
    await pendingHome.click(); await p.waitForFunction(() => document.activeElement?.id === 'transfer-pending-to-a');
    check(await p.locator('#reimbursement-form:visible').count() === 0, 'Viewing a pending transfer does not open a new transfer form');
    check(await p.locator('#pending-transfers .transfer-item').count() === 1 && (await p.locator('#pending-transfers h2').innerText()).includes('Alex'), 'Recipient navigation shows and focuses only the relevant pending transfer');
    check(await read('s.view.value.settlement.obligations.find(item=>item.billId==="pending-a-bill"&&item.fromId==="C").remainingCents') === 1000, 'Covered pending transfers leave the full debt outstanding');
    await p.locator('#show-all-pending-transfers').click();
    check(await p.locator('#pending-transfers .transfer-item').count() === 2, 'View all restores other visible pending recipients');
    await p.locator('#record-transfer-to-A').click();
    check((await p.locator('#reimbursement-total').innerText()).includes('10.00') && (await p.locator('#reimbursement-form').innerText()).includes('$10.00 is already pending'), 'An additional transfer retains exact allocations and the pending warning');
    await login('A'); await go('/pages/balances/index?action=receipts');
    await commit('#confirm-pending-to-a');
    check(await read('s.state.value.reimbursements.find(item=>item.id==="pending-to-a").status') === 'confirmed', 'Recipient confirmation remains one action');

    // Attendance reuse is private to the actor, does not submit automatically,
    // and preserves missing, submitted-zero and conflicting answers.
    await run(`
      const add=async(id,start,end,category='water')=>s.act('addBill',{bill:{id,category,billingMonth:start.slice(0,7),amount:'12.00',start,end,participantIds:['A','C'],paid:false}});
      const entries=[['reuse-source','2028-02-20','2028-03-03'],['reuse-target','2028-02-20','2028-03-03','electricity'],['reuse-different','2028-02-20','2028-03-04'],['reuse-fixed','2028-02-20','2028-03-03','internet'],['zero-source','2028-04-01','2028-04-03'],['zero-target','2028-04-01','2028-04-03'],['conflict-source-one','2028-05-01','2028-05-03'],['conflict-source-two','2028-05-01','2028-05-03','gas'],['conflict-target','2028-05-01','2028-05-03'],['away-target','2028-06-01','2028-06-10']];
      for(const args of entries)if(!await add(...args))throw Error(s.error.value);
      for(const [billId,presentDates] of [['reuse-source',['2028-02-28','2028-02-29']],['zero-source',[]],['conflict-source-one',['2028-05-01']],['conflict-source-two',['2028-05-03']]])if(!await s.act('attendance',{billId,residentId:'C',presentDates,reason:'Synthetic setup for saved answers'}))throw Error(s.error.value);
      s.logout();s.login('c@example.test','demo-only');
    `);
    await go('/pages/attendance/index?billId=reuse-target&residentId=C');
    check((await p.locator('#attendance-reuse-source').innerText()).includes('Water') && (await p.locator('#attendance-reuse-source').innerText()).includes('2 days'), 'A matching saved answer pre-fills the new attendance draft with a source');
    check(await p.locator('#attendance-target-reuse-source').getAttribute('aria-checked') === 'false' && await p.locator('#attendance-target-reuse-target').getAttribute('aria-checked') === 'true', 'Reuse selects missing targets and excludes already submitted sources');
    check(await p.locator('#attendance-target-reuse-different').count() === 0 && await p.locator('#attendance-target-reuse-fixed').count() === 0, 'Reuse excludes different periods and fixed-charge methods');
    check(await read('s.state.value.bills.find(b=>b.id==="reuse-target").attendanceEntries.C.status') === 'missing', 'Reused dates remain unsubmitted until Save');
    await commit('#save-attendance-reuse-source-C');
    check(JSON.stringify(await read('s.state.value.bills.find(b=>b.id==="reuse-target").attendanceEntries.C.presentDates')) === '["2028-02-28","2028-02-29"]', 'One Save submits the reused leap-day dates');
    await go('/pages/attendance/index?billId=zero-target&residentId=C');
    check((await p.locator('#attendance-reuse-source').innerText()).includes('0 days') && await p.locator('#attendance-no-days').getAttribute('aria-pressed') === 'true', 'An explicit saved zero-day answer is reusable and visibly selected');
    check(await read('s.state.value.bills.find(b=>b.id==="zero-target").attendanceEntries.C.status') === 'missing', 'Prefilled zero remains distinct from a submitted zero');
    await commit('#save-attendance-zero-source-C');
    check(await read('s.state.value.bills.find(b=>b.id==="zero-target").attendanceEntries.C.status') === 'submitted', 'Save explicitly submits the reused zero-day answer');
    await go('/pages/attendance/index?billId=conflict-target&residentId=C');
    check(await p.locator('#attendance-reuse-choices').count() === 1 && await p.locator('#save-attendance-conflict-source-one-C').getAttribute('disabled') !== null, 'Conflicting saved attendance requires a source choice');
    await p.locator('#attendance-reuse-choice-1').focus(); await p.keyboard.press('Enter');
    check((await p.locator('#attendance-reuse-source').innerText()).includes('Gas'), 'A conflicting source can be selected with the keyboard');
    await commit('#save-attendance-conflict-source-one-C');
    check(JSON.stringify(await read('s.state.value.bills.find(b=>b.id==="conflict-target").attendanceEntries.C.presentDates')) === '["2028-05-03"]', 'Only the explicitly chosen conflict answer is submitted');
    await go('/pages/attendance/index?billId=away-target&residentId=C');
    const awayRevision = await read('s.state.value.revision');
    await p.locator('#attendance-mark-away').click();
    check(await p.locator('#attendance-home-other-days').getAttribute('aria-checked') === 'false', 'Home on other days starts unchecked for missing attendance');
    await p.locator('#attendance-home-other-days').focus(); await p.keyboard.press('Space');
    await pick(p.locator('#attendance-range-dialog'), '2028-06-03'); await pick(p.locator('#attendance-range-dialog'), '2028-06-05');
    check((await p.locator('#attendance-range-preview').innerText()).includes('3 days away · 7 days present'), 'Time-away sheet previews the explicitly requested complementary days');
    for (const width of [1440, 390, 320]) { await p.setViewportSize({ width, height: 900 }); check(await fits(), 'Time-away opt-in and calendar fit ' + width + 'px'); }
    await p.locator('#attendance-apply-range').click();
    check(await read('s.state.value.revision') === awayRevision, 'Applying time away changes only the draft');
    await commit('#save-attendance-away-target-C');
    check(await read('s.state.value.bills.find(b=>b.id==="away-target").attendanceEntries.C.presentDates.length') === 7, 'Time away completes in one sheet and one explicit attendance Save');

    await login('A');
    await run(`
      for(const id of ['own-source','own-target'])if(!await s.act('addBill',{bill:{id,category:'water',billingMonth:'2028-07',amount:'8.00',start:'2028-07-01',end:'2028-07-03',participantIds:['A','C'],paid:false}}))throw Error(s.error.value);
      if(!await s.act('attendance',{billId:'own-source',residentId:'A',presentDates:['2028-07-02']}))throw Error(s.error.value);
    `);
    await go('/pages/attendance/index?billId=own-target&residentId=A'); await commit('#save-attendance-own-source-A');
    await run(`if(!await s.act('addBill',{bill:{id:'own-later',category:'gas',billingMonth:'2028-07',amount:'8.00',start:'2028-07-01',end:'2028-07-03',participantIds:['A','C'],paid:false}}))throw Error(s.error.value);`);
    check(await p.locator('#attendance-target-own-later').getAttribute('aria-checked') === 'false', 'A later matching bill is not silently added to a completed active batch');
    await go('/pages/bills/index'); await go('/pages/attendance/index?billId=own-later&residentId=A');
    check(await p.locator('#attendance-target-own-later').getAttribute('aria-checked') === 'true' && (await p.locator('#attendance-reuse-source').innerText()).includes('1 days'), 'Opening a later task refreshes missing targets and reuses the saved answer');
    await p.locator('#attendance-no-days').click();
    await run(`if(!await s.act('addBill',{bill:{id:'own-frozen',category:'water',billingMonth:'2028-07',amount:'8.00',start:'2028-07-01',end:'2028-07-03',participantIds:['A','C'],paid:false}}))throw Error(s.error.value);`);
    check(await p.locator('#attendance-target-own-frozen').getAttribute('aria-checked') === 'false' && await p.locator('#attendance-no-days').getAttribute('aria-pressed') === 'true', 'An actively edited batch keeps its targets and explicit zero selection after a new bill arrives');
    check(await p.locator('#save-attendance-own-source-A').getAttribute('disabled') !== null, 'Concurrent additions still require revision review before attendance Save');

    // A saved operational period removes all calendar actions from fresh bill
    // entry. Conflicting periods remain labelled choices, never guesses.
    await run(`
      if(!await s.act('addBill',{bill:{id:'known-period',category:'water',billingMonth:'2030-09',amount:'12.00',start:'2030-09-14',end:'2030-10-13',participantIds:['A','C'],paid:false}}))throw Error(s.error.value);
      s.selectedMonth.value='2030-09';s.clearDraft('invoice-composer');
    `);
    await go('/pages/index/index'); await p.locator('#overview-add-bill:visible').click();
    await p.waitForFunction(() => document.querySelector('#invoice-period-start input')?.value === '2030-09-14');
    check(await p.locator('#invoice-period-end input').inputValue() === '2030-10-13' && (await p.locator('#invoice-period-source').innerText()).includes('this month’s bills'), 'Fresh bill entry fills the one known period across categories and identifies its source');
    check(await p.locator('#invoice-period-dialog:visible').count() === 0, 'Known-period bill entry needs no calendar interaction');
    const firstBill = await read('s.editorDrafts.value["invoice-composer"].id');
    await p.locator('.charge-entry:visible [id^="charge-amount-"] input').fill('32.00');
    await commit('#save-invoice'); await p.locator('#invoice-detail-total').waitFor();
    check(await read('s.state.value.invoices.find(i=>i.id===' + JSON.stringify(firstBill) + ').billIds.length') === 1, 'Known-period bill completes with Add bill, amount entry and Save');
    check(await read('s.state.value.entryPresets.find(p=>p.lastInvoiceId===' + JSON.stringify(firstBill) + ').rows[0].fixedAmount') === false, 'New amounts are variable until the owner explicitly marks them fixed');
    await run(`
      for(const bill of [{id:'different-known-period',category:'gas',billingMonth:'2030-09',amount:'4.00',start:'2030-09-01',end:'2030-09-30',participantIds:['A','C'],paid:false},{id:'october-period',category:'water',billingMonth:'2030-10',amount:'4.00',start:'2030-10-14',end:'2030-11-13',participantIds:['A','C'],paid:false}])if(!await s.act('addBill',{bill}))throw Error(s.error.value);
      s.selectedMonth.value='2030-09';s.clearDraft('invoice-composer');
    `);
    await go('/pages/bill-add/index');
    check(await p.locator('#invoice-period-start input').inputValue() === '' && await p.locator('#invoice-period-end input').inputValue() === '', 'Conflicting saved periods leave a fresh composer blank');
    check(await p.locator('#invoice-period-suggestions .period-suggestion').count() === 2 && (await p.locator('#invoice-period-suggestions').innerText()).includes('Gas'), 'Conflicting periods are shown once each with their charge categories');
    await p.locator('#use-saved-period-1').focus(); await p.keyboard.press('Enter');
    await p.waitForFunction(() => document.querySelector('#invoice-period-start input')?.value === '2030-09-01');
    await p.locator('#invoice-month .month-button').click(); await p.locator('#invoice-month-dialog .p-monthpicker-month').filter({ hasText: /^Oct/ }).click();
    await p.waitForFunction(() => document.querySelector('#invoice-period-start input')?.value === '2030-10-14');
    check(await p.locator('#invoice-period-end input').inputValue() === '2030-11-13', 'An untouched reused period follows a changed billing month');
    await p.locator('#invoice-period-start input').fill('2030-10-15'); await p.locator('#invoice-period-start input').blur();
    await p.locator('.charge-entry:visible [id^="charge-amount-"] input').fill('7.50');
    const retainedDraftId = await read('s.editorDrafts.value["invoice-composer"].id');
    await p.locator('#invoice-month .month-button').click(); await p.locator('#invoice-month-dialog .p-monthpicker-month').filter({ hasText: /^Nov/ }).click();
    check(await p.locator('#invoice-period-start input').inputValue() === '2030-10-15' && await p.locator('#invoice-period-end input').inputValue() === '2030-11-13', 'Manual dates win when the owner changes the billing month');
    await go('/pages/balances/index'); await go('/pages/bill-add/index');
    check(await p.locator('.charge-entry:visible [id^="charge-amount-"] input').inputValue() === '7.50' && await read('s.editorDrafts.value["invoice-composer"].id') === retainedDraftId, 'Navigation keeps manual values and the invoice retry identity');

    // A paid, finalized source supplies only reusable charge settings. Fixed
    // choices persist, while variable amounts and the next period need review.
    await run(`
      if(!await s.act('createInvoice',{invoice:{id:'repeat-source',billingMonth:'2032-01',paid:true,paidOn:'2032-01-31',reference:'Synthetic source payment',bills:[
        {id:'repeat-fixed',category:'internet',amount:'60.00',taxBasis:'inclusive',start:'2032-01-01',end:'2032-01-31',participantIds:['A','C']},
        {id:'repeat-variable',category:'water',amount:'12.50',taxBasis:'exclusive',start:'2032-01-01',end:'2032-01-31',participantIds:['A','C']}
      ],entryPreset:{id:'repeat-preset',rows:[{id:'fixed-row',billId:'repeat-fixed',fixedAmount:true},{id:'variable-row',billId:'repeat-variable',fixedAmount:false}]}}}))throw Error(s.error.value);
      if(!await s.act('attendance',{billId:'repeat-variable',residentId:'A',presentDates:['2032-01-01']}))throw Error(s.error.value);
      if(!await s.act('attendance',{billId:'repeat-variable',residentId:'C',presentDates:['2032-01-01'],reason:'Synthetic finalized source'}))throw Error(s.error.value);
      if(!await s.act('finalizeBills',{billIds:['repeat-fixed','repeat-variable']}))throw Error(s.error.value);
    `);
    const sourceSnapshot = JSON.stringify(await read('s.state.value.bills.filter(b=>b.id.startsWith("repeat-")).map(b=>b.snapshot)'));
    await go('/pages/invoice-detail/index?invoiceId=repeat-source'); await p.locator('#repeat-invoice').click();
    await p.locator('#repeat-draft-choice').waitFor();
    check(await read('s.editorDrafts.value["invoice-composer"].id') === retainedDraftId, 'Repeat does not silently replace an unfinished composer');
    await p.locator('#continue-invoice-draft').focus(); await p.keyboard.press('Enter'); await p.locator('#repeat-draft-choice').waitFor({ state: 'hidden' });
    check(await p.locator('.charge-entry:visible [id^="charge-amount-"] input').inputValue() === '7.50', 'Continue draft preserves its manually entered amount');
    await go('/pages/invoice-detail/index?invoiceId=repeat-source'); await p.locator('#repeat-invoice').click();
    await p.locator('#repeat-draft-choice').waitFor(); await p.locator('#start-repeated-invoice').click(); await p.locator('#repeat-draft-choice').waitFor({ state: 'hidden' });
    const repeated = await read('s.editorDrafts.value["invoice-composer"]');
    check(repeated.id !== retainedDraftId && repeated.id !== 'repeat-source' && repeated.rows.every(row => !['repeat-fixed','repeat-variable'].includes(row.id)), 'Repeating creates new invoice and charge identities');
    check(repeated.billingMonth === '2032-02' && repeated.rows[0].amount === '60.00' && repeated.rows[1].amount === '', 'Repeat selects the next month, fills fixed amounts and leaves variable amounts blank');
    check(repeated.rows[1].details.taxBasis === 'exclusive' && repeated.rows[1].details.participantIds.join(',') === 'A,C', 'Per-charge GST and participant selections are preserved');
    check(repeated.paid === false && repeated.reference === '' && repeated.start === '' && repeated.end === '', 'A repeated paid invoice starts unpaid without copied dates or payment reference');
    check((await p.locator('#repeat-period-suggestion').innerText()).includes('29 Feb 2032'), 'Next-month period suggestion preserves leap-year month-end');
    const variableRow = repeated.rows[1].id;
    await p.locator('#fixed-amount-' + variableRow).focus(); await p.keyboard.press('Space');
    check(await read('s.editorDrafts.value["invoice-composer"].rows[1].fixedAmount') === true, 'The fixed-amount choice supports keyboard toggling');
    await p.keyboard.press('Space');
    await p.locator('#previous-amount-' + variableRow).click();
    await p.waitForFunction(id => document.querySelector('#charge-amount-' + id + ' input')?.value === '12.50', variableRow);
    await p.locator('#charge-amount-' + variableRow + ' input').fill('13.75');
    await p.locator('#use-repeat-period').focus(); await p.keyboard.press('Enter');
    await p.waitForFunction(() => document.querySelector('#invoice-period-end input')?.value === '2032-02-29');
    check(await read('s.editorDrafts.value["invoice-composer"].rows[1].details.end') === '2032-02-29', 'One explicit date suggestion fills shared and custom repeated charge dates');
    for (const width of [1440, 390, 320]) {
      await p.setViewportSize({ width, height: 900 }); check(await fits(), 'Repeated invoice controls fit ' + width + 'px');
      const screenshot = '.playwright-mcp/reuse-invoice-' + width + '.png'; await p.screenshot({ path: screenshot, fullPage: true }); screenshots.push(screenshot);
      if (width < 960) { const saveBox = await p.locator('#save-invoice').boundingBox(), navBox = await p.locator('.bottom-nav:visible').boundingBox(); check(saveBox.height >= 48 && saveBox.y + saveBox.height <= navBox.y + 1, 'Repeated invoice Save stays reachable above phone navigation at ' + width + 'px'); }
    }
    await p.evaluate(() => { window.__reuseText = Array.from(document.querySelectorAll('body *')).map(node => [node,node.style.fontSize,node.style.getPropertyPriority('font-size'),getComputedStyle(node).fontSize]); for (const [node,,,size] of window.__reuseText) node.style.setProperty('font-size',parseFloat(size)*2+'px','important'); });
    check(await fits(), 'Repeated invoice controls reflow at 320px with doubled text');
    await p.screenshot({ path: '.playwright-mcp/reuse-invoice-enlarged-320.png', fullPage: true }); screenshots.push('.playwright-mcp/reuse-invoice-enlarged-320.png');
    await p.evaluate(() => { for (const [node,size,priority] of window.__reuseText) size ? node.style.setProperty('font-size',size,priority) : node.style.removeProperty('font-size'); delete window.__reuseText; });
    await commit('#save-invoice'); await p.locator('#invoice-detail-total').waitFor();
    check(await read('s.state.value.bills.filter(b=>' + JSON.stringify(repeated.rows.map(row => row.id)) + '.includes(b.id)).every(b=>b.status==="draft"&&b.paidCents===0&&Object.values(b.attendanceEntries).every(entry=>entry.status==="missing"))'), 'Repeated charges have fresh missing attendance and no finalized state or provider funding');
    check(await read('s.state.value.billPayments.filter(p=>' + JSON.stringify(repeated.rows.map(row => row.id)) + '.includes(p.billId)).length') === 0, 'Repeating never creates provider payment records');
    check(await read('s.state.value.invoices.find(i=>i.id===' + JSON.stringify(repeated.id) + ').entryPresetId') === 'repeat-preset' && await read('s.state.value.entryPresets.find(p=>p.id==="repeat-preset").rows.map(row=>row.id).join(",")') === 'fixed-row,variable-row', 'Saved repeated charges retain the preset and ordered row identities');
    check(JSON.stringify(await read('s.state.value.bills.filter(b=>["repeat-fixed","repeat-variable"].includes(b.id)).map(b=>b.snapshot)')) === sourceSnapshot, 'Repeating leaves the finalized source snapshots unchanged');

    await run(`
      if(!await s.act('addBill',{bill:{id:'march-saved-period',category:'gas',billingMonth:'2032-03',amount:'4.00',start:'2032-03-05',end:'2032-04-04',participantIds:['A','C'],paid:false}}))throw Error(s.error.value);
      if(!await s.act('addResident',{id:'E',name:'Emery',roomId:'room-E'}))throw Error(s.error.value);
    `);
    await go('/pages/invoice-detail/index?invoiceId=' + repeated.id); await p.locator('#repeat-invoice').click();
    await p.waitForFunction(() => document.querySelector('#invoice-period-start input')?.value === '2032-03-05');
    check(await p.locator('#invoice-period-end input').inputValue() === '2032-04-04' && await p.locator('#repeat-period-suggestion').count() === 0, 'Repeating prefers an existing unambiguous target-month period');
    check(await p.locator('#repeat-roster').count() === 1 && await read('s.editorDrafts.value["invoice-composer"].participantIds.includes("E")') === false, 'Changed household roster requires explicit review without adding the new resident automatically');
    const third = await read('s.editorDrafts.value["invoice-composer"]');
    await p.locator('#previous-amount-' + third.rows[1].id).click();
    const beforeReviewSave = await read('s.state.value.revision'); await p.locator('#save-invoice').click();
    check(await read('s.state.value.revision') === beforeReviewSave && await p.locator('#repeat-roster').getAttribute('aria-pressed') === 'false', 'A repeated invoice cannot save before roster review');
    await p.waitForFunction(() => document.activeElement?.id === 'repeat-roster');
    check(await focused('#repeat-roster'), 'Failed Save focuses the required roster review action');
    await run(`if(!await s.act('editBill',{billId:'march-saved-period',patch:{end:'2032-04-05'}}))throw Error(s.error.value);`);
    await p.locator('#reuse-review').waitFor();
    check(await p.locator('#invoice-period-end input').inputValue() === '2032-04-04', 'Changed source periods retain the prepared dates for review');
    const staleRevision = await read('s.state.value.revision'); await p.locator('#save-invoice').click();
    await p.waitForFunction(() => document.activeElement?.id === 'reuse-review');
    check(await focused('#reuse-review') && await read('s.state.value.revision') === staleRevision, 'Stale-source Save focuses review and commits nothing');
    await p.locator('#reuse-review').click(); await p.locator('#repeat-roster').click();
    await commit('#save-invoice');
    check(await read('s.state.value.bills.find(b=>b.id===' + JSON.stringify(third.rows[0].id) + ').end') === '2032-04-04', 'Explicit review saves retained dates rather than silently adopting changed source values');

    // An older recovery payload must not borrow a mounted repeat's source or
    // preset metadata. Restore through the normal cache projection and UI.
    await go('/pages/invoice-detail/index?invoiceId=' + third.id); await p.locator('#repeat-invoice').click();
    await p.locator('.invoice-composer').waitFor();
    check(await read('!!s.editorDrafts.value["invoice-composer"].repeat'), 'Recovery test starts with a mounted repeated composer');
    await run(`
      const {createDraftRecoveryCache}=await import('/src/draft-recovery.js');
      const cache=createDraftRecoveryCache({storage:sessionStorage}),scope={dataset:'synthetic',householdId:s.state.value.id,actorId:s.actor.value};
      cache.write(scope,s.state.value.revision,{editorDrafts:{'invoice-composer':{id:'legacy-restored-invoice',billingMonth:'2033-01',start:'2033-01-01',end:'2033-01-31',taxBasis:'inclusive',participantIds:['A','C'],paid:false,paidOn:'2033-01-31',reference:'',revision:s.state.value.revision,commandId:'legacy-draft-command',rows:[{id:'legacy-restored-charge',category:'internet',amount:'8.00',useShared:true,details:null}]}},billDrafts:{},attendanceDrafts:{},selectedMonth:'2033-01'});
      s.pendingDraftRecovery.value=cache.read(scope);
    `);
    const recoveryRevision = await read('s.state.value.revision');
    await p.locator('#restore-draft:visible').click();
    await p.waitForFunction(() => document.querySelector('#charge-amount-legacy-restored-charge input')?.value === '8.00');
    const recovered = await read('s.editorDrafts.value["invoice-composer"]');
    check(!recovered.repeat && !recovered.periodReuse && recovered.presetId !== 'repeat-preset', 'Mounted v1 recovery clears unrelated repeat and period provenance');
    check(recovered.id === 'legacy-restored-invoice' && recovered.rows[0].id === 'legacy-restored-charge' && recovered.commandId === 'legacy-draft-command' && recovered.rows[0].fixedAmount === false, 'V1 recovery preserves original invoice, charge and retry identities without assuming a fixed amount');
    check(await read('s.state.value.revision') === recoveryRevision, 'Restoring the old payload does not save a household command');
    const recoveredPresetId = recovered.presetId, recoveredRowId = recovered.rows[0].presetRowId;
    await go('/pages/balances/index'); await go('/pages/bill-add/index');
    check(await read('s.editorDrafts.value["invoice-composer"].presetId') === recoveredPresetId && await read('s.editorDrafts.value["invoice-composer"].rows[0].presetRowId') === recoveredRowId, 'New metadata for an old draft stays stable through navigation');
    await commit('#save-invoice');
    check(await read('s.state.value.invoices.find(i=>i.id==="legacy-restored-invoice").entryPresetId') === recoveredPresetId, 'An older restored draft can save with its own new repeat settings');
    // Count required task-level actions separately from the exploratory checks.
    taskActions.repeatSuggestedPeriod = { actions: 0, steps: [] };
    const repeatedAction = async (label, action) => { await action(); taskActions.repeatSuggestedPeriod.actions++; taskActions.repeatSuggestedPeriod.steps.push(label); };
    await p.locator('#invoice-detail-total').waitFor();
    await repeatedAction('Repeat invoice', () => p.locator('#repeat-invoice').click());
    await p.locator('.charge-entry:visible [id^="charge-amount-"] input').waitFor();
    await repeatedAction('Enter variable amount', () => p.locator('.charge-entry:visible [id^="charge-amount-"] input').fill('9.00'));
    await repeatedAction('Use suggested dates', () => p.locator('#use-repeat-period').click());
    const measuredRepeatId = await read('s.editorDrafts.value["invoice-composer"].id');
    await repeatedAction('Save invoice', () => commit('#save-invoice'));
    check(taskActions.repeatSuggestedPeriod.actions === 4 && await read('s.state.value.invoices.some(i=>i.id===' + JSON.stringify(measuredRepeatId) + ')'), 'Repeat with a variable amount and suggested dates completes in four task actions');
    check(errors.length === 0, 'No browser runtime errors during repeated-input shortcuts');
    return { passed: checks.length, checks, taskActions, screenshots };
  } catch (error) { throw Error('After '+checks.at(-1)+': '+error.message); } finally { await context.close(); }
}
