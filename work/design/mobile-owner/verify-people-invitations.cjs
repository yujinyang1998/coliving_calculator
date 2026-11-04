const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

// Verify the sample lifecycle and UI, not production authentication or delivery.
const freeze=()=>{
 const OriginalDate=Date;window.__invitationNow=Date.UTC(2026,10,1,4);
 window.Date=class extends OriginalDate{constructor(...args){super(...(args.length?args:[window.__invitationNow]));}static now(){return window.__invitationNow;}};
 window.__invitationEffects=[];
 for(const [object,key] of [[navigator,'share'],[navigator.clipboard,'writeText'],[window,'open']])if(object)try{Object.defineProperty(object,key,{configurable:true,value:()=>{window.__invitationEffects.push(key);throw new Error('Unexpected real invitation effect: '+key);}});}catch{}
};

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 const page=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});
 const errors=[];page.setDefaultTimeout(8000);page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(freeze);
 try{
  await page.goto(pathToFileURL(path.join(__dirname,'people-preview-browser.html')).href);
  const frame=page.frameLocator('iframe'),shell=frame.locator('#owner-mobile-simple');
  await shell.getByRole('heading',{name:'People & rooms',exact:true}).waitFor();
  const action=value=>shell.locator(`[data-pr-action="${value}"]`);
  const state=()=>shell.evaluate(()=>window.ownerMobilePeople.getState());
  const inspect=value=>shell.evaluate((_element,value)=>window.ownerMobilePeople.inspectInvitation(value),value);
  const accept=(value,account)=>shell.evaluate((_element,{value,account})=>window.ownerMobilePeople.acceptInvitation(value,account),{value,account});
  const open=async id=>{await shell.evaluate((_element,id)=>window.ownerMobilePeople.openResident(id),id);};
  const source=()=>shell.evaluate(()=>{const d=window.ownerMobilePreview.getExportData();return {people:d.people,periods:d.periods,attendance:d.attendance,payments:d.payments,rules:d.householdRules};});
  const fit=async width=>{await page.setViewportSize({width,height:1050});await shell.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));const sizes=await shell.evaluate(root=>{const main=root.querySelector('.ac-main'),phone=root.querySelector('.ac-phone').getBoundingClientRect();return {scroll:main.scrollWidth,client:main.clientWidth,left:phone.left,right:phone.right,viewport:innerWidth};});assert.ok(sizes.scroll<=sizes.client+1,JSON.stringify({width,...sizes}));assert.ok(sizes.left>=-1&&sizes.right<=sizes.viewport+1,JSON.stringify({width,...sizes}));};
  const original=await source(),initial=await state();
  assert.equal(initial.people.length,4);assert.equal(initial.accounts.alex.email,'alex@example.invalid');assert.equal(initial.accounts.jay,undefined);
  await open('alex');assert.match(await shell.locator('.ac-main').innerText(),/Linked/);assert.equal(await action('invite').count(),0,'A linked account must not be silently replaced');
  await open('jay');assert.match(await shell.locator('.ac-main').innerText(),/Not linked/);await action('invite').tap();
  let invitations=(await state()).invitations;
  assert.equal(invitations.length,1);const first=invitations[0];assert.equal(first.residentId,'jay');assert.equal(first.status,'active');
  assert.equal(Date.parse(first.expiresAt)-Date.parse(first.createdAt),7*24*60*60*1000,'Invitations expire exactly seven days after issue');
  const firstInspection=await inspect(first.token);assert.equal(firstInspection.valid,true);assert.equal((await inspect(first.code)).invitation.id,first.id);assert.equal((await inspect(first.id)).invitation.id,first.id);
  assert.match(firstInspection.url,/^https:\/\//);assert.equal((await state()).people.length,4,'An invitation must reuse the existing resident');
  for(const width of [320,390,736])await fit(width);await fit(390);
  await shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'people-invitation.png')});

  // Sharing is a local demonstration; copy actions select the same sample link/code.
  await action('share-invitation').tap();assert.match(await shell.locator('.ac-main').innerText(),/sample|preview/i);
  await action('copy-link').tap();assert.equal(await shell.locator('input[readonly]:visible').count()>=1,true);
  assert.equal(await shell.locator('input[readonly]').evaluateAll((inputs,url)=>inputs.some(input=>input.value===url),firstInspection.url),true);
  assert.equal(await shell.locator('[name="invitation-link"]').evaluate(input=>document.activeElement===input&&input.selectionStart===0&&input.selectionEnd===input.value.length),true);
  await action('copy-code').tap();assert.equal(await shell.locator('input[readonly]').evaluateAll((inputs,code)=>inputs.some(input=>input.value===code),first.code),true);
  assert.equal(await shell.locator('[name="invitation-code"]').evaluate(input=>document.activeElement===input&&input.selectionStart===0&&input.selectionEnd===input.value.length),true);
  assert.deepEqual(await state(),{...initial,invitations:(await state()).invitations,inviteSerial:(await state()).inviteSerial},'Share/copy must not link or duplicate a resident');
  await action('show-qr').tap();const qr=shell.locator('[data-pr-qr]');await qr.waitFor();
  assert.equal(await qr.getAttribute('data-url'),firstInspection.url,'QR and shared link represent the same personal invitation');
  await qr.locator('canvas').waitFor({state:'attached',timeout:15000});assert.equal(await qr.locator('canvas').evaluate(canvas=>{const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;let dark=0,light=0;for(let i=0;i<pixels.length;i+=4){if(pixels[i]<100)dark++;if(pixels[i]>150)light++;}return canvas.width>0&&canvas.height>0&&dark>0&&light>0;}),true,'A real QR must be rendered, not a blank placeholder');
  for(const width of [320,390,736])await fit(width);await fit(390);
  await shell.locator('.ac-phone').screenshot({path:path.join(__dirname,'people-invitation-qr.png')});
  await action('back').tap();assert.equal(await shell.locator('[data-pr-view="invitation"]').count(),1);
  assert.equal(await action('show-qr').evaluate(button=>document.activeElement===button),true,'Back from QR returns to the invitation and its triggering button');

  // Back, the bell and top-level navigation retain the exact invitation.
  await shell.locator('[data-action="notifications"]').tap();await shell.locator('[data-notification-close]').tap();assert.equal((await inspect(first.code)).valid,true);
  await shell.evaluate(()=>window.ownerMobilePreview.navigate('payments'));await shell.evaluate(()=>window.ownerMobilePreview.navigate('people'));assert.equal((await inspect(first.token)).valid,true);
  await open('jay');await action('open-invitation').tap();assert.equal((await state()).invitations.length,1);

  // Replacement invalidates both former representations; revocation never removes the resident.
  await action('replace-invitation').tap();invitations=(await state()).invitations;
  assert.equal(invitations.length,2);const second=invitations.at(-1);assert.notEqual(second.token,first.token);assert.notEqual(second.code,first.code);
  assert.equal((await inspect(first.token)).valid,false);assert.equal((await inspect(first.code)).valid,false);assert.equal((await inspect(second.token)).valid,true);
  assert.equal((await state()).invitations.find(item=>item.id===first.id).status,'replaced');
  await action('revoke-invitation').tap();assert.equal((await inspect(second.code)).valid,false);assert.equal((await state()).invitations.find(item=>item.id===second.id).status,'revoked');assert.equal((await state()).accounts.jay,undefined);

  await open('jay');await action('invite').tap();const third=(await state()).invitations.at(-1);
  await shell.evaluate((_element,value)=>{window.__invitationNow=value;},Date.parse(third.expiresAt));
  assert.equal((await inspect(third.token)).valid,false,'The exact expiry instant is already expired');
  assert.equal((await accept(third.token,{accountId:'jay-login',email:'jay@example.invalid',verified:true})).ok,false);assert.equal((await state()).accounts.jay,undefined);
  await open('jay');await action('invite').tap();const fourth=(await state()).invitations.at(-1);
  assert.equal((await accept(fourth.code,{accountId:'jay-login',email:'jay@example.invalid',verified:false})).ok,false,'Account verification is still required');
  assert.equal((await inspect(fourth.token)).valid,true);
  assert.equal((await accept(fourth.token,{accountId:initial.accounts.alex.accountId,email:'alex@example.invalid',verified:true})).ok,false,'One account cannot claim two residents in the same household');
  const accepted=await accept(fourth.code,{accountId:'jay-existing-login',email:'jay@example.invalid',verified:true});assert.equal(accepted.ok,true);assert.equal(accepted.residentId,'jay');
  assert.equal((await state()).accounts.jay.accountId,'jay-existing-login');assert.equal((await state()).invitations.find(item=>item.id===fourth.id).status,'used');
  assert.equal((await accept(fourth.token,{accountId:'other-login',email:'other@example.invalid',verified:true})).ok,false,'A used invitation cannot link a second account');
  assert.equal((await state()).accounts.jay.accountId,'jay-existing-login');await open('jay');assert.match(await shell.locator('.ac-main').innerText(),/Linked[\s\S]*jay@example\.invalid/);assert.equal(await action('invite').count(),0);
  assert.equal((await inspect('not-an-invitation')).valid,false);assert.deepEqual(await source(),original,'Invitation actions must not rewrite financial/attendance data');
  assert.deepEqual((await state()).people,initial.people);assert.deepEqual((await state()).rooms,initial.rooms);
  assert.deepEqual(await shell.evaluate(()=>window.__invitationEffects),[]);assert.deepEqual(errors,[]);

  // A blocked QR resource must leave a useful, honest link/code fallback.
  const failed=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});
  failed.setDefaultTimeout(8000);failed.on('pageerror',error=>errors.push(error.message));await failed.addInitScript(freeze);
  await failed.route('**/qrcode.min.js',route=>route.abort());
  await failed.goto(pathToFileURL(path.join(__dirname,'people-preview-browser.html')).href);
  const failedShell=failed.frameLocator('iframe').locator('#owner-mobile-simple');
  await failedShell.getByRole('heading',{name:'People & rooms',exact:true}).waitFor();
  await failedShell.evaluate(()=>window.ownerMobilePeople.openResident('jay'));
  await failedShell.locator('[data-pr-action="invite"]').tap();await failedShell.locator('[data-pr-action="show-qr"]').tap();
  await failedShell.locator('[data-pr-qr][data-ready="error"]').waitFor();
  assert.match(await failedShell.locator('[data-pr-qr]').innerText(),/QR is unavailable[\s\S]*link or join code/i);
  assert.equal(await failedShell.locator('[data-pr-qr] canvas').count(),0);
  assert.equal(await failedShell.locator('[data-pr-action="copy-code"]').isEnabled(),true);
  await failedShell.locator('[data-pr-action="back"]').tap();assert.equal(await failedShell.locator('[data-pr-action="copy-link"]').isEnabled(),true);
  assert.deepEqual(await failedShell.evaluate(()=>window.__invitationEffects),[]);await failed.close();assert.deepEqual(errors,[]);

  const entry=await browser.newPage({viewport:{width:390,height:1050},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true});
  entry.setDefaultTimeout(8000);entry.on('pageerror',error=>errors.push(error.message));await entry.addInitScript(freeze);
  await entry.goto(pathToFileURL(path.join(__dirname,'invitation-preview-browser.html')).href);
  const entryShell=entry.frameLocator('iframe').locator('#owner-mobile-simple');
  await entryShell.getByRole('heading',{name:'Invite Jay',exact:true}).waitFor();
  await entryShell.locator('[data-pr-action="back"]').tap();assert.equal(await entryShell.locator('h1').textContent(),'Jay');
  await entryShell.locator('[data-pr-action="back"]').tap();assert.equal(await entryShell.locator('h1').textContent(),'People & rooms');
  await entry.close();assert.deepEqual(errors,[]);
  console.log('PASS: Local personal invitations reuse resident identity, share/link/code/QR agree, QR failure retains an honest fallback, seven-day expiry and replacement/revocation/single-use guards work, verified acceptance links immediately without owner approval, linked accounts stay protected, approved data/navigation preserved, mobile layouts fit. No real auth, sharing or clipboard actions were performed.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
