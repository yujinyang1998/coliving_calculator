<script setup>
import { ref, computed } from 'vue';
import PrimeCalendar from 'primevue/calendar';
import { toLocalDate, fromLocalDate, normalizeDates } from './calendar-selection.js';
import 'primevue/resources/themes/lara-light-green/theme.css';
const props = defineProps({ modelValue: { type: Array, default: () => [] }, multiple: Boolean,
  min: { type: String, default: '1900-01-01' }, max: { type: String, default: '2100-12-31' },
  initial: { type: String, default: '2026-10-01' } });
const emit = defineEmits(['update:modelValue']);
const error = ref('');
const dateModel = computed(() => props.multiple ? props.modelValue.map(toLocalDate)
  : props.modelValue[0] ? toLocalDate(props.modelValue[0]) : null);
function dateChange(value) {
  try {
    const dates = (Array.isArray(value) ? value : value ? [value] : []).filter(Boolean).map(fromLocalDate);
    const clean = normalizeDates(dates, props.min, props.max);
    emit('update:modelValue', props.multiple ? clean : clean.slice(-1));
    error.value = '';
  } catch (e) { error.value = e.message; }
}
</script>
<template>
  <view class="calendar-adapter" data-library="primevue">
    <PrimeCalendar :model-value="dateModel" :selection-mode="multiple ? 'multiple' : 'single'" inline
      :min-date="toLocalDate(min)" :max-date="toLocalDate(max)" :view-date="toLocalDate(initial)"
      @update:model-value="dateChange" />
    <text v-if="error" role="alert">{{ error }}</text>
  </view>
</template>
<style scoped>
.calendar-adapter{max-width:100%;color:#20332f;overflow-x:auto}
.calendar-adapter :deep(.p-datepicker){max-width:100%}
.calendar-adapter :deep(.p-datepicker table td>span){width:44px;height:44px}
</style>
