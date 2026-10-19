// Current imported-workbook journey. All private expectations are loaded at
// runtime into this disposable context; returned evidence contains only labels.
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

  const context=await page.context().browser().newContext({viewport:{width:1440,height:1000}}), p=await context.newPage(), checks=[], errors=[];
  p.on('pageerror',error=>errors.push(error.message));
  let stage='initialization';
  const check=(condition,label)=>{if(!condition)throw Error(label);checks.push(label)};
  const run=body=>p.evaluate(async body=>{
    const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1)?.name;
    return Function('s','return (async()=>{'+body+'})()')(await import(url||'/src/household-preview-store.js'));
  },body);
  const read=expression=>run('return ('+expression+');');
  const go=async url=>{await p.evaluate(url=>new Promise((resolve,reject)=>uni.reLaunch({url,success:resolve,fail:reject})),url);await p.locator('.main-content:visible').waitFor()};
  const login=async account=>{
    await p.setViewportSize({width:1440,height:1000});if(await read('s.actor.value'))await p.locator('#logout:visible').click();
    await p.locator('#login-email input').fill(account.email);await p.locator('#login-password input').fill('demo-only');await p.locator('#login-submit').click();await p.locator('.main-content:visible').waitFor();
  };
  const commit=async selector=>{
    stage=selector;const revision=await read('s.state.value.revision');await p.locator(selector+':visible').click();
    await waitForState(p, revision=>{ const s=window.__billingQaStore;if(s.error.value)throw Error(s.error.value);return s.state.value.revision>revision&&!s.saving.value},revision);
  };
  const field=id=>p.locator('#'+id+':visible').locator('input,textarea').or(p.locator('input#'+id+':visible,textarea#'+id+':visible')).first();
  try{
    const response=await context.request.get('http://127.0.0.1:5173/__local/household-history',{headers:{'X-Local-Verification':'1'}});
    check(response.ok(),'Verified private source is available');const source=await response.json(), owner=source.profile.accounts.find(a=>a.id===source.profile.primaryOwnerId);
    const first=source.periods[0], former=first.roster.find(r=>!source.profile.accounts.some(a=>a.id===r.id)), resident=source.profile.accounts.find(a=>a.id!==owner.id&&first.roster.some(r=>r.id===a.id));
    await p.goto('http://127.0.0.1:5173/');
    await p.locator('#login-submit').waitFor();
    check(await read('s.datasetMode.value')==='workbook','Ordinary application opens the real household without a dataset query');
    const choices=await p.locator('.account-choice').allTextContents();
    check(source.profile.accounts.every(a=>choices.some(t=>t.includes(a.name)))&&!choices.some(t=>former&&t.includes(former.name)),'Login choices use current household names without a former resident account');
    await login(owner);await p.locator('#billing-period-picker:visible').waitFor();
    check(await read('s.view.value.isPrimaryOwner && s.state.value.members.filter(m=>m.role==="owner").length===1'),'Configured identity is sole initial primary owner');
    check(await read('s.state.value.importedPeriods.length===19 && s.state.value.importedPeriods.reduce((n,p)=>n+Object.keys(p.current.bills).length,0)===95'),'Normal household has nineteen saved periods and ninety-five categories');
    check(await read('s.state.value.bills.length===0 && s.state.value.importedClaims.length===0 && s.state.value.importedProviderPayments.length===0 && s.state.value.historicalReconciliations.length===0'),'Initial import contains no sample bills, fabricated claims or payments');
    check(await p.locator('#billing-period-picker:visible').inputValue()===first.id&&first.periodStart==='2025-01-14','Initial selected period begins on 14 January 2025');
    check(await p.locator('#show-history:visible,#show-new-bills:visible').count()===0,'Normal navigation has no global History or New bills switch');
    check(await p.locator('#billing-period-picker:visible option[value^="history-"]').count()===19,'All nineteen statement periods are directly selectable');
    for(const period of source.periods){
      await p.locator('#billing-period-picker:visible').selectOption(period.id);
      check((await p.locator('#history-period-label:visible').innerText()).includes(period.periodLabel),'Statement dates match source period '+period.sheet);
      check((await p.locator('#history-total:visible').innerText()).includes(period.totalDisplay),'Corrected household control total matches source period '+period.sheet);
      for(const bill of period.bills){const text=await p.locator('#history-bill-'+bill.category+':visible').innerText();check(text.includes(bill.amountDisplay)&&text.includes(String(bill.amount))&&text.includes(String(bill.multiplier)),'Corrected amount and multiplier match period '+period.sheet+' '+bill.category)}
      const savedPeriod=await read('s.importedView.value.periods.find(p=>p.id==='+JSON.stringify(period.id)+')');
      check(savedPeriod.roster.every(person=>{const sourcePerson=period.roster.find(item=>item.id===person.id);return sourcePerson&&sourcePerson.name===person.name&&sourcePerson.roomId===person.roomId&&sourcePerson.days===person.days}),'Stable roster and all recorded counts match source period '+period.sheet);
      check(savedPeriod.rooms.every(room=>{const sourceRoom=period.rooms.find(item=>item.id===room.id);return sourceRoom&&JSON.stringify(room.categoryExact)===JSON.stringify(sourceRoom.categoryExact)&&room.totalExact===sourceRoom.totalExact}),'Exact category room allocations match source period '+period.sheet);
      check(JSON.stringify(savedPeriod.original)===JSON.stringify(period.original)&&JSON.stringify(savedPeriod.changes)===JSON.stringify(period.changes),'Original inputs and correction evidence preserved for period '+period.sheet);
      const text=await p.locator('#history-room-breakdown:visible').innerText();check(period.rooms.every(r=>text.includes(r.name)&&text.includes(r.totalDisplay))&&period.roster.every(r=>text.includes(r.name)),'Named combined room allocations match source period '+period.sheet);
    }
    await p.locator('#billing-period-picker:visible').selectOption(first.id);
    const originalMonth=await read('s.selectedMonth.value');
    await p.locator('#nav-bills:visible').click();check(await p.locator('#billing-period-picker:visible').inputValue()===first.id,'Period selection follows Home to Bills');
    await p.locator('#history-bill-water:visible').click();await p.locator('#history-back:visible').waitFor();
    check((await p.locator('#history-period-label:visible').innerText()).includes(first.periodLabel),'Imported category detail identifies its statement');
    await p.locator('#history-back:visible').click();check(await p.locator('#billing-period-picker:visible').inputValue()===first.id,'Imported detail Back preserves the selected period');
    await go('/pages/attendance/index');
    check(await p.locator('.attendance-record:visible').count()===first.roster.length,'Owner can inspect every recorded historical count');
    check(await p.locator('.p-datepicker:visible').count()===0,'Imported counts never fabricate attendance dates or a calendar');
    await p.setViewportSize({width:390,height:844});
    await p.locator('#imported-edit-'+resident.id+'-open:visible').click();
    await field('imported-edit-'+resident.id+'-reason').fill('Isolated count correction verification');
    const correctedDays=Math.max(0,first.roster.find(r=>r.id===resident.id).days-1);await field('imported-edit-'+resident.id+'-days').fill(String(correctedDays));await commit('#imported-edit-'+resident.id+'-save');
    check(await read('s.state.value.importedPeriods[0].current.counts['+JSON.stringify(resident.id)+']')===correctedDays,'Rapid recorded-count correction saves the visible new day count');
    check(await read('s.state.value.importedClaims.length===0'),'Correcting an imported count creates no finalized charge');
    await go('/pages/bills/index');await p.locator('#history-bill-water:visible').click();
    await p.locator('#imported-edit-water-open:visible').click();await p.locator('.provider-dates:visible > summary').click();
    const providerDateText=await p.locator('.provider-dates:visible').innerText();check(!/ongoing/i.test(providerDateText)&&((await field('imported-edit-water-start').inputValue())!==''||providerDateText.includes('Not recorded')),'Unknown provider dates are labelled not recorded instead of ongoing');
    await p.locator('.provider-dates:visible > summary').click();await field('imported-edit-water-amount').fill(String(Number(first.bills.find(b=>b.category==='water').amount)+1));
    await p.locator('#imported-edit-water-save:visible').click();
    check(await p.locator('#imported-edit-water-reason:visible').count()===1,'Imported money correction asks for a retained reason');
    await field('imported-edit-water-reason').fill('Isolated monetary correction verification');
    const correctedAmount=String(Number(first.bills.find(b=>b.category==='water').amount)+2);await field('imported-edit-water-amount').fill(correctedAmount);await commit('#imported-edit-water-save');
    check(await read('s.state.value.importedPeriods[0].current.bills.water.amount')===correctedAmount,'Rapid imported amount correction saves the visible new value');
    await p.locator('#history-back:visible').click();
    check(await read('s.selectedMonth.value')===originalMonth,'Historical navigation does not replace the new-bill billing month');

    const imported=await read('s.importedView.value.periods.find(p=>p.id===s.selectedHistoryPeriodId.value)');
    const invoice=imported.invoices.find(i=>i.categories.includes('water')), shared=imported.rooms.find(r=>r.residentIds.length>1);
    await p.setViewportSize({width:320,height:844});
    await p.locator('#imported-review-open-'+invoice.id+':visible').click();
    await field('imported-invoice-total-'+invoice.id).fill((invoice.amountCents/100).toFixed(2));
    await p.locator('#imported-equal-'+invoice.id+'-'+shared.id+':visible').click();
    await p.waitForFunction(id=>{const nodes=[...document.querySelectorAll('[id^="imported-weight-'+id+'-"] input,input[id^="imported-weight-'+id+'-"]')];return nodes.length>0&&nodes.every(node=>node.value==='1')},invoice.id);
    check((await p.locator('[id^="imported-weight-'+invoice.id+'-"]:visible input, input[id^="imported-weight-'+invoice.id+'-"]:visible').evaluateAll(nodes=>nodes.map(n=>n.value))).every(value=>value==='1'),'Equal shared-room weights require an explicit owner choice');
    check(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Imported invoice review fits 320px');
    await p.screenshot({path:'.private/verification/ui/imported-review-320.png',fullPage:true});
    await p.locator('#imported-review-save-'+invoice.id+':visible').scrollIntoViewIfNeeded();await p.screenshot({path:'.private/verification/ui/imported-review-viewport-320.png',fullPage:false});
    await commit('#imported-review-save-'+invoice.id);
    const calculation=await read('s.importedView.value.periods.find(p=>p.id==='+JSON.stringify(first.id)+').invoices.find(i=>i.id==='+JSON.stringify(invoice.id)+').calculation');
    check(calculation&&calculation.members.reduce((n,m)=>n+m.amountCents,0)===calculation.amountCents&&calculation.rooms.reduce((n,r)=>n+r.amountCents,0)===calculation.amountCents,'Reviewed imported member, room and provider cents reconcile exactly');
    if(await p.locator('#imported-finalization-review:visible').count())await p.locator('#imported-finalization-review:visible').click();
    await commit('#imported-finalize');
    const snapshot=await read('JSON.stringify(s.state.value.importedClaims.find(c=>c.id==='+JSON.stringify(invoice.id)+').snapshot)');
    check(await read('s.state.value.importedClaims.length===1 && s.view.value.importedSettlement.obligations.length===0'),'Finalization creates one immutable unfunded claim and no assumed debt');
    await go('/pages/attendance/index');
    check(await p.locator('#imported-edit-'+resident.id+'-open:visible').count()===0&&await read('s.importedView.value.periods.find(p=>p.id==='+JSON.stringify(first.id)+').attendanceLocked'),'Any finalized imported claim locks the period’s shared counts');
    await go('/pages/bills/index');
    await p.setViewportSize({width:390,height:844});
    await p.locator('#imported-payment-open-'+invoice.id+':visible').click();
    check(await p.locator('#imported-payment-payer-'+invoice.id+':visible').inputValue()===''&&await field('imported-payment-date-'+invoice.id).inputValue()==='','Historical payer and payment date begin blank');
    await p.locator('#imported-payment-payer-'+invoice.id+':visible').selectOption(former.id);
    await field('imported-payment-date-'+invoice.id).fill(first.periodEnd);
    await waitForState(p,({id,date,payer})=>{const form=window.__billingQaStore.editorDrafts.value['imported-payment:'+id];return form?.paidOn===date&&form?.payerId===payer},{id:invoice.id,date:first.periodEnd,payer:former.id});
    await p.screenshot({path:'.private/verification/ui/imported-payment-390.png',fullPage:true});
    await p.locator('#imported-payment-payer-'+invoice.id+':visible').selectOption('');await field('imported-payment-date-'+invoice.id).fill('');
    await waitForState(p,id=>{const form=window.__billingQaStore.editorDrafts.value['imported-payment:'+id];return form?.paidOn===''&&form?.payerId===''},invoice.id);
    await p.locator('#imported-payment-save-'+invoice.id+':visible').click();
    check(await read('s.state.value.importedProviderPayments.length===0'),'Historical payment cannot save with assumed payer or date');
    await p.locator('#imported-payment-payer-'+invoice.id+':visible').selectOption(former.id);
    await field('imported-payment-date-'+invoice.id).fill(first.periodEnd);
    check(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Imported actual-payer payment form fits 390px');
    await commit('#imported-payment-save-'+invoice.id);
    check(await read('s.state.value.importedProviderPayments[0].payerId')===former.id,'Actual selected former resident is payer rather than recording owner');
    check(await read('s.view.value.importedSettlement.obligations.every(o=>o.fromId!==o.toId)'),'Historical funding creates no self-debt');
    await go('/pages/balances/index');
    const obligation=await read('s.view.value.importedSettlement.obligations.find(o=>o.fromId==='+JSON.stringify(resident.id)+'&&o.billId==='+JSON.stringify(invoice.id)+')');
    check(obligation?.remainingCents>1,'Current resident has an exact outstanding imported obligation');
    await p.setViewportSize({width:320,height:844});
    await p.locator('#imported-reconcile-'+resident.id+'-'+former.id+':visible').click();
    check(await p.locator('#imported-transfer-from:visible').inputValue()===resident.id&&await p.locator('#imported-transfer-to:visible').inputValue()===former.id,'Direct balance action prefills actual sender and recipient');
    const partial=Math.floor(obligation.remainingCents/2);
    await field('imported-transfer-date').fill(first.periodEnd);await field('imported-allocation-'+invoice.id).fill((partial/100).toFixed(2));await field('imported-transfer-reason').fill('Isolated historical transfer evidence');
    check(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Imported partial-transfer form fits 320px');
    await p.waitForFunction(value=>document.querySelector('#imported-transfer-total')?.textContent.includes(value),(partial/100).toFixed(2));
    await p.screenshot({path:'.private/verification/ui/imported-transfer-320.png',fullPage:true});
    const beforeInvalid=await read('s.state.value.revision');
    await field('imported-transfer-date').fill(first.periodEnd);await field('imported-transfer-reason').fill('Isolated overpayment rejection');await field('imported-allocation-'+invoice.id).fill(((obligation.remainingCents+1)/100).toFixed(2));
    await p.locator('#imported-transfer-save:visible').click();
    check(await read('s.state.value.revision')===beforeInvalid&&await p.locator('#imported-transfer-amount .error:visible').count()===1,'Historical overpayment is rejected beside allocations without a saved revision');
    await field('imported-transfer-reason').fill('Isolated historical transfer evidence');await field('imported-allocation-'+invoice.id).fill((partial/100).toFixed(2));
    await commit('#imported-transfer-save');
    const transferId=await read('s.state.value.historicalReconciliations.at(-1).id');
    check((await p.locator('#imported-transfer-'+transferId+':visible').innerText()).includes('Owner reconciled'),'Historical transfer is distinguished from a recipient-confirmed receipt');
    check(await read('s.view.value.importedSettlement.obligations.find(o=>o.fromId==='+JSON.stringify(resident.id)+'&&o.billId==='+JSON.stringify(invoice.id)+').remainingCents')===obligation.remainingCents-partial,'Historical reconciliation settles only the explicit partial allocation');
    await login(resident);await go('/pages/attendance/index');
    check(await p.locator('.attendance-record:visible').count()===1&&await p.locator('.attendance-entry:visible').getAttribute('data-resident-id')===resident.id,'Resident sees only own recorded historical attendance');
    check(await p.locator('[id^="imported-edit-"]:visible').count()===0,'Resident cannot correct another person’s historical inputs');
    await go('/pages/bills/index');check(await p.locator('#history-source-details:visible').count()===0,'Resident cannot disclose private original inputs');
    const roomText=await p.locator('#history-room-breakdown:visible').innerText();check(first.roster.every(person=>roomText.includes(person.name)),'Resident retains everyone’s named room charge transparency');
    check(await read('s.importedView.value.periods.every(p=>p.roster.every(r=>r.id===s.actor.value||!("days" in r))&&!("original" in p)&&!("edits" in p))'),'Imported read projection excludes others’ counts and raw source/edit history');
    await go('/pages/balances/index');check(await p.locator('#imported-transfer-open:visible,[id^="imported-reconcile-"]:visible').count()===0,'Resident receives no owner-reconciliation actions');
    check(await run('const revision=s.state.value.revision;const ok=await s.act("correctImportedAttendance",{periodId:'+JSON.stringify(first.id)+',counts:{['+JSON.stringify(owner.id)+']:0},reason:"Unauthorized verification"});return ok===false&&s.state.value.revision===revision;'),'Resident command cannot alter another historical count');
    await p.reload();await p.locator('#login-submit').waitFor();check(await read('s.actor.value===null'),'Refresh does not restore simulated login');
    await login(owner);await go('/pages/balances/index');
    check(await read('s.state.value.historicalReconciliations.at(-1).status')==='reconciled','Explicit historical settlement survives refresh and login');
    await p.locator('#imported-transfer-'+transferId+' .reverse-form > summary:visible').click();
    await field('imported-transfer-reason-'+transferId).fill('Isolated historical reconciliation correction');await commit('#imported-transfer-reverse-'+transferId);
    check(await read('s.view.value.importedSettlement.obligations.find(o=>o.fromId==='+JSON.stringify(resident.id)+'&&o.billId==='+JSON.stringify(invoice.id)+').remainingCents')===obligation.remainingCents,'Reversing reconciliation restores the exact prior obligation');
    check(await read('s.state.value.historicalReconciliations.at(-1).history.length')===2,'Historical transfer correction retains both history entries');
    check(await read('JSON.stringify(s.state.value.importedClaims.find(c=>c.id==='+JSON.stringify(invoice.id)+').snapshot)')===snapshot,'Payment and reconciliation history do not mutate imported charge snapshots');
    await go('/pages/bills/index');await p.locator('#imported-invoice-'+invoice.id+' .payment-section details > summary:visible').click();
    await field('imported-payment-reason-'+invoice.id).fill('Isolated provider payment correction');await commit('#imported-payment-reverse-'+invoice.id);
    check(await read('s.view.value.importedSettlement.obligations.length===0 && s.state.value.importedProviderPayments[0].status==="reversed"'),'Provider reversal retains its history and removes only funding-based obligations');
    check(await read('JSON.stringify(s.state.value.importedClaims.find(c=>c.id==='+JSON.stringify(invoice.id)+').snapshot)')===snapshot,'Provider reversal leaves finalized claim unchanged');
    await go('/pages/bill-add/index');
    await p.locator('[id^="charge-category-"]:visible').selectOption({label:'Internet'});await p.locator('[id^="charge-amount-"]:visible input').fill('40.00');
    await field('invoice-period-start').fill('2026-10-01');await field('invoice-period-end').fill('2026-10-31');
    await commit('#save-invoice');const ordinaryId=await read('s.state.value.bills.at(-1).id');
    await commit('#finalize-invoice');
    check(await read('s.state.value.bills.at(-1).status')==='finalized','Ordinary new fixed-charge invoice still finalizes alongside imports');
    check(await read('s.state.value.importedPeriods.length===19 && s.state.value.importedClaims.length===1'),'New ordinary billing does not duplicate or replace imports');
    await go('/pages/bills/index');check(await p.locator('#show-history:visible,#show-new-bills:visible').count()===0,'Ordinary and imported bills remain accessible without legacy global modes');
    check(!errors.length,'No uncaught runtime errors in populated imported household');
    return {passed:checks.length,checks};
  }catch(error){throw Error(error.message+'\nStage: '+stage+'\nLast checks: '+checks.slice(-4).join('; ')+'\nErrors: '+(await p.locator('.error:visible').allTextContents()).join('; ')+'\nPayment diagnostic: '+JSON.stringify(await read('({revision:s.state.value.revision,saving:s.saving.value,payments:s.state.value.importedProviderPayments.length,forms:Object.entries(s.editorDrafts.value).filter(([key])=>key.startsWith("imported-payment:")).map(([key,f])=>({open:f.open,edited:f.edited,revision:f.reviewedRevision,payer:!!f.payerId,dateValid:/^\\d{4}-\\d{2}-\\d{2}$/.test(f.paidOn),errors:f.errors,error:f.error}))})')))}finally{await context.close()}
}
