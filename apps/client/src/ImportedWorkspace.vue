<script setup>
import { computed, watch, reactive } from 'vue';
import ImportedRecordEditor from './ImportedRecordEditor.vue';
import ImportedInvoiceReview from './ImportedInvoiceReview.vue';
import ImportedBalances from './ImportedBalances.vue';
import ImportedSourceReview from './ImportedSourceReview.vue';
import { money, reviewed, saveImported } from './imported-ui.js';

const props = defineProps({ view: Object, periodId: String, section: { type: String, default: 'overview' }, billId: String,
  owner: Boolean, actorId: String, saving: Boolean, error: [String, Object], showPeriodPicker: { type: Boolean, default: true },
  hasUnsavedChanges: { type: Function, default: () => false }, sourceReviewAllowed: { type: Boolean, default: true },
  getDraft: { type: Function, required: true }, clearDraft: { type: Function, required: true }, runCommand: { type: Function, required: true } });
const emit = defineEmits(['update:periodId']);
const periods = computed(() => props.view?.periods || props.view?.importedPeriods || []);
const selectedId = computed({ get: () => props.periodId, set: value => emit('update:periodId', value) });
const selectedIndex = computed(() => periods.value.findIndex(period => period.id === props.periodId));
const period = computed(() => periods.value[selectedIndex.value] || periods.value[0] || null);
const bill = computed(() => period.value?.bills.find(item => item.id === props.billId));
const categories = ['electricity', 'water', 'gas', 'refuse', 'internet'];
const labels = { electricity: 'Electricity', water: 'Water', gas: 'Gas', refuse: 'Refuse', internet: 'Internet' };
const title = computed(() => props.section === 'bill-detail' ? (bill.value ? labels[bill.value.category] : 'Imported charge') : props.section === 'bills' ? 'Bills' : props.section === 'attendance' ? 'Recorded attendance' : 'Monthly overview');
const visibleAttendance = computed(() => period.value?.roster.filter(person => Number.isInteger(person.days)) || []);
const originalBill = category => period.value?.original?.bills.find(item => item.category === category);
const originalDays = id => period.value?.original?.roster.find(person => person.id === id)?.days;
const occupants = room => period.value?.roster.filter(person => room.residentIds.includes(person.id)).map(person => person.name).join(' + ') || '';
const amount = (value, display) => typeof display === 'string' ? display : Number.isFinite(value) ? value.toFixed(2) : 'Unavailable';
const statementDate = value => new Date(value + 'T00:00:00Z').toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const detailUrl = item => '/pages/bill-detail/index?billId=' + encodeURIComponent(item.id);
const categoryTitle = values => values.map(category => labels[category] || category).join(', ');
const invoices = computed(() => period.value?.invoices || []);
const shownInvoices = computed(() => props.section === 'bill-detail' ? invoices.value.filter(invoice => invoice.categories.includes(bill.value?.category)) : invoices.value);
const readyInvoices = computed(() => invoices.value.filter(invoice => invoice.canFinalize && invoice.status !== 'finalized'));
const lockedCount = computed(() => period.value?.bills.filter(item => item.locked).length || 0);
const finalizedCount = computed(() => invoices.value.filter(item => item.status === 'finalized').length);
const missingPayments = computed(() => invoices.value.filter(item => !item.payment || item.payment.status === 'reversed').length);
const finalKey = computed(() => 'imported-finalization:' + period.value?.id);
const finalization = computed(() => props.getDraft(finalKey.value, () => ({ reviewedRevision: props.view.revision,
  invoiceIds: readyInvoices.value.map(invoice => invoice.id), error: '' })));
