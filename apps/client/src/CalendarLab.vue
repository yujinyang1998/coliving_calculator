<script setup>
import { ref,computed } from 'vue';
import CalendarAdapter from './CalendarAdapter.vue';
import { eligibleDates,presentDates,selectedDates } from './calendar-selection.js';
const mode=ref('present'),kind=ref('multiple'),present=ref([]),single=ref([]),submitted=ref(false);
const range=ref([]),rangeAnchor=ref(null);
const min='2024-02-01',max='2024-03-31';
const eligible=eligibleDates(min,max);
const selection=computed(()=>kind.value==='single'?single.value:kind.value==='range'?range.value:selectedDates(present.value,mode.value,eligible));
function change(dates){if(kind.value==='single')single.value=dates;else if(kind.value==='range'){
  if(!dates.length){range.value=[];rangeAnchor.value=null;return;}
  const clicked=dates.find(d=>!range.value.includes(d))||range.value.find(d=>!dates.includes(d))||dates.at(-1);
  if(!rangeAnchor.value){rangeAnchor.value=clicked;range.value=[clicked];}
  else{range.value=eligibleDates(...[rangeAnchor.value,clicked].sort());rangeAnchor.value=null;}
}else{present.value=presentDates(dates,mode.value,eligible);submitted.value=true;}}
function clear(){change([]);}
</script>
<template>
  <view class="lab">
    <text class="title">PrimeVue attendance calendar preview</text>
    <text class="help">Synthetic eligibility: February 1–March 31, 2024 (60 days, including leap day). This does not save real attendance. Switching present/absent mode preserves the underlying dates.</text>
    <view class="controls"><button id="lab-single" @click="kind='single'">Single date</button><button id="lab-range" @click="kind='range'">Service date range</button><button id="lab-multiple" @click="kind='multiple'">Multiple attendance dates</button><button v-if="kind==='multiple'" id="lab-mode" @click="mode=mode==='present'?'absent':'present'">Selecting {{ mode }} dates — switch</button></view>
    <text v-if="kind==='range'" class="help">Click start, then end. The application highlights all dates in between using its range adapter.</text>
    <view class="controls"><button id="lab-clear" @click="clear">Clear selected dates</button><button v-if="kind==='multiple'" id="lab-all" @click="change(eligible)">Select all eligible dates</button><button id="lab-reset" @click="present=[];single=[];range=[];rangeAnchor=null;submitted=false;mode='present'">Reset demo</button></view>
    <text id="lab-count" class="help">{{ kind==='single' ? 'Single date: '+(single[0]||'not selected') : kind==='range' ? 'Range: '+(range[0]||'not selected')+' to '+(range.at(-1)||'not selected') : (submitted?'Submitted':'Not submitted')+' · Present: '+present.length+' · Absent: '+(eligible.length-present.length) }}</text>
    <text id="lab-selected" class="help">Selected {{ kind==='multiple'?mode:kind }} dates: {{ selection.join(', ') || 'none' }}</text>
    <view class="card" id="card-primevue">
      <CalendarAdapter :key="kind" :model-value="selection" :multiple="kind!=='single'" :min="min" :max="max" initial="2024-02-01" @update:model-value="change" />
    </view>
  </view>
</template>
<style scoped>
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:20px}
.lab{max-width:1300px;margin:auto;padding:20px;font-family:system-ui,sans-serif;color:#20332f}.title{display:block;font-size:25px;font-weight:650}.help{display:block;font-size:14px;line-height:1.6;margin:12px 0;overflow-wrap:anywhere}.controls{display:flex;gap:12px;flex-wrap:wrap}.controls button,.card>button{font-size:14px;background:#edf3f0;color:#205d47;margin:8px 0}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr)));gap:20px}.card{border:1px solid #cbd8d1;padding:14px;border-radius:8px;min-width:0}.heading{display:block;font-size:20px;font-weight:600}
@media(max-width:400px){.cards{grid-template-columns:minmax(0,1fr)}.lab{padding:12px}}
</style>