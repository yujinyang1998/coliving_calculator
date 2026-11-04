const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');

const parts = ['period-strip.html', 'owner-shell.html', 'bills.html', 'payments.html', 'notifications.html', 'start.html'];
const fragment = parts.map(name => fs.readFileSync(path.join(__dirname, name), 'utf8')).join('\n');
fs.writeFileSync(path.join(__dirname, 'owner-mobile.html'), fragment);
console.log('Built work/design/mobile-owner/owner-mobile.html');

const renderer = process.env.VISUALIZE_RENDERER || path.join(os.homedir(), '.codex/plugins/cache/openai-bundled/visualize/1.0.57/skills/visualize/scripts/render.py');
if (!fs.existsSync(renderer)) throw new Error('Set VISUALIZE_RENDERER to the installed Visualize skill scripts/render.py path.');
function render(input, output) {
  const result = spawnSync(process.env.PYTHON || 'python', [renderer, path.join(__dirname,input), path.join(__dirname,output), '--force'], {stdio:'inherit'});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Preview renderer failed for '+input);
}
render('owner-mobile.html', 'index.html');
const paymentsStart = fs.readFileSync(path.join(__dirname,'payments-preview-start.html'),'utf8');
fs.writeFileSync(path.join(__dirname,'payments-preview.html'),fragment+'\n'+paymentsStart);
render('payments-preview.html','payments-preview-browser.html');

const optionStart = fs.readFileSync(path.join(__dirname,'notification-options-start.html'),'utf8');
function candidate(key) {
  const prefix = key[0].toUpperCase()+key.slice(1);
  let source = fragment+'\n'+optionStart;
  source = source.replaceAll('owner-mobile-simple','owner-mobile-'+key)
    .replaceAll('owner-bills-proposal','owner-bills-'+key)
    .replaceAll('owner-notifications-panel','owner-notifications-panel-'+key)
    .replaceAll('ac-household-drawer','ac-household-drawer-'+key)
    .replaceAll("'bp-drawer-'+layout", "'bp-drawer-"+key+"-'+layout")
    .replaceAll('window.ownerMobilePreview','window.ownerNotification'+prefix+'Preview')
    .replaceAll('window.ownerMobileBills','window.ownerNotification'+prefix+'Bills')
    .replaceAll('window.ownerMobilePayments','window.ownerNotification'+prefix+'Payments')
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
if (Buffer.byteLength(options)>1000000) throw new Error('Notification options exceed the inline preview limit.');
fs.writeFileSync(path.join(__dirname,'notification-options.html'),options);
render('notification-options.html','notification-options-preview.html');
