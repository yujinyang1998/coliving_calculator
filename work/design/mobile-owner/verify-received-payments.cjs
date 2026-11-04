const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

const today='2026-10-31';
const preview=pathToFileURL(path.join(__dirname,'payments-preview-browser.html')).href;

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 const errors=[];
 const create=async(width=390)=>{
  const page=await browser.newPage({viewport:{width,height:900},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(8000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{const OriginalDate=Date,fixed=Date.UTC(2026,9,31,4);window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};});
  await page.goto(preview);
  const frameStyle=await page.addStyleTag({content:'iframe{height:680px!important}'});
  const frame=page.frameLocator('iframe'),shell=frame.locator('#owner-mobile-simple'),bills=frame.locator('#owner-bills-proposal');
  const inspect=()=>shell.evaluate(()=>window.ownerMobilePayments.inspect());
  const waitState=async(screen,key)=>{
   await shell.evaluate((_element,{screen,key})=>new Promise((resolve,reject)=>{const start=performance.now();function check(){const state=window.ownerMobilePayments.inspect();if(state.screen===screen&&(key===undefined||state.detailKey===key))return resolve();if(performance.now()-start>5000)return reject(new Error('Expected Payments '+screen+' '+(key||'')+', got '+state.screen+' '+state.detailKey));requestAnimationFrame(check);}check();}),{screen,key});
  };
  const settle=()=>shell.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const group=key=>inspect().then(state=>state.groups.find(item=>item.key===key));
  const openGroup=async key=>{await shell.locator(`[data-py-action="group"][data-key="${key}"]`).tap();await waitState('group',key);};
  const receive=async key=>{await shell.locator(`[data-py-action="receive"][data-key="${key}"]`).tap();await waitState('receive',key);assert.equal(await shell.locator(`[data-py-payer="${key.split(':')[0]}"]`).getAttribute('aria-pressed'),'true');};
  const form=()=>shell.locator('[data-py-form="receive"]');
  const allocations=()=>form().locator('[data-py-allocation]').evaluateAll(nodes=>nodes.map(node=>({obligationId:node.dataset.obligation,amountCents:Number(node.dataset.cents)})));
  const forceSubmit=()=>shell.locator('.ac-main').evaluate(main=>{const button=main.querySelector('[data-py-action="receive-submit"]')||main.appendChild(Object.assign(document.createElement('button'),{type:'button'}));button.dataset.pyAction='receive-submit';button.disabled=false;button.click();});
  const back=async(screen,key)=>{await shell.locator('[data-py-action="back"]').tap();await waitState(screen,key);await settle();};
  await shell.locator('[data-py-total="receive"]').waitFor();
  return {page,frame,frameStyle,shell,bills,inspect,waitState,settle,group,openGroup,receive,form,allocations,forceSubmit,back};
 };
 const pending=(state,from)=>state.records.find(item=>item.fromId===from&&item.toId==='alex'&&item.status==='pending');
 const balanceAllocations=(group,oldCents,newCents)=>[
  {obligationId:group.obligations.find(item=>item.periodKey==='sample-2026-08').id,amountCents:oldCents},
  {obligationId:group.obligations.find(item=>item.periodKey==='2026-09').id,amountCents:newCents}
 ];
 const paymentAllocations=payment=>payment.allocations.map(({obligationId,amountCents})=>({obligationId,amountCents}));
 const assertNoMutation=async(test,before)=>assert.deepEqual((await test.inspect()).records,before,'Rejected receipt must not mutate any existing payment or create another');
 try{
  // The actual recipient can enter a receipt. Ownership alone cannot authorize it.
  {
   const t=await create();
   let state=await t.inspect();
   assert.equal(state.totals.toReceiveCents,35372);assert.equal(state.totals.toPayCents,1664);
   assert.equal((await t.group('maya:alex')).outstandingCents,20186);
   assert.equal((await t.group('jay:alex')).outstandingCents,15186);
   assert.equal(pending(state,'maya').amountCents,10000);assert.equal(pending(state,'jay').amountCents,4000);
   assert.deepEqual(state.actionDesign,{layout:'header',label:'Add payment'});
   assert.equal(await t.shell.locator('.py-page-heading [data-py-action="add-payment"]').count(),1);
   await t.shell.locator('[data-py-action="add-payment"]').tap();await t.waitState('receive');
   assert.equal(await t.shell.locator('h1').textContent(),'Payment received');
   assert.equal(await t.form().locator('[data-py-payer][aria-pressed="true"]').count(),0);
   assert.equal(await t.form().locator('[name="amount"]').isDisabled(),true);
   assert.equal(await t.form().locator('[name="paidOn"]').isDisabled(),true);
   assert.equal(await t.form().locator('[data-py-payer-strip] .mp-viewport').count(),1);
   assert.equal(await t.form().locator('[data-py-payer-strip] .mp-scrollbar[type="range"]').count(),1);
   assert.deepEqual(await t.form().locator('button[data-py-payer]').evaluateAll(buttons=>buttons.map(button=>button.dataset.pyPayer).sort()),['jay','maya']);
   for(const payer of ['jay:maya','alex']){await t.form().evaluate((form,value)=>{const button=document.createElement('button');button.type='button';button.dataset.pyAction='payer';button.dataset.pyPayer=value;button.dataset.verificationInvalid='true';form.append(button);button.click();},payer);await t.forceSubmit();await assertNoMutation(t,state.records);await t.form().locator('[data-verification-invalid]').evaluateAll(buttons=>buttons.forEach(button=>button.remove()));}
   const payerDepth=(await t.inspect()).navigationDepth;
   for(const [payer,amount]of [['maya','201.86'],['jay','151.86']]){await t.form().locator(`[data-py-payer="${payer}"]`).tap();await t.waitState('receive',payer+':alex');assert.equal(await t.form().locator('[name="amount"]').inputValue(),amount);assert.equal(await t.form().locator('[name="paidOn"]').inputValue(),today);assert.equal((await t.inspect()).navigationDepth,payerDepth);}
   await t.back('list');
   for(const key of await t.shell.locator('[data-py-action="receive"]').evaluateAll(nodes=>nodes.map(node=>node.dataset.key)))assert.ok(key.endsWith(':alex'),key+' is not incoming to the current actor');
   await t.openGroup('maya:alex');await t.receive('maya:alex');
   assert.equal(await t.shell.locator('h1').textContent(),'Payment received');
   assert.equal(await t.form().locator('[name="amount"]').inputValue(),'201.86');
   assert.equal(await t.form().locator('[name="paidOn"]').inputValue(),today);
   assert.match(await t.form().innerText(),/Date received/i);
   assert.equal(await t.form().locator('select').count(),0,'Receipt entry has no allocation override or billing-period chooser');
   await t.back('group','maya:alex');await t.back('list');
   const before=structuredClone(state.records);
   await t.shell.locator('.ac-main').evaluate(main=>{const button=document.createElement('button');button.type='button';button.dataset.pyAction='receive';button.dataset.key='jay:maya';main.append(button);button.click();});
   await t.forceSubmit();await assertNoMutation(t,before);
   assert.equal(await t.shell.locator('[data-py-form="receive"]').count(),0);
   await t.shell.locator('[data-py-action="tab"][data-tab="household"]').tap();
   await t.openGroup('jay:maya');
   assert.equal(await t.shell.locator('[data-py-action="receive"]').count(),0);
   await t.shell.locator('.ac-main').evaluate(main=>{const button=document.createElement('button');button.type='button';button.dataset.pyAction='receive';button.dataset.key='alex:maya';main.append(button);button.click();});
   await t.forceSubmit();await assertNoMutation(t,before);
   await t.page.close();
  }

  // A reported transfer already covering this FIFO range must be reviewed, never duplicated.
  {
   const t=await create(),initial=await t.inspect(),maya=pending(initial,'maya'),before=structuredClone(initial.records),group=await t.group('maya:alex');
   await t.openGroup('maya:alex');await t.receive('maya:alex');
   await t.form().locator('[name="amount"]').fill('100.00');
   assert.deepEqual(await t.allocations(),balanceAllocations(group,2000,8000),'Pending reports cannot push a newly received payment into later balances');
   await t.forceSubmit();await assertNoMutation(t,before);
   assert.equal((await t.inspect()).totals.toReceiveCents,35372);
   const review=t.shell.locator(`[data-py-action="transfer"][data-id="${maya.id}"]`).filter({hasText:'Review existing report'});
   assert.equal(await review.count(),1);await review.tap();await t.waitState('transfer',maya.id);
   await t.shell.locator('[data-py-action="confirm"]').tap();
   const state=await t.inspect();assert.equal(state.records.length,before.length);assert.equal(state.records.find(item=>item.id===maya.id).status,'confirmed');
   assert.deepEqual(state.records.find(item=>item.id===maya.id).allocations,maya.allocations);
   assert.equal(state.totals.toReceiveCents,25372);
   assert.equal(state.groups.find(item=>item.key==='maya:alex').obligations.find(item=>item.periodKey==='sample-2026-08').remainingCents,0);
   await t.page.close();
  }

  // A distinct direct receipt remains one confirmed transaction across two published periods.
  {
   const t=await create(),initial=await t.inspect(),maya=pending(initial,'maya'),group=await t.group('maya:alex');
   await t.openGroup('maya:alex');await t.shell.locator(`[data-py-action="transfer"][data-id="${maya.id}"]`).tap();
   await t.shell.locator('[data-py-action="reason"][data-change="reject"]').tap();
   await t.shell.locator('[name="paymentReason"]').fill('Sample report was entered incorrectly; recording the actual receipt separately.');
   await t.shell.locator('[data-py-action="reason-submit"]').tap();
   assert.equal((await t.inspect()).records.find(item=>item.id===maya.id).status,'rejected');
   await t.openGroup('maya:alex');await t.receive('maya:alex');
   await t.form().locator('[name="amount"]').fill('100.00');await t.form().locator('[name="paidOn"]').fill('2026-10-30');
   const previewAllocations=await t.allocations();assert.deepEqual(previewAllocations,balanceAllocations(group,2000,8000));
   const before=await t.inspect();
   // Two delivery events from one control may create only one actual receipt.
   await t.form().locator('[data-py-action="receive-submit"]').evaluate(button=>{button.click();button.click();});
   let state=await t.inspect(),created=state.records.filter(item=>!before.records.some(prior=>prior.id===item.id));
   assert.equal(created.length,1);const receipt=created[0],immutable=structuredClone(receipt.allocations);
   assert.equal(receipt.kind,'recipient-recorded');assert.equal(receipt.status,'confirmed');assert.equal(receipt.recordedBy,'alex');assert.equal(receipt.fromId,'maya');assert.equal(receipt.toId,'alex');assert.equal(receipt.amountCents,10000);assert.equal(receipt.paidOn,'2026-10-30');
   assert.deepEqual(paymentAllocations(receipt),previewAllocations);assert.equal(receipt.history.length,1);assert.equal(receipt.history[0].status,'confirmed');assert.equal(receipt.history[0].actorId,'alex');
   assert.equal(state.totals.toReceiveCents,25372);assert.equal(state.totals.toPayCents,1664);
   const updated=state.groups.find(item=>item.key==='maya:alex');assert.equal(updated.obligations.find(item=>item.periodKey==='sample-2026-08').remainingCents,0);assert.equal(updated.obligations.find(item=>item.periodKey==='2026-09').remainingCents,10186);
   await t.shell.locator('[data-py-action="tab"][data-tab="history"]').tap();
   await t.shell.locator(`[data-py-action="transfer"][data-id="${receipt.id}"]`).tap();
   assert.match(await t.shell.locator('.py-facts').innerText(),/Date received/);assert.match(await t.shell.locator('.ac-main').innerText(),/Receipt recorded by Alex \(you\)/);
   assert.equal(await t.shell.locator('[data-py-action="confirm"]').count(),0);
   await t.shell.locator('[data-py-action="reason"][data-change="reverse"]').tap();await t.shell.locator('[name="paymentReason"]').fill('Sample receipt reversed after checking the bank entry.');await t.shell.locator('[data-py-action="reason-submit"]').tap();
   state=await t.inspect();const reversed=state.records.find(item=>item.id===receipt.id);assert.equal(reversed.status,'reversed');assert.deepEqual(reversed.allocations,immutable);assert.equal(reversed.history[0].status,'confirmed');assert.equal(reversed.history.at(-1).status,'reversed');assert.match(reversed.history.at(-1).reason,/checking the bank entry/);assert.equal(state.totals.toReceiveCents,35372);assert.equal(state.groups.find(item=>item.key==='maya:alex').obligations.find(item=>item.periodKey==='sample-2026-08').remainingCents,2000);
   await t.page.close();
  }

  // A different actual receipt can coexist with a pending report when the balance covers both.
  {
   const t=await create(),initial=await t.inspect(),jay=pending(initial,'jay');await t.openGroup('jay:alex');await t.receive('jay:alex');
   const before=structuredClone(initial.records);
   for(const amount of ['-1','0','0.00','201.87','1.001','1e2','']){
    await t.form().locator('[name="amount"]').fill(amount);await t.forceSubmit();await assertNoMutation(t,before);
   }
   // Bypass native attributes too: the save handler must enforce dates itself.
   for(const date of ['2026-11-01','2026-02-30','not-a-date','']){
    await t.form().locator('[name="amount"]').fill('50.00');
    await t.form().locator('[name="paidOn"]').evaluate((input,value)=>{input.type='text';input.removeAttribute('max');input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));},date);
    await t.forceSubmit();await assertNoMutation(t,before);
   }
   await t.form().locator('[name="amount"]').fill('50.00');await t.form().locator('[name="paidOn"]').evaluate((input,value)=>{input.type='date';input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));},today);
   await t.forceSubmit();const state=await t.inspect(),created=state.records.filter(item=>!before.some(prior=>prior.id===item.id));assert.equal(created.length,1);assert.equal(created[0].kind,'recipient-recorded');assert.equal(created[0].status,'confirmed');assert.equal(created[0].amountCents,5000);assert.equal(created[0].fromId,'jay');assert.equal(created[0].toId,'alex');assert.deepEqual(state.records.find(item=>item.id===jay.id),jay);const current=state.groups.find(item=>item.key==='jay:alex');assert.equal(current.outstandingCents,10186);assert.equal(current.pendingCents,4000);assert.equal(state.totals.toReceiveCents,30372);
   await t.page.close();
  }

  // Confirmation cannot skip an older obligation either. This isolated in-memory fixture
  // changes neither canonical Bills data nor any retained sample payment allocations.
  {
   const t=await create(),initial=await t.inspect(),maya=pending(initial,'maya');
   await t.shell.evaluate(()=>{const original=window.ownerMobileBills.getPaymentContext,context=original(),settlementId='settlement-test-earlier-v1';context.periods.unshift({key:'test-earlier',label:'Earlier verification balance',start:'2026-01-01',end:'2026-01-15',published:true,version:1,settlementId,includedPeriodKeys:['test-earlier'],includedPeriods:[{key:'test-earlier',label:'Earlier verification balance',start:'2026-01-01',end:'2026-01-15'}],obligations:[{id:'verification-oldest-maya-alex',fromId:'maya',toId:'alex',amountCents:1000,periodKey:'test-earlier',settlementId,bills:[]}]});window.ownerMobileBills.getPaymentContext=()=>structuredClone(context);window.ownerMobilePreview.navigate('payments');});
   const before=await t.inspect();assert.equal(before.totals.toReceiveCents,36372);
   await t.shell.locator('[data-py-action="tab"][data-tab="history"]').tap();await t.shell.locator(`[data-py-action="transfer"][data-id="${maya.id}"]`).tap();await t.shell.locator('[data-py-action="confirm"]').tap();await assertNoMutation(t,before.records);assert.equal((await t.inspect()).totals.toReceiveCents,36372);assert.ok((await t.shell.locator('.py-error').innerText()).trim(),'FIFO confirmation conflict needs a visible explanation');
   await t.page.close();
  }

  // Receipt drafts have their own lifetime and retain the originating form and focus.
  {
   const t=await create();await t.openGroup('maya:alex');await t.receive('maya:alex');await t.form().locator('[name="amount"]').fill('65.25');await t.form().locator('[name="paidOn"]').fill('2026-10-28');
   const depth=(await t.inspect()).navigationDepth;await t.form().locator('[data-py-payer="jay"]').tap();await t.waitState('receive','jay:alex');assert.equal(await t.form().locator('[name="amount"]').inputValue(),'151.86');await t.form().locator('[name="amount"]').fill('7.25');await t.form().locator('[name="paidOn"]').fill('2026-10-29');await t.form().locator('[data-py-payer="maya"]').tap();await t.waitState('receive','maya:alex');assert.equal((await t.inspect()).navigationDepth,depth);
   const expectDraft=async()=>{assert.equal((await t.inspect()).screen,'receive');assert.equal(await t.form().locator('[name="amount"]').inputValue(),'65.25');assert.equal(await t.form().locator('[name="paidOn"]').inputValue(),'2026-10-28');};
   await t.back('group','maya:alex');await t.receive('maya:alex');await expectDraft();
   await t.shell.locator('[data-action="notifications"]').tap();await t.shell.locator('[data-notification-close]').tap();await expectDraft();
   await t.shell.locator('[data-page="bills"]').tap();await t.bills.locator('[data-page="payments"]').tap();await expectDraft();
   const current=(await t.group('maya:alex')).obligations.find(item=>item.periodKey==='2026-09').id,trigger=t.form().locator(`[data-py-action="breakdown"][data-obligation="${current}"]`);
   await trigger.scrollIntoViewIfNeeded();await t.settle();const priorScroll=await t.shell.evaluate(()=>window.scrollY);await trigger.tap();await t.shell.locator('[data-py-sheet]').waitFor();await t.shell.locator('[data-py-sheet-close]').tap();await t.shell.locator('[data-py-sheet]').waitFor({state:'hidden'});await t.settle();await expectDraft();assert.equal(await trigger.evaluate(button=>button===document.activeElement),true);assert.ok(Math.abs(await t.shell.evaluate(()=>window.scrollY)-priorScroll)<3);
   await trigger.tap();await t.shell.locator('[data-py-sheet]').waitFor();await t.shell.locator('[data-py-open-bills]').tap();await t.bills.waitFor({state:'visible'});await t.bills.locator('[data-action="back"]').tap();await t.shell.waitFor({state:'visible'});await expectDraft();
   await t.back('group','maya:alex');await t.back('list');await t.shell.locator('[data-py-action="record"][data-key="alex:maya"]').tap();await t.shell.locator('[name="amount"]').fill('7.25');await t.back('list');await t.openGroup('maya:alex');await t.receive('maya:alex');await expectDraft();await t.back('group','maya:alex');await t.back('list');await t.shell.locator('[data-py-action="record"][data-key="alex:maya"]').tap();assert.equal(await t.shell.locator('[name="amount"]').inputValue(),'7.25');
   await t.page.close();
  }

  // Check the same form and resulting receipt at narrow phone and wider mobile widths.
  for(const width of [320,390,736]){
   const t=await create(width);await t.openGroup('jay:alex');await t.receive('jay:alex');await t.form().locator('[name="amount"]').fill('50.00');
   const checkBounds=async()=>{const bounds=await t.shell.evaluate(root=>{const phone=root.querySelector('.ac-phone'),main=root.querySelector('.ac-main'),rect=phone.getBoundingClientRect();return {scroll:main.scrollWidth,client:main.clientWidth,left:rect.left,right:rect.right,viewport:window.innerWidth};});assert.ok(bounds.scroll<=bounds.client+1,JSON.stringify({width,...bounds}));assert.ok(bounds.left>=-1&&bounds.right<=bounds.viewport+1,JSON.stringify({width,...bounds}));};
   await checkBounds();if(width===390){await t.frameStyle.evaluate(element=>element.remove());await t.settle();await t.shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'received-payment-form.png')});}
   const before=await t.inspect();await t.forceSubmit();const state=await t.inspect(),receipt=state.records.find(item=>!before.records.some(prior=>prior.id===item.id));assert.ok(receipt);await t.shell.locator('[data-py-action="tab"][data-tab="history"]').tap();await t.shell.locator(`[data-py-action="transfer"][data-id="${receipt.id}"]`).tap();assert.match(await t.shell.locator('.ac-main').innerText(),/Date received/);await checkBounds();if(width===390)await t.shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'received-payment-receipt.png')});await t.page.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: actual-recipient receipt entry, strict FIFO preview/save/confirmation, pending-report reuse and conflicts, one multi-period confirmed receipt, provenance/history/reversal, distinct receipt with pending report, invalid input and permission guards, duplicate-submit protection, isolated drafts and contextual navigation, 320/390/736px layouts, no runtime errors.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
