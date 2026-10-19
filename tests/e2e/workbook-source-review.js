// Explicit source decisions after partial publication. Private source stays local;
// all writes are isolated and no source values are included in result labels.
async page=>{
  // Import before polling a synchronous predicate; asynchronous module-loading
  // predicates did not wait for actual model/transaction completion in this harness.
  const waitForState = async (tab, predicate, argument) => {
    await tab.evaluate(async () => {
      const url = performance.getEntriesByType('resource').filter(row => /\/src\/household-preview-store\.js(?:\?|$)/.test(row.name)).at(-1)?.name;
      window.__billingQaStore = await import(url || '/src/household-preview-store.js');
    });
    return tab.waitForFunction(predicate, argument);
  };

 const context=await page.context().browser().newContext({viewport:{width:390,height:844}}),p=await context.newPage(),checks=[];
 const check=(value,label)=>{if(!value)throw Error(label);checks.push(label)};
 const run=body=>p.evaluate(async body=>{const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1)?.name;return Function('s','return(async()=>{'+body+'})()')(await import(url||'/src/household-preview-store.js'))},body);
 try{
  await p.goto('http://127.0.0.1:5173/');await p.locator('#login-submit').waitFor();
  check(await run(`const account=s.namedAccounts.value.find(a=>a.id===s.state.value.primaryOwnerId);return s.login(account.email,'demo-only')`),'Saved primary owner enters isolated source-review household');
  await p.evaluate(()=>new Promise((resolve,reject)=>uni.reLaunch({url:'/pages/bills/index',success:resolve,fail:reject})));await p.locator('#billing-period-picker:visible').waitFor();
  const prepared=await run(`const period=s.importedView.value.periods[0],invoice=period.invoices.find(i=>i.categories.includes('internet'));const roomSplits=Object.fromEntries(period.rooms.filter(r=>r.residentIds.length>1).map(r=>[r.id,Object.fromEntries(r.residentIds.map(id=>[id,1]))]));
   if(!await s.act('reviewImportedInvoice',{periodId:period.id,invoiceId:invoice.id,categories:invoice.categories,amountCents:invoice.amountCents,roomSplits}))throw Error('Source-review fixture review failed');
   if(!await s.act('finalizeImportedInvoices',{targets:[{periodId:period.id,invoiceId:invoice.id}]}))throw Error('Source-review fixture finalization failed');
   return{periodId:period.id,invoiceId:invoice.id,snapshot:JSON.stringify(s.state.value.importedClaims[0].snapshot),current:JSON.stringify(s.state.value.importedPeriods[0].current)};`);
  const changed=await p.evaluate(async()=>{const data=await(await fetch('/__local/household-history',{headers:{'X-Local-Verification':'1'}})).json();const url=performance.getEntriesByType('resource').filter(r=>r.name.split('?')[0].endsWith('/packages/application/imported-history.js')).at(-1).name;const {importedFingerprint}=await import(url),source=data.periods[0].importSource;source.bills.electricity.amount=String(Number(source.bills.electricity.amount)+1);const {fingerprint,...body}=source;source.fingerprint=importedFingerprint(body);return data});
  await p.route('**/__local/household-history',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(changed)}));
  check(await run('return await s.reloadSaved()'),'Changed source refresh completes for partially finalized period');
  check(await run('return !!s.state.value.importedPeriods[0].pendingSource&&!s.importedView.value.periods[0].canAcceptSource'),'Partially finalized period requires source decision and cannot replace its locked baseline');
  await p.locator('#imported-source-review:visible > summary').click();
  check(await p.locator('#imported-source-save:visible').count()===0&&await p.locator('#imported-source-keep:visible').count()===1,'Locked source comparison offers keep-saved decision without a replace action');
  await p.locator('#imported-source-keep:visible').click();
  check(await p.locator('#imported-source-review .error:visible').count()===1,'Keeping saved source requires an explicit reason');
  await p.locator('#imported-source-reason textarea,textarea#imported-source-reason').fill('Isolated locked-source review decision');
  await p.locator('#imported-source-keep:visible').click();
  await waitForState(p, ()=>{ const s=window.__billingQaStore;return !s.saving.value&&!s.state.value.importedPeriods[0].pendingSource});
  check(await run('return JSON.stringify(s.state.value.importedClaims[0].snapshot)')===prepared.snapshot&&await run('return JSON.stringify(s.state.value.importedPeriods[0].current)')===prepared.current,'Keeping saved version preserves locked snapshot and every current input');
  check(await run(`const revision=s.state.value.revision;return await s.reloadSaved()&&s.state.value.revision===revision&&!s.state.value.importedPeriods[0].pendingSource`),'Acknowledged source does not reappear or advance revision on identical refresh');
  check(await run(`const period=s.importedView.value.periods[0],invoice=period.invoices.find(i=>i.categories.includes('electricity'));const roomSplits=Object.fromEntries(period.rooms.filter(r=>r.residentIds.length>1).map(r=>[r.id,Object.fromEntries(r.residentIds.map(id=>[id,1]))]));
   return await s.act('reviewImportedInvoice',{periodId:period.id,invoiceId:invoice.id,categories:invoice.categories,amountCents:invoice.amountCents,roomSplits})&&await s.act('finalizeImportedInvoices',{targets:[{periodId:period.id,invoiceId:invoice.id}]})&&s.state.value.importedClaims.length===2`),'Remaining draft invoice can be reviewed and finalized after source acknowledgement');
  check(await run('return JSON.stringify(s.state.value.importedClaims[0].snapshot)')===prepared.snapshot,'Later claim finalization leaves earlier snapshot byte-for-byte unchanged');
  return{passed:checks.length,checks};
 }finally{await context.close()}
}
