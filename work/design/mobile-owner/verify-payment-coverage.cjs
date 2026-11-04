const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 try{
  const page=await browser.newPage({viewport:{width:390,height:1100},isMobile:true,hasTouch:true});
  await page.addInitScript(()=>{const OriginalDate=Date,fixed=Date.UTC(2026,9,30,4);window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(pathToFileURL(path.join(__dirname,'payments-preview-browser.html')).href);
  const frame=page.frameLocator('iframe'),shell=frame.locator('#owner-mobile-simple');
  const inspect=()=>shell.evaluate(()=>window.ownerMobilePayments.inspect());
  const applied=()=>shell.locator('[data-py-allocation]').evaluateAll(rows=>rows.map(row=>({id:row.dataset.obligation,cents:Number(row.dataset.cents)})));
  await shell.locator('[data-py-total="receive"]').waitFor();
  let state=await inspect();
  assert.equal(state.totals.toReceiveCents,35372);
  assert.equal(state.totals.pendingIncomingCents,14000);
  for(const period of state.context.periods)for(const obligation of period.obligations){
   assert.equal(obligation.bills.reduce((sum,bill)=>sum+bill.amountCents,0),obligation.amountCents);
   assert.ok(obligation.bills.every(bill=>bill.start<=bill.end&&bill.category&&bill.invoiceId));
   assert.equal(new Set(obligation.bills.map(bill=>bill.id)).size,obligation.bills.length);
  }
  const combined=state.records.find(payment=>payment.fromId==='maya'&&payment.toId==='alex'&&payment.status==='pending'&&payment.allocations.length===2);
  assert.ok(combined);assert.equal(combined.amountCents,10000);
  assert.deepEqual(combined.allocations.map(item=>item.amountCents),[2000,8000]);
  const originalAllocations=structuredClone(combined.allocations);
  await shell.locator('[data-py-action="group"][data-key="maya:alex"]').tap();
  assert.match(await shell.locator('.ac-main').innerText(),/Carried forward/);
  const outstanding=state.groups.find(group=>group.key==='maya:alex').obligations.filter(item=>item.remainingCents>0);
  for(const obligation of outstanding){
   await shell.locator(`[data-py-action="breakdown"][data-obligation="${obligation.id}"]`).tap();
   const sheet=shell.locator('[data-py-sheet]'),body=sheet.locator('[data-py-sheet-body]');
   assert.equal(await sheet.isVisible(),true);
   assert.deepEqual(await body.locator('[data-py-bill]').evaluateAll(rows=>rows.map(row=>({id:row.dataset.pyBill,cents:Number(row.dataset.cents)}))),obligation.bills.map(bill=>({id:bill.id,cents:bill.amountCents})));
   assert.match(await body.innerText(),/Published shares before payments/);
   for(const bill of obligation.bills){
    const row=body.locator(`[data-py-bill="${bill.id}"]`),format=value=>new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Singapore'}).format(new Date(value+'T12:00:00Z'));
    const first=format(bill.start),last=format(bill.end),range=bill.start.slice(0,4)===bill.end.slice(0,4)?first.replace(/ \d{4}$/,'')+'–'+last:first+'–'+last;
    assert.match(await row.innerText(),new RegExp(bill.category));
    assert.equal(await row.locator('small').textContent(),'Service dates · '+range);
   }
   for(const width of [320,390,736]){
    await page.setViewportSize({width,height:1100});
    assert.equal(await shell.evaluate(element=>element.scrollWidth>element.clientWidth+1),false);
   }
   await page.setViewportSize({width:390,height:1100});
   if(obligation.periodKey==='2026-09')await shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'payment-balance-coverage.png')});
   await sheet.locator('[data-py-sheet-close]').tap();
   await sheet.waitFor({state:'detached'});
   assert.equal(await shell.locator('[data-py-sheet]').count(),0);
  }
  await shell.locator('[data-py-action="back"]').tap();
  assert.equal((await inspect()).screen,'list');
  await shell.locator(`[data-py-action="transfer"][data-id="${combined.id}"]`).tap();
  assert.deepEqual((await applied()).map(item=>item.cents),[2000,8000]);
  assert.match(await shell.locator('.ac-main').innerText(),/2 billing periods/);
  await shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'payment-combined-review.png')});
  await shell.locator('[data-py-action="confirm"]').tap();
  state=await inspect();
  assert.equal(state.totals.toReceiveCents,25372);
  assert.equal(state.groups.find(group=>group.key==='maya:alex').outstandingCents,10186);
  assert.equal(state.groups.find(group=>group.key==='maya:alex').obligations.find(item=>item.periodKey==='sample-2026-08').remainingCents,0);
  assert.deepEqual(state.records.find(payment=>payment.id===combined.id).allocations,originalAllocations);
  await shell.locator('[data-py-action="tab"][data-tab="history"]').tap();
  await shell.locator(`[data-py-action="transfer"][data-id="${combined.id}"]`).tap();
  assert.deepEqual((await applied()).map(item=>item.cents),[2000,8000]);
  await shell.locator('[data-py-action="reason"][data-change="reverse"]').tap();
  await shell.locator('[name="paymentReason"]').fill('Combined transfer returned in this sample');
  await shell.locator('[data-py-action="reason-submit"]').tap();
  state=await inspect();
  assert.equal(state.totals.toReceiveCents,35372);
  assert.equal(state.groups.find(group=>group.key==='maya:alex').obligations.find(item=>item.periodKey==='sample-2026-08').remainingCents,2000);
  assert.deepEqual(state.records.find(payment=>payment.id===combined.id).allocations,originalAllocations);
  await shell.locator('[data-py-action="tab"][data-tab="yours"]').tap();
  await shell.locator('[data-py-action="record"][data-key="alex:maya"]').tap();
  await shell.locator('[name="amount"]').fill('7.25');
  assert.equal(await shell.locator('[name="amount"]').evaluate(input=>input===document.activeElement),true);
  assert.equal((await applied()).reduce((sum,item)=>sum+item.cents,0),725);
  await shell.locator('[data-page="bills"]').tap();
  await frame.locator('#owner-bills-proposal [data-page="payments"]').tap();
  assert.equal(await shell.locator('[name="amount"]').inputValue(),'7.25');
  assert.equal((await applied()).reduce((sum,item)=>sum+item.cents,0),725);

  // Isolated test fixture exercises a sender recording one payment across two obligations.
  // It is injected only in this test page; the saved prototype sample is unchanged.
  await page.reload();await shell.locator('[data-py-total="receive"]').waitFor();
  await shell.evaluate(()=>{
   const original=window.ownerMobileBills.getPaymentContext;
   window.ownerMobileBills.getPaymentContext=()=>{
    const context=original(),period=context.periods.find(item=>item.key==='sample-2026-08');
    period.obligations.push({id:'coverage-test-old',fromId:'alex',toId:'maya',amountCents:2500,periodKey:period.key,settlementId:period.settlementId,bills:[{id:'coverage-test-bill',invoiceId:'coverage-test-invoice',sourcePeriodKey:period.key,category:'Internet',start:'2026-07-20',end:'2026-08-19',amountCents:2500}]});
    return context;
   };
   window.ownerMobilePreview.navigate('payments');
  });
  await shell.locator('[data-py-action="record"][data-key="alex:maya"]').tap();
  await shell.locator('[name="amount"]').fill('30.00');
  assert.deepEqual((await applied()).map(item=>item.cents),[2500,500]);
  const before=(await inspect()).totals.toPayCents;
  await shell.locator('[data-py-action="record-submit"]').tap();
  state=await inspect();
  const recorded=state.records.find(payment=>payment.fromId==='alex'&&payment.toId==='maya'&&payment.amountCents===3000&&payment.status==='pending');
  assert.ok(recorded);assert.deepEqual(recorded.allocations.map(item=>item.amountCents),[2500,500]);
  assert.equal(state.totals.toPayCents,before);
  assert.equal(state.groups.find(group=>group.key==='alex:maya').availableCents,1164);
  assert.deepEqual(errors,[]);
  console.log('PASS: published bill shares/dates reconcile, carry counted once, combined receipt confirms/reverses exact periods, history retains coverage, live oldest-first preview matches saved allocations, pending keeps debt, mobile widths, no runtime errors.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
