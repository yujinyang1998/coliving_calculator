const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 try{
  const page=await browser.newPage({viewport:{width:390,height:780},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(8000);
  await page.addInitScript(()=>{const OriginalDate=Date,fixed=Date.UTC(2026,9,30,4);window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(pathToFileURL(path.join(__dirname,'payments-preview-browser.html')).href);
  // Keep a real scrolling viewport even though the standalone renderer normally grows its iframe.
  await page.addStyleTag({content:'iframe{height:640px!important}'});
  const frame=page.frameLocator('iframe'),shell=frame.locator('#owner-mobile-simple'),bills=frame.locator('#owner-bills-proposal');
  const inspect=()=>shell.evaluate(()=>window.ownerMobilePayments.inspect());
  const scrollY=()=>shell.evaluate(()=>window.scrollY);
  const settle=()=>shell.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const assertScroll=async expected=>{await settle();assert.ok(Math.abs((await scrollY())-expected)<3,`Expected scroll ${expected}, got ${await scrollY()}`);};
  const back=async()=>{
   const before=await inspect();await shell.locator('[data-py-action="back"]').tap();
   await shell.evaluate((_element,before)=>new Promise((resolve,reject)=>{
    const start=performance.now(),check=()=>{const state=window.ownerMobilePayments.inspect();if(state.screen!==before.screen||state.detailKey!==before.detailKey)return resolve();if(performance.now()-start>5000)return reject(new Error('Back did not change the current detail'));requestAnimationFrame(check);};check();
   }),{screen:before.screen,detailKey:before.detailKey});await settle();
  };
  const sheet=()=>shell.locator('[data-py-sheet]');
  const openBreakdown=async obligation=>{
   const trigger=shell.locator(`[data-py-action="breakdown"][data-obligation="${obligation}"]`).first();
   await trigger.scrollIntoViewIfNeeded();await settle();
   const before=await scrollY();
   await trigger.tap();
   try{await sheet().waitFor();}catch(error){
    const debug=await shell.evaluate(()=>{const state=window.ownerMobilePayments.inspect();return {screen:state.screen,detailKey:state.detailKey,navigationDepth:state.navigationDepth,sheet:state.sheet,history:history.state,inert:document.querySelector('#owner-mobile-simple .ac-content').inert};});
    throw new Error(error.message+'\nNavigation state: '+JSON.stringify(debug));
   }
   await sheet().evaluate(element=>Promise.all(element.getAnimations().map(animation=>animation.finished.catch(()=>{}))));
   await settle();
   return {trigger,before};
  };
  const closeSheet=async()=>{await shell.locator('[data-py-sheet-close]').tap();await sheet().waitFor({state:'hidden'});await settle();};
  await shell.locator('[data-py-total="receive"]').waitFor();
  const billsBefore=await bills.evaluate(()=>window.ownerMobileBills.getSummary());
  let state=await inspect();
  const combined=state.records.find(item=>item.fromId==='maya'&&item.toId==='alex'&&item.status==='pending'&&item.allocations.length===2);
  const current=combined.allocations.find(item=>state.context.periods.find(period=>period.key===state.context.latestPublishedKey).obligations.some(obligation=>obligation.id===item.obligationId)).obligationId;
  await shell.locator('[data-py-action="group"][data-key="maya:alex"]').tap();
  assert.equal((await inspect()).screen,'group');
  const receipt=shell.locator(`[data-py-action="transfer"][data-id="${combined.id}"]`);
  await receipt.scrollIntoViewIfNeeded();await settle();const balanceScroll=await scrollY();
  assert.ok(balanceScroll>0);
  await receipt.tap();
  assert.equal((await inspect()).screen,'transfer');
  await shell.locator('h1').evaluate(heading=>heading.dataset.retainedNode='yes');
  let origin=await openBreakdown(current);
  assert.equal(await shell.locator('[data-nav-page="payments"]').getAttribute('aria-current'),'page');
  assert.equal(await bills.isVisible(),false);
  assert.equal(await bills.evaluate(()=>window.ownerMobileBills.getSummary().selectedMonth),billsBefore.selectedMonth);
  assert.match(await shell.locator('[data-py-sheet-body]').innerText(),/Electricity/);
  assert.equal(await sheet().getAttribute('aria-modal'),'true');
  assert.equal(await shell.getByRole('button',{name:'Show bills',exact:true}).count(),0);
  assert.equal(await shell.getByRole('button',{name:'View settlement',exact:true}).count(),0);
  for(let count=0;count<8;count++)await page.keyboard.press('Tab');
  assert.equal(await sheet().evaluate(element=>element.contains(document.activeElement)),true);
  await closeSheet();
  assert.equal((await inspect()).screen,'transfer');
  assert.equal((await inspect()).detailKey,combined.id);
  assert.equal(await shell.locator('h1').getAttribute('data-retained-node'),'yes');
  assert.equal(await origin.trigger.evaluate(element=>element===document.activeElement),true);
  await assertScroll(origin.before);

  origin=await openBreakdown(current);await page.keyboard.press('Escape');
  await sheet().waitFor({state:'hidden'});await assertScroll(origin.before);
  origin=await openBreakdown(current);
  await shell.locator('[data-py-sheet-backdrop]').tap({position:{x:4,y:4}});
  await sheet().waitFor({state:'hidden'});await assertScroll(origin.before);
  origin=await openBreakdown(current);
  await shell.evaluate(()=>history.back());
  await sheet().waitFor({state:'hidden'});await assertScroll(origin.before);
  assert.equal((await inspect()).screen,'transfer');

  origin=await openBreakdown(current);
  const handle=await shell.locator('[data-py-sheet-handle]').boundingBox();
  assert.ok(handle);
  const cdp=await page.context().newCDPSession(page),x=handle.x+handle.width/2,y=handle.y+handle.height/2;
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  for(const distance of [25,65,110,150])await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+distance}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await sheet().waitFor({state:'hidden'});await assertScroll(origin.before);await cdp.detach();

  // Open in Bills is deliberate, and its Back restores both sections' prior context.
  origin=await openBreakdown(current);
  await shell.locator('[data-py-open-bills]').tap();
  await bills.waitFor({state:'visible'});
  assert.equal(await bills.locator('h1').textContent(),'Published settlement');
  assert.match(await bills.locator('[data-action="back"]').textContent(),/Back to payment/i);
  await bills.locator('[data-action="back"]').tap();
  await shell.waitFor({state:'visible'});
  assert.equal(await shell.isVisible(),true);
  assert.equal((await inspect()).screen,'transfer');assert.equal((await inspect()).detailKey,combined.id);
  assert.equal(await bills.evaluate(()=>window.ownerMobileBills.getSummary().selectedMonth),billsBefore.selectedMonth);
  await assertScroll(origin.before);
  origin=await openBreakdown(current);
  await shell.locator('[data-py-open-bills]').tap();
  await bills.waitFor({state:'visible'});
  await bills.locator('h1').waitFor();
  await bills.evaluate(()=>history.back());
  await shell.waitFor({state:'visible'});
  assert.equal((await inspect()).screen,'transfer');assert.equal((await inspect()).detailKey,combined.id);
  assert.equal(await bills.evaluate(()=>window.ownerMobileBills.getSummary().selectedMonth),billsBefore.selectedMonth);
  await assertScroll(origin.before);
  await back();assert.equal((await inspect()).screen,'group');assert.equal((await inspect()).detailKey,'maya:alex');
  await assertScroll(balanceScroll);
  await shell.evaluate(()=>history.back());
  await shell.locator('[data-py-total="receive"]').waitFor();
  assert.equal((await inspect()).screen,'list');

  // History is the parent of a receipt opened there, including its expanded list and scroll.
  await shell.locator('[data-py-action="tab"][data-tab="history"]').tap();
  await shell.locator('[data-py-action="older"]').tap();
  const historyCount=await shell.locator('.py-history-row').count();
  const olderReceipt=shell.locator('.py-history-row').nth(historyCount-2);
  await olderReceipt.scrollIntoViewIfNeeded();await settle();const historyScroll=await scrollY();
  await olderReceipt.tap();await back();
  state=await inspect();assert.equal(state.screen,'list');assert.equal(state.tab,'history');
  assert.equal(await shell.locator('.py-history-row').count(),historyCount);await assertScroll(historyScroll);

  // Record and issue forms go back to their own parents while retaining their values.
  await shell.locator('[data-py-action="tab"][data-tab="yours"]').tap();
  await shell.locator('[data-py-action="group"][data-key="alex:maya"]').tap();
  await shell.locator('[data-py-action="record"][data-key="alex:maya"]').tap();
  await shell.locator('[name="amount"]').fill('7.25');await shell.locator('[name="paidOn"]').fill('2026-10-28');
  const ownObligation=(await inspect()).groups.find(item=>item.key==='alex:maya').obligations.find(item=>item.remainingCents>0).id;
  await openBreakdown(ownObligation);await closeSheet();
  assert.equal(await shell.locator('[name="amount"]').inputValue(),'7.25');
  assert.equal(await shell.locator('[name="paidOn"]').inputValue(),'2026-10-28');
  await openBreakdown(ownObligation);
  await shell.evaluate(element=>{
   element.querySelector('[data-py-sheet-close]').click();
   element.querySelector('[data-page="bills"]').click();
  });
  await bills.waitFor({state:'visible'});await settle();
  await bills.locator('[data-page="payments"]').tap();await shell.waitFor({state:'visible'});
  assert.equal(await shell.locator('[name="amount"]').inputValue(),'7.25');
  await openBreakdown(ownObligation);await closeSheet();
  await back();assert.equal((await inspect()).screen,'group');assert.equal((await inspect()).detailKey,'alex:maya');
  await shell.locator('[data-py-action="record"]').tap();assert.equal(await shell.locator('[name="amount"]').inputValue(),'7.25');
  await back();await back();
  await shell.locator(`[data-py-action="transfer"][data-id="${combined.id}"]`).tap();
  await shell.locator('[data-py-action="reason"][data-change="reject"]').tap();
  await shell.locator('[name="paymentReason"]').fill('Checking the combined payment');
  await back();assert.equal((await inspect()).screen,'transfer');assert.equal((await inspect()).detailKey,combined.id);
  await shell.locator('[data-py-action="reason"][data-change="reject"]').tap();
  assert.equal(await shell.locator('[name="paymentReason"]').inputValue(),'Checking the combined payment');await back();

  for(const width of [320,390,736]){
   await page.setViewportSize({width,height:780});await openBreakdown(current);
   assert.equal(await sheet().evaluate(element=>element.scrollWidth>element.clientWidth+1),false);
   const visible=await shell.locator('[data-py-sheet-close]').evaluate(element=>{const r=element.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth;});
   assert.equal(visible,true);
   await closeSheet();
  }
  await page.setViewportSize({width:390,height:900});await openBreakdown(current);
  await page.screenshot({path:path.join(__dirname,'payment-breakdown-sheet.png')});await closeSheet();
  assert.deepEqual(errors,[]);
  console.log('PASS: contextual sheet/close/Escape/backdrop/touch/browser Back, retained DOM/scroll/focus, one-step balance and History returns, Bills roundtrip, form drafts, mobile sheet bounds, no runtime errors.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
