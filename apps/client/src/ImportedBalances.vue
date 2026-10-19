<script setup>
import { computed, nextTick } from 'vue';
import DateField from './DateField.vue';
import { dateFieldError } from './date-field-state.js';
import { localId, focusField } from './invoice-ui.js';
import { money, parseMoney, invoiceName, reviewed, saveImported, syncImportedField } from './imported-ui.js';

const props = defineProps({ view: Object, owner: Boolean, actorId: String, saving: Boolean,
  getDraft: Function, clearDraft: Function, runCommand: Function });
const settlement = computed(() => props.view.importedSettlement || { obligations: [], parties: [] });
const parties = computed(() => settlement.value.parties || []);
const obligations = computed(() => (settlement.value.obligations || []).filter(item => item.remainingCents > 0));
const ownIds = computed(() => new Set([props.actorId, ...(props.view.residents || []).filter(person => person.accountId === props.actorId).map(person => person.id)]));
const name = id => parties.value.find(person => person.id === id)?.name || 'Resident';
const invoices = computed(() => (props.view.periods || []).flatMap(period => (period.invoices || []).map(invoice => ({ ...invoice, period }))));
const claim = id => invoices.value.find(invoice => (invoice.claimId || invoice.id) === id);
const billName = id => { const invoice = claim(id); return invoice ? `${invoiceName(invoice)} · ${invoice.period.periodLabel}` : 'Imported invoice'; };
const groups = computed(() => {
  const result = new Map();
  for (const item of obligations.value) { const key = `${item.fromId}|${item.toId}`; if (!result.has(key)) result.set(key, { key, fromId: item.fromId, toId: item.toId, totalCents: 0, bills: [] }); const group = result.get(key); group.totalCents += item.remainingCents; group.bills.push(item); }
  return [...result.values()];
});
const owes = computed(() => groups.value.filter(group => ownIds.value.has(group.fromId)));
const receivables = computed(() => groups.value.filter(group => ownIds.value.has(group.toId)));
const visibleGroups = computed(() => props.owner ? groups.value : groups.value.filter(group => ownIds.value.has(group.fromId) || ownIds.value.has(group.toId)));
const unfunded = computed(() => invoices.value.filter(invoice => invoice.status === 'finalized' && (!invoice.payment || invoice.payment.status === 'reversed')));
const unresolved = computed(() => invoices.value.filter(invoice => invoice.status !== 'finalized'));
const records = computed(() => props.view.historicalReconciliations || []);
const form = computed(() => props.getDraft('imported-reconciliation', () => ({ open: false, edited: false, id: localId('historical-reconciliation'), fromId: '', toId: '', paidOn: '', reason: '', amounts: {}, reviewedRevision: props.view.revision, error: '', errors: {} })));
const available = computed(() => obligations.value.filter(item => item.fromId === form.value.fromId && item.toId === form.value.toId));
const recipients = computed(() => parties.value.filter(person => person.id !== form.value.fromId && obligations.value.some(item => item.fromId === form.value.fromId && item.toId === person.id)));
const allocations = computed(() => Object.entries(form.value.amounts).filter(([,value]) => String(value).trim() && parseMoney(value) !== 0).map(([billId,value]) => ({ billId, amountCents: parseMoney(value) })));
const total = computed(() => allocations.value.reduce((sum,item) => sum + item.amountCents, 0));
const stale = computed(() => form.value.reviewedRevision !== props.view.revision);
function fill() { form.value.edited=true; form.value.amounts = Object.fromEntries(available.value.map(item => [item.billId, money(item.remainingCents)])); }
function selectSender() { form.value.edited=true; form.value.toId = ''; form.value.amounts = {}; }
function start(group) {
  if (group && form.value.edited && (form.value.fromId!==group.fromId || form.value.toId!==group.toId)) {
    form.value.error='You have an unfinished historical transfer. Save or discard it before starting one for different people.';
  } else if (group && !form.value.edited) {
    reviewed(form.value, props.view.revision);
    form.value.fromId=group.fromId; form.value.toId=group.toId; fill();
  } else if (!form.value.edited) reviewed(form.value, props.view.revision);
  form.value.open=true; nextTick(() => focusField('imported-transfer-from'));
}
async function submit() {
  const draft = form.value; draft.errors = {};
  if (!draft.fromId) draft.errors.from = 'Choose the resident who made the transfer.';
  if (!draft.toId) draft.errors.to = 'Choose the person who received it.';
  const message = dateFieldError(draft.paidOn, { label: 'Actual transfer date' }); if (message) draft.errors.date=message;
  if (!draft.reason.trim()) draft.errors.reason='Record the evidence or reason for marking this historical transfer settled.';
  if (!allocations.value.length || !Number.isSafeInteger(total.value) || allocations.value.some(item => item.amountCents <= 0 || item.amountCents > (available.value.find(bill => bill.billId === item.billId)?.remainingCents || 0))) draft.errors.amount='Choose at least one invoice and enter positive amounts within its remaining balance.';
  if (Object.keys(draft.errors).length) { nextTick(() => focusField('imported-transfer-' + Object.keys(draft.errors)[0])); return; }
  if (stale.value) return;
  await saveImported(props, draft, 'recordHistoricalReconciliation', { id: draft.id, fromId: draft.fromId, toId: draft.toId, paidOn: draft.paidOn,
    allocations: allocations.value.map(item => ({ ...item })), reason: draft.reason.trim() }, () => props.clearDraft('imported-reconciliation'));
}
const correction = item => props.getDraft('imported-transfer-reversal:'+item.id, () => ({ reason: '', reviewedRevision: props.view.revision, error: '' }));
async function reverse(item) {
  const draft=correction(item); if (!draft.reason.trim()) { draft.error='Give a reason for reversing this historical reconciliation.'; return; }
  if (draft.reviewedRevision!==props.view.revision) return;
  await saveImported(props, draft, 'reverseHistoricalReconciliation', { id:item.id, reason:draft.reason.trim() }, () => props.clearDraft('imported-transfer-reversal:'+item.id));
}
</script>

