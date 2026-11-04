const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

const freezeDate=()=>{const OriginalDate=Date,fixed=Date.UTC(2026,9,31,4);window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};};

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 const errors=[];
 const page=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});
 page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(freezeDate);
 try{
  await page.goto(pathToFileURL(path.join(__dirname,'people-preview-browser.html')).href);
  const frame=page.frameLocator('iframe'),shell=frame.locator('#owner-mobile-simple'),bills=frame.locator('#owner-bills-proposal');
  const state=()=>shell.evaluate(()=>window.ownerMobilePeople.getState());
  const settle=()=>shell.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const navigate=async target=>{await shell.evaluate((_element,target)=>window.ownerMobilePreview.navigate(target),target);await settle();};
  const drawer=async label=>{const source=await bills.isVisible()?bills:shell;await source.locator('[data-action="menu"]').tap();await frame.locator('[role="dialog"][aria-label="Household menu"]:visible').getByRole('button',{name:label,exact:true}).tap();await settle();};
  const fit=async width=>{await page.setViewportSize({width,height:1050});await settle();const box=await shell.evaluate(root=>{const main=root.querySelector('.ac-main'),phone=root.querySelector('.ac-phone'),rect=phone.getBoundingClientRect();return {scroll:main.scrollWidth,client:main.clientWidth,left:rect.left,right:rect.right,viewport:window.innerWidth};});assert.ok(box.scroll<=box.client+1,JSON.stringify({width,...box}));assert.ok(box.left>=-1&&box.right<=box.viewport+1,JSON.stringify({width,...box}));};
  await shell.getByRole('heading',{name:'People & rooms',exact:true}).waitFor();
  const action=(value,id)=>shell.locator(`[data-pr-action="${value}"]${id?`[data-id="${id}"]`:''}`);
  const back=()=>action('back').tap(),save=()=>action('save').tap();
  const form=kind=>shell.locator(`[data-pr-form="${kind}"]`);
  const source=()=>shell.evaluate(()=>{const data=window.ownerMobilePreview.getExportData();return {people:data.people,attendance:data.attendance,periods:window.ownerMobileBills.getExportData(),context:window.ownerMobileBills.getPaymentContext(),payments:window.ownerMobilePayments.getExportData(),rules:window.ownerMobileRules.getState(),blockers:window.ownerMobilePreview.getAttendanceBlockers(window.ownerMobileBills.getNotificationContext().attendanceScopes)};});
  const initial=await state(),original=await source(),initialIds=initial.people.map(person=>person.id);
  // People now intentionally drives roster metadata, eligibility and blockers.
  // Preserve the real financial/daily-record invariants instead of requiring a
  // disconnected whole-source snapshot after every legitimate roster edit.
  const assertStableSources=async()=>{const actual=await source();assert.deepEqual(actual.people.slice(0,original.people.length).map(person=>person.id),original.people.map(person=>person.id),'Existing financial member indices stay stable');assert.deepEqual(actual.periods,original.periods,'Saved invoice participants, charges and published snapshots remain unchanged');assert.deepEqual(actual.context.periods,original.context.periods,'Published payment obligations do not recalculate from roster metadata');assert.deepEqual(actual.payments.records,original.payments.records,'Receipt allocations/status/history remain unchanged');assert.deepEqual(actual.payments.context.periods,original.payments.context.periods);assert.deepEqual(actual.rules,original.rules);assert.deepEqual(actual.attendance.audit,original.attendance.audit);for(const [id,records]of Object.entries(original.attendance.records))assert.deepEqual(actual.attendance.records[id],records,'Existing daily attendance remains attached to '+id);for(const [id,records]of Object.entries(actual.attendance.records))if(!Object.hasOwn(original.attendance.records,id))assert.deepEqual(records,{},'Adding a resident cannot invent confirmed attendance');assert.ok(actual.people.some(person=>person.id===nora.id),'The new resident must propagate to the shared roster');};
  assert.equal(initial.people.length,4);assert.equal(initial.rooms.length,4);
  assert.deepEqual(initial.people.map(person=>({id:person.id,name:person.name,start:person.start,end:person.end})),[
   {id:'alex',name:'Alex',start:'2026-01-01',end:null},{id:'maya',name:'Maya',start:'2026-01-01',end:null},{id:'jay',name:'Jay',start:'2026-01-01',end:null},{id:'lin',name:'Lin',start:'2026-09-25',end:null}
  ]);
  for(const person of initial.people){assert.equal(person.assignments.length,1);assert.equal(initial.rooms.find(room=>room.id===person.assignments[0].roomId).name,original.people.find(row=>row.id===person.id).room);assert.equal(person.assignments[0].start,person.start);assert.equal(person.assignments[0].end,null);}
  const room2=initial.rooms.find(room=>room.name==='Room 2').id,room4=initial.rooms.find(room=>room.name==='Room 4').id;
  assert.equal(await action('person').count(),4);
  assert.equal(await shell.locator('[data-pr-action*="delete"],[data-pr-action*="role"],input[name="email"]').count(),0);
  assert.equal(await action('add-person').count(),1);assert.equal(await action('add-room').count(),0);

  // Both existing drawers lead to the full page, with the approved neighbouring pages intact.
  for(const target of ['overview','bills']){await navigate(target);await drawer('People & rooms');assert.equal(await shell.locator('h1').textContent(),'People & rooms');}
  await drawer('Household rules');assert.equal(await shell.locator('[data-hr-action="expected"]').count(),5);
  await drawer('Settings');assert.equal(await shell.getByRole('switch',{name:'Phone notifications',exact:true}).getAttribute('aria-checked'),'false');assert.equal(await shell.locator('[data-st-action="preview"]').count(),0);
  await drawer('People & rooms');
  assert.equal(await shell.locator('[data-action="menu"]').isVisible(),true);assert.equal(await shell.locator('[data-action="notifications"]').isVisible(),true);
  for(const width of [320,390,736])await fit(width);await fit(390);
  await shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'people-rooms.png')});
  await action('person','jay').tap();assert.equal(await shell.locator('h1').textContent(),'Jay');assert.match(await shell.locator('.ac-main').innerText(),/Room 3[\s\S]*1 Jan 2026[\s\S]*Room history/);
  for(const width of [320,390,736])await fit(width);await fit(390);
  await shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'people-resident.png')});await back();

  // Draft fields survive Back, the bell and section navigation. Occupied rooms remain selectable.
  await action('add-person').tap();await save();assert.equal((await state()).people.length,4);
  await form('add-person').locator('[name="name"]').fill('Nora');await form('add-person').locator('[name="start"]').fill('2026-11-05');
  assert.equal(await action('choose-room',room2).isEnabled(),true);await action('choose-room',room2).tap();
  await shell.locator('[data-action="notifications"]').tap();await shell.locator('[data-notification-close]').tap();
  assert.equal(await form('add-person').locator('[name="name"]').inputValue(),'Nora');assert.equal(await action('choose-room',room2).getAttribute('aria-pressed'),'true');
  await back();await action('add-person').tap();assert.equal(await form('add-person').locator('[name="name"]').inputValue(),'Nora');
  await navigate('bills');await drawer('People & rooms');assert.equal(await form('add-person').locator('[name="start"]').inputValue(),'2026-11-05');
  await form('add-person').locator('[name="start"]').fill('');await save();assert.equal((await state()).people.length,4);
  await form('add-person').locator('[name="start"]').fill('2026-11-05');await save();
  const nora=(await state()).people.find(person=>person.name==='Nora');assert.ok(nora&&!initialIds.includes(nora.id));assert.deepEqual(nora.assignments,[{roomId:room2,start:'2026-11-05',end:null}]);
  assert.equal((await state()).people.find(person=>person.id==='maya').assignments[0].roomId,room2,'An occupied room does not imply a one-person capacity');
  await back();assert.match(await action('person',nora.id).innerText(),/Moves in[\s\S]*5 Nov 2026/);

  // New rooms and renamed rooms keep stable identities and all existing assignment references.
  await shell.locator('[data-pr-action="tab"][data-tab="rooms"]').tap();assert.equal(await action('add-person').count(),0);assert.equal(await action('add-room').count(),1);
  await action('add-room').tap();await save();assert.equal((await state()).rooms.length,4);
  await form('add-room').locator('[name="name"]').fill('Study');await save();
  const study=(await state()).rooms.find(room=>room.name==='Study');assert.ok(study&&!initial.rooms.some(room=>room.id===study.id));await back();
  await action('room',room4).tap();await action('rename-room',room4).tap();
  const assignments=(await state()).people.map(person=>({id:person.id,assignments:person.assignments}));
  await form('rename-room').locator('[name="name"]').fill('Loft');await save();
  assert.equal((await state()).rooms.find(room=>room.id===room4).name,'Loft');assert.deepEqual((await state()).people.map(person=>({id:person.id,assignments:person.assignments})),assignments);
  await back();await shell.locator('[data-pr-action="tab"][data-tab="residents"]').tap();

  // A dated room move closes the earlier stay one day before and retains both segments.
  await action('person','lin').tap();await action('move-room','lin').tap();await action('choose-room',room2).tap();
  await form('move-room').locator('[name="date"]').fill('2026-09-01');await save();assert.equal((await state()).people.find(person=>person.id==='lin').assignments.length,1);
  await form('move-room').locator('[name="date"]').fill('2026-11-01');await save();
  assert.deepEqual((await state()).people.find(person=>person.id==='lin').assignments,[{roomId:room4,start:'2026-09-25',end:'2026-10-31'},{roomId:room2,start:'2026-11-01',end:null}]);
  assert.equal(await action('room',room4).count(),1,'A future room move must not change today’s room prematurely');assert.match(await shell.locator('.ac-main').innerText(),/Room history[\s\S]*Loft[\s\S]*Room 2/);await back();

  // Former residents keep their own identity/debt; a replacement never inherits either.
  await action('person','maya').tap();await action('move-out','maya').tap();await form('move-out').locator('[name="end"]').fill('2026-10-30');await save();await back();
  assert.equal(await action('person','maya').count(),0);await shell.locator('[data-pr-action="filter"][data-filter="former"]').tap();assert.match(await action('person','maya').innerText(),/Moved out[\s\S]*30 Oct 2026/);
  assert.equal((await state()).people.find(person=>person.id==='maya').id,'maya');await assertStableSources();
  assert.equal(original.context.periods.flatMap(period=>period.obligations).some(row=>row.fromId===nora.id||row.toId===nora.id),false);
  await shell.locator('[data-pr-action="filter"][data-filter="current"]').tap();await action('person',nora.id).tap();await action('move-out',nora.id).tap();await form('move-out').locator('[name="end"]').fill('2026-11-15');await save();await back();
  assert.match(await action('person',nora.id).innerText(),/Moves in/,'A planned future move-out must not classify an upcoming person as former');
  const setDay=async day=>{await shell.evaluate((_element,day)=>{const OriginalDate=Date,fixed=Date.parse(day+'T04:00:00Z');window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};window.ownerMobilePreview.navigate('people');},day);await settle();};
  await setDay('2026-11-15');assert.equal(await action('person',nora.id).count(),1,'The move-out date remains an included tenancy day');assert.match(await action('person',nora.id).innerText(),/Move-out[\s\S]*15 Nov 2026/);
  await setDay('2026-11-16');assert.equal(await action('person',nora.id).count(),0);await shell.locator('[data-pr-action="filter"][data-filter="former"]').tap();assert.match(await action('person',nora.id).innerText(),/Moved out[\s\S]*15 Nov 2026/);
  await setDay('2026-10-31');await assertStableSources();
  assert.equal(new Set((await state()).people.map(person=>person.id)).size,(await state()).people.length);

  // A comparison interaction and targeted saved state affect only their own app clone.
  for(const comparison of [
   {file:'notification-options-preview.html',wrapper:'owner-notification-designs',keys:['compact','grouped','preview'],root:key=>'owner-mobile-'+key,prefix:'ownerNotification',candidate:'notificationCandidate'},
   {file:'payment-action-options-preview.html',wrapper:'owner-payment-action-designs',keys:['header','floating','strip'],root:key=>'owner-payment-action-'+key,prefix:'ownerPayment',candidate:'paymentActionCandidate'}
  ]){
   const compared=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});compared.setDefaultTimeout(8000);compared.on('pageerror',error=>errors.push(error.message));await compared.addInitScript(freezeDate);await compared.goto(pathToFileURL(path.join(__dirname,comparison.file)).href);
   const wrapper=compared.frameLocator('iframe').locator('#'+comparison.wrapper),variants=comparison.keys.map(key=>({key,id:comparison.root(key),api:comparison.prefix+key[0].toUpperCase()+key.slice(1)+'People',preview:comparison.prefix+key[0].toUpperCase()+key.slice(1)+'Preview'}));
   for(const variant of variants){const root=wrapper.locator('#'+variant.id);await root.evaluate((_element,api)=>window[api].navigate('people'),variant.preview);assert.deepEqual(await root.evaluate((_element,api)=>window[api].getState(),variant.api),initial);}
   const first=variants[0],root=wrapper.locator('#'+first.id);await wrapper.evaluate((element,id)=>{const chosen=document.getElementById(id).closest('[data-variant]');for(const section of element.querySelectorAll(':scope > [data-variant]'))section.hidden=section!==chosen;},first.id);
   await root.locator('[data-pr-action="tab"][data-tab="rooms"]').tap();await root.locator('[data-pr-action="add-room"]').tap();await root.locator('[data-pr-form="add-room"] [name="name"]').fill('Clone room');await root.locator('[data-pr-action="save"]').tap();
   for(const variant of variants)assert.equal(await wrapper.locator('#'+variant.id).evaluate((_element,api)=>window[api].getState().rooms.length,variant.api),variant===first?5:4);
   const restored=variants.at(-1);await wrapper.evaluate((_element,{api,key,candidate})=>{const peopleRooms=window[api].getState();peopleRooms.rooms[0].name='Restored room';window.dispatchEvent(new CustomEvent('openai:set_globals',{detail:{globals:{widgetState:{modelContent:{ownerMobileDesignVersion:1,[candidate]:key,peopleRooms}}}}}));},{api:restored.api,key:restored.key,candidate:comparison.candidate});
   for(const variant of variants)assert.equal(await wrapper.locator('#'+variant.id).evaluate((_element,api)=>window[api].getState().rooms[0].name,variant.api),variant===restored?'Restored room':'Room 1');
   assert.deepEqual(await wrapper.evaluate(element=>{const seen=new Set(),duplicates=[];for(const item of element.querySelectorAll('[id]')){if(seen.has(item.id))duplicates.push(item.id);seen.add(item.id);}return duplicates;}),[]);await compared.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: People & rooms full drawer navigation, original four residents, compact mobile list/detail, stable identities and room references, validated dated moves and inclusive move-out, retained drafts, allowed roommates, shared roster propagation with unchanged saved invoices/published history/receipts/daily attendance, approved pages, isolated comparison state, no runtime errors.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
