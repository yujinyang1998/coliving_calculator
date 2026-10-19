<script setup>
import { computed } from 'vue';
import { importedView, view, selectedMonth, selectedHistoryPeriodId, historyMode, selectHistoryPeriod, setHistoryMode } from './household-preview-store.js';

const options = computed(() => {
  const periods = importedView.value.periods.map(period => ({ key: period.id, date: period.periodStart,
    label: `${period.periodLabel} · Excel`, kind: 'period' }));
  const months = [...new Set([selectedMonth.value, ...view.value.bills.map(bill => bill.billingMonth).filter(Boolean)])]
    .map(month => ({ key: `month:${month}`, date: `${month}-01`, kind: 'month',
      label: `${new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-SG', { month: 'long', year: 'numeric', timeZone: 'UTC' })} · Entered bills` }));
  return [...periods, ...months].sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
});
const current = computed(() => historyMode.value === 'history' ? selectedHistoryPeriodId.value : `month:${selectedMonth.value}`);
const index = computed(() => options.value.findIndex(option => option.key === current.value));
function choose(key) {
  if (key.startsWith('month:')) { selectedMonth.value = key.slice(6); setHistoryMode('new'); }
  else selectHistoryPeriod(key);
}
function step(direction) { const next = options.value[index.value + direction]; if (next) choose(next.key); }
</script>
<template>
  <section class="billing-period panel" aria-label="Billing period">
    <button id="previous-billing-period" class="btn" aria-label="Previous billing period" :disabled="index<=0" @click="step(-1)">←</button>
    <label for="billing-period-picker"><span>Billing period</span><select id="billing-period-picker" :value="current" @change="choose($event.target.value)"><option v-for="option in options" :key="option.key" :value="option.key">{{ option.label }}</option></select></label>
    <button id="next-billing-period" class="btn" aria-label="Next billing period" :disabled="index>=options.length-1" @click="step(1)">→</button>
  </section>
</template>
<style scoped>
.billing-period{display:flex;align-items:flex-end;gap:12px;margin-bottom:24px;padding:16px}.billing-period label{flex:1;min-width:0}.billing-period label>span{display:block;font-size:12px;font-weight:600;margin-bottom:6px}.billing-period select{display:block;width:100%;min-width:0;min-height:44px;border:1px solid var(--border);border-radius:8px;background:white;color:var(--ink);font:inherit;font-size:14px;padding:10px 30px 10px 10px}.billing-period>.btn{width:44px;min-width:44px;padding:0}.billing-period select:focus-visible{outline:3px solid #5d9279;outline-offset:3px}@media(max-width:540px){.billing-period{gap:6px;padding:12px;margin-bottom:18px}.billing-period select{font-size:13px}}
</style>