const stale = computed(() => finalization.value.reviewedRevision !== props.view.revision);
const invalidTargets = computed(() => finalization.value.invoiceIds.some(id => !readyInvoices.value.some(invoice => invoice.id === id)));
const finalTotal = computed(() => finalization.value.invoiceIds.reduce((sum,id) => sum + (invoices.value.find(invoice => invoice.id === id)?.amountCents || 0), 0));
const openEditors = reactive({});
const editing = computed(() => Object.values(openEditors).some(Boolean));
const unsaved = computed(() => props.hasUnsavedChanges(period.value?.id, [...finalization.value.invoiceIds]));
function editorChanged({ id, open }) { if (open) openEditors[id] = true; else delete openEditors[id]; }
function toggleFinal(id, checked) { finalization.value.invoiceIds = checked ? [...new Set([...finalization.value.invoiceIds, id])] : finalization.value.invoiceIds.filter(value => value !== id); }
function reviewFinalization() { finalization.value.invoiceIds = readyInvoices.value.map(invoice => invoice.id); reviewed(finalization.value, props.view.revision); }
async function finalize() {
  if (editing.value || unsaved.value || stale.value || invalidTargets.value || !finalization.value.invoiceIds.length) return;
  await saveImported(props, finalization.value, 'finalizeImportedInvoices', { targets: finalization.value.invoiceIds.map(invoiceId => ({ periodId: period.value.id, invoiceId })) }, () => props.clearDraft(finalKey.value));
}
const editorProps = computed(() => ({ getDraft: props.getDraft, clearDraft: props.clearDraft, runCommand: props.runCommand, saving: props.saving }));
const shiftPeriod = offset => {
  const next = periods.value[selectedIndex.value + offset];
  if (next) emit('update:periodId', next.id);
};
watch([() => props.billId, periods], () => {
  if (props.section !== 'bill-detail' || !props.billId) return;
  const found = periods.value.find(item => item.bills.some(candidate => candidate.id === props.billId));
  if (found && found.id !== props.periodId) emit('update:periodId', found.id);
}, { immediate: true });
</script>

