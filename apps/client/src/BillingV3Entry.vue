<script setup>
import { onMounted, onUnmounted, ref } from 'vue';
import BillingV3Shell from './BillingV3Shell.vue';
import PasswordLogin from './PasswordLogin.vue';
import HouseholdLoading from './HouseholdLoading.vue';
import { billingReadCache } from './billing-v3-read-cache.js';
import { firebaseAuth, firebaseAuthConfigured } from './firebase-auth.js';
const props = defineProps({ section: String, billId: String, invoiceId: String, residentId: String, recipientId: String, action: String });
const signedIn = ref(false), opening = ref(true), error = ref(''), sessionUid = ref('');
let unsubscribe;
function acceptUser(user) {
  sessionUid.value = user?.uid || ''; signedIn.value = user?.emailVerified === true;
  if (signedIn.value) billingReadCache.bindUser(sessionUid.value); else billingReadCache.clear();
}
async function refreshLogin() {
  opening.value = true; error.value = '';
  try { acceptUser(await firebaseAuth.ready()); }
  catch (cause) { error.value = cause.message; acceptUser(null); }
  finally { opening.value = false; }
}
async function signedOut() {
  acceptUser(null);
  try { await firebaseAuth.signOut(); } catch { error.value = 'Sign-out could not finish. Retry before using another account.'; }
}
onMounted(() => {
  if (firebaseAuthConfigured) {
    refreshLogin();
    unsubscribe = firebaseAuth.subscribe(acceptUser, cause => { error.value = cause.message; acceptUser(null); });
  } else { opening.value = false; error.value = 'Household sign-in is not configured. No local sample has been loaded.'; }
});
onUnmounted(() => unsubscribe?.());
</script>
<template>
  <BillingV3Shell v-if="signedIn" :key="sessionUid" v-bind="props" @signed-out="signedOut" />
  <main v-else class="login-frame">
    <section class="login-panel" aria-live="polite">
      <p class="eyebrow">Co-living calculator</p>
      <HouseholdLoading v-if="opening" />
      <PasswordLogin v-else-if="firebaseAuthConfigured" @signed-in="refreshLogin" />
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </section>
  </main>
</template>
<style scoped>
.login-frame{min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px 16px;box-sizing:border-box;background:var(--surface,#f5f7f2)}.login-panel{width:100%;max-width:450px;box-sizing:border-box;padding:28px;border:1px solid var(--border,#dce3d7);background:white;border-radius:14px}.eyebrow{font-size:13px;font-weight:600;color:#46664d;margin:0 0 18px}@media(max-width:360px){.login-panel{padding:20px 16px}}
</style>
