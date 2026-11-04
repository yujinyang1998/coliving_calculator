const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE || 'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 try {
  const page=await browser.newPage({viewport:{width:390,height:1150},isMobile:true,hasTouch:true});
  await page.addInitScript(()=>{const OriginalDate=Date,fixed=Date.UTC(2026,9,30,4);window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[fixed]));}static now(){return fixed;}};});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(pathToFileURL(path.join(__dirname,'notification-options-preview.html')).href);
  const frame=page.frameLocator('iframe');
  const options=[['compact','Compact list'],['grouped','Grouped updates'],['preview','Detailed previews']];
  for(const [key,label] of options){
   const prefix=key[0].toUpperCase()+key.slice(1),api='ownerNotification'+prefix+'Notifications',billApi='ownerNotification'+prefix+'Bills';
   const section=frame.locator(`[data-variant="${label}"]`),shell=section.locator('#owner-mobile-'+key),bills=section.locator('#owner-bills-'+key),panel=section.locator('.np-panel');
   await panel.waitFor();
   assert.equal(await shell.locator('h1').textContent(),'Overview');
   assert.equal(await panel.getAttribute('data-notification-style'),key);
   const items=await section.evaluate((element,api)=>window[api].getItems(),api);
   assert.equal(items.length,3);
   const attendance=items.find(item=>item.kind==='attendance'),bill=items.find(item=>item.kind==='bill'),settlement=items.find(item=>item.kind==='settlement');
   assert.ok(attendance&&bill&&settlement);
   await panel.locator(`[data-notification-id="${attendance.id}"]`).tap();
   assert.equal(await panel.isVisible(),false);
   assert.equal(await shell.locator('h1').textContent(),'Attendance');
   assert.match(await shell.locator('.ac-calendar-heading h2').textContent(),/Jay/);
   assert.equal(await shell.locator('[data-date="2026-10-06"]').isEnabled(),true);
   await shell.locator('[data-action="notifications"]').tap();
   assert.equal(await shell.locator('h1').textContent(),'Attendance');
   assert.equal(await panel.locator(`[data-notification-id="${attendance.id}"]`).getAttribute('data-read'),'true');
   await panel.locator(`[data-notification-id="${bill.id}"]`).tap();
   assert.equal(await bills.locator('h1').textContent(),'Invoice');
   assert.equal(await bills.locator('.bp-charge[data-category="Electricity"][data-notification-target="true"]').isVisible(),true);
   await bills.locator('[data-action="notifications"]').tap();
   await panel.locator(`[data-notification-id="${settlement.id}"]`).tap();
   assert.equal(await bills.locator('h1').textContent(),'Published settlement');
   assert.equal(await bills.locator('[data-action="publish"]').count(),0);
   await bills.locator('[data-action="notifications"]').tap();
   await page.keyboard.press('Escape');
   assert.equal(await panel.isVisible(),false);
   assert.equal(await bills.locator('[data-action="notifications"]').evaluate(element=>element===document.activeElement),true);
   await bills.evaluate((element,api)=>window[api].choosePeriod('2026-10'),billApi);
   await bills.locator('.bp-heading [data-action="add"]').tap();
   await bills.locator('[name="amount-0"]').fill('73.21');
   await bills.locator('[name="start-0"]').fill('2026-09-17');
   await bills.locator('[name="end-0"]').fill('2026-10-14');
   await bills.locator('[data-action="gst-add"]').tap();
   await bills.locator('[data-action="notifications"]').tap();
   assert.equal(await bills.locator('h1').textContent(),'Add paid bill');
   await panel.locator('[data-notification-close]').tap();
   assert.equal(await bills.locator('[name="amount-0"]').inputValue(),'73.21');
   await bills.locator('[data-action="notifications"]').tap();
   await panel.locator(`[data-notification-id="${bill.id}"]`).tap();
   await bills.locator('[data-action="back"]').tap();
   await bills.locator('[data-action="resume"]').tap();
   assert.equal(await bills.locator('[name="amount-0"]').inputValue(),'73.21');
   assert.equal(await bills.locator('[name="start-0"]').inputValue(),'2026-09-17');
   assert.equal(await bills.locator('[name="end-0"]').inputValue(),'2026-10-14');
   assert.equal(await bills.locator('[data-action="gst-add"]').getAttribute('aria-checked'),'false');
   await bills.locator('[data-action="notifications"]').tap();
   for(const width of [320,390,736]){
    await page.setViewportSize({width,height:1150});
    const box=await panel.boundingBox(),phone=await bills.locator('.bp-phone').boundingBox();
    assert.ok(box.x>=phone.x&&box.x+box.width<=phone.x+phone.width+1);
    assert.ok(box.y+box.height<=phone.y+phone.height+1);
    assert.equal(await bills.evaluate(element=>element.scrollWidth>element.clientWidth+1),false);
   }
   await panel.locator('[data-notification-close]').tap();
   if(key!=='preview')await frame.getByRole('button',{name:/next/i}).click();
  }
  const duplicateIds=await frame.locator('#owner-notification-designs').evaluate(root=>{const seen=new Set(),duplicates=[];for(const element of root.querySelectorAll('[id]')){if(seen.has(element.id))duplicates.push(element.id);seen.add(element.id);}return duplicates;});
  assert.deepEqual(duplicateIds,[]);assert.deepEqual(errors,[]);
  console.log('PASS: three independent notification dropdowns, exact bill/attendance/settlement jumps, retained page/drafts, read states, Escape/focus, unique IDs, mobile widths, no runtime errors.');
 } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
