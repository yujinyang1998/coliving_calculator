const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');

const parts = ['period-strip.html', 'owner-shell.html', 'bills.html', 'payments.html', 'settings-exports.html', 'settings.html', 'household-rules.html', 'people-rooms.html', 'notifications.html', 'start.html'];
const ownerFragment = parts.map(name => fs.readFileSync(path.join(__dirname, name), 'utf8')).join('\n');
function contextState(source,id) {
  return source.replaceAll('window.openai?.widgetState?.modelContent',"window.ownerMobileHouseholdStore.getContext('"+id+"')")
    .replaceAll('event.detail?.globals?.widgetState?.modelContent',"window.ownerMobileHouseholdStore.eventContext(event,'"+id+"')")
    .replace('window.openai?.setWidgetState?.({modelContent:{...combinedState},privateContent:{}})?.catch(()=>{});',"window.ownerMobileHouseholdStore.saveContext('"+id+"',{...combinedState});");
}
function fernApp(source) {
  return source.replaceAll('owner-mobile-simple','owner-mobile-fern')
    .replaceAll('owner-bills-proposal','owner-bills-fern')
    .replaceAll('owner-notifications-panel','owner-notifications-panel-fern')
    .replaceAll('ac-household-drawer','ac-household-drawer-fern')
    .replaceAll("'bp-drawer-'+layout","'bp-drawer-fern-'+layout")
    .replaceAll('window.ownerMobilePreview','window.ownerFernPreview')
    .replaceAll('window.ownerMobileBills','window.ownerFernBills')
    .replaceAll('window.ownerMobilePayments','window.ownerFernPayments')
    .replaceAll('window.ownerMobileSettings','window.ownerFernSettings')
    .replaceAll('window.ownerMobileRules','window.ownerFernRules')
    .replaceAll('window.ownerMobilePeople','window.ownerFernPeople')
    .replaceAll('window.ownerMobileNotifications','window.ownerFernNotifications')
    .replaceAll('owner-payments-dialog','owner-payments-dialog-fern')
    .replace("'bottom','minimal'","'bottom','household-fern'")
    .replace("household:{name:'Household'","household:{name:'Fern House'");
}
const fragment=deduplicateStyles([
  fs.readFileSync(path.join(__dirname,'household-state.html'),'utf8'),
  contextState(ownerFragment,'main'),contextState(fernApp(ownerFragment),'fern'),
  ...['household-setup.html','household-switcher.html','household-fixtures-start.html'].map(name=>fs.readFileSync(path.join(__dirname,name),'utf8'))
].join('\n'));
if(Buffer.byteLength(fragment)>1000000)throw new Error('Combined owner preview exceeds the inline limit.');
fs.writeFileSync(path.join(__dirname, 'owner-mobile.html'), fragment);
console.log('Built work/design/mobile-owner/owner-mobile.html');

