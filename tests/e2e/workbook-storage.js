// Private-source persistence verification. Every database belongs to a disposable
// browser context. Source names, values and record bodies never leave this journey.
async page => {
  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 1000 } });
  const p = await context.newPage(), checks = [], errors = [];
  p.on('pageerror', error => errors.push(error.message));
  const run = body => p.evaluate(async body => {
    const resource = suffix => performance.getEntriesByType('resource').filter(r => r.name.split('?')[0].endsWith(suffix)).at(-1)?.name;
    const s = await import(resource('/src/household-preview-store.js') || '/src/household-preview-store.js');
    const labels = [], assert = (condition, label) => { if (!condition) throw Error(label); labels.push(label); };
    const saved = databaseName => new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction('households', 'readonly'), get = tx.objectStore('households').get('current');
        get.onsuccess = () => resolve(get.result?.state); get.onerror = () => reject(get.error); tx.oncomplete = () => db.close();
      };
    });
    return Function('s', 'assert', 'saved', 'resource', 'return (async()=>{' + body + ';return true})()')(s, assert, saved, resource).then(() => labels);
  }, body);
  try {
    await p.goto('http://127.0.0.1:5173/?dataset=synthetic');
    await p.locator('#login-submit').waitFor();
    checks.push(...await run(`
      assert(await s.initializePreview() && s.login('a@example.test','demo-only'), 'Explicit synthetic developer dataset opens');
      assert(await s.act('editBill',{billId:'water',patch:{amount:'123.45'}}), 'Existing synthetic work is saved');
      const response=await fetch('/__local/household-history',{headers:{'X-Local-Verification':'1'}});
      assert(response.ok, 'Private verified source is available');
      const source=await response.json();
      const {createWorkbookHousehold}=await import(resource('/packages/application/workbook-history.js'));
      const {execute}=await import(resource('/packages/application/household.js'));
      const {createPreviewRepository}=await import('/src/preview-repository.js');
      const repository=createPreviewRepository({databaseName:'coliving-workbook-household',initialState:()=>createWorkbookHousehold(source.profile)});
      let old=await repository.load();
      old=await repository.commit(old.primaryOwnerId,{householdId:old.id,expectedRevision:old.revision,commandId:'qa-existing-real-bill',type:'addBill',bill:{id:'qa-existing-real-bill',category:'internet',billingMonth:'2026-09',amount:'17.25',taxBasis:'inclusive',start:'2026-09-01',end:'2026-09-30',participantIds:old.residents.map(r=>r.id),paid:false}});
      await repository.close();
      old.schemaVersion=4;
      for(const field of ['importedPeriods','importedClaims','importedProviderPayments','historicalReconciliations','importedSourceFingerprint']) delete old[field];
      const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('coliving-workbook-household',1);r.onsuccess=()=>resolve(r.result);r.onerror=reject});
      await new Promise((resolve,reject)=>{const tx=db.transaction('households','readwrite'),store=tx.objectStore('households'),r=store.get('current');r.onsuccess=()=>store.put({...r.result,state:old},'current');tx.oncomplete=resolve;tx.onabort=reject});db.close();
      assert(await s.switchDataset('workbook'), 'Existing real dataset migrates and imports atomically');
      assert(s.actor.value===null && s.state.value.schemaVersion===5, 'Migration selects real dataset and signs out');
      assert(s.state.value.importedPeriods.length===19 && s.state.value.importedPeriods.reduce((n,p)=>n+Object.keys(p.current.bills).length,0)===95, 'All nineteen periods and ninety-five category records are saved');
      assert(s.state.value.bills.length===1 && s.state.value.bills[0].id==='qa-existing-real-bill' && s.state.value.bills[0].amount==='17.25', 'Import preserves existing ordinary operational bill');
      assert(s.state.value.appliedCommands.some(c=>c.id==='qa-existing-real-bill'||c.commandId==='qa-existing-real-bill'), 'Import preserves existing command receipts');
      assert(s.state.value.importedClaims.length===0 && s.state.value.importedProviderPayments.length===0 && s.state.value.historicalReconciliations.length===0, 'Import invents no finalized claim, payer or transfer');
      assert(s.namedAccounts.value.length===4 && s.state.value.members.filter(m=>m.role==='owner').length===1, 'Only four current accounts and one initial owner exist');
      assert(!s.login('a@example.test','demo-only'), 'Synthetic credentials cannot enter real household');
      const owner=s.namedAccounts.value.find(a=>a.id===s.state.value.primaryOwnerId);
      assert(s.login(owner.email,'demo-only'), 'Configured primary owner signs in');
      const before=s.state.value.revision;
      assert(await s.reloadSaved() && s.state.value.revision===before && s.state.value.importedPeriods.length===19, 'Matching source reload deduplicates without a financial revision');
      assert((await saved('coliving-monthly-preview')).bills[0].amount==='123.45', 'Real initialization preserves synthetic saved work');
      const real=await saved('coliving-workbook-household');
      assert(real.importedPeriods.length===19 && !('profile' in real) && !('periods' in real), 'Saved envelope contains normalized imports rather than raw loader response');
      const first=s.state.value.importedPeriods[0], original=IDBObjectStore.prototype.put, beforeState=JSON.stringify(s.state.value);
      let result;const fields={periodId:first.id,category:'electricity',patch:{amount:String(Number(first.current.bills.electricity.amount)+1)},reason:'Isolated storage verification',commandId:'qa-imported-edit'};const reviewedRevision=s.state.value.revision;
      try{IDBObjectStore.prototype.put=function(){throw new DOMException('Simulated quota failure','QuotaExceededError')};result=await s.act('updateImportedCharge',fields,reviewedRevision);}
      finally{IDBObjectStore.prototype.put=original}
      assert(result===false && JSON.stringify(s.state.value)===beforeState && s.notice.value==='', 'Quota failure adopts no imported edit and reports no success');
      assert(JSON.stringify(await saved('coliving-workbook-household'))===beforeState, 'Failed imported write leaves the whole saved household unchanged');
      assert(await s.act('updateImportedCharge',fields,reviewedRevision),'Unchanged imported command succeeds after storage recovers');
      const afterRetry=JSON.stringify(s.state.value);assert(await s.act('updateImportedCharge',fields,reviewedRevision)&&JSON.stringify(s.state.value)===afterRetry,'Repeated imported submission preserves revision and single history record');
      assert(await s.act('updateImportedCharge',{...fields,commandId:'qa-stale-edit',patch:{amount:'1.00'}},reviewedRevision)===false&&JSON.stringify(s.state.value)===afterRetry,'Stale imported edit cannot overwrite the successful retry');
    `));
    await p.route('**/__local/household-history', route => route.fulfill({status:503,contentType:'application/json',body:'{}'}));
    checks.push(...await run(`
      assert(await s.reloadSaved() && s.ready.value, 'Saved imported household remains usable when source is unavailable');
      assert(s.state.value.importedPeriods.length===19 && Boolean(s.sourceWarning.value||s.sourceError.value), 'Offline source warning retains all saved imported periods');
      assert(await s.act('editBill',{billId:'qa-existing-real-bill',patch:{amount:'18.25'}}), 'Explicit ordinary edit can save against loaded offline household');
      const period=s.state.value.importedPeriods[0];assert(await s.act('updateImportedCharge',{periodId:period.id,category:'electricity',patch:{amount:String(Number(period.current.bills.electricity.amount)+2)},reason:'Isolated retained correction'}),'Imported correction also saves while verified source is unavailable');
    `));
    await p.reload();await p.locator('#login-submit').waitFor();
    checks.push(...await run(`
      assert(s.ready.value && s.actor.value===null && s.state.value.importedPeriods.length===19, 'Offline refresh restores saved imports without restoring login');
      assert(s.namedAccounts.value.length===4 && s.state.value.bills[0].amount==='18.25', 'Saved identity and ordinary edits survive offline refresh');
      const owner=s.namedAccounts.value.find(a=>a.id===s.state.value.primaryOwnerId);assert(s.login(owner.email,'demo-only'),'Saved real account works while source is unavailable');
    `));
    await p.unroute('**/__local/household-history');
    const changedSource=await p.evaluate(async()=>{
      const data=await (await fetch('/__local/household-history',{headers:{'X-Local-Verification':'1'}})).json();
      const url=performance.getEntriesByType('resource').filter(r=>r.name.split('?')[0].endsWith('/packages/application/imported-history.js')).at(-1).name;
      const {importedFingerprint}=await import(url), source=data.periods[0].importSource;
      source.bills.electricity.amount=String(Number(source.bills.electricity.amount)+1);
      const {fingerprint,...body}=source;source.fingerprint=importedFingerprint(body);return data;
    });
    await p.route('**/__local/household-history',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(changedSource)}));
    checks.push(...await run(`
      const before=JSON.stringify(s.state.value.importedPeriods[0].current);
      assert(await s.reloadSaved(), 'Changed verified source loads for explicit review');
      assert(Boolean(s.state.value.importedPeriods[0].pendingSource) && JSON.stringify(s.state.value.importedPeriods[0].current)===before, 'Source changes never overwrite prepared saved inputs automatically');
      assert(await s.act('acceptImportedSourceUpdate',{periodId:s.state.value.importedPeriods[0].id,keepEdits:true,reason:'Isolated explicit source review'}), 'Owner explicitly reviews a pending source with retained local input');
      assert(!s.state.value.importedPeriods[0].pendingSource && JSON.stringify(s.state.value.importedPeriods[0].current)===before, 'Retain-input choice keeps existing calculation inputs');
      const revision=s.state.value.revision;
      assert(await s.reloadSaved() && s.state.value.revision===revision, 'Accepted source is not imported again on retry');
    `));
    await p.unroute('**/__local/household-history');
    checks.push(...await run(`
      assert(await s.reloadSaved(), 'Verified source reconnects without losing saved operations');
      const before=s.state.value.revision;
      assert(await s.reset(),'Explicit real dataset reset succeeds');
      assert(s.actor.value===null && s.state.value.revision>before && s.state.value.bills.length===0 && s.state.value.importedPeriods.length===19, 'Reset reimports all periods and clears only real operational changes');
      assert((await saved('coliving-monthly-preview')).bills[0].amount==='123.45','Reset preserves synthetic saved work');
    `));
    const emptyContext=await page.context().browser().newContext();
    try{
      const empty=await emptyContext.newPage();await empty.route('**/__local/household-history',route=>route.fulfill({status:503,contentType:'application/json',body:'{}'}));
      await empty.goto('http://127.0.0.1:5173/');await empty.locator('#retry-household').waitFor();
      const missing=await empty.evaluate(async()=>{const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1).name;const s=await import(url);return !s.ready.value&&s.namedAccounts.value.length===0&&s.state.value.bills.length===0});
      if(!missing)throw Error('Fresh unavailable source must not create fictional records');checks.push('Fresh unavailable source shows retry without sample accounts or bills');
      await empty.unroute('**/__local/household-history');
      await empty.evaluate(()=>{window.__originalImportPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(){throw new DOMException('Isolated import quota failure','QuotaExceededError')}});
      await empty.locator('#retry-household').click();await empty.locator('#retry-household').waitFor();
      const failed=await empty.evaluate(async()=>{const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1).name;const s=await import(url);await s.initializePreview();const saved=await new Promise((resolve,reject)=>{const r=indexedDB.open('coliving-workbook-household',1);r.onsuccess=()=>{const db=r.result,get=db.transaction('households').objectStore('households').get('current');get.onsuccess=()=>{resolve(get.result);db.close()};get.onerror=reject};r.onerror=reject});return !s.ready.value&&!saved});
      if(!failed)throw Error('Failed fresh import must remain atomic');checks.push('Fresh import quota failure saves neither household nor partial periods');
      await empty.evaluate(()=>{IDBObjectStore.prototype.put=window.__originalImportPut;delete window.__originalImportPut});await empty.locator('#retry-household').click();await empty.locator('#login-submit').waitFor();
      const recovered=await empty.evaluate(async()=>{const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1).name;const s=await import(url);return s.ready.value&&s.state.value.importedPeriods.length===19});
      if(!recovered)throw Error('Explicit import retry failed');checks.push('Retry after source and storage recovery imports all periods once');
    }finally{await emptyContext.close()}
    if(errors.length)throw Error('Browser runtime errors during imported persistence verification');
    checks.push('No uncaught runtime errors during imported persistence verification');
    return {passed:checks.length,checks};
  } finally {await context.close()}
}
