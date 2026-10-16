<script setup>
import { computed, nextTick, ref } from 'vue';
import Calendar from 'primevue/calendar';
import { validMonth } from '../../../packages/application/billing-month.js';
import 'primevue/resources/themes/lara-light-green/theme.css';
const props=defineProps({modelValue:String,id:String,label:{type:String,default:'Billing month'}});
const emit=defineEmits(['update:modelValue']);
const open=ref(false),button=ref(null),error=ref('');
const value=computed(()=>validMonth(props.modelValue)?new Date(Number(props.modelValue.slice(0,4)),Number(props.modelValue.slice(5))-1,1):null);
const labelValue=computed(()=>value.value?value.value.toLocaleDateString('en-SG',{month:'long',year:'numeric'}):'Choose a month');
function focusButton(){nextTick(()=>{const element=button.value?.$el||button.value;element?.focus?.();});}
function change(d){if(!(d instanceof Date)||!Number.isFinite(d.getTime())){error.value='Choose a valid month.';return;}const month=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;if(!validMonth(month)){error.value='Choose a month between 1900 and 2100.';return;}emit('update:modelValue',month);error.value='';open.value=false;focusButton();}
function calendarKey(event){
  if(event.key==='Escape'&&open.value){event.preventDefault();event.stopPropagation();open.value=false;focusButton();return;}
  // PrimeVue 3.53 passes a month metadata object to its keyboard selection
  // handler, which expects an index and produces an invalid Date. Delegate
  // activation to its correct click handler; retain its arrow navigation.
  const month=event.target.closest?.('.p-monthpicker-month');
  if(month&&['Enter',' '].includes(event.key)){event.preventDefault();event.stopPropagation();if(!event.repeat&&month.getAttribute('data-p-disabled')!=='true')month.click();}
}
</script>
<template><div :id="id" class="month-field" @keydown.capture="calendarKey"><text class="field-label">{{ label }}</text><button ref="button" class="month-button" :aria-label="`${label}: ${labelValue}`" :aria-expanded="open" @click="open=!open">{{ labelValue }} <span aria-hidden="true">⌄</span></button><Calendar v-if="open" :model-value="value" view="month" date-format="mm/yy" inline :min-date="new Date(1900,0,1)" :max-date="new Date(2100,11,31)" @update:model-value="change" /><text v-if="error" class="error" role="alert">{{ error }}</text></div></template>
<style scoped>.month-field{display:block;min-width:0;max-width:100%}.field-label{display:block;font-size:13px;font-weight:600;margin-bottom:6px}.month-button{display:flex;align-items:center;justify-content:space-between;gap:20px;min-height:44px;width:100%;padding:9px 12px;border:1px solid var(--border,#ccd8d2);border-radius:8px;background:var(--surface,#fff);color:inherit;font-size:14px;margin:0}.month-button:focus-visible{outline:3px solid #7cbba5;outline-offset:3px}.month-field :deep(.p-datepicker){max-width:100%;margin-top:8px}.month-field :deep(.p-monthpicker-month){min-height:44px}</style>

