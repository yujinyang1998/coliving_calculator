<script setup>
import { computed, nextTick, watch, onUnmounted } from 'vue';
import DateField from './DateField.vue';
import { dateFieldError } from './date-field-state.js';
import { focusField } from './invoice-ui.js';
import { categoryName, invoiceName, money, parseMoney, clone, reviewed, saveImported, syncImportedField } from './imported-ui.js';

const props = defineProps({ view: Object, period: Object, invoice: Object, owner: Boolean, saving: Boolean,
  getDraft: Function, clearDraft: Function, runCommand: Function });
const key = computed(() => 'imported-invoice:' + props.invoice.id);
const draft = computed(() => props.getDraft(key.value, () => ({ open: false, edited: false, reviewedRevision: props.view.revision,
  categories: [...props.invoice.categories], amount: money(props.invoice.amountCents),
  roomSplits: clone(props.invoice.roomSplits || {}), bulkTargets: [], reason: '', error: '', errors: {} })));
const emit = defineEmits(['editing']);
watch(() => draft.value.open, open => emit('editing', { id: key.value, open }), { immediate: true });
onUnmounted(() => emit('editing', { id: key.value, open: false }));
const stale = computed(() => draft.value.reviewedRevision !== props.view.revision);
const sharedRooms = computed(() => props.period.rooms.filter(room => room.residentIds.length > 1));
const occupants = room => props.period.roster.filter(person => room.residentIds.includes(person.id));
const roomSignature = period => JSON.stringify(period.rooms.filter(room => room.residentIds.length > 1).map(room => [room.id, [...room.residentIds].sort()]).sort((a,b)=>a[0].localeCompare(b[0])));
const matching = computed(() => (props.view.periods || []).filter(period => roomSignature(period) === roomSignature(props.period))
  .flatMap(period => (period.invoices || []).filter(invoice => invoice.status !== 'finalized' && invoice.id !== props.invoice.id)
    .map(invoice => ({ periodId: period.id, invoiceId: invoice.id, label: `${period.periodLabel} · ${invoiceName(invoice)}`, invoice }))));
const sources = computed(() => (props.view.periods || []).filter(period => roomSignature(period) === roomSignature(props.period))
  .flatMap(period => (period.invoices || []).filter(invoice => invoice.id !== props.invoice.id && sharedRooms.value.every(room => room.residentIds.every(id => Number.isFinite(invoice.roomSplits?.[room.id]?.[id]))))
    .map(invoice => ({ id: invoice.id, label: `${invoiceName(invoice)} · ${period.periodLabel}`, roomSplits: invoice.roomSplits }))));
const members = computed(() => props.invoice.calculation?.members || []);
const calculatedSelectionTotal = computed(() => props.period.bills.filter(bill => draft.value.categories.includes(bill.category)).reduce((sum,bill) => sum + bill.amountValue, 0));
const sameCategories = (left,right) => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
const requiresReason = computed(() => (['provider','owner'].includes(props.invoice.amountSource)
  && (parseMoney(draft.value.amount) !== props.invoice.amountCents || !sameCategories(draft.value.categories, props.invoice.categories)))
  || (props.period.invoices || []).some(invoice => invoice.id !== props.invoice.id && ['provider','owner'].includes(invoice.amountSource)
    && invoice.categories.some(category => draft.value.categories.includes(category))));
