<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { actor, state, view, owner, selectedMonth, attendanceDrafts, saving, act, getDraft, newId, roomName } from './household-preview-store.js';
import { eligibleDates, selectedDates, presentDates } from './calendar-selection.js';
import { attendanceGroups, matchingAttendanceSelection, reusableAttendance, attendanceSourceSignature, initialAttendanceGroupDraft } from './attendance-tasks.js';
import { editAttendanceRange, attendanceSubmissionStatus, attendanceShortcutSelection } from './attendance-range.js';
import { attendanceRequired } from '../../../packages/application/household-billing.js';
import { retryFields } from './invoice-ui.js';
import CalendarAdapter from './CalendarAdapter.vue';
import RangeCalendar from './RangeCalendar.vue';
import MobileDialog from './MobileDialog.vue';
import MonthField from './MonthField.vue';
import SelectField from './SelectField.vue';
import ActionFeedback from './ActionFeedback.vue';

const props = defineProps({ billId: String, residentId: String });
const page = getDraft('attendance-page', { billId: '', residentId: '', groupKey: '' });
const ownIds = computed(() => view.value.residents.filter(r => r.accountId === actor.value).map(r => r.id));
const people = computed(() => view.value.residents.filter(r => owner.value || ownIds.value.includes(r.id)));
const resident = computed(() => people.value.find(r => r.id === page.residentId) || people.value.find(r => ownIds.value.includes(r.id)) || people.value[0]);
const correcting = computed(() => owner.value && resident.value && !ownIds.value.includes(resident.value.id));
const bills = computed(() => view.value.bills.filter(b => b.billingMonth === selectedMonth.value && b.participantIds.includes(resident.value?.id)));
const eligibleBills = computed(() => bills.value.filter(b => b.attendanceMode === 'manual' || attendanceRequired(b.policy?.method)));
const groups = computed(() => attendanceGroups(view.value.bills, resident.value?.id));
const selectedBill = computed(() => eligibleBills.value.find(b => b.id === page.billId));
const group = computed(() => groups.value.find(g => g.bills.some(b => b.id === selectedBill.value?.id))
  || groups.value.find(g => g.key === page.groupKey)
  || groups.value.find(g => g.pendingIds.length && g.bills.some(b => b.billingMonth === selectedMonth.value))
  || groups.value.find(g => g.bills.some(b => b.billingMonth === selectedMonth.value)) || groups.value.find(g => g.pendingIds.length) || groups.value[0]);
const individual = computed(() => correcting.value || selectedBill.value?.status === 'finalized' || selectedBill.value?.attendanceMode === 'manual');
const bill = computed(() => individual.value ? selectedBill.value || eligibleBills.value.find(b => b.status === 'draft') || eligibleBills.value[0] : group.value?.bills[0]);
const entry = computed(() => bill.value?.attendanceEntries?.[resident.value?.id]);
const individualDraft = computed(() => attendanceDrafts.value[bill.value?.id]?.[resident.value?.id]);
const groupDraft = computed(() => {
  if (!group.value) return null;
  const g = group.value;
  return getDraft(`attendance-group:${g.key}`, () => initialAttendanceGroupDraft(g, view.value.bills, attendanceDrafts.value,
    state.value.revision, newId(), ownIds.value.includes(g.residentId)));
});
const draft = computed(() => individual.value ? individualDraft.value : groupDraft.value);
const dates = computed(() => bill.value ? eligibleDates(bill.value.start, bill.value.end) : []);
const calendarDates = computed(() => selectedDates(draft.value?.presentDates || [], draft.value?.mode || 'present', dates.value));
const selectedBills = computed(() => group.value?.bills.filter(b => groupDraft.value?.billIds.includes(b.id)) || []);
const staleGroup = computed(() => !individual.value && groupDraft.value && groupDraft.value.reviewedRevision !== state.value.revision);
const removedTarget = computed(() => !individual.value && groupDraft.value?.billIds.some(id => !group.value?.bills.some(b => b.id === id)));
const groupError = computed(() => removedTarget.value ? 'A selected bill changed. Review the saved bills before saving again.'
  : staleGroup.value ? 'Saved household details changed. Review your retained selection before saving.'
  : !groupDraft.value?.billIds.length ? 'Choose at least one bill.'
  : groupDraft.value.reuseNeedsChoice ? 'Your saved attendance differs between bills. Choose a saved answer or select your dates.'
  : groupDraft.value.needsReview && !groupDraft.value.reviewed ? 'The retained selections differ. Review the calendar and confirm which dates to use.' : '');
