<script setup>
import { computed, nextTick, watch, onUnmounted } from 'vue';
import DateField from './DateField.vue';
import { dateRangeError } from './date-range.js';
import { focusField } from './invoice-ui.js';
import { categoryName, reviewed, saveImported, syncImportedField } from './imported-ui.js';

const props = defineProps({ period: Object, bill: Object, person: Object, revision: Number, saving: Boolean,
  getDraft: { type: Function, required: true }, clearDraft: { type: Function, required: true }, runCommand: { type: Function, required: true } });
const countMode = computed(() => Boolean(props.person));
const key = computed(() => `imported-${countMode.value ? 'count' : 'charge'}:${props.period.id}:${props.person?.id || props.bill.category}`);
const draft = computed(() => props.getDraft(key.value, () => ({ open: false, edited: false, reviewedRevision: props.revision,
  amount: String(props.bill?.amount ?? ''), multiplier: String(props.bill?.multiplier ?? ''),
  start: props.bill?.providerPeriod?.start || '', end: props.bill?.providerPeriod?.end || '',
  days: String(props.person?.days ?? ''), reason: '', error: '', errors: {} })));
const emit = defineEmits(['editing']);
watch(() => [key.value, draft.value.open], ([id, open], previous) => { if (previous?.[0] && previous[0] !== id) emit('editing', { id: previous[0], open: false }); emit('editing', { id, open }); }, { immediate: true });
onUnmounted(() => emit('editing', { id: key.value, open: false }));
const prefix = computed(() => 'imported-edit-' + (props.person?.id || props.bill?.category));
const stale = computed(() => draft.value.reviewedRevision !== props.revision);
function open() {
  if (!draft.value.edited && !draft.value.reason) {
    Object.assign(draft.value, { amount: String(props.bill?.amount ?? ''), multiplier: String(props.bill?.multiplier ?? ''),
      start: props.bill?.providerPeriod?.start || '', end: props.bill?.providerPeriod?.end || '', days: String(props.person?.days ?? '') });
    reviewed(draft.value, props.revision);
  }
  draft.value.open = true; nextTick(() => focusField(prefix.value + (countMode.value ? '-days' : '-amount')));
}
function review() { reviewed(draft.value, props.revision); }
async function save() {
  const form = draft.value; form.errors = {}; form.error = '';
  if (countMode.value) {
    if (!/^\d+$/.test(form.days) || Number(form.days) > props.period.periodDays) form.errors.days = `Enter a whole number from 0 to ${props.period.periodDays}.`;
  } else {
    if (!/^-?\d+(\.\d+)?$/.test(form.amount) || !Number.isFinite(Number(form.amount))) form.errors.amount = 'Enter a valid recorded amount. Credits can be negative.';
    if (!/^\d+(\.\d+)?$/.test(form.multiplier) || !Number.isFinite(Number(form.multiplier)) || Number(form.multiplier) <= 0) form.errors.multiplier = 'Enter a multiplier greater than zero.';
    if (form.start || form.end) { const message = dateRangeError(form.start, form.end); if (message) form.errors.start = message; }
  }
  if (!form.reason.trim()) form.errors.reason = 'Explain this correction so its history can be retained.';
  if (Object.keys(form.errors).length) { nextTick(() => focusField(prefix.value + '-' + Object.keys(form.errors)[0])); return; }
  if (stale.value) return;
  const fields = countMode.value ? { periodId: props.period.id, counts: { [props.person.id]: Number(form.days) }, reason: form.reason.trim() }
    : { periodId: props.period.id, category: props.bill.category, patch: { amount: form.amount, multiplier: form.multiplier,
      providerPeriod: form.start && form.end ? { start: form.start, end: form.end } : null }, reason: form.reason.trim() };
  await saveImported(props, form, countMode.value ? 'correctImportedAttendance' : 'updateImportedCharge', fields, () => props.clearDraft(key.value));
}
</script>

