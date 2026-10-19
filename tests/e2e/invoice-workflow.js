// Grouped invoice journey using only synthetic inputs in an isolated context.
// Business mutations go through the UI; store access is read-only evidence.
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

 const context=await page.context().browser().newContext({viewport:{width:1440,height:1000}});
 await context.addInitScript(()=>sessionStorage.setItem('coliving-preview-dataset','synthetic'));
 const p=await context.newPage(),checks=[],errors=[];
 p.on('pageerror',error=>errors.push(error.message));
 const check=(condition,label)=>{if(!condition)throw Error(label);checks.push(label);};
 const read=expression=>p.evaluate(async expression=>{const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1)?.name;return Function('s','return ('+expression+')')(await import(url||'/src/household-preview-store.js'));},expression);
 const go=async url=>{await p.evaluate(url=>new Promise((resolve,reject)=>uni.reLaunch({url,success:resolve,fail:reject})),url);await p.locator('.main-content:visible').waitFor();};
 const commit=async selector=>{const revision=await read('s.state.value.revision');await p.locator(selector+':visible').click();await waitForState(p, revision=>{ const s=window.__billingQaStore;if(s.error.value)throw Error(s.error.value);return s.state.value.revision>revision&&!s.saving.value;},revision);};
 const login=async id=>{await p.setViewportSize({width:1440,height:1000});if(await p.locator('#logout:visible').count())await p.locator('#logout:visible').click();await p.locator('#login-email input').fill(id.toLowerCase()+'@example.test');await p.locator('#login-password input').fill('demo-only');await p.locator('#login-submit').click();await p.locator('.main-content:visible').waitFor();};
 const rows=()=>p.locator('.charge-entry:visible');
 const checkbox=async(container,index)=>container.locator('uni-checkbox').nth(index).click();
 try {
  await p.goto('http://127.0.0.1:5173/?dataset=synthetic');await login('A');await go('/pages/bill-add/index');
  const currentMonth=await p.evaluate(()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Singapore',year:'numeric',month:'2-digit'}).format(new Date()).slice(0,7));
  check(await read('s.editorDrafts.value["invoice-composer"].billingMonth')===currentMonth,'new operational composer begins in the Singapore current month');
  await p.locator('#save-invoice:visible').click();
  check(await p.locator('.field-error:visible').count()>0,'empty invoice shows field-level validation');
  check(await p.evaluate(()=>document.activeElement?.tagName==='INPUT'),'validation focuses the first invalid field');
  await rows().nth(0).locator('select').first().selectOption('1');
  await rows().nth(0).locator('[id^="charge-amount-"] input').fill('12.00');
  await p.locator('#invoice-period-start input').fill('2028-02-27');await p.locator('#invoice-period-end input').fill('2028-02-29');
  await p.locator('#add-invoice-charge:visible').click();
  await rows().nth(1).locator('select').first().selectOption('4');await rows().nth(1).locator('[id^="charge-amount-"] input').fill('10.00');
  await rows().nth(1).getByText('Change details',{exact:true}).click();await checkbox(p.locator('[data-mobile-dialog]:visible'),0);
  const fixedId=await rows().nth(1).getAttribute('data-charge-id');
  await p.locator('#'+fixedId+'-period-start input').fill('2028-02-28');await p.locator('#'+fixedId+'-period-end input').fill('2028-02-29');
  await p.locator('#charge-gst-'+fixedId).selectOption('exclusive');
  await checkbox(p.locator('[data-mobile-dialog]:visible .participants'),1);await checkbox(p.locator('[data-mobile-dialog]:visible .participants'),3);
  await p.locator('[data-mobile-dialog]:visible').getByRole('button',{name:'Done',exact:true}).click();await p.locator('[data-mobile-dialog]').waitFor({state:'hidden'});
  await p.locator('#add-invoice-charge:visible').click();await rows().nth(2).locator('select').first().selectOption('2');await rows().nth(2).locator('[id^="charge-amount-"] input').fill('6.00');
  const billIds=await rows().evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-charge-id'))),waterId=billIds[0],gasId=billIds[2];
  check(await p.locator('#invoice-composer-total').innerText()==='$28.90','invoice total sums separately GST-rounded charges');
  await go('/pages/bills/index');await go('/pages/bill-add/index');
  check(await rows().count()===3&&await rows().nth(1).locator('[id^="charge-amount-"] input').inputValue()==='10.00','grouped composer and override draft survive navigation');
  for(const width of [390,320]){
   await p.setViewportSize({width,height:844});check(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'composer has no horizontal overflow at '+width);
   for(const prefix of ['invoice-period',fixedId+'-period']){
    if(prefix!== 'invoice-period')await rows().nth(1).getByRole('button',{name:/^Change details/}).click();
    await p.locator('#'+prefix+'-calendar:visible').click();await p.locator('.period-calendar[role="dialog"]:visible').waitFor();
    const targets=await p.locator('.period-calendar .p-datepicker-calendar td>span').evaluateAll(nodes=>nodes.map(node=>{const rect=node.getBoundingClientRect();return{x:rect.x,right:rect.right,width:rect.width,height:rect.height};}));
    check(targets.every(rect=>rect.width>=44&&rect.height>=44&&rect.x>=0&&rect.right<=width),'shared or override service calendar has seven visible 44px day targets at '+width);
    check(await p.evaluate(()=>!!document.activeElement.closest('.period-calendar')),'service calendar takes keyboard focus at '+width);
    await p.keyboard.press('Escape');await p.locator('.period-calendar[role="dialog"]').waitFor({state:'hidden'});
    check(await p.evaluate(id=>document.activeElement.id===id,prefix+'-calendar'),'Escape closes service calendar and restores focus at '+width);
    if(prefix!== 'invoice-period'){await p.keyboard.press('Escape');await p.locator('[data-mobile-dialog]').waitFor({state:'hidden'});}
   }
   await p.locator('#save-invoice').scrollIntoViewIfNeeded();const save=await p.locator('#save-invoice').boundingBox(),nav=await p.locator('.bottom-nav').boundingBox();check(save.height>=44&&save.y+save.height<=nav.y+1,'sticky save stays above phone navigation at '+width);
  }
  await commit('#save-invoice');await p.locator('#invoice-detail-total:visible').waitFor();
  const invoiceId=await read('s.state.value.invoices.at(-1).id');
  check(await read('s.state.value.invoices.at(-1).billIds.length')===3,'one saved invoice retains three ordered child charges');
  check(await read('s.state.value.bills.find(b=>b.id==='+JSON.stringify(fixedId)+').participantIds.join(",")')==='A,C','per-charge participant override is saved by identity');
  check(await read('s.state.value.bills.find(b=>b.id==='+JSON.stringify(fixedId)+').end')==='2028-02-29','inclusive leap-day service period is retained');
  check((await p.locator('#finalize-invoice:visible').innerText()).includes('1 ready charge'),'fixed charge is ready while attendance-dependent charges remain incomplete');
  await p.locator('#invoice-month-editor > summary:visible').click();await p.locator('#invoice-detail-month .month-button').click();await p.locator('#invoice-detail-month-dialog .p-monthpicker-month').filter({hasText:/^Nov/}).click();await commit('#save-invoice-month');
  check((await read('s.state.value.bills.filter(b=>'+JSON.stringify(billIds)+'.includes(b.id)).map(b=>b.billingMonth)')).every(month=>month===currentMonth.slice(0,4)+'-11'),'one month change updates every invoice child');
  await commit('#finalize-invoice');
  check(await p.locator('#invoice-month-editor:visible').count()===0,'any finalized charge locks the invoice month');
  check(await read('s.state.value.bills.filter(b=>'+JSON.stringify(billIds)+'.includes(b.id)&&b.status==="finalized").length')===1,'mixed-readiness finalize leaves incomplete charges in draft');
  check(await read('s.view.value.settlement.obligations.length')===0,'unpaid finalized fixed charge creates no debt');
  await go('/pages/balances/index');await p.locator('#provider-payment-open-'+invoiceId+':visible').click();await commit('#provider-payment-save-'+invoiceId);
  check(await read('s.state.value.billPayments.filter(p=>'+JSON.stringify(billIds)+'.includes(p.billId)).length')===1,'balances payment funds only the reviewed finalized child');
  for(const id of ['A','B','C','D']){
   if(id!=='A')await login(id);await go('/pages/attendance/index?billId='+waterId);if(['C','D'].includes(id))await p.setViewportSize({width:390,height:844});
   check(await p.locator('.bill-choice:visible').count()===2,'attendance groups matching water and gas for '+id+' and excludes fixed charge');
   await p.locator(id==='D'?'#attendance-no-days':'#attendance-every-day').click();
   if(id==='C'){
    await p.locator('#attendance-choose-dates').click();await p.getByText('Select absent dates',{exact:true}).click();
    await p.locator('.p-datepicker-calendar:visible td:not(.p-datepicker-other-month)>span').filter({hasText:/^28$/}).click();
   }
   await commit('[id^="save-attendance-"]');
  }
  check(await read('s.state.value.bills.find(b=>b.id==='+JSON.stringify(waterId)+').attendanceEntries.D.status')==='submitted','No days submits zero rather than leaving attendance missing');
  check(await read('JSON.stringify(s.state.value.bills.find(b=>b.id==='+JSON.stringify(waterId)+').attendanceEntries.C)===JSON.stringify(s.state.value.bills.find(b=>b.id==='+JSON.stringify(gasId)+').attendanceEntries.C)'),'one attendance save writes equivalent separate canonical records');
  await login('B');await go('/pages/invoice-detail/index?invoiceId='+invoiceId);await commit('#finalize-invoice');
  const snapshot=await read('JSON.stringify(s.state.value.bills.filter(b=>'+JSON.stringify(billIds)+'.includes(b.id)).map(b=>b.snapshot))');
  await p.locator('#provider-payment-open-'+invoiceId+':visible').click();check((await p.locator('.payment-heading h3').innerText()).includes('remaining'),'mixed funding is labelled as remaining charges');await commit('#provider-payment-save-'+invoiceId);
  check(await read('JSON.stringify(s.state.value.bills.filter(b=>'+JSON.stringify(billIds)+'.includes(b.id)).map(b=>b.snapshot))')===snapshot,'later grouped payment preserves every charge snapshot');
  check(await read('s.state.value.billPayments.find(p=>p.billId==='+JSON.stringify(fixedId)+').payerId')==='A'&&await read('s.state.value.billPayments.find(p=>p.billId==='+JSON.stringify(waterId)+').payerId')==='B','mixed provider payments preserve the original payer');
  await login('C');await go('/pages/balances/index');check(await p.locator('#record-transfer-to-A:visible').count()===1&&await p.locator('#record-transfer-to-B:visible').count()===1,'obligations stay grouped by actual recipient without netting');
  await p.locator('#record-transfer-to-B:visible').click();check((await p.locator('#reimbursement-total').innerText()).includes('$4.50'),'transfer pre-fills exact outstanding allocations');
  check(await p.locator('#reimbursement-amount').count()===0,'transfer needs no duplicate total input');await p.locator('.allocation-list > summary:visible').click();await p.locator('#allocation-'+waterId+' input').fill('1.00');await p.locator('#allocation-'+gasId+' input').fill('0.50');await commit('#submit-reimbursement');
  const transferId=await read('s.state.value.reimbursements.at(-1).id');check(await read('s.view.value.settlement.members.find(m=>m.id==="C").owesCents')===995,'pending partial reimbursement does not reduce debt');
  await p.locator('#record-transfer-to-B:visible').click();check((await p.locator('#reimbursement-form').innerText()).includes('$1.50 is already pending'),'another transfer displays the existing pending amount');
  await login('A');await go('/pages/balances/index');check(await p.locator('#confirm-'+transferId+':visible').count()===0,'co-owner cannot confirm another recipient’s receipt');
  await login('B');await go('/pages/balances/index');await commit('#confirm-'+transferId);await login('C');await go('/pages/balances/index');check(await read('s.view.value.settlement.members.find(m=>m.id==="C").owesCents')===845,'recipient confirmation reduces only the allocated partial amount');
  await p.reload();await p.locator('#login-submit').waitFor();await login('C');check(await read('s.state.value.invoices.some(i=>i.id==='+JSON.stringify(invoiceId)+')'),'saved invoice grouping survives refresh and login');
  await go('/pages/bill-detail/index?billId='+fixedId);check(await p.locator('#charge-'+fixedId+':visible').count()===1,'existing child bill links resolve to its grouped invoice');
  for(const width of [1440,390,320]){await p.setViewportSize({width,height:900});check(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'invoice details have no document overflow at '+width);check(await p.locator('.charge-shares:visible').count()===3,'resident sees every child charge breakdown at '+width);}
  check(errors.length===0,'no uncaught browser errors');return{passed:checks.length,checks};
 }finally{await context.close();}
}