<template>
 <view class="imported-balances stack">
  <view class="page-header"><view><text class="eyebrow">Household balances</text><h1>Past bills, recorded payments</h1><p class="muted">Balances use finalized shares and actual recorded provider payments.</p></view><button v-if="owner&&obligations.length" id="imported-transfer-open" class="btn btn-primary" @click="start()">Record a past transfer</button></view>
  <view class="metrics imported-balance-metrics"><view class="metric"><text>You owe</text><strong id="imported-you-owe">${{ money(owes.reduce((sum,item)=>sum+item.totalCents,0)) }}</strong><span>Recorded, unsettled obligations</span></view><view class="metric"><text>Owed to you</text><strong id="imported-owed-to-you">${{ money(receivables.reduce((sum,item)=>sum+item.totalCents,0)) }}</strong><span>After recorded historical settlements</span></view><view class="metric"><text>Payment evidence missing</text><strong id="imported-unfunded-count">{{ unfunded.length }}</strong><span>Finalized invoices without a provider payment</span></view></view>
  <view v-if="!obligations.length" id="imported-no-recorded-debt" class="panel"><h2>No recorded outstanding balance</h2><p class="muted">This is not a statement that every historical bill was paid. {{ unresolved.length }} invoices still need final review and {{ unfunded.length }} finalized invoices have no provider payment recorded.</p><navigator class="btn" url="/pages/bills/index">Review invoices</navigator></view>
  <view v-if="owner&&form.open" id="imported-transfer-form" class="panel">
   <view class="section-heading"><h2>Record a past transfer</h2><button class="btn" @click="form.open=false">Close</button></view><p class="notice">Owner reconciliation records a transfer that already happened and reduces the selected balances immediately. It is labelled separately from a recipient-confirmed transfer.</p>
   <view class="transfer-fields"><label class="field">Who sent it?<select id="imported-transfer-from" v-model="form.fromId" :aria-invalid="!!form.errors.from" @change="selectSender"><option value="">Choose sender</option><option v-for="person in parties" :key="person.id" :value="person.id">{{ person.name }}</option></select><p v-if="form.errors.from" class="error" role="alert">{{ form.errors.from }}</p></label><label class="field">Who received it?<select id="imported-transfer-to" v-model="form.toId" :aria-invalid="!!form.errors.to" @change="fill"><option value="">Choose recipient</option><option v-for="person in recipients" :key="person.id" :value="person.id">{{ person.name }}</option></select><p v-if="form.errors.to" class="error" role="alert">{{ form.errors.to }}</p></label><DateField id="imported-transfer-date" v-model="form.paidOn" @update:model-value="form.edited=true" label="Actual transfer date" :error="form.errors.date||''" /></view>
   <view id="imported-transfer-amount" tabindex="-1"><view class="section-heading"><h3>Invoice allocations</h3><button class="btn" :disabled="!available.length" @click="fill">Use full balances</button></view><p class="muted small">Use smaller amounts for a partial transfer. Leave an invoice blank or zero to exclude it.</p><p v-if="!available.length" class="muted small">Choose a sender and recipient with a recorded outstanding balance.</p><view v-for="item in available" :key="item.billId" class="transfer-allocation"><view><strong>{{ billName(item.billId) }}</strong><span class="muted small">Remaining ${{ money(item.remainingCents) }}</span></view><label class="field">Amount (SGD)<input :id="'imported-allocation-'+item.billId" v-model="form.amounts[item.billId]" @blur="syncImportedField(form,form.amounts,item.billId,$event,'imported-allocation-'+item.billId)" @input="form.edited=true" type="text" inputmode="decimal" /></label></view><p v-if="form.errors.amount" class="error" role="alert">{{ form.errors.amount }}</p></view>
   <label class="field">Reason or evidence<textarea id="imported-transfer-reason" v-model="form.reason" @blur="syncImportedField(form,form,'reason',$event,'imported-transfer-reason')" @input="form.edited=true" maxlength="200" :aria-invalid="!!form.errors.reason" placeholder="How was this historical transfer verified?" /></label><p v-if="form.errors.reason" class="error" role="alert">{{ form.errors.reason }}</p>
   <view v-if="stale" class="notice"><p>Saved balances changed. Your entries are retained. Compare each allocation with its current remaining balance before continuing.</p><button id="imported-transfer-review" class="btn" @click="reviewed(form,view.revision)">I reviewed the current balances</button></view><button class="btn" :disabled="saving" @click="clearDraft('imported-reconciliation')">Discard transfer draft</button><p v-if="form.error" class="error" role="alert">{{ form.error }}</p><view class="transfer-footer"><strong id="imported-transfer-total">Total · ${{ money(total) }}</strong><button id="imported-transfer-save" class="btn btn-primary" :disabled="saving||stale" @click="submit">{{ saving?'Saving…':'Record owner-reconciled transfer' }}</button></view>
  </view>
  <view v-if="visibleGroups.length" class="panel"><h2>{{ owner?'Recorded household obligations':'Your recorded obligations' }}</h2><view v-for="group in visibleGroups" :key="group.key" class="obligation-group"><view class="section-heading"><h3>{{ name(group.fromId) }} → {{ name(group.toId) }}</h3><strong>${{ money(group.totalCents) }}</strong></view><details><summary>{{ group.bills.length }} invoice{{ group.bills.length===1?'':'s' }} · View breakdown</summary><view v-for="item in group.bills" :key="item.billId" class="obligation-row"><span>{{ billName(item.billId) }}</span><strong>${{ money(item.remainingCents) }}</strong></view></details><button v-if="owner" :id="'imported-reconcile-'+group.fromId+'-'+group.toId" class="btn" @click="start(group)">Record a past transfer</button></view></view>
  <view v-if="unfunded.length" class="panel"><h2>Provider payment not recorded</h2><p class="small muted">These finalized charges do not create reimbursement debt yet.</p><navigator v-for="invoice in unfunded" :key="invoice.id" class="obligation-row invoice-link" :url="'/pages/bill-detail/index?billId='+encodeURIComponent(invoice.period.bills.find(item=>invoice.categories.includes(item.category))?.id||'')"><span>{{ invoiceName(invoice) }}<span class="small muted">{{ invoice.period.periodLabel }}</span></span><strong>${{ money(invoice.amountCents) }}</strong></navigator></view>
  <view class="panel"><h2>Historical transfer records</h2><p v-if="!records.length" class="muted">No historical transfers have been reconciled.</p><view v-for="item in records" :key="item.id" :id="'imported-transfer-'+item.id" class="transfer-record"><view class="section-heading"><h3>{{ name(item.fromId) }} → {{ name(item.toId) }}</h3><strong>${{ money(item.amountCents) }}</strong></view><span class="badge" :class="item.status==='reversed'?'neutral':''">{{ item.status==='reversed'?'Reversed':'Owner reconciled' }}</span><p class="small">{{ item.paidOn }}</p><p v-if="item.reason" class="small muted">{{ item.reason }}</p><details><summary>Invoice allocations</summary><view v-for="allocation in item.allocations" :key="allocation.billId" class="obligation-row"><span>{{ billName(allocation.billId) }}</span><strong>${{ money(allocation.amountCents) }}</strong></view></details><details v-if="owner&&item.status!=='reversed'" class="reverse-form"><summary>Reverse this historical reconciliation</summary><p class="small muted">This restores the allocated outstanding amounts and retains the original record.</p><label class="field">Reason<textarea :id="'imported-transfer-reason-'+item.id" v-model="correction(item).reason" @blur="syncImportedField(correction(item),correction(item),'reason',$event,'imported-transfer-reason-'+item.id)" maxlength="200" /></label><view v-if="correction(item).reviewedRevision!==view.revision" class="notice"><p>Saved records changed.</p><button class="btn" @click="reviewed(correction(item),view.revision)">Review current reconciliation</button></view><p v-if="correction(item).error" class="error" role="alert">{{ correction(item).error }}</p><button :id="'imported-transfer-reverse-'+item.id" class="btn" :disabled="saving||correction(item).reviewedRevision!==view.revision" @click="reverse(item)">Reverse reconciliation</button></details></view></view>
 </view>
