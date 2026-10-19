<script setup>
import { currentFormInputValue } from './form-input.js';
import { computed, nextTick, ref, watch } from 'vue';
import { actor, state, view, owner, money, saving, act, getDraft, clearDraft, newId, residentName, displayName } from './household-preview-store.js';
import { amountCents } from '../../../packages/calculation/manual-billing.js';
import { dateFieldError } from './date-field-state.js';
import { todayInSingapore } from './singapore-date.js';
import { retryFields } from './invoice-ui.js';
import { pendingTransferSummary } from './billing-shortcuts.js';
import DateField from './DateField.vue';
import SelectField from './SelectField.vue';
import ActionFeedback from './ActionFeedback.vue';
import ProviderPaymentForm from './ProviderPaymentForm.vue';

const props = defineProps({ recipientId: String, action: String, invoiceId: String, embedded: Boolean });
const ownIds = computed(() => view.value.residents.filter(r => r.accountId === actor.value).map(r => r.id));
const obligations = computed(() => (view.value.settlement?.obligations || []).filter(o => o.remainingCents > 0));
function grouped(direction) {
  const groups = {};
  for (const item of obligations.value) {
    if (!ownIds.value.includes(item[direction === 'owe' ? 'fromId' : 'toId'])) continue;
    const id = item[direction === 'owe' ? 'toId' : 'fromId'];
    const group = groups[id] ||= { id, totalCents: 0, bills: [] };
    group.totalCents += item.remainingCents; group.bills.push(item);
  }
  return Object.values(groups);
}
const owes = computed(() => grouped('owe'));
const receivables = computed(() => grouped('receive'));
const transfers = computed(() => view.value.reimbursements || []);
const pending = computed(() => transfers.value.filter(t => t.status === 'pending'));
const archived = computed(() => transfers.value.filter(t => t.status !== 'pending').slice().reverse());
const canReceive = item => ownIds.value.includes(item.toId);
const canSend = item => ownIds.value.includes(item.fromId);
const pendingSummary = id => pendingTransferSummary(transfers.value, ownIds.value, id, obligations.value);
const pendingFor = id => pendingSummary(id).amountCents;
const pendingRecipient = ref('');
const shownPending = computed(() => pendingRecipient.value ? pending.value.filter(item => canSend(item) && item.toId === pendingRecipient.value) : pending.value);
const unfunded = computed(() => view.value.bills.filter(b => b.status === 'finalized' && b.paymentStatus === 'unpaid'));
const unpaidDrafts = computed(() => view.value.bills.filter(b => b.status === 'draft' && b.paymentStatus === 'unpaid'));
const unfundedInvoices = computed(() => (view.value.invoices || []).map(invoice => ({ ...invoice,
  unpaidBills: unfunded.value.filter(bill => invoice.billIds.includes(bill.id)) })).filter(invoice => invoice.unpaidBills.length));
const billName = id => { const bill = view.value.bills.find(b => b.id === id); return bill ? `${bill.category.charAt(0).toUpperCase() + bill.category.slice(1)} · ${bill.billingMonth}` : 'Bill'; };
const panel = getDraft('reimbursement-panel', { open: false, toId: '' });
const target = computed(() => owes.value.find(g => g.id === panel.toId));
const form = computed(() => getDraft(`reimbursement:${panel.toId}`, () => ({ id: `transfer-${newId()}`, paidOn: todayInSingapore(), reference: '',
  amounts: Object.fromEntries((target.value?.bills || []).map(o => [o.billId, money(o.remainingCents)])),
  reviewedRevision: state.value.revision, commandId: newId(), detailsOpen: false })));