const renderer = process.env.VISUALIZE_RENDERER || path.join(os.homedir(), '.codex/plugins/cache/openai-bundled/visualize/1.0.66/skills/visualize/scripts/render.py');
if (!fs.existsSync(renderer)) throw new Error('Set VISUALIZE_RENDERER to the installed Visualize skill scripts/render.py path.');
function render(input, output) {
  const result = spawnSync(process.env.PYTHON || 'python', [renderer, path.join(__dirname,input), path.join(__dirname,output), '--force'], {stdio:'inherit'});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Preview renderer failed for '+input);
  const wrapper=path.join(__dirname,output);
  fs.writeFileSync(wrapper,fs.readFileSync(wrapper,'utf8').replace('sandbox="allow-scripts"','sandbox="allow-scripts allow-downloads"'));
}
render('owner-mobile.html', 'index.html');
const paymentsStart = fs.readFileSync(path.join(__dirname,'payments-preview-start.html'),'utf8');
fs.writeFileSync(path.join(__dirname,'payments-preview.html'),fragment+'\n'+paymentsStart);
render('payments-preview.html','payments-preview-browser.html');
const paymentEntryStart=fs.readFileSync(path.join(__dirname,'payment-entry-preview-start.html'),'utf8');
fs.writeFileSync(path.join(__dirname,'payment-entry-preview.html'),fragment+'\n'+paymentEntryStart);
render('payment-entry-preview.html','payment-entry-preview-browser.html');
const settingsStart=fs.readFileSync(path.join(__dirname,'settings-preview-start.html'),'utf8');
fs.writeFileSync(path.join(__dirname,'settings-preview.html'),fragment+'\n'+settingsStart);
render('settings-preview.html','settings-preview-browser.html');
const rulesStart=fs.readFileSync(path.join(__dirname,'rules-preview-start.html'),'utf8');
fs.writeFileSync(path.join(__dirname,'rules-preview.html'),fragment+'\n'+rulesStart);
render('rules-preview.html','rules-preview-browser.html');
const peopleStart=fs.readFileSync(path.join(__dirname,'people-preview-start.html'),'utf8');
fs.writeFileSync(path.join(__dirname,'people-preview.html'),fragment+'\n'+peopleStart);
render('people-preview.html','people-preview-browser.html');
const invitationStart=fs.readFileSync(path.join(__dirname,'invitation-preview-start.html'),'utf8');
fs.writeFileSync(path.join(__dirname,'invitation-preview.html'),fragment+'\n'+invitationStart);
render('invitation-preview.html','invitation-preview-browser.html');
const setupStart=fs.readFileSync(path.join(__dirname,'household-setup-preview-start.html'),'utf8');
fs.writeFileSync(path.join(__dirname,'household-setup-preview.html'),fragment+'\n'+setupStart);
render('household-setup-preview.html','household-setup-preview-browser.html');
const switcherStart=fs.readFileSync(path.join(__dirname,'household-switcher-preview-start.html'),'utf8');
fs.writeFileSync(path.join(__dirname,'household-switcher-preview.html'),fragment+'\n'+switcherStart);
render('household-switcher-preview.html','household-switcher-preview-browser.html');

const optionStart = fs.readFileSync(path.join(__dirname,'notification-options-start.html'),'utf8');
function candidate(key) {
  const prefix = key[0].toUpperCase()+key.slice(1);
  let source = ownerFragment+'\n'+optionStart;
  source = source.replaceAll('owner-mobile-simple','owner-mobile-'+key)
    .replaceAll('owner-bills-proposal','owner-bills-'+key)
    .replaceAll('owner-notifications-panel','owner-notifications-panel-'+key)
    .replaceAll('ac-household-drawer','ac-household-drawer-'+key)
    .replaceAll("'bp-drawer-'+layout", "'bp-drawer-"+key+"-'+layout")
    .replaceAll('window.ownerMobilePreview','window.ownerNotification'+prefix+'Preview')
    .replaceAll('window.ownerMobileBills','window.ownerNotification'+prefix+'Bills')
    .replaceAll('window.ownerMobilePayments','window.ownerNotification'+prefix+'Payments')
    .replaceAll('window.ownerMobileSettings','window.ownerNotification'+prefix+'Settings')
    .replaceAll('window.ownerMobileRules','window.ownerNotification'+prefix+'Rules')
    .replaceAll('window.ownerMobilePeople','window.ownerNotification'+prefix+'People')
    .replaceAll('window.ownerMobileNotifications','window.ownerNotification'+prefix+'Notifications')
    .replaceAll('owner-payments-dialog','owner-payments-dialog-'+key)
    .replace("'bottom','minimal'", "'bottom','notifications-"+key+"'")
    .replace(/const style='(?:compact|grouped|preview)';/, "const style='"+key+"';")
    .replace('class="viz-dotted-background"','class=""');
  source = source.replace('const initialState=window.openai?.widgetState?.modelContent;',
    "const incomingState=window.openai?.widgetState?.modelContent;const initialState=incomingState?.notificationCandidate==='"+key+"'?incomingState:null;")
    .replace('const combinedState={ownerMobileDesignVersion:1,', "const combinedState={ownerMobileDesignVersion:1,notificationCandidate:'"+key+"',")
    .replace('const saved = window.openai?.widgetState?.modelContent?.bills || window.openai?.widgetState?.modelContent;',
      "const incomingState=window.openai?.widgetState?.modelContent;const saved=incomingState?.notificationCandidate==='"+key+"'?(incomingState.bills||incomingState):null;")
    .replaceAll("window.addEventListener('openai:set_globals',event=>{", "window.addEventListener('openai:set_globals',event=>{if(event.detail?.globals?.widgetState?.modelContent?.notificationCandidate!=='"+key+"')return;");
  return source;
}
let options = fs.readFileSync(path.join(__dirname,'notification-options-layout.html'),'utf8');
for (const key of ['compact','grouped','preview']) options=options.replace('<!-- '+key.toUpperCase()+'_APP -->',()=>candidate(key));
// Full-app candidates repeat the same product-scoped styles. Keep one exact copy.
function deduplicateStyles(source) {
  const seen=new Set();
  return source.replace(/^<style>\r?\n[\s\S]*?^<\/style>/gm,block=>{
    if(seen.has(block))return '';
    seen.add(block);
    return block;
  });
}
options=deduplicateStyles(options);
if (Buffer.byteLength(options)>1000000) throw new Error('Notification options exceed the inline preview limit.');
fs.writeFileSync(path.join(__dirname,'notification-options.html'),options);
render('notification-options.html','notification-options-preview.html');

