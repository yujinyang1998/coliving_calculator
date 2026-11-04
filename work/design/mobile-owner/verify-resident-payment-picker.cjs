const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

const preview=pathToFileURL(path.join(__dirname,'payments-preview-browser.html')).href;
const today='2026-10-31';

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 const errors=[];
 const create=async(width=390,shortViewport=false)=>{
  const page=await browser.newPage({viewport:{width,height:900},isMobile:true,hasTouch:true});
  page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{const OriginalDate=Date,fixed=Date.UTC(2026,9,31,4);window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};});
  await page.goto(preview);
  const frameStyle=shortViewport?await page.addStyleTag({content:'iframe{height:640px!important}'}):null;
  const frame=page.frameLocator('iframe'),shell=frame.locator('#owner-mobile-simple'),bills=frame.locator('#owner-bills-proposal');
  const inspect=()=>shell.evaluate(()=>window.ownerMobilePayments.inspect());
  const form=()=>shell.locator('[data-py-form="receive"]');
  const strip=()=>form().locator('[data-py-payer-strip]');
  const amount=()=>form().locator('[name="amount"]'),date=()=>form().locator('[name="paidOn"]');
  const settle=()=>shell.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const waitState=(screen,key)=>shell.evaluate((_element,{screen,key})=>new Promise((resolve,reject)=>{const start=performance.now();function check(){const state=window.ownerMobilePayments.inspect();if(state.screen===screen&&(key===undefined||state.detailKey===key))return resolve();if(performance.now()-start>5000)return reject(new Error('Expected '+screen+' '+(key||'')+', got '+state.screen+' '+state.detailKey));requestAnimationFrame(check);}check();}),{screen,key});
  const add=async()=>{await shell.locator('[data-py-action="add-payment"]:visible').tap();await waitState('receive','');await strip().waitFor();await settle();};
  const choose=async id=>{await strip().locator(`[data-py-payer="${id}"]`).tap();await waitState('receive',id+':alex');await settle();};
  const back=async(screen,key)=>{await shell.locator('[data-py-action="back"]').tap();await waitState(screen,key);await settle();};
  const allocations=()=>form().locator('[data-py-allocation]').evaluateAll(rows=>rows.map(row=>({id:row.dataset.obligation,cents:Number(row.dataset.cents)})));
  const assertDraft=async(id,value,paidOn=today)=>{const state=await inspect();assert.equal(state.screen,'receive');assert.equal(state.detailKey,id+':alex');assert.equal(await amount().inputValue(),value);assert.equal(await date().inputValue(),paidOn);assert.equal(await strip().locator(`[data-py-payer="${id}"]`).getAttribute('aria-pressed'),'true');assert.equal(await strip().locator('[data-py-payer][aria-pressed="true"]').count(),1);};
  const assertFit=async()=>{const bounds=await shell.evaluate(root=>{const main=root.querySelector('.ac-main'),phone=root.querySelector('.ac-phone'),rect=phone.getBoundingClientRect(),picker=main.querySelector('[data-py-payer-strip]');return {scroll:main.scrollWidth,client:main.clientWidth,left:rect.left,right:rect.right,viewport:window.innerWidth,pickerScroll:picker.scrollWidth,pickerClient:picker.clientWidth};});assert.ok(bounds.scroll<=bounds.client+1,JSON.stringify({width,...bounds}));assert.ok(bounds.pickerScroll<=bounds.pickerClient+1,JSON.stringify({width,...bounds}));assert.ok(bounds.left>=-1&&bounds.right<=bounds.viewport+1,JSON.stringify({width,...bounds}));};
  await shell.locator('[data-py-total="receive"]').waitFor();
  return {page,frame,frameStyle,shell,bills,inspect,form,strip,amount,date,settle,waitState,add,choose,back,allocations,assertDraft,assertFit};
 };
 const assertAuto=async(t,id)=>{const state=await t.inspect(),group=state.groups.find(item=>item.key===id+':alex');await t.assertDraft(id,(group.outstandingCents/100).toFixed(2));assert.equal((await t.allocations()).reduce((sum,item)=>sum+item.cents,0),group.outstandingCents);};
 const waitChanged=async(t,key)=>{await t.shell.evaluate((_element,key)=>new Promise((resolve,reject)=>{const start=performance.now();function check(){const state=window.ownerMobilePayments.inspect();if(state.detailKey!==key)return resolve();if(performance.now()-start>5000)return reject(new Error('Resident gesture did not commit'));requestAnimationFrame(check);}check();}),key);await t.settle();};
 const addOverflowFixtures=async t=>{
  // Inject after normal seeding: verification-only balances must not be auto-settled.
  await t.shell.evaluate(()=>{
   const original=window.ownerMobileBills.getPaymentContext;
   window.ownerMobileBills.getPaymentContext=()=>{
    const context=original(),period=context.periods.find(item=>item.key===context.latestPublishedKey);
    const fixtures=[['picker-a','Asha',1100],['picker-b','Ben',2200],['picker-c','Chloe',3300],['picker-d','Daniel',4400],['picker-e','Alexandria Very Long Resident Name For Layout Verification',5500]];
    for(const [id,name,cents]of fixtures){context.people.push({id,name,label:name});period.obligations.push({id:'picker-obligation-'+id,fromId:id,toId:'alex',amountCents:cents,periodKey:period.key,settlementId:period.settlementId,bills:[{id:'picker-bill-'+id,invoiceId:'picker-invoice-'+id,sourcePeriodKey:period.key,category:'Internet',start:'2026-08-16',end:'2026-09-15',amountCents:cents}]});}
    context.people.push({id:'picker-other-creditor',name:'Other creditor only'},{id:'picker-outgoing',name:'Outgoing only'});
    period.obligations.push({id:'picker-excluded-other',fromId:'picker-other-creditor',toId:'maya',amountCents:100,periodKey:period.key,settlementId:period.settlementId,bills:[]},{id:'picker-excluded-outgoing',fromId:'alex',toId:'picker-outgoing',amountCents:100,periodKey:period.key,settlementId:period.settlementId,bills:[]});
    return context;
   };
   window.ownerMobilePreview.navigate('payments');
  });
 };
 const touch=async(cdp,points)=>{
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[points[0]]});
  for(const point of points.slice(1))await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point]});
 };
 try{
  // The accepted header exposes one creation action. Resident choice is local form state.
  {
   const t=await create(),initial=await t.inspect();
   assert.deepEqual(initial.actionDesign,{layout:'header',label:'Add payment'});
   assert.equal(await t.shell.locator('.py-page-heading [data-py-action="add-payment"]').count(),1);
   assert.equal(await t.shell.locator('[data-py-action="add-payment"]:visible').count(),1);
   assert.equal(await t.shell.locator('.py-row [data-py-action="receive"]').count(),0);
   await t.add();
   assert.equal(await t.form().locator('select[name="payer"]').count(),0);
   assert.equal(await t.amount().isDisabled(),true);assert.equal(await t.date().isDisabled(),true);
   assert.equal(await t.form().locator('[data-py-action="receive-submit"]').isDisabled(),true);
   assert.equal(await t.strip().locator('[data-py-payer][aria-pressed="true"]').count(),0);
   assert.deepEqual(await t.strip().locator('[data-py-payer]').evaluateAll(buttons=>buttons.map(button=>button.dataset.pyPayer).sort()),['jay','maya']);
   assert.equal(await t.strip().locator('select,[data-action="previous"],[data-action="next"],.lucide-chevron-left,.lucide-chevron-right').count(),0);
   for(const width of [320,736,390]){
    await t.page.setViewportSize({width,height:900});await t.settle();
    assert.equal(await t.strip().locator('[data-py-payer][aria-pressed="true"]').count(),0,'Resizing must not implicitly choose the first resident');
    assert.equal((await t.inspect()).detailKey,'');assert.equal(await t.amount().isDisabled(),true);
   }
   assert.equal(await t.strip().locator('[data-py-payer]').first().getAttribute('data-py-payer'),'maya');
   const depth=(await t.inspect()).navigationDepth;
   await t.choose('maya');await t.assertDraft('maya','201.86');
   const mayaGroup=(await t.inspect()).groups.find(item=>item.key==='maya:alex');
   assert.deepEqual(await t.allocations(),[
    {id:mayaGroup.obligations.find(item=>item.periodKey==='sample-2026-08').id,cents:2000},
    {id:mayaGroup.obligations.find(item=>item.periodKey==='2026-09').id,cents:18186}
   ]);
   await t.shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'resident-payment-picker.png')});
   await t.form().locator('[data-py-action="receive-submit"]').tap();
   assert.deepEqual((await t.inspect()).records,initial.records,'Autofilling the full balance must not bypass the existing pending-report guard');
   assert.ok((await t.form().locator('.py-error').innerText()).trim());
   await t.choose('jay');await t.assertDraft('jay','151.86');
   await t.amount().fill('50.00');await t.date().fill('2026-10-29');
   await t.choose('maya');await t.assertDraft('maya','201.86');
   await t.choose('jay');await t.assertDraft('jay','50.00','2026-10-29');
   assert.equal((await t.inspect()).navigationDepth,depth,'Switching residents must not add pages to Back history');
   assert.equal(await t.strip().locator('[data-py-payer="jay"]').evaluate(button=>button===document.activeElement),true);
   await t.amount().fill('');await t.choose('maya');await t.choose('jay');await t.assertDraft('jay','','2026-10-29');
   await t.amount().fill('50.00');
   await t.back('list');await t.add();
   assert.equal((await t.inspect()).detailKey,'');assert.equal(await t.amount().isDisabled(),true);
   await t.choose('jay');await t.assertDraft('jay','50.00','2026-10-29');
   await t.shell.locator('[data-action="notifications"]').tap();await t.shell.locator('[data-notification-close]').tap();await t.assertDraft('jay','50.00','2026-10-29');
   assert.equal(await t.shell.locator('[data-action="notifications"]').evaluate(button=>button===document.activeElement),true);
   await t.shell.locator('[data-page="bills"]').tap();await t.bills.locator('[data-page="payments"]').tap();await t.assertDraft('jay','50.00','2026-10-29');
   const current=(await t.inspect()).groups.find(item=>item.key==='jay:alex').obligations.find(item=>item.periodKey==='2026-09').id;
   const trigger=t.form().locator(`[data-py-action="breakdown"][data-obligation="${current}"]`);
   await trigger.tap();await t.shell.locator('[data-py-sheet]').waitFor();await t.shell.locator('[data-py-sheet-close]').tap();await t.shell.locator('[data-py-sheet]').waitFor({state:'hidden'});await t.settle();
   await t.assertDraft('jay','50.00','2026-10-29');assert.equal(await trigger.evaluate(button=>button===document.activeElement),true);
   await trigger.tap();await t.shell.locator('[data-py-sheet]').waitFor();await t.shell.locator('[data-py-open-bills]').tap();await t.bills.waitFor({state:'visible'});await t.bills.locator('[data-action="back"]').tap();await t.shell.waitFor({state:'visible'});await t.settle();await t.assertDraft('jay','50.00','2026-10-29');assert.equal(await trigger.evaluate(button=>button===document.activeElement),true);
   await t.page.close();
  }

  // Automatic drafts track a changed balance; manual drafts survive resident changes.
  {
   const t=await create(),initial=await t.inspect(),maya=initial.records.find(item=>item.fromId==='maya'&&item.toId==='alex'&&item.status==='pending');
   await t.add();await t.choose('maya');await t.assertDraft('maya','201.86');await t.back('list');
   await t.shell.locator(`[data-py-action="transfer"][data-id="${maya.id}"]`).tap();await t.waitState('transfer',maya.id);await t.shell.locator('[data-py-action="confirm"]').tap();await t.waitState('list');
   await t.add();await t.choose('maya');await t.assertDraft('maya','101.86');await t.choose('jay');await t.assertDraft('jay','151.86');
   await t.amount().fill('50.00');await t.form().locator('[data-py-action="receive-submit"]').tap();await t.waitState('list');
   const state=await t.inspect(),receipt=state.records.find(item=>!initial.records.some(prior=>prior.id===item.id));
   assert.ok(receipt);assert.equal(receipt.fromId,'jay');assert.equal(receipt.kind,'recipient-recorded');assert.equal(receipt.amountCents,5000);
   await t.add();await t.choose('jay');await t.assertDraft('jay','101.86');
   await t.page.close();
  }

  // Extra residents exist only in this page to exercise the shared native scrolling strip.
  {
   const t=await create(390,true);await addOverflowFixtures(t);await t.add();
   const expected=['jay','maya','picker-a','picker-b','picker-c','picker-d','picker-e'];
   assert.deepEqual(await t.strip().locator('[data-py-payer]').evaluateAll(buttons=>buttons.map(button=>button.dataset.pyPayer).sort()),expected);
   const viewport=()=>t.strip().locator('.mp-viewport'),bar=()=>t.strip().locator('.mp-scrollbar');
   assert.equal(await t.strip().evaluate(element=>element.classList.contains('mp-strip')),true);
   assert.equal(await bar().getAttribute('type'),'range');assert.equal(await bar().isVisible(),true);
   assert.ok(await bar().evaluate(element=>element.getBoundingClientRect().height)>=44);
   assert.equal(await viewport().evaluate(element=>element.scrollWidth>element.clientWidth+1),true);
   assert.equal(await viewport().evaluate(element=>{const view=element.getBoundingClientRect();return [...element.querySelectorAll('[data-py-payer]')].some(button=>{const box=button.getBoundingClientRect();return box.left<view.right&&box.right>view.right+1;});}),true,'An adjacent resident should peek into the overflow strip');
   const order=await t.strip().locator('[data-py-payer]').evaluateAll(buttons=>buttons.map(button=>button.dataset.pyPayer));
   await bar().focus();await t.page.keyboard.press('End');await t.waitState('receive',order.at(-1)+':alex');await t.settle();await assertAuto(t,order.at(-1));
   assert.equal(await bar().evaluate(element=>element===document.activeElement),true);
   await t.page.keyboard.press('Home');await t.waitState('receive',order[0]+':alex');await t.settle();await assertAuto(t,order[0]);
   await t.page.keyboard.press('ArrowRight');await t.waitState('receive',order[1]+':alex');await t.settle();await assertAuto(t,order[1]);
   assert.equal(await bar().evaluate(element=>element===document.activeElement),true);

   // A mouse drag must keep the original DOM and draft until pointer-up settles it.
   await bar().focus();await t.page.keyboard.press('Home');await t.waitState('receive',order[0]+':alex');await t.settle();
   await viewport().scrollIntoViewIfNeeded();const mouseBox=await viewport().boundingBox(),mouseBefore=await t.inspect(),mouseAmount=await t.amount().inputValue();
   await viewport().evaluate(element=>window.__pickerHeldNode=element);
   await t.page.mouse.move(mouseBox.x+mouseBox.width*.88,mouseBox.y+mouseBox.height/2);await t.page.mouse.down();await t.page.mouse.move(mouseBox.x+mouseBox.width*.12,mouseBox.y+mouseBox.height/2,{steps:12});await t.page.waitForTimeout(220);
   assert.equal(await viewport().evaluate(element=>element===window.__pickerHeldNode),true);assert.equal((await t.inspect()).detailKey,mouseBefore.detailKey);assert.equal(await t.amount().inputValue(),mouseAmount);
   await t.page.mouse.up();await waitChanged(t,mouseBefore.detailKey);await assertAuto(t,(await t.inspect()).detailKey.split(':')[0]);

   // A native range drag also commits only at release and preserves keyboard focus.
   await bar().focus();await t.page.keyboard.press('Home');await t.waitState('receive',order[0]+':alex');await t.settle();
   await bar().scrollIntoViewIfNeeded();const barBox=await bar().boundingBox(),barBefore=(await t.inspect()).detailKey;
   await t.page.mouse.move(barBox.x+8,barBox.y+barBox.height/2);await t.page.mouse.down();await t.page.mouse.move(barBox.x+barBox.width-8,barBox.y+barBox.height/2,{steps:10});await t.page.waitForTimeout(220);assert.equal((await t.inspect()).detailKey,barBefore);await t.page.mouse.up();await t.waitState('receive',order.at(-1)+':alex');await t.settle();await assertAuto(t,order.at(-1));

   // Native horizontal touch does not rebuild the strip mid-gesture. Vertical touch scrolls.
   await bar().focus();await t.page.keyboard.press('Home');await t.waitState('receive',order[0]+':alex');await t.settle();await viewport().scrollIntoViewIfNeeded();
   const cdp=await t.page.context().newCDPSession(t.page),touchBox=await viewport().boundingBox(),touchBefore=(await t.inspect()).detailKey,touchAmount=await t.amount().inputValue();
   await viewport().evaluate(element=>window.__pickerHeldNode=element);
   await touch(cdp,[.88,.74,.60,.46,.32,.18].map(fraction=>({x:touchBox.x+touchBox.width*fraction,y:touchBox.y+touchBox.height/2})));
   await t.page.waitForTimeout(220);assert.equal(await viewport().evaluate(element=>element===window.__pickerHeldNode),true);assert.equal((await t.inspect()).detailKey,touchBefore);assert.equal(await t.amount().inputValue(),touchAmount);
   await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await waitChanged(t,touchBefore);await assertAuto(t,(await t.inspect()).detailKey.split(':')[0]);
   await t.shell.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));await t.settle();const verticalBox=await viewport().boundingBox(),scrollBefore=await t.shell.evaluate(()=>window.scrollY),selected=(await t.inspect()).detailKey;
   await touch(cdp,[0,25,55,90,125].map(distance=>({x:verticalBox.x+verticalBox.width/2,y:verticalBox.y+verticalBox.height*.8-distance})));await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   await t.shell.evaluate((_element,before)=>new Promise((resolve,reject)=>{const start=performance.now();function check(){if(window.scrollY>before+10)return resolve();if(performance.now()-start>3000)return reject(new Error('Vertical touch on resident strip did not scroll the page'));requestAnimationFrame(check);}check();}),scrollBefore);
   assert.equal((await t.inspect()).detailKey,selected);await cdp.detach();
   assert.equal((await t.inspect()).navigationDepth,1);
   await t.page.close();
  }

  // Use the real renderer height for bounds and exported screenshots, not a clipped iframe.
  for(const width of [320,390,736]){
   const t=await create(width);await addOverflowFixtures(t);await t.add();await t.choose('picker-e');await assertAuto(t,'picker-e');await t.assertFit();
   const resident=t.strip().locator('[data-py-payer="picker-e"]');assert.match(await resident.getAttribute('aria-label'),/Alexandria Very Long Resident Name For Layout Verification/);
   assert.equal(await t.strip().locator('select,.lucide-chevron-left,.lucide-chevron-right').count(),0);
   if(width===390)await t.shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'resident-payment-picker-long-name.png')});
   await t.page.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: approved header action, unselected resident strip, full-balance FIFO autofill including pending, manual/blank/date drafts and focus, unchanged Back depth, contextual returns, updated automatic balances, recipient-only fixture eligibility, peeking native scrolling/drag/touch/keyboard controls, vertical page scroll, long names and 320/390/736px layouts, no runtime errors.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