const reuseChoices = computed(() => !individual.value && group.value && ownIds.value.includes(group.value.residentId)
  ? reusableAttendance(view.value.bills, group.value.residentId, group.value.start, group.value.end, groupDraft.value?.billIds || []).choices : []);
const changedReuseSource = computed(() => !individual.value && groupDraft.value?.reuse
  && groupDraft.value.reuse.signature !== attendanceSourceSignature(view.value.bills, resident.value?.id, groupDraft.value.reuse.sourceBillIds));
const records = computed(() => eligibleBills.value.filter(b => b.status === 'finalized' || b.attendanceMode === 'manual' || b.attendanceEntries?.[resident.value?.id]?.status === 'submitted'));
const status = b => b.status === 'finalized' ? 'Locked' : b.attendanceMode === 'manual' ? 'Recorded day count'
  : b.attendanceEntries?.[resident.value?.id]?.status === 'submitted' ? 'Submitted' : b.attendanceEntries?.[resident.value?.id]?.status === 'review' ? 'Needs review' : 'Not submitted';
const title = b => `${b.category.charAt(0).toUpperCase() + b.category.slice(1)} · ${b.billingMonth}`;
const touchedSelections = ref(new Set());
const selectionKey = computed(() => `${resident.value?.id}:${bill.value?.start}:${bill.value?.end}:${individual.value ? bill.value?.id : [...(groupDraft.value?.billIds || [])].sort().join(',')}`);
const selectionEntries = computed(() => individual.value ? [entry.value] : selectedBills.value.map(item => item.attendanceEntries?.[resident.value?.id]));
const submissionStatus = computed(() => bill.value?.status === 'finalized' ? 'Submitted · Locked'
  : bill.value?.attendanceMode === 'manual' ? 'Recorded day count' : attendanceSubmissionStatus(selectionEntries.value));
const explicitSelection = computed(() => touchedSelections.value.has(selectionKey.value) || !!draft.value?.selectionEdited || !!draft.value?.reuse);
const shortcutSelection = computed(() => attendanceShortcutSelection(draft.value?.presentDates || [], dates.value.length, {
  explicit: explicitSelection.value,
  submitted: selectionEntries.value.length > 0 && selectionEntries.value.every(item => item?.status === 'submitted')
}));
const unsavedSelection = computed(() => bill.value?.attendanceMode !== 'manual' && selectionEntries.value.some(item =>
  JSON.stringify([...(item?.presentDates || [])].sort()) !== JSON.stringify([...(draft.value?.presentDates || [])].sort())
  || explicitSelection.value && item?.status !== 'submitted'));
const range = reactive({ open: false, start: '', end: '', action: 'present', homeOtherDays: false });
const rangePreview = computed(() => {
  if (!range.start || !range.end || !bill.value || !draft.value) return null;
  try { return editAttendanceRange(draft.value.presentDates, range.start, range.end, bill.value.start, bill.value.end, range.action, { homeOtherDays: range.homeOtherDays }); }
  catch { return null; }
});
const canApplyRange = computed(() => !!rangePreview.value && (!!rangePreview.value.changedDays || range.action === 'away' && range.homeOtherDays));
watch(selectionKey, () => { range.open = false; });

