<script setup>
import { ref, computed, onMounted, watch, nextTick, inject } from 'vue';
import PrimeCalendar from 'primevue/calendar';
import { toLocalDate, fromLocalDate, normalizeDates } from './calendar-selection.js';
import { validDate } from './date-options.js';
import { rangePosition, formatCalendarDate } from './date-range.js';
import 'primevue/resources/themes/lara-light-green/theme.css';
const props = defineProps({ modelValue: { type: Array, default: () => [] }, multiple: Boolean,
  min: { type: String, default: '1900-01-01' }, max: { type: String, default: '2100-12-31' },
  initial: { type: String, default: '2026-10-01' }, rangeStart: String, rangeEnd: String });
const emit = defineEmits(['update:modelValue']);
const billingReadOnly = inject('billingReadOnly', ref(false));
const error = ref('');
const calendar = ref(null), visibleMonth = ref('');
const minimumDate = computed(() => toLocalDate(props.min));
const maximumDate = computed(() => toLocalDate(props.max));
const dateModel = computed(() => props.multiple ? props.modelValue.map(toLocalDate)
  : props.modelValue[0] ? toLocalDate(props.modelValue[0]) : null);
function dateChange(value) {
  if (billingReadOnly.value) return;
  try {
    const dates = (Array.isArray(value) ? value : value ? [value] : []).filter(Boolean).map(fromLocalDate);
    const clean = normalizeDates(dates, props.min, props.max);
    emit('update:modelValue', props.multiple ? clean : clean.slice(-1));
    error.value = '';
  } catch (e) { error.value = e.message; }
}
const isoDate = date => `${date.year}-${String(date.month+1).padStart(2,'0')}-${String(date.day).padStart(2,'0')}`;
const position = date => rangePosition(isoDate(date), props.rangeStart, props.rangeEnd);
const dayLabel = date => formatCalendarDate(isoDate(date)) + ({ start: ', start date', end: ', end date', single: ', start and end date', middle: ', in selected range' }[position(date)] || '');
const passThrough = computed(() => ({
  day: ({ context }) => ({ 'data-date': isoDate(context.date), 'data-range': position(context.date), 'aria-label': dayLabel(context.date) }),
  dayLabel: ({ context }) => ({ 'aria-label': dayLabel(context.date), ...(props.rangeStart ? { 'aria-selected': position(context.date) !== 'outside' } : {}) })
}));
function placeInitialMonth() {
  if (!calendar.value || !validDate(props.initial)) return;
  const value = [props.min, props.initial, props.max].sort()[1];
  // Pinned PrimeVue 3 has no initial-view prop; viewDate is computed from
  // selection/today. Change only its display state, never the selected dates.
  calendar.value.currentMonth = Number(value.slice(5,7)) - 1;
  calendar.value.currentYear = Number(value.slice(0,4));
}
onMounted(placeInitialMonth);
watch(() => [props.initial, props.min, props.max], () => nextTick(placeInitialMonth));
watch(() => [calendar.value?.currentYear, calendar.value?.currentMonth], ([year, month]) => {
  if (Number.isInteger(year) && Number.isInteger(month)) visibleMonth.value = new Intl.DateTimeFormat('en-SG', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month, 1)));
});
</script>
<template>
  <view class="calendar-adapter" data-library="primevue" :inert="billingReadOnly ? true : undefined">
    <span class="calendar-announcement" role="status" aria-live="polite">{{ visibleMonth }}</span>
    <PrimeCalendar ref="calendar" :model-value="dateModel" :selection-mode="multiple ? 'multiple' : 'single'" inline :pt="passThrough"
      :min-date="minimumDate" :max-date="maximumDate"
      @update:model-value="dateChange" />
    <text v-if="error" role="alert">{{ error }}</text>
  </view>
</template>
<style scoped>
.calendar-adapter{max-width:100%;color:#20332f;overflow-x:auto}
.calendar-adapter :deep(.p-datepicker){max-width:100%}
.calendar-adapter :deep(.p-datepicker table td>span){width:44px;height:44px}
.calendar-announcement{position:absolute;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.calendar-adapter :deep(td[data-range="middle"]){background:#e4efe8}
.calendar-adapter :deep(td[data-range="start"]){background:linear-gradient(to right,transparent 50%,#e4efe8 50%)}
.calendar-adapter :deep(td[data-range="end"]){background:linear-gradient(to left,transparent 50%,#e4efe8 50%)}
.calendar-adapter :deep(td[data-range="start"]>span),.calendar-adapter :deep(td[data-range="end"]>span),.calendar-adapter :deep(td[data-range="single"]>span){background:#205d47;color:#fff;border:2px solid #205d47}
.calendar-adapter :deep(td[data-range="middle"]>span){background:transparent;color:#20332f;border-radius:0}
.calendar-adapter :deep(td>span:focus-visible){outline:3px solid #5d9279;outline-offset:-3px}
</style>
