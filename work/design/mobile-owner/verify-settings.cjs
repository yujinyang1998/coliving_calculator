const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawnSync}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

const preview=pathToFileURL(path.join(__dirname,'settings-preview-browser.html')).href;

// Read the actual downloaded Office document independently of the export helper.
function readWorkbook(buffer){
 const source=`import io,json,sys,zipfile,xml.etree.ElementTree as E
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
n={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main','r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
rels={r.attrib['Id']:r.attrib['Target'] for r in E.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
strings=[]
if 'xl/sharedStrings.xml' in z.namelist():
 strings=[''.join(s.itertext()) for s in E.fromstring(z.read('xl/sharedStrings.xml'))]
result={}
for sheet in E.fromstring(z.read('xl/workbook.xml')).find('s:sheets',n):
 target=rels[sheet.attrib['{'+n['r']+'}id']]
 target=target.lstrip('/') if target.startswith('/') else 'xl/'+target
 rows=[]
 for row in E.fromstring(z.read(target)).findall('.//s:sheetData/s:row',n):
  values=[]
  for cell in row:
   address=cell.attrib['r'];letters=''.join(c for c in address if c.isalpha());index=0
   for letter in letters:index=index*26+ord(letter)-64
   while len(values)<index:values.append('')
   kind=cell.attrib.get('t');v=cell.find('s:v',n)
   if kind=='inlineStr':value=''.join(cell.find('s:is',n).itertext())
   elif kind=='s':value=strings[int(v.text)]
   elif v is None:value=''
   elif kind=='b':value=v.text=='1'
   else:
    try:value=float(v.text);value=int(value) if value.is_integer() else value
    except (TypeError,ValueError):value=v.text
   values[index-1]=value
  rows.append(values)
 result[sheet.attrib['name']]=rows
print(json.dumps(result))`;
 const result=spawnSync(process.env.PYTHON||'python',['-c',source],{input:buffer,maxBuffer:8*1024*1024});
 assert.equal(result.status,0,result.stderr?.toString());
 return JSON.parse(result.stdout.toString());
}

async function downloadBytes(page,click){
 const pending=page.waitForEvent('download',{timeout:30000});
 await click();let download;
 try{download=await pending;}catch(error){
  const status=await page.frameLocator('iframe').locator('[data-st-export-status],[role="alert"]').allTextContents();
  throw new Error(error.message+'; export UI: '+JSON.stringify(status)+'; failed requests: '+JSON.stringify(page.settingsFailedRequests||[]));
 }
 assert.equal(await download.failure(),null);
 const stream=await download.createReadStream(),chunks=[];
 for await(const chunk of stream)chunks.push(chunk);
 return {name:download.suggestedFilename(),bytes:Buffer.concat(chunks)};
}