</template>

<style scoped>
.imported-balances{min-width:0}.section-heading,.obligation-row,.transfer-footer{display:flex;align-items:center;justify-content:space-between;gap:16px}.section-heading{flex-wrap:wrap}.section-heading h2,.section-heading h3{margin:0}.section-heading h3{font-size:17px}.small{font-size:13px;line-height:1.6}.transfer-fields{display:grid;grid-template-columns:1fr 1fr;gap:0 18px}.field{margin-block:16px}.field textarea{box-sizing:border-box;width:100%;min-height:90px;padding:12px;border:1px solid var(--border);border-radius:7px;font:inherit;font-size:16px}.field select{width:100%;min-width:0}.transfer-allocation{display:grid;grid-template-columns:minmax(0,1fr) 130px;gap:20px;align-items:center;border-bottom:1px solid var(--border)}.transfer-allocation>view>strong,.transfer-allocation>view>span{display:block;font-size:13px;line-height:1.6}.transfer-allocation input{width:100%}.transfer-footer{padding-top:16px;border-top:1px solid var(--border);flex-wrap:wrap}.obligation-group,.transfer-record{padding:20px 0;border-bottom:1px solid var(--border)}.obligation-group:last-child,.transfer-record:last-child{border:0;padding-bottom:0}.obligation-group details,.transfer-record details{margin:14px 0}.obligation-row{padding:12px 0;font-size:13px;border-bottom:1px solid var(--border);align-items:start;line-height:1.6}.obligation-row>span{min-width:0}.obligation-row>strong{white-space:nowrap}.invoice-link span span{display:block}.reverse-form{padding:14px;border:1px solid var(--border);border-radius:8px}.transfer-record>.badge{margin-top:12px}.error{margin-top:6px}.notice{line-height:1.6}button{min-height:44px;white-space:normal}@media(max-width:640px){.imported-balance-metrics{grid-template-columns:1fr 1fr}.imported-balance-metrics .metric:last-child{grid-column:1/-1}.transfer-fields{grid-template-columns:1fr;gap:0}.transfer-allocation{grid-template-columns:minmax(0,1fr) 100px;gap:10px}.transfer-footer{align-items:stretch;flex-direction:column}.transfer-footer>.btn{width:100%}.imported-balances .panel{padding:16px}.imported-balance-metrics .metric>strong{font-size:25px}}
</style>