const payment = computed(() => props.invoice.payment?.status !== 'reversed' ? props.invoice.payment : null);
const parties = computed(() => props.view.importedSettlement?.parties || props.period.roster);
const paymentKey = computed(() => 'imported-payment:' + props.invoice.id);
const pay = computed(() => props.getDraft(paymentKey.value, () => ({ open: false, edited: false, payerId: '', paidOn: '', reference: '', reviewedRevision: props.view.revision, error: '', errors: {} })));
const reverseKey = computed(() => 'imported-payment-reversal:' + props.invoice.id);
const reversal = computed(() => props.getDraft(reverseKey.value, () => ({ reason: '', reviewedRevision: props.view.revision, error: '' })));
const name = id => parties.value.find(person => person.id === id)?.name || props.period.roster.find(person => person.id === id)?.name || 'Resident';
function open() {
  if (!draft.value.edited) {
    Object.assign(draft.value, { categories: [...props.invoice.categories], amount: money(props.invoice.amountCents), roomSplits: clone(props.invoice.roomSplits || {}), bulkTargets: [] });
    reviewed(draft.value, props.view.revision);
  }
  for (const room of sharedRooms.value) { draft.value.roomSplits[room.id] ||= {}; for (const person of occupants(room)) draft.value.roomSplits[room.id][person.id] ??= ''; }
  draft.value.open = true; nextTick(() => focusField('imported-invoice-total-' + props.invoice.id));
}
function toggleCategory(category, checked) { draft.value.edited=true; draft.value.categories = checked ? [...new Set([...draft.value.categories, category])] : draft.value.categories.filter(item => item !== category); }
function toggleTarget(id, checked) { draft.value.edited=true; draft.value.bulkTargets = checked ? [...new Set([...draft.value.bulkTargets, id])] : draft.value.bulkTargets.filter(item => item !== id); }
function equal(room) { draft.value.edited=true; draft.value.roomSplits[room.id] = Object.fromEntries(room.residentIds.map(id => [id, '1'])); }
function copySource(event) { const source = sources.value.find(item => item.id === event.target.value); if (source) { draft.value.edited=true; draft.value.roomSplits = clone(source.roomSplits); } }
function openPayment() { if (!pay.value.edited && !pay.value.payerId && !pay.value.paidOn && !pay.value.reference) reviewed(pay.value, props.view.revision); pay.value.open=true; }
function weights() {
  const result = {};
  for (const room of sharedRooms.value) {
    const values = room.residentIds.map(id => String(draft.value.roomSplits[room.id]?.[id] ?? ''));
    if (values.some(value => !/^\d+$/.test(value) || Number(value) > 1000000) || !values.some(value => Number(value) > 0)) {
      draft.value.errors.weights = 'Enter a whole-number weight for every named occupant, with at least one above zero in each room.';
      nextTick(() => focusField('imported-weight-' + props.invoice.id + '-' + room.residentIds[0])); return null;
    }
    result[room.id] = Object.fromEntries(room.residentIds.map((id,index) => [id, Number(values[index])]));
  }
  return result;
}
async function saveReview() {
  draft.value.errors = {}; const amountCents = parseMoney(draft.value.amount);
  if (!draft.value.categories.length) draft.value.errors.categories = 'Choose at least one charge for this provider invoice.';
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) draft.value.errors.amount = 'Enter the final positive provider invoice total, to two decimal places.';
  if (requiresReason.value && !draft.value.reason.trim()) draft.value.errors.reason = 'Explain why this recorded invoice total or grouping changed.';
  const roomSplits = weights();
  if (Object.keys(draft.value.errors).length) { nextTick(() => focusField(draft.value.errors.categories ? 'imported-categories-'+props.invoice.id : draft.value.errors.reason ? 'imported-review-reason-'+props.invoice.id : 'imported-invoice-total-'+props.invoice.id)); return; }
  if (stale.value) return;
  await saveImported(props, draft.value, 'reviewImportedInvoice', { periodId: props.period.id, invoiceId: props.invoice.id,
    categories: [...draft.value.categories], amountCents, roomSplits, ...(draft.value.reason.trim() ? { reason: draft.value.reason.trim() } : {}) }, () => props.clearDraft(key.value));
}
async function applyWeights() {
  draft.value.errors = {}; const roomSplits = weights(); if (!roomSplits || stale.value) return;
  const targets = draft.value.bulkTargets.map(id => matching.value.find(item => item.invoiceId === id));
  if (!targets.length || targets.some(item => !item)) { draft.value.error = 'Select matching draft invoices. Review again if an invoice changed.'; return; }
  await saveImported(props, draft.value, 'applyImportedRoomSplits', { targets: targets.map(({ periodId, invoiceId }) => ({ periodId, invoiceId })), roomSplits }, () => { draft.value.bulkTargets=[]; reviewed(draft.value, props.view.revision); });
}
async function savePayment() {
  pay.value.errors = {};
  if (!pay.value.payerId) pay.value.errors.payerId = 'Choose the person who actually paid the provider.';
  const message = dateFieldError(pay.value.paidOn, { label: 'Actual payment date' }); if (message) pay.value.errors.paidOn = message;
  if (Object.keys(pay.value.errors).length) { nextTick(() => focusField('imported-payment-'+(pay.value.errors.payerId?'payer-':'date-')+props.invoice.id)); return; }
  if (pay.value.reviewedRevision !== props.view.revision) return;
  await saveImported(props, pay.value, 'recordImportedPayment', { claimId: props.invoice.claimId || props.invoice.id,
    payerId: pay.value.payerId, paidOn: pay.value.paidOn, reference: pay.value.reference }, () => props.clearDraft(paymentKey.value));
}
async function reversePayment() {
  if (!reversal.value.reason.trim()) { reversal.value.error = 'Give a reason for reversing this payment record.'; return; }
  if (reversal.value.reviewedRevision !== props.view.revision) return;
  await saveImported(props, reversal.value, 'reverseImportedPayment', { paymentId: payment.value.id, reason: reversal.value.reason.trim() }, () => props.clearDraft(reverseKey.value));
}
</script>

