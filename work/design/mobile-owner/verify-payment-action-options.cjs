const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 try{
  const page=await browser.newPage({viewport:{width:390,height:900},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(8000);
  await page.addInitScript(()=>{const OriginalDate=Date,fixed=Date.UTC(2026,9,31,4);window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(pathToFileURL(path.join(__dirname,'payment-action-options-preview.html')).href);
  // Exercise visibility inside an actual short iframe, rather than a renderer-expanded page.
  const shortFrameStyle=await page.addStyleTag({content:'iframe{height:680px!important}'});
  const frame=page.frameLocator('iframe'),wrapper=frame.locator('#owner-payment-action-designs');
  const variants=['header','floating','strip'].map(key=>{
   const prefix=key[0].toUpperCase()+key.slice(1),id='owner-payment-action-'+key;
   return {key,id,api:'ownerPayment'+prefix+'Payments',preview:'ownerPayment'+prefix+'Preview',billApi:'ownerPayment'+prefix+'Bills',notifications:'ownerPayment'+prefix+'Notifications',shell:wrapper.locator('#'+id),bills:wrapper.locator('#'+id+'-bills')};
  });
  const inspect=v=>v.shell.evaluate((_element,api)=>window[api].inspect(),v.api);
  const settle=v=>v.shell.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const waitState=(v,screen,key)=>v.shell.evaluate((_element,{api,screen,key})=>new Promise((resolve,reject)=>{const start=performance.now();function check(){const state=window[api].inspect();if(state.screen===screen&&(key===undefined||state.detailKey===key))return resolve();if(performance.now()-start>5000)return reject(new Error('Expected '+screen+' '+(key||'')+', got '+state.screen+' '+state.detailKey));requestAnimationFrame(check);}check();}),{api:v.api,screen,key});
  const activate=async v=>{
   await wrapper.evaluate((root,id)=>{for(const section of root.querySelectorAll(':scope > [data-variant]'))section.hidden=!section.querySelector('#'+id);},v.id);
   await page.locator('iframe').scrollIntoViewIfNeeded();await v.shell.evaluate(root=>root.scrollIntoView({block:'start',behavior:'instant'}));await settle(v);
  };
  const back=async(v,screen,key)=>{await v.shell.locator('[data-py-action="back"]').tap();await waitState(v,screen,key);await settle(v);};
  const add=async v=>{await v.shell.locator('[data-py-action="add-payment"]').tap();await waitState(v,'receive');assert.equal(await v.shell.locator('h1').textContent(),'Payment received');};
  const form=v=>v.shell.locator('[data-py-form="receive"]');
  const choose=async(v,payer)=>{await form(v).locator(`button[data-py-payer="${payer}"]`).tap();await waitState(v,'receive',payer+':alex');};
  const fill=async(v,amount,date='2026-10-31')=>{await form(v).locator('[name="amount"]').fill(amount);await form(v).locator('[name="paidOn"]').fill(date);};
  const submit=v=>form(v).locator('[data-py-action="receive-submit"]').evaluate(button=>{button.disabled=false;button.click();});
  const pending=(state,from)=>state.records.find(item=>item.fromId===from&&item.toId==='alex'&&item.status==='pending');
  const expectedRecords=new Map(),labels=new Map();
  const assertIndependent=async active=>{for(const other of variants)if(other!==active)assert.deepEqual((await inspect(other)).records,expectedRecords.get(other.key),active.key+' leaked payment changes into '+other.key);};
  const assertUniqueIds=async()=>assert.deepEqual(await wrapper.evaluate(root=>{const seen=new Set(),duplicates=[];for(const element of root.querySelectorAll('[id]')){if(seen.has(element.id))duplicates.push(element.id);seen.add(element.id);}return duplicates;}),[]);
  const assertListAction=async v=>{
   await waitState(v,'list');const action=v.shell.locator('[data-py-action="add-payment"]:visible');assert.equal(await action.count(),1);assert.equal((await action.innerText()).trim(),labels.get(v.key));assert.equal(await v.shell.locator('.py-row [data-py-action="receive"]').count(),0);assert.equal(await v.shell.locator('[data-py-action="confirm"]').count(),0);
  };
  const assertFit=async(v,width)=>{
   const bounds=await v.shell.evaluate(root=>{const main=root.querySelector('.ac-main'),phone=root.querySelector('.ac-phone'),rect=phone.getBoundingClientRect();return {scroll:main.scrollWidth,client:main.clientWidth,left:rect.left,right:rect.right,viewport:window.innerWidth};});
   assert.ok(bounds.scroll<=bounds.client+1,JSON.stringify({variant:v.key,width,...bounds}));assert.ok(bounds.left>=-1&&bounds.right<=bounds.viewport+1,JSON.stringify({variant:v.key,width,...bounds}));
  };
  const assertFloating=async v=>{
   if(v.key!=='floating')return;
   await settle(v);
   const bounds=await v.shell.evaluate(root=>{const action=root.querySelector('[data-py-floating-action] [data-py-action="add-payment"]')||root.querySelector('[data-py-floating-action]'),nav=root.querySelector('.ac-bottom'),phone=root.querySelector('.ac-phone'),a=action?.getBoundingClientRect(),n=nav.getBoundingClientRect(),p=phone.getBoundingClientRect(),height=window.innerHeight;return {action:a?{left:a.left,right:a.right,top:a.top,bottom:a.bottom}:null,nav:{top:n.top,bottom:n.bottom},phone:{left:p.left,right:p.right},height};});
   assert.ok(bounds.action,JSON.stringify(bounds));const a=bounds.action;
   assert.ok(a.top>=-1&&a.bottom<=bounds.height+1,JSON.stringify(bounds));assert.ok(a.left>=bounds.phone.left-1&&a.right<=bounds.phone.right+1,JSON.stringify(bounds));
   if(bounds.nav.top<bounds.height&&bounds.nav.bottom>0)assert.ok(a.bottom<=bounds.nav.top+1,JSON.stringify(bounds));
  };

  // Capture each proposal before any changes, and establish isolated financial baselines.
  for(const v of variants){
   await activate(v);await v.shell.locator('[data-py-total="receive"]').waitFor();const state=await inspect(v);
   assert.deepEqual(state.actionDesign,{layout:v.key,label:'Add payment'});labels.set(v.key,'Add payment');expectedRecords.set(v.key,structuredClone(state.records));assert.equal(state.totals.toReceiveCents,35372);assert.equal(state.totals.toPayCents,1664);assert.equal(pending(state,'maya').amountCents,10000);assert.equal(pending(state,'jay').amountCents,4000);
   assert.equal(await v.shell.evaluate((_element,api)=>window[api].getStyle(),v.notifications),'grouped');await assertListAction(v);
   await shortFrameStyle.evaluate(element=>element.sheet.disabled=true);await settle(v);
   await v.shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'payment-action-'+v.key+'.png')});
   await shortFrameStyle.evaluate(element=>element.sheet.disabled=false);await settle(v);
  }
  await assertUniqueIds();

  for(const v of variants){
   await activate(v);const initial=await inspect(v),maya=pending(initial,'maya'),jay=pending(initial,'jay');
   // Labels are live Tweak controls scoped to their own independent app.
   for(const label of ['Record payment','Log payment','Add payment']){
    await v.shell.evaluate((_element,{api,label})=>window[api].setActionLabel(label),{api:v.api,label});labels.set(v.key,label);assert.equal((await inspect(v)).actionDesign.label,label);await assertListAction(v);
    for(const other of variants)if(other!==v)assert.equal((await inspect(other)).actionDesign.label,labels.get(other.key));
   }
   for(const tab of ['household','history','yours']){await v.shell.locator(`[data-py-action="tab"][data-tab="${tab}"]`).tap();await assertListAction(v);}
   const needs=v.shell.locator('[data-py-needs-confirmation]');
   assert.equal(await needs.count(),v.key==='header'?0:1);
   for(const payment of [maya,jay]){
    const review=v.shell.locator(`[data-py-action="transfer"][data-id="${payment.id}"]`);assert.equal(await review.count(),1);assert.equal((await review.innerText()).trim(),'Review payment');
    if(v.key!=='header')assert.equal(await needs.locator(`[data-py-action="transfer"][data-id="${payment.id}"]`).count(),1);
   }

   // The resident strip starts unselected, then preserves a separate draft for each payer.
   await add(v);assert.equal(await form(v).locator('[data-py-payer][aria-pressed="true"]').count(),0);assert.equal(await form(v).locator('[name="amount"]').isDisabled(),true);assert.equal(await form(v).locator('[name="paidOn"]').isDisabled(),true);
   assert.equal(await form(v).locator('select[name="payer"]').count(),0);
   assert.equal(await form(v).locator('[data-py-payer-strip] .mp-viewport').count(),1);
   assert.equal(await form(v).locator('[data-py-payer-strip] .mp-scrollbar[type="range"]').count(),1);
   assert.deepEqual(await form(v).locator('button[data-py-payer]').evaluateAll(buttons=>buttons.map(button=>button.dataset.pyPayer).sort()),['jay','maya']);
   assert.equal(await v.shell.locator('[data-py-action="add-payment"]:visible').count(),0);
   const beforeEmpty=await inspect(v);await submit(v);assert.deepEqual((await inspect(v)).records,beforeEmpty.records);
   for(const invalidPayer of ['jay:maya','alex']){
    await form(v).evaluate((element,value)=>{const button=document.createElement('button');button.type='button';button.dataset.pyAction='payer';button.dataset.pyPayer=value;element.append(button);button.click();},invalidPayer);
    await v.shell.locator('.ac-main').evaluate(main=>{const button=main.querySelector('[data-py-action="receive-submit"]')||main.appendChild(Object.assign(document.createElement('button'),{type:'button'}));button.dataset.pyAction='receive-submit';button.disabled=false;button.click();});
    assert.deepEqual((await inspect(v)).records,beforeEmpty.records,'Invalid payer must never change the real recipient or create a receipt');
    if((await inspect(v)).screen==='receive')await back(v,'list');await add(v);
   }
   const payerNavigationDepth=(await inspect(v)).navigationDepth;
   await choose(v,'maya');assert.equal((await inspect(v)).navigationDepth,payerNavigationDepth);assert.equal(await form(v).locator('[name="amount"]').inputValue(),'201.86','A fresh resident draft includes all outstanding debt, including reported money');await fill(v,'65.25','2026-10-28');
   await choose(v,'jay');assert.equal((await inspect(v)).navigationDepth,payerNavigationDepth);assert.equal(await form(v).locator('[name="amount"]').inputValue(),'151.86','Pending reports do not reduce the suggested receipt');await fill(v,'7.25','2026-10-29');await choose(v,'maya');assert.equal((await inspect(v)).navigationDepth,payerNavigationDepth);
   const assertMayaDraft=async()=>{assert.equal((await inspect(v)).screen,'receive');assert.equal((await inspect(v)).detailKey,'maya:alex');assert.equal(await form(v).locator('[data-py-payer="maya"]').getAttribute('aria-pressed'),'true');assert.equal(await form(v).locator('[name="amount"]').inputValue(),'65.25');assert.equal(await form(v).locator('[name="paidOn"]').inputValue(),'2026-10-28');};
   await assertMayaDraft();await back(v,'list');await add(v);assert.equal(await form(v).locator('[data-py-payer][aria-pressed="true"]').count(),0);await choose(v,'jay');assert.equal(await form(v).locator('[name="amount"]').inputValue(),'7.25');assert.equal(await form(v).locator('[name="paidOn"]').inputValue(),'2026-10-29');await choose(v,'maya');await assertMayaDraft();
   await v.shell.locator('[data-action="notifications"]').tap();await wrapper.locator('#'+v.id+'-notifications [data-notification-close]').tap();await assertMayaDraft();
   await v.shell.locator('[data-page="bills"]').tap();await v.bills.locator('[data-page="payments"]').tap();await assertMayaDraft();
   const mayaGroup=(await inspect(v)).groups.find(group=>group.key==='maya:alex'),old=mayaGroup.obligations.find(item=>item.periodKey==='sample-2026-08'),latest=mayaGroup.obligations.find(item=>item.periodKey==='2026-09');
   const trigger=form(v).locator(`[data-py-action="breakdown"][data-obligation="${latest.id}"]`);
   await trigger.scrollIntoViewIfNeeded();await settle(v);const beforeScroll=await v.shell.evaluate(()=>window.scrollY);await trigger.tap();await v.shell.locator('[data-py-sheet]').waitFor();await assertUniqueIds();await v.shell.locator('[data-py-sheet-close]').tap();await v.shell.locator('[data-py-sheet]').waitFor({state:'hidden'});await settle(v);await assertMayaDraft();assert.equal(await trigger.evaluate(button=>button===document.activeElement),true);assert.ok(Math.abs(await v.shell.evaluate(()=>window.scrollY)-beforeScroll)<3);
   await trigger.tap();await v.shell.locator('[data-py-sheet]').waitFor();await v.shell.locator('[data-py-open-bills]').tap();await v.bills.waitFor({state:'visible'});assert.equal(await v.bills.locator('h1').textContent(),'Published settlement');await v.bills.locator('[data-action="back"]').tap();await v.shell.waitFor({state:'visible'});await assertMayaDraft();await assertUniqueIds();
   assert.deepEqual((await inspect(v)).records,initial.records);await assertIndependent(v);

   // Matching pending money is confirmed using the same transaction, never logged twice.
   await fill(v,'100.00');const expected=[{obligationId:old.id,amountCents:2000},{obligationId:latest.id,amountCents:8000}];
   assert.deepEqual(await form(v).locator('[data-py-allocation]').evaluateAll(nodes=>nodes.map(node=>({obligationId:node.dataset.obligation,amountCents:Number(node.dataset.cents)}))),expected);
   assert.equal((await form(v).locator('[data-py-action="receive-submit"]').innerText()).trim(),'Save payment');await submit(v);assert.deepEqual((await inspect(v)).records,initial.records);assert.equal((await inspect(v)).totals.toReceiveCents,35372);
   await form(v).locator(`[data-py-action="transfer"][data-id="${maya.id}"]`).tap();await waitState(v,'transfer',maya.id);await v.shell.locator('[data-py-action="confirm"]').tap();await waitState(v,'list');let state=await inspect(v);assert.equal(state.records.length,initial.records.length);assert.equal(state.records.find(item=>item.id===maya.id).status,'confirmed');assert.deepEqual(state.records.find(item=>item.id===maya.id).allocations,maya.allocations);assert.equal(state.totals.toReceiveCents,25372);await assertIndependent(v);

   // A separate $50 receipt is compatible with Jay's unchanged $40 pending report.
   await add(v);await choose(v,'jay');await fill(v,'50.00');const before=await inspect(v);await submit(v);await waitState(v,'list');state=await inspect(v);const created=state.records.filter(item=>!before.records.some(prior=>prior.id===item.id));assert.equal(created.length,1);const receipt=created[0];assert.equal(receipt.kind,'recipient-recorded');assert.equal(receipt.status,'confirmed');assert.equal(receipt.recordedBy,'alex');assert.equal(receipt.fromId,'jay');assert.equal(receipt.toId,'alex');assert.equal(receipt.amountCents,5000);assert.equal(receipt.allocations.reduce((sum,item)=>sum+item.amountCents,0),5000);assert.deepEqual(state.records.find(item=>item.id===jay.id),jay);assert.equal(state.groups.find(group=>group.key==='jay:alex').outstandingCents,10186);assert.equal(state.groups.find(group=>group.key==='jay:alex').pendingCents,4000);assert.equal(state.totals.toReceiveCents,20372);assert.equal(state.totals.toPayCents,1664);await assertIndependent(v);expectedRecords.set(v.key,structuredClone(state.records));
   await v.shell.locator('[data-py-action="tab"][data-tab="history"]').tap();await v.shell.locator(`[data-py-action="transfer"][data-id="${receipt.id}"]`).tap();assert.match(await v.shell.locator('.py-facts').innerText(),/Date received/);assert.match(await v.shell.locator('.ac-main').innerText(),/Receipt recorded by Alex \(you\)/);await back(v,'list');

   // Each comparison option retains the full approved app and grouped bell dropdown.
   await v.shell.locator('[data-page="overview"]').tap();assert.equal(await v.shell.locator('h1').textContent(),'Overview');assert.equal(await v.shell.locator('.ac-history-viewport').count(),1);assert.equal(await v.shell.locator('.ac-breakdown').count(),1);
   await v.shell.locator('[data-action="menu"]').tap();assert.equal(await v.shell.locator('.ac-dialog').isVisible(),true);await v.shell.locator('.ac-close[data-action="close-dialog"]').tap();
   await v.shell.locator('[data-page="attendance"]').tap();assert.equal(await v.shell.locator('h1').textContent(),'Attendance');assert.equal(await v.shell.locator('.ac-calendar').count(),1);
   await v.shell.locator('[data-page="bills"]').tap();await v.bills.waitFor({state:'visible'});await v.bills.evaluate((_element,api)=>window[api].choosePeriod('2026-10'),v.billApi);assert.equal(await v.bills.locator('.bp-period-strip').count(),1);assert.equal(await v.bills.locator('.bp-heading [data-action="add"]').count(),1);assert.equal(await v.bills.locator('select[aria-label="Billing period"]').count(),0);
   await v.bills.locator('[data-action="notifications"]').tap();const panel=wrapper.locator('#'+v.id+'-notifications');assert.equal(await panel.getAttribute('data-notification-style'),'grouped');await panel.locator('[data-notification-close]').tap();await v.bills.locator('[data-page="payments"]').tap();await waitState(v,'list');await assertListAction(v);

   for(const width of [320,390,736]){
    await page.setViewportSize({width,height:900});await activate(v);await assertFit(v,width);await assertFloating(v);
    for(const label of ['Record payment','Log payment','Add payment']){
     await v.shell.evaluate((_element,{api,label})=>window[api].setActionLabel(label),{api:v.api,label});labels.set(v.key,label);
     await settle(v);await assertFit(v,width);await assertFloating(v);
    }
    if(v.key==='floating'){
     await v.shell.locator('.ac-bottom').evaluate(nav=>nav.scrollIntoView({block:'end',behavior:'instant'}));await settle(v);await assertFloating(v);
     await v.shell.locator('h1').evaluate(heading=>heading.scrollIntoView({block:'start',behavior:'instant'}));await settle(v);await assertFloating(v);
    }
    await add(v);await choose(v,'jay');await assertFit(v,width);await back(v,'list');
   }
   await page.setViewportSize({width:390,height:900});await assertUniqueIds();
  }
  await assertUniqueIds();assert.deepEqual(errors,[]);
  console.log('PASS: three independent complete payment-action apps, one global action and live wording, resident strip/full outstanding defaults/isolated drafts, strict FIFO/pending reuse, confirmed receipt provenance, contextual preview/Bills Back, canonical navigation/grouped bell, unique IDs, 320/390/736px layouts and visible floating action clear of navigation, no runtime errors.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