<template>
  <ImportedBalances v-if="section==='balances' || section==='reimbursements'" :view="view" :owner="owner" :actor-id="actorId" v-bind="editorProps" />
  <view v-else class="history-workspace workbook-workspace imported-workspace stack">
    <navigator v-if="section === 'bill-detail'" id="history-back" class="back-link" url="/pages/bills/index" open-type="redirect">← Back to bills</navigator>
    <view class="page-header history-heading">
      <view><text class="eyebrow">Your household</text><h1>{{ title }}</h1><p class="muted">Saved from your workbook · {{ periods.length }} periods · SGD</p></view>
      <navigator v-if="owner&&['overview','bills'].includes(section)" id="add-bill-link" class="btn btn-primary" url="/pages/bill-add/index">＋ Add bill</navigator>
      <span v-else-if="period" class="badge neutral">Imported statement</span>
    </view>

    <view v-if="error" class="error" role="alert">{{ typeof error==='string'?error:error.message }}</view>
    <view v-if="!periods.length" class="panel empty"><h2>Imported statements are not available</h2><p>Load the verified private workbook to initialize this household. Saved records remain separate from the sample household.</p></view>

    <template v-else-if="period">
      <view v-if="showPeriodPicker && section !== 'bill-detail'" class="panel history-period-bar">
        <label class="field history-period-field" for="history-period-picker"><text>Statement period</text><select id="history-period-picker" v-model="selectedId"><option v-for="item in periods" :key="item.id" :value="item.id">{{ item.periodLabel }}</option></select></label>
        <view class="history-period-actions"><button id="history-previous" class="btn" :disabled="selectedIndex <= 0" @click="shiftPeriod(-1)">← Previous</button><span class="muted small" aria-live="polite">{{ selectedIndex + 1 }} of {{ periods.length }}</span><button id="history-next" class="btn" :disabled="selectedIndex >= periods.length - 1" @click="shiftPeriod(1)">Next →</button></view>
      </view>
      <p id="history-period-label" class="period-context"><strong>{{ period.periodLabel }}</strong><span class="muted">{{ period.periodDays }} recorded period days · worksheet {{ period.sheet }}</span></p>
      <view v-if="period.error" id="imported-calculation-error" class="error" role="alert"><strong>Room allocation is incomplete</strong><p>{{ period.error }}</p><p>Correct the draft inputs before reviewing payable shares. No partial room total is presented as complete.</p></view>
      <view v-if="period.sourceChanged||period.pendingSource" class="notice" role="status">{{ period.sourceMissing?'This statement is missing from the latest workbook source. The saved household record remains available and needs an owner’s source review.':'The local workbook source has changed. Your saved household records are retained; importing refreshed source values requires review.' }}</view>
      <p v-if="!sourceReviewAllowed&&owner&&(period.sourceUpdate||period.sourceMissing)" class="muted small">A saved source review is pending. Ask the primary owner to review the migration backup before updating imported source records.</p>
      <ImportedSourceReview v-if="sourceReviewAllowed&&owner&&(period.sourceUpdate||period.sourceMissing)" :period="period" :revision="view.revision" v-bind="editorProps" />

      <template v-if="section === 'attendance'">
        <view class="panel">
          <h2>{{ owner ? 'Attendance in this statement' : 'Your recorded attendance' }}</h2>
          <p class="muted">These are recorded day counts. The household owner can correct them with a reason; individual presence dates are not invented.</p><p v-if="period.attendanceLocked" class="notice">Attendance is locked because an invoice in this period has been finalized.</p>
          <view v-if="!visibleAttendance.length" class="empty" id="history-no-attendance">You were not recorded in this statement’s roster.</view>
          <view v-for="person in visibleAttendance" :key="person.id" class="attendance-entry" :data-resident-id="person.id">
            <view class="attendance-record"><view><strong>{{ person.name }}</strong><span class="muted small">{{ person.roomName }}</span></view><view class="attendance-count"><strong>{{ person.days }} <span>days</span></strong><span class="badge neutral">Recorded</span></view></view>
            <ImportedRecordEditor v-if="owner&&!period.attendanceLocked" :period="period" :person="person" :revision="view.revision" v-bind="editorProps" @editing="editorChanged" />
          </view>
          <p v-if="!owner" class="muted small">Everyone’s room charges remain visible in the monthly overview. Other residents’ attendance counts are private.</p>
        </view>
        <navigator class="text-link" url="/pages/index/index">View this period’s room charges →</navigator>
      </template>

      <template v-else-if="section === 'bill-detail'">
        <view v-if="!bill" id="history-bill-unavailable" class="panel empty"><h2>Historical bill not found</h2><p>Return to Bills to choose a category from the workbook history.</p><navigator class="btn" url="/pages/bills/index" open-type="redirect">Return to bills</navigator></view>
        <template v-else>
          <view class="panel historical-bill-detail">
            <view class="section-heading"><h2>{{ labels[bill.category] }}</h2><span v-if="bill.amountValue < 0" class="badge neutral">Credit</span></view>
            <strong id="history-category-total" class="detail-total">SGD {{ amount(bill.amountValue, bill.amountDisplay) }}</strong>
            <p class="muted">Recorded amount {{ bill.amount }} × multiplier {{ bill.multiplier }}</p>
            <dl class="bill-facts"><div><dt>Workbook statement period</dt><dd>{{ period.periodLabel }}</dd></div><div><dt>Provider service dates</dt><dd v-if="bill.providerPeriod">{{ statementDate(bill.providerPeriod.start) }} – {{ statementDate(bill.providerPeriod.end) }}</dd><dd v-else>Not independently recorded</dd></div><div><dt>Charge status</dt><dd>{{ bill.locked?'Finalized · locked':'Draft · editable' }}</dd></div></dl>
            <ImportedRecordEditor v-if="owner&&!bill.locked" :period="period" :bill="bill" :revision="view.revision" v-bind="editorProps" @editing="editorChanged" />
          </view>
          <view v-if="!period.error" class="panel"><h2>Room breakdown</h2><view v-for="room in period.rooms" :key="room.id" class="room-charge-row"><view><strong>{{ room.name }}</strong><span class="muted small">{{ occupants(room) }}</span><span v-if="room.residentIds.length > 1" class="muted small">Combined room allocation</span></view><strong class="money">{{ amount(room.categoryValues[bill.category], room.categoryDisplays?.[bill.category]) }}</strong></view><p class="muted small">Amounts are displayed to two decimals. Shared-room charges remain combined; individual splits are not inferred.</p></view>
        </template>
      </template>

      <template v-else>
        <view class="metrics history-metrics">
          <view class="metric"><text>Statement control total</text><strong id="history-total">${{ amount(period.totalValue, period.totalDisplay) }}</strong><span>Workbook controls with current inputs</span></view>
          <view class="metric"><text>Calculated room allocation</text><strong id="history-allocated-total">${{ amount(period.allocatedTotalValue, period.allocatedTotalDisplay) }}</strong><span>{{ period.rooms.length }} named rooms · before payable-cent reconciliation</span></view>
        </view>
        <view id="imported-period-status" class="imported-status"><span class="badge neutral">{{ period.bills.length }} charges</span><span class="badge">{{ readyInvoices.length }} invoices ready</span><span class="badge warning">{{ invoices.length-finalizedCount-readyInvoices.length }} need review</span><span class="badge neutral">{{ lockedCount }} charges finalized</span><span class="badge warning">{{ missingPayments }} payments not recorded</span></view>
        <view class="panel historical-bills">
          <view class="section-heading"><h2>Statement categories</h2><span class="muted small">{{ period.bills.length }} categories</span></view>
          <view class="category-head" aria-hidden="true"><span>Category</span><span>Recorded amount × multiplier</span><span>Allocation amount</span><span></span></view>
          <navigator v-for="item in period.bills" :key="item.id" :id="'history-bill-'+item.category" :url="detailUrl(item)" class="category-row">
            <strong class="category-name">{{ labels[item.category] }}</strong><span class="category-basis">{{ item.amount }} × {{ item.multiplier }}</span><span class="category-value money">${{ amount(item.amountValue, item.amountDisplay) }}<span v-if="item.amountValue < 0" class="credit-label">Credit</span></span><span class="category-next" aria-label="View category details">View →</span>
          </navigator>
        </view>
        <view v-if="!period.error" id="history-room-breakdown" class="panel room-breakdown">
          <view class="section-heading"><h2>Everyone’s room charges</h2><navigator class="text-link" url="/pages/attendance/index">Attendance →</navigator></view>
          <p class="muted small">Residents and rooms follow this statement’s roster. Shared-room allocations stay combined here; reviewed provider invoices show their individual payable shares below.</p>
          <view class="table-scroll history-matrix-wrap" tabindex="0" aria-label="Room charge table, scroll horizontally to see all categories"><table class="data-table history-matrix"><caption class="sr-only">Room charges for {{ period.periodLabel }}, in SGD</caption><thead><tr><th scope="col">Room / residents</th><th v-for="category in categories" :key="category" scope="col" class="numeric">{{ labels[category] }}</th><th scope="col" class="numeric">Room total</th></tr></thead><tbody><tr v-for="room in period.rooms" :key="room.id"><th scope="row"><strong>{{ room.name }}</strong><span>{{ occupants(room) }}</span></th><td v-for="category in categories" :key="category" class="numeric">{{ amount(room.categoryValues[category], room.categoryDisplays?.[category]) }}</td><td class="numeric"><strong>{{ amount(room.totalValue, room.totalDisplay) }}</strong></td></tr></tbody><tfoot><tr><th scope="row">Allocated subtotal</th><td v-for="category in categories" :key="category" class="numeric">{{ amount(period.bills.find(item => item.category === category)?.amountValue, period.bills.find(item => item.category === category)?.amountDisplay) }}</td><td class="numeric">{{ amount(period.allocatedTotalValue, period.allocatedTotalDisplay) }}</td></tr></tfoot></table></view>
          <view class="history-room-cards"><view v-for="room in period.rooms" :key="room.id" class="history-room-card"><view class="room-card-title"><view><h3>{{ room.name }}</h3><p class="muted small">{{ occupants(room) }}</p></view><strong class="money">${{ amount(room.totalValue, room.totalDisplay) }}</strong></view><span v-if="room.residentIds.length > 1" class="badge neutral">Combined room allocation</span><dl><div v-for="category in categories" :key="category"><dt>{{ labels[category] }}</dt><dd>{{ amount(room.categoryValues[category], room.categoryDisplays?.[category]) }}</dd></div></dl></view></view>
          <p class="muted small">Display-rounded room amounts can differ from the subtotal. Exact-cent payable shares are calculated separately when the provider invoice and named room weights are reviewed.</p>
        </view>
      </template>

      <template v-if="section!=='attendance'&&(section!=='bill-detail'||bill)">
       <view class="section-heading"><h2>Provider invoices</h2><span class="muted small">{{ shownInvoices.length }} invoices in this view</span></view>
       <ImportedInvoiceReview v-for="invoice in shownInvoices" :key="invoice.id" :view="view" :period="period" :invoice="invoice" :owner="owner" v-bind="editorProps" @editing="editorChanged" />
       <view v-if="owner&&(readyInvoices.length||finalization.invoiceIds.length)" id="imported-finalization" class="panel finalization-panel"><h2>Finalize reviewed invoices</h2><p class="muted small">Finalization locks the selected invoice charges and this period’s attendance counts. Other charges remain drafts. A provider payment is still required before anyone owes a reimbursement.</p><button v-for="invoice in readyInvoices" :key="invoice.id" class="finalization-choice" role="checkbox" :aria-checked="finalization.invoiceIds.includes(invoice.id)" @click="toggleFinal(invoice.id,!finalization.invoiceIds.includes(invoice.id))"><span class="check-symbol" aria-hidden="true">{{ finalization.invoiceIds.includes(invoice.id)?'✓':'' }}</span><span>{{ categoryTitle(invoice.categories) }}</span><strong>${{ money(invoice.amountCents) }}</strong></button><view v-if="stale||invalidTargets" class="notice"><p>Saved records changed. Review the current ready invoices before finalizing; no new invoices are added silently.</p><button id="imported-finalization-review" class="btn" @click="reviewFinalization">Review ready invoices</button></view><p v-if="unsaved" class="notice">Save or discard unsaved corrections before finalizing. Drafts retained on another page also need review.</p><p v-else-if="editing" class="notice">Save or close the open correction and invoice-review forms before finalizing.</p><p v-if="finalization.error" class="error" role="alert">{{ finalization.error }}</p><button id="imported-finalize" class="btn btn-primary" :disabled="saving||editing||unsaved||stale||invalidTargets||!finalization.invoiceIds.length" @click="finalize">{{ saving?'Saving…':'Finalize '+finalization.invoiceIds.length+' ready invoices · $'+money(finalTotal) }}</button></view>
      </template>

      <details v-if="section !== 'attendance' && (section !== 'bill-detail' || bill)" class="panel reconciliation-panel">
        <summary>Source totals and rounding differences</summary><p class="muted small">These workbook control differences stay visible. Reviewed invoice totals are reconciled across positive net room allocations before individual payable shares are finalized.</p>
        <view v-for="(adjustment, index) in period.reconciliation?.adjustments || []" :key="index" class="reconciliation-row"><view><strong>{{ categoryTitle(adjustment.categories) }}</strong><span class="muted small">Unallocated invoice difference</span></view><strong class="money">{{ amount(adjustment.value, adjustment.display) }}</strong></view>
        <view v-if="!period.reconciliation?.adjustments?.length" class="muted small">No invoice reconciliation adjustments recorded.</view>
        <view class="reconciliation-total"><strong>Current statement control total</strong><strong class="money">SGD {{ amount(period.totalValue, period.totalDisplay) }}</strong></view>
      </details>

      <details v-if="owner && period.original" id="history-source-details" class="panel history-source">
        <summary>Original workbook values and corrections</summary>
        <p class="muted small">The original Excel file is unchanged. This saved household preserves the imported source and subsequent corrections.</p>
        <view class="source-label"><span class="muted small">Original worksheet label</span><strong id="history-original-label">{{ period.label }}</strong></view>
        <p class="muted small">Any “paid” annotation is retained as a source note. It does not create a provider payment, identify a payer, or create reimbursement debt.</p>
        <h3>Category inputs</h3>
        <view v-for="item in period.bills" :key="item.id" class="source-compare"><strong>{{ labels[item.category] }}</strong><span><span class="muted small">Original amount × multiplier</span>{{ originalBill(item.category)?.amount }} × {{ originalBill(item.category)?.multiplier }}</span><span><span class="muted small">Corrected amount × multiplier</span>{{ item.amount }} × {{ item.multiplier }}</span></view>
        <h3>Attendance counts</h3>
        <view v-for="person in period.roster" :key="person.id" class="source-compare"><strong>{{ person.name }}</strong><span><span class="muted small">Original</span>{{ originalDays(person.id) ?? 'Not recorded' }} days</span><span><span class="muted small">Corrected</span>{{ person.days }} days</span></view>
        <h3>Room allocations</h3>
        <view v-for="room in period.rooms" :key="room.id" class="source-compare"><strong>{{ room.name }}</strong><span><span class="muted small">Original total</span>SGD {{ amount(period.original.rooms.find(item => item.id === room.id)?.totalValue, period.original.rooms.find(item => item.id === room.id)?.totalDisplay) }}</span><span><span class="muted small">Corrected total</span>SGD {{ amount(room.totalValue, room.totalDisplay) }}</span></view>
        <view class="source-totals"><span>Original allocated total <strong>SGD {{ amount(period.original.totalValue, period.original.totalDisplay) }}</strong></span><span>Corrected allocated total <strong>SGD {{ amount(period.allocatedTotalValue, period.allocatedTotalDisplay) }}</strong></span><span>Current statement control total <strong>SGD {{ amount(period.totalValue, period.totalDisplay) }}</strong></span></view>
        <template v-if="period.changes?.length"><h3>Correction record</h3><view v-for="(change, index) in period.changes" :key="index" class="source-change"><strong>{{ change.cell ? 'Cell ' + change.cell : 'Workbook correction' }}</strong><span v-if="change.before != null || change.after != null" class="small">{{ change.before ?? '—' }} → {{ change.after ?? '—' }}</span><p class="muted small">{{ change.reason }}</p></view></template>
        <p v-else class="muted small">No correction entries for this period.</p>
        <template v-if="period.edits?.length"><h3>Saved correction history</h3><view v-for="(edit, index) in period.edits" :key="index" class="source-change"><strong>{{ edit.type==='correctImportedAttendance'?'Attendance correction':edit.type==='updateImportedCharge'?'Charge correction':'Source update' }}</strong><p class="muted small">{{ edit.reason }}</p></view></template>
        <template v-if="period.warnings?.length"><h3>Source notes</h3><p v-for="(warning, index) in period.warnings" :key="index" class="muted small source-note">{{ warning }}</p></template>
      </details>
      <p v-else-if="!owner && period.hasSourceNotes" class="muted small">The household owner can review the original workbook inputs and correction notes.</p>
    </template>
  </view>