<template>
 <view :id="'imported-invoice-'+invoice.id" class="imported-invoice panel">
  <view class="invoice-heading"><view><h3>{{ invoiceName(invoice) }}</h3><span class="badge" :class="invoice.status==='finalized'?'neutral':invoice.canFinalize?'':'warning'">{{ invoice.status==='finalized'?'Finalized':invoice.canFinalize?'Ready to finalize':'Needs review' }}</span></view><strong class="invoice-total">${{ money(invoice.amountCents) }}</strong></view>
  <p class="muted small">{{ invoice.amountSource==='provider'?'Recorded provider total':invoice.amountSource==='owner'?'Owner-reviewed provider total':'Calculated amount · provider total needs review' }}</p>
  <p v-if="invoice.status==='finalized'" class="small">The charge snapshot is locked. Provider payments and settlement corrections remain separate.</p>
  <ul v-if="invoice.status!=='finalized'&&invoice.blockers?.length" class="blockers"><li v-for="message in invoice.blockers" :key="message">{{ message }}</li></ul>
  <details v-if="members.length" class="allocation-review" :open="invoice.canFinalize"><summary>{{ invoice.status==='finalized'?'Finalized shares':'Review payable shares' }} · ${{ money(invoice.calculation.amountCents) }}</summary><p class="muted small">The final provider total is reconciled to exact cents across rooms, then named occupants using the chosen weights. Credits within this invoice are included in its net room amounts.</p><p v-if="invoice.calculation.differenceDisplay" class="muted small">Provider total less calculated room allocation: SGD {{ invoice.calculation.differenceDisplay }}. The displayed shares reconcile to the provider total.</p><view v-for="room in invoice.calculation.rooms||[]" :key="room.id" class="share-row"><strong>{{ room.name }}</strong><strong>${{ money(room.amountCents) }}</strong></view><view v-for="person in members" :key="person.id" class="share-row"><span>{{ person.name || name(person.id) }}</span><strong>${{ money(person.amountCents) }}</strong></view></details>
  <template v-if="owner&&invoice.status!=='finalized'">
   <button v-if="!draft.open" :id="'imported-review-open-'+invoice.id" class="btn" @click="open">{{ invoice.reviewed?'Change invoice review':'Review invoice and room shares' }}</button>
   <view v-else class="invoice-editor">
    <view class="invoice-heading"><h4>Review provider invoice</h4><button class="btn" @click="draft.open=false">Close</button></view>
    <fieldset :id="'imported-categories-'+invoice.id" class="charge-options"><legend>Charges on this provider invoice</legend><button v-for="bill in period.bills" :key="bill.id" class="check-row" role="checkbox" :aria-checked="draft.categories.includes(bill.category)" :disabled="bill.locked" @click="toggleCategory(bill.category,!draft.categories.includes(bill.category))"><span class="check-symbol" aria-hidden="true">{{ draft.categories.includes(bill.category)?'✓':'' }}</span><span>{{ categoryName(bill.category) }}{{ bill.locked?' · finalized':'' }}</span></button></fieldset><p class="small muted">Select categories that belong on the same provider invoice. Selected draft charges move together; finalized charges cannot be regrouped.</p><p v-if="draft.errors.categories" class="error" role="alert">{{ draft.errors.categories }}</p>
    <label class="field">Final provider invoice total (SGD)<input :id="'imported-invoice-total-'+invoice.id" v-model="draft.amount" @blur="syncImportedField(draft,draft,'amount',$event,'imported-invoice-total-'+invoice.id)" @input="draft.edited=true" type="text" inputmode="decimal" :aria-invalid="!!draft.errors.amount" /></label><p v-if="draft.errors.amount" class="error" role="alert">{{ draft.errors.amount }}</p>
    <view class="review-total-comparison"><span>Selected charge calculation<strong>${{ Number.isFinite(calculatedSelectionTotal)?calculatedSelectionTotal.toFixed(2):'Unavailable' }}</strong></span><span>Provider total to review<strong>${{ money(parseMoney(draft.amount)) }}</strong></span></view><p class="small muted">Use the actual net invoice amount including credits. A difference is reconciled proportionally across positive net room allocations. Reviewing this total does not record a payment.</p><label v-if="requiresReason||draft.reason" class="field">Reason for changing the invoice total or grouping<textarea :id="'imported-review-reason-'+invoice.id" v-model="draft.reason" @blur="syncImportedField(draft,draft,'reason',$event,'imported-review-reason-'+invoice.id)" @input="draft.edited=true" maxlength="200" :aria-invalid="!!draft.errors.reason" /></label><p v-if="draft.errors.reason" class="error" role="alert">{{ draft.errors.reason }}</p>
    <view v-if="sharedRooms.length" class="weights-editor"><h4>Shared-room shares</h4><p class="muted small">Choose how each combined room total is shared. A weight of 1 and 1 means equal shares; nothing is assumed.</p><label v-if="sources.length" class="field">Use room shares from<select :id="'imported-share-source-'+invoice.id" @change="copySource"><option value="">Choose a reviewed invoice</option><option v-for="source in sources" :key="source.id" :value="source.id">{{ source.label }}</option></select></label><view v-for="room in sharedRooms" :key="room.id" class="weight-room"><view class="invoice-heading"><strong>{{ room.name }}</strong><button class="btn" :id="'imported-equal-'+invoice.id+'-'+room.id" @click="equal(room)">Use equal shares</button></view><label v-for="person in occupants(room)" :key="person.id" class="weight-row"><span>{{ person.name }}</span><input :id="'imported-weight-'+invoice.id+'-'+person.id" v-model="draft.roomSplits[room.id][person.id]" @blur="syncImportedField(draft,draft.roomSplits[room.id],person.id,$event,'imported-weight-'+invoice.id+'-'+person.id)" @input="draft.edited=true" :aria-label="person.name+' share weight'" type="text" inputmode="numeric" /></label></view><p v-if="draft.errors.weights" class="error" role="alert">{{ draft.errors.weights }}</p>
     <details v-if="matching.length" class="bulk-shares"><summary>Reuse these shares for matching draft invoices</summary><p class="small muted">Only invoices with exactly the same shared-room occupants are offered. This saves their weights; it does not review invoice totals or finalize charges.</p><button v-for="target in matching" :key="target.invoiceId" class="check-row" role="checkbox" :aria-checked="draft.bulkTargets.includes(target.invoiceId)" @click="toggleTarget(target.invoiceId,!draft.bulkTargets.includes(target.invoiceId))"><span class="check-symbol" aria-hidden="true">{{ draft.bulkTargets.includes(target.invoiceId)?'✓':'' }}</span><span>{{ target.label }}</span></button><button :id="'imported-bulk-shares-'+invoice.id" class="btn" :disabled="saving||stale||!draft.bulkTargets.length" @click="applyWeights">Save room shares to {{ draft.bulkTargets.length }} selected invoices</button></details>
    </view>
    <view v-if="stale" class="notice"><p>Saved records changed. Your entries are retained. Review the current categories, invoice total and room shares before saving.</p><p class="small">Current invoice: {{ invoiceName(invoice) }} · ${{ money(invoice.amountCents) }}</p><button class="btn" @click="reviewed(draft,view.revision)">I reviewed the current invoice</button></view><button class="btn" :disabled="saving" @click="clearDraft(key)">Discard invoice-review changes</button><p v-if="draft.error" class="error" role="alert">{{ draft.error }}</p><button :id="'imported-review-save-'+invoice.id" class="btn btn-primary" :disabled="saving||stale" @click="saveReview">{{ saving?'Saving…':'Save invoice review' }}</button>
   </view>
  </template>
  <view v-if="invoice.status==='finalized'" class="payment-section">
   <view v-if="payment"><strong>Provider payment recorded</strong><p class="small">{{ name(payment.payerId) }} · {{ payment.paidOn }} · ${{ money(payment.amountCents) }}</p><p v-if="payment.reference" class="small muted">{{ payment.reference }}</p><details v-if="owner"><summary>Correct this payment record</summary><p class="small muted">Reverse related settled transfers first if needed. Reversal retains the original payment and its history.</p><label class="field">Reason<textarea :id="'imported-payment-reason-'+invoice.id" v-model="reversal.reason" @blur="syncImportedField(reversal,reversal,'reason',$event,'imported-payment-reason-'+invoice.id)" maxlength="200" /></label><p v-if="reversal.reviewedRevision!==view.revision" class="notice">Saved records changed. <button class="btn" @click="reviewed(reversal,view.revision)">Review current payment</button></p><p v-if="reversal.error" class="error" role="alert">{{ reversal.error }}</p><button :id="'imported-payment-reverse-'+invoice.id" class="btn" :disabled="saving||reversal.reviewedRevision!==view.revision" @click="reversePayment">Reverse payment record</button></details></view>
   <template v-else><span class="badge warning">Provider payment not recorded</span><p class="muted small">A workbook note does not identify who actually paid or when. No reimbursement debt is created until payment is recorded.</p><button v-if="owner&&!pay.open" :id="'imported-payment-open-'+invoice.id" class="btn" @click="openPayment">Record historical provider payment</button><view v-if="owner&&pay.open" class="payment-editor"><view class="invoice-heading"><h4>Record actual provider payment</h4><button class="btn" @click="pay.open=false">Close</button></view><strong>Full payment · ${{ money(invoice.amountCents) }}</strong><label class="field">Who paid the provider?<select :id="'imported-payment-payer-'+invoice.id" v-model="pay.payerId" @change="pay.edited=true" :aria-invalid="!!pay.errors.payerId"><option value="">Choose the actual payer</option><option v-for="person in parties" :key="person.id" :value="person.id">{{ person.name }}</option></select></label><p v-if="pay.errors.payerId" class="error" role="alert">{{ pay.errors.payerId }}</p><DateField :id="'imported-payment-date-'+invoice.id" v-model="pay.paidOn" @update:model-value="pay.edited=true" label="Actual payment date" :error="pay.errors.paidOn||''"/><label class="field">Reference (optional)<input :id="'imported-payment-reference-'+invoice.id" v-model="pay.reference" @blur="syncImportedField(pay,pay,'reference',$event,'imported-payment-reference-'+invoice.id)" @input="pay.edited=true" type="text" maxlength="200" /></label><view v-if="pay.reviewedRevision!==view.revision" class="notice"><p>Saved records changed. Check the finalized total and your entries.</p><button class="btn" @click="reviewed(pay,view.revision)">Review current payment details</button></view><p v-if="pay.error" class="error" role="alert">{{ pay.error }}</p><button :id="'imported-payment-save-'+invoice.id" class="btn btn-primary" :disabled="saving||pay.reviewedRevision!==view.revision" @click="savePayment">{{ saving?'Saving…':'Record full provider payment' }}</button></view></template>
  </view>
 </view>
