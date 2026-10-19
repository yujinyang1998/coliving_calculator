<script setup>
import { currentFormInputValue } from './form-input.js';
import { computed, watch } from 'vue';
import { actor, state, view, owner, money, saving, act, getDraft, clearDraft, newId, displayName } from './household-preview-store.js';
import { amountCents } from '../../../packages/calculation/manual-billing.js';
import { dateFieldError } from './date-field-state.js';
import { todayInSingapore } from './singapore-date.js';
import { retryFields } from './invoice-ui.js';
import DateField from './DateField.vue';
import ActionFeedback from './ActionFeedback.vue';

const props = defineProps({ invoiceId: { type: String, required: true }, billIds: Array, autoOpen: Boolean });
const emit = defineEmits(['saved']);
const invoice = computed(() => view.value.invoices?.find(item => item.id === props.invoiceId));
const available = computed(() => (invoice.value?.unpaidBillIds || []).filter(id => !props.billIds || props.billIds.includes(id)));
const draft = computed(() => getDraft(`provider-payment:${props.invoiceId}`, () => ({ open: false, billIds: null,
  expectedTotalCents: 0, paidOn: todayInSingapore(), reference: '', reviewedRevision: state.value.revision, commandId: newId() })));
const mixed = computed(() => invoice.value && invoice.value.unpaidCount < invoice.value.billIds.length);
const selected = computed(() => (draft.value.billIds || []).map(id => view.value.bills.find(b => b.id === id)).filter(Boolean));
const stale = computed(() => draft.value.reviewedRevision !== state.value.revision);
const outsideScope = computed(() => draft.value.billIds?.some(id => !available.value.includes(id)));
const dateValidation = computed(() => dateFieldError(draft.value.paidOn, { label: 'Payment date' }));
const validation = computed(() => !draft.value.billIds?.length ? 'No unpaid charges are selected.'
  : outsideScope.value ? 'This retained payment includes charges outside the current action. Review the current unpaid charges before recording payment.'
  : stale.value ? 'Saved bills changed. Review the current unpaid charges before recording payment.' : '');
function review() {
  draft.value.billIds = [...available.value];
  draft.value.expectedTotalCents = draft.value.billIds.reduce((sum, id) => {
    const bill = view.value.bills.find(item => item.id === id);
    return sum + amountCents(bill.amount, bill.taxBasis);
  }, 0);
  draft.value.reviewedRevision = state.value.revision; draft.value.commandId = newId();
}
function open() { if (!draft.value.billIds) review(); draft.value.open = true; }
watch(() => props.autoOpen, value => { if (value && owner.value) open(); }, { immediate: true });
async function save() {
  if (validation.value || dateValidation.value) return;
  if (await act('recordInvoicePayment', retryFields(draft.value, 'recordInvoicePayment', { invoiceId: props.invoiceId, billIds: [...draft.value.billIds], expectedTotalCents: draft.value.expectedTotalCents,
    paidOn: draft.value.paidOn, reference: draft.value.reference }), draft.value.reviewedRevision)) {
    clearDraft(`provider-payment:${props.invoiceId}`); emit('saved');
  }
}
</script>
<template>
 <view v-if="owner&&invoice&&(available.length||draft.open)" class="provider-payment">
  <button v-if="!draft.open" :id="'provider-payment-open-'+invoiceId" class="btn" @click="open">{{ mixed?'Record payment for remaining charges':'Record provider payment' }}</button>
  <view v-else class="payment-editor">
   <view class="payment-heading"><h3>{{ mixed?'Payment for remaining charges':'Record provider payment' }}</h3><button class="btn" aria-label="Close payment form and keep draft" @click="draft.open=false">Close</button></view>
   <p class="small muted">{{ displayName(actor) }} paid the provider. Existing payments keep their recorded payer.</p>
   <view v-for="bill in selected" :key="bill.id" class="payment-charge"><span class="category">{{ bill.category }}</span><strong>${{ money(amountCents(bill.amount,bill.taxBasis)) }}</strong></view>
   <view class="payment-total"><strong>Full payment · {{ draft.billIds?.length||0 }} {{ draft.billIds?.length===1?'charge':'charges' }}</strong><strong>${{ money(draft.expectedTotalCents) }}</strong></view>
   <view class="payment-fields"><DateField recent-shortcuts :id="'provider-payment-date-'+invoiceId" v-model="draft.paidOn" label="Payment date" /><label class="field">Reference (optional)<input :id="'provider-payment-reference-'+invoiceId" v-model="draft.reference" @blur="draft.reference=currentFormInputValue($event,'provider-payment-reference-'+invoiceId)" type="text" maxlength="200" placeholder="Bank transfer reference" /></label></view>
   <view v-if="stale||outsideScope" class="notice"><p>{{ validation }}</p><button class="btn" @click="review">Review current unpaid charges</button></view>
   <p v-else-if="validation" class="error" role="alert">{{ validation }}</p>
   <button :id="'provider-payment-save-'+invoiceId" class="btn btn-primary" :disabled="saving||!!validation||!!dateValidation" @click="save">{{ saving?'Saving…':`Record payment · $${money(draft.expectedTotalCents)}` }}</button>
   <ActionFeedback :types="['recordInvoicePayment']" :scope="{invoiceId}" />
  </view>
 </view>
</template>
<style scoped>
.provider-payment{margin-top:12px}.payment-editor{padding:18px;background:#f5f8f1;border:1px solid #dce5d4;border-radius:10px}.payment-heading,.payment-charge,.payment-total{display:flex;align-items:center;justify-content:space-between;gap:16px}.payment-heading h3{font-size:16px;margin:0}.payment-heading .btn{font-size:12px}.small{font-size:12px;line-height:1.6}.payment-charge{padding:10px 0;font-size:13px}.category{text-transform:capitalize}.payment-total{padding:15px 0;border-block:1px solid #dbe3d4;margin:8px 0 18px;font-size:14px}.payment-fields{display:grid;grid-template-columns:1fr 1fr;gap:16px}.payment-editor>.btn{margin-top:10px}.notice p{margin-top:0}@media(max-width:640px){.payment-fields{grid-template-columns:1fr;gap:10px}.payment-heading{align-items:start}.payment-heading h3{font-size:15px}.payment-total{font-size:13px}.payment-editor>.btn{width:100%}.payment-editor{padding:14px}}
</style>
