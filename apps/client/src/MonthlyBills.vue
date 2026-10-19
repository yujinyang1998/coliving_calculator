<script setup>
import { computed } from 'vue';
import { view, owner, actor, selectedMonth, money } from './household-preview-store.js';
import { invoiceNextAction } from './invoice-next-action.js';
import { shiftMonth } from '../../../packages/application/billing-month.js';
import MonthField from './MonthField.vue';
defineProps({ unified: Boolean });
const invoices = computed(() => (view.value.invoices || []).filter(invoice => invoice.billingMonth === selectedMonth.value));
const unassigned = computed(() => (view.value.invoices || []).filter(invoice => !invoice.billingMonth));
const billsFor = invoice => invoice.billIds.map(id => view.value.bills.find(b => b.id === id)).filter(Boolean);
const categories = invoice => billsFor(invoice).map(b => b.category).join(' + ');
const period = invoice => {
 const bills = billsFor(invoice), ranges = [...new Set(bills.map(b => b.start + ' → ' + b.end))];
 return ranges.length === 1 ? ranges[0] : ranges.length + ' service periods';
};
const link = (invoice, action = '') => '/pages/invoice-detail/index?invoiceId=' + encodeURIComponent(invoice.id) + (action ? '&action=' + action : '');
const nextAction = invoice => invoiceNextAction(invoice, billsFor(invoice), { owner: owner.value, residentIds: view.value.residents.filter(person => person.accountId === actor.value).map(person => person.id) });
const label = computed(() => new Date(Number(selectedMonth.value.slice(0,4)),Number(selectedMonth.value.slice(5))-1,1).toLocaleDateString('en-SG',{month:'long',year:'numeric'}));
const total = computed(() => invoices.value.reduce((sum, invoice) => sum + invoice.totalCents, 0));
const chargeCount = computed(() => invoices.value.reduce((sum, invoice) => sum + invoice.billIds.length, 0));
</script>
<template>
 <view class="stack">
  <view class="page-header"><view><text class="eyebrow">MONTHLY BILLING</text><h1>Bills</h1><p class="muted">One invoice, all its charges.</p></view><navigator v-if="owner" id="add-bill-link" class="btn btn-primary" url="/pages/bill-add/index">＋ Add bill</navigator></view>
  <view v-if="!unified" class="month-bar panel"><view class="month-arrows"><button class="btn month-arrow" id="previous-month" aria-label="Previous month" :disabled="selectedMonth==='1900-01'" @click="selectedMonth=shiftMonth(selectedMonth,-1)">←</button><h2 id="month-label">{{ label }}</h2><button class="btn month-arrow" id="next-month" aria-label="Next month" :disabled="selectedMonth==='2100-12'" @click="selectedMonth=shiftMonth(selectedMonth,1)">→</button></view><MonthField v-model="selectedMonth" label="Viewing month" /></view>
  <view class="bills-summary"><text id="monthly-total"><strong>SGD {{ money(total) }}</strong> · {{ invoices.length }} {{ invoices.length===1?'invoice':'invoices' }} · {{ chargeCount }} {{ chargeCount===1?'charge':'charges' }}</text><text class="muted">Draft estimates and finalized charges</text></view>
  <view v-if="!invoices.length" id="empty-month" class="panel empty"><h2>A fresh month</h2><p>No bills are assigned to {{ label }} yet.</p><navigator v-if="owner" class="btn btn-primary" url="/pages/bill-add/index">Add the first bill</navigator><p v-else class="muted">Your household owner can add this month’s bills.</p></view>
  <view v-else class="invoice-list">
   <view v-for="invoice in invoices" :key="invoice.id" class="panel invoice-card" :data-invoice-id="invoice.id">
    <navigator :id="'open-invoice-'+invoice.id" class="invoice-main" :url="link(invoice)"><view><strong class="category">{{ categories(invoice) }}</strong><text class="muted period">{{ period(invoice) }}</text></view><strong class="amount">${{ money(invoice.totalCents) }}</strong></navigator>
    <view class="invoice-status"><span class="badge" :class="invoice.readyCount?'badge-green':''">{{ invoice.readyCount }} ready</span><span class="badge">{{ invoice.incompleteCount }} incomplete</span><span class="badge">{{ invoice.finalizedCount }} finalized</span><span class="badge" :class="invoice.unpaidCount?'unpaid':''">{{ invoice.unpaidCount }} unpaid</span></view>
    <view class="invoice-actions"><navigator class="text-link next-action" :url="nextAction(invoice).url">{{ nextAction(invoice).label }} →</navigator><navigator v-if="owner&&invoice.unpaidCount&&(invoice.readyCount||invoice.incompleteCount)" class="text-link secondary-action" :url="link(invoice,'payment')">{{ invoice.unpaidCount<invoice.billIds.length?'Pay remaining charges':'Record payment' }} →</navigator></view>
   </view>
  </view>
  <view v-if="unassigned.length" class="panel"><h2>Choose a billing month</h2><p class="muted">These charges stay outside monthly totals until an owner assigns a month.</p><navigator v-for="invoice in unassigned" :key="invoice.id" class="text-link category" :url="link(invoice)">{{ categories(invoice) }} · Assign month →</navigator></view>
  <view class="list-footer"><navigator class="text-link" url="/pages/index/index">See monthly shares →</navigator><navigator v-if="owner" id="monthly-splitting" class="text-link" url="/pages/splitting/index">Splitting rules →</navigator></view>
 </view>
</template>
<style scoped>
.month-bar{display:flex;align-items:center;justify-content:space-between;gap:24px}.month-bar :deep(.month-field){min-width:200px}.month-arrows{display:flex;align-items:center;gap:18px}.month-arrows h2{font-size:22px;margin:0}.month-arrow{width:44px;min-width:44px;padding:0}.bills-summary{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;font-size:14px}.bills-summary strong{font-size:22px;letter-spacing:-.5px}.invoice-list{display:grid;gap:12px}.invoice-card{padding:18px 22px}.invoice-main{display:flex;justify-content:space-between;align-items:center;gap:16px;min-height:48px;color:inherit}.invoice-main>view{min-width:0}.category{text-transform:capitalize;overflow-wrap:anywhere}.period{display:block;font-size:12px;margin-top:7px}.amount{font-size:21px;white-space:nowrap;font-variant-numeric:tabular-nums}.invoice-status{display:flex;flex-wrap:wrap;gap:6px;margin:14px 0 4px}.invoice-status .badge{font-size:11px}.invoice-actions,.list-footer{display:flex;justify-content:space-between;gap:8px 20px;flex-wrap:wrap}.text-link{display:flex;align-items:center;min-height:44px;color:var(--accent);font-size:13px;font-weight:600}.badge-green{background:#e7f1e9;color:#285d3d}.unpaid{background:#f7f0df;color:#765a23}
@media(max-width:700px){.month-bar{display:block;padding:16px}.month-arrows{justify-content:space-between;margin-bottom:14px;gap:6px}.month-arrows h2{font-size:19px}.invoice-card{padding:16px}.bills-summary{font-size:12px}.bills-summary strong{font-size:20px}.amount{font-size:18px}.invoice-main{align-items:flex-start}.period{font-size:11px}.invoice-main strong.category{font-size:15px;display:block}.invoice-actions{gap:0 10px}}
</style>
