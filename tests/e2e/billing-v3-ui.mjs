import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {currentSingaporeMonth, todayInSingapore} from '../../apps/client/src/singapore-date.js';
import assert from 'node:assert/strict';
import {build} from '../../node_modules/esbuild/lib/main.js';
import {emptyModel} from '../../packages/billing-v3/storage-schema.js';
import {executeWorkflow,previewSettlement,outstandingObligations,repeatSourceFingerprint} from '../../packages/billing-v3/workflow.js';
import {calculateOrdinaryBill} from '../../packages/billing-v3/calculations.js';

/** This harness serves synthetic fixtures only. It cannot target a hosted URL. */
export function assertLocalUiTarget(value) {
 const target=new URL(value);
 if(target.protocol!=='http:'||target.hostname!=='127.0.0.1'||!target.port||target.username||target.password||target.pathname!=='/'||target.search||target.hash)throw new Error('The UI fixture harness accepts only its own loopback HTTP server.');
 return target.origin;
}
export function uiHarnessOptions(args=[],environment={}) {
 if(args.length)throw new Error('This synthetic harness accepts no URL or command arguments.');
 return {playwrightModuleDir:environment.BILLING_UI_PLAYWRIGHT_DIR,executablePath:environment.BILLING_UI_BROWSER_EXECUTABLE};
}
export async function runBillingV3Ui(options={}) {
const root=fileURLToPath(new URL('../../',import.meta.url));
const artifactDir=path.join(root,'.private','ui-qa');fs.mkdirSync(artifactDir,{recursive:true});
const month=currentSingaporeMonth(),today=todayInSingapore(),serviceStart=month+'-01',serviceEnd=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);
const require=createRequire(path.join(root,'apps/client/package.json'));
const compiler=require('@vue/compiler-sfc');
let browserRuntime;
try { browserRuntime=options.playwrightModuleDir ? createRequire(path.join(path.resolve(options.playwrightModuleDir),'package.json'))('playwright') : require('playwright'); } catch { throw new Error('Install or provide an existing Playwright runtime with BILLING_UI_PLAYWRIGHT_DIR. No package is installed by this script.'); }
const {chromium}=browserRuntime;
const styles=[];
const bundle=await build({stdin:{contents:`import {createApp} from 'vue'; import PrimeVue from 'primevue/config'; import Shell from './apps/client/src/BillingV3Shell.vue'; const params=new URLSearchParams(location.search);window.__identityToken=params.get('resident')?'resident-token':'owner-token';const app=createApp(Shell,{section:params.get('section')||'home',billId:params.get('billId')||'',invoiceId:params.get('invoiceId')||'',onSignedOut:()=>app.unmount()});app.use(PrimeVue).mount('#app');`,resolveDir:root},bundle:true,write:false,platform:'browser',format:'esm',nodePaths:[path.join(root,'apps/client/node_modules')],plugins:[{name:'test-sfc',setup(build){
 build.onResolve({filter:/firebase-auth\.js$/},()=>({path:'firebase-test-boundary',namespace:'test-auth'}));
 build.onLoad({filter:/.*/,namespace:'test-auth'},()=>({contents:`export const firebaseAuth={currentUser:()=>({uid:window.__identityToken,emailVerified:true}),getIdToken:async()=>window.__identityToken,signOut:async()=>{window.__signedOut=true}};`,loader:'js'}));
 build.onResolve({filter:/^@dcloudio\/uni-app$/},()=>({path:'uni-test-boundary',namespace:'test-uni'}));
 build.onLoad({filter:/.*/,namespace:'test-uni'},()=>({contents:`import {onMounted,onBeforeUnmount} from 'vue';export const onShow=onMounted,onHide=onBeforeUnmount,onUnload=onBeforeUnmount;`,loader:'js',resolveDir:path.join(root,'apps/client')}));
 build.onLoad({filter:/\.vue$/},args=>{const source=fs.readFileSync(args.path,'utf8'),id=Buffer.from(path.relative(root,args.path)).toString('hex').slice(-12);const {descriptor}=compiler.parse(source,{filename:args.path});const compiled=compiler.compileScript(descriptor,{id,inlineTemplate:true,genDefaultAs:'component'});for(const style of descriptor.styles){const result=compiler.compileStyle({source:style.content,id:'data-v-'+id,scoped:style.scoped});if(result.errors.length)throw result.errors[0];styles.push(result.code)}return{contents:compiled.content+`\ncomponent.__scopeId='data-v-${id}';export default component;`,loader:'js',resolveDir:path.dirname(args.path)}});
 build.onLoad({filter:/\.css$/},args=>{styles.push(fs.readFileSync(args.path,'utf8'));return{contents:'',loader:'js'}});
}}]});
let state=emptyModel({id:'ui-household',revision:0,primaryOwnerId:'A',name:'Browser test household',currency:'SGD',writesPaused:false,policies:Object.fromEntries(['electricity','water','gas','refuse','internet'].map(category=>[category,{method:'equal-people'}])),roomNames:{room:'Shared room'},entryPresets:[],checklistTemplate:['internet']});
state.members=[{id:'A',name:'Owner',role:'owner',active:true,current:true,roomId:'room'},{id:'B',name:'Resident',role:'resident',active:true,current:true,roomId:'room'}];
state=executeWorkflow(state,'A',{type:'createInvoice',commandId:'seed',expectedRevision:0,invoice:{id:'seed-invoice',billingMonth:month,paidOn:today,bills:[{id:'seed-bill',category:'internet',amount:'20.00',taxBasis:'inclusive',start:serviceStart,end:serviceEnd,participantIds:['A','B']}]}}).state;
state.billingPeriods.unshift({id:'earlier-statement',label:'Earlier recorded statement',month:'2025-01',start:'2025-01-14',end:'2025-02-15',order:-1,status:'published',checklist:[]});
let loseNext=false;
let holdAmendment=false,releaseAmendment,signalAmendment;
const amendmentGate=new Promise(resolve=>{releaseAmendment=resolve}),amendmentRequested=new Promise(resolve=>{signalAmendment=resolve});
let holdFirstPeriod=true, releaseInitial, signalInitial;
const initialGate=new Promise(resolve=>{releaseInitial=resolve}), initialRequested=new Promise(resolve=>{signalInitial=resolve});
const readGates=[],allReadGates=[],readRequests=[];
function holdRead(scope, {failure=false, periodId, revisionAdvance=false}={}) {
 let release, started;
 const gate={scope,failure,periodId,revisionAdvance,requested:new Promise(resolve=>{started=resolve}),wait:new Promise(resolve=>{release=resolve}),release:()=>release(),started:()=>started()};
 readGates.push(gate);allReadGates.push(gate);return gate;
}
function envelope(actor,scope,data){return{apiVersion:3,actor,household:state.household,members:state.members,environment:'staging',scope,data}}
function periodData(periodId){const bills=state.bills.filter(row=>row.periodId===periodId);return{period:state.billingPeriods.find(row=>row.id===periodId),bills,invoices:state.invoices.filter(row=>row.periodId===periodId).map(row=>({...row,repeatFingerprint:repeatSourceFingerprint(state,row.id)})),attendance:state.attendance,payments:state.payments,settlements:state.settlements.filter(row=>row.periodIds.includes(periodId)),calculations:bills.map(bill=>{try{return calculateOrdinaryBill(state,bill)}catch(error){return{billId:bill.id,error:error.message}}})}}
function startupData(actor,url){
 const section=url.searchParams.get('section')||'home';
 const linked=state.bills.find(row=>row.id===url.searchParams.get('billId'))?.periodId||state.invoices.find(row=>row.id===url.searchParams.get('invoiceId'))?.periodId;
 const selectedPeriodId=linked||(state.billingPeriods.some(row=>row.id===url.searchParams.get('periodId'))?url.searchParams.get('periodId'):state.billingPeriods[0]?.id)||'';
 const details=periodData(selectedPeriodId);let page={};
 if(section==='home')page={period:details.period||null,chargeCount:details.bills.length,invoiceCount:details.invoices.length+details.bills.filter(row=>!row.invoiceId).length,historicalBreakdown:null};
 if(section==='bills')page=details;
 if(section==='attendance')page={attendance:state.attendance.filter(row=>row.memberId===(url.searchParams.get('memberId')||actor)),historicalCounts:state.attendance.filter(row=>row.mode==='count'&&row.periodId===selectedPeriodId)};
 if(section==='balances')page={obligations:outstandingObligations(state).map(row=>({...row,billLabel:'Internet'})),payments:state.payments};
 if(section==='notifications')page={notifications:state.notifications.filter(row=>row.recipientId===actor)};
 return{section,billingPeriods:state.billingPeriods,selectedPeriodId,page};
}

