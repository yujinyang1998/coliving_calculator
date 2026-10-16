<script setup>
import { ref, computed, onMounted } from 'vue';
import { workbookPeriods } from './workbook-periods.js';
import { reconciliationPreview } from './verification-model.js';
const rows=ref([]), selected=ref(0), error=ref(''), loading=ref(true);
const visible=computed(()=>rows.value[selected.value]?[rows.value[selected.value]]:[]);
const results=computed(()=>Object.fromEntries(rows.value.map(r=>[r.sheet,reconciliationPreview(r.corrected.input,r.corrected.invoices)])));
function names(row,index){return row.roster.filter(p=>index===0?['p2','p3'].includes(p.slot):p.slot===`p${index+3}`).map(p=>p.name).join(' + ');}
onMounted(async()=>{try{const response=await fetch('/__local/workbook?named=1',{headers:{'X-Local-Verification':'1'},cache:'no-store'});if(!response.ok)throw Error('Private source unavailable. Regenerate local labels/extracts.');const data=await response.json();rows.value=workbookPeriods(data.rows);}catch(e){error.value=e.message;}finally{loading.value=false;}});
</script>
<template>
 <view class="history">
  <text class="heading">Private workbook history — real names</text>
   <text class="hint">Corrected source data; original Excel is unchanged. Period dates follow worksheet labels and the owner-confirmed 2025 starting year. Names and attendance belong to each worksheet, not today's membership. Payers and individual shared-room debts are not inferred.</text>
  <text v-if="loading">Loading local workbook…</text><text v-if="error" role="alert">{{ error }}</text>
  <view v-if="rows.length" class="nav"><button id="period-prev" :disabled="selected===0" @click="selected=Math.max(0,selected-1)">‹ Previous period</button><text id="period-label">{{ rows[selected].periodLabel }}</text><button id="period-next" :disabled="selected===rows.length-1" @click="selected=Math.min(rows.length-1,selected+1)">Next period ›</button></view>
  <picker v-if="rows.length" id="period-picker" :range="rows.map(r=>r.periodLabel)" :value="selected" @change="selected=Number($event.detail.value)"><view class="hint">Choose period · {{ selected+1 }} of {{ rows.length }} ▾</view></picker>
  <view v-for="row in visible" :key="row.sheet" class="period">
   <text class="heading">{{ row.label }} · Worksheet {{ row.sheet }}</text>
   <text class="hint">{{ row.corrected.periodDays }} period days · attendance counts, not inferred presence dates</text>
   <view v-for="p in row.roster" :key="p.slot">{{ p.name }} · {{ p.room }} · {{ row.corrected.input.rooms.flatMap(r=>r.residents).find(r=>r.id===p.slot)?.days }} days present</view>
   <view v-for="(bill,category) in row.corrected.input.bills" :key="category" class="line">{{ category }}: {{ bill.amount }} × {{ bill.multiplier }}</view>
   <template v-if="results[row.sheet]?.result"><view v-for="(room,i) in results[row.sheet].result.rooms" :key="room.id" class="line">{{ names(row,i) }} — room allocation {{ room.total.value.toFixed(2) }}</view><text class="hint">Allocated subtotal: {{ results[row.sheet].result.total.value.toFixed(2) }}. Display-rounded room allocations are not final individual payable charges. Invoice rounding adjustments remain unallocated.</text></template>
   <text v-else role="alert">{{ results[row.sheet]?.error }}</text>
   <details><summary>Source warnings and invoice reconciliation</summary><pre>{{ JSON.stringify({invoices:row.corrected.invoices,warnings:row.corrected.warnings,changes:row.corrected.changes},null,2) }}</pre></details>
  </view>
  <text class="hint">Base template excluded from monthly history. Same-name continuity and exact move-in/out dates have not been established beyond the worksheet roster evidence. Historical records do not create login accounts.</text>
 </view>
</template>
<style scoped>.history{padding:12px}.heading,.hint{display:block;margin:12px 0}.heading{font-weight:650}.hint{line-height:1.6}.period{border:1px solid #cbd8d1;padding:14px;margin:14px 0}.nav{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}.line{margin:10px 0}button{font-size:14px;margin:10px 0}summary{padding:12px 0;cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}</style>