<script setup>
import { ref, computed, getCurrentInstance, watchPostEffect } from 'vue';
import CalendarAdapter from './CalendarAdapter.vue';
import MobileDialog from './MobileDialog.vue';
import { todayInSingapore } from './singapore-date.js';
import { validDate } from './date-options.js';
import { dateFieldError, dateInputMessage, dateLabel, recentPaymentDates, currentDateInputValue } from './date-field-state.js';
const props = defineProps({ modelValue: { type: String, default: '' }, id: String,
  label: { type: String, default: 'Date' }, min: { type: String, default: '1900-01-01' },
  max: { type: String, default: '2100-12-31' }, optional: Boolean, recentShortcuts: Boolean,
  emptyLabel: { type: String, default: 'No end date — ongoing.' }, clearLabel: { type: String, default: 'Set ongoing' },
  error: { type: String, default: '' } });
const emit = defineEmits(['update:modelValue']);
const instanceId = `date-${getCurrentInstance().uid}`;
const baseId = computed(() => props.id || instanceId);
const open = ref(false), editing = ref(false), touched = ref(false);
const input = ref(null);
function nativeInput() { const element=input.value?.$el||input.value; return element?.matches?.('input')?element:element?.querySelector?.('input'); }
const error = computed(() => dateInputMessage(props.modelValue, { ...props, editing: editing.value, touched: touched.value }));
const valid = computed(() => validDate(props.modelValue) && !dateFieldError(props.modelValue, props));
const calendarValue = computed(() => valid.value ? [props.modelValue] : []);
const initial = computed(() => calendarValue.value[0] || [props.min, todayInSingapore(), props.max].sort()[1]);
const selectedLabel = computed(() => valid.value ? dateLabel(props.modelValue) : '');
const describedBy = computed(() => [baseId.value + '-hint', selectedLabel.value ? baseId.value + '-selected' : '', error.value ? baseId.value + '-error' : ''].filter(Boolean).join(' '));
watchPostEffect(() => {
  // uni-app places arbitrary attributes on its wrapper, not the native input.
  // Keep the editable control itself named and linked to its current feedback.
  const element = input.value?.$el || input.value;
  const control = element?.matches?.('input') ? element : element?.querySelector?.('input');
  if (!control) return;
  control.id = baseId.value + '-control';
  control.setAttribute('aria-label', props.label);
  control.setAttribute('aria-describedby', describedBy.value);
  control.setAttribute('aria-invalid', String(!!error.value));
  control.setAttribute('aria-required', String(!props.optional));
});
function select(values) { touched.value = true; editing.value = false; emit('update:modelValue', values[0] || ''); open.value = false; }
function recent(which) { select([recentPaymentDates()[which]]); }
function allowedRecent(which) { return !dateFieldError(recentPaymentDates()[which], props); }
function type(event) {
  const value=currentDateInputValue(event,nativeInput());
  if(value!==props.modelValue)emit('update:modelValue',value);
}
function blur(event) { type(event); editing.value=false; touched.value=true; }
</script>
<template>
  <view :id="id" class="date-field">
    <label :for="baseId+'-control'" class="date-label">{{ label }}</label>
    <view class="date-controls"><input :id="baseId+'-input'" ref="input" class="date-input" type="text" :value="modelValue" :aria-label="label" :aria-invalid="!!error" :aria-describedby="describedBy" placeholder="YYYY-MM-DD" maxlength="10" @focus="editing=true" @blur="blur" @input="type" /><button class="date-open" :aria-label="'Open '+label+' calendar'+(selectedLabel?', selected '+selectedLabel:'')" :aria-expanded="open" aria-haspopup="dialog" :aria-controls="baseId+'-dialog'" @click="open=true">Choose date</button></view>
    <view v-if="recentShortcuts" class="date-shortcuts" role="group" :aria-label="label+' shortcuts'"><button :id="baseId+'-today'" class="date-shortcut" :disabled="!allowedRecent('today')" @click="recent('today')">Today</button><button :id="baseId+'-yesterday'" class="date-shortcut" :disabled="!allowedRecent('yesterday')" @click="recent('yesterday')">Yesterday</button></view>
    <text :id="baseId+'-hint'" class="date-hint">YYYY-MM-DD (year-month-day)</text>
    <text v-if="selectedLabel" :id="baseId+'-selected'" class="date-selected" aria-live="polite">Selected: {{ selectedLabel }}</text>
    <text v-if="error" :id="baseId+'-error'" class="date-error" role="alert">{{ error }}</text>
    <MobileDialog :id="baseId+'-dialog'" v-model:open="open" :title="'Choose '+label.toLowerCase()" :close-label="'Close '+label+' calendar'" calendar><CalendarAdapter :model-value="calendarValue" :min="min" :max="max" :initial="initial" @update:model-value="select" /></MobileDialog>
    <button v-if="optional&&modelValue" class="date-clear" @click="select([])">{{ clearLabel }}</button>
    <text v-if="optional&&!modelValue" class="date-hint">{{ emptyLabel }}</text>
  </view>
</template>
<style scoped>
.date-field{min-width:160px;flex:1;margin:0 0 16px}.date-label{display:block;font-size:13px;font-weight:600}.date-controls{display:flex;gap:6px;margin-top:6px}.date-input{min-width:0;flex:1;border:1px solid #aebfb4;background:white;border-radius:6px;min-height:44px;height:auto;padding:10px 12px;font-size:16px;line-height:1.5}.date-input :deep(.uni-input-input){min-height:1.5em;height:auto;line-height:1.5}.date-open{padding:10px;border:1px solid #aebfb4;border-radius:6px;margin:0;font-size:12px;min-height:44px;line-height:1.5;background:#f7f9f7;color:#205d47;flex-shrink:0}.date-shortcuts{display:flex;gap:8px;margin-top:6px}.date-shortcut{font-size:13px;min-height:44px;line-height:1.5;margin:0;padding:8px 12px;border:1px solid #ccd8d2;background:#f7f9f7;border-radius:6px;color:#205d47}.date-shortcut[disabled]{opacity:.5}.date-clear{font-size:12px;margin:0;min-height:44px;line-height:1.5;padding:10px 0;color:#205d47;background:none;text-align:left}.date-hint{font-size:12px;display:block;color:#607169;margin-top:6px;line-height:1.5}.date-selected{font-size:13px;display:block;color:#205d47;margin-top:4px;line-height:1.5}.date-error{display:block;font-size:12px;color:#a33227;margin-top:6px;line-height:1.5}.date-controls input[aria-invalid=true]{border-color:#a33227}@media(max-width:600px){.date-field{min-width:100%}}
</style>