const server=http.createServer(async(req,res)=>{const url=new URL(req.url,'http://127.0.0.1');const send=(body,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body))};if(url.pathname==='/bundle.js'){res.setHeader('content-type','text/javascript');res.end(bundle.outputFiles[0].text);return}if(!url.pathname.startsWith('/api/')){res.setHeader('content-type','text/html');res.end('<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}view{display:block}'+styles.join('\n')+'</style><body><div id="app"></div><script type="module" src="/bundle.js"></script></body></html>');return}const actor=req.headers.authorization==='Bearer owner-token'?'A':req.headers.authorization==='Bearer resident-token'?'B':null;if(!actor)return send({error:'Sign in',code:'AUTH'},401);try{
 let body='';for await(const chunk of req)body+=chunk;const input=body?JSON.parse(body):{};
 if(url.pathname.endsWith('/commands')){if(input.type==='updateBill'&&holdAmendment){holdAmendment=false;signalAmendment();await amendmentGate;}const executed=executeWorkflow(state,actor,input);state=executed.state;if(loseNext){loseNext=false;send({error:"The save response was interrupted. Retry the same save.",code:"UNAVAILABLE"},503);return}send({...envelope(actor,'command',{result:executed.result}),receipt:{id:input.commandId,revision:state.commandHistory.find(row=>row.commandId===input.commandId).revision}});return}
 if(url.pathname.endsWith('/preview')){if(input.householdId!==state.household.id)return send({error:'Household mismatch.',code:'FORBIDDEN'},403);return send(envelope(actor,'preview',{review:previewSettlement(state,actor,input)}));}
 const scope=url.pathname.split('/').at(-1);let data={};
 if(req.method==='GET')readRequests.push(url.pathname+url.search);
 const gateScope=scope==='startup'?(['balances','attendance','notifications'].includes(url.searchParams.get('section'))?url.searchParams.get('section'):'period'):scope;
 const gateIndex=readGates.findIndex(gate=>gate.scope===gateScope&&(!gate.periodId||gate.periodId===url.searchParams.get('periodId')));
 if(gateIndex>=0){const gate=readGates.splice(gateIndex,1)[0];gate.started();await gate.wait;if(gate.revisionAdvance)state.household.revision++;if(gate.failure)return send({error:'Synthetic read interruption. Retry loading.',code:'UNAVAILABLE'},503);}
 if((scope==='period'||scope==='startup')&&holdFirstPeriod){holdFirstPeriod=false;signalInitial();await initialGate;}
 if(scope==='startup')data=startupData(actor,url);
 if(scope==='periods')data={billingPeriods:state.billingPeriods};
 if(scope==='period'){const periodId=url.searchParams.get('periodId')||state.bills.find(row=>row.id===url.searchParams.get('billId'))?.periodId||state.invoices.find(row=>row.id===url.searchParams.get('invoiceId'))?.periodId;data=periodData(periodId)}
 if(scope==='attendance')data={attendance:state.attendance.filter(row=>row.memberId===url.searchParams.get('memberId'))};
 if(scope==='balances')data={obligations:outstandingObligations(state),payments:state.payments,paymentAllocations:state.paymentAllocations};
 if(scope==='notifications')data={notifications:state.notifications.filter(row=>row.recipientId===actor)};
 send(envelope(actor,scope,data));
 }catch(error){send({error:error.message,code:error.code||'VALIDATION'},error.code==='CONFLICT'?409:error.code==='FORBIDDEN'?403:422)}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url=assertLocalUiTarget(`http://127.0.0.1:${server.address().port}`);