const parse = value => { try { return amountCents(String(value)); } catch { return NaN; } };
const allocations = computed(() => Object.entries(form.value.amounts).filter(([, value]) => String(value).trim() && parse(value) !== 0).map(([billId, value]) => ({ billId, amountCents: parse(value) })));
const sum = computed(() => allocations.value.reduce((total, item) => total + item.amountCents, 0));
const stale = computed(() => form.value.reviewedRevision !== state.value.revision);
const dateValidation = computed(() => dateFieldError(form.value.paidOn, { label: 'Transfer date' }));
const validation = computed(() => {
  if (!target.value) return 'There is no outstanding balance for this recipient.';
  if (stale.value) return 'Saved balances changed. Review your retained allocations before recording the transfer.';
  if (!allocations.value.length || !Number.isFinite(sum.value) || allocations.value.some(a => a.amountCents <= 0)) return 'Enter a positive amount for at least one bill. Leave other amounts blank or zero.';
  if (allocations.value.some(a => a.amountCents > (target.value.bills.find(b => b.billId === a.billId)?.remainingCents || 0))) return 'A bill allocation exceeds its outstanding balance. Change the amounts below.';
  return '';
});
function start(group) { panel.toId = group.id; panel.open = true; }
function chooseTarget(event) { const group = owes.value[Number(event.detail.value)]; if (group) start(group); }
function allocateAll() { if (target.value) form.value.amounts = Object.fromEntries(target.value.bills.map(o => [o.billId, money(o.remainingCents)])); }
function review() { form.value.reviewedRevision = state.value.revision; form.value.commandId = newId(); form.value.detailsOpen = true; }
async function focusPending() {
  await nextTick();
  const section = globalThis.document?.getElementById(pendingRecipient.value && shownPending.value.length ? 'transfer-' + shownPending.value[0].id : 'pending-transfers');
  section?.scrollIntoView?.({ block: 'start' }); section?.focus?.({ preventScroll: true });
}
function showPending(group) { pendingRecipient.value = group.id; panel.open = false; focusPending(); }
function showAllPending() { pendingRecipient.value = ''; focusPending(); }
watch(() => [props.recipientId, props.action], ([id, action]) => {
  if (action === 'pending') { showPending({ id }); return; }
  if (action === 'receipts') { pendingRecipient.value = ''; panel.open = false; focusPending(); return; }
  const group = owes.value.find(item => item.id === id); if (group) start(group);
}, { immediate: true });
async function submit() {
  if (validation.value || dateValidation.value) return;
  const key = `reimbursement:${panel.toId}`;
  if (await act('submitReimbursement', retryFields(form.value, 'submitReimbursement', { id: form.value.id, toId: panel.toId, paidOn: form.value.paidOn, reference: form.value.reference,
    allocations: allocations.value.map(item => ({ ...item })) }), form.value.reviewedRevision)) {
    clearDraft(key); panel.open = false;
  }
}
const correction = id => getDraft(`transfer-correction:${id}`, () => ({ action: '', reason: '', commandId: newId() }));
async function correct(item) {
  const draft = correction(item.id);
  if (await act(draft.action, retryFields(draft, draft.action, { reimbursementId: item.id, reason: draft.reason }))) clearDraft(`transfer-correction:${item.id}`);
}
function transferAction(type, item) {
  const submission = getDraft(`${type}:${item.id}`, () => ({ commandId: newId() }));
  return act(type, { reimbursementId: item.id, commandId: submission.commandId });
}
</script>
<template>
 <view class="stack">
  <view class="page-header"><view><text class="eyebrow">SETTLE UP, SIMPLY</text><h2 v-if="embedded">Entered bill balances</h2><h1 v-else>Balances</h1><p class="muted">Who paid, who owes, and what’s been received.</p></view><button v-if="owes.length&&pendingSummary(owes[0].id).coversOutstanding" class="btn btn-primary" id="view-pending-transfers" @click="showPending(owes[0])">View pending transfer</button><button v-else-if="owes.length" class="btn btn-primary" id="new-reimbursement" @click="start(owes[0])">{{ pendingFor(owes[0].id)?'Record another transfer':'Record a transfer' }}</button></view>
  <view class="metrics"><view class="metric"><text>You owe</text><strong>${{ money(owes.reduce((n,g)=>n+g.totalCents,0)) }}</strong><span>Across finalized, provider-paid bills</span></view><view class="metric"><text>Owed to you</text><strong>${{ money(receivables.reduce((n,g)=>n+g.totalCents,0)) }}</strong><span>Awaiting confirmed reimbursement</span></view><view class="metric"><text>Your pending transfers</text><strong>{{ pending.filter(t=>canReceive(t)||canSend(t)).length }}</strong><span>Balances change after confirmation</span></view></view>
  <view v-if="panel.open" id="reimbursement-form" class="panel transfer-form">
   <view class="section-heading"><h2>{{ pendingFor(panel.toId)?'Record another transfer':'Record your transfer' }}</h2><button class="btn" aria-label="Close transfer form and keep draft" @click="panel.open=false">Close</button></view>
   <p class="muted small">Record money you have sent. The recipient confirms receipt before your balance changes.</p>
   <view v-if="pendingFor(panel.toId)" class="notice">${{ money(pendingFor(panel.toId)) }} is already pending with {{ residentName(panel.toId) }}. It is included in the outstanding balance until confirmed.</view>
   <view class="form-grid"><view class="field"><text class="field-label">Paid to</text><SelectField id="reimbursement-recipient" label="Transfer recipient" :range="owes.map(g=>residentName(g.id))" :value="owes.findIndex(g=>g.id===panel.toId)" @change="chooseTarget" /></view><DateField recent-shortcuts id="reimbursement-date" v-model="form.paidOn" label="Transfer date" /><label class="field reference-field">Reference (optional)<input id="reimbursement-reference" v-model="form.reference" @blur="form.reference=currentFormInputValue($event,'reimbursement-reference')" type="text" maxlength="200" placeholder="Bank transfer reference" /></label></view>
   <view id="reimbursement-total" class="allocation-total"><view><strong>Transfer total</strong><text class="muted small">{{ allocations.length }} {{ allocations.length===1?'bill':'bills' }} · SGD</text></view><strong>${{ Number.isFinite(sum)?money(sum):'—' }}</strong></view>
   <details :open="form.detailsOpen" class="allocation-list" @toggle="form.detailsOpen=$event.target.open"><summary>Change amounts or bills</summary><p class="muted small">Full outstanding amounts are filled in. Enter a smaller amount for a partial transfer, or leave a bill blank or zero to exclude it.</p><button class="btn" @click="allocateAll">Use full balances</button><view v-for="obligation in target?.bills||[]" :key="obligation.billId" class="allocation-row"><view><strong>{{ billName(obligation.billId) }}</strong><text class="muted small">Outstanding ${{ money(obligation.remainingCents) }}</text></view><label class="field allocation-input">Amount (SGD)<input :id="'allocation-'+obligation.billId" v-model="form.amounts[obligation.billId]" @blur="form.amounts[obligation.billId]=currentFormInputValue($event,'allocation-'+obligation.billId)" type="text" inputmode="decimal" placeholder="Exclude bill" /></label></view></details>
   <view v-if="stale" class="notice"><p>{{ validation }}</p><button id="review-transfer-balances" class="btn" @click="review">Review saved balances</button></view>
   <view class="form-bottom"><p class="muted small" aria-live="polite">{{ validation||'Review the total, then record your transfer.' }}</p><button id="submit-reimbursement" class="btn btn-primary" :disabled="saving||!!validation||!!dateValidation" @click="submit">{{ saving?'Saving…':`Record transfer · $${Number.isFinite(sum)?money(sum):'—'}` }}</button></view><ActionFeedback :types="['submitReimbursement']" />
  </view>
  <view class="balances-grid">
   <view class="panel"><h2>You owe</h2><view v-if="!owes.length" class="empty compact"><strong>Nothing due right now</strong><p class="muted small">Your share becomes due when a finalized bill has been paid to the provider.</p></view><view v-for="group in owes" :key="group.id" class="balance-group"><view class="group-heading"><view class="avatar" aria-hidden="true">{{ residentName(group.id).slice(0,1) }}</view><strong>{{ residentName(group.id) }}</strong><strong>${{ money(group.totalCents) }}</strong></view><p v-if="pendingFor(group.id)" class="muted small">${{ money(pendingFor(group.id)) }} pending confirmation · still included above</p><details><summary>{{ group.bills.length }} {{ group.bills.length===1?'bill':'bills' }} · View breakdown</summary><navigator v-for="item in group.bills" :key="item.billId" class="obligation-row" :url="'/pages/bill-detail/index?billId='+encodeURIComponent(item.billId)"><text>{{ billName(item.billId) }}</text><strong>${{ money(item.remainingCents) }}</strong></navigator></details><view class="recipient-actions"><button v-if="pendingSummary(group.id).coversOutstanding" class="btn btn-primary" :id="'view-pending-to-'+group.id" @click="showPending(group)">View pending transfer</button><button class="btn" :class="{'btn-primary':!pendingSummary(group.id).coversOutstanding}" :id="'record-transfer-to-'+group.id" @click="start(group)">{{ pendingFor(group.id)?'Record another transfer':'Record transfer to '+residentName(group.id) }}</button></view></view></view>
   <view class="panel"><h2>Owed to you</h2><view v-if="!receivables.length" class="empty compact"><strong>No money to collect</strong><p class="muted small">When you pay a finalized bill, other residents’ shares appear here.</p></view><view v-for="group in receivables" :key="group.id" class="balance-group"><view class="group-heading"><view class="avatar" aria-hidden="true">{{ residentName(group.id).slice(0,1) }}</view><strong>{{ residentName(group.id) }}</strong><strong>${{ money(group.totalCents) }}</strong></view><details><summary>{{ group.bills.length }} {{ group.bills.length===1?'bill':'bills' }} · View breakdown</summary><navigator v-for="item in group.bills" :key="item.billId" class="obligation-row" :url="'/pages/bill-detail/index?billId='+encodeURIComponent(item.billId)"><text>{{ billName(item.billId) }}</text><strong>${{ money(item.remainingCents) }}</strong></navigator></details></view></view>
  </view>
  <view id="pending-transfers" tabindex="-1" class="panel"><view class="section-heading"><h2>{{ pendingRecipient?'Pending transfers to '+residentName(pendingRecipient):'Pending transfers' }}</h2><span class="badge">{{ shownPending.length }}</span></view><button v-if="pendingRecipient" id="show-all-pending-transfers" class="btn" @click="showAllPending">View all pending transfers</button><p class="muted small">Only the recipient can confirm receipt. Pending transfers leave the outstanding debt unchanged.</p><view v-if="!shownPending.length" class="empty compact">No transfers awaiting confirmation{{ pendingRecipient?' for this recipient':'' }}.</view><view v-for="item in shownPending" :key="item.id" :id="'transfer-'+item.id" tabindex="-1" class="transfer-item"><view class="transfer-top"><view><strong>{{ residentName(item.fromId) }} → {{ residentName(item.toId) }}</strong><text class="muted small">{{ item.paidOn }}{{ item.reference?' · '+item.reference:'' }}</text></view><strong>${{ money(item.amountCents) }}</strong></view><view class="transfer-bills"><span v-for="allocation in item.allocations" :key="allocation.billId">{{ billName(allocation.billId) }} · ${{ money(allocation.amountCents) }}</span></view><view class="actions"><button v-if="canReceive(item)" :id="'confirm-'+item.id" class="btn btn-primary" :disabled="saving" @click="transferAction('confirmReimbursement',item)">Confirm receipt</button><button v-if="canSend(item)" :id="'cancel-'+item.id" class="btn" :disabled="saving" @click="transferAction('cancelReimbursement',item)">Cancel transfer</button></view><details v-if="canReceive(item)||owner" class="secondary-actions"><summary>Correct this transfer</summary><button class="btn" :disabled="saving" @click="correction(item.id).action='rejectReimbursement'">Reject with reason</button><view v-if="correction(item.id).action" class="correction"><label class="field">Reason for rejecting<input :id="'transfer-reason-'+item.id" v-model="correction(item.id).reason" @blur="correction(item.id).reason=currentFormInputValue($event,'transfer-reason-'+item.id)" type="text" maxlength="200" placeholder="Explain the correction" /></label><view class="actions"><button :id="'reject-'+item.id" class="btn btn-danger" :disabled="saving||!correction(item.id).reason.trim()" @click="correct(item)">Reject transfer</button><button class="btn" @click="clearDraft('transfer-correction:'+item.id)">Keep pending</button></view></view></details><ActionFeedback :types="['confirmReimbursement','cancelReimbursement','rejectReimbursement','reverseReimbursement']" :scope="{reimbursementId:item.id}" /></view></view>
  <view class="panel"><h2>Unpaid-provider charges</h2><p class="muted small">These charges are finalized. Reimbursement becomes due once a full provider payment is recorded.</p><view v-if="!unfunded.length" class="empty compact">No finalized bills awaiting provider payment.</view><view v-for="invoice in unfundedInvoices" :key="invoice.id" class="unfunded-card"><navigator class="unfunded-row" :url="'/pages/invoice-detail/index?invoiceId='+encodeURIComponent(invoice.id)"><view><strong>{{ invoice.unpaidBills.length }} unpaid {{ invoice.unpaidBills.length===1?'charge':'charges' }} · {{ invoice.billingMonth }}</strong><text class="muted small category">{{ invoice.unpaidBills.map(b=>b.category).join(', ') }}</text></view><strong>${{ money(invoice.unpaidBills.reduce((n,b)=>n+b.calculation.amountCents,0)) }}</strong><span aria-hidden="true">→</span></navigator><ProviderPaymentForm v-if="owner" :invoice-id="invoice.id" :bill-ids="invoice.unpaidBills.map(b=>b.id)" :auto-open="props.action==='payment'&&props.invoiceId===invoice.id" /></view><p v-if="unpaidDrafts.length" class="muted small">{{ unpaidDrafts.length }} additional unpaid {{ unpaidDrafts.length===1?'bill is':'bills are' }} still in draft. <navigator class="text-link" url="/pages/bills/index">Review bills →</navigator></p></view>
  <details v-if="archived.length" class="panel transfer-history"><summary>Transfer history · {{ archived.length }}</summary><view v-for="item in archived" :key="item.id" class="transfer-item"><view class="transfer-top"><view><strong>{{ residentName(item.fromId) }} → {{ residentName(item.toId) }}</strong><text class="muted small">{{ item.paidOn }} · {{ item.status }}</text></view><strong>${{ money(item.amountCents) }}</strong></view><view class="transfer-bills"><span v-for="allocation in item.allocations" :key="allocation.billId">{{ billName(allocation.billId) }} · ${{ money(allocation.amountCents) }}</span></view><details v-if="item.history?.length" class="receipt-history"><summary>Receipt history</summary><view v-for="(event,index) in item.history" :key="index" class="history-event"><strong>{{ event.status||event.type||event.action }}</strong><text class="muted small">{{ displayName(event.actor||event.recordedBy) }}{{ event.reason?' · '+event.reason:'' }}</text></view></details><details v-if="item.status==='confirmed'&&(canReceive(item)||owner)" class="secondary-actions"><summary>Correct this receipt</summary><button v-if="!correction(item.id).action" class="btn" @click="correction(item.id).action='reverseReimbursement'">Reverse receipt</button><view v-if="correction(item.id).action" class="correction"><p class="muted small">Reversing keeps the transfer history and restores the outstanding balance.</p><label class="field">Reason for reversing<input :id="'transfer-reason-'+item.id" v-model="correction(item.id).reason" @blur="correction(item.id).reason=currentFormInputValue($event,'transfer-reason-'+item.id)" type="text" maxlength="200" /></label><view class="actions"><button :id="'reverse-'+item.id" class="btn btn-danger" :disabled="saving||!correction(item.id).reason.trim()" @click="correct(item)">Reverse receipt</button><button class="btn" @click="clearDraft('transfer-correction:'+item.id)">Keep confirmed</button></view></view></details><ActionFeedback :types="['confirmReimbursement','cancelReimbursement','rejectReimbursement','reverseReimbursement']" :scope="{reimbursementId:item.id}" /></view></details>
 </view>
