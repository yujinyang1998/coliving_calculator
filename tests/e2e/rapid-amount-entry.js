// Immediate amount edits must commit the displayed value, not throttled old state.
async page=>{
 const context=await page.context().browser().newContext({viewport:{width:390,height:844}}),p=await context.newPage();
 try{
  await p.goto('http://127.0.0.1:5173/?dataset=synthetic');await p.locator('#login-submit').waitFor();
  await p.evaluate(async()=>{const url=performance.getEntriesByType('resource').filter(r=>/\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1).name;window.__rapidStore=await import(url);window.__rapidStore.login('a@example.test','demo-only')});
  await p.evaluate(()=>new Promise((resolve,reject)=>uni.reLaunch({url:'/pages/bill-add/index',success:resolve,fail:reject})));await p.locator('#save-invoice').waitFor();
  await p.locator('#invoice-period-start input').fill('2028-02-01');await p.locator('#invoice-period-end input').fill('2028-02-29');await p.locator('[id^="charge-amount-"] input').fill('12.00');
  await p.waitForFunction(()=>{const f=window.__rapidStore.editorDrafts.value['invoice-composer'];return f.start==='2028-02-01'&&f.end==='2028-02-29'&&f.rows[0].amount==='12.00'});
  const before=await p.evaluate(()=>window.__rapidStore.state.value.revision);
  await p.locator('[id^="charge-amount-"] input').fill('13.00');await p.locator('#save-invoice').click();
  await p.waitForFunction(before=>window.__rapidStore.state.value.revision>before&&!window.__rapidStore.saving.value,before);
  if(await p.evaluate(()=>window.__rapidStore.state.value.bills.at(-1).amount)!=='13.00')throw Error('Rapid amount correction saved an old amount instead of the visible value');
  return{passed:1,checks:['Rapid amount correction followed by Save records the visible new amount']};
 }finally{await context.close()}
}