</template>

<style scoped>
.review-total-comparison{display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:14px;background:white;border:1px solid var(--border);border-radius:7px;font-size:12px;line-height:1.5}.review-total-comparison strong{display:block;font-size:18px;margin-top:4px}

.imported-invoice{min-width:0}.invoice-heading,.share-row,.weight-row{display:flex;justify-content:space-between;align-items:center;gap:16px}.invoice-heading{align-items:start}.invoice-heading h3{font-size:18px;margin:0 0 10px}.invoice-heading h4{font-size:16px;margin:0}.invoice-total{font-size:22px;white-space:nowrap}.small{font-size:13px;line-height:1.6}.blockers{font-size:13px;padding-left:20px;line-height:1.6}.allocation-review{margin:18px 0}.share-row{padding:10px 0;border-bottom:1px solid var(--border);font-size:14px}.invoice-editor,.payment-editor{border:1px solid var(--border);background:var(--surface);padding:18px;border-radius:10px;margin-top:16px}.field{margin-block:16px}.field textarea{box-sizing:border-box;width:100%;min-height:80px;padding:12px;border:1px solid var(--border);border-radius:7px;font:inherit;font-size:16px}.charge-options{border:0;padding:0;margin:20px 0 0}.charge-options legend{font-size:14px;font-weight:600;margin-bottom:8px}.check-row{display:flex;align-items:center;gap:12px;min-height:44px;font-size:14px;padding:5px 0;line-height:1.5}.check-row{width:100%;background:transparent;border:0;text-align:left;font:inherit;border-radius:5px}.check-row[aria-checked="true"] .check-symbol{background:var(--accent);color:white}.check-symbol{width:22px;height:22px;flex:0 0 22px;border:1px solid var(--border);border-radius:4px;display:inline-flex;align-items:center;justify-content:center}.check-row span{min-width:0;overflow-wrap:anywhere}.weight-room{border-top:1px solid var(--border);padding:14px 0}.weight-row{padding-top:12px}.weight-row input{width:80px;min-height:44px;box-sizing:border-box;border:1px solid var(--border);border-radius:7px;padding:10px;font-size:16px}.weights-editor h4{font-size:16px}.payment-section{margin-top:20px;border-top:1px solid var(--border);padding-top:20px}.payment-section p{overflow-wrap:anywhere}.bulk-shares{margin:16px 0}.invoice-editor>.btn,.payment-editor>.btn{margin-top:16px}.error{margin-top:6px}.notice{margin-top:14px}button{min-height:44px;white-space:normal}.field select{width:100%;min-width:0}.badge{white-space:normal}@media(max-width:640px){.invoice-heading{gap:10px;flex-wrap:wrap}.invoice-total{font-size:20px}.invoice-editor,.payment-editor{padding:12px}.invoice-editor>.btn,.payment-editor>.btn{width:100%}.weight-room .invoice-heading{align-items:center}.weight-row span{flex:1;min-width:0}.imported-invoice{padding:16px}.invoice-heading h3{font-size:17px}.bulk-shares>button{width:100%}}
</style>
