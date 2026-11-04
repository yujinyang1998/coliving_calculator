const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

// Local design contexts only; these checks never create live households or send invitations.
function freeze(){
 const OriginalDate=Date,fixed=Date.UTC(2026,10,1,4);
 window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};
 window.__householdSwitcherEffects=[];
 for(const [object,key]of [[navigator,'share'],[navigator.clipboard,'writeText'],[window,'open']])if(object)try{Object.defineProperty(object,key,{configurable:true,value:()=>{window.__householdSwitcherEffects.push(key);throw new Error('Unexpected external action: '+key);}});}catch{}
}

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 const page=await browser.newPage({viewport:{width:390,height:1100},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});
 const errors=[];page.setDefaultTimeout(10000);page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(freeze);
 try{
  await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
  const frame=page.frameLocator('iframe'),main=frame.locator('#owner-mobile-simple'),setup=frame.locator('#owner-household-setup');
  const contexts={main:{shell:main,bills:frame.locator('#owner-bills-proposal'),prefix:'ownerMobile'},fern:{shell:frame.locator('#owner-mobile-fern'),bills:frame.locator('#owner-bills-fern'),prefix:'ownerFern'}};
  const service=()=>main.evaluate(()=>window.ownerMobileHouseholds.getState());
  const setupState=()=>main.evaluate(()=>window.ownerMobileSetup.getState());
  const setupAction=(value,id)=>setup.locator(`[data-hs-action="${value}"]${id?`[data-id="${id}"]`:''}`);
  const setupField=name=>setup.locator(`[data-hs-field="${name}"]`);
  const navigate=(id,target)=>main.evaluate((_element,{api,target})=>window[api].navigate(target),{api:contexts[id].prefix+'Preview',target});
  const source=id=>main.evaluate((_element,prefix)=>{const d=window[prefix+'Preview'].getExportData();return {household:d.household,people:d.people,periods:d.periods,attendance:d.attendance,payments:d.payments,rules:d.householdRules,peopleRooms:window[prefix+'People'].getState()};},contexts[id].prefix);
  const addContext=async id=>{const descriptor=await main.evaluate((_element,id)=>window.ownerMobileHouseholds.inspect().contexts.find(context=>context.id===id),id);assert.ok(descriptor,'A finished household must be registered as an app');contexts[id]={shell:frame.locator('#'+descriptor.rootId),bills:frame.locator('#'+descriptor.billsRootId)};};
  const activeRoot=async id=>await contexts[id].bills.isVisible()?contexts[id].bills:contexts[id].shell;
  const currentDrawer=()=>frame.locator('[role="dialog"][aria-label="Household menu"]:visible');
  const openDrawer=async id=>{const root=await activeRoot(id);await root.locator('[data-action="menu"]').tap();const drawer=currentDrawer();await drawer.waitFor();return drawer;};
  const createButton=drawer=>drawer.locator('[data-hw-action="create"]');
  const expand=async drawer=>{const toggle=drawer.locator('[data-hw-action="toggle"]');if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.tap();await drawer.locator('[data-hw-list]').waitFor();};
  const switchTo=async(from,to)=>{const drawer=await openDrawer(from);assert.equal(await createButton(drawer).isVisible(),true);await expand(drawer);await drawer.locator(`[data-hw-action="switch"][data-hw-id="${to}"]`).tap();await contexts[to].shell.getByRole('heading',{name:'Overview',exact:true}).waitFor();assert.equal((await service()).activeId,to);assert.equal(await currentDrawer().count(),0);};
  const create=async id=>{const drawer=await openDrawer(id);await createButton(drawer).tap();await setup.getByRole('heading',{name:'Create your household',exact:true}).waitFor();assert.equal((await setupState()).name,'');assert.equal((await setupState()).step,0);assert.equal((await setupState()).finished,false);return main.evaluate(()=>window.ownerMobileSetup.getContextId());};
  const resume=async(origin,id)=>{const drawer=await openDrawer(origin);await expand(drawer);await drawer.locator(`[data-hw-action="resume"][data-hw-id="${id}"]`).tap();await setup.waitFor({state:'visible'});assert.equal(await main.evaluate(()=>window.ownerMobileSetup.getContextId()),id);};
  const fit=async(root,width)=>{await page.setViewportSize({width,height:1100});const dimensions=await root.evaluate(element=>{const phone=element.querySelector('.ac-phone,.bp-phone'),r=phone.getBoundingClientRect(),content=element.querySelector('.ac-main,.bp-main');return {left:r.left,right:r.right,viewport:innerWidth,scroll:content?.scrollWidth||0,client:content?.clientWidth||0};});assert.ok(dimensions.left>=-1&&dimensions.right<=dimensions.viewport+1,JSON.stringify({width,...dimensions}));assert.ok(dimensions.scroll<=dimensions.client+1,JSON.stringify({width,...dimensions}));};

  await main.getByRole('heading',{name:'Overview',exact:true}).waitFor();
  assert.equal(await main.evaluate(()=>Boolean(window.ownerMobileHouseholds&&window.ownerFernPreview)),true);
  assert.equal((await service()).activeId,'main');
  assert.equal(await contexts.fern.shell.isVisible(),false);
  const original={main:await source('main'),fern:await source('fern')};
  assert.equal(original.main.household.name,'Household');assert.equal(original.fern.household.name,'Fern House','Exports must identify their own household');
  const originalLegacy=await main.evaluate(()=>window.ownerMobileSetup.getLegacyState());
  const mainTotal=await main.locator('.ac-cost-value').innerText();
  await switchTo('main','fern');const fernTotal=await contexts.fern.shell.locator('.ac-cost-value').innerText();assert.notEqual(fernTotal,mainTotal,'The two household examples must have independently sourced costs');
  await switchTo('fern','main');

  // The selector is at the top of the left drawer; Create is always visible.
  let drawer=await openDrawer('main');
  const wrapper=drawer.locator('[data-hw-switcher]');assert.equal(await wrapper.count(),1);assert.equal(await createButton(drawer).innerText(),'Create household');
  const toggle=drawer.locator('[data-hw-action="toggle"]'),wasExpanded=await toggle.getAttribute('aria-expanded');await toggle.focus();await page.keyboard.press('Enter');assert.notEqual(await toggle.getAttribute('aria-expanded'),wasExpanded,'Enter must toggle the native household button');await expand(drawer);
  const selected=drawer.locator('[data-hw-action="switch"][data-hw-id="main"]');assert.match(await selected.innerText(),/Household[\s\S]*Owner/);assert.ok(await selected.getAttribute('aria-current')==='true'||await selected.getAttribute('aria-pressed')==='true','The selected household needs an accessible current state');
  for(const width of [320,390,736]){await fit(main,width);const bounds=await drawer.boundingBox(),phone=await main.locator('.ac-phone').boundingBox();assert.ok(bounds.x>=phone.x-1&&bounds.x+bounds.width<=phone.x+phone.width+1,'The household selector must stay inside the phone');assert.equal(await createButton(drawer).isVisible(),true);}await fit(main,390);
  await main.locator('.ac-phone').screenshot({path:path.join(__dirname,'household-switcher.png'),animations:'disabled'});
  await page.keyboard.press('Escape');assert.equal(await currentDrawer().count(),0);assert.equal(await main.locator('[data-action="menu"]').evaluate(element=>document.activeElement===element),true);

  // Independent resident drafts survive switching; returning enters latest Overview first.
  await navigate('main','people');await main.locator('[data-pr-action="add-person"]').tap();await main.locator('[data-pr-form="add-person"] [name="name"]').fill('Main resident draft');await main.locator('[data-pr-action="choose-room"][data-id="room-2"]').tap();await main.locator('[name="start"]').fill('2026-11-05');
  await switchTo('main','fern');await navigate('fern','people');await contexts.fern.shell.locator('[data-pr-action="add-person"]').tap();await contexts.fern.shell.locator('[data-pr-form="add-person"] [name="name"]').fill('Fern resident draft');await contexts.fern.shell.locator('[data-pr-action="choose-room"][data-id="room-3"]').tap();await contexts.fern.shell.locator('[name="start"]').fill('2026-11-09');
  await switchTo('fern','main');assert.match(await main.locator('.ac-cost-period').innerText(),/Sep–Oct/);await navigate('main','people');assert.equal(await main.locator('[name="name"]').inputValue(),'Main resident draft');assert.equal(await main.locator('[name="start"]').inputValue(),'2026-11-05');

  // Both Bills drawers use the same account-level switcher and retain their own forms.
  await navigate('main','bills');await contexts.main.bills.locator('.bp-heading [data-action="add"]').tap();await contexts.main.bills.locator('[name="amount-0"]').fill('64.12');
  await switchTo('main','fern');await navigate('fern','people');assert.equal(await contexts.fern.shell.locator('[name="name"]').inputValue(),'Fern resident draft');await navigate('fern','bills');await contexts.fern.bills.locator('.bp-heading [data-action="add"]').tap();await contexts.fern.bills.locator('[name="amount-0"]').fill('91.25');
  await switchTo('fern','main');await navigate('main','bills');assert.equal(await contexts.main.bills.locator('[name="amount-0"]').inputValue(),'64.12');drawer=await openDrawer('main');await expand(drawer);await contexts.main.bills.locator('.bp-phone').screenshot({path:path.join(__dirname,'household-switcher-bills.png'),animations:'disabled'});await drawer.getByRole('button',{name:'Close menu',exact:true}).tap();

  // Attendance and payment drafts remain scoped as well, without changing saved records.
  for(const [id,day,reason,amount]of [['main','2026-11-01','Main attendance draft','33.33'],['fern','2026-11-02','Fern attendance draft','22.22']]){
   if((await service()).activeId!==id)await switchTo((await service()).activeId,id);
   await navigate(id,'attendance');await contexts[id].shell.locator(`[data-action="date"][data-date="${day}"]`).tap();await contexts[id].shell.locator('[name="reason"]').fill(reason);
   await navigate(id,'payments');await contexts[id].shell.locator('[data-py-action="add-payment"]:visible').tap();await contexts[id].shell.locator('[data-py-payer="maya"]').tap();await contexts[id].shell.locator('[data-py-form="receive"] [name="amount"]').fill(amount);
  }
  await switchTo('fern','main');await navigate('main','attendance');assert.equal(await main.locator('[name="reason"]').inputValue(),'Main attendance draft');await navigate('main','payments');assert.equal(await main.locator('[data-py-form="receive"] [name="amount"]').inputValue(),'33.33');
  await switchTo('main','fern');await navigate('fern','attendance');assert.equal(await contexts.fern.shell.locator('[name="reason"]').inputValue(),'Fern attendance draft');await navigate('fern','payments');assert.equal(await contexts.fern.shell.locator('[data-py-form="receive"] [name="amount"]').inputValue(),'22.22');
  for(const id of ['main','fern'])assert.deepEqual(await source(id),original[id],'Unsaved work must not rewrite '+id+' household data');

  // Each creation gets a fresh context, while unfinished and completed setups remain available.
  await switchTo('fern','main');await navigate('main','bills');
  const cedarId=await create('main');await setupField('name').fill('Cedar House');await setupAction('continue').tap();await setupAction('hi-route','fresh').tap();await setupAction('continue').tap();await setupAction('add-resident').tap();await setupField('name').fill('Cedar resident draft');const cedarRoom=(await setupState()).rooms[0].id;await setupAction('choose-room',cedarRoom).tap();await setupField('start').fill('2026-11-06');await setupAction('save-exit').tap();await setup.waitFor({state:'hidden'});assert.equal(await contexts.main.bills.locator('[name="amount-0"]').inputValue(),'64.12');
  let registry=await service();assert.equal(registry.setups.length,1);assert.equal(registry.setups[0].id,cedarId);const cedarSnapshot=structuredClone(registry.setups[0].snapshot);assert.equal(cedarSnapshot.name,'Cedar House');assert.equal(cedarSnapshot.personDraft.name,'Cedar resident draft');

  await switchTo('main','fern');const birchId=await create('fern');assert.notEqual(birchId,cedarId);await setupField('name').fill('Birch House');await setupAction('continue').tap();await setupAction('hi-route','fresh').tap();await setupAction('continue').tap();await setupAction('add-resident').tap();await setupField('name').fill('Birch resident');const birchRoom=(await setupState()).rooms[0].id;await setupAction('choose-room',birchRoom).tap();await setupAction('save-resident').tap();await setupAction('continue').tap();const birchResident=(await setupState()).residents[0];
  await setupAction('invite',birchResident.id).tap();const invitation=setup.locator('[data-hs-invitation-container]');await invitation.getByRole('heading',{name:'Invite Birch resident',exact:true}).waitFor();
  const invitationState=await main.evaluate(()=>window.ownerMobilePeople.getSessionState());assert.equal(invitationState.people.length,1);assert.equal(invitationState.people[0].name,'Birch resident');assert.equal(invitationState.invitations[0].residentId,birchResident.id);assert.equal(invitationState.people.some(p=>p.name==='Cedar resident draft'),false);
  for(const id of ['main','fern'])assert.deepEqual(await source(id),original[id],'Setup invitations must preserve '+id+' original data');
  assert.deepEqual(await main.evaluate(()=>window.ownerMobileSetup.getLegacyState()),originalLegacy,'A registry setup must not replace the legacy standalone setup');
  await invitation.locator('[data-pr-action="share-invitation"]').tap();assert.match(await invitation.innerText(),/simulated|preview/i);await invitation.locator('[data-pr-action="back"]').tap();
  await setupAction('finish').tap();await setup.waitFor({state:'hidden'});await addContext(birchId);await contexts[birchId].shell.getByRole('heading',{name:'Overview',exact:true}).waitFor();assert.equal((await service()).activeId,birchId);assert.doesNotMatch(await contexts[birchId].shell.locator('.ac-main').innerText(),/353\.72|584\.10|201\.86|151\.86/);assert.equal(await main.evaluate(()=>window.ownerMobileHouseholds.getActivePreview().getExportData().periods.length),0);
  for(const width of [320,390,736])await fit(contexts[birchId].shell,width);await fit(contexts[birchId].shell,390);await contexts[birchId].shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'household-switcher-created.png')});
  registry=await service();assert.equal(registry.setups.length,2);assert.deepEqual(registry.setups.find(s=>s.id===cedarId).snapshot,cedarSnapshot);assert.equal(registry.setups.find(s=>s.id===birchId).snapshot.finished,true);

  drawer=await openDrawer(birchId);assert.equal(await createButton(drawer).isVisible(),true);await expand(drawer);assert.equal(await drawer.locator(`[data-hw-action="resume"][data-hw-id="${cedarId}"]`).isVisible(),true);assert.equal(await drawer.locator(`[data-hw-action="switch"][data-hw-id="${birchId}"]`).isVisible(),true);assert.equal(await drawer.locator(`[data-hw-action="resume"][data-hw-id="${birchId}"]`).count(),0);await contexts[birchId].shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'household-switcher-setups.png'),animations:'disabled'});await drawer.getByRole('button',{name:'Close menu',exact:true}).tap();
  await resume(birchId,cedarId);assert.equal((await setupState()).view,'person');assert.equal(await setupField('name').inputValue(),'Cedar resident draft');assert.equal(await setupField('start').inputValue(),'2026-11-06');assert.equal(await setupAction('choose-room',cedarRoom).getAttribute('aria-pressed'),'true');await setupAction('save-resident').tap();await setupAction('continue').tap();await setupAction('finish').tap();await setup.waitFor({state:'hidden'});await addContext(cedarId);await contexts[cedarId].shell.getByRole('heading',{name:'Overview',exact:true}).waitFor();assert.equal((await service()).activeId,cedarId);
  const finished=await service();assert.equal(finished.setups.find(s=>s.id===cedarId).snapshot.residents[0].name,'Cedar resident draft');assert.equal(finished.setups.find(s=>s.id===birchId).snapshot.residents[0].name,'Birch resident');
  await switchTo(cedarId,birchId);assert.deepEqual(await main.evaluate(()=>window.ownerMobileHouseholds.getActivePreview().getExportData().peopleRooms.people.map(person=>person.name)),['Birch resident']);
  const spruceId=await create(birchId);assert.ok(![cedarId,birchId].includes(spruceId));await setupField('name').fill('Spruce House');await setupAction('save-exit').tap();assert.equal((await service()).setups.length,3);assert.equal((await service()).setups.filter(s=>s.snapshot.finished).length,2);
  for(const id of ['main','fern'])assert.deepEqual(await source(id),original[id]);
  await switchTo(birchId,'fern');await navigate('fern','people');drawer=await openDrawer('fern');await expand(drawer);const account=drawer.getByRole('button',{name:'Account',exact:true});await account.scrollIntoViewIfNeeded();const accountBounds=await account.boundingBox(),phoneBounds=await contexts.fern.shell.locator('.ac-phone').boundingBox();assert.ok(accountBounds.y>=phoneBounds.y-1&&accountBounds.y+accountBounds.height<=phoneBounds.y+phoneBounds.height+1,'A longer household list must keep the remaining menu controls reachable inside the phone');await createButton(drawer).scrollIntoViewIfNeeded();assert.equal(await createButton(drawer).isVisible(),true);await drawer.getByRole('button',{name:'Close menu',exact:true}).scrollIntoViewIfNeeded();await drawer.getByRole('button',{name:'Close menu',exact:true}).tap();

  // Focused review entries must respect an already restored active household.
  const runStart=async name=>{const body=fs.readFileSync(path.join(__dirname,name),'utf8').replace(/^\s*<script>\s*|\s*<\/script>\s*$/g,'');await main.evaluate((_element,body)=>{const script=document.createElement('script');script.textContent=body;document.body.append(script);script.remove();},body);};
  await runStart('people-preview-start.html');assert.equal((await service()).activeId,'fern');assert.equal(await main.isVisible(),false,'A focused People entry must not unhide the other household');assert.equal(await contexts.fern.shell.isVisible(),true);assert.equal(await contexts.fern.shell.locator('[data-pr-form="add-person"] [name="name"]').inputValue(),'Fern resident draft');
  await runStart('household-switcher-preview-start.html');drawer=currentDrawer();assert.equal(await drawer.locator('[data-hw-switcher][data-hw-context="fern"]').isVisible(),true);assert.equal(await drawer.locator('[data-hw-list]').isVisible(),true);assert.equal(await createButton(drawer).isVisible(),true);assert.equal(await main.isVisible(),false);await drawer.getByRole('button',{name:'Close menu',exact:true}).tap();
  await runStart('household-setup-preview-start.html');await setup.waitFor({state:'visible'});for(const id of ['main','fern']){assert.equal(await contexts[id].shell.isVisible(),false);assert.equal(await contexts[id].bills.isVisible(),false);}await main.evaluate(()=>window.ownerMobileSetup.close());assert.equal((await service()).activeId,'fern');assert.equal(await contexts.fern.shell.isVisible(),true);assert.equal(await main.isVisible(),false);

  // The full combined app remains valid, bounded and uniquely namespaced.
  assert.deepEqual(await main.evaluate(()=>{const seen=new Set(),duplicates=[];for(const e of document.querySelectorAll('[id]')){if(seen.has(e.id))duplicates.push(e.id);seen.add(e.id);}return duplicates;}),[]);
  const saved=await main.evaluate(()=>window.ownerMobileHouseholdStore.inspect());assert.ok(saved.bytes<16000,'This exercised session must fit the preview state limit');assert.equal(saved.registry.activeId,'fern');assert.equal(saved.registry.setups.length,3);assert.ok(saved.contexts.main&&saved.contexts.fern,'Saving registry state must retain both household context snapshots');
  assert.ok(fs.statSync(path.join(__dirname,'owner-mobile.html')).size<1000000,'The combined inline preview must remain below 1 MB');
  assert.deepEqual(await main.evaluate(()=>window.__householdSwitcherEffects),[]);assert.deepEqual(errors,[]);
  console.log('PASS: Household selector in both drawers, current household and roles, independent full-app contexts/costs/drafts, persistent Create action, separate fresh/resumable/completed setups and invitations, original data protected, keyboard/return navigation, unique IDs and 320/390/736px layouts. No live households, authentication or messages.');
 }catch(error){
  console.error('RUNTIME ERRORS',errors);
  const frame=page.frames().find(f=>f!==page.mainFrame());if(frame)try{console.error('HOUSEHOLD DEBUG',JSON.stringify(await frame.evaluate(()=>({registry:window.ownerMobileHouseholds?.inspect(),setup:window.ownerMobileSetup?.inspect(),visible:[...document.querySelectorAll('[role="dialog"],#owner-household-setup')].filter(e=>e.getClientRects().length).map(e=>({id:e.id,html:e.innerHTML}))}))));}catch{}
  throw error;
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