const browser=await chromium.launch({headless:true,...(options.executablePath?{executablePath:options.executablePath}:{})});const report={mode:'local-synthetic-ui',authenticationVerified:false,checks:[],layouts:[]};
try{
 const owner=await browser.newContext({viewport:{width:1280,height:900}});
 const localOnly=route=>new URL(route.request().url()).origin===url?route.continue():route.abort('blockedbyclient');
 await owner.route('**/*',localOnly);
 const page=await owner.newPage();page.setDefaultTimeout(10000);const failures=[];page.on('pageerror',e=>failures.push(e.message));
 await page.goto(url);await initialRequested;
 await page.locator('.v3-opening').waitFor();
 assert.match(await page.getByRole('status').textContent(),/Opening your household/);
 assert.equal(await page.locator('.v3-main,.v3-sidebar,.v3-bottom,[role="dialog"]').count(),0);
 assert.equal(await page.getByText('Start your first bill',{exact:true}).count(),0);
 assert.equal(await page.getByRole('button',{name:'Sign out',exact:true}).isEnabled(),true);
 await page.keyboard.press('Tab');
 assert.equal(await page.evaluate(()=>document.activeElement?.textContent.trim()),'Sign out');
 releaseInitial();
 await page.locator('.v3-shell[data-load-state="ready"][data-content-ready="true"]').waitFor();
 assert.equal(readRequests.length,1);assert.equal(readRequests.filter(path=>path.startsWith('/api/v3/session')).length,0);
 report.checks.push('initial Home uses one authenticated startup request');
 await page.locator('.v3-sidebar').getByRole('button',{name:'Bills',exact:true}).click();
 await page.getByRole('heading',{name:'Bills',exact:true}).waitFor();
 await page.locator('.v3-sidebar').getByRole('button',{name:'Home',exact:true}).click();
 await page.getByText('Current period',{exact:true}).waitFor();
 report.checks.push('initial loading screen excludes incomplete content and dialogs; only sign-out receives keyboard focus');
 const recoveryContext=await browser.newContext({viewport:{width:390,height:844}});
 await recoveryContext.route('**/*',localOnly);
 await recoveryContext.addInitScript(({periodId})=>{
   localStorage.setItem('coliving-billing-v3:staging:ui-household:A',JSON.stringify({version:1,draft:{selectedPeriod:periodId,edit:{billId:'seed-bill',amount:'20.00',multiplier:'1',imported:false,reason:'Retained before interruption'}}}));
 },{periodId:state.bills[0].periodId});
 const recovery=await recoveryContext.newPage();recovery.setDefaultTimeout(10000);recovery.on('pageerror',error=>failures.push(error.message));
 const interrupted=holdRead('period',{failure:true});
 await recovery.goto(url);await interrupted.requested;
 assert.equal(await recovery.locator('[role="dialog"],.v3-main').count(),0);
 interrupted.release();await recovery.getByRole('button',{name:'Retry loading',exact:true}).waitFor();
 assert.equal(await recovery.locator('.v3-main,[role="dialog"]').count(),0);
 assert.equal(await recovery.getByRole('button',{name:'Sign out',exact:true}).isEnabled(),true);
 await recovery.getByRole('button',{name:'Retry loading',exact:true}).click();
 await recovery.getByRole('dialog',{name:'Amend bill',exact:true}).waitFor();
 assert.equal(await recovery.getByLabel('Reason',{exact:true}).inputValue(),'Retained before interruption');
 await recovery.getByRole('button',{name:'Close dialog',exact:true}).click();
 await recovery.locator('.v3-bottom').getByRole('button',{name:'Balances',exact:true}).click();
 await recovery.locator('.v3-shell[data-load-state="ready"]').waitFor();
 const cachedBalances=await recovery.locator('.v3-content').innerText();
 await recovery.locator('.v3-bottom').getByRole('button',{name:'Home',exact:true}).click();
 await recovery.locator('.v3-shell[data-load-state="ready"]').waitFor();
 const updating=holdRead('balances',{failure:true});
 await recovery.locator('.v3-bottom').getByRole('button',{name:'Balances',exact:true}).click();await updating.requested;
 assert.equal(await recovery.locator('.v3-content').innerText(),cachedBalances);
 assert.equal(await recovery.locator('.v3-content').evaluate(node=>node.disabled),true);
 assert.equal(await recovery.getByRole('button',{name:'Add bill',exact:true}).isDisabled(),true);
 assert.equal(await recovery.locator('.v3-bottom').getByRole('button',{name:'Bills',exact:true}).isEnabled(),true);
 await recovery.keyboard.press('Tab');assert.equal(await recovery.evaluate(()=>document.activeElement.matches('input,select,textarea,button')&&!!document.activeElement.closest('.v3-content')),false);
 updating.release();await recovery.locator('.v3-shell[data-load-state="error"]').waitFor();
 assert.equal(await recovery.locator('.v3-content').innerText(),cachedBalances);
 assert.equal(await recovery.locator('.v3-content').evaluate(node=>node.disabled),true);
 assert.match(await recovery.locator('.v3-refresh-message').textContent(),/Last updated/i);
 await recovery.getByRole('button',{name:'Retry loading',exact:true}).click();
 await recovery.locator('.v3-shell[data-load-state="ready"]').waitFor();
 assert.equal(await recovery.locator('.v3-content').evaluate(node=>node.disabled),false);
 report.checks.push('initial read failure stays blocked; retry restores unfinished dialog; cached refresh failure keeps read-only values and successful retry unlocks');
 await recovery.locator('.v3-bottom').getByRole('button',{name:'Bills',exact:true}).click();
 await recovery.locator('.v3-shell[data-load-state="ready"]').waitFor();
 await recovery.getByRole('button',{name:'Add bill',exact:true}).click();
 const monthButton=recovery.locator('.month-button'),retainedMonth=await monthButton.getAttribute('aria-label');
 await monthButton.click();const monthDialog=recovery.getByRole('dialog',{name:'Choose billing month',exact:true});await monthDialog.waitFor();
 const foregroundRead=holdRead('period');await recovery.evaluate(()=>window.dispatchEvent(new Event('focus')));await foregroundRead.requested;
 assert.equal(await monthDialog.locator('.mobile-dialog-content').evaluate(node=>node.inert),true);
 const monthCell=await monthDialog.locator('.p-monthpicker-month:not([data-p-highlight="true"])').first().boundingBox();
 assert.ok(monthCell);await recovery.mouse.click(monthCell.x+monthCell.width/2,monthCell.y+monthCell.height/2);await recovery.keyboard.press('Enter');
 assert.equal(await monthButton.getAttribute('aria-label'),retainedMonth);assert.equal(await monthDialog.isVisible(),true);
 await recovery.keyboard.press('Tab');assert.equal(await recovery.evaluate(()=>!!document.activeElement.closest('.mobile-dialog-content')),false);
 foregroundRead.release();await recovery.locator('.v3-shell[data-load-state="ready"]').waitFor();
 assert.equal(await monthDialog.locator('.mobile-dialog-content').evaluate(node=>node.inert),false);
 await monthDialog.getByRole('button',{name:'Close billing month picker',exact:true}).click();
 assert.equal(await monthButton.getAttribute('aria-label'),retainedMonth);
 report.checks.push('foreground refresh keeps open month picker mounted while blocking pointer and keyboard changes until fresh data arrives');
 const selectedId=state.bills[0].periodId,obsolete=holdRead('period',{periodId:'earlier-statement'});
 await recovery.getByLabel('Billing period',{exact:true}).selectOption('earlier-statement');await obsolete.requested;
 await recovery.getByLabel('Billing period',{exact:true}).selectOption(selectedId);
 await recovery.locator('.v3-shell[data-load-state="ready"]').waitFor();
 const oldResponse=recovery.waitForResponse(response=>new URL(response.url()).searchParams.get('periodId')==='earlier-statement');
 obsolete.release();await oldResponse;await recovery.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.equal(await recovery.getByLabel('Billing period',{exact:true}).inputValue(),selectedId);
 assert.equal(await recovery.locator('#v3-bill-seed-bill').count(),1);
 report.checks.push('late period response cannot replace the newly selected period');
 const abandoned=holdRead('balances');
 await recovery.locator('.v3-bottom').getByRole('button',{name:'Balances',exact:true}).click();await abandoned.requested;
 await recovery.getByRole('button',{name:'Sign out',exact:true}).click();await recovery.waitForFunction(()=>window.__signedOut===true);
 abandoned.release();await recovery.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.equal(await recovery.locator('.v3-main,[role="dialog"]').count(),0);
 report.checks.push('sign-out during a read clears private views and late completion cannot reopen them');
 await recoveryContext.close();
 assert.equal(await page.getByLabel('Billing period',{exact:true}).inputValue(),'earlier-statement');
 const suggestionRace=holdRead('period',{periodId:state.bills[0].periodId,revisionAdvance:true});
 const commandsBeforeRace=state.commandHistory.length;
 await page.getByRole('button',{name:'Add bill',exact:true}).click();await suggestionRace.requested;suggestionRace.release();
 await page.getByText('Saved records changed while loading bill suggestions. Reload and review your retained entries before continuing.',{exact:true}).waitFor();
 assert.equal(await page.locator('.composer').count(),0);assert.equal(state.commandHistory.length,commandsBeforeRace);
 await page.getByRole('button',{name:'Retry loading',exact:true}).click();await page.locator('.v3-shell[data-load-state="ready"]').waitFor();
 report.checks.push('newer bill-suggestion revision cannot create or silently rebase a composer; refreshing preserves the unsubmitted state');
 await page.getByRole('button',{name:'Add bill',exact:true}).click();await page.getByText(new RegExp('Using '+serviceStart)).waitFor();
 await page.getByLabel('Amount (SGD)',{exact:true}).fill('45.67');await page.getByRole('button',{name:'Save bill',exact:true}).click();await page.getByText('Saved to the shared household.',{exact:true}).waitFor();assert.equal(state.bills.length,2);report.checks.push('known-period amount-only bill save');
 const savedBill=state.bills.find(row=>row.id!=='seed-bill'),savedHeading='v3-invoice-'+savedBill.invoiceId;
 await page.waitForFunction(id=>document.activeElement?.id===id,savedHeading);
 assert.equal(await page.getByLabel('Billing period',{exact:true}).inputValue(),savedBill.periodId);assert.equal(state.invoices.find(row=>row.id===savedBill.invoiceId).billingMonth,month);
 assert.equal(await page.getByRole('heading',{name:'Add a paid bill',exact:true}).count(),0);
 report.checks.push('saving from an earlier statement selects the operational invoice period and focuses its summary');
 assert.ok(await page.getByRole('cell',{name:'Shared room',exact:true}).count()>0);report.checks.push('ordinary charge rows show the configured room name');
 await page.locator('#v3-bill-'+savedBill.id).getByRole('button',{name:'Edit',exact:true}).click();
 await page.getByRole('dialog',{name:'Amend bill',exact:true}).waitFor();await page.getByLabel('Reason',{exact:true}).fill('Synthetic unchanged-amount amendment');
 holdAmendment=true;await page.getByRole('button',{name:'Save amendment',exact:true}).click();await amendmentRequested;
 assert.equal(await page.getByLabel('Recorded amount',{exact:true}).isDisabled(),true);assert.equal(await page.getByLabel('Reason',{exact:true}).isDisabled(),true);
 await page.getByLabel('Recorded amount',{exact:true}).evaluate(node=>node.focus());await page.keyboard.type('99');assert.equal(await page.getByLabel('Recorded amount',{exact:true}).inputValue(),'45.67');
 releaseAmendment();await page.getByRole('dialog',{name:'Amend bill',exact:true}).waitFor({state:'hidden'});await page.getByRole('button',{name:'Add bill',exact:true}).waitFor({state:'visible'});
 report.checks.push('pending amendment locks native fields against newer mouse or keyboard edits');
 await page.getByLabel('Billing period',{exact:true}).selectOption('earlier-statement');
 await page.getByRole('button',{name:'Add bill',exact:true}).click();await page.getByLabel('Amount (SGD)',{exact:true}).fill('77.70');await page.locator('.v3-sidebar').getByRole('button',{name:'Attendance',exact:true}).click();await page.getByRole('heading',{name:'Your attendance calendar',exact:true}).waitFor();await page.locator('.v3-sidebar').getByRole('button',{name:'Bills',exact:true}).click();assert.equal(await page.getByLabel('Amount (SGD)',{exact:true}).inputValue(),'77.70');report.checks.push('unfinished composer survives navigation');
 await page.reload();await page.getByRole('button',{name:'Add bill',exact:true}).waitFor();await page.locator('.v3-sidebar').getByRole('button',{name:'Bills',exact:true}).click();assert.equal(await page.getByLabel('Amount (SGD)',{exact:true}).inputValue(),'77.70');report.checks.push('unfinished composer survives refresh');
 loseNext=true;await page.getByRole('button',{name:'Save bill',exact:true}).click();await page.getByRole('button',{name:'Retry same save',exact:true}).first().waitFor();assert.equal(state.bills.length,3);
 await page.getByRole('button',{name:'Reload saved records',exact:true}).first().click();
 await page.getByText(/Saved records reloaded/).waitFor();
 assert.equal(await page.getByRole('button',{name:'I reviewed my retained entries',exact:true}).count(),0);
 await page.getByRole('button',{name:'Retry same save',exact:true}).first().click();await page.getByText('Saved to the shared household.',{exact:true}).waitFor();assert.equal(state.bills.length,3);report.checks.push('lost-response retry creates no duplicate invoice and reload cannot abandon its retry ID');
 const retriedBill=state.bills.find(row=>row.amount==='77.70');await page.waitForFunction(id=>document.activeElement?.id===id,'v3-invoice-'+retriedBill.invoiceId);
 assert.equal(await page.getByLabel('Billing period',{exact:true}).inputValue(),retriedBill.periodId);report.checks.push('successful retry from an earlier statement opens and focuses the saved invoice without duplicating it');
 await page.getByRole('button',{name:'Add bill',exact:true}).click();
 await page.getByLabel('Amount (SGD)',{exact:true}).fill('12.00');
 state=executeWorkflow(state,'A',{type:'setExpectedBills',categories:['internet'],commandId:'another-session-save',expectedRevision:state.household.revision}).state;
 await page.locator('.v3-sidebar').getByRole('button',{name:'Balances',exact:true}).click();
 await page.locator('.v3-sidebar').getByRole('button',{name:'Bills',exact:true}).click();
 await page.getByRole('button',{name:'Save bill',exact:true}).click();
 await page.getByText(/Saved records changed since this form was prepared/).waitFor();
 assert.equal(state.bills.length,3);assert.equal(await page.getByLabel('Amount (SGD)',{exact:true}).inputValue(),'12.00');
 assert.equal(await page.getByRole('button',{name:'I reviewed my retained entries',exact:true}).count(),0);
 await page.getByRole('button',{name:'Reload saved records',exact:true}).first().click();
 await page.getByRole('button',{name:'I reviewed my retained entries',exact:true}).first().click();
 await page.getByRole('button',{name:'Save bill',exact:true}).click();
 await page.getByText('Saved to the shared household.',{exact:true}).waitFor();assert.equal(state.bills.length,4);
 report.checks.push('navigation retains stale draft revision until explicit reload and review');
 await page.locator('.v3-shell[data-load-state="ready"]').waitFor();const detailReadStart=readRequests.length;
 state.household.roomNames={};await page.goto(url+'?section=invoice-detail&invoiceId='+savedBill.invoiceId);await page.getByRole('cell',{name:'Owner + Resident',exact:true}).first().waitFor();
 await page.locator('.v3-shell[data-load-state="ready"]').waitFor();assert.equal(readRequests.length-detailReadStart,1);
 assert.equal(await page.getByRole('cell',{name:'room',exact:true}).count(),0);state.household.roomNames={room:'Shared room'};report.checks.push('direct ordinary invoice fallback names occupants instead of exposing an internal room ID');
 await page.goto(url+'?section=bill-detail&billId=seed-bill');await page.getByRole('button',{name:'← Back to bills',exact:true}).waitFor();await page.locator('#v3-bill-seed-bill').waitFor();report.checks.push('legacy bill deep link resolves saved period');
 await page.goto(url);
 const previewRequest=page.waitForRequest(request=>new URL(request.url()).pathname==='/api/v3/preview');
 await page.getByRole('button',{name:'Calculate split',exact:true}).click();
 assert.equal((await previewRequest).postDataJSON().householdId,'ui-household','settlement preview must carry its authenticated household scope');
 await page.getByRole('button',{name:'Publish settlement',exact:true}).click();
 await page.getByText('Saved to the shared household.',{exact:true}).waitFor();
 const publishedSnapshot=JSON.stringify(state.settlements[0].snapshot);
 const seedOutstanding=()=>outstandingObligations(state).find(row=>row.billId==='seed-bill'&&row.fromId==='B').remainingCents;
 assert.equal(seedOutstanding(),1000);report.checks.push('fixed-charge settlement publishes exact $10 resident obligation');
 const residentContext=await browser.newContext({viewport:{width:390,height:844}});
 await residentContext.route('**/*',localOnly);
 const resident=await residentContext.newPage();resident.setDefaultTimeout(10000);resident.on('pageerror',error=>failures.push(error.message));
 await resident.goto(url+'?resident=1&section=bill-detail&billId=seed-bill');await resident.locator('#v3-bill-seed-bill').waitFor();
 await resident.locator('.v3-bottom').getByRole('button',{name:'Balances',exact:true}).click();
 await resident.getByRole('button',{name:'Record transfer',exact:true}).click();
 const transfer=resident.getByRole('dialog');
 for(const input of await transfer.locator('input[inputmode="decimal"]').all())await input.fill('0');
 await transfer.getByLabel('Internet · outstanding $10.00',{exact:true}).fill('4.00');
 await transfer.getByRole('button',{name:'Save transfer',exact:true}).click();
 await resident.getByText('Saved to the shared household.',{exact:true}).waitFor();
 assert.equal(seedOutstanding(),1000);assert.equal(state.payments.find(row=>row.kind==='repayment').amountCents,400);
 assert.equal(await resident.getByRole('button',{name:'Confirm receipt',exact:true}).count(),0);
 report.checks.push('separate resident context records $4 pending transfer without reducing debt or sender confirmation');
 const balancesReadStart=readRequests.length;await page.goto(url+'?section=balances');
 await page.locator('.v3-shell[data-load-state="ready"]').waitFor();assert.equal(readRequests.length-balancesReadStart,2);
 const freshContext=await browser.newContext({viewport:{width:1280,height:900}});await freshContext.route('**/*',localOnly);
 const freshPage=await freshContext.newPage(),freshBalanceStart=readRequests.length;await freshPage.goto(url+'?section=balances');
 await freshPage.locator('.v3-shell[data-load-state="ready"]').waitFor();assert.equal(readRequests.length-freshBalanceStart,1);await freshContext.close();
 report.checks.push('direct invoice and fresh balances use one startup request; restored different period uses one documented follow-up');
 await page.getByRole('button',{name:'Confirm receipt',exact:true}).click();
 await page.getByText('Saved to the shared household.',{exact:true}).waitFor();assert.equal(seedOutstanding(),600);
 await page.getByRole('button',{name:'Reverse receipt',exact:true}).click();
 await page.getByRole('dialog').getByLabel('Reason',{exact:true}).fill('Synthetic UI correction verification');
 await page.getByRole('dialog').getByRole('button',{name:'Save correction',exact:true}).click();
 await page.getByRole('dialog').waitFor({state:'hidden'});
 assert.equal(seedOutstanding(),1000);assert.equal(JSON.stringify(state.settlements[0].snapshot),publishedSnapshot);
 assert.ok(state.payments.find(row=>row.kind==='repayment').history.length>=3);
 report.checks.push('recipient confirmation reduces $10 to $6; reversal restores $10 and preserves snapshot/history');
 await resident.goto(url+'?resident=1&section=attendance');
 await resident.getByRole('button',{name:'Away every day',exact:true}).click();
 await resident.getByRole('button',{name:'Save and confirm attendance',exact:true}).click();
 await resident.getByText('Saved to the shared household.',{exact:true}).waitFor();
 const zeroDays=state.attendance.filter(row=>row.memberId==='B'&&row.mode==='calendar');
 assert.ok(zeroDays.length>0&&zeroDays.every(row=>row.present===false&&row.status==='confirmed'));
 await resident.getByLabel('Calendar shows',{exact:true}).selectOption('present');
 await resident.getByRole('button',{name:'Save and confirm attendance',exact:true}).click();
 await resident.getByText('Saved to the shared household.',{exact:true}).waitFor();
 assert.ok(state.attendance.filter(row=>row.memberId==='B'&&row.mode==='calendar').every(row=>row.present===false));
 report.checks.push('zero attendance is explicitly confirmed and present/absent display preserves dates');
 await page.goto(url+'?section=attendance');
 await page.getByLabel('Resident',{exact:true}).selectOption('B');
 await page.getByRole('button',{name:'Home every day',exact:true}).click();
 await page.getByLabel('Reason for owner correction',{exact:true}).fill('Synthetic attendance correction');
 await page.getByRole('button',{name:'Save and confirm attendance',exact:true}).click();
 await page.getByText('Saved to the shared household.',{exact:true}).waitFor();
 assert.ok(state.attendance.filter(row=>row.memberId==='B'&&row.mode==='calendar').every(row=>row.present===true));
 assert.equal(JSON.stringify(state.settlements[0].snapshot),publishedSnapshot);
 await resident.goto(url+'?resident=1&section=notifications');
 const amendment=resident.locator('.payment-row').filter({hasText:'Synthetic attendance correction'});
 await amendment.getByRole('button',{name:'Dismiss',exact:true}).click();
 await resident.getByText('Saved to the shared household.',{exact:true}).waitFor();
 await resident.getByRole('button',{name:'Show history',exact:true}).click();
 await resident.getByText(/Synthetic attendance correction/).first().waitFor();
 report.checks.push('owner attendance correction notifies resident and dismissed notice remains in history');
 for(const width of [390,320]){await page.setViewportSize({width,height:844});await page.goto(url);await page.getByRole('button',{name:'Add bill',exact:true}).waitFor();await page.getByRole('button',{name:'Add bill',exact:true}).click();await page.getByLabel('Amount (SGD)',{exact:true}).waitFor();const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);assert.equal(overflow,false,`viewport${width} overflow`);const targets=await page.locator('.v3-bottom button').evaluateAll(nodes=>nodes.map(n=>({w:n.getBoundingClientRect().width,h:n.getBoundingClientRect().height})));assert.ok(targets.every(t=>t.w>=44&&t.h>=44));await page.screenshot({path:path.join(root,`.private/ui-qa/billing-v3-${width}.png`),fullPage:true});report.layouts.push({width,overflow,touchTargets:targets.length});}
 await page.getByLabel('Amount (SGD)',{exact:true}).fill('');await page.getByRole('button',{name:'Save bill',exact:true}).click();assert.equal(await page.getByLabel('Amount (SGD)',{exact:true}).evaluate(node=>document.activeElement===node),true);report.checks.push('validation focuses first invalid amount');await page.getByRole('button',{name:/Open service period calendar/}).click();await page.getByRole('dialog').waitFor();await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});assert.equal(await page.getByRole('button',{name:/Open service period calendar/}).evaluate(node=>document.activeElement===node),true);report.checks.push('service calendar keyboard Escape closes and restores focus');await page.evaluate(()=>{const elements=[...document.querySelectorAll('.v3-shell *')].filter(node=>[...node.childNodes].some(child=>child.nodeType===3&&child.textContent.trim()));const sizes=elements.map(node=>parseFloat(getComputedStyle(node).fontSize));elements.forEach((node,index)=>node.style.fontSize=sizes[index]*2+'px')});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);report.checks.push('320px doubled text retains page width');await page.screenshot({path:'.private/ui-qa/billing-v3-320-enlarged.png',fullPage:true});assert.deepEqual(failures,[]);report.pageErrors=failures;report.finalRevision=state.household.revision;fs.writeFileSync(path.join(root,'.private/ui-qa/billing-v3-smoke.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
} catch(error) { report.failure=error.message; fs.writeFileSync(path.join(artifactDir,'billing-v3-smoke.json'),JSON.stringify(report,null,2));throw error; } finally{releaseInitial();releaseAmendment();for(const gate of allReadGates)gate.release();await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
return report;

}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 await runBillingV3Ui(uiHarnessOptions(process.argv.slice(2),process.env));
}
