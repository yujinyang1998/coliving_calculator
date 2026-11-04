const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

// Local prototype entry only: no real household, account or invitation creation.
function freeze(){
 const OriginalDate=Date,fixed=Date.UTC(2026,10,1,4);
 window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};
 window.__householdEntryEffects=[];
 for(const [object,key] of [[navigator,'share'],[navigator.clipboard,'writeText'],[window,'open']])if(object)try{Object.defineProperty(object,key,{configurable:true,value:()=>{window.__householdEntryEffects.push(key);throw new Error('Unexpected external action: '+key);}});}catch{}
}

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 const page=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});
 const errors=[];page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(freeze);
 try{
  await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
  const frame=page.frameLocator('iframe'),shell=frame.locator('#owner-mobile-simple'),bills=frame.locator('#owner-bills-proposal'),setup=frame.locator('#owner-household-setup');
  const action=value=>setup.locator(`[data-hs-action="${value}"]`);
  const state=()=>shell.evaluate(()=>window.ownerMobileSetup.getState());
  const source=()=>shell.evaluate(()=>{const d=window.ownerMobilePreview.getExportData();return {people:d.people,periods:d.periods,attendance:d.attendance,payments:d.payments,rules:d.householdRules,peopleRooms:window.ownerMobilePeople.getState()};});
  const navigate=target=>shell.evaluate((_element,target)=>window.ownerMobilePreview.navigate(target),target);
  const active=async()=>await bills.isVisible()?bills:shell;
  const openDrawer=async()=>{const origin=await active();await origin.locator('[data-action="menu"]').tap();return frame.locator('[role="dialog"][aria-label="Household menu"]:visible');};
  const enter=async label=>{const drawer=await openDrawer();await drawer.getByRole('button',{name:label,exact:true}).tap();await setup.waitFor({state:'visible'});assert.equal(await frame.locator('[role="dialog"][aria-label="Household menu"]:visible').count(),0);};
  const fit=async width=>{await page.setViewportSize({width,height:1050});const dimensions=await setup.evaluate(root=>{const main=root.querySelector('[data-hs-main]'),phone=root.querySelector('.ac-phone').getBoundingClientRect();return {scroll:main.scrollWidth,client:main.clientWidth,left:phone.left,right:phone.right,viewport:innerWidth};});assert.ok(dimensions.scroll<=dimensions.client+1,JSON.stringify({width,...dimensions}));assert.ok(dimensions.left>=-1&&dimensions.right<=dimensions.viewport+1,JSON.stringify({width,...dimensions}));};
  await shell.getByRole('heading',{name:'Overview',exact:true}).waitFor();const original=await source();
  assert.equal(await shell.evaluate(()=>window.ownerMobileSetup.entryLabel()),'Create household');
  await navigate('people');await shell.getByRole('heading',{name:'People & rooms',exact:true}).waitFor();await shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'people-management.png')});
  const peopleDrawer=await openDrawer();await peopleDrawer.getByRole('button',{name:'Create household',exact:true}).waitFor();await shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'people-management-menu.png'),animations:'disabled'});const menuBox=await peopleDrawer.boundingBox(),phoneBox=await shell.locator('.ac-phone').boundingBox();assert.ok(menuBox.x>=phoneBox.x-1&&menuBox.x+menuBox.width<=phoneBox.x+phoneBox.width+1,'The open drawer must stay inside the phone');await peopleDrawer.getByRole('button',{name:'Close menu',exact:true}).tap();await navigate('overview');

  // The owner can start from the existing left drawer and return to Overview.
  const firstDrawer=await openDrawer();await firstDrawer.getByRole('button',{name:'Create household',exact:true}).waitFor();
  await shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'household-entry-menu.png'),animations:'disabled'});
  await firstDrawer.getByRole('button',{name:'Create household',exact:true}).tap();
  await setup.getByRole('heading',{name:'Create your household',exact:true}).waitFor();
  for(const width of [320,390,736])await fit(width);await fit(390);
  await setup.locator('[data-hs-field="name"]').fill('Entry House');await action('continue').tap();assert.equal((await state()).step,1);
  await action('save-exit').tap();await setup.waitFor({state:'hidden'});assert.equal(await shell.getByRole('heading',{name:'Overview',exact:true}).isVisible(),true);assert.deepEqual(await source(),original);
  assert.equal(await shell.evaluate(()=>window.ownerMobileSetup.entryLabel()),'Resume household setup');

  // A resident form stays exactly where it was when setup opens and closes.
  await navigate('people');await shell.locator('[data-pr-action="add-person"]').tap();
  const oldForm=shell.locator('[data-pr-form="add-person"]');await oldForm.locator('[name="name"]').fill('Ria draft');await oldForm.locator('[name="start"]').fill('2026-11-07');await shell.locator('[data-pr-action="choose-room"][data-id="room-2"]').tap();
  await enter('Resume household setup');assert.equal((await state()).name,'Entry House');assert.equal((await state()).step,1);assert.equal((await state()).view,'step','A menu resume does not require a second Resume tap');
  await action('continue').tap();await action('add-resident').tap();await setup.locator('[data-hs-field="name"]').fill('Dina draft');const draftRoomId=(await state()).rooms[0].id;await setup.locator(`[data-hs-action="choose-room"][data-id="${draftRoomId}"]`).tap();await setup.locator('[data-hs-field="start"]').fill('2026-11-12');
  await action('save-exit').tap();await oldForm.waitFor();assert.equal(await oldForm.locator('[name="name"]').inputValue(),'Ria draft');assert.equal(await oldForm.locator('[name="start"]').inputValue(),'2026-11-07');assert.equal(await shell.locator('[data-pr-action="choose-room"][data-id="room-2"]').getAttribute('aria-pressed'),'true');
  assert.equal((await state()).name,'Entry House','Saving and exiting a resident form must not rename the household');
  assert.deepEqual(await source(),original);

  // Bills uses its own drawer but opens the same draft and restores its form.
  await navigate('bills');await bills.locator('.bp-heading [data-action="add"]').tap();await bills.locator('[name="amount-0"]').fill('64.12');
  const billStart=await bills.locator('[name="start-0"]').inputValue(),billEnd=await bills.locator('[name="end-0"]').inputValue();
  await enter('Resume household setup');assert.equal((await state()).name,'Entry House');assert.equal((await state()).view,'person');assert.equal(await setup.locator('[data-hs-field="name"]').inputValue(),'Dina draft');assert.equal(await setup.locator('[data-hs-field="start"]').inputValue(),'2026-11-12');assert.equal(await setup.locator(`[data-hs-action="choose-room"][data-id="${draftRoomId}"]`).getAttribute('aria-pressed'),'true');await setup.locator('[data-hs-field="name"]').fill('Dina');await action('save-resident').tap();await action('continue').tap();await action('finish').tap();
  await setup.getByRole('heading',{name:'Entry House is ready',exact:true}).waitFor();const completed=await state();assert.equal(completed.residents.length,1);assert.equal(completed.residents[0].name,'Dina');assert.equal(completed.finished,true);
  for(const width of [320,390,736]){await fit(width);const header=await setup.locator('.ac-header').evaluate(element=>({scroll:element.scrollWidth,client:element.clientWidth})),returnBox=await setup.getByRole('button',{name:'Back to household',exact:true}).boundingBox(),phone=await setup.locator('.ac-phone').boundingBox();assert.ok(header.scroll<=header.client+1,'The completed setup header must fit at '+width);assert.ok(returnBox.x>=phone.x-1&&returnBox.x+returnBox.width<=phone.x+phone.width+1,'The return button must stay visible at '+width);}await fit(390);
  await setup.getByRole('button',{name:'Back to household',exact:true}).tap();await setup.waitFor({state:'hidden'});await bills.getByRole('heading',{name:'Add paid bill',exact:true}).waitFor();assert.equal(await bills.locator('[name="amount-0"]').inputValue(),'64.12');assert.equal(await bills.locator('[name="start-0"]').inputValue(),billStart);assert.equal(await bills.locator('[name="end-0"]').inputValue(),billEnd);assert.deepEqual(await source(),original);

  // A completed setup reopens for review, preserving the created roster.
  assert.equal(await shell.evaluate(()=>window.ownerMobileSetup.entryLabel()),'View household setup');await enter('View household setup');await setup.getByRole('heading',{name:'Entry House is ready',exact:true}).waitFor();assert.deepEqual((await state()).residents,completed.residents);assert.equal((await state()).finished,true);await setup.getByRole('button',{name:'Back to household',exact:true}).tap();assert.deepEqual(await source(),original);

  // Current resident-management controls remain available after setup.
  await navigate('people');await shell.locator('[data-pr-action="back"]').tap();await shell.getByRole('heading',{name:'People & rooms',exact:true}).waitFor();assert.equal(await shell.locator('[data-pr-action="add-person"]').isVisible(),true);await shell.locator('[data-pr-action="person"][data-id="jay"]').tap();for(const value of ['edit-name','move-room','move-out'])assert.equal(await shell.locator(`[data-pr-action="${value}"][data-id="jay"]`).isVisible(),true);assert.deepEqual(await source(),original);
  assert.deepEqual(await shell.evaluate(()=>window.__householdEntryEffects),[]);assert.deepEqual(errors,[]);
  console.log('PASS: Household creation/resume/review entry in both left drawers, Overview/People/Bills origin and drafts restored, completed roster retained, original data unchanged, ongoing resident controls intact, 320/390/736px layouts. No real account or messaging actions.');
 }catch(error){console.error('RUNTIME ERRORS',errors);throw error;}finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
