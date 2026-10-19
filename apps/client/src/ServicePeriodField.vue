<script setup>
import { computed, ref, watchPostEffect } from 'vue';
import RangeCalendar from './RangeCalendar.vue';
import MobileDialog from './MobileDialog.vue';
import { validDate } from './date-options.js';
import { rangeErrors, rangeSummary } from './date-range.js';
import { currentDateInputValue } from './date-field-state.js';
import { todayInSingapore } from './singapore-date.js';
import { validMonth } from '../../../packages/application/billing-month.js';
const props=defineProps({start:String,end:String,billingMonth:String,id:{type:String,default:'service-period'},error:String});
const emit=defineEmits(['update:start','update:end']);
const calendarOpen=ref(false), touched=ref({start:false,end:false}), editing=ref('');
const fieldRoot=ref(null);
const initial=computed(()=>validDate(props.start)?props.start:validMonth(props.billingMonth)?props.billingMonth+'-01':todayInSingapore());
const summary=computed(()=>rangeSummary(props.start,props.end));
const errors=computed(()=>{
 const messages=rangeErrors(props.start,props.end,{required:!!props.error});
 return Object.fromEntries(Object.entries(messages).filter(([key])=>!!props.error||(editing.value!==key&&(touched.value[key]||(key==='end'&&validDate(props.start)&&validDate(props.end))))));
});
watchPostEffect(()=>{
 const element=fieldRoot.value?.$el||fieldRoot.value;
 for(const key of ['start','end']){
  const control=element?.querySelector(`[data-date-endpoint="${key}"] input`);
  if(!control)continue;
  control.id=props.id+'-'+key+'-control';
  control.setAttribute('aria-label','Service '+key);
  control.setAttribute('aria-invalid',String(!!errors.value[key]));
  control.setAttribute('aria-required','true');
  control.setAttribute('aria-describedby',props.id+'-format'+(errors.value[key]?' '+props.id+'-'+key+'-error':''));
 }
});
function change(key,value){emit('update:'+key,value);}
function input(key,event){
 const element=fieldRoot.value?.$el||fieldRoot.value;
 const control=element?.querySelector?.(`[data-date-endpoint="${key}"] input`);
 const value=currentDateInputValue(event,control);
 if(value!==props[key])change(key,value);
}
function blur(key,event){input(key,event);editing.value='';touched.value[key]=true;}
function monthDates(){if(!validMonth(props.billingMonth))return;const [year,month]=props.billingMonth.split('-').map(Number);emit('update:start',props.billingMonth+'-01');emit('update:end',props.billingMonth+'-'+String(new Date(Date.UTC(year,month,0)).getUTCDate()).padStart(2,'0'));touched.value={start:true,end:true};}
function complete(){touched.value={start:true,end:true};calendarOpen.value=false;}
</script>
<template>
 <view ref="fieldRoot" :id="id" class="service-period">
  <strong class="period-label">Service period</strong>
  <view class="date-pair">
   <label v-for="key in ['start','end']" :key="key" :id="id+'-'+key" :for="id+'-'+key+'-control'" :data-date-endpoint="key" class="field">{{ key==='start'?'Start':'End' }}<input :value="key==='start'?start:end" :aria-label="'Service '+key" :aria-invalid="!!errors[key]" :aria-describedby="id+'-format'+(errors[key]?' '+id+'-'+key+'-error':'')" placeholder="YYYY-MM-DD" maxlength="10" @focus="editing=key" @blur="blur(key,$event)" @input="input(key,$event)"/><span v-if="errors[key]" :id="id+'-'+key+'-error'" class="field-error" role="alert">{{ errors[key] }}</span></label>
  </view>
  <p :id="id+'-format'" class="format-hint">YYYY-MM-DD · start and end days included</p>
  <p v-if="summary" :id="id+'-summary'" class="period-summary" aria-live="polite">{{ summary }}</p>
  <view class="period-actions"><button :id="id+'-use-month'" class="text-action" :disabled="!validMonth(billingMonth)" @click="monthDates">Use billing month dates</button><button :id="id+'-calendar'" class="text-action" :aria-label="'Open service period calendar'+(summary?', '+summary:'')" :aria-expanded="calendarOpen" aria-haspopup="dialog" :aria-controls="id+'-dialog'" @click="calendarOpen=true">Calendar</button></view>
  <MobileDialog :id="id+'-dialog'" v-model:open="calendarOpen" title="Choose service period" close-label="Close service date calendar" calendar>
   <RangeCalendar v-if="calendarOpen" :id="id+'-range'" :start="start" :end="end" :initial="initial" @update:start="change('start',$event)" @update:end="change('end',$event)" @complete="complete"/>
  </MobileDialog>
  <p v-if="error&&!Object.keys(errors).length&&!summary&&!editing" class="field-error" role="alert">{{ error }}</p>
 </view>
</template>
<style scoped>
.service-period{min-width:0}.period-label{display:block;font-size:13px;margin-bottom:6px}.date-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.date-pair .field{margin:0;font-size:12px;font-weight:400;color:var(--muted)}.date-pair input{padding:10px 9px;font-size:16px;color:var(--ink);font-variant-numeric:tabular-nums}.date-pair input[aria-invalid=true]{border-color:var(--danger)}.period-actions{display:flex;align-items:center;justify-content:space-between;gap:6px}.text-action{padding:10px 0;margin:0;background:none;color:var(--accent);font-size:12px;line-height:24px;min-width:44px;min-height:44px}.field-error{display:block;font-size:12px;color:var(--danger);margin:8px 0;overflow-wrap:anywhere}.format-hint{font-size:11px;color:var(--muted);margin:5px 0}.period-summary{font-size:12px;color:var(--ink);line-height:1.5;margin:7px 0}
</style>
