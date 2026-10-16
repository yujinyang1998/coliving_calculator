<script setup>
import { ref, computed } from 'vue';
import CalendarAdapter from './CalendarAdapter.vue';
import { validDate } from './date-options.js';
const props=defineProps({modelValue:{type:String,default:''},id:String,label:{type:String,default:'Date'},min:{type:String,default:'1900-01-01'},max:{type:String,default:'2100-12-31'},optional:Boolean});
const emit=defineEmits(['update:modelValue']);
const open=ref(false);
const valid = computed(() => !props.modelValue || (validDate(props.modelValue) && props.modelValue >= props.min && props.modelValue <= props.max));
const calendarValue = computed(() => props.modelValue && valid.value ? [props.modelValue] : []);
const initial = computed(() => calendarValue.value[0] || [props.min, new Date().getFullYear()+'-'+String(new Date().getMonth()+1).padStart(2,'0')+'-01', props.max].sort()[1]);
function select(values){emit('update:modelValue',values[0]||'');open.value=false;}
</script>
<template>
  <view :id="id" class="date-field">
    <text class="date-label">{{ label }}</text>
    <view class="date-controls"><input class="date-input" :value="modelValue" :aria-label="label" :aria-invalid="!valid" placeholder="YYYY-MM-DD" maxlength="10" @input="emit('update:modelValue',$event.detail.value)" /><button class="date-open" :aria-label="'Open '+label+' calendar'" :aria-expanded="open" @click="open=!open">Calendar</button></view>
    <CalendarAdapter v-if="open" :model-value="calendarValue" :min="min" :max="max" :initial="initial" @update:model-value="select" />
    <text v-if="!valid" class="date-error" role="alert">Enter a valid date as YYYY-MM-DD within the allowed range.</text>
    <button v-if="modelValue" class="date-clear" @click="select([])">{{ optional?'Set ongoing':'Clear date' }}</button>
    <text v-if="optional&&!modelValue" class="date-hint">No end date — ongoing.</text>
  </view>
</template>
<style scoped>
.date-field{min-width:160px;flex:1;margin:0 0 16px}.date-label{display:block;font-size:13px;font-weight:600}.date-controls{display:flex;gap:6px;margin-top:6px}.date-input{min-width:0;flex:1;border:1px solid #aebfb4;background:white;border-radius:6px;height:44px;padding:10px 12px;font-size:14px}.date-input :deep(.uni-input-input){height:100%}.date-open{padding:10px 12px;border:1px solid #aebfb4;border-radius:6px;margin:0;font-size:12px;min-height:44px;line-height:22px;background:#f7f9f7;color:#205d47}.date-clear{font-size:12px;margin:0;min-height:44px;line-height:24px;padding:10px 0;color:#205d47;background:none;text-align:left}.date-hint{font-size:12px;display:block;color:#607169}.date-error{display:block;font-size:12px;color:#a33227;margin-top:6px}@media(max-width:600px){.date-field{min-width:100%}}
</style>
