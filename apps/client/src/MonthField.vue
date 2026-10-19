<script setup>
import { computed, getCurrentInstance, nextTick, ref, watch } from 'vue';
import Calendar from 'primevue/calendar';
import MobileDialog from './MobileDialog.vue';
import { validMonth } from '../../../packages/application/billing-month.js';
import { currentSingaporeMonth } from './singapore-date.js';
import { blocksMonthPickerNavigation } from './date-field-state.js';
import 'primevue/resources/themes/lara-light-green/theme.css';
const props = defineProps({ modelValue: String, id: String, label: { type: String, default: 'Billing month' } });
const emit = defineEmits(['update:modelValue']);
const instanceId = `month-${getCurrentInstance().uid}`;
const baseId = computed(() => props.id || instanceId);
const open = ref(false), error = ref(''), shownYear = ref(''), calendar = ref(null);
const minDate = new Date(1900, 0, 1), maxDate = new Date(2100, 11, 31);
const value = computed(() => validMonth(props.modelValue) ? new Date(Number(props.modelValue.slice(0, 4)), Number(props.modelValue.slice(5)) - 1, 1) : null);
const initial = computed(() => value.value || new Date(currentSingaporeMonth() + '-01T12:00:00'));
const labelValue = computed(() => value.value ? value.value.toLocaleDateString('en-SG', { month: 'long', year: 'numeric' }) : 'Choose a month');
const shownPeriod = computed(() => calendar.value?.currentView === 'year' ? `${shownYear.value - shownYear.value % 10}–${shownYear.value - shownYear.value % 10 + 9}` : shownYear.value);
watch(() => calendar.value?.currentYear, year => { if (Number.isInteger(year)) shownYear.value = year; });
const navigation = computed(() => {
  const year = calendar.value?.currentYear ?? initial.value.getFullYear();
  const displayedStart = calendar.value?.currentView === 'year' ? year - year % 10 : year;
  return { previousButton: { disabled: displayedStart <= 1900 }, nextButton: { disabled: displayedStart >= 2100 } };
});
watch([open, initial], async ([isOpen, date]) => {
  if (!isOpen) return;
  await nextTick();
  if (!open.value || !calendar.value) return;
  // Pinned PrimeVue 3 derives viewDate from selection or device time; it has no
  // initial-view prop. Set display state only, leaving an empty model unselected.
  calendar.value.currentYear = Math.min(2100, Math.max(1900, date.getFullYear()));
  calendar.value.currentMonth = date.getMonth();
  shownYear.value = calendar.value.currentYear;
  await nextTick();
  // The shared dialog registers focus containment on the same update. Move into
  // its selected month on the next frame, retaining its focus trap and return.
  requestAnimationFrame(() => {
    if (!open.value) return;
    const dialog = document.getElementById(baseId.value + '-dialog');
    (dialog?.querySelector('.p-monthpicker-month[data-p-highlight="true"]') || dialog?.querySelector('.p-monthpicker-month[tabindex="0"]'))?.focus({ preventScroll: true });
  });
}, { flush: 'post' });
function change(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) { error.value = 'Choose a valid month.'; return; }
  const month = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  if (!validMonth(month)) { error.value = 'Choose a month between 1900 and 2100.'; return; }
  emit('update:modelValue', month); error.value = ''; open.value = false;
}
function calendarKey(event) {
  const month = event.target.closest?.('.p-monthpicker-month');
  const year = event.target.closest?.('.p-yearpicker-year');
  const cell = month || year;
  if (cell && blocksMonthPickerNavigation({ key: event.key, year: calendar.value?.currentYear,
    index: [...cell.parentElement.children].indexOf(cell), view: month ? 'month' : 'year', shiftKey: event.shiftKey })) {
    event.preventDefault(); event.stopPropagation(); return;
  }
  // PrimeVue 3.53 passes a month metadata object to its keyboard selection
  // handler, which expects an index and produces an invalid Date. Delegate
  // activation to its correct click handler; retain its arrow navigation.
  if (month && ['Enter', ' '].includes(event.key)) {
    event.preventDefault(); event.stopPropagation();
    if (!event.repeat && month.getAttribute('data-p-disabled') !== 'true') month.click();
  }
}
</script>
<template>
  <div :id="id" class="month-field">
    <text class="field-label">{{ label }}</text><button class="month-button" :aria-label="`${label}: ${labelValue}`" :aria-expanded="open" aria-haspopup="dialog" :aria-controls="baseId+'-dialog'" @click="open=true">{{ labelValue }} <span aria-hidden="true">⌄</span></button>
    <MobileDialog :id="baseId+'-dialog'" v-model:open="open" :title="'Choose '+label.toLowerCase()" :close-label="'Close '+label.toLowerCase()+' picker'">
      <div class="month-panel" @keydown.capture="calendarKey"><p class="month-context" aria-live="polite" aria-atomic="true">{{ shownPeriod }} · {{ value?'Selected: '+labelValue:'Choose a month' }}</p><Calendar ref="calendar" :model-value="value" :pt="navigation" view="month" date-format="mm/yy" inline :min-date="minDate" :max-date="maxDate" @update:model-value="change" /><text v-if="error" class="error" role="alert">{{ error }}</text></div>
    </MobileDialog>
  </div>
</template>
<style scoped>
.month-field{display:block;min-width:0;max-width:100%}.field-label{display:block;font-size:13px;font-weight:600;margin-bottom:6px}.month-button{display:flex;align-items:center;justify-content:space-between;gap:20px;min-height:44px;width:100%;padding:9px 12px;border:1px solid var(--border,#ccd8d2);border-radius:8px;background:var(--surface,#fff);color:inherit;font-size:14px;margin:0}.month-button:focus-visible{outline:3px solid #7cbba5;outline-offset:3px}.month-panel{min-width:0}.month-context{font-size:13px;line-height:1.5;margin:0 0 12px;color:#607169}.month-panel :deep(.p-calendar),.month-panel :deep(.p-datepicker){width:100%;max-width:100%;border:0;padding:0}.month-panel :deep(.p-monthpicker-month){min-height:48px;line-height:1.5;white-space:normal}.error{display:block;font-size:13px;line-height:1.5;color:#a33227;margin-top:12px}
</style>