</template>

<style scoped>
.imported-status{display:flex;flex-wrap:wrap;gap:8px}.attendance-entry{padding-bottom:18px;border-bottom:1px solid var(--border)}.attendance-entry:last-child{border-bottom:0}.finalization-choice{display:flex;align-items:center;gap:12px;width:100%;min-height:48px;background:transparent;border:0;border-bottom:1px solid var(--border);text-align:left;font:inherit;font-size:14px;padding:12px 0}.finalization-choice>span:nth-child(2){flex:1}.finalization-choice>strong{white-space:nowrap}.check-symbol{display:inline-flex;width:22px;height:22px;flex:0 0 22px;border:1px solid var(--border);border-radius:4px;align-items:center;justify-content:center}.finalization-choice[aria-checked="true"] .check-symbol{background:var(--accent);color:white}.finalization-panel>.btn{margin-top:18px;white-space:normal}.finalization-panel .small{font-size:13px;line-height:1.6}.imported-workspace button:focus-visible{outline:3px solid var(--accent);outline-offset:3px}

.workbook-workspace{min-width:0}.history-heading{margin-bottom:0}.history-heading p{margin-bottom:0}.history-heading .badge{margin-top:8px}.back-link,.text-link{display:flex;align-items:center;min-height:44px;font-size:13px;font-weight:600}.back-link{align-self:flex-start}.history-period-bar{display:flex;align-items:center;justify-content:space-between;gap:24px;margin:0;padding:18px 20px}.history-period-field{flex:1;max-width:500px;margin:0}.history-period-field select{width:100%;text-overflow:ellipsis}.history-period-actions{display:flex;align-items:center;gap:12px;flex-shrink:0;padding-top:22px}.history-period-actions .btn{padding:10px 12px;white-space:nowrap}.period-context{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 18px;margin:0 2px}.period-context strong{font-size:15px}.period-context .muted{font-size:12px}.history-metrics{margin:0;grid-template-columns:repeat(2,minmax(0,1fr))}.workbook-workspace>.panel{margin-bottom:0}.section-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}.section-heading h2{margin:0}.historical-bills{padding-bottom:0}.category-head,.category-row{display:grid;grid-template-columns:minmax(110px,1fr) minmax(160px,1.4fr) minmax(100px,1fr) 65px;gap:18px;align-items:center}.category-head{margin-top:22px;padding:12px 0;font-size:11px;color:var(--muted)}.category-row{min-height:76px;padding:18px 0;border-top:1px solid var(--border);color:var(--ink);font-size:14px}.category-row:hover{background:var(--surface);text-decoration:none}.category-basis{font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums}.category-head>span:nth-child(3),.category-value{text-align:right}.category-value{font-weight:650}.category-next{font-size:12px;color:var(--accent);text-align:right}.credit-label{display:block;font-size:11px;color:var(--muted);font-weight:400;margin-top:4px}.history-matrix-wrap{margin-top:20px;border:1px solid var(--border);border-radius:7px}.history-matrix{min-width:740px}.history-matrix th,.history-matrix td{padding:15px 14px;white-space:nowrap}.history-matrix tbody th{background:white;color:var(--ink);font-size:13px;text-align:left}.history-matrix tbody th span{display:block;font-weight:400;color:var(--muted);font-size:11px;margin-top:4px}.history-matrix tfoot{background:var(--accent-soft);font-weight:650}.history-matrix tfoot th{background:var(--accent-soft);color:var(--ink);font-weight:650}.history-matrix tfoot td{font-size:12px}.history-room-cards{display:none}.reconciliation-row,.room-charge-row,.attendance-record{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:17px 0;border-bottom:1px solid var(--border)}.reconciliation-row:last-child,.room-charge-row:last-child,.attendance-record:last-child{border-bottom:0}.reconciliation-row>view,.room-charge-row>view,.attendance-record>view{min-width:0}.reconciliation-row strong,.room-charge-row strong,.attendance-record strong{font-size:14px}.reconciliation-row span,.room-charge-row span,.attendance-record span{display:block;margin-top:4px}.reconciliation-total{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-top:20px}.reconciliation-total strong{font-size:15px}.detail-total{display:block;font-size:34px;letter-spacing:-.6px;margin-top:20px;font-variant-numeric:tabular-nums}.bill-facts{display:grid;gap:18px;margin:24px 0}.bill-facts dt{font-size:12px;color:var(--muted)}.bill-facts dd{font-size:14px;margin:3px 0 0}.attendance-count{text-align:right;flex-shrink:0}.attendance-count strong{display:block;font-size:22px;font-variant-numeric:tabular-nums}.attendance-count strong span{display:inline;font-size:12px;font-weight:400}.attendance-count .badge{display:inline-flex;font-size:11px}.history-source>summary{font-weight:600}.history-source h3{margin-top:24px}.source-compare{display:grid;grid-template-columns:minmax(100px,.9fr) repeat(2,minmax(0,1fr));gap:18px;padding:14px 0;border-bottom:1px solid var(--border);font-size:13px}.source-compare>span{font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.source-compare>span>span{display:block;margin-bottom:4px;font-size:11px}.source-totals{display:flex;gap:20px;flex-wrap:wrap;margin-top:24px;font-size:13px}.source-totals strong{display:block;font-variant-numeric:tabular-nums;margin-top:5px}.source-change{padding:13px 0;border-bottom:1px solid var(--border);font-size:13px}.source-change>span{display:block;margin-top:5px;overflow-wrap:anywhere}.source-change p{margin-bottom:0;overflow-wrap:anywhere}.source-label{display:flex;flex-direction:column;gap:5px;margin-top:18px;overflow-wrap:anywhere}.source-label strong{font-size:14px}.source-note{overflow-wrap:anywhere}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
@media(max-width:1100px){.history-period-bar{display:block}.history-period-field{max-width:none}.history-period-actions{justify-content:space-between;padding-top:16px}}
@media(max-width:700px){.history-matrix-wrap{display:none}.history-room-cards{display:block}.history-room-card{padding:20px 0;border-bottom:1px solid var(--border)}.history-room-card:last-child{border:0;padding-bottom:4px}.room-card-title{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.room-card-title>view{min-width:0}.room-card-title h3{font-size:15px;margin:0}.room-card-title p{margin:4px 0 12px}.room-card-title>strong{font-size:18px}.history-room-card>.badge{font-size:10px;margin-bottom:12px}.history-room-card dl{margin:4px 0 0;display:grid;gap:9px}.history-room-card dl>div{display:flex;justify-content:space-between;gap:12px;font-size:13px}.history-room-card dt{color:var(--muted)}.history-room-card dd{margin:0;font-variant-numeric:tabular-nums}.category-head{display:none}.category-row{grid-template-columns:minmax(0,1fr) auto;gap:5px 12px;padding:18px 0}.category-row:first-of-type{margin-top:16px}.category-name{grid-column:1;grid-row:1}.category-basis{grid-column:1;grid-row:2;font-size:12px}.category-value{grid-column:2;grid-row:1/3;align-self:center;font-size:16px}.category-next{grid-column:1/-1;text-align:left;margin-top:6px}.historical-bills .section-heading{margin-bottom:16px}.room-breakdown .section-heading{gap:0}.source-compare{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 12px}.source-compare>strong{grid-column:1/-1}.history-heading .badge{margin:0}.history-period-bar{padding:16px}.history-period-field select{font-size:13px;padding-left:8px}.history-metrics .metric>strong{font-size:24px}.history-metrics .metric>text{font-size:12px}.history-metrics .metric>span{font-size:11px}.section-heading h2{font-size:18px}.detail-total{font-size:30px}}
@media(max-width:360px){.history-metrics{grid-template-columns:1fr}.history-period-actions{gap:6px}.history-period-actions .btn{font-size:12px;padding:10px}.period-context strong{font-size:13px}.period-context .muted{font-size:11px}.history-period-field select{font-size:12px}.reconciliation-total{align-items:flex-start}.room-card-title>strong{font-size:16px}.history-heading .muted{font-size:12px}}
</style>
