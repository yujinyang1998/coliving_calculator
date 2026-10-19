<script setup>
import { computed } from 'vue';
import { actor, state, view, owner, selectedMonth, money, residentName, roomName, getDraft, newId, saving, act, drafts, editorDrafts } from './household-preview-store.js';
import { attendanceGroups } from './attendance-tasks.js';
import { invoiceBlockerDestination, pendingTransferSummary } from './billing-shortcuts.js';
import MonthField from './MonthField.vue';
import ActionFeedback from './ActionFeedback.vue';
defineProps({ unified: Boolean });
const bills=computed(()=>view.value.bills.filter(b=>b.billingMonth===selectedMonth.value));
const ownIds=computed(()=>view.value.residents.filter(r=>r.accountId===actor.value).map(r=>r.id));
const incomplete=computed(()=>bills.value.filter(b=>!b.calculation));
const finalized=computed(()=>bills.value.filter(b=>b.status==='finalized'));
const total=computed(()=>bills.value.reduce((n,b)=>n+(b.calculation?.amountCents||0),0));
const finalizedTotal=computed(()=>finalized.value.reduce((n,b)=>n+(b.calculation?.amountCents||0),0));
const ownCharge=computed(()=>bills.value.reduce((n,b)=>n+ownIds.value.reduce((sum,id)=>sum+(b.calculation?.shares[id]||0),0),0));
const attendanceTasks=computed(()=>view.value.residents.filter(r=>owner.value||ownIds.value.includes(r.id))
 .flatMap(resident=>attendanceGroups(view.value.bills,resident.id).filter(group=>group.pendingIds.some(id=>bills.value.some(b=>b.id===id))).map(group=>({...group,name:resident.name,
  url:'/pages/attendance/index?billId='+encodeURIComponent(group.pendingIds.find(id=>bills.value.some(b=>b.id===id)))+'&residentId='+encodeURIComponent(resident.id)}))));