const cents=value=>Math.round(Number(value||0)*100);
function verifyFinancialRows(data,rows){
 assert.deepEqual(Object.keys(rows),['Bills','Attendance','Settlements','Payments']);
 const transfers=rows.Payments.filter(row=>row['Record type']==='Payment');
 assert.equal(transfers.length,data.payments.records.length,'Every real transfer appears once, irrespective of allocation count');
 assert.equal(new Set(transfers.map(row=>row['Payment ID'])).size,transfers.length);
 for(const payment of data.payments.records){
  const row=transfers.find(item=>item['Payment ID']===payment.id);
  assert.ok(row,payment.id);assert.equal(cents(row['Amount (SGD)']),payment.amountCents);
  assert.equal(cents(row['Received amount (SGD)']),payment.status==='confirmed'?payment.amountCents:0,'Pending and reversed reports are not received money');
  const allocations=rows.Payments.filter(item=>item['Record type']==='Allocation'&&item['Payment ID']===payment.id);
  assert.equal(allocations.length,payment.allocations.length);
  assert.equal(rows.Payments.filter(item=>item['Record type']==='Status history'&&item['Payment ID']===payment.id).length,payment.history.length);
  for(const allocation of payment.allocations){
   const item=allocations.find(row=>row['Obligation ID']===allocation.obligationId);
   assert.ok(item,allocation.obligationId);assert.equal(cents(item['Allocation amount (SGD)']),allocation.amountCents);
   assert.ok(item['Amount (SGD)']===''||item['Amount (SGD)']===undefined,'Allocation rows must not repeat the full transfer amount');
  }
 }
 for(const obligation of data.payments.context.periods.flatMap(period=>period.obligations)){
  const row=rows.Settlements.find(item=>item['Record type']==='Published obligation'&&item['Obligation ID']===obligation.id);
  assert.ok(row,obligation.id);
  const applied=status=>data.payments.records.filter(payment=>payment.status===status).reduce((sum,payment)=>sum+payment.allocations.filter(allocation=>allocation.obligationId===obligation.id).reduce((total,allocation)=>total+allocation.amountCents,0),0);
  assert.equal(cents(row['Published amount (SGD)']),obligation.amountCents);
  assert.equal(cents(row['Confirmed receipts (SGD)']),applied('confirmed'));
  assert.equal(cents(row['Pending reports (SGD)']),applied('pending'));
  assert.equal(cents(row['Outstanding (SGD)']),obligation.amountCents-applied('confirmed'));
 }
 const saved=Object.entries(data.attendance.records).flatMap(([resident,dates])=>Object.entries(dates).filter(([,value])=>typeof value==='boolean').map(([date,present])=>({resident,date,present})));
 assert.equal(rows.Attendance.length,saved.length,'Unknown dates and unsaved edits must not become invented Present records');
 for(const day of saved){
  const row=rows.Attendance.find(item=>item['Resident ID']===day.resident&&item.Date===day.date);
  assert.ok(row,day.resident+' '+day.date);assert.equal(row.Present,day.present);assert.equal(row.Attendance,day.present?'Present':'Away');
 }
 const current=rows.Bills.filter(row=>row['Record type']==='Current saved bill');
 for(const period of data.periods){
  const total=period.invoices.reduce((sum,invoice)=>sum+invoice.rows.reduce((subtotal,row)=>subtotal+row.cents,0),0);
  assert.equal(current.filter(row=>row['Period key']===period.key).reduce((sum,row)=>sum+cents(row['Bill amount (SGD)']),0),total,'Current bill totals must reconcile independently of retained snapshots');
 }
 const currentOctober=current.filter(row=>row['Period key']==='2026-10');
 assert.equal(currentOctober.reduce((sum,row)=>sum+cents(row['Bill amount (SGD)']),0),58410);
 assert.equal(currentOctober.some(row=>row.Category==='Gas'),false,'A missing bill must not be exported as a zero-value bill');
}

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 const errors=[];
 const create=async(width=390,url=preview)=>{
  const page=await browser.newPage({viewport:{width,height:1050},isMobile:true,hasTouch:true,acceptDownloads:true,ignoreHTTPSErrors:true});
  page.settingsFailedRequests=[];page.on('requestfailed',request=>page.settingsFailedRequests.push({url:request.url(),reason:request.failure()?.errorText}));
  page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
   const OriginalDate=Date,fixed=Date.UTC(2026,9,31,4);
   window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};
   window.__settingsPermissionRequests=0;
   window.__settingsPushSubscriptions=0;
   if(window.Notification)window.Notification.requestPermission=()=>{window.__settingsPermissionRequests++;throw new Error('A design preview must not request real notification permission');};
   if(window.PushManager)window.PushManager.prototype.subscribe=()=>{window.__settingsPushSubscriptions++;throw new Error('A design preview must not subscribe to real push notifications');};
  });
  await page.goto(url);
  const frame=page.frameLocator('iframe'),shell=frame.locator('#owner-mobile-simple'),bills=frame.locator('#owner-bills-proposal');
  const state=()=>shell.evaluate(()=>window.ownerMobileSettings.getState());
  const settle=()=>shell.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const navigate=async target=>{await shell.evaluate((_element,target)=>window.ownerMobilePreview.navigate(target),target);await settle();};
  const settings=()=>shell.locator('[data-st-action="appearance"]').first();
  const openSettings=async()=>{
   const source=await bills.isVisible()?bills:shell;
   await source.locator('[data-action="menu"]').tap();
   const menu=frame.locator('[role="dialog"][aria-label="Household menu"]:visible');
   await menu.getByRole('button',{name:'Settings',exact:true}).tap();
   await settings().waitFor();await settle();
  };
  const click=action=>shell.locator(`[data-st-action="${action}"]:visible`).tap();
  const fit=async()=>{
   const bounds=await shell.evaluate(root=>{const main=root.querySelector('.ac-main'),phone=root.querySelector('.ac-phone'),rect=phone.getBoundingClientRect();return {scroll:main.scrollWidth,client:main.clientWidth,left:rect.left,right:rect.right,viewport:window.innerWidth};});
   assert.ok(bounds.scroll<=bounds.client+1,JSON.stringify({width,...bounds}));
   assert.ok(bounds.left>=-1&&bounds.right<=bounds.viewport+1,JSON.stringify({width,...bounds}));
  };
  await settings().waitFor();
  return {page,frame,shell,bills,state,settle,navigate,settings,openSettings,click,fit};
 };
 try{
  const t=await create();
  assert.equal(await t.shell.locator('h1').textContent(),'Settings');
  assert.equal((await t.state()).appearance,'system');
  assert.equal((await t.state()).phoneState,'off');
  assert.deepEqual((await t.state()).topics,{payments:true,attendance:true,settlements:true});
  assert.equal(await t.shell.locator('[data-st-action="topic"]').count(),3);
  assert.equal(await t.shell.locator('[data-st-action="set-policy"],[data-st-action="expected-bills"]').count(),0);

  // Reach the same page from each existing destination, including the separate Bills root.
  for(const target of ['overview','bills','attendance','payments']){await t.navigate(target);await t.openSettings();assert.equal(await t.shell.locator('h1').textContent(),'Settings');}
  await t.shell.locator('[data-action="menu"]').tap();
  const menu=t.frame.locator('[role="dialog"][aria-label="Household menu"]:visible');
  assert.equal(await menu.getByRole('button',{name:'Household rules',exact:true}).count(),1);
  assert.equal(await menu.getByRole('button',{name:'Settings',exact:true}).count(),1);
  await t.page.keyboard.press('Escape');

  // A real color change covers the entire product and survives navigation to Bills.
  const colors=()=>t.shell.evaluate(()=>['owner-mobile-simple','owner-bills-proposal'].map(id=>getComputedStyle(document.getElementById(id).querySelector('.ac-phone,.bp-phone')).backgroundColor));
  await t.shell.locator('[data-st-action="appearance"][data-value="light"]').tap();const light=await colors();
  await t.shell.locator('[data-st-action="appearance"][data-value="dark"]').tap();const dark=await colors();
  assert.ok(light.every((value,index)=>value!==dark[index]),'Both the shared app and Bills must visibly change appearance');
  await t.navigate('bills');assert.equal((await t.state()).appearance,'dark');assert.deepEqual(await colors(),dark);
  await t.openSettings();await t.shell.locator('[data-st-action="appearance"][data-value="system"]').tap();
  await t.page.emulateMedia({colorScheme:'light'});await t.settle();assert.deepEqual(await colors(),light);
  await t.page.emulateMedia({colorScheme:'dark'});await t.settle();assert.deepEqual(await colors(),dark);
  assert.equal((await t.state()).appearance,'system');
  await t.page.emulateMedia({colorScheme:'light'});await t.settle();

  // Personal phone categories retain their values without changing the full bell history.
  const notifications=()=>t.shell.evaluate(()=>window.ownerMobileNotifications.getItems());
  const initialNotices=await notifications();
  await t.shell.locator('[data-st-action="topic"][data-topic="payments"]').tap();
  assert.equal((await t.state()).topics.payments,false);
  await t.shell.locator('[data-action="notifications"]').tap();
  assert.equal(await t.shell.locator('.np-panel').isVisible(),true);assert.deepEqual(await notifications(),initialNotices);
  await t.shell.locator('[data-notification-close]').tap();
  await t.navigate('payments');await t.openSettings();
  assert.equal((await t.state()).topics.payments,false);assert.equal((await t.state()).topics.attendance,true);
  await t.shell.locator('[data-st-action="topic"][data-topic="payments"]').tap();

  // Phone setup is a local design fixture; it never requests real browser permission.
  const phoneToggle=()=>t.shell.getByRole('switch',{name:'Phone notifications',exact:true});
  const initialTopics=(await t.state()).topics;
  assert.equal(await t.shell.locator('[data-st-action="preview"],[data-st-action="preview-target"]').count(),0);
  assert.equal(await phoneToggle().getAttribute('data-st-action'),'phone-toggle');
  assert.equal(await phoneToggle().getAttribute('aria-checked'),'false');
  assert.match(await t.shell.locator('[data-st-phone-state]').innerText(),/Off/);
  await phoneToggle().tap();assert.equal((await t.state()).phoneState,'on');assert.equal(await phoneToggle().getAttribute('aria-checked'),'true');
  await phoneToggle().tap();assert.equal((await t.state()).phoneState,'off');assert.equal(await phoneToggle().getAttribute('aria-checked'),'false');
  await phoneToggle().focus();await t.page.keyboard.press('Space');assert.equal((await t.state()).phoneState,'on');
  await phoneToggle().focus();await t.page.keyboard.press('Enter');assert.equal((await t.state()).phoneState,'off');
  await phoneToggle().focus();await t.page.keyboard.press('Enter');assert.equal((await t.state()).phoneState,'on');
  await t.shell.locator('[data-action="notifications"]').tap();await t.shell.locator('[data-notification-close]').tap();
  assert.equal(await phoneToggle().getAttribute('aria-checked'),'true');assert.deepEqual(await notifications(),initialNotices);
  await t.navigate('bills');await t.openSettings();assert.equal((await t.state()).phoneState,'on');assert.equal(await phoneToggle().getAttribute('aria-checked'),'true');
  await phoneToggle().tap();assert.equal((await t.state()).phoneState,'off');assert.deepEqual((await t.state()).topics,initialTopics,'The master switch must preserve category choices');
  for(const [phoneState,copy]of [['setup-required',/Home Screen/],['blocked',/Blocked/],['unsupported',/Not supported/],['error',/could not finish/]]){
   await t.shell.evaluate((_element,state)=>window.ownerMobileSettings.setPhoneState(state),phoneState);
   assert.match(await t.shell.locator('[data-st-phone-state]').innerText(),copy);
   assert.equal(await phoneToggle().getAttribute('aria-checked'),'false');
   assert.equal(await phoneToggle().isDisabled(),phoneState!=='error');
   assert.equal(await t.shell.locator('[data-action="notifications"]').isEnabled(),true);
   if(['setup-required','blocked'].includes(phoneState)){
    const help=t.shell.locator('[data-st-action="phone-help"]');await help.tap();
    const dialog=t.shell.locator('[data-st-dialog]');assert.equal(await dialog.isVisible(),true);
    assert.match(await dialog.innerText(),phoneState==='setup-required'?/Share[\s\S]*Add to Home Screen/:/browser[\s\S]*settings/);
    assert.equal(await t.shell.locator('.ac-content').evaluate(element=>element.inert),true);
    await t.page.keyboard.press('Escape');assert.equal(await dialog.count(),0);
    assert.equal(await help.evaluate(button=>button===document.activeElement),true);
    await help.tap();await t.shell.locator('[data-st-close]').tap();assert.equal(await dialog.count(),0);
    assert.equal(await help.evaluate(button=>button===document.activeElement),true);
   }
  }
  await phoneToggle().tap();assert.equal((await t.state()).phoneState,'on','The switch can retry the simulated failed state');
  await phoneToggle().tap();assert.equal((await t.state()).phoneState,'off');
  assert.deepEqual((await t.state()).topics,initialTopics);
  for(const width of [320,390,736]){await t.page.setViewportSize({width,height:1050});await t.settle();await t.fit();}
  await t.page.setViewportSize({width:390,height:1050});await t.settle();
  await t.shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'settings.png')});

  // The export includes real saved source records, rather than summaries of the visible screen.
  const source=()=>t.shell.evaluate(()=>window.ownerMobilePreview.getExportData());
  const workbookRows=(data,keys=null)=>t.shell.evaluate((_element,{data,keys})=>window.ownerMobileSettingsExports.buildWorkbookRows(data,keys),{data,keys});
  const data=await source(),rows=await workbookRows(data);
  verifyFinancialRows(data,rows);
  const maya=data.payments.records.find(payment=>payment.fromId==='maya'&&payment.toId==='alex'&&payment.status==='pending'&&payment.allocations.length===2);
  assert.ok(maya);assert.equal(maya.amountCents,10000);
  for(const keys of [['sample-2026-08'],['sample-2026-08','2026-09']]){
   const selected=await workbookRows(data,keys),paymentRows=selected.Payments.filter(row=>row['Payment ID']===maya.id);
   assert.equal(paymentRows.filter(row=>row['Record type']==='Payment').length,1,'A payment spanning selected periods must not be duplicated');
   assert.deepEqual(paymentRows.filter(row=>row['Record type']==='Allocation').map(row=>cents(row['Allocation amount (SGD)'])),[2000,8000],'Export every allocation of an included transfer, including allocations outside the selected range');
   assert.equal(paymentRows.filter(row=>row['Record type']==='Status history').length,maya.history.length);
   assert.equal(cents(paymentRows.find(row=>row['Record type']==='Payment')['Received amount (SGD)']),0);
   assert.ok(selected.Bills.every(row=>keys.includes(row['Period key'])));
  }

  // Retained versions remain distinct even when the same invoice identity is reused.
  const versioned=structuredClone(data),period=versioned.periods.find(item=>item.key==='2026-09');
  assert.ok(period.history.length);
  period.history.push({...structuredClone(period.history.at(-1)),version:2});
  const versionRows=await workbookRows(versioned,['2026-09']);
  const versions=new Set(versionRows.Bills.filter(row=>row['Record type']==='Retained published bill').map(row=>Number(row['Published version'])));
  assert.ok(versions.has(1)&&versions.has(2),'Retained published versions must not collapse into the current bill');
  const future=structuredClone(data),futurePeriod={...structuredClone(future.periods.at(-1)),key:'2028-01',allowed:false,history:[]};
  future.periods.push(futurePeriod);
  assert.ok((await workbookRows(future)).Bills.some(row=>row['Period key']==='2028-01'),'All history must retain stored records outside the current picker window');
  const rejectedScope=await t.shell.evaluate((_element,data)=>{try{window.ownerMobileSettingsExports.buildWorkbookRows(data,['2028-01']);return false;}catch{return true;}},future);
  assert.equal(rejectedScope,true,'Unavailable future periods must not be selected by bypassing the picker');

  // Typing a bill or calendar draft does not export it as saved household data.
  await t.navigate('bills');
  await t.bills.evaluate(()=>window.ownerMobileBills.choosePeriod('2026-10'));
  await t.bills.locator('.bp-heading [data-action="add"]').tap();
  await t.bills.locator('[name="amount-0"]').fill('999.99');
  assert.deepEqual((await source()).periods,data.periods);
  await t.navigate('attendance');
  await t.shell.evaluate(()=>window.ownerMobilePreview.openAttendance('jay','2026-10-06'));
  await t.shell.locator('[data-mode-switch]').uncheck();
  await t.shell.locator('[data-date="2026-10-06"]').tap();
  assert.deepEqual((await source()).attendance,data.attendance);
  await t.openSettings();

  await t.click('export-workbook');
  assert.equal((await t.state()).exportDraft.range,'all');
  await t.shell.evaluate(()=>{window.__settingsOriginalDownload=window.ownerMobileSettingsExports.downloadWorkbook;window.ownerMobileSettingsExports.downloadWorkbook=async()=>({downloadInitiated:false,error:'Example download unavailable'});});
  await t.click('download-workbook');
  assert.match(await t.shell.locator('[role="alert"]:visible').innerText(),/Example download unavailable/);
  assert.equal(await t.shell.locator('[data-st-export-status]').count(),0,'Failed setup must not announce a successful download');
  await t.shell.evaluate(()=>{window.ownerMobileSettingsExports.downloadWorkbook=window.__settingsOriginalDownload;delete window.__settingsOriginalDownload;});
  const exported=await downloadBytes(t.page,()=>t.click('download-workbook'));
  assert.match(exported.name,/\.xlsx$/i);
  const actual=readWorkbook(exported.bytes);
  assert.deepEqual(Object.keys(actual),['Bills','Attendance','Settlements','Payments']);
  const actualRows=Object.fromEntries(Object.entries(actual).map(([name,[headers,...items]])=>[name,items.map(values=>Object.fromEntries(headers.map((header,index)=>[header,values[index]??''])))]));
  verifyFinancialRows(data,actualRows);
  await t.shell.locator('[data-st-action="export-range"][data-value="selected"]').tap();
  assert.equal(await t.shell.locator('[data-st-action="download-workbook"]').isDisabled(),true);
  for(const key of ['sample-2026-08','2026-09'])await t.shell.locator(`[data-st-action="period"][data-key="${key}"]`).tap();
  const selectedExport=await downloadBytes(t.page,()=>t.click('download-workbook'));
  const selectedActual=readWorkbook(selectedExport.bytes),[paymentHeaders,...paymentValues]=selectedActual.Payments;
  const selectedPayments=paymentValues.map(values=>Object.fromEntries(paymentHeaders.map((header,index)=>[header,values[index]??''])));
  assert.equal(selectedPayments.filter(row=>row['Record type']==='Payment'&&row['Payment ID']===maya.id).length,1);
  assert.deepEqual(selectedPayments.filter(row=>row['Record type']==='Allocation'&&row['Payment ID']===maya.id).map(row=>cents(row['Allocation amount (SGD)'])),[2000,8000]);
  await t.shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'settings-export.png')});
  for(const width of [320,390,736]){await t.page.setViewportSize({width,height:1050});await t.settle();await t.fit();}
  await t.click('back');
  const beforeJSON=await source();
  const full=await downloadBytes(t.page,()=>t.click('export-full'));
  assert.match(full.name,/\.json$/i);assert.deepEqual(JSON.parse(full.bytes.toString('utf8')),beforeJSON,'Full data always includes the complete saved source, irrespective of selected Excel periods');

  assert.deepEqual(await t.shell.evaluate(()=>({permission:window.__settingsPermissionRequests,push:window.__settingsPushSubscriptions})),{permission:0,push:0});
  await t.page.close();
  // Historical comparisons retain independent Settings state and unique dialogs/IDs.
  for(const comparison of [
   {file:'notification-options-preview.html',wrapper:'owner-notification-designs',keys:['compact','grouped','preview'],root:key=>'owner-mobile-'+key,prefix:'ownerNotification',candidate:'notificationCandidate'},
   {file:'payment-action-options-preview.html',wrapper:'owner-payment-action-designs',keys:['header','floating','strip'],root:key=>'owner-payment-action-'+key,prefix:'ownerPayment',candidate:'paymentActionCandidate'}
  ]){
   const page=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});
   page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));
   await page.addInitScript(()=>{const OriginalDate=Date,fixed=Date.UTC(2026,9,31,4);window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};});
   await page.goto(pathToFileURL(path.join(__dirname,comparison.file)).href);
   const frame=page.frameLocator('iframe'),wrapper=frame.locator('#'+comparison.wrapper);
   const variants=comparison.keys.map(key=>({key,id:comparison.root(key),api:comparison.prefix+key[0].toUpperCase()+key.slice(1)+'Settings',preview:comparison.prefix+key[0].toUpperCase()+key.slice(1)+'Preview'}));
   for(const variant of variants){
    const root=wrapper.locator('#'+variant.id);
    await root.evaluate((_element,api)=>window[api].navigate('settings'),variant.preview);
    assert.equal(await root.evaluate((_element,api)=>window[api].getState().appearance,variant.api),'system');
   }
   const first=variants[0],root=wrapper.locator('#'+first.id);
   await wrapper.evaluate((element,id)=>{const chosen=document.getElementById(id).closest('[data-variant]');for(const section of element.querySelectorAll(':scope > [data-variant]'))section.hidden=section!==chosen;},first.id);
   await root.locator('[data-st-action="appearance"][data-value="dark"]').tap();
   await root.locator('[data-st-action="topic"][data-topic="payments"]').tap();
   for(const variant of variants){
    const state=await wrapper.locator('#'+variant.id).evaluate((_element,api)=>window[api].getState(),variant.api);
    assert.equal(state.appearance,variant===first?'dark':'system');assert.equal(state.topics.payments,variant!==first);
   }
   const restored=variants.at(-1);
   await wrapper.evaluate((_element,{api,key,candidate})=>{const settings=window[api].getState();settings.appearance='light';window.dispatchEvent(new CustomEvent('openai:set_globals',{detail:{globals:{widgetState:{modelContent:{ownerMobileDesignVersion:1,[candidate]:key,settings}}}}}));},{api:restored.api,key:restored.key,candidate:comparison.candidate});
   for(const variant of variants)assert.equal(await wrapper.locator('#'+variant.id).evaluate((_element,api)=>window[api].getState().appearance,variant.api),variant===first?'dark':variant===restored?'light':'system','Restoring one comparison must not alter another');
   assert.equal(await root.locator('[data-st-action="preview"],[data-st-action="preview-target"]').count(),0);
   await root.evaluate((_element,api)=>window[api].setPhoneState('blocked'),first.api);
   await root.locator('[data-st-action="phone-help"]').tap();await root.locator('[data-st-close]').tap();
   assert.deepEqual(await wrapper.evaluate(element=>{const seen=new Set(),duplicates=[];for(const item of element.querySelectorAll('[id]')){if(seen.has(item.id))duplicates.push(item.id);seen.add(item.id);}return duplicates;}),[]);
   await page.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: Settings navigation and scope; accessible phone master switch, retained categories and setup help; shared System/Light/Dark; exact saved financial/attendance exports, actual Excel/JSON downloads, selected periods and retained versions; independent comparisons; 320/390/736px layouts; no real push permission or runtime errors.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
