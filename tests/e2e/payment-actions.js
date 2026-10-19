// Targeted action review in an isolated synthetic browser context.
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

  const context = await page.context().browser().newContext({ viewport: { width: 390, height: 844 } });
  const p = await context.newPage(), checks = [];
  const check = (ok, label) => { if (!ok) throw Error(label); checks.push(label); };
  const run = body => p.evaluate(async body => {
    const url = performance.getEntriesByType('resource').filter(r => /\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1)?.name;
    return Function('s', 'return (async()=>{' + body + '})()')(await import(url || '/src/household-preview-store.js'));
  }, body);
  const go = async url => { await p.evaluate(url => new Promise((resolve, reject) => uni.reLaunch({ url, success: resolve, fail: reject })), url); await p.locator('.main-content:visible').waitFor(); };
  const dateChecks=async(id,save,scope,label)=>{
    const input=p.locator('#'+id+' input'),original=await input.inputValue(),revision=await run('return s.state.value.revision');
    await input.focus();await input.fill('2028-0');
    check(await p.locator(scope+' [role="alert"]:visible').count()===0,label+' does not announce an incomplete date while typing');
    await input.blur();await p.locator('#'+id+'-error').waitFor();
    check(await input.getAttribute('aria-invalid')==='true',label+' reports the malformed date on blur');
    await input.fill('2101-01-01');await input.blur();
    check(await p.locator(save).getAttribute('disabled')!==null,label+' cannot save a typed date outside calendar bounds');
    await input.fill(original);await input.blur();
    await p.locator('#'+id+'-error').waitFor({state:'hidden'});
    await p.waitForFunction(selector=>!document.querySelector(selector)?.hasAttribute('disabled'),save);
    check(await input.getAttribute('aria-invalid')==='false',label+' clears the error and enables Save after correction');
    check(await run('return s.state.value.revision')===revision,label+' date editing never commits a payment automatically');
  };
  try {
    await p.goto('http://127.0.0.1:5173/?dataset=synthetic');
    await p.locator('#login-submit').waitFor();
    await p.locator('#login-email input').fill('a@example.test');
    await p.locator('#login-password input').fill('demo-only');
    await p.locator('#login-submit').click();
    await p.locator('.main-content:visible').waitFor();
    await run(`
      const bills=[['scope-one','20.00'],['scope-two','10.00'],['scope-draft','8.00']].map(([id,amount])=>({id,category:'internet',amount,taxBasis:'inclusive',start:'2026-10-01',end:'2026-10-31',participantIds:['A','C']}));
      if(!await s.act('createInvoice',{invoice:{id:'scope-invoice',billingMonth:'2026-10',bills,paid:false}}))throw Error(s.error.value);
      if(!await s.act('finalizeBills',{billIds:['scope-one','scope-two']}))throw Error(s.error.value);
    `);
    await go('/pages/invoice-detail/index?invoiceId=scope-invoice');
    await p.locator('#provider-payment-open-scope-invoice:visible').click();
    await p.locator('#provider-payment-reference-scope-invoice:visible input').fill('Retained payment draft');
    await go('/pages/balances/index');
    await p.locator('#provider-payment-save-scope-invoice:visible').waitFor();
    check(await p.locator('#provider-payment-save-scope-invoice:visible').getAttribute('disabled') !== null, 'narrow unpaid card blocks a retained invoice-wide payment');
    check((await p.locator('.payment-editor:visible').innerText()).includes('outside the current action'), 'scope mismatch explains explicit review');
    await p.getByText('Review current unpaid charges', { exact: true }).click();
    check(await p.locator('#provider-payment-reference-scope-invoice:visible input').inputValue() === 'Retained payment draft', 'scope review retains typed reference');
    check((await p.locator('#provider-payment-save-scope-invoice:visible').innerText()).includes('30.00'), 'scope review freezes only displayed finalized unpaid charges');
    await dateChecks('provider-payment-date-scope-invoice','#provider-payment-save-scope-invoice','.payment-editor:visible','Provider payment');
    await p.locator('#provider-payment-save-scope-invoice:visible').click();
    await waitForState(p, ()=>{ const s=window.__billingQaStore;
      return s.state.value.billPayments.filter(x => ['scope-one', 'scope-two'].includes(x.billId)).length === 2;
    });
    check(await run(`return !s.state.value.billPayments.some(x=>x.billId==='scope-draft')`), 'narrow payment leaves unpaid draft funding untouched');
    await run(`
      s.logout();s.login('b@example.test','demo-only');
      if(!await s.act('createInvoice',{invoice:{id:'second-payer',billingMonth:'2026-10',bills:[{id:'other-paid',category:'internet',amount:'12.00',taxBasis:'inclusive',start:'2026-10-01',end:'2026-10-31',participantIds:['B','C']}],paid:true,paidOn:'2026-10-15'}}))throw Error(s.error.value);
      if(!await s.act('finalizeBills',{billIds:['other-paid']}))throw Error(s.error.value);
      s.logout();s.login('c@example.test','demo-only');
    `);
    await go('/pages/balances/index?recipientId=A');
    check((await p.locator('#reimbursement-total:visible').innerText()).includes('15.00'), 'direct recipient link prefills full outstanding allocations');
    await dateChecks('reimbursement-date','#submit-reimbursement','#reimbursement-form:visible','Member transfer');
    await p.locator('.allocation-list:visible > summary').click();
    await p.locator('#allocation-scope-one:visible input').fill('3.00');
    await p.locator('#allocation-scope-two:visible input').fill('0');
    check((await p.locator('#reimbursement-total:visible').innerText()).includes('3.00'), 'zero allocation excludes a bill without duplicate total entry');
    await p.locator('#reimbursement-recipient:visible').selectOption({ label: 'Blair' });
    check((await p.locator('#reimbursement-total:visible').innerText()).includes('6.00'), 'second recipient starts with its own full amount');
    await p.locator('#reimbursement-recipient:visible').selectOption({ label: 'Alex' });
    check(await p.locator('#allocation-scope-one:visible input').inputValue() === '3.00' && await p.locator('#allocation-scope-two:visible input').inputValue() === '0', 'switching recipients retains each partial draft');
    for (const width of [390, 320]) {
      await p.setViewportSize({ width, height: 844 });
      check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'transfer form fits ' + width + 'px');
    }
    await p.locator('#submit-reimbursement:visible').click();
    await p.locator('#reimbursement-form:visible').waitFor({ state: 'hidden' });
    check(await run(`return s.view.value.settlement.obligations.filter(o=>o.fromId==='C'&&o.toId==='A').reduce((n,o)=>n+o.remainingCents,0)===1500`), 'pending transfer does not net outstanding debt');
    check((await p.locator('#record-transfer-to-A:visible').innerText()).includes('Record another transfer'), 'pending transfer changes next-action label');
    await go('/pages/balances/index?action=receipts');
    check(await p.locator('#pending-transfers').evaluate(n => document.activeElement === n), 'receipts action focuses pending transfers');
    return { passed: checks.length, checks };
  } finally { await context.close(); }
}
