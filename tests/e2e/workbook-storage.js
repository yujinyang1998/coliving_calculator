// Playwright MCP local verification. Every write is confined to a fresh browser
// context. Private source values never appear in the returned test evidence.
async (page) => {
  const context = await page.context().browser().newContext();
  const p = await context.newPage(), checks = [], errors = [];
  p.on('pageerror', error => errors.push(error.message));
  const run = body => p.evaluate(async body => {
    const url = performance.getEntriesByType('resource').filter(item => /\/src\/household-preview-store\.js(?:\?|$)/.test(item.name)).at(-1)?.name;
    const s = await import(url || '/src/household-preview-store.js');
    const checks = [], assert = (condition, label) => { if (!condition) throw Error(label); checks.push(label); };
    const saved = databaseName => new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction('households', 'readonly'), get = tx.objectStore('households').get('current');
        get.onsuccess = () => resolve(get.result.state); get.onerror = () => reject(get.error); tx.oncomplete = () => db.close();
      };
    });
    return Function('s', 'assert', 'saved', 'checks', 'return (async () => {' + body + '; return checks; })()')(s, assert, saved, checks);
  }, body);
  try {
    await p.goto('http://127.0.0.1:5173/?dataset=synthetic');
    await p.locator('#login-submit').waitFor();
    checks.push(...await run(`
      assert(await s.initializePreview(), 'synthetic dataset loads explicitly');
      assert(s.login('a@example.test', 'demo-only'), 'synthetic owner signs in');
      assert(await s.act('editBill', {billId:'water',patch:{amount:'123.45'}}), 'synthetic saved work is prepared');
      const previousRevision = s.state.value.revision;
      assert(await s.switchDataset('workbook'), 'workbook dataset loads separately');
      assert(s.actor.value===null && s.datasetMode.value==='workbook', 'dataset switch signs out and selects workbook');
      const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Singapore',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      assert(s.historyMode.value==='history' && s.selectedMonth.value===today.slice(0,7), 'workbook history and current operational month are independent');
      assert(s.state.value.bills.length===0 && s.state.value.billPayments.length===0 && s.state.value.reimbursements.length===0, 'history creates no operational bills or debts');
      assert(s.namedAccounts.value.length===4 && !s.namedAccounts.value.some(account=>['A','B','C','D'].includes(account.id)), 'workbook account list contains only current real identities');
      assert(s.state.value.members.filter(member=>member.role==='owner').length===1, 'workbook starts with one owner');
      assert(!s.login('a@example.test','demo-only'), 'synthetic credentials cannot enter workbook household');
      const owner=s.namedAccounts.value.find(account=>account.id===s.state.value.primaryOwnerId);
      assert(owner.role==='primary owner' && s.login(owner.email,'demo-only'), 'workbook owner role derives from saved household');
      assert(s.historicalView.value.periods.length===19 && s.selectedHistoryPeriodId.value===s.historicalView.value.periods[0].id, 'all nineteen periods load with earliest selected');
      const old=await saved('coliving-monthly-preview');
      assert(old.revision===previousRevision && old.bills[0].amount==='123.45', 'initializing workbook preserves synthetic saved work');
      assert(await s.act('addBill',{bill:{id:'qa-workbook-bill',category:'internet',billingMonth:'2025-01',amount:'17.25',taxBasis:'inclusive',start:'2025-01-14',end:'2025-02-03',participantIds:s.state.value.residents.map(person=>person.id),paid:false}}), 'new operational bill saves in real household');
      const real=await saved('coliving-workbook-household');
      assert(real.bills.length===1 && real.bills[0].id==='qa-workbook-bill', 'real operational bill is in the separate database');
      assert(!('periods' in real) && !('sourceHash' in real) && !('profile' in real), 'historical source responses stay outside saved envelope');
      assert(real.householdName && Object.keys(real.roomNames).length===3, 'saved operational household retains room display names');
      const promoted=s.namedAccounts.value.find(account=>account.id!==s.state.value.primaryOwnerId);
      assert(await s.act('memberRole',{memberId:promoted.id,role:'owner'}) && s.namedAccounts.value.find(account=>account.id===promoted.id).role==='owner', 'account role labels update after an explicit owner change');
    `));
    await p.reload(); await p.locator('#login-submit').waitFor();
    checks.push(...await run(`
      assert(s.datasetMode.value==='workbook' && s.actor.value===null, 'refresh retains dataset choice without restoring login');
      assert(s.state.value.bills.some(bill=>bill.id==='qa-workbook-bill'), 'refresh restores saved real operational bill');
      assert(s.namedAccounts.value.some(account=>account.role==='owner' && account.id!==s.state.value.primaryOwnerId), 'source refresh preserves saved owner role changes');
      const owner=s.namedAccounts.value.find(account=>account.id===s.state.value.primaryOwnerId);
      assert(s.login(owner.email,'demo-only'), 'real household login works after refresh');
      const before=s.state.value.revision, original=IDBObjectStore.prototype.put;
      let result;
      try { IDBObjectStore.prototype.put=function(){throw new DOMException('Simulated quota failure','QuotaExceededError')}; result=await s.act('editBill',{billId:'qa-workbook-bill',patch:{amount:'19.25'}}); }
      finally { IDBObjectStore.prototype.put=original; }
      assert(result===false && s.state.value.revision===before && s.notice.value==='', 'real storage failure reports no success or unsaved state');
      assert((await saved('coliving-workbook-household')).bills[0].amount==='17.25', 'failed real save leaves previous browser data intact');
    `));
    await p.route('**/__local/household-history', route => route.fulfill({ status: 409, contentType: 'application/json', body: '{}' }));
    checks.push(...await run(`
      assert(await s.reloadSaved()===false && !s.ready.value && /stale/i.test(s.sourceError.value), 'stale source disables writes with an actionable error');
      assert(s.datasetMode.value==='workbook' && s.historicalView.value===null, 'stale history never substitutes synthetic source');
      assert((await saved('coliving-workbook-household')).bills[0].amount==='17.25', 'source failure preserves real saved operations');
    `));
    await p.unroute('**/__local/household-history');
    checks.push(...await run(`
      assert(await s.initializePreview() && !s.sourceError.value, 'source reload recovers when verified extracts return');
      const before=s.state.value.revision;
      assert(await s.reset(), 'real dataset reset succeeds');
      assert(s.actor.value===null && s.state.value.revision>before && s.state.value.bills.length===0, 'reset signs out and clears only operational real records');
      assert(s.state.value.members.filter(member=>member.role==='owner').length===1, 'reset restores source household ownership');
      assert((await saved('coliving-monthly-preview')).bills[0].amount==='123.45', 'real reset preserves synthetic saved work');
      const owner=s.namedAccounts.value.find(account=>account.id===s.state.value.primaryOwnerId);
      assert(s.login(owner.email,'demo-only') && s.historicalView.value.periods.length===19, 'real reset preserves workbook history');
      assert(await s.switchDataset('synthetic'), 'explicit switch returns to synthetic developer dataset');
      assert(s.state.value.bills[0].amount==='123.45' && s.historicalView.value===null, 'synthetic saved work restores without historical source');
    `));
    await p.route('**/__local/household-history', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
    await p.goto('http://127.0.0.1:5173/?dataset=workbook');
    await p.locator('#retry-household').waitFor();
    checks.push(...await run(`
      assert(!s.ready.value && /unavailable/i.test(s.sourceError.value), 'startup with unavailable extracts shows retry error');
      assert(s.namedAccounts.value.length===0 && s.state.value.bills.length===0, 'unavailable startup never exposes fictional accounts or bills');
      assert(await s.reset()===false, 'unavailable source cannot reset saved real data');
      assert((await saved('coliving-monthly-preview')).bills[0].amount==='123.45', 'unavailable source never changes synthetic dataset');
    `));
    if (errors.length) throw Error('Browser runtime errors occurred during isolated dataset verification.');
    checks.push('dataset verification completes without browser runtime errors');
    return checks;
  } finally { await context.close(); }
}