const ready=computed(()=>bills.value.filter(b=>b.canFinalize));
const unready=computed(()=>bills.value.filter(b=>b.status==='draft'&&!b.canFinalize));
const invoices=computed(()=>(view.value.invoices||[]).filter(invoice=>invoice.billingMonth===selectedMonth.value));
const unpaid=computed(()=>invoices.value.filter(invoice=>invoice.unpaidCount));
const invoiceLink=(id,action='',billId='')=>'/pages/invoice-detail/index?invoiceId='+encodeURIComponent(id)+(action?'&action='+action:'')+(billId?'&billId='+encodeURIComponent(billId):'');
const invoiceCategories=invoice=>invoice.billIds.map(id=>bills.value.find(b=>b.id===id)?.category).filter(Boolean).join(' + ');
const blockers=computed(()=>{
 if(!owner.value)return [];
 const seen=new Set();return bills.value.filter(b=>b.blocker&&b.blocker.code!=='attendance').filter(b=>{
  const key=b.invoiceId+':'+b.blocker.code;if(seen.has(key))return false;seen.add(key);return true;
 });
});
const pending=computed(()=>(view.value.reimbursements||[]).filter(t=>t.status==='pending'&&(owner.value||ownIds.value.includes(t.toId))));
const obligations=computed(()=>(view.value.settlement?.obligations||[]).filter(o=>ownIds.value.includes(o.fromId)&&o.remainingCents>0));
const owing=computed(()=>Object.values(obligations.value.reduce((groups,o)=>{const group=groups[o.toId]??={id:o.toId,amountCents:0};group.amountCents+=o.remainingCents;return groups;},{})));
const residents=computed(()=>view.value.residents.filter(r=>bills.value.some(b=>b.participantIds?.includes(r.id))));
const residentTotal=id=>bills.value.reduce((n,b)=>n+(b.calculation?.shares[id]||0),0);
const residentIncomplete=id=>bills.value.some(b=>b.participantIds?.includes(id)&&!b.calculation);
const rooms=computed(()=>[...new Set(residents.value.map(r=>r.roomId))].map(id=>({id,residents:residents.value.filter(r=>r.roomId===id)})));
const roomTotal=room=>room.residents.reduce((n,r)=>n+residentTotal(r.id),0);
const roomIncomplete=room=>room.residents.some(r=>residentIncomplete(r.id));
const label=computed(()=>new Date(Number(selectedMonth.value.slice(0,4)),Number(selectedMonth.value.slice(5))-1,1).toLocaleDateString('en-SG',{month:'long',year:'numeric'}));
const taskCount=computed(()=>attendanceTasks.value.length+blockers.value.length+(owner.value?(ready.value.length?1:0)+unpaid.value.length:0)+(pending.value.length?1:0));
const pendingTo=id=>pendingTransferSummary(view.value.reimbursements,ownIds.value,id,obligations.value);
const balanceLink=id=>'/pages/balances/index?recipientId='+encodeURIComponent(id)+(pendingTo(id).coversOutstanding?'&action=pending':'');
const review=computed(()=>getDraft('monthly-finalization:'+selectedMonth.value,()=>({reviewedRevision:state.value.revision,billIds:ready.value.map(b=>b.id),commandId:newId()})));
const staleReview=computed(()=>review.value.reviewedRevision!==state.value.revision||review.value.billIds.some(id=>!ready.value.some(b=>b.id===id)));
const unsavedTargets=computed(()=>review.value.billIds.map(id=>bills.value.find(b=>b.id===id)).filter(Boolean).filter(bill=>{
 const draft=drafts.value[bill.id],month=editorDrafts.value['invoice-month:'+bill.invoiceId];
 return !!draft&&(['amount','taxBasis','start','end','billingMonth'].some(key=>draft[key]!==bill[key])||JSON.stringify(draft.participantIds)!==JSON.stringify(bill.participantIds))
  || month&&month.billingMonth!==bill.billingMonth;
}));
function reviewLatest(){review.value.billIds=ready.value.map(b=>b.id);review.value.reviewedRevision=state.value.revision;review.value.commandId=newId();}
function showReview(){const section=document.getElementById('monthly-review');section?.scrollIntoView({behavior:'smooth',block:'start'});section?.focus({preventScroll:true});}
async function finalizeReady(){
 if(staleReview.value||unsavedTargets.value.length||!review.value.billIds.length)return;
 const selected=[...review.value.billIds],revision=review.value.reviewedRevision,id=review.value.commandId;
 if(await act('finalizeBills',{billIds:selected},revision,id))reviewLatest();
}
</script>
<template>
 <view class="stack">
  <view class="page-header"><view><text class="eyebrow">YOUR HOUSEHOLD, IN BALANCE</text><h1>{{ owner?'Monthly overview':'Home' }}</h1><p class="muted">{{ label }} · A clear picture of what’s shared.</p></view><view class="header-actions"><navigator v-if="owner" id="overview-add-bill" class="btn btn-primary" url="/pages/bill-add/index">＋ Add bill</navigator><MonthField v-if="!unified" v-model="selectedMonth" label="Viewing month" /></view></view>
  <view class="metrics">
   <view class="metric featured"><text>{{ owner?'Household charges':'Your monthly charges' }}</text><strong>{{ incomplete.length?'In progress':'$'+money(owner?total:ownCharge) }}</strong><span>{{ incomplete.length?incomplete.length+' bill'+(incomplete.length===1?'':'s')+' awaiting a complete calculation':'SGD · drafts included as estimates' }}</span></view>
   <view class="metric"><text>Finalized charges</text><strong>${{ money(finalizedTotal) }}</strong><span>{{ finalized.length }} of {{ bills.length }} bills finalized</span></view>
   <view class="metric"><text>{{ owner?'Ready to review':'You owe' }}</text><strong>{{ owner?ready.length:'$'+money(obligations.reduce((n,o)=>n+o.remainingCents,0)) }}</strong><span>{{ owner?'Draft bills with complete allocations':'Confirmed charges · all billing months' }}</span></view>
  </view>
  <view class="overview-grid">
   <view class="panel next-panel"><view class="section-heading"><h2>Next steps</h2><span class="badge">{{ taskCount }}</span></view>
    <navigator v-for="bill in blockers" :key="bill.id+bill.blocker.code" class="task-link" :data-blocker="bill.blocker.code" :url="invoiceBlockerDestination(bill)"><span class="task-icon" aria-hidden="true">!</span><view class="task-copy"><strong>{{ bill.blocker.label }}</strong><text class="muted category">{{ bill.category }} · {{ bill.start }} → {{ bill.end }}</text></view><span aria-hidden="true">→</span></navigator>
    <navigator v-for="task in attendanceTasks" :key="task.key" class="task-link attendance-task" :url="task.url"><span class="task-icon" aria-hidden="true">▦</span><view class="task-copy"><strong>{{ ownIds.includes(task.residentId)?'Submit your attendance':task.name+' · Review attendance' }}</strong><text class="muted">{{ task.start }} → {{ task.end }} · {{ task.pendingIds.length }} {{ task.pendingIds.length===1?'charge':'charges' }}</text></view><span aria-hidden="true">→</span></navigator>
    <button v-if="owner&&ready.length" id="overview-review-ready" class="task-link task-button" @click="showReview"><span class="task-icon" aria-hidden="true">✓</span><view class="task-copy"><strong>Review {{ ready.length }} ready {{ ready.length===1?'charge':'charges' }}</strong><text class="muted">See everyone’s shares below, then finalize together.</text></view><span aria-hidden="true">↓</span></button>
    <template v-if="owner"><navigator v-for="invoice in unpaid" :key="invoice.id" class="task-link provider-task" :url="invoiceLink(invoice.id,'payment')"><span class="task-icon" aria-hidden="true">↗</span><view class="task-copy"><strong>{{ invoice.unpaidCount<invoice.billIds.length?'Record payment for remaining charges':'Record provider payment' }}</strong><text class="muted"><span class="category">{{ invoiceCategories(invoice) }}</span> · ${{ money(invoice.unpaidTotalCents) }}</text></view><span aria-hidden="true">→</span></navigator></template>
    <navigator v-if="pending.length" class="task-link" url="/pages/balances/index?action=receipts"><span class="task-icon" aria-hidden="true">↓</span><view class="task-copy"><strong>{{ owner?'Review pending transfers':'Confirm receipts' }}</strong><text class="muted">{{ pending.length }} {{ pending.length===1?'transfer awaits':'transfers await' }} recipient confirmation</text></view><span aria-hidden="true">→</span></navigator>
    <view v-if="!taskCount" class="empty compact"><strong>You’re all caught up</strong><p class="muted">Your next action will appear here.</p></view>
   </view>
   <view class="panel"><view class="section-heading"><h2>Your balances</h2><navigator class="text-link" url="/pages/balances/index">View all →</navigator></view><p class="muted small">Across all billing months. Pending transfers remain outstanding.</p><navigator v-for="group in owing" :key="group.id" class="person-line" :url="balanceLink(group.id)"><view class="avatar" aria-hidden="true">{{ residentName(group.id).slice(0,1) }}</view><view class="person-copy"><strong>{{ residentName(group.id) }}</strong><text class="muted small">{{ pendingTo(group.id).coversOutstanding?'View pending transfer':pendingTo(group.id).amountCents?'Record another transfer':'Record reimbursement' }} →</text><text v-if="pendingTo(group.id).amountCents" class="muted small">${{ money(pendingTo(group.id).amountCents) }} pending confirmation</text></view><strong>${{ money(group.amountCents) }}</strong></navigator><view v-if="!owing.length" class="empty compact"><strong>No reimbursements due</strong><p class="muted">Finalized, provider-paid bills appear here.</p></view></view>
  </view>
  <view id="monthly-review" class="panel review-panel" tabindex="-1"><view class="section-heading"><view><text class="eyebrow">MONTHLY REVIEW</text><h2>Everyone’s share</h2></view></view><p class="muted small">All amounts in SGD. Draft columns are estimates. Review the allocations below before finalizing ready charges.</p>
   <view v-if="!bills.length" class="empty"><h3>No bills this month</h3><p class="muted">Add a bill to start the monthly breakdown.</p></view>
   <template v-else>
    <view v-if="incomplete.length" class="notice" role="status">{{ incomplete.length }} {{ incomplete.length===1?'bill has':'bills have' }} incomplete allocations. Affected totals are shown as “Incomplete”. Open a charge below to resolve its next action.</view>
    <view class="table-scroll" tabindex="0" aria-label="Monthly charge table, scroll horizontally to see all bills"><table class="data-table monthly-matrix"><caption class="sr-only">Resident and room charges for {{ label }}</caption><thead><tr><th scope="col">Resident</th><th v-for="bill in bills" :key="bill.id" scope="col"><navigator :url="'/pages/bill-detail/index?billId='+encodeURIComponent(bill.id)"><span class="category">{{ bill.category }}</span><span class="column-status">{{ bill.status==='finalized'?'Finalized':'Draft estimate' }}</span><span class="column-date">{{ bill.start }} → {{ bill.end }}</span></navigator></th><th scope="col">Month total</th></tr></thead><tbody><tr v-for="resident in residents" :key="resident.id"><th scope="row"><strong>{{ resident.name }}</strong><span class="row-room">{{ roomName(resident.roomId) }}</span></th><td v-for="bill in bills" :key="bill.id"><template v-if="!bill.participantIds?.includes(resident.id)">—</template><span v-else-if="!bill.calculation" class="incomplete">Pending</span><template v-else>{{ money(bill.calculation.shares[resident.id]||0) }}</template></td><td><span v-if="residentIncomplete(resident.id)" class="incomplete">Incomplete</span><strong v-else>{{ money(residentTotal(resident.id)) }}</strong></td></tr></tbody><tfoot><tr><th scope="row">Household total</th><td v-for="bill in bills" :key="bill.id">{{ bill.calculation?money(bill.calculation.amountCents):'Incomplete' }}</td><td>{{ incomplete.length?'Incomplete':money(total) }}</td></tr></tfoot></table></view>
    <view class="room-totals"><view v-for="room in rooms" :key="room.id"><span class="muted small">{{ roomName(room.id) }}</span><strong>{{ roomIncomplete(room)?'Incomplete':'$'+money(roomTotal(room)) }}</strong></view></view>
    <view v-if="owner" id="monthly-finalization" class="finalize-section">
     <view v-if="staleReview" class="notice" role="status">Saved household details changed. Review the current allocations, then update this selection.<button id="monthly-review-latest" class="btn" :disabled="saving" @click="reviewLatest">Review latest ready charges</button></view>
     <p v-if="unsavedTargets.length" id="monthly-unsaved-charges" class="notice" role="status">Save your retained charge or billing-month edits before finalizing: <span v-for="(bill,index) in unsavedTargets" :key="bill.id"><navigator class="inline-link category" :url="invoiceLink(bill.invoiceId,'',bill.id)">{{ bill.category }}</navigator>{{ index<unsavedTargets.length-1?', ':'.' }}</span></p>
     <p v-if="unready.length" class="muted small">{{ unready.length }} incomplete {{ unready.length===1?'charge remains':'charges remain' }} in draft: <span v-for="(bill,index) in unready" :key="bill.id"><navigator class="inline-link category" :url="invoiceLink(bill.invoiceId,'',bill.id)">{{ bill.category }} — {{ bill.blocker?.label||'Owner review needed' }}</navigator>{{ index<unready.length-1?'; ':'.' }}</span></p>
     <p v-if="review.billIds.length" class="muted small">Finalizing locks these {{ review.billIds.length }} charge allocations, service dates, attendance and rules. Provider payments and reimbursements can still be recorded afterward.</p>
     <button v-if="review.billIds.length" id="finalize-month-ready" class="btn btn-primary" :disabled="saving||staleReview||!!unsavedTargets.length" @click="finalizeReady">{{ saving?'Saving…':'Finalize '+review.billIds.length+' ready '+(review.billIds.length===1?'charge':'charges') }}</button>
     <p v-else-if="!staleReview" class="muted small">{{ unready.length?'Resolve the items above to make charges ready.':'All charges in this month are finalized.' }}</p>
     <ActionFeedback :types="['finalizeBills']" />
    </view>
   </template>
  </view>
 </view>
