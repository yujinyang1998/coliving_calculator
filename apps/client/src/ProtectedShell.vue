<script setup>
import { computed } from 'vue';
import Household from './Household.vue';
import MonthlyBills from './MonthlyBills.vue';
import MonthlyOverview from './MonthlyOverview.vue';
import AttendancePanel from './AttendancePanel.vue';
import BalancesPanel from './BalancesPanel.vue';
import ImportedWorkspace from './ImportedWorkspace.vue';
import BillingPeriodPicker from './BillingPeriodPicker.vue';
import CurrentBillingTasks from './CurrentBillingTasks.vue';
import InvoiceComposer from './InvoiceComposer.vue';
import InvoiceDetail from './InvoiceDetail.vue';
import DraftRecovery from './DraftRecovery.vue';
import { displayName, view, importedView, selectedHistoryPeriodId, selectHistoryPeriod, getDraft, clearDraft, hasUnsavedImportedChanges, act, owner, member, actor, logout, reset, error, notice, saving, conflict, reloadSaved, datasetMode, historyMode, householdName, switchDataset, sourceWarning, sourceError, sharedBackend, stagingEnvironment } from './household-preview-store.js';
const props = defineProps({ section: String, billId: String, invoiceId: String, residentId: String, recipientId: String, action: String });
const sections = [['index','Overview'],['bills','Bills'],['attendance','Attendance'],['balances','Balances'],['people','Household']];
const active = computed(() => props.section === 'overview' ? 'index' : ['bill-detail','invoice-detail','bill-add'].includes(props.section) ? 'bills' : ['splitting','settings'].includes(props.section) ? 'people' : props.section === 'reimbursements' ? 'balances' : props.section);
const householdSections = ['people','splitting','settings'];
const historySections = ['overview','bills','attendance','bill-detail'];
const historical = computed(() => datasetMode.value === 'workbook' && historySections.includes(props.section)
  && (props.section === 'bill-detail' ? props.billId?.startsWith('history-') : historyMode.value === 'history'));
async function runImportedCommand(type, fields, revision) {
  const saved = await act(type, fields, revision);
  if (!saved) throw new Error(error.value || 'This change could not be saved. Your entries are retained.');
  return true;
}
const importedProps = computed(() => ({ view: importedView.value, periodId: selectedHistoryPeriodId.value, section: props.section,
  billId: props.billId, owner: owner.value, actorId: actor.value, saving: saving.value, error: error.value,
  getDraft, clearDraft, hasUnsavedChanges: hasUnsavedImportedChanges, runCommand: runImportedCommand, showPeriodPicker: false, sourceReviewAllowed: !sharedBackend }));
