<script setup>
import { computed, ref, watch } from 'vue';
import { onShow, onHide, onUnload } from '@dcloudio/uni-app';
import ProtectedShell from './ProtectedShell.vue';
import { actor, member, login, namedAccounts, ready, loading, storageError, initializePreview, reset, datasetMode, sourceError, setHistoryMode, switchDataset, sharedBackend, sessionError, sessionErrorCode, signInAgain, logout } from './household-preview-store.js';
import { publicSections, accountSections } from './demo-login.js';
import { rememberDestination, takeDestination } from './preview-navigation.js';
const props = defineProps({ section: String, billId: String, invoiceId: String, residentId: String, recipientId: String, action: String });
const email = ref(''), password = ref(''), error = ref('');
const dev = import.meta.env.DEV;
const isPublic = computed(() => publicSections.includes(props.section));
const allowed = computed(() => actor.value && (member.value || accountSections.includes(props.section)));
let active = false, redirecting = false;
function redirect(url) {
  if (redirecting) return;
  redirecting = true;
  uni.reLaunch({ url, fail: () => {}, complete: () => { redirecting = false; } });
}
function guard() {
  if (!active || !ready.value) return;
  if (sharedBackend) { if (isPublic.value && allowed.value) redirect(takeDestination()); return; }
  if (isPublic.value) return;
  if (!actor.value) {
    rememberDestination(props.section, props);
    redirect('/pages/login/index');
  } else if (!allowed.value) redirect('/pages/households/index');
}
onShow(async () => {
  active = true;
  {
    await initializePreview();
    if (['bill-add','invoice-detail'].includes(props.section)||props.invoiceId||props.billId&&!props.billId.startsWith('history-')) setHistoryMode('new');
    else if (props.billId?.startsWith('history-')) setHistoryMode('history');
    guard();
  }
});
onHide(() => { active = false; });
onUnload(() => { active = false; });
watch([actor, ready], () => { error.value = ''; password.value = ''; guard(); });
function submit() {
  if (!ready.value) return;
  if (!login(email.value, password.value)) { password.value = ''; error.value = 'Choose a local account and use the password demo-only.'; return; }
  password.value = ''; error.value = '';
  redirect(member.value ? takeDestination() : '/pages/households/index');
}
function choose(account) { email.value = account.email; password.value = 'demo-only'; }
function resetStorage() {
  uni.showModal({ title: 'Reset saved records?', content: 'This resets the selected local dataset. Workbook history and other datasets are preserved.', confirmText: 'Reset demo', success: async result => { if (result.confirm) { await reset(); await initializePreview(); } } });
}
</script>
<template>
  <view v-if="sharedBackend && (!ready || !allowed)" class="auth-wrap"><view class="auth-card" aria-live="polite"><text class="eyebrow">Shared household</text><text class="page-title">{{ loading ? 'Opening your household…' : sessionErrorCode==='FORBIDDEN' ? 'Household access needed' : 'Connect to your household' }}</text><text v-if="sessionError" class="error" role="alert">{{ sessionError }}</text><text v-else-if="!loading" class="muted">Sign in with the email registered for your household. Ask the primary owner if your account has not been connected yet.</text><view v-if="!loading" class="actions"><button id="retry-household" class="btn btn-primary" @click="initializePreview">Try again</button><button v-if="sessionErrorCode==='UNAUTHENTICATED'" id="sign-in-again" class="btn" @click="signInAgain">Sign in again</button><button v-if="sessionErrorCode==='FORBIDDEN'" class="btn" @click="logout">Use another account</button></view></view></view>
  <view v-else-if="!ready" class="auth-wrap"><view class="auth-card" aria-live="polite"><text class="page-title">{{ loading ? 'Opening your household…' : 'Household unavailable' }}</text><text v-if="sourceError||storageError" class="error" role="alert">{{ sourceError||storageError }}</text><view v-if="!loading" class="actions"><button id="retry-household" class="btn btn-primary" @click="initializePreview">Try again</button><button v-if="!sourceError" class="btn btn-danger" @click="resetStorage">Reset saved records</button></view><details v-if="!loading"><summary>Developer tools</summary><button id="login-switch-dataset" class="btn" @click="switchDataset(datasetMode==='workbook'?'synthetic':'workbook')">{{ datasetMode==='workbook'?'Open synthetic sample':'Return to workbook household' }}</button></details></view></view>
  <view v-else-if="!sharedBackend && (isPublic || !allowed)" class="auth-wrap">
    <view class="auth-card">
      <text class="eyebrow">Co-living calculator · local preview</text>
      <text class="page-title">{{ section === 'register' ? 'Registration' : section === 'recovery' ? 'Account recovery' : 'Welcome to your household' }}</text>
      <template v-if="!['register','recovery'].includes(section)">
        <text class="muted">{{ datasetMode==='workbook'?'Choose a household member to open their local view.':'Choose a sample resident to explore their view. These are fictional accounts.' }}</text>
        <view class="account-options"><button v-for="a in namedAccounts" :key="a.id" class="account-choice" :class="{ chosen: email === a.email }" @click="choose(a)"><text class="account-name">{{ a.name }}</text><text class="account-role">{{ a.role }}</text></button></view>
        <form @submit="submit">
          <label class="field">Local account<input id="login-email" v-model="email" type="text" autocomplete="off" :placeholder="namedAccounts[0]?.email||'Choose an account above'" /></label>
          <label class="field">Local password<input id="login-password" v-model="password" password autocomplete="off" @confirm="submit" /></label>
          <text v-if="error" id="login-error" class="error" role="alert">{{ error }}</text>
          <button id="login-submit" class="btn btn-primary login-action" form-type="submit">Open household</button>
        </form>
        <text class="help">All local accounts use <strong>demo-only</strong>. These aliases simulate sign-in and are not real email accounts.</text>
        <details class="login-tools"><summary>Developer tools</summary><button id="login-switch-dataset" class="btn" @click="switchDataset(datasetMode==='workbook'?'synthetic':'workbook')">{{ datasetMode==='workbook'?'Open synthetic sample':'Return to workbook household' }}</button></details>
      </template>
      <template v-else><text class="muted">Real accounts and email recovery are planned for the shared pilot. Choose an available household account in this local preview.</text><navigator class="btn btn-primary" url="/pages/login/index">Back to local sign-in</navigator></template>
    </view>
  </view>
  <ProtectedShell v-else :key="actor" :section="section" :bill-id="billId" :invoice-id="invoiceId" :resident-id="residentId" :recipient-id="recipientId" :action="action" />
</template>
<style scoped>
.auth-wrap{max-width:600px;min-height:100vh;box-sizing:border-box;margin:auto;padding:48px 24px;display:flex;align-items:center}.auth-card{flex:1;background:white;border:1px solid var(--border);border-radius:12px;padding:32px;min-width:0}.auth-card>.page-title{margin-bottom:12px}.auth-card>.muted{display:block;margin-bottom:24px}.account-options{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:20px 0}.account-choice{display:flex;flex-direction:column;align-items:flex-start;justify-content:center;text-align:left;border:1px solid var(--border);border-radius:8px;background:var(--surface);padding:10px 12px;margin:0;line-height:1.3;min-height:64px}.account-choice.chosen{border-color:var(--accent);background:var(--accent-soft)}.account-name{font-weight:650}.account-role{font-size:12px;color:var(--muted);margin-top:4px}.login-action{width:100%;margin-top:20px}.help{display:block;margin-top:16px;font-size:13px;line-height:1.6;color:var(--muted)}
@media(max-width:760px){.auth-wrap{display:block;padding:32px 16px}.auth-card{padding:24px 20px}}
</style>
