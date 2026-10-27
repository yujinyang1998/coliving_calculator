<script setup>
import { ref } from 'vue';
import { firebaseAuth } from './firebase-auth.js';
import WebInput from './WebInput.js';
const emit = defineEmits(['signed-in']);
const email = ref(''), password = ref(''), busy = ref(false), error = ref(''), message = ref('');
const verification = ref(!!firebaseAuth.currentUser() && !firebaseAuth.currentUser().emailVerified);
const emailField = ref(null), passwordField = ref(null);
function nativeInput(field) {
  const element = field?.value?.$el || field?.value;
  return element?.matches?.('input') ? element : element?.querySelector?.('input');
}
function focusEmail() { nativeInput(emailField)?.focus(); }
function focusPassword() { nativeInput(passwordField)?.focus(); }
async function run(action) {
  if (busy.value) return;
  busy.value = true; error.value = ''; message.value = '';
  try { await action(); } catch (cause) { error.value = cause.message || 'Sign-in could not finish. Please try again.'; }
  finally { busy.value = false; }
}
function signIn() {
  if (busy.value) return;
  // Browser autofill may update a native value without emitting an input event.
  const latestEmail = (nativeInput(emailField)?.value ?? email.value).trim();
  const latestPassword = nativeInput(passwordField)?.value ?? password.value;
  email.value = latestEmail; password.value = latestPassword;
  if (!latestEmail) { error.value = 'Enter your household email.'; focusEmail(); return; }
  if (!latestPassword) { error.value = 'Enter your password.'; focusPassword(); return; }
  return run(async () => {
  await firebaseAuth.signIn(latestEmail, latestPassword);
  password.value = '';
  verification.value = firebaseAuth.currentUser()?.emailVerified !== true;
  if (!verification.value) emit('signed-in');
}); }
function resetPassword() {
  const latestEmail = (nativeInput(emailField)?.value ?? email.value).trim();
  if (!latestEmail) { error.value = 'Enter your household email first.'; focusEmail(); return; }
  return run(async () => {
  await firebaseAuth.sendPasswordReset(latestEmail);
  message.value = 'If this email has an account, a password setup or reset link has been sent. Check your inbox.';
}); }
function sendVerification() { return run(async () => { await firebaseAuth.sendVerification(); message.value = 'Check your inbox for the verification link, then return here.'; }); }
function checkVerification() { return run(async () => {
  await firebaseAuth.refreshVerification();
  verification.value = firebaseAuth.currentUser()?.emailVerified !== true;
  if (verification.value) message.value = 'Your email is not verified yet. Open the verification link first.';
  else emit('signed-in');
}); }
</script>
<template>
  <section class="password-login" aria-labelledby="password-title">
    <h1 id="password-title">Welcome to your household</h1>
    <p class="muted">Sign in with your approved email and password.</p>
    <form v-if="!verification" @submit.prevent="signIn">
      <label class="field" for="password-email-control" @click="focusEmail">Email
        <WebInput id="password-email-control" ref="emailField" v-model="email" type="email" name="username" aria-label="Email" autocomplete="username" inputmode="email" maxlength="254" required aria-required="true" autocapitalize="none" :spellcheck="false" enterkeyhint="next" @confirm="focusPassword" :disabled="busy" />
      </label>
      <label class="field" for="password-value-control" @click="focusPassword">Password
        <WebInput id="password-value-control" ref="passwordField" v-model="password" type="password" name="password" aria-label="Password" autocomplete="current-password" maxlength="4096" required aria-required="true" autocapitalize="none" :spellcheck="false" enterkeyhint="go" @confirm="signIn" :disabled="busy" />
      </label>
      <button id="password-sign-in" type="submit" form-type="submit" class="btn btn-primary" :disabled="busy" @click="signIn">{{ busy ? 'Signing in…' : 'Sign in' }}</button>
      <button type="button" class="btn" :disabled="busy" @click="resetPassword">Set up or reset password</button>
    </form>
    <div v-else>
      <p>Verify your email before opening the household. Your saved records and unfinished forms are kept.</p>
      <button class="btn btn-primary" :disabled="busy" @click="checkVerification">I have verified my email</button>
      <button class="btn" :disabled="busy" @click="sendVerification">Send verification email</button>
    </div>
    <p v-if="error" role="alert" class="error">{{ error }}</p>
    <p v-if="message" role="status" class="notice">{{ message }}</p>
  </section>
</template>
<style scoped>
.password-login{min-width:0}.password-login h1{font-size:1.8rem;line-height:1.2;margin:0 0 12px}.password-login .field{margin:20px 0;display:flex;flex-direction:column;gap:8px}.password-login .v3-native-input{min-height:46px;box-sizing:border-box;width:100%;font-size:16px;border:1px solid var(--border,#cdd7ca);border-radius:8px;padding:10px}.password-login .btn{width:100%;margin-top:12px;min-height:44px;white-space:normal}.password-login .v3-native-input:focus-visible,.password-login button:focus-visible{outline:3px solid #33805c;outline-offset:3px}
</style>