function resetDemo() { uni.showModal({ title: datasetMode.value === 'workbook' ? 'Restore corrected Excel records?' : 'Reset saved demo?', content: datasetMode.value === 'workbook' ? 'This removes local edits, new bills and all recorded payments from this household, and restores the corrected Excel records. The separate developer sample is preserved.' : 'This resets only the saved developer sample. The workbook household is preserved.', confirmText: 'Reset records', success: result => { if (result.confirm) reset(); } }); }
function changeDataset() { uni.showModal({ title: 'Switch local dataset?', content: 'Saved records remain in their separate datasets. You will be signed out and unsaved forms will be discarded.', confirmText: 'Switch', success: result => { if (result.confirm) switchDataset(datasetMode.value === 'workbook' ? 'synthetic' : 'workbook'); } }); }
</script>
<template>
  <view class="app-layout">
    <view class="sidebar">
      <navigator url="/pages/index/index" class="brand"><text class="brand-mark">C</text><view><text class="brand-name">Co-living</text><text class="brand-subtitle">Household calculator</text></view></navigator>
      <view v-if="member" class="side-nav" role="navigation" aria-label="Main navigation"><navigator v-for="[id,label] in sections" :key="id" :id="'nav-'+id" :url="'/pages/'+id+'/index'" :class="{active:active===id}" :aria-current="active===id?'page':undefined">{{ label }}</navigator></view>
      <view class="sidebar-account"><text class="account-person">{{ displayName(actor) }}</text><text class="muted small">{{ view.isPrimaryOwner ? 'Primary owner' : owner ? 'Billing owner' : member ? 'Resident' : 'Sample account' }}</text><navigator url="/pages/account/index">My account</navigator><button id="logout" class="text-button" @click="logout">Log out</button></view>
    </view>
    <view class="main-column">
      <view class="app-topbar"><view><text class="household-label">{{ member ? householdName : 'Co-living calculator' }}</text><text class="local-label">{{ sharedBackend ? 'Shared household · saved online' : 'Local preview · saved in this browser' }}</text></view><details class="mobile-menu"><summary aria-label="Household and account menu">Menu</summary><view class="menu-panel"><navigator v-if="member" url="/pages/people/index">Household</navigator><navigator url="/pages/account/index">My account</navigator><button class="text-button" @click="logout">Log out {{ displayName(actor) }}</button></view></details><text class="desktop-person">{{ displayName(actor) }}</text></view>
      <main class="main-content">
        <view v-if="stagingEnvironment" id="staging-notice" class="staging-notice" role="note" aria-label="Test environment"><strong>Test household · staging copy</strong><text>Changes here do not affect your live household.</text></view>
        <DraftRecovery />
        <view v-if="error" id="household-error" class="error global-message" role="alert"><text>{{ error }}</text><button v-if="conflict" class="btn" @click="reloadSaved">Reload saved changes and review drafts</button></view>
        <view v-if="saving" class="notice global-message" role="status">{{ sharedBackend ? 'Saving to your household…' : 'Saving in this browser…' }}</view><view v-else-if="notice" class="notice global-message" role="status">{{ notice }}</view>
        <view v-if="sourceWarning" class="notice global-message" role="status">{{ sourceWarning }}</view>
        <view v-if="sourceError" class="notice global-message" role="status"><p>Saved Excel records are available. {{ sourceError }}</p><button class="btn" :disabled="saving" @click="reloadSaved">Retry source refresh</button></view>
        <BillingPeriodPicker v-if="datasetMode==='workbook'&&['overview','bills','attendance'].includes(section)" />
        <template v-if="historical"><ImportedWorkspace v-bind="importedProps" @update:period-id="selectHistoryPeriod" /><CurrentBillingTasks v-if="section==='overview'" /></template>
        <MonthlyOverview v-else-if="section==='overview'" :unified="datasetMode==='workbook'" />
        <MonthlyBills v-else-if="section==='bills'" :unified="datasetMode==='workbook'" />
        <InvoiceComposer v-else-if="section==='bill-add'" :repeat-invoice-id="action==='repeat'?invoiceId:''" />
        <InvoiceDetail v-else-if="['invoice-detail','bill-detail'].includes(section)" :invoice-id="invoiceId" :bill-id="billId" :action="action" />
        <AttendancePanel v-else-if="section==='attendance'" :bill-id="billId" :resident-id="residentId" />
        <template v-else-if="['balances','reimbursements'].includes(section)"><ImportedWorkspace v-if="datasetMode==='workbook'" v-bind="importedProps" section="balances" @update:period-id="selectHistoryPeriod" /><BalancesPanel v-if="datasetMode!=='workbook'||view.bills.length" :embedded="datasetMode==='workbook'" :recipient-id="recipientId" :action="action" :invoice-id="invoiceId" /></template>
        <template v-else-if="householdSections.includes(section)">
          <view v-if="['people','splitting','settings'].includes(section)" class="subnav" role="navigation" aria-label="Household sections"><navigator url="/pages/people/index" :class="{active:section==='people'}">People & rooms</navigator><navigator url="/pages/splitting/index" :class="{active:section==='splitting'}">Splitting rules</navigator><navigator v-if="owner" url="/pages/settings/index" :class="{active:section==='settings'}">Settings & history</navigator></view>
          <Household :section="section==='bill-detail'?'bills':section" :bill-id="billId" />
        </template>
        <view v-else-if="section==='account'" class="account-page"><view class="page-header"><view><text class="eyebrow">{{ sharedBackend ? 'Shared household' : 'Local preview' }}</text><text class="page-title">My account</text></view></view><view class="panel stack"><text class="section-title">{{ displayName(actor) }}</text><text class="muted">{{ sharedBackend ? 'Your verified account connects to the shared household. Saved changes are available on your other devices; unfinished forms stay on this device.' : 'Sign-in simulates household permissions locally. Saved records stay in this browser when you log out or refresh.' }}</text><view class="actions"><button class="btn" @click="logout">Log out</button><button v-if="owner&&!sharedBackend" id="reset-household" class="btn btn-danger" @click="resetDemo">{{ datasetMode==='workbook'?'Restore corrected Excel records':'Reset saved demo' }}</button></view></view><details v-if="owner&&!sharedBackend" class="panel"><summary>Local developer tools</summary><text class="muted">The workbook household and synthetic sample use separate saved datasets. Switching signs you out.</text><button id="switch-dataset" class="btn" :disabled="saving" @click="changeDataset">{{ datasetMode==='workbook'?'Open synthetic sample':'Return to workbook household' }}</button></details></view>
        <view v-else class="stack"><view class="page-header"><text class="page-title">{{ section==='households'?'My households':section==='household-add'?'Create household':'Join household' }}</text></view><view class="panel stack"><template v-if="member"><text class="section-title">{{ householdName }}</text><navigator class="btn btn-primary" url="/pages/index/index">Open household</navigator></template><template v-else><text class="section-title">No household membership</text><text class="muted">This account has no access to the selected household. Log out and choose an existing resident.</text><button class="btn" @click="logout">Choose another account</button></template><text class="muted">{{ sharedBackend ? 'Ask the primary owner to connect or update household access.' : 'Household creation, invitations and real accounts will be available with the shared pilot.' }}</text></view></view>
      </main>
    </view>
    <view v-if="member" class="bottom-nav" role="navigation" aria-label="Phone navigation"><navigator v-for="[id,label] in sections.slice(0,4)" :key="id" :url="'/pages/'+id+'/index'" :class="{active:active===id}" :aria-current="active===id?'page':undefined">{{ id==='index'?'Home':label }}</navigator></view>
  </view>
