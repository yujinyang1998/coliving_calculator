// Isolated synthetic date-selection journey. Fixture commands prepare attendance
// edge cases; every tested selection and submission is made through the UI.
// Chromium viewport checks do not claim physical iOS/Android or screen-reader QA.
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
  await context.addInitScript(() => sessionStorage.setItem('coliving-preview-dataset', 'synthetic'));
  const p = await context.newPage(), checks = [], errors = [];
  p.on('pageerror', error => errors.push(error.message));
  const check = (ok, label) => { if (!ok) throw Error(label); checks.push(label); };
  const run = body => p.evaluate(async body => {
    const url = performance.getEntriesByType('resource').filter(row => /\/src\/household-preview-store\.js(?:\?|$)/.test(row.name)).at(-1)?.name;
    return Function('s', 'return (async()=>{' + body + '})()')(await import(url || '/src/household-preview-store.js'));
  }, body);
  const read = expression => run('return (' + expression + ');');
  const go = async url => {
    await p.evaluate(url => new Promise((resolve, reject) => uni.reLaunch({ url, success: resolve, fail: reject })), url);
    await p.locator('.main-content:visible').waitFor();
  };
  const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  const modal = () => p.locator('[data-mobile-dialog]:visible').last();
  const commit = async selector => {
    const revision = await read('s.state.value.revision');
    await p.locator(selector + ':visible').click();
    await waitForState(p, revision=>{ const s=window.__billingQaStore;
      if (s.error.value) throw Error(s.error.value);
      return s.state.value.revision > revision && !s.saving.value;
    }, revision);
  };
  const dates = async (start, end) => {
    await p.locator('#invoice-period-start input').fill(start);
    await p.locator('#invoice-period-end input').fill(end);
    await p.locator('#invoice-period-end input').blur();
    await waitForState(p, ({start,end})=>{ const s=window.__billingQaStore,draft=s.editorDrafts.value['invoice-composer'];
      return draft.start===start&&draft.end===end;
    },{start,end});
  };
  const pick = async (scope, date, keyboard = false) => {
    const navigation = [];
    for (let attempt = 0; attempt < 15; attempt++) {
      const day = scope.locator('td[data-date="' + date + '"]:not(.p-datepicker-other-month)>span');
      if (await day.count()) {
        if (keyboard) {
          await scope.locator('.p-datepicker-calendar [tabindex="0"]').focus();
          for(let step=0;step<32;step++){
            const active=await p.evaluate(()=>document.activeElement?.closest('td')?.getAttribute('data-date'));
            if(active===date)break;
            if(!active)throw Error('Calendar did not expose a focused date');
            await p.keyboard.press(active>date?'ArrowLeft':'ArrowRight');
          }
          check(await p.evaluate(value=>document.activeElement?.closest('td')?.getAttribute('data-date')===value,date),'Calendar arrow keys reach the intended endpoint');
          await p.keyboard.press('Enter');
        }
        else await day.click();
        return;
      }
      const shown = await scope.locator('td[data-date]:not(.p-datepicker-other-month)').first().getAttribute('data-date');
      navigation.push(shown);
      await scope.locator(date.slice(0, 7) < shown.slice(0, 7) ? '.p-datepicker-prev' : '.p-datepicker-next').click();
    }
    throw Error('Calendar never showed ' + date + ': ' + navigation.join(', '));
  };
  try {
    await p.goto('http://127.0.0.1:5173/?dataset=synthetic');
    await p.locator('#login-email input').fill('a@example.test');
    await p.locator('#login-password input').fill('demo-only');
    await p.locator('#login-submit').click();
    await p.locator('.main-content:visible').waitFor();
    await go('/pages/bill-add/index');
    const revision = await read('s.state.value.revision');
    await dates('2028-02-28', '2028-03-02');
    check(/4 days.*inclusive/i.test(await p.locator('#invoice-period-summary').innerText()), 'Service summary counts leap day and both endpoints inclusively');
    check(await p.locator('#invoice-period').innerText().then(text => text.includes('YYYY-MM-DD')), 'Service date format hint remains visible after typing');
    for (const width of [1440, 390, 320]) {
      await p.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
      await p.locator('#invoice-period-calendar').click();
      await modal().waitFor();
      check(await fits(), 'Service range sheet fits ' + width + 'px');
      check(await p.locator('#invoice-period-range-start-target').getAttribute('aria-pressed') === 'true', 'Opening range starts at the start endpoint at ' + width + 'px');
      check((await p.locator('#invoice-period-range-start-target').innerText()).includes('28') && (await p.locator('#invoice-period-range-end-target').innerText()).includes('2'), 'Both selected endpoints stay visible at ' + width + 'px');
      const targets = await modal().locator('.p-datepicker-calendar td>span').evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return { x:r.x, right:r.right, width:r.width, height:r.height }; }));
      check(targets.length >= 28 && targets.every(r => r.width >= 44 && r.height >= 44 && r.x >= -1 && r.right <= width + 1), 'Range date targets are visible and at least 44px at ' + width + 'px');
      check(await modal().locator('td[data-date="2028-02-28"]').getAttribute('data-range') === 'start' && await modal().locator('td[data-date="2028-02-29"]').getAttribute('data-range') === 'middle', 'Calendar visually marks the start and intervening leap day at ' + width + 'px');
      if(width<960)await p.screenshot({path:'.playwright-mcp/service-range-'+width+'.png',fullPage:false});
      await p.keyboard.press('Tab'); await p.keyboard.press('Shift+Tab');
      check(await p.evaluate(() => !!document.activeElement?.closest('[data-mobile-dialog]')), 'Range keyboard focus remains within the sheet at ' + width + 'px');
      const route = p.url(); await p.goBack();
      await modal().waitFor({ state:'hidden' });
      check(p.url() === route && await p.evaluate(() => document.activeElement?.id === 'invoice-period-calendar'), 'Back closes only the range and restores trigger focus at ' + width + 'px');
    }

    await p.locator('#invoice-period-calendar').click();
    await pick(modal(), '2028-02-27');
    check(await p.locator('#invoice-period-range-end-target').getAttribute('aria-pressed') === 'true', 'Choosing a start automatically advances to end selection');
    await pick(modal(), '2028-02-29');
    await p.locator('#invoice-period-dialog').waitFor({ state:'hidden' });
    await p.waitForFunction(()=>document.querySelector('#invoice-period-end input')?.value==='2028-02-29');
    check(await p.locator('#invoice-period-start input').inputValue() === '2028-02-27' && await p.locator('#invoice-period-end input').inputValue() === '2028-02-29', 'Two date taps set an inclusive service range and close the sheet');
    check(/3 days.*inclusive/i.test(await p.locator('#invoice-period-summary').innerText()), 'Completed range is easy to verify outside the calendar');
    await p.locator('#invoice-period-calendar').click();
    await p.locator('#invoice-period-range-end-target').click();
    await pick(modal(), '2028-02-28', true);
    await p.locator('#invoice-period-dialog').waitFor({ state:'hidden' });
    await p.waitForFunction(()=>document.querySelector('#invoice-period-end input')?.value==='2028-02-28');
    check(await p.locator('#invoice-period-start input').inputValue() === '2028-02-27' && await p.locator('#invoice-period-end input').inputValue() === '2028-02-28', 'Keyboard end-only edit preserves the existing start');
    await p.locator('#invoice-period-calendar').click();
    check(await p.locator('#invoice-period-range-start-target').getAttribute('aria-pressed') === 'true', 'Reopening after an end-only edit returns predictably to start');
    await p.locator('#invoice-period-range-end-target').click();
    await pick(modal(), '2028-02-27');
    check(/1 day.*inclusive/i.test(await p.locator('#invoice-period-summary').innerText()), 'Same-day service is a valid one-day range');
    await dates('2028-12-31', '2029-01-02');
    check(/3 days.*inclusive/i.test(await p.locator('#invoice-period-summary').innerText()), 'Year rollover produces a three-day inclusive summary');
    await p.locator('#invoice-period-calendar').click();
    await p.locator('#invoice-period-range-end-target').click();
    check(await modal().locator('td[data-date="2029-01-01"]').getAttribute('data-range') === 'middle' && await modal().locator('td[data-date="2029-01-02"]').getAttribute('data-range') === 'end', 'End-only range view shows the selected new-year interval');
    await p.keyboard.press('Escape');
    check(await read('s.state.value.revision') === revision, 'Calendar changes edit the draft without saving a bill');
    const serviceStart=p.locator('#invoice-period-start input'), serviceEnd=p.locator('#invoice-period-end input');
    await serviceStart.focus(); await serviceStart.fill('2028-0');
    check(await p.locator('#invoice-period-start-error:visible').count()===0, 'Partial service date is not reported as an error during typing');
    await serviceStart.blur(); await p.locator('#invoice-period-start-error').waitFor();
    check(await serviceStart.getAttribute('aria-invalid')==='true' && (await serviceStart.getAttribute('aria-describedby')).includes('invoice-period-start-error'), 'Invalid service input exposes the relevant error to assistive technology');
    await dates('2028-12-31','2028-12-30');
    await p.locator('#invoice-period-end-error').waitFor();
    check((await p.locator('#invoice-period-end-error').innerText()).includes('on or after'), 'Reversed service dates explain which endpoint needs correction');
    await dates('2028-12-31','2029-01-02');
    await p.locator('#invoice-period-end-error').waitFor({state:'hidden'});
    check(await read('s.state.value.revision')===revision,'No bill was submitted before the invalid-Save test');
    await p.locator('[id^="charge-amount-"] input').fill('12.00');
    check(await read('s.state.value.revision')===revision,'Entering an amount does not submit a bill');
    await p.evaluate(async()=>{const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1).name;const s=await import(url);window.__dateSaveTrace=[];document.addEventListener('input',event=>{if(event.target.closest('#invoice-period-end'))window.__dateSaveTrace.push({event:'input',value:event.target.value,start:s.editorDrafts.value['invoice-composer']?.start,end:s.editorDrafts.value['invoice-composer']?.end})},true);document.addEventListener('click',event=>{if(event.target.closest('#save-invoice')){const f=s.editorDrafts.value['invoice-composer'];window.__dateSaveTrace.push({event:'save',start:f?.start,end:f?.end,nativeEnd:document.querySelector('#invoice-period-end input')?.value,rows:f?.rows.map(r=>({useShared:r.useShared,details:r.details})),revision:s.state.value.revision})}},true)});
    await dates('2028-02-28','2028-02-3');
    check(await read('s.state.value.revision')===revision,'Changing service dates does not submit a bill');
    await p.locator('#save-invoice').click();
    check(await read('s.state.value.revision')===revision&&await read('s.state.value.bills.length')===1, 'Invalid service date Save leaves household records and revision unchanged');
    check(await serviceEnd.evaluate(node=>node===document.activeElement), 'Failed Save focuses the invalid end date when the start is valid');
    check(await serviceEnd.getAttribute('aria-invalid')==='true' && await p.locator('#invoice-period-end-error:visible').count()===1, 'Invalid service error stays visible and announced after Save focuses the field');
    await dates('2101-01-01','2101-01-02');
    await p.locator('#save-invoice').click();
    check(await read('s.state.value.revision')===revision && await p.locator('#invoice-period-start-error:visible').count()===1, 'Typed service dates outside picker bounds cannot be saved');
    await dates('2028-12-31','2029-01-02');

    await p.locator('#invoice-period-calendar').click();
    await p.evaluate(()=>{
      window.__dateQaText=Array.from(document.querySelectorAll('body *')).map(node=>[node,node.style.fontSize,node.style.getPropertyPriority('font-size'),getComputedStyle(node).fontSize]);
      for(const[node,,,size]of window.__dateQaText)node.style.setProperty('font-size',(parseFloat(size)*2)+'px','important');
    });
    check(await fits(), 'Service range reflows without horizontal overflow at 320px and doubled text');
    await p.screenshot({path:'.playwright-mcp/date-range-enlarged-320.png',fullPage:false});
    await modal().locator('td[data-date="2028-12-31"]>span').scrollIntoViewIfNeeded();
    const enlargedDay=await modal().locator('td[data-date="2028-12-31"]>span').boundingBox();
    check(enlargedDay.y>=0&&enlargedDay.y+enlargedDay.height<=844, 'Enlarged service calendar can scroll to its final selected day');
    await p.locator('#invoice-period-range-summary').scrollIntoViewIfNeeded();
    const enlargedSummary=await p.locator('#invoice-period-range-summary').boundingBox();
    check(enlargedSummary.y>=0&&enlargedSummary.y+enlargedSummary.height<=844, 'Enlarged service calendar can scroll to the full inclusive range summary');
    await p.screenshot({path:'.playwright-mcp/date-range-enlarged-scrolled-320.png',fullPage:false});
    await p.evaluate(()=>{for(const[node,size,priority]of window.__dateQaText){if(size)node.style.setProperty('font-size',size,priority);else node.style.removeProperty('font-size');}delete window.__dateQaText;});
    await p.keyboard.press('Escape');

    await p.locator('#invoice-paid').click();
    const payment = p.locator('#invoice-paid-on input');
    await payment.focus(); await payment.fill('2028-0');
    check(await p.locator('#invoice-paid-on-error:visible').count() === 0, 'Partial payment date has no premature validation error while typing');
    await payment.blur();
    check(await p.locator('#invoice-paid-on-error:visible').count() === 1, 'Leaving an incomplete payment date shows a local validation error');
    check(await payment.getAttribute('aria-invalid') === 'true' && (await payment.getAttribute('aria-describedby') || '').includes('invoice-paid-on-error'), 'Native payment input announces its invalid state and associated error');
    await p.locator('#save-invoice').click();
    check(await payment.evaluate(node=>node===document.activeElement), 'Failed Save focuses the invalid payment date');
    check(await payment.getAttribute('aria-invalid')==='true' && await p.locator('#invoice-paid-on-error:visible').count()===1, 'Payment date error stays visible and announced after Save focuses the field');
    await payment.focus(); await payment.fill('2027-02-29'); await payment.blur();
    check(await p.locator('#invoice-paid-on-error:visible').count() === 1, 'Non-leap-year 29 February is rejected');
    await payment.focus(); await payment.fill('2028-02-29'); await payment.blur();
    await p.locator('#invoice-paid-on-error').waitFor({state:'hidden'});
    check(await p.locator('#invoice-paid-on-error:visible').count() === 0, 'Correcting to a leap day clears the validation error');
    await payment.fill('2101-01-01'); await payment.blur();
    await p.locator('#save-invoice').click();
    check(await read('s.state.value.revision')===revision && await payment.getAttribute('aria-invalid')==='true', 'Typed payment date outside picker bounds cannot save a paid bill');
    const sg = await p.evaluate(() => { const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Singapore',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()); const d = new Date(today+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()-1); return {today,yesterday:d.toISOString().slice(0,10)}; });
    await p.locator('#invoice-paid-on-yesterday').click();
    await p.waitForFunction(value=>document.querySelector('#invoice-paid-on input')?.value===value,sg.yesterday);
    check(await payment.inputValue() === sg.yesterday, 'Yesterday shortcut uses the Singapore calendar day');
    await p.locator('#invoice-paid-on-today').click();
    await p.waitForFunction(value=>document.querySelector('#invoice-paid-on input')?.value===value,sg.today);
    check(await payment.inputValue() === sg.today, 'Today shortcut restores the Singapore payment date');
    check(await p.locator('#invoice-paid-on-hint').innerText().then(text => text.includes('YYYY-MM-DD')), 'Payment date retains a persistent format hint');
    check((await payment.getAttribute('aria-describedby') || '').includes('invoice-paid-on-hint'), 'Native payment input is associated with its persistent format hint');
    await p.getByRole('button', { name:/^Open Payment date calendar/ }).click();
    check(await modal().getAttribute('aria-modal') === 'true', 'Payment date uses the same accessible modal calendar');
    await p.keyboard.press('Escape');
    await p.locator('#invoice-unpaid').click();

    for (const width of [1440,390,320]) {
      await p.setViewportSize({ width, height:width===1440?1000:844 });
      await p.locator('#invoice-month .month-button').click();
      await p.locator('#invoice-month-dialog').waitFor();
      await p.waitForFunction(()=>document.activeElement?.matches('.p-monthpicker-month[data-p-highlight="true"]'));
      check(await p.evaluate(()=>document.activeElement?.closest('#invoice-month-dialog')!==null), 'Billing month focuses the selected month at '+width+'px');
      check(await fits(), 'Billing month sheet fits '+width+'px');
      check(await p.locator('#invoice-month-dialog .p-monthpicker-month').count() === 12, 'Billing month sheet shows all twelve months at '+width+'px');
      const box = await p.locator('#invoice-month-dialog .p-monthpicker-month').first().boundingBox();
      check(box.height >= 44 && box.width >= 44, 'Billing month choices retain touch targets at '+width+'px');
      const route=p.url(); await p.goBack(); await p.locator('#invoice-month-dialog').waitFor({state:'hidden'});
      check(p.url()===route && await p.evaluate(()=>!!document.activeElement?.closest('#invoice-month')), 'Back closes billing month and returns focus at '+width+'px');
    }
    await p.locator('#invoice-month .month-button').click();
    const selectedYear=Number((await read('s.editorDrafts.value["invoice-composer"].billingMonth')).slice(0,4));
    await modal().locator('.p-datepicker-next').click();
    check((await modal().locator('.month-context').innerText()).startsWith(String(selectedYear+1)), 'Month year navigation persists without resetting to the selection');
    await modal().locator('.p-datepicker-prev').click();
    await p.locator('#invoice-month-dialog .p-monthpicker-month').filter({hasText:/^Jan/}).focus();
    await p.keyboard.press('Enter');
    await p.locator('#invoice-month-dialog').waitFor({state:'hidden'});
    check((await p.locator('#invoice-month .month-button').innerText()).includes('January'), 'Month selection supports keyboard activation');
    // Boundary fixture changes only the unsaved form to avoid hundreds of year
    // clicks; the keyboard behavior itself is tested through the real controls.
    for(const [month,key,pageKey,button]of [['1900-01','ArrowLeft','PageUp','.p-datepicker-prev'],['2100-12','ArrowRight','PageDown','.p-datepicker-next']]){
      await run('s.editorDrafts.value["invoice-composer"].billingMonth='+JSON.stringify(month)+';');
      await p.locator('#invoice-month .month-button').click();
      await p.waitForFunction(()=>document.activeElement?.matches('.p-monthpicker-month[data-p-highlight="true"]'));
      const focused=await p.evaluate(()=>document.activeElement.textContent);
      await p.keyboard.press(key);await p.keyboard.press(pageKey);
      check((await modal().locator('.month-context').innerText()).startsWith(month.slice(0,4)) && await p.evaluate(()=>document.activeElement.textContent)===focused, 'Month keyboard stays within supported boundary '+month);
      check(await modal().locator(button).getAttribute('disabled')!==null, 'Month year navigation is disabled beyond '+month);
      await p.keyboard.press('Escape');
    }

    await run(`
      const add=async(id,end='2028-03-03',category='water')=>s.act('addBill',{bill:{id,category,billingMonth:'2028-02',amount:'12.00',taxBasis:'inclusive',start:'2028-02-20',end,participantIds:['A','C'],paid:false}});
      for(const id of ['range-one','range-two'])if(!await add(id))throw Error(s.error.value);
      if(!await add('range-different','2028-03-04'))throw Error(s.error.value);
      if(!await add('range-fixed','2028-03-03','internet'))throw Error(s.error.value);
    `);
    await go('/pages/attendance/index?billId=range-one');
    const draft = 'Object.values(s.editorDrafts.value).find(d=>d.billIds?.includes("range-one")&&Array.isArray(d.presentDates))';
    check((await p.locator('#attendance-submission-status').innerText()).includes('Not submitted'), 'Untouched attendance clearly says Not submitted');
    check(await p.locator('#attendance-no-days').getAttribute('aria-pressed') === 'false', 'Empty missing attendance does not look like a submitted zero-day choice');
    check(await p.locator('#attendance-target-range-different').count()===0 && await p.locator('#attendance-target-range-fixed').count()===0, 'Range editing excludes different periods and fixed-charge bills');
    await p.locator('#attendance-mark-away').click();
    check(await p.locator('#attendance-apply-range').getAttribute('disabled')!==null, 'An empty attendance draft cannot infer presence when marking time away');
    await p.keyboard.press('Escape');
    await p.locator('#attendance-every-day').click();
    const attendanceRevision=await read('s.state.value.revision');
    await p.locator('#attendance-mark-away').click();
    await pick(modal(),'2028-02-21'); await pick(modal(),'2028-03-01');
    check(await fits(), 'Attendance interval preview fits 320px');
    await p.screenshot({path:'.playwright-mcp/attendance-range-320.png',fullPage:false});
    check((await p.locator('#attendance-range-preview').innerText()).includes('10'), 'Time-away interval previews ten inclusive days across leap day');
    check(await read(draft+'.presentDates.length')===13, 'Previewing an absence interval does not change canonical attendance');
    await p.locator('#attendance-apply-range').click();
    await p.locator('#attendance-range-dialog').waitFor({state:'hidden'});
    check(JSON.stringify(await read(draft+'.presentDates'))===JSON.stringify(['2028-02-20','2028-03-02','2028-03-03']), 'Applying a ten-day absence keeps exactly the three other present dates');
    check(await read('s.state.value.revision')===attendanceRevision, 'Apply only edits attendance draft; Save remains the explicit submission');
    await p.locator('#attendance-choose-dates').click();
    const canonical=JSON.stringify(await read(draft+'.presentDates'));
    await p.getByText('Select absent dates',{exact:true}).click();
    await p.getByText('Select present dates',{exact:true}).click();
    check(JSON.stringify(await read(draft+'.presentDates'))===canonical, 'Present/absent display remains equivalent after interval editing');
    await go('/pages/balances/index'); await go('/pages/attendance/index?billId=range-one');
    check(JSON.stringify(await read(draft+'.presentDates'))===canonical, 'Applied but unsubmitted interval survives navigation');
    await commit('#save-attendance-range-one-A');
    check(await read('s.state.value.revision')===attendanceRevision+1, 'One Save atomically submits the interval result to both selected bills');
    check(await read('["range-one","range-two"].every(id=>JSON.stringify(s.state.value.bills.find(b=>b.id===id).attendanceEntries.A.presentDates)==='+JSON.stringify(canonical)+')'), 'Each grouped bill stores its own exact canonical attendance record');
    check(await read('s.state.value.bills.find(b=>b.id==="range-different").attendanceEntries.A.status')==='missing', 'Different-period bill remains unsubmitted');
    await p.locator('#attendance-target-range-one').click();
    await p.locator('#attendance-no-days').click();
    await commit('#save-attendance-range-one-A');
    check(await read('s.state.value.bills.find(b=>b.id==="range-one").attendanceEntries.A.status==="submitted"&&s.state.value.bills.find(b=>b.id==="range-one").attendanceEntries.A.presentDates.length===0'), 'An explicit zero-day replacement remains submitted attendance');
    await p.locator('#attendance-target-range-one').click();
    check((await p.locator('#attendance-submission-status').innerText()).includes('Submitted'), 'Saved zero-day status remains distinct from missing');
    await p.setViewportSize({width:1440,height:1000});
    await p.locator('#attendance-resident').selectOption({label:'Casey · Room C'});
    await p.locator('#attendance-bill').selectOption({index:0});
    await p.locator('#attendance-mark-present').click();
    await pick(modal(),'2028-02-28'); await pick(modal(),'2028-02-29');
    await p.locator('#attendance-apply-range').click();
    const ownerSave=p.locator('[id^="save-attendance-"]:visible'), ownerSaveId=await ownerSave.getAttribute('id');
    check(await ownerSave.getAttribute('disabled')!==null, 'Owner interval correction still requires a reason before saving');
    await p.locator('[id^="attendance-reason-"]:visible input').fill('Resident verified the leap-day stay');
    await commit('#'+ownerSaveId);
    check(await read('s.state.value.bills.find(b=>b.id==="range-one").attendanceEntries.C.presentDates.length')===2 && await read('s.state.value.bills.find(b=>b.id==="range-two").attendanceEntries.C.status')==='missing', 'Owner correction changes one resident on one bill only');
    check(errors.length===0, 'No uncaught errors during date-selection journey');
    return {passed:checks.length,checks,interactionEvidence:'Ten absent days selected with two date activations, one month navigation, Apply, then the existing explicit Save.',limitations:['Chromium desktop/touch viewport emulation, not physical iPhone/Android or assistive-technology certification.']};
  } catch (error) {
    const detail=await modal().count()?await modal().innerText():'closed';
    const trace=await p.evaluate(async()=>{const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1).name;const s=await import(url);return {events:window.__dateSaveTrace,bills:s.state.value.bills.map(b=>({start:b.start,end:b.end}))}});
    throw Error(error.message + '\nTrace: '+JSON.stringify(trace)+'\nLast checks: ' + checks.slice(-4).join('; ') + '\nCalendar: ' + detail + '\nFocus: '+await p.evaluate(()=>document.activeElement?.outerHTML.slice(0,500)));
  } finally { await context.close(); }
}
