// Focused allocation review and correction coverage in an isolated synthetic dataset.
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
 const p=await context.newPage(),checks=[],errors=[];p.on('pageerror',e=>errors.push(e.message));
 const check=(ok,label)=>{if(!ok)throw Error(label);checks.push(label);};
 const read=expression=>p.evaluate(async expression=>{const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1)?.name;const s=await import(url||'/src/household-preview-store.js');return Function('s','return ('+expression+')')(s);},expression);
 const go=async url=>{await p.evaluate(url=>new Promise((resolve,reject)=>uni.reLaunch({url,success:resolve,fail:reject})),url);await p.locator('.main-content:visible').waitFor();};
 const commit=async selector=>{const before=await read('s.state.value.revision');await p.locator(selector+':visible').click();await waitForState(p, before=>{ const s=window.__billingQaStore;if(s.error.value)throw Error(s.error.value);return !s.saving.value&&s.state.value.revision>before;},before);};
 try{
  await p.goto('http://127.0.0.1:5173/?dataset=synthetic');await p.locator('#login-email input').fill('b@example.test');await p.locator('#login-password input').fill('demo-only');await p.locator('#login-submit').click();await p.locator('.main-content:visible').waitFor();
  // Synthetic setup only; the changes under review below use visible UI actions.
  await p.evaluate(async()=>{
   const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1)?.name;const s=await import(url||'/src/household-preview-store.js');
   if(!await s.act('setPolicy',{category:'refuse',method:'equal-rooms',roomSplits:{}}))throw Error(s.error.value);
   if(!await s.act('createInvoice',{invoice:{id:'review-invoice',billingMonth:'2026-10',paid:true,paidOn:'2026-10-15',bills:[
    {id:'room-charge',category:'refuse',amount:'30.00',start:'2026-10-01',end:'2026-10-31',participantIds:['A','B','C','D']},
    {id:'fixed-charge',category:'internet',amount:'20.00',start:'2026-10-01',end:'2026-10-31',participantIds:['A','B','C','D']}
   ]}}))throw Error(s.error.value);
  });
  await go('/pages/invoice-detail/index?invoiceId=review-invoice');
  check(await p.locator('#room-shares-room-charge:visible').count()===1,'room-based charge visibly requires named weights');
  check(await p.locator('#attendance-room-charge:visible').count()===0,'fixed room charge never requests attendance');
  await p.getByRole('button',{name:'Use equal shares',exact:true}).click();
  check(await read('Object.keys(s.state.value.policies.refuse.roomSplits).length')===0,'equal-share shortcut does not silently save policy');
  await commit('#save-room-shares-room-charge');
  check(await read('s.state.value.policies.refuse.roomSplits.shared.A===1&&s.state.value.policies.refuse.roomSplits.shared.B===1'),'explicit save stores weights by resident identity');
  check((await p.locator('#finalize-invoice:visible').innerText()).includes('2 ready'),'named weights make both fixed charges ready without attendance');
  await p.locator('#edit-bill-room-charge>summary:visible').click();
  const beforeInvalidDate=await read('s.state.value.revision'),endDate=p.locator('#edit-period-room-charge-end input');
  await endDate.fill('2101-01-01');await endDate.blur();await p.locator('#edit-period-room-charge-end-error').waitFor();
  await p.locator('#save-bill-room-charge').click();
  check(await read('s.state.value.revision')===beforeInvalidDate,'out-of-bounds draft-charge date cannot be saved');
  check(await endDate.evaluate(n=>n===document.activeElement)&&await endDate.getAttribute('aria-invalid')==='true','invalid charge end date receives focus and retains its accessible error');
  await endDate.fill('2026-10-31');await endDate.blur();await p.locator('#edit-period-room-charge-end-error').waitFor({state:'hidden'});
  await p.locator('#house-amount-room-charge input').fill('36.00');
  check(await p.locator('#finalize-invoice').getAttribute('aria-disabled')==='true','retained amount edit blocks invoice finalization');
  await go('/pages/index/index');check(await p.locator('#finalize-month-ready').getAttribute('aria-disabled')==='true','retained amount edit also blocks monthly finalization');
  await go('/pages/invoice-detail/index?invoiceId=review-invoice');await p.locator('#edit-bill-room-charge>summary:visible').click();await commit('#save-bill-room-charge');
  check(await p.locator('#funding-room-charge:visible').count()===1,'paid draft amount edit exposes payment mismatch');
  check(await read('s.state.value.bills.find(b=>b.id==="room-charge").payerId')==='B','charge edit preserves recorded payer');
  await p.locator('#funded-room-charge input').fill('36.00');
  check(await p.locator('#correct-payment-room-charge').getAttribute('aria-disabled')==='true','payment correction requires a reason');
  await p.locator('#payment-reason-room-charge input').fill('Corrected provider receipt total');
  const correctionDate=p.locator('#correct-paid-room-charge input'),originalPaymentDate=await correctionDate.inputValue();
  await correctionDate.fill('2101-01-01');await correctionDate.blur();
  check(await p.locator('#correct-payment-room-charge').getAttribute('disabled')!==null,'provider payment correction also rejects dates outside picker bounds');
  await correctionDate.fill(originalPaymentDate);await correctionDate.blur();await p.locator('#correct-paid-room-charge-error').waitFor({state:'hidden'});
  await commit('#correct-payment-room-charge');
  check(await read('s.state.value.billPayments.find(p=>p.billId==="room-charge").history.length')===1,'payment correction retains ledger history');
  await p.locator('#invoice-month-editor>summary:visible').click();await p.locator('#invoice-detail-month .month-button').click();await p.locator('#invoice-detail-month-dialog .p-monthpicker-month').filter({hasText:/^Nov/}).click();
  check(await p.locator('#finalize-invoice').getAttribute('aria-disabled')==='true','unsaved invoice month blocks finalization');
  await go('/pages/index/index');check(await p.locator('#finalize-month-ready').getAttribute('aria-disabled')==='true','unsaved invoice month also blocks monthly finalization');
  await go('/pages/invoice-detail/index?invoiceId=review-invoice');await p.locator('#invoice-month-editor>summary:visible').click();check((await p.locator('#invoice-detail-month .month-button').innerText()).includes('November'),'unsaved invoice month survives navigation');
  if(await p.getByRole('button',{name:'Review the current invoice',exact:true}).count())await p.getByRole('button',{name:'Review the current invoice',exact:true}).click();
  check((await p.locator('#invoice-detail-month .month-button').innerText()).includes('November'),'explicit revision review preserves selected invoice month');
  await commit('#save-invoice-month');await go('/pages/index/index');
  if(await p.locator('#monthly-review-latest:visible').count())await p.locator('#monthly-review-latest').click();
  await commit('#finalize-month-ready');
  check(await read('s.state.value.bills.filter(b=>["room-charge","fixed-charge"].includes(b.id)).every(b=>b.status==="finalized")'),'monthly action finalizes exact reviewed ready charges together');
  check(await read('s.state.value.bills.filter(b=>["room-charge","fixed-charge"].includes(b.id)).every(b=>Object.values(b.snapshot.calculation.shares).reduce((a,b)=>a+b,0)===b.snapshot.calculation.amountCents)'),'finalized member totals reconcile exactly');
  check(errors.length===0,'no runtime errors in room setup and correction review');
  return{passed:checks.length,checks};
 }finally{await context.close();}
}
