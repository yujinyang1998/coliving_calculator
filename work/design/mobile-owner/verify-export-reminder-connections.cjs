const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

// Public export seam + actual calendar/bell interactions, using fictional local data.
function freeze(){const Old=Date,now=Date.UTC(2026,10,2,4);window.Date=class extends Old{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}};}

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 const page=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true});page.setDefaultTimeout(8000);await page.addInitScript(freeze);
 const errors=[],failures=[];page.on('pageerror',error=>errors.push(error.message));
 const check=async(name,run)=>{try{await run();console.log('PASS: '+name);}catch(error){failures.push(name+': '+error.message);console.error('FAIL: '+name+'\n'+error.stack);}};
 try{
  await page.goto(pathToFileURL(path.join(__dirname,'index.html')).href);
  const frame=page.frameLocator('iframe'),shell=frame.locator('#owner-mobile-simple');await shell.getByRole('heading',{name:'Overview',exact:true}).waitFor();
  await check('Excel uses dated mutable participants, frozen per-charge snapshots and legacy fallback',async()=>{
   const result=await shell.evaluate(()=>{
    const people=[{id:'owner',name:'Owner',participates:false,isResident:false},{id:'early',name:'Early Resident',start:'2026-11-01',end:'2026-11-15'},{id:'late',name:'Late Resident',start:'2026-11-16',end:null},{id:'both',name:'Whole Period Resident',start:'2026-11-01',end:null}];
    const row=(category,start,end,participants)=>({category,start,end,cents:2000,inputCents:2000,paidCents:2000,payer:0,taxBasis:'inclusive',...(participants===undefined?{}:{participants})});
    const original={id:'dated',participants:[1,2,3],payer:0,start:'2026-11-01',end:'2026-11-30',rows:[row('Electricity','2026-11-01','2026-11-15',[1,3]),row('Water','2026-11-16','2026-11-30',[2,3])]};
    const legacy={id:'legacy',participants:[1,2,3],payer:0,rows:[row('Internet','2026-11-01','2026-11-30')]};
    const fresh={id:'fresh',participants:[0,1,2,3],payer:0,rows:[row('Electricity','2026-11-01','2026-11-15'),row('Water','2026-11-16','2026-11-30'),row('Gas','2026-11-15','2026-11-16')]};
    const metadata={key:'nov',label:'Nov',start:'2026-11-01',end:'2026-11-30'},snapshot={version:1,periods:[metadata],invoices:[{...original,periodKey:'nov'}, {...legacy,periodKey:'nov'}]};
    const data={people,periods:[{...metadata,published:true,changed:false,version:1,invoices:[structuredClone(original),structuredClone(legacy)],history:[snapshot]}],attendance:{records:{}},payments:{records:[],context:{periods:[]}}};
    // Later roster corrections must not reinterpret a retained allocation.
    people[1].end='2026-10-31';people[2].start='2026-12-01';const before=JSON.stringify(data),rows=window.ownerMobileSettingsExports.buildWorkbookRows(data);
    const pick=(values,type,id)=>values.Bills.filter(row=>row['Record type']===type&&row['Invoice ID']===id).map(row=>row['Participant IDs']);
    const frozen=pick(rows,'Retained published bill','dated'),publishedCopy=pick(rows,'Current saved bill','dated'),old=pick(rows,'Retained published bill','legacy');
    const unchanged=JSON.stringify(data)===before;
    const mutable={...structuredClone(data),people:[{id:'owner',name:'Owner',participates:false,isResident:false},{id:'early',name:'Early Resident',start:'2026-11-01',end:'2026-11-15'},{id:'late',name:'Late Resident',start:'2026-11-16',end:null},{id:'both',name:'Whole Period Resident',start:'2026-11-01',end:null}]};
    mutable.periods[0].published=false;mutable.periods[0].changed=false;mutable.periods[0].invoices=[fresh];mutable.periods[0].history=[];
    const mutableBefore=JSON.stringify(mutable),current=window.ownerMobileSettingsExports.buildWorkbookRows(mutable,['nov']);
    mutable.periods[0].published=true;mutable.periods[0].changed=true;const amendment=window.ownerMobileSettingsExports.buildWorkbookRows(mutable);
    return {frozen,publishedCopy,old,oldCurrent:pick(rows,'Current saved bill','legacy'),unchanged,current:pick(current,'Current saved bill','fresh'),currentUnchanged:JSON.stringify({...mutable,periods:[{...mutable.periods[0],published:false,changed:false}]})===mutableBefore,amendment:pick(amendment,'Current saved bill','fresh'),cents:current.Bills.map(row=>row['Bill amount (SGD)'])};
   });
   assert.deepEqual(result.frozen,['early, both','late, both'],'Each retained row must export its own frozen participant IDs');
   assert.deepEqual(result.publishedCopy,result.frozen,'Unchanged published current copies use their retained allocation, despite later tenancy corrections');
   assert.deepEqual(result.old,['early, late, both'],'Legacy snapshots retain original invoice participants without current-tenancy filtering');
   assert.deepEqual(result.oldCurrent,result.old,'The unchanged current copy of a legacy publication also retains its original participants');
   assert.deepEqual(result.current,['early, both','late, both','early, late, both'],'Mutable charge dates clip selected residents, include both boundary dates, and exclude the nonresident payer');
   assert.deepEqual(result.amendment,result.current);assert.equal(result.unchanged,true);assert.equal(result.currentUnchanged,true);assert.deepEqual(result.cents,[20,20,20]);
  });
  await check('Attendance reminders refresh saved remaining dates while retaining read state, groups and household isolation',async()=>{
   const items=()=>shell.evaluate(()=>window.ownerMobileNotifications.getItems()),panel=frame.getByRole('dialog',{name:'Notifications',exact:true});
   const other=await shell.evaluate(()=>({notifications:window.ownerFernNotifications.getItems(),attendance:window.ownerFernPreview.getExportData().attendance}));
   const initial=(await items()).find(item=>item.kind==='attendance');assert.equal(initial.target.person,'jay');assert.equal(initial.read,false);assert.equal(initial.target.firstDate,'2026-10-06');
   await shell.locator('[data-action="notifications"]').tap();await panel.locator(`[data-notification-id="${initial.id}"]`).tap();
   assert.equal((await items()).find(item=>item.id===initial.id).read,true);await shell.getByRole('heading',{name:'Attendance',exact:true}).waitFor();
   await shell.locator('[data-date="2026-10-10"]').tap();await shell.locator('[name="reason"]').fill('Confirmed the first five missing days');await shell.locator('[data-action="save"]').tap();
   const partial=(await items()).find(item=>item.id===initial.id);assert.equal(partial.id,initial.id);assert.equal(partial.read,true);assert.equal(partial.resolved,false);assert.equal(partial.detail,'Jay · 11–15 Oct','Reminder dates must reflect remaining saved blockers');assert.equal(partial.preview,'5 days were unconfirmed for this settlement.');assert.equal(partial.target.firstDate,'2026-10-11');
   await shell.locator('[data-action="notifications"]').tap();assert.equal(await panel.locator(`.np-attention [data-notification-id="${initial.id}"]`).count(),1);assert.equal(await panel.locator(`[data-notification-id="${initial.id}"]`).getAttribute('data-read'),'true');await panel.locator(`[data-notification-id="${initial.id}"]`).tap();
   await shell.locator('[data-action="fill-unknown"]').tap();await shell.locator('[name="reason"]').fill('Confirmed the remaining missing days');await shell.locator('[data-action="save"]').tap();
   const done=(await items()).find(item=>item.id===initial.id);assert.equal(done.resolved,true);assert.equal(done.read,true);assert.equal(done.title,'Attendance completed');
   await shell.locator('[data-action="notifications"]').tap();assert.equal(await panel.locator(`.np-attention [data-notification-id="${initial.id}"]`).count(),0);assert.equal(await panel.locator(`[data-notification-id="${initial.id}"]`).count(),1);assert.match(await panel.innerText(),/Recent updates/);await panel.locator('[data-notification-close]').tap();
   // Deliberately clearing a saved date reopens the same issue with one accurate target.
   await shell.locator('[data-date="2026-10-12"]').tap();await shell.locator('[name="reason"]').fill('One day needs checking again');await shell.locator('[data-action="save"]').tap();const reopened=(await items()).find(item=>item.id===initial.id);assert.equal(reopened.detail,'Jay · 12 Oct');assert.equal(reopened.preview,'1 day was unconfirmed for this settlement.');assert.equal(reopened.target.firstDate,'2026-10-12');assert.equal(reopened.resolved,false);assert.equal(reopened.read,true);
   assert.deepEqual(await shell.evaluate(()=>({notifications:window.ownerFernNotifications.getItems(),attendance:window.ownerFernPreview.getExportData().attendance})),other,'Saved attendance and read state must remain household-specific');
   await shell.locator('[data-action="notifications"]').tap();for(const width of [320,390,736]){await page.setViewportSize({width,height:1050});const bounds=await panel.evaluate(element=>{const rect=element.getBoundingClientRect();return {left:rect.left,right:rect.right,width:window.innerWidth};});assert.ok(bounds.left>=-1&&bounds.right<=bounds.width+1,JSON.stringify({width,...bounds}));}await panel.locator('[data-notification-close]').tap();
  });
  await check('Future-only attendance stays unresolved and visible without an unavailable jump',async()=>{
   await page.setViewportSize({width:390,height:1050});const bills=frame.locator('#owner-bills-proposal'),panel=frame.getByRole('dialog',{name:'Notifications',exact:true});
   const before=await shell.evaluate(()=>({history:window.ownerMobilePreview.getExportData().periods.map(period=>({key:period.key,history:period.history})),other:window.ownerFernPreview.getExportData().attendance}));
   await shell.evaluate(()=>{window.ownerMobilePreview.navigate('bills');window.ownerMobileBills.openInvoice({periodKey:'2026-10',invoiceId:'oct-utilities',category:'Electricity'});});await bills.getByRole('button',{name:'Edit Electricity',exact:true}).tap();await bills.locator('[data-form="edit"] [name="end"]').fill('2027-01-02');await bills.locator('[data-form="edit"] [data-action="save"]').tap();
   const mixed=await shell.evaluate(()=>window.ownerMobileNotifications.getItems().find(item=>item.kind==='attendance'));assert.equal(mixed.detail,'Jay · 12 Oct, 1 Nov–31 Dec');assert.equal(mixed.preview,'62 days were unconfirmed for this settlement.');assert.equal(mixed.target.firstDate,'2026-10-12');assert.equal(mixed.resolved,false);assert.equal(mixed.deferred,false);
   for(const month of ['2026-10','2026-11','2026-12']){await shell.evaluate((_element,month)=>window.ownerMobilePreview.openAttendance('jay',month+'-01'),month);await shell.locator('[data-action="fill-unknown"]').tap();await shell.locator('[name="reason"]').fill('Confirmed available dates before future-only reminder');await shell.locator('[data-action="save"]').tap();}
   const future=await shell.evaluate(()=>window.ownerMobileNotifications.getItems().find(item=>item.kind==='attendance'));assert.equal(future.id,mixed.id);assert.equal(future.read,true);assert.equal(future.resolved,false);assert.equal(future.deferred,true);assert.equal(future.target.firstDate,null);assert.equal(future.detail,'Jay · Further dates are not yet available');assert.equal(future.actionLabel,'Dates not yet available');assert.doesNotMatch(future.detail+future.preview,/Jan|2027|12 Oct/);
   await shell.locator('[data-action="notifications"]').tap();const row=panel.locator(`.np-attention [data-notification-id="${future.id}"]`);assert.equal(await row.count(),1);assert.equal(await row.isDisabled(),true);assert.match(await row.innerText(),/Further dates are not yet available/);await panel.locator('[data-notification-close]').tap();
   const after=await shell.evaluate(()=>({history:window.ownerMobilePreview.getExportData().periods.map(period=>({key:period.key,history:period.history})),other:window.ownerFernPreview.getExportData().attendance,end:window.ownerMobilePreview.getExportData().periods.find(period=>period.key==='2026-10').invoices.find(invoice=>invoice.id==='oct-utilities').rows[0].end,missing:window.ownerMobilePreview.getAttendanceBlockers(window.ownerMobileBills.getNotificationContext().attendanceScopes).find(item=>item.id==='jay').missing}));assert.deepEqual(after.history,before.history);assert.deepEqual(after.other,before.other);assert.equal(after.end,'2027-01-02','Future service records stay stored');assert.deepEqual(after.missing,['2027-01-01','2027-01-02']);
  });
  assert.deepEqual(errors,[]);assert.deepEqual(failures,[],'Connection regressions must all pass');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