watch(() => [props.billId, props.residentId], ([id, person]) => {
  if (id) {
    page.billId = id;
    const target = view.value.bills.find(item => item.id === id);
    if (!person && target && !target.participantIds.includes(page.residentId)) {
      page.residentId = target.participantIds.find(value => ownIds.value.includes(value))
        || (owner.value ? target.participantIds[0] : ownIds.value[0]) || '';
    }
  }
  if (person) page.residentId = person;
}, { immediate: true });
watch(() => view.value.bills.find(b => b.id === props.billId)?.billingMonth, month => { if (month) selectedMonth.value = month; }, { immediate: true });
// A completed batch can prepare a later matching task only when that task is
// opened. Reactive updates must never add bills to an active reviewed batch.
function prepareNewTask() {
  const d = groupDraft.value, g = group.value;
  if (individual.value || !d?.completed || !g?.pendingIds.length) return;
  Object.assign(d, initialAttendanceGroupDraft(g, view.value.bills, attendanceDrafts.value,
    state.value.revision, newId(), ownIds.value.includes(g.residentId)));
  d.submissions = {};
}
onMounted(prepareNewTask);
watch(() => [props.billId, props.residentId, page.groupKey, page.residentId], prepareNewTask, { flush: 'post' });
function choosePerson(event) { page.residentId = people.value[Number(event.detail.value)]?.id || ''; page.billId = ''; page.groupKey = ''; }
function chooseGroup(event) { page.groupKey = groups.value[Number(event.detail.value)]?.key || ''; page.billId = ''; }
function chooseBill(event) { page.billId = eligibleBills.value[Number(event.detail.value)]?.id || ''; }
function toggleBill(id, checked) {
  const d = groupDraft.value;
  d.billIds = checked ? [...new Set([...d.billIds, id])] : d.billIds.filter(value => value !== id);
  d.commandId = newId(); d.completed = false;
  const selection = matchingAttendanceSelection(group.value.bills.filter(b => d.billIds.includes(b.id)), resident.value.id, attendanceDrafts.value);
  if (selection.conflicting || selectedBills.value.some(b => JSON.stringify(b.attendanceEntries?.[resident.value.id]?.presentDates || []) !== JSON.stringify(d.presentDates))) {
    d.needsReview = true; d.reviewed = false;
  }
}
function chooseTargets(event) {
  for (const item of group.value.bills) {
    const checked = event.detail.value.includes(item.id);
    if (checked !== groupDraft.value.billIds.includes(item.id)) toggleBill(item.id, checked);
  }
}
function touchSelection() {
  touchedSelections.value.add(selectionKey.value);
  draft.value.selectionEdited = true;
  if (!individual.value) {
    draft.value.completed = false; draft.value.reuseNeedsChoice = false;
    if (draft.value.reuse) draft.value.reuse.edited = true;
  }
}
function useSavedAttendance(source) {
  if (individual.value || !ownIds.value.includes(resident.value?.id)) return;
  const d = groupDraft.value;
  d.presentDates = [...source.presentDates]; d.selectionEdited = false; d.completed = false; d.reuseNeedsChoice = false;
  d.reuse = { sourceBillIds: [...source.sourceBillIds], sourceLabels: [...source.sourceLabels], signature: source.signature, revision: state.value.revision, edited: false };
  d.commandId = newId();
}
function setDates(value) { draft.value.presentDates = presentDates(value, draft.value.mode, dates.value); touchSelection(); }
function quick(mode) {
  if (mode === 'choose') { draft.value.showCalendar = true; return; }
  draft.value.presentDates = mode === 'every' ? [...dates.value] : [];
  touchSelection();
  draft.value.showCalendar = false;
  if (!individual.value) groupDraft.value.reviewed = true;
}
function openRange(action) {
  if (bill.value?.status !== 'draft' || bill.value.attendanceMode === 'manual') return;
  Object.assign(range, { open: true, start: '', end: '', action, homeOtherDays: false });
}
function applyRange() {
  if (!canApplyRange.value || bill.value?.status !== 'draft' || bill.value.attendanceMode === 'manual') return;
  draft.value.presentDates = [...rangePreview.value.presentDates];
  touchSelection();
  draft.value.showCalendar = true;
  range.open = false;
}
function reviewCurrent() {
  const d = groupDraft.value;
  d.billIds = d.billIds.filter(id => group.value.bills.some(b => b.id === id));
  d.reviewedRevision = state.value.revision; d.needsReview = true; d.reviewed = false; d.commandId = newId();
}
async function save() {
  const d = draft.value;
  if (!d || !bill.value) return;
  const savedKey = selectionKey.value;
  if (!individual.value) {
    if (groupError.value) return;
    const ids = [...d.billIds];
    if (await act('submitAttendanceForBills', retryFields(d, 'submitAttendanceForBills', { billIds: ids, residentId: resident.value.id, presentDates: [...d.presentDates] }), d.reviewedRevision)) {
      touchedSelections.value.delete(savedKey);
      d.billIds = []; d.reviewedRevision = state.value.revision; d.commandId = newId(); d.needsReview = false; d.reviewed = false;
      d.completed = true; d.selectionEdited = false; d.reuseNeedsChoice = false; d.reuse = null;
      d.submissions = {};
    }
    return;
  }
  const payload = { billId: bill.value.id, residentId: resident.value.id, reason: d.reason };
  if (bill.value.attendanceMode === 'manual') payload.days = /^\d+$/.test(String(d.days)) ? Number(d.days) : NaN;
  else payload.presentDates = [...d.presentDates];
  if (await act('attendance', retryFields(d, 'attendance', payload), d.revision)) {
    touchedSelections.value.delete(savedKey); d.selectionEdited = false; d.submissions = {};
  }
}
</script>
<template>
 <view class="stack">
  <view class="page-header"><view><text class="eyebrow">TIME AT HOME</text><h1>Attendance</h1><p class="muted">Save once for bills with the same service dates.</p></view><MonthField v-model="selectedMonth" label="Viewing month" /></view>
  <view v-if="owner" class="resident-picker"><label class="field">Resident<SelectField id="attendance-resident" label="Attendance resident" :range="people.map(r=>`${r.name} · ${roomName(r.roomId)}`)" :value="people.findIndex(r=>r.id===resident?.id)" @change="choosePerson" /></label></view>
  <view v-if="!eligibleBills.length&&(correcting||!groups.length)" class="panel empty"><h2>No attendance to submit</h2><p class="muted">Fixed-charge bills do not need attendance. Any bills that need your dates will appear here.</p><navigator class="btn" url="/pages/bills/index">View bills</navigator></view>
  <template v-else>
   <view v-if="correcting" class="panel"><p class="muted small">Owner corrections apply to one resident and one bill at a time, with a recorded reason.</p><label class="field">Bill<SelectField id="attendance-bill" label="Attendance bill" :range="eligibleBills.map(b=>`${title(b)} · ${b.start} → ${b.end}`)" :value="eligibleBills.findIndex(b=>b.id===bill?.id)" @change="chooseBill" /></label></view>
   <view v-else-if="groups.length>1&&!individual" class="field"><text class="field-label">Service period</text><SelectField id="attendance-period" label="Attendance service period" :range="groups.map(g=>`${g.start} → ${g.end} · ${g.pendingIds.length} to submit`)" :value="groups.findIndex(g=>g.key===group?.key)" @change="chooseGroup" /></view>
   <view v-if="bill&&draft" class="panel attendance-editor">
    <view class="section-heading"><view><h2>{{ resident.name }}’s attendance</h2><p class="muted small">{{ bill.start }} to {{ bill.end }} · {{ dates.length }} service days</p></view><view class="attendance-summary"><strong class="day-count">{{ bill.attendanceMode==='manual'?draft.days||0:draft.presentDates.length }}<span> days present</span></strong><text id="attendance-submission-status" class="submission-status" aria-live="polite">{{ submissionStatus }}{{ unsavedSelection?' · Unsaved changes':'' }}</text></view></view>
    <template v-if="!individual">
     <view class="bill-choices"><h3>Apply to these bills</h3><checkbox-group @change="chooseTargets"><label v-for="item in group.bills" :key="item.id" class="bill-choice"><checkbox :id="'attendance-target-'+item.id" :value="item.id" :checked="draft.billIds.includes(item.id)" color="#315b3e" role="checkbox" tabindex="0" :aria-label="'Apply attendance to '+title(item)" :aria-checked="draft.billIds.includes(item.id)" @keydown.space.prevent="toggleBill(item.id,!draft.billIds.includes(item.id))" @keydown.enter.prevent="toggleBill(item.id,!draft.billIds.includes(item.id))" /><view><strong>{{ title(item) }}</strong><text class="muted small">{{ status(item) }}{{ item.attendanceEntries?.[resident.id]?.status==='submitted'?' · Select to replace saved attendance':'' }}</text></view><span v-if="item.attendanceEntries?.[resident.id]?.status==='submitted'" class="small">{{ item.attendanceEntries[resident.id].presentDates.length }} days</span></label></checkbox-group></view>
     <view v-if="selectedBills.some(b=>b.attendanceEntries?.[resident.id]?.status==='review')" class="notice">Service dates changed. In-range selections were retained; review the full period before saving.</view>
     <view v-if="draft.needsReview" class="notice">These bills have different retained selections. The calendar shows your current choice; saving replaces attendance for every selected bill.</view>
     <view v-if="staleGroup||removedTarget" class="notice">{{ groupError }}<button class="btn" @click="reviewCurrent">Review selected bills again</button></view>
     <view v-if="draft.reuse" id="attendance-reuse-source" class="notice small" role="status"><strong>{{ draft.reuse.edited?'Started with':'Using' }} your saved attendance from {{ draft.reuse.sourceLabels.join(', ') }} · {{ draft.presentDates.length }} days.</strong><p>{{ changedReuseSource?'The saved source changed. Your draft dates were kept; review them before saving.':'Review these dates, then Save to submit them for the selected bills.' }}</p><button v-if="reuseChoices.length>1&&!draft.reuseNeedsChoice" class="btn" @click="draft.reuseNeedsChoice=true">Change saved answer</button></view>
     <view v-if="draft.reuseNeedsChoice" id="attendance-reuse-choices" class="notice small"><strong>Your saved attendance differs between bills.</strong><p>Choose a saved answer or select your dates below. Nothing is submitted until Save.</p><button v-for="(source,index) in reuseChoices" :id="'attendance-reuse-choice-'+index" :key="source.signature" class="btn reuse-choice" @click="useSavedAttendance(source)">Use {{ source.sourceLabels.join(', ') }} · {{ source.presentDates.length }} days</button></view>
    </template>
    <view v-if="individual&&draft.reviewMessage" class="notice">{{ draft.reviewMessage }}</view>
    <view v-if="individual&&entry?.status==='review'" class="notice">The service dates changed. Review all dates and submit again.</view>
    <view v-if="bill.status==='finalized'" class="notice">This bill is finalized. Attendance is locked with the statement.</view>
    <template v-if="bill.attendanceMode==='manual'"><p class="muted small">This bill has a recorded day count. No presence dates have been invented.</p><label class="field">Days present<input :id="'attendance-'+bill.id+'-'+resident.id" v-model="draft.days" type="number" inputmode="numeric" :disabled="bill.status==='finalized'" /></label><p class="small muted">Enter 0–{{ dates.length }} days.</p></template>
    <template v-else-if="bill.status==='draft'">
     <view class="quick-select" role="group" aria-label="Attendance shortcuts"><button id="attendance-every-day" class="btn" :aria-pressed="shortcutSelection==='every'" @click="quick('every')">Every day</button><button id="attendance-no-days" class="btn" :aria-pressed="shortcutSelection==='none'" @click="quick('none')">No days</button><button id="attendance-choose-dates" class="btn" :aria-expanded="draft.showCalendar!==false" @click="quick('choose')">Choose dates</button></view>
     <view class="range-shortcuts" role="group" aria-label="Attendance date ranges"><button id="attendance-mark-present" class="btn" aria-haspopup="dialog" @click="openRange('present')">Mark days present</button><button id="attendance-mark-away" class="btn" aria-haspopup="dialog" @click="openRange('away')">Mark time away</button></view>
     <p v-if="submissionStatus==='Not submitted'&&!explicitSelection&&!draft.presentDates.length" class="muted small">No attendance has been submitted. Choose your dates or select No days, then Save.</p>
     <MobileDialog v-model:open="range.open" id="attendance-range-dialog" :title="range.action==='away'?'Mark time away':'Mark days present'" close-label="Close attendance range" calendar>
      <view class="range-help"><p class="muted small">Choose the first and last day. Both are included. You can add another range afterwards.</p><template v-if="range.action==='away'"><checkbox-group @change="range.homeOtherDays=$event.detail.value.includes('home')"><label class="home-other-choice"><checkbox id="attendance-home-other-days" value="home" :checked="range.homeOtherDays" color="#315b3e" role="checkbox" tabindex="0" aria-label="I was home on all other days" :aria-checked="range.homeOtherDays" @keydown.space.prevent="range.homeOtherDays=!range.homeOtherDays" @keydown.enter.prevent="range.homeOtherDays=!range.homeOtherDays" /><span>I was home on all other days</span></label></checkbox-group><p class="muted small">{{ range.homeOtherDays?'Every service day outside this time away will be marked present.':'Only currently selected present days will be removed.' }}</p></template></view>
      <RangeCalendar id="attendance-range" v-model:start="range.start" v-model:end="range.end" :min="bill.start" :max="bill.end" :initial="bill.start" />
      <view class="range-action"><p id="attendance-range-preview" class="small" role="status" aria-live="polite">{{ rangePreview ? range.action==='away'&&range.homeOtherDays?`${rangePreview.rangeDays} days away · ${rangePreview.presentCount} days present after applying.`:`${rangePreview.rangeDays} ${rangePreview.rangeDays===1?'day':'days'} in range · ${rangePreview.changedDays} ${range.action==='away'?'removed from':'added to'} present days · ${rangePreview.presentCount} days present after applying.` : 'Choose a valid first and last day within this service period.' }}</p><p class="muted small">Apply changes this draft. Save attendance to submit.</p><button id="attendance-apply-range" class="btn btn-primary" :disabled="!canApplyRange" @click="applyRange">Apply to attendance</button></view>
     </MobileDialog>
     <template v-if="draft.showCalendar!==false"><view class="mode-switch" role="group" aria-label="Calendar selection mode"><button class="btn" :class="draft.mode==='present'?'active':''" :aria-pressed="draft.mode==='present'" @click="draft.mode='present'">Select present dates</button><button class="btn" :class="draft.mode==='absent'?'active':''" :aria-pressed="draft.mode==='absent'" @click="draft.mode='absent'">Select absent dates</button></view><p class="muted small">{{ draft.mode==='absent'?'Highlighted dates are days away.':'Highlighted dates are days at home.' }} Switching view keeps the same attendance.</p><CalendarAdapter :key="bill.start+bill.end+resident.id" :model-value="calendarDates" multiple :min="bill.start" :max="bill.end" :initial="bill.start" @update:model-value="setDates" /></template>
     <button v-if="!individual&&draft.needsReview" id="attendance-review-selection" class="btn review-choice" :aria-pressed="draft.reviewed" @click="draft.reviewed=!draft.reviewed">{{ draft.reviewed?'✓ ':'' }}I reviewed these dates for the selected bills</button>
    </template>
    <view v-else class="locked-dates"><text v-if="!entry?.presentDates?.length" class="muted">No dates present.</text><span v-for="date in entry?.presentDates||[]" :key="date" class="date-chip">{{ date }}</span></view>
    <template v-if="bill.status==='draft'"><label v-if="correcting" class="field correction-reason">Reason for this correction<input :id="'attendance-reason-'+bill.id+'-'+resident.id" v-model="draft.reason" type="text" maxlength="200" placeholder="Why are you changing this resident’s attendance?" /></label><view class="save-row"><p class="muted small" aria-live="polite">{{ !individual&&groupError?groupError:!individual?`${draft.billIds.length} ${draft.billIds.length===1?'bill':'bills'} selected · Save to submit, including zero days.`:'Save to submit this attendance.' }}</p><button :id="'save-attendance-'+bill.id+'-'+resident.id" class="btn btn-primary" :disabled="saving||(!individual&&!!groupError)||(correcting&&!draft.reason.trim())" @click="save">{{ saving?'Saving…':!individual&&draft.billIds.length>1?`Save for ${draft.billIds.length} bills`:'Save attendance' }}</button></view><ActionFeedback :types="individual?['attendance']:['submitAttendanceForBills']" :scope="individual?{billId:bill.id,residentId:resident.id}:{residentId:resident.id}" /></template>
    <navigator class="text-link" :url="'/pages/bill-detail/index?billId='+encodeURIComponent(bill.id)">View bill & shares →</navigator>
   </view>
   <view v-else class="panel empty"><h2>You’re up to date</h2><p class="muted">Your saved attendance is available below.</p></view>
   <details v-if="records.length" class="panel attendance-records"><summary>Saved and locked attendance · {{ records.length }}</summary><view v-for="item in records" :key="item.id" class="saved-record"><view><strong>{{ title(item) }}</strong><text class="muted small">{{ item.start }} to {{ item.end }} · {{ status(item) }} · {{ item.attendanceMode==='manual'?item.attendance[resident.id]:item.attendanceEntries?.[resident.id]?.presentDates?.length||0 }} days</text></view><button class="btn" @click="page.billId=item.id">{{ item.status==='finalized'?'View':'Review' }}</button></view></details>
  </template>
 </view>