</template>
<style scoped>
.header-actions{display:flex;align-items:center;gap:16px;flex-wrap:wrap}.task-copy,.person-copy{flex:1;min-width:0}.task-button{width:100%;margin:0;background:transparent;text-align:left;border-radius:0;line-height:1.5}.task-button::after{border:0}.task-icon,.avatar{flex-shrink:0}.person-line{color:inherit}.finalize-section{margin-top:24px;padding-top:20px;border-top:1px solid #e3e8e1}.finalize-section .notice .btn{display:block;margin:12px 0 0}.inline-link{display:inline-flex;color:var(--accent);min-height:44px;align-items:center;font-weight:600}.review-panel{scroll-margin-top:20px}.task-copy strong,.person-copy strong{overflow-wrap:anywhere}.category{text-transform:capitalize}
.page-header :deep(.month-field){min-width:215px}.overview-grid{display:grid;grid-template-columns:1.05fr 1fr;gap:24px}.section-heading{display:flex;align-items:center;justify-content:space-between;gap:12px}.section-heading h2{margin:0}.task-link{display:flex;align-items:center;gap:14px;padding:18px 0;border-bottom:1px solid #e8ece6;min-height:68px;color:inherit}.task-link:last-child{border:0}.task-link>view{flex:1;min-width:0}.task-link strong{font-size:14px}.task-link text{display:block;font-size:12px;margin-top:4px}.task-icon{width:36px;height:36px;border-radius:10px;background:#f1f5ec;color:#346345;display:flex;align-items:center;justify-content:center;font-size:21px}.person-line{display:flex;align-items:center;gap:12px;padding:16px 0;border-bottom:1px solid #e8ece6}.person-line>view:nth-child(2){flex:1}.person-line text{display:block;margin-top:4px}.person-line strong{font-size:14px}.avatar{display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:50%;background:#f0ece2;color:#6b6945}.text-link{display:flex;align-items:center;min-height:44px;font-size:13px;color:#275941;font-weight:600}.small{font-size:12px;line-height:1.6}.compact{padding:28px 0}.table-scroll{max-width:100%;overflow:auto;margin-top:22px;border:1px solid #e3e8e1;border-radius:10px}.monthly-matrix{width:100%;min-width:450px;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}.monthly-matrix th,.monthly-matrix td{text-align:right;white-space:nowrap;padding:17px 18px;border-bottom:1px solid #e6ebe4}.monthly-matrix th:first-child{text-align:left;position:sticky;left:0;background:#fff;z-index:1;min-width:130px}.monthly-matrix thead th{background:#f5f7f2;font-size:12px}.monthly-matrix thead th:first-child{background:#f5f7f2}.monthly-matrix tfoot th,.monthly-matrix tfoot td{background:#f1f5ed;font-weight:650;border:0}.monthly-matrix th navigator{color:inherit;min-height:44px}.category{text-transform:capitalize}.column-status,.row-room,.column-date{display:block;font-size:11px;font-weight:400;color:#6e7a6b;margin-top:5px}.column-date{font-size:9px}.incomplete{color:#93682d;font-size:11px}.room-totals{display:flex;gap:24px;flex-wrap:wrap;padding-top:22px}.room-totals>view{display:flex;flex-direction:column;gap:5px;min-width:100px}.room-totals strong{font-size:16px}.featured{background:#263e2f!important;color:#fff!important}.featured span{color:#c6d5c4!important}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
@media(max-width:800px){.overview-grid{grid-template-columns:1fr;gap:18px}}@media(max-width:500px){.page-header :deep(.month-field){width:100%}.review-panel{padding:18px!important}.monthly-matrix th,.monthly-matrix td{padding:14px 12px}.monthly-matrix th:first-child{min-width:100px}.section-heading h2{font-size:19px}.room-totals{gap:18px}.person-line{font-size:13px}.column-date{display:none}}
@media(max-width:500px){.header-actions{width:100%;gap:12px}.header-actions>.btn{width:100%}.header-actions :deep(.month-field){min-width:0}.finalize-section>.btn{width:100%}.task-link{gap:10px;padding:14px 0}.task-copy text{overflow-wrap:anywhere}.person-line{gap:8px}.person-line>strong{white-space:nowrap}}
</style>


