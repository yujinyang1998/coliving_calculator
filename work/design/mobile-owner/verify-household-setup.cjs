const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

// Exercise the local design, without creating accounts or sending invitations.
function freeze(){
 const OriginalDate=Date,fixed=Date.UTC(2026,10,1,4);
 window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};
 window.__setupEffects=[];
 for(const [object,key] of [[navigator,'share'],[navigator.clipboard,'writeText'],[window,'open']])if(object)try{Object.defineProperty(object,key,{configurable:true,value:()=>{window.__setupEffects.push(key);throw new Error('Unexpected real setup effect: '+key);}});}catch{}
}

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 const page=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});
 const errors=[];page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(freeze);
 try{
  await page.goto(pathToFileURL(path.join(__dirname,'household-setup-preview-browser.html')).href);
  const frame=page.frameLocator('iframe'),setup=frame.locator('#owner-household-setup'),old=frame.locator('#owner-mobile-simple');
  const action=(value,id)=>setup.locator(`[data-hs-action="${value}"]${id?`[data-id="${id}"]`:''}`);
  const field=value=>setup.locator(`[data-hs-field="${value}"]`);
  const state=()=>setup.evaluate(()=>window.ownerMobileSetup.getState());
  const roster=()=>setup.evaluate(()=>window.ownerMobileSetup.toPeopleState());
  const source=()=>setup.evaluate(()=>{const d=window.ownerMobilePreview.getExportData();return {people:d.people,periods:d.periods,attendance:d.attendance,payments:d.payments,rules:d.householdRules,peopleRooms:window.ownerMobilePeople.getState()};});
  const settle=()=>setup.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const fit=async width=>{await page.setViewportSize({width,height:1050});await settle();const dimensions=await setup.evaluate(root=>{const main=root.querySelector('[data-hs-main]'),phone=root.querySelector('.ac-phone').getBoundingClientRect();return {scroll:main.scrollWidth,client:main.clientWidth,left:phone.left,right:phone.right,viewport:innerWidth};});assert.ok(dimensions.scroll<=dimensions.client+1,JSON.stringify({width,...dimensions}));assert.ok(dimensions.left>=-1&&dimensions.right<=dimensions.viewport+1,JSON.stringify({width,...dimensions}));};
  const screenshot=async name=>{for(const width of [320,390,736])await fit(width);await fit(390);await setup.locator('.ac-phone').screenshot({path:path.join(__dirname,name)});};
  await setup.getByRole('heading',{name:'Create your household',exact:true}).waitFor();
  const original=await source();
  assert.equal((await state()).livesHere,false);assert.equal((await roster()).people.length,0,'Owner access must not automatically imply resident occupancy');
  await screenshot('household-setup-household.png');

  // Preserve an unfinished existing-household resident form through setup sessions.
  await setup.evaluate(()=>{window.ownerMobileSetup.close();window.ownerMobilePreview.navigate('people');});
  await old.locator('[data-pr-action="add-person"]').tap();
  await old.locator('[data-pr-form="add-person"] [name="name"]').fill('Ria draft');
  await old.locator('[data-pr-form="add-person"] [name="start"]').fill('2026-11-07');
  await old.locator('[data-pr-action="choose-room"][data-id="room-2"]').tap();
  await old.evaluate(()=>window.ownerMobileSetup.open());

  await action('continue').tap();assert.equal((await state()).step,0);assert.equal((await state()).created,false);assert.match(await setup.locator('[role="alert"]').innerText(),/household name/i);
  await field('name').pressSequentially('Maple House',{delay:10});assert.equal(await field('name').inputValue(),'Maple House');assert.equal(await field('name').evaluate(input=>document.activeElement===input),true,'Typing must retain focus through saved-state echoes');await action('continue').tap();await action('hi-route','fresh').tap();assert.equal((await state()).created,true);assert.equal((await state()).step,1);

  // Names are editable; empty and duplicate room lists cannot advance.
  const initialRoom=(await state()).rooms[0];await action('remove-room',initialRoom.id).tap();await action('continue').tap();assert.equal((await state()).step,1);assert.match(await setup.locator('[role="alert"]').innerText(),/at least one room/i);
  await action('add-room').tap();const room1=(await state()).rooms[0];await field('room:'+room1.id).fill('Room 1');
  await action('add-room').tap();const room2=(await state()).rooms[1];await field('room:'+room2.id).fill(' room 1 ');await action('continue').tap();assert.equal((await state()).step,1);assert.match(await setup.locator('[role="alert"]').innerText(),/different|already|duplicate/i);
  await field('room:'+room2.id).fill('Study');assert.equal((await state()).rooms[1].id,room2.id);await screenshot('household-setup-rooms.png');await action('continue').tap();assert.equal((await state()).step,2);

  // A resident can be entered without an account, and roommates share the room.
  await action('add-resident').tap();await action('save-resident').tap();assert.equal((await state()).residents.length,0);
  await field('name').pressSequentially('Jay',{delay:10});assert.equal(await field('name').inputValue(),'Jay');assert.equal(await field('name').evaluate(input=>document.activeElement===input),true);await action('choose-room',room1.id).tap();await field('start').fill('');await action('save-resident').tap();assert.equal((await state()).residents.length,0);
  await field('start').fill('2026-11-01');await action('save-resident').tap();let jay=(await state()).residents.find(p=>p.name==='Jay');assert.ok(jay);assert.equal((await state()).name,'Maple House','Editing a resident name must not rename the household');assert.equal((await roster()).accounts[jay.id],undefined);
  await action('add-resident').tap();await field('name').fill('Maya');await action('choose-room',room1.id).tap();await field('start').fill('2026-11-05');await action('save-resident').tap();let maya=(await state()).residents.find(p=>p.name==='Maya');assert.ok(maya);assert.equal(maya.roomId,jay.roomId,'A room may have multiple occupants');
  await action('edit-resident',jay.id).tap();await field('name').fill('Jay Lee');await action('save-resident').tap();assert.equal((await state()).residents.find(p=>p.name==='Jay Lee').id,jay.id,'Name correction retains resident identity');
  await screenshot('household-setup-residents.png');

  // Back and Save & exit retain the exact resident draft, room and date.
  await action('add-resident').tap();await field('name').fill('Lin draft');await action('choose-room',room2.id).tap();await field('start').fill('2026-11-12');await action('save-exit').tap();await setup.getByRole('heading',{name:'Continue your setup',exact:true}).waitFor();await action('resume').tap();
  assert.equal((await state()).view,'person');assert.equal(await field('name').inputValue(),'Lin draft');assert.equal(await field('start').inputValue(),'2026-11-12');assert.equal(await action('choose-room',room2.id).getAttribute('aria-pressed'),'true');
  await action('back').tap();await action('add-resident').tap();assert.equal(await field('name').inputValue(),'Lin draft');await action('back').tap();
  await action('back').tap();assert.equal((await state()).step,1);assert.equal(await field('room:'+room2.id).inputValue(),'Study');await action('remove-room',room1.id).tap();assert.equal((await state()).rooms.length,2,'Assigned rooms cannot be removed from under residents');await action('continue').tap();await action('back').tap();await action('back').tap();await action('back').tap();assert.equal((await state()).step,0);assert.equal(await field('name').inputValue(),'Maple House');

  // The owner joins the roster only by choice and needs occupancy details.
  await setup.getByRole('switch',{name:'I also live here',exact:true}).check();await action('continue').tap();await action('hi-route','fresh').tap();await action('continue').tap();await action('continue').tap();assert.equal((await state()).step,2);assert.match(await setup.locator('[role="alert"]').innerText(),/your room|move-in/i);
  await action('edit-resident','setup-owner').tap();await action('choose-room',room2.id).tap();await field('start').fill('2026-10-01');await action('save-resident').tap();assert.equal((await roster()).people.find(p=>p.id==='setup-owner').assignments[0].roomId,room2.id);assert.equal((await roster()).accounts['setup-owner'].email,'alex@example.invalid');
  await action('continue').tap();assert.equal((await state()).step,3);await screenshot('household-setup-invitations.png');assert.equal(await action('invite','setup-owner').count(),0);

  // Reuse the existing invitation UI in an isolated roster session.
  await action('invite',jay.id).tap();const invitation=setup.locator('[data-hs-invitation-container]');await invitation.getByRole('heading',{name:'Invite Jay Lee',exact:true}).waitFor();
  await setup.evaluate(()=>window.dispatchEvent(new CustomEvent('openai:set_globals',{detail:{globals:{widgetState:{modelContent:{householdSetup:window.ownerMobileSetup.getState()}}}}})));assert.equal(await invitation.getByRole('heading',{name:'Invite Jay Lee',exact:true}).isVisible(),true,'A saved setup-state echo must preserve the mounted invitation body');
  const session=await setup.evaluate(()=>window.ownerMobilePeople.getSessionState());assert.equal(session.people.length,3);assert.equal(session.invitations.length,1);const issued=session.invitations[0];assert.equal(issued.residentId,jay.id);assert.equal(Date.parse(issued.expiresAt)-Date.parse(issued.createdAt),7*86400000);assert.deepEqual(await source(),original,'Setup invitation must not mutate existing household data');
  await setup.evaluate((_element,peopleRooms)=>{peopleRooms.people[0].name='Unrelated saved-state update';window.dispatchEvent(new CustomEvent('openai:set_globals',{detail:{globals:{widgetState:{modelContent:{peopleRooms}}}}}));},original.peopleRooms);
  assert.equal((await setup.evaluate(()=>window.ownerMobilePeople.getSessionState())).people.find(p=>p.id===jay.id).name,'Jay Lee','An unrelated host People snapshot cannot replace the active setup invitation');assert.deepEqual(await source(),original);
  await invitation.locator('[data-pr-action="share-invitation"]').tap();assert.match(await invitation.innerText(),/simulated|preview/i);
  await invitation.locator('[data-pr-action="back"]').tap();assert.equal((await state()).step,3);assert.equal((await state()).view,'step');assert.equal(await setup.evaluate(()=>window.ownerMobilePeople.getSessionState()),null);assert.equal((await roster()).invitations[0].id,issued.id);
  await action('invite',jay.id).tap();assert.equal((await setup.evaluate(()=>window.ownerMobilePeople.getSessionState())).invitations.length,1,'Reopening retains the same invitation');
  const accepted=await setup.evaluate((_element,{token,id})=>window.ownerMobilePeople.acceptInvitation(token,{accountId:'new-jay-account',email:'jay@example.invalid',verified:true}),{token:issued.token,id:jay.id});assert.equal(accepted.ok,true);assert.equal(accepted.residentId,jay.id);
  await invitation.locator('[data-pr-action="back"]').tap();assert.equal((await roster()).accounts[jay.id].accountId,'new-jay-account');assert.equal((await roster()).accounts[maya.id],undefined);assert.equal((await roster()).invitations[0].status,'used');

  // Completion is not blocked by uninvited residents and opens its own empty Overview.
  await action('finish').tap();await setup.waitFor({state:'hidden'});const createdRootId=await old.evaluate(()=>window.ownerMobileHouseholds.getActiveRootId()),created=frame.locator('#'+createdRootId);await created.getByRole('heading',{name:'Overview',exact:true}).waitFor();const createdData=await old.evaluate(()=>window.ownerMobileHouseholds.getActivePreview().getExportData());assert.equal(createdData.household.name,'Maple House');assert.deepEqual(createdData.peopleRooms.people.map(person=>person.name),['Alex','Jay Lee','Maya']);assert.equal(createdData.peopleRooms.accounts[jay.id].accountId,'new-jay-account');assert.equal(createdData.peopleRooms.invitations[0].status,'used');assert.equal(createdData.periods.length,0);assert.equal(createdData.payments.records.length,0);assert.doesNotMatch(await created.locator('.ac-main').innerText(),/353\.72|584\.10|201\.86|151\.86/);await created.locator('.ac-phone').screenshot({path:path.join(__dirname,'household-setup-complete.png')});assert.deepEqual(await source(),original);
  await old.evaluate(()=>{window.ownerMobileHouseholds.switchTo('main');window.ownerMobilePreview.navigate('people');});await old.locator('[data-pr-form="add-person"]').waitFor();assert.equal(await old.locator('[data-pr-form="add-person"] [name="name"]').inputValue(),'Ria draft');assert.equal(await old.locator('[data-pr-form="add-person"] [name="start"]').inputValue(),'2026-11-07');assert.equal(await old.locator('[data-pr-action="choose-room"][data-id="room-2"]').getAttribute('aria-pressed'),'true');
  assert.deepEqual(await old.evaluate(()=>window.__setupEffects),[]);assert.deepEqual(errors,[]);

  // A nonresident owner may complete setup before any residents are added.
  const empty=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});empty.setDefaultTimeout(8000);empty.on('pageerror',error=>errors.push(error.message));await empty.addInitScript(freeze);await empty.goto(pathToFileURL(path.join(__dirname,'household-setup-preview-browser.html')).href);
  const emptyFrame=empty.frameLocator('iframe'),emptySetup=emptyFrame.locator('#owner-household-setup');await emptySetup.getByRole('heading',{name:'Create your household',exact:true}).waitFor();await emptySetup.locator('[data-hs-field="name"]').fill('Empty House');await emptySetup.locator('[data-hs-action="continue"]').tap();await emptySetup.locator('[data-hs-action="hi-route"][data-id="fresh"]').tap();for(let i=0;i<2;i++)await emptySetup.locator('[data-hs-action="continue"]').tap();await emptySetup.locator('[data-hs-action="finish"]').tap();await emptySetup.waitFor({state:'hidden'});const emptyId=await emptyFrame.locator('#owner-mobile-simple').evaluate(()=>window.ownerMobileHouseholds.getActiveRootId());await emptyFrame.locator('#'+emptyId).getByRole('heading',{name:'Overview',exact:true}).waitFor();assert.equal(await emptyFrame.locator('#'+emptyId).evaluate(()=>window.ownerMobileHouseholds.getActivePreview().getExportData().peopleRooms.people.length),0);assert.equal(await emptyFrame.locator('#'+emptyId).evaluate(()=>window.ownerMobileHouseholds.getActivePreview().getExportData().periods.length),0);await empty.close();assert.deepEqual(errors,[]);
  console.log('PASS: Household name/room/resident setup, optional owner occupancy, stable resident identity and roommates, exact Back/Save-and-resume drafts, isolated personal invitations and immediate verified acceptance, optional invitations at completion, truthful new-household roster, unchanged existing financial/People data and restored original draft, 320/390/736px layouts. No real authentication or messages.');
 }catch(error){
  const frame=page.frames().find(frame=>frame!==page.mainFrame());
  if(frame)try{const debug=await frame.evaluate(()=>({effects:window.__setupEffects,setup:window.ownerMobileSetup?.inspect(),session:window.ownerMobilePeople?.getSessionState(),html:document.getElementById('owner-household-setup')?.innerHTML}));console.error('SETUP DEBUG',JSON.stringify(debug));}catch{}
  console.error('RUNTIME ERRORS',errors);throw error;
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
