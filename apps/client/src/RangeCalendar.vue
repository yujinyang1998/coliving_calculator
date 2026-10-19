<script setup>
import { computed, nextTick, ref } from 'vue';
import CalendarAdapter from './CalendarAdapter.vue';
import { validDate } from './date-options.js';
import { formatCalendarDate, rangeSummary, dateRangeError } from './date-range.js';
import { todayInSingapore } from './singapore-date.js';
const props = defineProps({ start: String, end: String, min: { type: String, default: '1900-01-01' }, max: { type: String, default: '2100-12-31' }, initial: String, initialTarget: { type: String, default: 'start' }, id: { type: String, default: 'date-range' } });
const emit = defineEmits(['update:start', 'update:end', 'complete']);
const startAllowed = computed(() => validDate(props.start) && props.start >= props.min && props.start <= props.max);
const target = ref(props.initialTarget === 'end' && startAllowed.value ? 'end' : 'start'), root = ref(null);
const chosen = computed(() => props[target.value]);
const minimum = computed(() => target.value === 'end' && startAllowed.value ? props.start : props.min);
const initial = computed(() => [chosen.value, props.start, props.initial, todayInSingapore()].find(value => validDate(value) && value >= minimum.value && value <= props.max) || minimum.value);
const summary = computed(() => rangeSummary(props.start, props.end));
const instruction = computed(() => target.value === 'start' ? 'Choose the first day. Both dates are included.' : 'Choose the last day. Both dates are included.');
function choose(values) {
  if (!values[0]) return;
  emit('update:' + target.value, values[0]);
  if (target.value === 'start') {
    target.value = 'end';
    nextTick(() => nextTick(() => (root.value?.$el || root.value)?.querySelector('.p-datepicker-calendar [tabindex="0"]')?.focus()));
  } else emit('complete');
}
</script>
<template>
 <div ref="root" class="range-calendar">
  <div class="range-targets" role="group" aria-label="Choose date to edit">
   <button :id="id+'-start-target'" class="btn" :aria-pressed="target==='start'" @click="target='start'"><span>Start date</span><strong>{{ formatCalendarDate(start)||'Choose start' }}</strong></button>
   <button :id="id+'-end-target'" class="btn" :aria-pressed="target==='end'" :disabled="!startAllowed" @click="target='end'"><span>End date</span><strong>{{ formatCalendarDate(end)||'Choose end' }}</strong></button>
  </div>
  <p class="range-instruction" role="status">{{ instruction }}</p>
  <CalendarAdapter :key="target" :model-value="validDate(chosen)&&chosen>=minimum&&chosen<=max?[chosen]:[]" :min="minimum" :max="max" :initial="initial" :range-start="start" :range-end="end" @update:model-value="choose" />
  <p :id="id+'-summary'" class="range-summary" aria-live="polite">{{ summary || (start&&end?dateRangeError(start,end,{min,max}):start?'Start selected · choose an end date.':'Choose a start and end date.') }}</p>
 </div>
</template>
<style scoped>
.range-targets{display:flex;gap:8px;margin:0 8px 8px}.range-targets .btn{flex:1;min-width:0;display:flex;flex-direction:column;align-items:flex-start;text-align:left;padding:9px 10px;gap:2px}.range-targets .btn[aria-pressed=true]{background:var(--accent-soft);border-color:var(--accent);box-shadow:inset 0 -2px var(--accent)}.range-targets span{font-size:12px;font-weight:400}.range-targets strong{font-size:14px;overflow-wrap:anywhere}.range-instruction,.range-summary{margin:8px 12px;font-size:13px;line-height:1.5;color:var(--muted)}.range-summary{font-weight:600;color:var(--ink)}
</style>