</template>
<style scoped>
.home-other-choice{display:flex;align-items:center;gap:10px;min-height:48px;font-size:13px;line-height:1.5;cursor:pointer}.home-other-choice checkbox{flex-shrink:0}.reuse-choice{max-width:100%;white-space:normal;text-align:left;line-height:1.5}.notice p{margin:6px 0}
.attendance-summary{display:flex;flex-direction:column;gap:4px;align-items:flex-end;max-width:100%}.submission-status{display:block;font-size:12px;line-height:1.5;color:#4b6257;text-align:right;white-space:normal}.range-shortcuts{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}.range-shortcuts .btn{flex:1;min-width:130px;font-size:13px}.range-help,.range-action{padding:0 12px}.range-help p{margin-top:0}.range-help .notice{margin-bottom:12px}.range-action{border-top:1px solid #d8e1dc;margin-top:12px;padding-top:8px;padding-bottom:6px}.range-action .btn{width:100%;min-height:48px}.range-action p{line-height:1.6}.range-action #attendance-range-preview{font-weight:600}
.page-header :deep(.month-field){min-width:215px}.resident-picker{max-width:440px}.field-label{font-size:13px;font-weight:600;display:block;margin-bottom:8px}.attendance-editor{max-width:830px}.section-heading{display:flex;align-items:start;justify-content:space-between;gap:16px}.section-heading h2{margin:0}.small{font-size:12px;line-height:1.6}.day-count{color:#285b3b;white-space:nowrap;font-size:24px}.day-count span{font-size:12px;font-weight:400}.bill-choices{margin:18px 0;padding:16px 0;border-block:1px solid #e5eadf}.bill-choices h3{font-size:14px;margin:0 0 8px}.bill-choice,.review-choice{display:flex;align-items:center;gap:12px;min-height:48px;font-size:13px;cursor:pointer}.bill-choice>view{flex:1;min-width:0}.bill-choice text{display:block}.bill-choice input,.review-choice input{width:20px;height:20px;flex:0 0 20px;accent-color:#2c6145}.review-choice{margin-top:14px}.mode-switch{display:flex;gap:6px;background:#f3f6ef;border-radius:10px;padding:5px;margin:12px 0}.mode-switch .btn{flex:1;min-width:0;font-size:12px;background:transparent;border-color:transparent;padding:8px 5px}.mode-switch .active{background:#fff;box-shadow:0 1px 4px #20302018;border-color:#d5dfcf;color:#285c3a}.quick-select{display:flex;gap:8px;flex-wrap:wrap;margin:18px 0 12px}.quick-select .btn{font-size:12px;flex:1}.quick-select .btn[aria-pressed=true]{background:#e8f1e8;border-color:#729a7d}.save-row{border-top:1px solid #e5eadf;margin-top:18px;padding-top:16px;display:flex;justify-content:space-between;align-items:center;gap:16px}.save-row .btn{flex-shrink:0}.text-link{min-height:44px;display:flex;align-items:center;color:#275941;font-weight:600;font-size:13px;margin-top:12px}.correction-reason{margin-top:20px}.locked-dates{display:flex;gap:6px;flex-wrap:wrap;margin-top:20px}.date-chip{font-size:12px;background:#edf3e8;padding:8px;border-radius:6px}.attendance-records>summary{min-height:44px;font-weight:600;cursor:pointer}.saved-record{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-top:1px solid #e5eadf;font-size:13px}.saved-record text{display:block}.saved-record .btn{flex-shrink:0}.attendance-editor :deep(.p-datepicker){width:100%;border:0;padding:0}.attendance-editor :deep(.p-datepicker table td){padding:3px}.attendance-editor :deep(.p-datepicker table td>span){width:44px;height:44px}.attendance-editor :deep(.p-datepicker-calendar){font-size:13px}.notice .btn{display:block;margin-top:10px}
@media(max-width:540px){.page-header :deep(.month-field){width:100%}.save-row{align-items:stretch;flex-direction:column;gap:10px}.save-row p{margin:0}.section-heading{flex-wrap:wrap;gap:6px}.attendance-editor :deep(.p-datepicker table td){padding:0}.attendance-editor{padding:16px!important}.mode-switch .btn{font-size:11px}.mode-switch{gap:0}.quick-select{gap:5px}.quick-select .btn{padding:8px 6px}.bill-choice{align-items:start;padding:8px 0}.bill-choice input{margin-top:3px}.day-count{font-size:22px}.saved-record{align-items:start}.saved-record .btn{font-size:12px}}
@media(max-width:360px){.attendance-editor{margin-left:-12px;margin-right:-12px}.attendance-editor :deep(.calendar-adapter),.attendance-editor :deep(.p-datepicker){overflow:visible}.attendance-editor :deep(.p-datepicker-calendar){width:308px;max-width:none;position:relative;left:50%;transform:translateX(-50%)}}
</style>
