// Regression for rapid typing immediately followed by Save. This deliberately
// does not await v-model after the final edit: Save must read what the user sees.
async page=>{
 const context=await page.context().browser().newContext({viewport:{width:390,height:844}}),p=await context.newPage(),checks=[];
 const check=(ok,label)=>{if(!ok)throw Error(label);checks.push(label)};
 try{
  await p.goto('http://127.0.0.1:5173/?dataset=synthetic');await p.locator('#login-submit').waitFor();
  await p.evaluate(async()=>{const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1).name;window.__rapidStore=await import(url);window.__rapidStore.login('a@example.test','demo-only')});
  await p.evaluate(()=>new Promise((resolve,reject)=>uni.reLaunch({url:'/pages/bill-add/index',success:resolve,fail:reject})));await p.locator('#save-invoice').waitFor();
  await p.locator('#invoice-period-start input').fill('2028-02-01');await p.locator('#invoice-period-end input').fill('2028-02-29');await p.locator('[id^="charge-amount-"] input').fill('12.00');
  await p.waitForFunction(()=>{const f=window.__rapidStore.editorDrafts.value['invoice-composer'];return f.start==='2028-02-01'&&f.end==='2028-02-29'&&f.rows[0].amount==='12.00'});
  const before=await p.evaluate(()=>({revision:window.__rapidStore.state.value.revision,bills:window.__rapidStore.state.value.bills.length}));
  await p.locator('#invoice-period-end input').fill('2028-02-3');await p.locator('#save-invoice').click();
  await p.waitForFunction(before=>window.__rapidStore.state.value.revision!==before.revision||!!document.querySelector('#invoice-period-end-error'),before);
  check(await p.evaluate(before=>window.__rapidStore.state.value.revision===before.revision&&window.__rapidStore.state.value.bills.length===before.bills,before),'Rapid invalid date followed by Save cannot submit the prior valid service period');
  check(await p.locator('#invoice-period-end input').inputValue()==='2028-02-3'&&await p.locator('#invoice-period-end-error:visible').count()===1,'Rapid invalid date remains visible beside its validation error');
  await p.locator('#invoice-period-end input').fill('2028-03-01');await p.locator('#save-invoice').click();
  await p.waitForFunction(before=>window.__rapidStore.state.value.revision>before.revision&&!window.__rapidStore.saving.value,before);
  check(await p.evaluate(()=>window.__rapidStore.state.value.bills.at(-1).end)==='2028-03-01','Rapid valid correction saves the visible new endpoint rather than the previous value');
  return{passed:checks.length,checks};
 }finally{await context.close()}
}
