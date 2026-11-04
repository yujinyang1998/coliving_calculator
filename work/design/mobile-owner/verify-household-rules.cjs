const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

const preview=pathToFileURL(path.join(__dirname,'rules-preview-browser.html')).href;
const methods=['person-days','room-max-days','room-union-days','equal-people','equal-rooms'];
const defaults={Electricity:'room-max-days',Water:'person-days',Gas:'person-days',Refuse:'equal-rooms',Internet:'equal-rooms'};
const freezeDate=()=>{const OriginalDate=Date,fixed=Date.UTC(2026,9,31,4);window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};};

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 const errors=[];
 const create=async()=>{
  const page=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});
  page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(freezeDate);await page.goto(preview);
  const frame=page.frameLocator('iframe'),shell=frame.locator('#owner-mobile-simple'),bills=frame.locator('#owner-bills-proposal');
  const state=()=>shell.evaluate(()=>window.ownerMobileRules.getState());
  const inspect=()=>shell.evaluate(()=>window.ownerMobileRules.inspect());
  const settle=()=>shell.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const navigate=async target=>{await shell.evaluate((_element,target)=>window.ownerMobilePreview.navigate(target),target);await settle();};
  const drawer=async label=>{
   const source=await bills.isVisible()?bills:shell;await source.locator('[data-action="menu"]').tap();
   await frame.locator('[role="dialog"][aria-label="Household menu"]:visible').getByRole('button',{name:label,exact:true}).tap();await settle();
  };
  const fit=async width=>{
   await page.setViewportSize({width,height:1050});await settle();
   const bounds=await shell.evaluate(root=>{const main=root.querySelector('.ac-main'),phone=root.querySelector('.ac-phone'),rect=phone.getBoundingClientRect();return {scroll:main.scrollWidth,client:main.clientWidth,left:rect.left,right:rect.right,viewport:window.innerWidth};});
   assert.ok(bounds.scroll<=bounds.client+1,JSON.stringify({width,...bounds}));assert.ok(bounds.left>=-1&&bounds.right<=bounds.viewport+1,JSON.stringify({width,...bounds}));
  };
  await shell.getByRole('heading',{name:'Household rules',exact:true}).waitFor();
  return {page,frame,shell,bills,state,inspect,settle,navigate,drawer,fit};
 };
 try{
  const t=await create();
  const expected=category=>t.shell.locator(`[data-hr-action="expected"][data-hr-category="${category}"]`);
  const edit=category=>t.shell.locator(`[data-hr-action="edit"][data-hr-category="${category}"]`).tap();
  const method=value=>t.shell.locator(`[data-hr-action="method"][data-method="${value}"]`);
  const back=()=>t.shell.locator('[data-hr-action="back"]').tap();
  const financial=()=>t.shell.evaluate(()=>({periods:window.ownerMobileBills.getExportData(),context:window.ownerMobileBills.getPaymentContext(),payments:window.ownerMobilePayments.getExportData(),attendance:window.ownerMobilePreview.getExportData().attendance,blockers:window.ownerMobilePreview.getAttendanceBlockers(window.ownerMobileBills.getNotificationContext().attendanceScopes)}));
  const initial=await t.state(),originalFinancial=await financial();
  assert.equal(initial.version,2);
  assert.deepEqual(Object.keys(initial.categories),Object.keys(defaults));
  for(const [category,value]of Object.entries(defaults)){
   assert.equal(initial.categories[category].method,value,category);
   assert.equal(initial.categories[category].expected,true,category);
   assert.deepEqual(initial.categories[category].roomSplits,{},'The sample must not invent shared-room weights');
   assert.equal(await expected(category).getAttribute('role'),'switch');
   assert.equal(await expected(category).getAttribute('aria-checked'),'true');
  }
  assert.equal(await t.shell.locator('[data-hr-action="expected"]').count(),5);
  assert.equal(await t.shell.locator('[data-hr-action="edit"]').count(),5);
  assert.deepEqual(await t.shell.locator('.ac-bottom [data-page]').evaluateAll(buttons=>buttons.map(button=>button.textContent.trim())),['Overview','Bills','Attendance','Payments']);

  // The accepted left drawer, header and Settings remain available alongside Rules.
  await t.shell.locator('[data-action="menu"]').tap();
  await t.shell.locator('.ac-dialog').evaluate(element=>Promise.all(element.getAnimations().map(animation=>animation.finished.catch(()=>{}))));
  const geometry=await t.shell.locator('.ac-dialog').evaluate(element=>{const rect=element.getBoundingClientRect(),phone=element.closest('.ac-phone').getBoundingClientRect();return {left:rect.left-phone.left,width:rect.width,phoneWidth:phone.width,animation:getComputedStyle(element).animationName};});
  assert.ok(Math.abs(geometry.left)<=2&&geometry.width<geometry.phoneWidth);assert.equal(geometry.animation,'ac-drawer-slide');
  await t.page.keyboard.press('Escape');
  for(const target of ['overview','bills','attendance','payments']){await t.navigate(target);await t.drawer('Household rules');assert.equal(await t.shell.locator('h1').textContent(),'Household rules');}
  for(const width of [320,390,736])await t.fit(width);
  await t.fit(390);await t.shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'household-rules.png')});

  // Five explicit methods distinguish unique-person and fixed-room sharing.
  await edit('Electricity');
  assert.deepEqual((await t.shell.locator('[data-hr-action="method"]').evaluateAll(buttons=>buttons.map(button=>button.dataset.method))).sort(),[...methods].sort());
  assert.match(await method('person-days').innerText(),/person/i);
  assert.match(await method('room-max-days').innerText(),/maximum|max/i);
  assert.match(await method('room-union-days').innerText(),/someone|anyone|union/i);
  assert.match(await method('equal-rooms').innerText(),/equal[\s\S]*room/i);
  assert.match(await method('equal-people').innerText(),/equal[\s\S]*person|equal[\s\S]*people/i);
  assert.equal(await method('room-max-days').getAttribute('aria-pressed'),'true');
  assert.equal(await t.shell.locator('[data-hr-member]').count(),0,'Each sample resident has their own room; no shared-room inputs should be invented');
  for(const width of [320,390,736])await t.fit(width);
  await t.fit(390);await t.shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'household-rule-editor.png')});
  for(const value of methods){await method(value).tap();assert.equal(await method(value).getAttribute('aria-pressed'),'true');assert.equal(await t.shell.locator('[data-hr-action="method"][aria-pressed="true"]').count(),1);}
  assert.equal((await t.state()).categories.Electricity.method,'room-max-days','Changing a draft method must not silently save');
  await back();

  // Expected switches support keyboard interaction without rewriting existing periods.
  await expected('Gas').focus();await t.page.keyboard.press('Space');
  assert.equal((await t.state()).categories.Gas.expected,false);assert.equal(await expected('Gas').getAttribute('aria-checked'),'false');
  assert.deepEqual(await financial(),originalFinancial);
  await expected('Gas').focus();await t.page.keyboard.press('Enter');assert.equal((await t.state()).categories.Gas.expected,true);

  // Keep category drafts separate across Back, bell, Settings and Bills navigation.
  await edit('Water');await method('equal-people').focus();await t.page.keyboard.press('Enter');
  assert.equal(await method('equal-people').getAttribute('aria-pressed'),'true');
  assert.equal((await t.state()).categories.Water.method,'person-days');
  await t.shell.locator('[data-action="notifications"]').tap();
  assert.equal(await t.shell.locator('.np-panel').isVisible(),true);await t.shell.locator('[data-notification-close]').tap();
  assert.equal(await method('equal-people').getAttribute('aria-pressed'),'true');
  await t.drawer('Settings');
  const master=t.shell.getByRole('switch',{name:'Phone notifications',exact:true});
  assert.equal(await master.getAttribute('aria-checked'),'false');assert.equal(await t.shell.locator('[data-st-action="preview"]').count(),0);
  await master.tap();assert.equal(await master.getAttribute('aria-checked'),'true');
  await t.drawer('Household rules');
  if(await t.shell.locator('[data-hr-action="edit"][data-hr-category="Water"]').count())await edit('Water');
  assert.equal(await method('equal-people').getAttribute('aria-pressed'),'true');
  await t.navigate('bills');await t.drawer('Household rules');
  if(await t.shell.locator('[data-hr-action="edit"][data-hr-category="Water"]').count())await edit('Water');
  assert.equal(await method('equal-people').getAttribute('aria-pressed'),'true');
  await back();await edit('Internet');assert.equal(await method('equal-rooms').getAttribute('aria-pressed'),'true');await back();
  await edit('Water');assert.equal(await method('equal-people').getAttribute('aria-pressed'),'true');
  await t.shell.locator('[data-hr-action="save"]').tap();
  assert.equal((await t.state()).categories.Water.method,'equal-people');
  const afterRule=await financial();for(const key of ['periods','context','payments','attendance'])assert.deepEqual(afterRule[key],originalFinancial[key],'Saving a rule preserves saved '+key+' while refreshing mutable calculations');
  const water=await t.shell.evaluate(()=>window.ownerMobileBills.getCalculationContext().charges.filter(row=>row.category==='Water'));assert.ok(water.length);assert.ok(water.every(row=>row.calculation.method==='equal-people'),'Saved Water method must reach the live Bills calculation');
  await t.drawer('Settings');assert.equal(await master.getAttribute('aria-checked'),'true');
  await t.drawer('Household rules');assert.equal((await t.state()).categories.Water.method,'equal-people');
  assert.deepEqual(errors,[]);
  await t.page.close();

  // Explicitly declared verification-only room membership exercises named weight validation.
  {
   const shared=await create();
   await shared.shell.evaluate(()=>{const peopleRooms=window.ownerMobilePeople.getState(),jay=peopleRooms.people.find(person=>person.id==='jay'),maya=peopleRooms.people.find(person=>person.id==='maya');jay.assignments=[{roomId:maya.assignments[0].roomId,start:jay.start,end:jay.end}];const modelContent={...window.ownerMobileHouseholdStore.getContext('main'),peopleRooms};window.dispatchEvent(new CustomEvent('openai:set_globals',{detail:{globals:{widgetState:{modelContent}}}}));window.ownerMobilePreview.navigate('rules');});
   await shared.shell.locator('[data-hr-action="edit"][data-hr-category="Electricity"]').tap();
   const weights=shared.shell.locator('[data-hr-member]');
   assert.equal(await weights.count(),2);assert.deepEqual(await weights.evaluateAll(inputs=>inputs.map(input=>input.dataset.hrMember).sort()),['jay','maya']);
   assert.deepEqual(await weights.evaluateAll(inputs=>inputs.map(input=>input.value)),['',''],'Shared-room shares must not default silently');
   const save=shared.shell.locator('[data-hr-action="save"]');
   const mayaInput=shared.shell.locator('[data-hr-member="maya"]'),jayInput=shared.shell.locator('[data-hr-member="jay"]');
   await mayaInput.fill('1');await save.tap();assert.ok((await shared.shell.locator('[role="alert"]').innerText()).trim());assert.deepEqual((await shared.state()).categories.Electricity.roomSplits,{});
   await mayaInput.fill('0');await jayInput.fill('0');await save.tap();assert.ok((await shared.shell.locator('[role="alert"]').innerText()).trim());assert.deepEqual((await shared.state()).categories.Electricity.roomSplits,{});
   await mayaInput.fill('1.5');await jayInput.fill('1');await save.tap();assert.ok((await shared.shell.locator('[role="alert"]').innerText()).trim());assert.deepEqual((await shared.state()).categories.Electricity.roomSplits,{});
   await shared.shell.locator('[data-hr-action="equal-shares"]').tap();
   assert.equal(await mayaInput.inputValue(),'1');assert.equal(await jayInput.inputValue(),'1');
   await save.tap();
   assert.ok(Object.values((await shared.state()).categories.Electricity.roomSplits).some(group=>group.maya===1&&group.jay===1));
   await shared.page.close();
  }

  // Comparison apps retain separate local configuration and targeted saved widget state.
  for(const comparison of [
   {file:'notification-options-preview.html',wrapper:'owner-notification-designs',keys:['compact','grouped','preview'],root:key=>'owner-mobile-'+key,prefix:'ownerNotification',candidate:'notificationCandidate'},
   {file:'payment-action-options-preview.html',wrapper:'owner-payment-action-designs',keys:['header','floating','strip'],root:key=>'owner-payment-action-'+key,prefix:'ownerPayment',candidate:'paymentActionCandidate'}
  ]){
   const page=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});
   page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(freezeDate);
   await page.goto(pathToFileURL(path.join(__dirname,comparison.file)).href);
   const wrapper=page.frameLocator('iframe').locator('#'+comparison.wrapper),variants=comparison.keys.map(key=>({key,id:comparison.root(key),api:comparison.prefix+key[0].toUpperCase()+key.slice(1)+'Rules',preview:comparison.prefix+key[0].toUpperCase()+key.slice(1)+'Preview'}));
   for(const variant of variants){const root=wrapper.locator('#'+variant.id);await root.evaluate((_element,api)=>window[api].navigate('rules'),variant.preview);assert.deepEqual(await root.evaluate((_element,api)=>window[api].getState(),variant.api),initial);}
   const first=variants[0],root=wrapper.locator('#'+first.id);
   await wrapper.evaluate((element,id)=>{const chosen=document.getElementById(id).closest('[data-variant]');for(const section of element.querySelectorAll(':scope > [data-variant]'))section.hidden=section!==chosen;},first.id);
   await root.locator('[data-hr-action="expected"][data-hr-category="Gas"]').tap();
   for(const variant of variants)assert.equal(await wrapper.locator('#'+variant.id).evaluate((_element,api)=>window[api].getState().categories.Gas.expected,variant.api),variant!==first);
   const restored=variants.at(-1);
   await wrapper.evaluate((_element,{api,key,candidate})=>{const householdRules=window[api].getState();householdRules.categories.Internet.method='room-union-days';window.dispatchEvent(new CustomEvent('openai:set_globals',{detail:{globals:{widgetState:{modelContent:{ownerMobileDesignVersion:1,[candidate]:key,householdRules}}}}}));},{api:restored.api,key:restored.key,candidate:comparison.candidate});
   for(const variant of variants)assert.equal(await wrapper.locator('#'+variant.id).evaluate((_element,api)=>window[api].getState().categories.Internet.method,variant.api),variant===restored?'room-union-days':'equal-rooms');
   assert.deepEqual(await wrapper.evaluate(element=>{const seen=new Set(),duplicates=[];for(const item of element.querySelectorAll('[id]')){if(seen.has(item.id))duplicates.push(item.id);seen.add(item.id);}return duplicates;}),[]);
   await page.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: Household rules drawer navigation, five category defaults/five methods, distinct fixed-room and person sharing, expected switches, retained drafts, named shared-room validation, live mutable rule use with preserved saved/published/attendance/payment records, approved Settings, isolated comparisons and 320/390/736px layouts.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
