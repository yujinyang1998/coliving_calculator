// Fresh synthetic context; fixture commands prepare edge cases, then the UI
// performs grouped submissions, review, owner correction and keyboard actions.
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

  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await context.newPage(), checks = [], errors = [];
  p.on('pageerror', error => errors.push(error.message));
  const check = (ok, label) => { if (!ok) throw Error(label); checks.push(label); };
  const run = body => p.evaluate(async body => {
    const url = performance.getEntriesByType('resource').filter(item => /\/src\/household-preview-store\.js(?:\?|$)/.test(item.name)).at(-1)?.name;
    return Function('s', 'return (async()=>{' + body + '})()')(await import(url || '/src/household-preview-store.js'));
  }, body);
  const read = expression => run('return (' + expression + ');');
  const go = async url => { await p.evaluate(url => new Promise((resolve, reject) => uni.reLaunch({ url, success: resolve, fail: reject })), url); await p.locator('.main-content:visible').waitFor(); };
  const commit = async selector => {
    const revision = await read('s.state.value.revision');
    await p.locator(selector + ':visible').click();
    await waitForState(p, revision=>{ const s=window.__billingQaStore;
      if (s.error.value) throw Error(s.error.value);
      return s.state.value.revision > revision && !s.saving.value;
    }, revision);
    return read('s.state.value.revision');
  };
  try {
    await p.goto('http://127.0.0.1:5173/?dataset=synthetic');
    await p.locator('#login-submit').waitFor();
    await p.locator('#login-email input').fill('a@example.test');
    await p.locator('#login-password input').fill('demo-only');
    await p.locator('#login-submit').click();
    await p.locator('.main-content:visible').waitFor();
    check(await run(`
      const add=async(id,end='2028-03-02',category='water',month='2028-02')=>s.act('addBill',{bill:{id,category,billingMonth:month,amount:'12.00',taxBasis:'inclusive',start:'2028-02-28',end,participantIds:['A','C'],paid:false}});
      for(const [id,day,month] of [['group-one','2028-02-28','2028-02'],['group-two','2028-02-29','2028-03']]){
        if(!await add(id,'2028-03-02','water',month))throw Error(s.error.value);
        if(!await s.act('attendance',{billId:id,residentId:'A',presentDates:[day]}))throw Error(s.error.value);
        if(!await s.act('editBill',{billId:id,patch:{end:'2028-03-01'}}))throw Error(s.error.value);
      }
      if(!await add('group-zero','2028-03-01'))throw Error(s.error.value);
      if(!await s.act('attendance',{billId:'group-zero',residentId:'A',presentDates:[]}))throw Error(s.error.value);
      if(!await add('different-period'))throw Error(s.error.value);
      if(!await add('fixed-charge','2028-03-01','internet'))throw Error(s.error.value);
      return true;
    `), 'fixture prepares conflicting retained selections, submitted zero, differing dates and a fixed charge');
    await go('/pages/attendance/index?billId=group-one');
    check(await p.locator('#attendance-target-group-one:visible').getAttribute('aria-checked') === 'true'
      && await p.locator('#attendance-target-group-two:visible').getAttribute('aria-checked') === 'true', 'identical service dates group across different billing months');
    check(await p.locator('#attendance-target-group-zero:visible').getAttribute('aria-checked') === 'false', 'submitted zero days are excluded from default replacement');
    check(await p.locator('#attendance-target-different-period:visible').count() === 0
      && await p.locator('#attendance-target-fixed-charge:visible').count() === 0, 'different ranges and fixed charges do not merge into the group');
    check(await p.locator('#save-attendance-group-one-A:visible').getAttribute('disabled') !== null, 'different retained selections require explicit review before saving');
    const originalDates = await read('Object.values(s.editorDrafts.value).find(d=>d.billIds?.includes("group-one")&&d.presentDates).presentDates');
    await p.getByText('Select absent dates', { exact: true }).click();
    check(JSON.stringify(await read('Object.values(s.editorDrafts.value).find(d=>d.billIds?.includes("group-one")&&d.presentDates).presentDates')) === JSON.stringify(originalDates), 'present/absent display preserves canonical dates');
    await p.getByText('Select present dates', { exact: true }).click();
    for (const width of [390, 320]) {
      await p.setViewportSize({ width, height: 844 });
      await p.locator('.p-datepicker:visible').waitFor();
      check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'attendance page fits ' + width + 'px without horizontal overflow');
      const day = p.locator('.p-datepicker-calendar:visible td > span').filter({ hasText: /^29$/ }).first();
      const rectangle = await day.boundingBox();
      check(rectangle && rectangle.width >= 44 && rectangle.height >= 44, 'leap-day calendar target is at least 44px at ' + width + 'px');
      await p.locator('#attendance-choose-dates:visible').focus();
      await p.keyboard.press('Tab'); await p.keyboard.press('Shift+Tab');
      check(await p.locator('#attendance-choose-dates:visible').evaluate(node => getComputedStyle(node).outlineStyle !== 'none'), 'attendance action shows keyboard focus at ' + width + 'px');
      await p.locator('.p-datepicker-calendar:visible td > span').filter({ hasText: /^28$/ }).first().focus();
      await p.keyboard.press('ArrowRight'); await p.keyboard.press('Enter');
      const selected = await read('Object.values(s.editorDrafts.value).find(d=>d.billIds?.includes("group-one")&&d.presentDates).presentDates');
      check(width === 390 ? selected.includes('2028-02-29') : !selected.includes('2028-02-29'), 'leap day toggles using keyboard at ' + width + 'px');
    }
    await p.locator('#attendance-review-selection:visible').focus(); await p.keyboard.press('Space');
    check(await p.locator('#save-attendance-group-one-A:visible').getAttribute('disabled') === null, 'explicit keyboard review enables grouped save');
    await p.locator('#attendance-no-days:visible').click();
    const before = await read('s.state.value.revision');
    const after = await commit('#save-attendance-group-one-A');
    check(after === before + 1, 'one attendance Save commits all selected bills in one revision');
    check(await read('["group-one","group-two"].every(id=>{const e=s.state.value.bills.find(b=>b.id===id).attendanceEntries.A;return e.status==="submitted"&&e.presentDates.length===0})'), 'zero-day grouped submission remains distinct from missing attendance');
    check(await read('s.state.value.bills.find(b=>b.id==="different-period").attendanceEntries.A.status') === 'missing', 'unselected different-period attendance remains missing');
    await p.locator('#attendance-target-group-one:visible').focus(); await p.keyboard.press('Space');
    await p.locator('#attendance-target-group-zero:visible').focus(); await p.keyboard.press('Space');
    await p.locator('#attendance-every-day:visible').click();
    await commit('#save-attendance-group-one-A');
    check(await read('["group-one","group-zero"].every(id=>s.state.value.bills.find(b=>b.id===id).attendanceEntries.A.presentDates.length===3) && s.state.value.bills.find(b=>b.id==="group-two").attendanceEntries.A.presentDates.length===0'), 'explicit replacement updates only selected bills and includes the leap day');
    await p.setViewportSize({ width: 1440, height: 1000 });
    await p.locator('#attendance-resident').selectOption({ label: 'Casey · Room C' });
    await p.locator('#attendance-bill').selectOption({ index: 0 });
    const correctionId = await p.locator('[id^="save-attendance-"]:visible').getAttribute('id');
    check(await p.locator('#' + correctionId).getAttribute('disabled') !== null, 'owner correction requires a reason');
    await p.locator('#attendance-every-day:visible').click();
    await p.locator('[id^="attendance-reason-"]:visible input').fill('Verified the resident’s submitted dates');
    await commit('#' + correctionId);
    check(await read('s.state.value.bills.find(b=>b.id==="group-one").attendanceEntries.C.status==="submitted" && s.state.value.bills.find(b=>b.id==="group-two").attendanceEntries.C.status==="missing"'), 'owner correction applies to only one resident and one bill');
    await run(`if(!await s.act('editBill',{billId:'group-one',patch:{end:'2028-03-02'}}))throw Error(s.error.value);`);
    await go('/pages/attendance/index?billId=group-one&residentId=A');
    check(await p.locator('#attendance-target-group-one:visible').getAttribute('aria-checked') === 'true', 'service-period change creates a review-needed task');
    check(await read('s.state.value.bills.find(b=>b.id==="group-one").attendanceEntries.A.status==="review" && s.state.value.bills.find(b=>b.id==="group-one").attendanceEntries.A.presentDates.length===3'), 'period change retains in-range dates without inventing new attendance');
    check((await p.locator('.attendance-editor:visible').innerText()).includes('4 service days'), 'changed period exposes the newly eligible day for review');
    await p.locator('#attendance-every-day:visible').click();
    const chosenDates = await read('Object.values(s.editorDrafts.value).find(d=>d.billIds?.includes("different-period")&&d.presentDates).presentDates');
    await go('/pages/balances/index'); await go('/pages/attendance/index?billId=group-one&residentId=A');
    check(JSON.stringify(await read('Object.values(s.editorDrafts.value).find(d=>d.billIds?.includes("different-period")&&d.presentDates).presentDates')) === JSON.stringify(chosenDates), 'unsaved grouped attendance survives navigation');
    await run(`if(!await s.act('editBill',{billId:'fixed-charge',patch:{amount:'13.00'}}))throw Error(s.error.value);`);
    check(await p.locator('#save-attendance-group-one-A:visible').getAttribute('disabled') !== null, 'changed revision blocks retained grouped submission');
    await p.getByText('Review selected bills again', { exact: true }).click();
    await p.locator('#attendance-every-day:visible').click();
    await commit('#save-attendance-group-one-A');
    check(await read('s.state.value.bills.find(b=>b.id==="group-one").attendanceEntries.A.presentDates.length') === 4, 'explicit review resubmits the expanded period');
    await run(`if(!await s.act('addBill',{bill:{id:'owner-excluded',category:'water',billingMonth:'2028-02',amount:'8.00',taxBasis:'inclusive',start:'2028-02-01',end:'2028-02-02',participantIds:['C'],paid:false}}))throw Error(s.error.value);`);
    await go('/pages/attendance/index?billId=owner-excluded');
    check(await p.locator('#attendance-reason-owner-excluded-C:visible').count() === 1, 'owner excluded from a bill opens a participant correction instead of unrelated own attendance');
    check(errors.length === 0, 'no runtime errors during grouped attendance journey');
    return { passed: checks.length, checks };
  } finally { await context.close(); }
}