<template>
 <view class="imported-record-editor">
  <button v-if="!draft.open" :id="prefix+'-open'" class="btn" :disabled="countMode?period.attendanceLocked:bill.locked" @click="open">{{ countMode?'Correct recorded days':'Edit charge' }}</button>
  <view v-else class="record-editor">
   <view class="editor-heading"><h3>{{ countMode?'Correct '+person.name+'’s days':'Edit '+categoryName(bill.category) }}</h3><button class="btn" @click="draft.open=false">Close</button></view>
   <p class="muted small">{{ countMode?'This updates a recorded day count, not individual attendance dates.':'Changes recalculate this statement’s draft allocations. Original workbook values stay available below.' }}</p>
   <view v-if="countMode" class="field"><label :for="prefix+'-days'">Recorded days</label><input :id="prefix+'-days'" v-model="draft.days" @blur="syncImportedField(draft,draft,'days',$event,prefix+'-days')" @input="draft.edited=true" type="text" inputmode="numeric" :aria-invalid="!!draft.errors.days" /><p v-if="draft.errors.days" class="error" role="alert">{{ draft.errors.days }}</p></view>
   <template v-else>
    <view class="editor-grid"><label class="field">Recorded amount (SGD)<input :id="prefix+'-amount'" v-model="draft.amount" @blur="syncImportedField(draft,draft,'amount',$event,prefix+'-amount')" @input="draft.edited=true" type="text" inputmode="decimal" :aria-invalid="!!draft.errors.amount" /><p v-if="draft.errors.amount" class="error" role="alert">{{ draft.errors.amount }}</p></label><label class="field">Multiplier<input :id="prefix+'-multiplier'" v-model="draft.multiplier" @blur="syncImportedField(draft,draft,'multiplier',$event,prefix+'-multiplier')" @input="draft.edited=true" type="text" inputmode="decimal" :aria-invalid="!!draft.errors.multiplier" /><p v-if="draft.errors.multiplier" class="error" role="alert">{{ draft.errors.multiplier }}</p></label></view>
    <details class="provider-dates"><summary>Provider service dates{{ draft.start?' · '+draft.start+' – '+draft.end:' · not recorded' }}</summary><p class="muted small">Enter dates supported by the provider bill. The statement dates are separate.</p><view class="editor-grid"><DateField :id="prefix+'-start'" v-model="draft.start" @update:model-value="draft.edited=true" label="Service start" optional empty-label="Not recorded" clear-label="Clear date" :error="draft.errors.start||''" /><DateField :id="prefix+'-end'" v-model="draft.end" @update:model-value="draft.edited=true" label="Service end" optional empty-label="Not recorded" clear-label="Clear date" /></view><button class="btn" @click="draft.edited=true;draft.start='';draft.end=''">Clear provider dates</button></details>
   </template>
   <label class="field">Reason for correction<textarea :id="prefix+'-reason'" v-model="draft.reason" @blur="syncImportedField(draft,draft,'reason',$event,prefix+'-reason')" @input="draft.edited=true" maxlength="200" :aria-invalid="!!draft.errors.reason" placeholder="What changed and why?" /></label><p v-if="draft.errors.reason" class="error" role="alert">{{ draft.errors.reason }}</p>
   <view v-if="stale" class="notice"><p>Saved records changed. Check your retained entries against the current record before continuing.</p><p class="small">{{ countMode?'Current recorded days: '+person.days:'Current amount: '+bill.amount+' × '+bill.multiplier }}</p><button :id="prefix+'-review'" class="btn" @click="review">I reviewed the current record</button></view>
   <button class="btn discard-draft" :disabled="saving" @click="clearDraft(key)">Discard changes</button><p v-if="draft.error" class="error" role="alert">{{ draft.error }}</p><button :id="prefix+'-save'" class="btn btn-primary" :disabled="saving||stale||(countMode?period.attendanceLocked:bill.locked)" @click="save">{{ saving?'Saving…':'Save correction' }}</button>
  </view>
 </view>
</template>

<style scoped>
.record-editor{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:18px;margin-top:12px}.editor-heading{display:flex;justify-content:space-between;gap:12px;align-items:center}.editor-heading h3{font-size:17px;margin:0}.editor-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.field{margin-top:14px}.field textarea{box-sizing:border-box;width:100%;min-height:90px;padding:12px;border:1px solid var(--border);border-radius:7px;font:inherit;font-size:16px}.provider-dates{margin-block:16px}.record-editor>.btn{margin-top:12px}.small{font-size:13px;line-height:1.5}.error{margin:6px 0}.notice{margin-top:12px}.notice p{margin-top:0}.imported-record-editor{min-width:0}button{min-height:44px}@media(max-width:640px){.editor-grid{grid-template-columns:1fr;gap:0}.record-editor{padding:14px}.record-editor>.btn{width:100%}.editor-heading{align-items:start}}
</style>
