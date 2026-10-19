<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import MonthField from './MonthField.vue';
import DateField from './DateField.vue';
import SelectField from './SelectField.vue';
import ServicePeriodField from './ServicePeriodField.vue';
import ActionFeedback from './ActionFeedback.vue';
import ParticipantChoices from './ParticipantChoices.vue';
import MobileDialog from './MobileDialog.vue';
import { categories, invoiceEntryFingerprint } from '../../../packages/application/household.js';
import { amountCents } from '../../../packages/calculation/manual-billing.js';
import { validMonth } from '../../../packages/application/billing-month.js';
import { dateRangeError, rangeSummary } from './date-range.js';
import { shiftMonth } from '../../../packages/application/billing-month.js';
import { freshInvoiceDraft, freshCharge, servicePeriodSuggestions, fillServicePeriod, refreshServiceAutofill, periodFingerprint, buildRepeatedInvoice, applyRepeatedPeriods } from './invoice-entry.js';
import { dateFieldError } from './date-field-state.js';
import { currentFormInputValue } from './form-input.js';
import { categoryLabel, todayInSingapore, localId, retryFields, focusField } from './invoice-ui.js';
import { actor, view, owner, selectedMonth, saving, getDraft, clearDraft, isDraftEdited, act, displayName, roomName, money } from './household-preview-store.js';
const props=defineProps({repeatInvoiceId:String});
const initialRow=()=>freshCharge(localId);
const form=getDraft('invoice-composer',()=>freshInvoiceDraft({view:view.value,month:selectedMonth.value,makeId:localId,today:todayInSingapore()}));
function normalizeEntry(){form.presetId ||= localId('preset');for(const row of form.rows){row.presetRowId ||= localId('row');row.fixedAmount ??= false;}}
watch(()=>form.rows,normalizeEntry,{immediate:true});
refreshServiceAutofill(form,view.value.bills);
const errors=ref({});
const repeatChoice=ref(false), repeatError=ref(''), handledRepeat=ref('');
const periods=computed(()=>servicePeriodSuggestions(view.value.bills,form.billingMonth));
const periodStale=computed(()=>[...(form.rows.some(row=>row.useShared)?[form.periodReuse]:[]),...form.rows.filter(row=>!row.useShared).map(row=>row.periodReuse)].some(source=>source?.billIds?.length&&periodFingerprint(view.value.bills,source.billIds)!==source.signature));
const repeatStale=computed(()=>{if(!form.repeat)return false;try{return invoiceEntryFingerprint(view.value,form.repeat.sourceInvoiceId)!==form.repeat.sourceFingerprint;}catch{return true;}});
const stale=computed(()=>periodStale.value||repeatStale.value||!!form.recoveryStale);
const nextPeriods=computed(()=>form.repeat&&form.billingMonth===shiftMonth(form.repeat.sourceMonth,1)?form.repeat.suggestedPeriods:[]);
const canSuggestPeriods=computed(()=>nextPeriods.value.length&&form.rows.some(row=>{const details=row.useShared?form:row.details;return !details.start&&!details.end;}));
const periodNames=period=>period.categories.map(categoryLabel).join(', ');
const selectedNames=row=>detailFor(row).participantIds.map(id=>displayName(id)).join(', ')||'No residents selected';
const reuseLabel=computed(()=>form.periodReuse?.kind==='saved'?'Using '+rangeSummary(form.start,form.end)+" from this month’s bills":form.periodReuse?.kind==='suggested'?'Using the next monthly period you selected':'');
watch(()=>form.billingMonth,()=>refreshServiceAutofill(form,view.value.bills));
function manualPeriod(){form.periodReuse={kind:'manual'};delete errors.value['invoice-period'];}
function manualRowPeriod(row){row.periodReuse={kind:'manual'};delete errors.value[row.id+'-period'];}
function usePeriod(period){fillServicePeriod(form,period,view.value.bills);delete errors.value['invoice-period'];}
function startRepeat(){
 try{const next=buildRepeatedInvoice({view:view.value,invoiceId:props.repeatInvoiceId,makeId:localId,today:todayInSingapore(),fingerprint:invoiceEntryFingerprint(view.value,props.repeatInvoiceId)});Object.keys(form).forEach(key=>delete form[key]);Object.assign(form,next);errors.value={};repeatChoice.value=false;repeatError.value='';nextTick(()=>focusField('charge-amount-'+(form.rows.find(row=>!row.fixedAmount)||form.rows[0]).id));}
 catch(error){repeatError.value=error.message;repeatChoice.value=false;}
}
function continueDraft(){repeatChoice.value=false;handledRepeat.value=props.repeatInvoiceId;}
watch(()=>props.repeatInvoiceId,id=>{if(!id||id===handledRepeat.value||!owner.value)return;handledRepeat.value=id;if(isDraftEdited('invoice-composer'))repeatChoice.value=true;else startRepeat();},{immediate:true});
function reviewReuse(){
 if(form.repeat){try{form.repeat.sourceFingerprint=invoiceEntryFingerprint(view.value,form.repeat.sourceInvoiceId);}catch(error){repeatError.value=error.message;return;}}
 if(form.periodReuse?.billIds?.length)form.periodReuse={kind:'manual'};
 for(const row of form.rows)if(row.periodReuse?.billIds?.length)row.periodReuse={kind:'manual'};
 form.revision=view.value.revision;delete form.recoveryStale;
 delete errors.value['reuse-review'];
}
function reviewRoster(){form.repeat.rosterReviewed=true;delete errors.value['repeat-roster'];}
function useSuggestedPeriods(){applyRepeatedPeriods(form);delete errors.value['invoice-period'];for(const row of form.rows)delete errors.value[row.id+'-period'];}
function usePreviousAmount(row){row.amount=row.previousAmount;delete errors.value['charge-amount-'+row.id];}
const rosterSummary=computed(()=>form.participantIds.length===view.value.residents.length?'Everyone in the household':form.participantIds.map(id=>view.value.residents.find(p=>p.id===id)?.name||id).join(', ')||'Choose participants');
const detailFor=row=>row.useShared?form:row.details;
const rowTotal=row=>{try{return amountCents(row.amount,detailFor(row).taxBasis);}catch{return null;}};
const total=computed(()=>form.rows.every(row=>rowTotal(row)!==null)?form.rows.reduce((sum,row)=>sum+rowTotal(row),0):null);
function openDetails(row){form.defaultsOpen=false;for(const item of form.rows)item.detailsOpen=item.id===row.id;}
function openDefaults(){for(const row of form.rows)row.detailsOpen=false;form.defaultsOpen=true;}
function changeShared(row){row.useShared=!row.useShared;if(!row.useShared&&!row.details)row.details={start:form.start,end:form.end,taxBasis:form.taxBasis,participantIds:[...form.participantIds]};}
function addRow(){const row=initialRow();row.category=categories.find(category=>!form.rows.some(item=>item.category===category))||'electricity';form.rows.push(row);nextTick(()=>focusField('charge-category-'+row.id));}
function removeRow(id){if(form.rows.length>1)form.rows=form.rows.filter(row=>row.id!==id);}
function validate(){
  const next={};
  if(stale.value){next['reuse-review']='Saved source details changed. Review the retained draft before saving.';}
  if(form.repeat&&!form.repeat.rosterReviewed)next['repeat-roster']='Review who shares the repeated charges before saving.';
  const sharedUsed=form.rows.some(row=>row.useShared);
  function detailsError(target,prefix){const message=dateRangeError(target.start,target.end);if(message)next[prefix+'-period']=message;if(!target.participantIds.length)next[prefix+'-participants']='Choose at least one resident.';}
  for(const row of form.rows){if(!categories.includes(row.category))next['charge-category-'+row.id]='Choose a category.';if(rowTotal(row)===null)next['charge-amount-'+row.id]='Enter an amount from 0 to 1,000,000 with up to two decimal places.';if(!row.useShared)detailsError(row.details,row.id);}
  if(!validMonth(form.billingMonth))next['invoice-month']='Choose a valid billing month.';
  if(sharedUsed)detailsError(form,'invoice');
  if(form.paid){const message=dateFieldError(form.paidOn,{label:'Payment date'});if(message)next['invoice-paid-on']=message;}
  errors.value=next;if(Object.keys(next).length){const first=Object.keys(next)[0];const row=form.rows.find(item=>first.startsWith(item.id));if(row)openDetails(row);else if(first==='invoice-participants')openDefaults();nextTick(()=>nextTick(()=>focusField(first)));return false;}return true;
}
async function save(){normalizeEntry();if(!validate())return;const id=form.id;const invoice={id,billingMonth:form.billingMonth,bills:form.rows.map(row=>{const details=detailFor(row);return{id:row.id,category:row.category,amount:row.amount,taxBasis:details.taxBasis,start:details.start,end:details.end,participantIds:[...details.participantIds]};}),entryPreset:{id:form.presetId,rows:form.rows.map(row=>({id:row.presetRowId,billId:row.id,fixedAmount:row.fixedAmount,...(row.sourceBillId?{sourceBillId:row.sourceBillId}:{})})),...(form.repeat?{sourceInvoiceId:form.repeat.sourceInvoiceId,sourceFingerprint:form.repeat.sourceFingerprint}:{})},paid:form.paid,...(form.paid?{paidOn:form.paidOn,reference:form.reference}:{})};if(await act('createInvoice',retryFields(form,'createInvoice',{invoice}),form.revision)){selectedMonth.value=form.billingMonth;clearDraft('invoice-composer');uni.redirectTo({url:'/pages/invoice-detail/index?invoiceId='+encodeURIComponent(id)});}}
</script>
<template>
 <view v-if="!owner" class="panel empty"><h1>Owners can add bills</h1><navigator class="btn" url="/pages/bills/index">View bills</navigator></view>
 <view v-else class="invoice-composer">
  <navigator class="back-link" url="/pages/bills/index">← Back to bills</navigator>
  <view class="page-header"><view><h1>{{ form.repeat?'Repeat invoice':'Add a bill' }}</h1><p class="muted">{{ form.repeat?'Review reused details and enter what has changed.':'Add the charges on your invoice. Enter shared details once.' }}</p></view></view>
  <MobileDialog id="repeat-draft-choice" v-model:open="repeatChoice" title="You have an unfinished invoice" close-label="Keep unfinished invoice">
   <p>Your current draft is still here. Starting the repeated invoice replaces this unfinished draft.</p>
   <view class="reuse-actions"><button id="continue-invoice-draft" class="btn btn-primary" @click="continueDraft">Continue draft</button><button id="start-repeated-invoice" class="btn" @click="startRepeat">Start repeated invoice</button></view>
  </MobileDialog>
  <p v-if="repeatError" class="field-error" role="alert">{{ repeatError }}</p>
  <view v-if="stale" class="reuse-notice source-review" role="status">
   <strong>Review your retained draft</strong><p>Saved details changed while this draft was open. Your entered values are kept. Check the dates, amounts and residents below before saving.</p>
   <navigator v-if="form.repeat" class="text-action" :url="'/pages/invoice-detail/index?invoiceId='+encodeURIComponent(form.repeat.sourceInvoiceId)">View source invoice</navigator>
   <button id="reuse-review" class="btn" @click="reviewReuse">Keep my reviewed values</button><p v-if="errors['reuse-review']" class="field-error" role="alert">{{ errors['reuse-review'] }}</p>
  </view>
  <view v-if="form.repeat?.rosterChanged" class="reuse-notice" role="status">
   <strong>Review who shares these charges</strong><p>The household roster has changed. Former residents were removed; new residents are not added automatically.</p>
   <view v-for="row in form.rows" :key="row.id" class="roster-review-row"><span>{{ categoryLabel(row.category) }}: {{ selectedNames(row) }}</span><button class="text-action" @click="openDetails(row)">Change</button></view>
   <button id="repeat-roster" class="btn" :aria-pressed="form.repeat.rosterReviewed" @click="reviewRoster">{{ form.repeat.rosterReviewed?'Residents reviewed':'These residents are correct' }}</button><p v-if="errors['repeat-roster']" class="field-error" role="alert">{{ errors['repeat-roster'] }}</p>
  </view>
  <view class="panel composer-main">

   <view class="charge-list"><view v-for="(row,index) in form.rows" :key="row.id" class="charge-entry" :data-charge-id="row.id"><view class="charge-fields"><view class="field"><text>Category</text><SelectField :id="'charge-category-'+row.id" :label="'Charge '+(index+1)+' category'" :range="categories.map(categoryLabel)" :value="categories.indexOf(row.category)" @change="row.category=categories[Number($event.detail.value)]"/><p v-if="errors['charge-category-'+row.id]" class="field-error" role="alert">{{ errors['charge-category-'+row.id] }}</p></view><label class="field">Amount (SGD)<input :id="'charge-amount-'+row.id" v-model="row.amount" @blur="row.amount=currentFormInputValue($event,'charge-amount-'+row.id)" type="text" inputmode="decimal" placeholder="0.00" :aria-invalid="!!errors['charge-amount-'+row.id]"/><p v-if="errors['charge-amount-'+row.id]" class="field-error" role="alert">{{ errors['charge-amount-'+row.id] }}</p></label></view>
    <view class="amount-reuse"><button :id="'fixed-amount-'+row.id" class="text-action fixed-choice" :aria-pressed="row.fixedAmount" @click="row.fixedAmount=!row.fixedAmount"><span class="choice-mark" aria-hidden="true">{{ row.fixedAmount?'✓':'○' }}</span> Fixed amount—reuse next time</button><button v-if="row.previousAmount!==undefined&&!row.fixedAmount" :id="'previous-amount-'+row.id" class="text-action" @click="usePreviousAmount(row)">Use previous amount · ${{ row.previousAmount }}</button></view>
    <view class="charge-tools"><button class="text-action" :aria-expanded="row.detailsOpen" aria-haspopup="dialog" :aria-controls="row.id+'-details'" @click="openDetails(row)">Change details<span v-if="!row.useShared"> · Custom</span></button><span v-if="detailFor(row).taxBasis==='exclusive'&&rowTotal(row)!==null" class="small muted">${{ money(rowTotal(row)) }} with GST</span><button v-if="form.rows.length>1" class="text-action remove-charge" :aria-label="'Remove charge '+(index+1)" @click="removeRow(row.id)">Remove</button></view>
    <p v-if="!row.useShared" class="custom-summary small muted">{{ row.periodReuse?.kind==='saved'?'Using this month’s saved period · ':'' }}{{ rangeSummary(row.details.start,row.details.end)||'Service dates need review' }} · {{ row.details.taxBasis==='inclusive'?'GST included':'GST excluded' }} · {{ selectedNames(row) }}</p>
    <MobileDialog :id="row.id+'-details'" v-model:open="row.detailsOpen" :title="categoryLabel(row.category)+' charge details'" close-label="Close charge details" done-label="Done"><view class="charge-overrides"><checkbox-group @change="changeShared(row)"><label class="check-option"><checkbox value="shared" :checked="row.useShared" color="#205d47" role="checkbox" tabindex="0" :aria-checked="row.useShared" aria-label="Use shared dates, GST and participants" @keydown.space.prevent="changeShared(row)" @keydown.enter.prevent="changeShared(row)"/><span>Use shared dates, GST and participants</span></label></checkbox-group><template v-if="!row.useShared"><p v-if="row.periodReuse?.kind==='saved'" class="small muted">Using service dates from this month’s bills. You can change them below.</p><ServicePeriodField :id="row.id+'-period'" v-model:start="row.details.start" v-model:end="row.details.end" :billing-month="form.billingMonth" :error="errors[row.id+'-period']" @update:start="manualRowPeriod(row)" @update:end="manualRowPeriod(row)"/><label class="field">GST basis<select :id="'charge-gst-'+row.id" v-model="row.details.taxBasis"><option value="inclusive">GST included</option><option value="exclusive">GST excluded — add 9%</option></select></label><ParticipantChoices :id="row.id+'-participants'" v-model="row.details.participantIds" :residents="view.residents" label="Who shares this charge?" :error="errors[row.id+'-participants']"/></template></view></MobileDialog>
   </view></view>
   <button id="add-invoice-charge" class="btn" @click="addRow">+ Add another charge</button>
   <view class="invoice-context"><view><MonthField id="invoice-month" v-model="form.billingMonth"/><p v-if="errors['invoice-month']" class="field-error" role="alert">{{ errors['invoice-month'] }}</p></view><view class="period-section">
    <view v-if="reuseLabel" id="invoice-period-source" class="reuse-notice compact"><span>{{ reuseLabel }}</span><button id="change-reused-period" class="text-action" @click="focusField('invoice-period-start-control')">Change</button></view>
    <view v-if="periods.length>1" id="invoice-period-suggestions" class="period-suggestions"><p class="small muted">This month has different service periods. Choose one or enter your own.</p><button v-for="(period,index) in periods" :id="'use-saved-period-'+index" :key="period.start+period.end" class="btn period-suggestion" @click="usePeriod(period)"><strong>{{ periodNames(period) }}</strong><span>{{ rangeSummary(period.start,period.end) }}</span></button></view>
    <view v-if="canSuggestPeriods" id="repeat-period-suggestion" class="reuse-notice compact"><strong>Suggested next monthly period</strong><p v-for="period in nextPeriods" :key="period.rowId" class="small">{{ categoryLabel(period.category) }} · {{ rangeSummary(period.start,period.end) }}</p><button id="use-repeat-period" class="text-action" @click="useSuggestedPeriods">Use suggested dates</button><p class="small muted">Fills empty service periods; entered dates are kept.</p></view>
    <ServicePeriodField id="invoice-period" v-model:start="form.start" v-model:end="form.end" :billing-month="form.billingMonth" :error="errors['invoice-period']" @update:start="manualPeriod" @update:end="manualPeriod"/>
   </view></view>
   <view class="shared-defaults"><view class="defaults-heading"><view><strong>{{ form.taxBasis==='inclusive'?'GST included':'GST excluded — add 9%' }}</strong><p>{{ rosterSummary }} · {{ form.participantIds.length }} residents</p></view><button id="change-invoice-defaults" class="text-action" :aria-expanded="form.defaultsOpen" aria-haspopup="dialog" aria-controls="invoice-defaults-dialog" @click="openDefaults">Change</button></view><MobileDialog id="invoice-defaults-dialog" v-model:open="form.defaultsOpen" title="Shared charge details" close-label="Close shared charge details" done-label="Done"><label class="field">Shared GST basis<select id="invoice-gst" v-model="form.taxBasis"><option value="inclusive">GST included</option><option value="exclusive">GST excluded — add 9%</option></select></label><ParticipantChoices id="invoice-participants" v-model="form.participantIds" :residents="view.residents" label="Who shares these charges?" :error="errors['invoice-participants']"/><p class="small muted">Applies to charges using shared details. Changes stay in this draft until you save the invoice.</p></MobileDialog></view>
   <view class="provider-choice"><strong>Provider payment</strong><view class="payment-toggle" role="group" aria-label="Provider payment status"><button id="invoice-unpaid" class="btn" :class="{selected:!form.paid}" :aria-pressed="!form.paid" @click="form.paid=false">Unpaid</button><button id="invoice-paid" class="btn" :class="{selected:form.paid}" :aria-pressed="form.paid" @click="form.paid=true">I paid</button></view><template v-if="form.paid"><p class="small muted">{{ displayName(actor) }} paid the full invoice.</p><DateField recent-shortcuts id="invoice-paid-on" v-model="form.paidOn" label="Payment date" :error="errors['invoice-paid-on']" @update:model-value="delete errors['invoice-paid-on']"/><label class="field">Reference (optional)<input id="invoice-payment-reference" v-model="form.reference" @blur="form.reference=currentFormInputValue($event,'invoice-payment-reference')" maxlength="200" placeholder="Bank transfer reference"/></label></template></view>
   <ActionFeedback :types="['createInvoice']"/>
  </view>
  <view class="composer-save"><view><text class="small muted">{{ form.rows.length===1?'Bill total':'Invoice total' }} · including GST</text><strong id="invoice-composer-total">{{ total===null?'—':'$'+money(total) }}</strong></view><button id="save-invoice" class="btn btn-primary" :disabled="saving" @click="save">{{ saving?'Saving…':form.rows.length===1?'Save bill':'Save invoice' }}</button></view><p class="draft-note small muted">Unsaved work stays here while you navigate.</p>
 </view>