function paymentActionCandidate(key) {
  const prefix=key[0].toUpperCase()+key.slice(1),candidateId='owner-payment-action-'+key;
  const config=fs.readFileSync(path.join(__dirname,'payment-action-'+key+'-config.html'),'utf8');
  const actionStart=fs.readFileSync(path.join(__dirname,'payment-action-options-start.html'),'utf8');
  const wordingControls=fs.readFileSync(path.join(__dirname,'payment-action-wording-controls.html'),'utf8');
  let source=[config,ownerFragment,actionStart,wordingControls].join('\n');
  source=source.replaceAll('owner-mobile-simple',candidateId)
    .replaceAll('owner-bills-proposal',candidateId+'-bills')
    .replaceAll('owner-notifications-panel',candidateId+'-notifications')
    .replaceAll('ac-household-drawer',candidateId+'-drawer')
    .replaceAll("'bp-drawer-'+layout","'bp-payment-action-"+key+"-'+layout")
    .replaceAll('window.ownerMobilePreview','window.ownerPayment'+prefix+'Preview')
    .replaceAll('window.ownerMobileBills','window.ownerPayment'+prefix+'Bills')
    .replaceAll('window.ownerMobilePayments','window.ownerPayment'+prefix+'Payments')
    .replaceAll('window.ownerMobileSettings','window.ownerPayment'+prefix+'Settings')
    .replaceAll('window.ownerMobileRules','window.ownerPayment'+prefix+'Rules')
    .replaceAll('window.ownerMobilePeople','window.ownerPayment'+prefix+'People')
    .replaceAll('window.ownerMobileNotifications','window.ownerPayment'+prefix+'Notifications')
    .replaceAll('owner-payments-dialog',candidateId+'-dialog')
    .replace("'bottom','minimal'","'bottom','payment-action-"+key+"'")
    .replace('class="viz-dotted-background"','class=""');
  source=source.replace('const initialState=window.openai?.widgetState?.modelContent;',
    "const incomingState=window.openai?.widgetState?.modelContent;const initialState=incomingState?.paymentActionCandidate==='"+key+"'?incomingState:null;")
    .replace('const combinedState={ownerMobileDesignVersion:1,',"const combinedState={ownerMobileDesignVersion:1,paymentActionCandidate:'"+key+"',")
    .replace('const saved = window.openai?.widgetState?.modelContent?.bills || window.openai?.widgetState?.modelContent;',
      "const incomingState=window.openai?.widgetState?.modelContent;const saved=incomingState?.paymentActionCandidate==='"+key+"'?(incomingState.bills||incomingState):null;")
    .replaceAll("window.addEventListener('openai:set_globals',event=>{","window.addEventListener('openai:set_globals',event=>{if(event.detail?.globals?.widgetState?.modelContent?.paymentActionCandidate!=='"+key+"')return;");
  return source;
}
let paymentOptions=fs.readFileSync(path.join(__dirname,'payment-action-options-layout.html'),'utf8');
for(const key of ['header','floating','strip'])paymentOptions=paymentOptions.replace('<!-- '+key.toUpperCase()+'_APP -->',()=>paymentActionCandidate(key));
paymentOptions=deduplicateStyles(paymentOptions);
if(Buffer.byteLength(paymentOptions)>1000000)throw new Error('Payment action options exceed the inline preview limit.');
fs.writeFileSync(path.join(__dirname,'payment-action-options.html'),paymentOptions);
render('payment-action-options.html','payment-action-options-preview.html');