</template>
<style scoped>
.recipient-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}.recipient-actions .btn{font-size:12px;white-space:normal}.transfer-item:focus-visible{outline:2px solid #285d41;outline-offset:5px}#show-all-pending-transfers{margin-top:12px}
.balances-grid{display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:start}.small{font-size:12px;line-height:1.6}.compact{padding:28px 0}.compact strong{font-size:14px}.balance-group{padding:22px 0;border-bottom:1px solid #e5eade}.balance-group:last-child{padding-bottom:0;border:0}.group-heading{display:flex;align-items:center;gap:12px}.group-heading strong{font-size:15px}.group-heading strong:nth-child(2){flex:1}.avatar{display:flex;align-items:center;justify-content:center;width:36px;height:36px;flex-shrink:0;border-radius:50%;background:#edf1e6;color:#50643d}.balance-group summary{font-size:12px;padding:14px 0;color:#68755e}.balance-group>.btn{font-size:12px;margin-top:8px}.obligation-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;padding:8px 0;font-size:12px;color:inherit}.section-heading{display:flex;align-items:center;justify-content:space-between;gap:12px}.section-heading h2{margin:0}.form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-top:20px}.reference-field{grid-column:1/-1}.field-label{display:block;font-size:13px;font-weight:600;margin-bottom:8px}.allocation-list{padding:12px 0;border-top:1px solid #dfe6d8}.allocation-list>summary,.secondary-actions>summary{min-height:44px;padding:12px 0;font-size:13px;color:#285d41;font-weight:600;cursor:pointer}.allocation-row{display:flex;align-items:center;gap:20px;padding:12px 0;border-bottom:1px solid #e4eadd}.allocation-row>view{flex:1;min-width:0}.allocation-row strong{font-size:14px}.allocation-row text{display:block;margin-top:5px}.allocation-input{width:150px;flex-shrink:0}.allocation-total{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:18px;background:#f1f6e9;border-radius:10px;margin:16px 0;font-size:16px}.allocation-total>strong{font-size:27px;color:#285d41}.allocation-total text{display:block}.form-bottom{display:flex;justify-content:space-between;align-items:center;gap:20px;margin-top:12px}.form-bottom>.btn{flex-shrink:0}.transfer-item{padding:22px 0;border-bottom:1px solid #e3e9db}.transfer-item:last-child{border:0;padding-bottom:0}.transfer-top{display:flex;justify-content:space-between;gap:16px;font-size:14px}.transfer-top>view{min-width:0}.transfer-top text{display:block;margin-top:5px;overflow-wrap:anywhere}.transfer-bills{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0}.transfer-bills span{font-size:11px;background:#f0f4e9;border-radius:5px;padding:7px 9px}.transfer-item .btn{font-size:12px}.correction{padding:16px;background:#f8f3ed;border-radius:10px;margin-top:16px}.correction .actions{margin-top:14px}.unfunded-card{padding:18px 0;border-bottom:1px solid #e5eade}.unfunded-card:last-of-type{border:0}.unfunded-row{display:flex;align-items:center;gap:18px;color:inherit;min-height:44px}.unfunded-row>view{flex:1}.unfunded-row strong{font-size:14px}.unfunded-row text{display:block;margin-top:5px}.category{text-transform:capitalize}.text-link{display:flex;align-items:center;min-height:44px;color:#275941;font-weight:600}.transfer-history>summary{font-size:15px;font-weight:600}.receipt-history summary{font-size:12px;min-height:44px;padding:12px 0}.history-event{font-size:12px;padding:10px 0;border-top:1px solid #e4e9df}.history-event text{display:block;margin-top:4px}
@media(max-width:800px){.balances-grid{grid-template-columns:1fr;gap:18px}}@media(max-width:540px){.form-grid{grid-template-columns:1fr;gap:14px}.form-bottom{flex-direction:column;align-items:stretch}.allocation-input{width:100px}.allocation-row{gap:12px}.allocation-row strong{font-size:12px}.group-heading{gap:9px}.group-heading strong{font-size:13px}.transfer-top{font-size:13px}.transfer-item .actions{flex-direction:column;align-items:stretch}.transfer-item .actions .btn{width:100%}.section-heading h2{font-size:19px}.form-bottom p{margin:0}.allocation-total{padding:14px;font-size:14px}.allocation-total>strong{font-size:24px}.unfunded-row{gap:12px}.unfunded-row strong{font-size:13px}}
</style>