</template>
<style scoped>
.reuse-notice{padding:12px 14px;margin:0 0 14px;background:var(--accent-soft,#eef5f0);border:1px solid var(--border);border-radius:8px;font-size:13px;overflow-wrap:anywhere}.reuse-notice p{margin:6px 0;line-height:1.5}.reuse-notice.compact{padding:10px 12px;margin-bottom:12px}.reuse-notice .btn,.reuse-notice .text-action{margin-right:8px}.source-review{background:#fff8e8}.reuse-actions{display:flex;flex-wrap:wrap;gap:10px}.reuse-actions .btn{margin:0;flex:1;min-width:180px}.roster-review-row{display:flex;align-items:center;justify-content:space-between;gap:10px}.period-section{min-width:0}.period-suggestions{margin-bottom:12px}.period-suggestion{display:block;text-align:left;white-space:normal;width:100%;margin:6px 0;padding:10px 12px}.period-suggestion strong,.period-suggestion span{display:block}.period-suggestion span{font-size:12px;line-height:1.5}.amount-reuse{display:flex;flex-wrap:wrap;gap:0 16px;margin-top:4px}.fixed-choice{font-weight:400}.choice-mark{display:inline-block;width:18px;text-align:center}.custom-summary{margin:0 0 6px;overflow-wrap:anywhere}
.invoice-composer{max-width:920px;margin:auto}.back-link{display:inline-block;min-height:44px;font-size:13px;padding:10px 0;margin-bottom:0}.page-header{margin-bottom:14px}.composer-main{margin:0;padding:24px}.invoice-context{display:grid;grid-template-columns:minmax(180px,.8fr) minmax(0,1.4fr);gap:24px;margin-top:20px;padding-top:20px;border-top:1px solid var(--border)}.charge-entry{padding:20px 0;border-bottom:1px solid var(--border)}.charge-fields{display:grid;grid-template-columns:1fr 1fr;gap:16px}.charge-fields .field{margin:0}.charge-fields .field>text{margin-bottom:6px}.charge-tools{display:flex;align-items:center;gap:12px}.text-action{min-width:44px;min-height:44px;line-height:24px;background:none;border:0;padding:10px 0;margin:0;font-size:13px;color:var(--accent);text-align:left}.remove-charge{margin-left:auto;color:var(--muted)}.charge-overrides{background:var(--surface);padding:0;border-radius:8px}.charge-overrides>.field{margin-top:14px}.check-option{display:flex;align-items:center;gap:10px;min-height:44px;font-size:14px;font-weight:400;cursor:pointer}.check-option input{width:18px;height:18px;min-width:18px;margin:0;accent-color:var(--accent)}.participants{border:0;margin:10px 0 0;padding:0;min-width:0}.participants legend{font-size:13px;font-weight:600;margin-bottom:6px}#add-invoice-charge{margin-top:16px}.shared-defaults{margin-top:20px;padding:16px 0;border-top:1px solid var(--border);border-bottom:1px solid var(--border)}.defaults-heading{display:flex;align-items:center;justify-content:space-between;gap:14px;font-size:13px}.defaults-heading p{margin:3px 0 0;font-size:13px;color:var(--muted);overflow-wrap:anywhere}.provider-choice{padding-top:20px;font-size:13px}.payment-toggle{display:flex;gap:8px;margin-top:10px}.payment-toggle .btn{min-width:100px}.payment-toggle .selected{background:var(--accent-soft);border-color:var(--accent);color:var(--accent)}.provider-choice :deep(.date-field){margin-top:14px;max-width:400px}.composer-save{display:flex;align-items:center;justify-content:space-between;gap:16px;position:sticky;bottom:12px;background:#fff;border:1px solid var(--border);border-radius:10px;padding:16px 20px;margin-top:16px;z-index:20;box-shadow:0 -4px 16px #20332f0a}.composer-save text,.composer-save strong{display:block}.composer-save strong{font-size:25px;line-height:1.35;font-variant-numeric:tabular-nums}.draft-note{text-align:center;margin:12px 0}.field-error{font-size:12px;color:var(--danger);margin:6px 0 0}.field input[aria-invalid=true]{border-color:var(--danger)}@media(max-width:959px){.composer-save{bottom:calc(60px + env(safe-area-inset-bottom))}}@media(max-width:620px){.composer-main{padding:16px}.invoice-context{grid-template-columns:1fr;gap:12px;margin-top:16px;padding-top:16px}.charge-entry{padding:16px 0}.charge-fields{gap:10px;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr)}.charge-fields :deep(.native-select){padding-left:8px;padding-right:24px;font-size:16px}.composer-save{padding:12px 14px;gap:10px}.composer-save strong{font-size:23px}.composer-save .btn{padding:10px 14px}.composer-save .small{font-size:11px}.charge-overrides{padding:0}.charge-tools{gap:8px;flex-wrap:wrap}.defaults-heading{align-items:flex-start}.shared-defaults{margin-top:16px;padding:12px 0}.provider-choice{padding-top:16px}.page-header p{margin-bottom:0}}
</style>