</template>
<style scoped>
.staging-notice{display:flex;flex-direction:column;gap:4px;margin-bottom:20px;padding:12px 16px;border:1px solid #d6b85b;border-radius:8px;background:#fff7d9;color:#5e4700;font-size:14px;line-height:1.5;overflow-wrap:anywhere}
.source-switch{display:flex;gap:8px;margin-bottom:26px}.source-switch .btn{min-width:100px}.account-page details .btn{margin-top:16px}
.app-layout{min-height:100vh}.sidebar{position:fixed;inset:0 auto 0 0;width:224px;box-sizing:border-box;padding:32px 20px;background:#f3f6f3;border-right:1px solid var(--border);display:flex;flex-direction:column;z-index:10}.brand{display:flex;gap:12px;align-items:center;text-decoration:none;color:var(--ink);padding:0}.brand-mark{display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:9px;background:var(--accent);color:white;font-size:22px;font-weight:700}.brand-name{display:block;font-size:20px;font-weight:700;line-height:1.3}.brand-subtitle{display:block;font-size:11px;color:var(--muted);white-space:nowrap}.side-nav{margin-top:44px;display:flex;flex-direction:column;gap:6px}.side-nav navigator{padding:13px 16px;min-height:48px;box-sizing:border-box;color:var(--muted);border-radius:8px;font-size:15px}.side-nav navigator.active{background:#e1ebe3;color:var(--accent);font-weight:650}.sidebar-account{margin-top:auto;border-top:1px solid var(--border);padding:20px 12px 0;display:flex;flex-direction:column;align-items:flex-start;gap:6px}.account-person{font-size:15px;font-weight:650}.sidebar-account navigator{font-size:13px;padding:10px 0}.text-button{background:none;border:0;padding:10px 0;margin:0;font-size:13px;color:var(--muted);text-align:left;line-height:1.4;min-height:44px}.text-button::after{border:0}.main-column{margin-left:224px;min-width:0}.app-topbar{display:flex;justify-content:space-between;align-items:center;padding:20px 36px;border-bottom:1px solid var(--border);background:white;min-height:80px;box-sizing:border-box}.household-label{display:block;font-size:16px;font-weight:650}.local-label{display:block;font-size:12px;color:var(--muted);margin-top:3px}.desktop-person{font-size:14px;color:var(--muted)}.main-content{display:block;max-width:1240px;box-sizing:border-box;padding:32px 36px 64px;margin:auto;min-width:0}.global-message{margin-bottom:20px}.subnav{display:flex;gap:24px;flex-wrap:wrap;border-bottom:1px solid var(--border);margin-bottom:28px}.subnav navigator{font-size:14px;padding:12px 0;border-bottom:2px solid transparent;color:var(--muted)}.subnav navigator.active{border-color:var(--accent);color:var(--accent);font-weight:650}.mobile-menu,.bottom-nav{display:none}.account-page{max-width:760px}
@media(max-width:959px){.sidebar{display:none}.main-column{margin:0}.desktop-person{display:none}.app-topbar{padding:16px 20px;min-height:76px}.main-content{padding:24px 20px 112px}.mobile-menu{display:block;position:relative}.mobile-menu>summary{min-width:44px;min-height:44px;display:flex;align-items:center;justify-content:center;font-size:14px;color:var(--accent);cursor:pointer;list-style:none}.menu-panel{position:absolute;right:0;top:48px;z-index:40;width:210px;background:white;border:1px solid var(--border);border-radius:8px;box-shadow:0 8px 24px #20332f14;padding:8px}.menu-panel navigator,.menu-panel button{display:block;padding:12px;box-sizing:border-box;width:100%;font-size:14px;text-align:left}.bottom-nav{position:fixed;bottom:0;left:0;right:0;display:flex;background:#fff;border-top:1px solid var(--border);padding:4px 8px calc(4px + env(safe-area-inset-bottom));z-index:30}.bottom-nav navigator{flex:1;text-align:center;font-size:13px;padding:16px 2px;min-height:52px;box-sizing:border-box;border-radius:6px;color:var(--muted);white-space:nowrap}.bottom-nav navigator.active{color:var(--accent);background:var(--accent-soft);font-weight:650}}
@media(max-width:360px){.main-content{padding:20px 12px 108px}.app-topbar{padding:14px 12px}.subnav{gap:14px}.subnav navigator{font-size:12px}.bottom-nav navigator{font-size:12px}}
@media(max-width:959px){
 .app-layout{min-height:100svh}
 .app-topbar{min-height:64px;padding:calc(12px + env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) 12px max(16px,env(safe-area-inset-left));gap:8px}
 .app-topbar>view{min-width:0}.household-label{overflow-wrap:anywhere}
 .local-label{font-size:11px}.main-content{padding:20px max(16px,env(safe-area-inset-right)) calc(112px + env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left))}
 .bottom-nav{padding-left:max(8px,env(safe-area-inset-left));padding-right:max(8px,env(safe-area-inset-right))}
 .bottom-nav navigator{white-space:normal;overflow-wrap:anywhere}
 .source-switch{margin-bottom:20px}
}
@media(max-width:360px){.main-content{padding-left:max(12px,env(safe-area-inset-left));padding-right:max(12px,env(safe-area-inset-right))}.app-topbar{padding-left:max(12px,env(safe-area-inset-left));padding-right:max(12px,env(safe-area-inset-right))}}
</style>
