<script setup>
import { computed } from 'vue';
import { view, owner, actor, money } from './household-preview-store.js';
import { invoiceNextAction } from './invoice-next-action.js';
const ownIds = computed(() => view.value.residents.filter(person => person.accountId === actor.value).map(person => person.id));
const tasks = computed(() => (view.value.invoices || []).filter(invoice => invoice.incompleteCount || invoice.readyCount || invoice.unpaidCount).map(invoice => {
  const bills = invoice.billIds.map(id => view.value.bills.find(bill => bill.id === id)).filter(Boolean);
  return { ...invoice, categories: bills.map(bill => bill.category).join(' + '), action: invoiceNextAction(invoice, bills, { owner: owner.value, residentIds: ownIds.value }) };
}));
const pending = computed(() => (view.value.reimbursements || []).filter(transfer => transfer.status === 'pending' && ownIds.value.includes(transfer.toId)));
</script>
<template>
  <section v-if="tasks.length||pending.length" class="panel current-tasks"><h2>Current billing tasks</h2><p class="muted">Your entered bills remain available alongside the Excel records.</p>
    <navigator v-for="invoice in tasks" :key="invoice.id" class="current-task" :url="invoice.action.url"><view><strong class="category">{{ invoice.categories }}</strong><text class="muted">{{ invoice.billingMonth }} · ${{ money(invoice.totalCents) }}</text></view><span>{{ invoice.action.label }} →</span></navigator>
    <navigator v-if="pending.length" class="current-task" url="/pages/balances/index?action=pending"><strong>{{ pending.length }} receipts awaiting your confirmation</strong><span>Review receipts →</span></navigator>
  </section>
</template>
<style scoped>
.current-tasks{margin-top:24px}.current-task{display:flex;justify-content:space-between;gap:12px;min-height:44px;align-items:center;padding:14px 0;color:inherit;border-top:1px solid var(--border);font-size:14px}.current-task>view{min-width:0}.current-task text{display:block;font-size:12px;margin-top:4px}.current-task>span{color:var(--accent);font-weight:600}.category{text-transform:capitalize}@media(max-width:540px){.current-task{display:block}.current-task>span{display:block;margin-top:10px}}
</style>
