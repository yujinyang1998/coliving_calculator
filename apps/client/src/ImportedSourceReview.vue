<script setup>
import { computed, nextTick } from 'vue';
import { categoryName, importedCategories, reviewed, saveImported, syncImportedField } from './imported-ui.js';
import { focusField } from './invoice-ui.js';
const props = defineProps({ period: Object, revision: Number, saving: Boolean, getDraft: Function, clearDraft: Function, runCommand: Function });
const source = computed(() => props.period.sourceUpdate);
const sourceFingerprint = computed(() => source.value?.fingerprint || props.period.sourceFingerprint);
const key = computed(() => 'imported-source-review:'+props.period.id);
const form = computed(() => props.getDraft(key.value, () => ({ choice: '', reason: '', reviewedRevision: props.revision, sourceFingerprint: sourceFingerprint.value, error: '' })));
const stale = computed(() => form.value.reviewedRevision !== props.revision || form.value.sourceFingerprint !== sourceFingerprint.value);
const currentCharge = category => props.period.bills.find(bill => bill.category===category);
const currentPerson = id => props.period.roster.find(person => person.id===id);
const providerDates = bill => bill?.providerPeriod ? `${bill.providerPeriod.start} – ${bill.providerPeriod.end}` : 'Not recorded';
function review() { reviewed(form.value, props.revision); form.value.sourceFingerprint=sourceFingerprint.value; }
async function save() {
  form.value.error='';
  if (!['keep','replace'].includes(form.value.choice)) { form.value.error='Choose whether to keep your local edits or use the updated source values.'; nextTick(() => focusField('imported-source-choice')); return; }
  if (!form.value.reason.trim()) { form.value.error='Explain this source update for the correction history.'; nextTick(() => focusField('imported-source-reason')); return; }
  if (stale.value || !props.period.canAcceptSource) return;
  await saveImported(props, form.value, 'acceptImportedSourceUpdate', { periodId: props.period.id, keepEdits: form.value.choice==='keep', reason: form.value.reason.trim() }, () => props.clearDraft(key.value));
}
async function keepSaved() {
  form.value.error='';
  if (!form.value.reason.trim()) { form.value.error='Explain why the saved household version should be retained.'; nextTick(() => focusField('imported-source-reason')); return; }
  if (stale.value) return;
  await saveImported(props, form.value, 'dismissImportedSourceUpdate', { periodId: props.period.id, reason: form.value.reason.trim() }, () => props.clearDraft(key.value));
}
</script>
<template>
 <details v-if="source||period.sourceMissing" id="imported-source-review" class="panel source-review">
  <summary>{{ source?'Review updated workbook values':'Review statement missing from workbook' }}</summary>
  <p v-if="period.sourceMissing" id="imported-source-missing" class="notice">This saved statement is absent from the latest workbook source. Its charges, attendance, payments and history have been retained. Give a reason to keep the saved version and continue reviewing its draft invoices.</p>
  <template v-if="source"><p class="muted small">Your saved records have not been overwritten. Compare them with the refreshed source before accepting a change.</p>
  <p><strong>Updated statement:</strong> {{ source.periodLabel }}</p>
  <view class="source-head" aria-hidden="true"><span>Charge</span><span>Currently saved</span><span>Updated source</span></view>
  <view v-for="category in importedCategories" :key="category" class="source-row"><strong>{{ categoryName(category) }}</strong><span><span class="mobile-label">Currently saved</span>{{ currentCharge(category)?.amount }} × {{ currentCharge(category)?.multiplier }}<small>{{ providerDates(currentCharge(category)) }}</small></span><span><span class="mobile-label">Updated source</span>{{ source.bills[category]?.amount }} × {{ source.bills[category]?.multiplier }}<small>{{ providerDates(source.bills[category]) }}</small></span></view>
  <h3>Recorded attendance and rooms</h3><view v-for="person in source.roster" :key="person.id" class="source-row"><strong>{{ person.name }}<small>{{ person.roomName }}</small></strong><span>{{ currentPerson(person.id)?.days ?? 'Not in saved roster' }}<small>Saved days</small></span><span>{{ source.counts[person.id] }}<small>Updated days</small></span></view><p v-if="!source.canKeepEdits" class="notice">The roster changed. Local edits cannot be merged into this different roster; review the replacement as a whole.</p>
  </template>
  <p v-if="!period.canAcceptSource" class="notice">A finalized invoice locks this period’s source. You can keep the saved household version with a reason; the source observation and your decision remain in its audit history.</p>
  <template v-if="source&&period.canAcceptSource"><label class="field">How should an accepted update be applied?<select id="imported-source-choice" v-model="form.choice"><option value="">Choose after reviewing the differences</option><option v-if="source.canKeepEdits" value="keep">Accept updated source and keep my local edits</option><option value="replace">Use updated source values instead of local edits</option></select></label><p class="small muted">Invoices need review again after accepting an update. Replacing local edits also replaces draft invoice grouping and room-share choices with source proposals.</p></template>
  <label class="field">Reason for your source decision<textarea id="imported-source-reason" v-model="form.reason" @blur="syncImportedField(form,form,'reason',$event,'imported-source-reason')" maxlength="200" /></label>
  <view v-if="stale" class="notice"><p>The saved record or proposed source changed. Review the comparison again; your choice and reason are retained.</p><button id="imported-source-refresh-review" class="btn" @click="review">I reviewed the updated comparison</button></view><p v-if="form.error" class="error" role="alert">{{ form.error }}</p>
  <view class="source-actions"><button v-if="source&&period.canAcceptSource" id="imported-source-save" class="btn btn-primary" :disabled="saving||stale" @click="save">{{ saving?'Saving…':'Accept reviewed source update' }}</button><button id="imported-source-keep" class="btn" :disabled="saving||stale" @click="keepSaved">Keep saved household version</button></view><p class="small muted">Keeping the saved version leaves its amounts, attendance, invoice reviews and locked snapshots unchanged.</p>
 </details>
</template>
<style scoped>
.source-actions{display:flex;flex-wrap:wrap;gap:12px;margin-top:16px}

.source-review{min-width:0}.source-review>summary{font-weight:600}.source-head,.source-row{display:grid;grid-template-columns:1fr 1fr 1fr;gap:18px;font-size:13px;line-height:1.6;padding:14px 0}.source-head{color:var(--muted)}.source-row{border-top:1px solid var(--border)}.source-row>*{min-width:0;overflow-wrap:anywhere}.source-row small{display:block;color:var(--muted);font-size:12px;margin-top:4px}.mobile-label{display:none}.small{font-size:13px;line-height:1.6}.field{margin-block:18px}.field select{width:100%;min-width:0;white-space:normal}.field textarea{box-sizing:border-box;width:100%;min-height:90px;border:1px solid var(--border);border-radius:7px;padding:12px;font:inherit;font-size:16px}.notice{line-height:1.6}button{min-height:44px;white-space:normal}@media(max-width:640px){.source-head{display:none}.source-row{grid-template-columns:1fr 1fr;gap:10px}.source-row>strong{grid-column:1/-1}.mobile-label{display:block;color:var(--muted);font-size:12px}.source-review>.btn{width:100%}}
</style>
