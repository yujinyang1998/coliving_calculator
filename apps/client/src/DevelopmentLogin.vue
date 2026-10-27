<script setup>
import { ref } from 'vue';
import { firebaseAuth } from './firebase-auth.js';
import { developmentAccounts } from './development-accounts.js';
const emit = defineEmits(['signed-in']);
const busy = ref(false), error = ref('');
async function signIn(actor) {
  if (busy.value) return;
  busy.value = true; error.value = '';
  try { await firebaseAuth.signIn(actor); emit('signed-in'); }
  catch (cause) { error.value = cause.message; }
  finally { busy.value = false; }
}
</script>
<template>
  <h1>Local fictional household</h1>
  <p>No real accounts or hosted data are used. Choose an account to try the current billing workflow.</p>
  <fieldset :disabled="busy">
    <legend>Fictional account</legend>
    <button v-for="account in developmentAccounts" :key="account.id" @click="signIn(account.id)">{{ account.name }}</button>
  </fieldset>
  <p v-if="error" class="error" role="alert">{{ error }}</p>
</template>
<style scoped>
h1{font-size:24px}fieldset{border:0;padding:0;display:grid;gap:10px}legend{padding:0;margin-bottom:8px;font-weight:600}button{min-height:44px;padding:10px 14px;border:1px solid var(--border);background:white;border-radius:6px;text-align:left}
</style>
