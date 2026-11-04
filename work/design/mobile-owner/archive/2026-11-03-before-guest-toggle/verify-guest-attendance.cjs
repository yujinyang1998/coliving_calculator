const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 try{
  const page=await browser.newPage({viewport:{width:390,height:1100},isMobile:true,hasTouch:true});
  await page.addInitScript(()=>{const OriginalDate=Date,fixed=Date.UTC(2026,10,3,4);window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
  const root=page.frameLocator('iframe').locator('#owner-mobile-simple');
  await root.locator('h1').waitFor();
  assert.equal(await root.evaluate(()=>typeof window.ownerMobilePreview.getSavedGuests),'function');
  const inspect=()=>root.evaluate(()=>window.ownerMobilePreview.inspectAttendance());
  await root.evaluate(()=>window.ownerMobilePreview.openAttendance('jay','2026-11-01'));
  const before=await inspect();
  await root.evaluate(()=>{
   window.__guestHydrationWrites=0;window.openai.setWidgetState=()=>{window.__guestHydrationWrites++;return Promise.resolve();};
   const context=window.ownerMobileHouseholdStore.getContext('main');
   const attendance={...context.attendance,attendanceCalendarVersion:2,layout:'bottom',noticeStyle:'minimal',month:'2026-11',resident:'jay',mode:'away',marking:'guests',guestCount:2,recordRanges:{jay:[['2026-11-01','2026-11-30',false]]},guestRanges:{jay:[['2026-11-03','2026-11-04',2]],alex:[],maya:[],lin:[]},drafts:[['2026-11:jay',{edits:{},guestEdits:{'2026-11-05':3},reason:'Guest dates checked with Jay'}]]};
   window.dispatchEvent(new CustomEvent('openai:set_globals',{detail:{globals:{widgetState:{modelContent:{...context,attendance}}}}}));
  });
  assert.equal(await root.evaluate(()=>window.__guestHydrationWrites),0,'Hydration must not write host state');
  let state=await inspect();
  assert.deepEqual(state.guests.jay,{'2026-11-03':2,'2026-11-04':2});
  assert.equal(state.marking,'guests');assert.equal(state.guestCount,2);assert.equal(state.guestAction,'set','Legacy positive counts default to Set guests');
  assert.equal(state.records.jay['2026-11-05'],false);
  assert.equal(await root.locator('[data-date="2026-11-05"]').getAttribute('data-guests'),'3');
  assert.equal(await root.locator('[name="reason"]').inputValue(),'Guest dates checked with Jay');
  assert.equal(await root.evaluate(()=>window.ownerMobilePreview.getSavedGuests().jay['2026-11-05']),undefined,'Draft guest count is not saved usage');
  await root.locator('[data-action="save"]').tap();
  state=await inspect();assert.equal(state.guests.jay['2026-11-05'],3);assert.equal(state.records.jay['2026-11-05'],false);
  const saved=await root.evaluate(()=>window.ownerMobileHouseholdStore.getContext('main').attendance);
  assert.deepEqual(saved.guestRanges.jay,[['2026-11-03','2026-11-04',2],['2026-11-05','2026-11-05',3]]);
  assert.deepEqual(state.audit.at(-1).guestChanges,[{date:'2026-11-05',before:0,after:3}]);
  assert.deepEqual(await root.evaluate(()=>window.ownerMobilePreview.getGuestSnapshot('2026-11-04','2026-11-05',['jay'])),{jay:{'2026-11-04':2,'2026-11-05':3}});
  await root.evaluate(()=>window.ownerMobilePreview.openAttendance('lin','2026-09-01'));
  assert.equal(await root.locator('[data-date="2026-09-24"]').isDisabled(),true);
  await root.locator('[data-date="2026-09-24"]').dispatchEvent('click');
  assert.equal((await inspect()).drafts.some(([id,draft])=>id==='2026-09:lin'&&Object.keys(draft.guestEdits).length),false);
  await root.locator('[data-date="2026-09-25"]').tap();
  assert.equal(await root.locator('[data-date="2026-09-25"]').getAttribute('data-guests'),'2');
  assert.equal((await inspect()).records.lin['2026-09-25'],undefined);
  await root.locator('[data-action="undo"]').tap();
  assert.equal(await root.locator('[data-date="2026-09-25"]').getAttribute('data-guests'),'0');
  await root.evaluate(()=>window.ownerMobilePreview.openAttendance('jay','2030-01-01'));
  state=await inspect();assert.equal(state.month,'2026-12');
  assert.equal(await root.locator('[data-date^="2027-"]:not(:disabled)').count(),0);
  assert.deepEqual(state.guests.jay,{'2026-11-03':2,'2026-11-04':2,'2026-11-05':3});
  assert.deepEqual(state.guests.alex,before.guests.alex);
  await root.evaluate(()=>window.ownerMobilePreview.openAttendance('jay','2026-11-01'));
  // Old Remove-count-zero UI state becomes explicit Clear mode, while zero
  // remains valid in saved/draft guest data to represent removal.
  const writesBefore=await root.evaluate(()=>window.__guestHydrationWrites);
  await root.evaluate(()=>{const context=window.ownerMobileHouseholdStore.getContext('main'),attendance={...context.attendance,month:'2026-11',resident:'jay',marking:'guests',guestCount:0,drafts:[['2026-11:jay',{edits:{},guestEdits:{'2026-11-03':0},reason:'Clear guest count confirmed with Jay'}]]};delete attendance.guestAction;window.dispatchEvent(new CustomEvent('openai:set_globals',{detail:{globals:{widgetState:{modelContent:{...context,attendance}}}}}));});
  state=await inspect();assert.equal(state.guestAction,'clear');assert.equal(state.guestCount,1);assert.equal(await root.locator('[data-action="guest-clear"]').getAttribute('aria-pressed'),'true');assert.equal(await root.locator('[data-action="guest-more"]').isVisible(),false);assert.equal(await root.locator('[data-date="2026-11-03"]').getAttribute('data-guests'),'0','Pending guest removal survives migration');assert.equal(state.guests.jay['2026-11-03'],2,'Migrating the UI mode cannot save a pending clear');assert.equal(await root.evaluate(()=>window.__guestHydrationWrites),writesBefore);
  await root.locator('[data-action="guest-set"]').tap();assert.equal((await inspect()).guestCount,1);assert.equal(await root.locator('[data-action="guest-less"]').isDisabled(),true);await root.locator('[data-action="guest-more"]').tap();await root.locator('[data-action="guest-more"]').tap();await root.locator('[data-action="guest-clear"]').tap();const draftsBefore=(await inspect()).drafts;assert.equal((await inspect()).guestCount,3);
  const writesBeforeExplicit=await root.evaluate(()=>window.__guestHydrationWrites);await root.evaluate(()=>{const context=window.ownerMobileHouseholdStore.getContext('main'),attendance={...context.attendance,guestAction:'clear',guestCount:3};window.dispatchEvent(new CustomEvent('openai:set_globals',{detail:{globals:{widgetState:{modelContent:{...context,attendance}}}}}));});assert.equal(await root.evaluate(()=>window.__guestHydrationWrites),writesBeforeExplicit);state=await inspect();assert.equal(state.guestAction,'clear');assert.equal(state.guestCount,3);assert.deepEqual(state.drafts,draftsBefore);await root.locator('[data-action="guest-set"]').tap();assert.equal((await inspect()).guestCount,3);const beforeRepeat=(await inspect()).drafts;await root.locator('[data-date="2026-11-05"]').tap();await root.locator('[data-date="2026-11-05"]').tap();assert.equal(await root.locator('[data-date="2026-11-05"]').getAttribute('data-guests'),'3');assert.deepEqual((await inspect()).drafts,beforeRepeat,'Repeated Set on a saved matching count adds no draft or Undo history');
  for(const width of [390,320,736,390]){
   await page.setViewportSize({width,height:1100});await page.waitForTimeout(250);
   const selection=await root.locator('[data-attendance-period-strip] .mp-slot[data-selected="true"]').getAttribute('data-strip-key');
   assert.equal(selection,(await inspect()).month,'Resizing must keep the month strip aligned with the displayed calendar');
   const box=await root.locator('.ac-main').evaluate(element=>({scroll:element.scrollWidth,client:element.clientWidth}));assert.ok(box.scroll<=box.client+1,JSON.stringify({width,...box}));
  }
  for(const width of [320,390,736,390]){await page.setViewportSize({width,height:1100});await root.locator('.ac-main').evaluate(element=>element.getBoundingClientRect().width);}
  await page.waitForTimeout(300);
  assert.equal(await root.locator('[data-attendance-period-strip] .mp-slot[data-selected="true"]').getAttribute('data-strip-key'),(await inspect()).month,'Rapid viewport changes must not select a month without navigating to it');
  assert.deepEqual(errors,[]);
  console.log('PASS: guest ranges/drafts hydrate without writes, legacy zero becomes Clear with positive Set count, explicit action/count and pending clears persist, repeated Set creates no Undo, guest-only Save preserves Away, saved-only snapshots, audit, tenancy gates/Undo and next-month clamp.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
