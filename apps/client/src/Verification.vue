<script setup>
import { ref, computed, onMounted } from 'vue';
import { createDraft } from './model.js';
import DateField from './DateField.vue';
import { allocationOptions, statusDescriptions, helpText } from './option-copy.js';
import { categories, methods, money, compareWorkbook, createBillingDraft, billingPreview, settlementPreview, reconciliationPreview } from './verification-model.js';
const rows = ref([]), selected = ref(0), mode = ref('workbook'), loadError = ref(''), loading = ref(true);
const workbook = ref(createDraft()), source = computed(() => rows.value[selected.value] || null);
const corrected = ref(true), audit = ref(null);
const edited = computed(() => source.value && JSON.stringify(workbook.value) !== JSON.stringify(corrected.value ? source.value.corrected.input : source.value.input));
const invoiceControl = computed(() => corrected.value && source.value && !edited.value
  ? reconciliationPreview(workbook.value, source.value.corrected.invoices) : null);
const billing = ref(createBillingDraft(workbook.value)), payments = ref([]), transfers = ref([]);
const comparison = computed(() => compareWorkbook(workbook.value, source.value));
const charges = computed(() => billingPreview(billing.value));
const settlement = computed(() => settlementPreview(charges.value.result, payments.value, transfers.value));
const names = ['Shared room', 'Room B', 'Room C'];
const memberIds = computed(() => billing.value.members.map(m => m.id));
function reset() {
  workbook.value = source.value ? JSON.parse(JSON.stringify(corrected.value ? source.value.corrected.input : source.value.input)) : createDraft();
  billing.value = createBillingDraft(workbook.value, source.value); payments.value = []; transfers.value = [];
}
function selectSheet(e) { selected.value = Number(e.detail.value); reset(); }
function choose(obj, key, values, e) { obj[key] = values[Number(e.detail.value)]; }
function addPayment() { payments.value.push({ billId: 'electricity', payerId: memberIds.value[0], amount: '', paidOn: '' }); }
function addTransfer() { transfers.value.push({ billId: 'electricity', fromId: memberIds.value[1], toId: memberIds.value[0], amount: '', paidOn: '', status: 'pending' }); }
onMounted(async () => {
  try {
    if (!import.meta.env.DEV) throw new Error('Private workbook loading is available only in the local development app.');
    const response = await fetch('/__local/workbook', { headers: { 'X-Local-Verification': '1' }, cache: 'no-store' });
    if (!response.ok) throw new Error('Private workbook unavailable. Refresh local extracts and reload.');
    const data = await response.json(); rows.value = data.rows; audit.value = data.reconciliation; reset();
  } catch (e) { loadError.value = e.message; }
  finally { loading.value = false; }
});
</script>

<template>
  <view class="page">
    <text class="eyebrow">LOCAL VERIFICATION · SGD</text>
    <text class="title">Check your household bills</text>
    <view class="notice">Private local preview. Approved corrections are stored locally; your screen edits and payments are not saved or published. Reloading, switching data mode or worksheets resets edits.</view>
    <view v-if="loading" role="status">Loading workbook…</view>
    <view v-if="loadError" class="error" role="alert">{{ loadError }} Showing synthetic example instead.</view>
    <view class="toolbar">
      <view class="field"><text>Workbook worksheet</text><picker id="sheet-picker" :range="rows.map(r => r.label)" :value="selected" @change="selectSheet"><view class="select">{{ source?.label || 'Synthetic example' }} ▾</view></picker></view>
      <button id="reset" @click="reset">Reset selected worksheet</button>
      <button id="data-mode" @click="corrected = !corrected; reset()">{{ corrected ? 'Corrected data — switch to original' : 'Original workbook — switch to corrected' }}</button>
    </view>
    <text id="data-mode-help" class="hint" aria-live="polite">{{ corrected ? helpText.corrected : helpText.original }}</text>
    <view class="tabs">
      <button id="workbook-tab" :class="{ active: mode === 'workbook' }" @click="mode = 'workbook'">1. Workbook comparison</button>
      <button id="billing-tab" :class="{ active: mode === 'billing' }" @click="mode = 'billing'">2. Date-based billing</button>
      <button id="settlement-tab" :class="{ active: mode === 'settlement' }" @click="mode = 'settlement'">3. Payments & debts</button>
    </view>
    <view v-if="mode === 'workbook'" class="layout">
      <view class="panel">
        <text class="heading">{{ corrected ? 'Corrected working inputs' : 'Original workbook inputs' }}, editable</text>
        <text class="hint">Original evidence is preserved. Credits are supported here. Edits are hypothetical and disable invoice-control totals until reset.</text>
        <view v-if="source && corrected" id="correction-log" class="notice">
          <text class="heading">Period: {{ source.corrected.periodDays }} days (original {{ source.corrected.originalPeriodDays }})</text>
          <view v-for="change in source.corrected.changes" :key="change.cell">{{ change.cell }}: {{ change.before }} → {{ change.after }} — {{ change.reason }} · source PDF {{ change.sourcePdf }}</view>
          <text v-if="!source.corrected.changes.length">No approved cell changes for this worksheet.</text>
          <view v-for="warning in source.corrected.warnings" :key="warning" class="hint">Unverified: {{ warning }}</view>
        </view>
        <view v-for="key in categories" :key="key" class="row">
          <label class="field">{{ key }} amount<input :id="key + '-amount'" v-model="workbook.bills[key].amount" type="text" /></label>
          <label class="field">Multiplier<input :id="key + '-multiplier'" v-model="workbook.bills[key].multiplier" type="text" /></label>
        </view>
        <text class="heading">Days present</text>
        <view v-for="(room, i) in workbook.rooms" :key="room.id"><label v-for="person in room.residents" :key="person.id" class="field block">{{ names[i] }} · {{ person.id }}<input :id="'days-' + person.id" v-model="person.days" type="text" /></label></view>
      </view>
      <view class="panel">
        <text class="heading">Excel versus recalculation</text>
        <view v-if="comparison.error" class="error" role="alert">{{ comparison.error }}</view>
        <template v-if="comparison.result">
          <view id="comparison-status" class="notice">{{ source ? (comparison.matches ? 'Matches all recorded room and household totals (within 0.000001).' : 'Inputs differ from recorded Excel results. See differences below.') : 'Synthetic data — no Excel comparison.' }}</view>
          <view v-for="(room, i) in comparison.result.rooms" :key="room.id" class="result-row">
            <text class="heading">{{ names[i] }}</text><text class="money">{{ room.total.display }}</text>
            <text v-if="source" class="hint">Excel {{ source.expected.rooms[i].toFixed(2) }} · difference {{ comparison.differences[i].toFixed(6) }}</text>
            <text class="hint">Utilities {{ room.utilities.display }} · Internet {{ room.internet.display }}</text>
          </view>
          <text id="household-total" class="heading">Allocated category subtotal {{ comparison.result.total.display }}</text>
          <view v-if="invoiceControl?.result" id="invoice-control" class="notice">
            <text class="heading">Invoice-reconciled control total {{ invoiceControl.total.display }}</text>
            <text class="hint">Includes unverified internet and any missing-source categories. Not a fully verified payable statement.</text>
            <view v-for="(adjustment, i) in invoiceControl.adjustments" :key="i" class="hint">{{ adjustment.categories.join(' + ') }}: unallocated adjustment {{ adjustment.exact }} SGD ({{ adjustment.value.toFixed(6) }}). Invoice {{ money(source.corrected.invoices[i].amountCents) }}.</view>
            <text class="hint">Room figures above exclude these explicit residuals. No category/member rounding split has been invented; do not use them as final payable balances.</text>
          </view>
          <view v-if="corrected && edited" class="notice">Edited scenario: invoice control is disabled. Reset to restore approved data.</view>
          <text v-if="source" class="hint">Excel household {{ source.expected.total.toFixed(2) }}</text>
          <text class="hint">Person-days {{ comparison.result.personDays }} · Room-days {{ comparison.result.roomDays }}</text>
          <view class="notice">Electricity: maximum days per room. Water/gas: person-days. Refuse: equal rooms. Internet: equal people. Shared room stays combined. Display-rounded totals are not individual payable amounts.</view>
        </template>
      </view>
    </view>
    <view v-if="mode === 'billing'">
      <view class="notice">Excel supplies day counts, not presence dates. No stays are invented. Confirm final invoice amounts below; workbook multipliers are not automatically applied. All listed residents participate in every bill.</view>
      <view class="layout">
        <view class="panel">
          <text class="heading">Bills & methods</text>
          <view v-for="bill in billing.bills" :key="bill.id" class="result-row">
            <text class="heading">{{ bill.category }}</text>
            <text class="hint">Workbook reference: {{ bill.sourceAmount }} × {{ bill.sourceMultiplier }}</text>
            <text v-if="bill.category === 'electricity' && source?.electricityPeriod" class="hint">Dates are an amount-matched invoice-text hint; verify against the invoice.</text>
            <label class="field block">Final invoice amount<input :id="'bill-' + bill.id" v-model="bill.amount" type="text" placeholder="0.00" /></label>
            <view class="row"><DateField :id="'start-'+bill.id" v-model="bill.start" label="Service start" /><DateField :id="'end-'+bill.id" v-model="bill.end" label="Service end" /></view>
            <text>Allocation method</text><picker :id="'method-' + bill.id" :aria-describedby="'method-help-'+bill.id" :range="methods.map(id => allocationOptions[id].label)" :value="methods.indexOf(bill.method)" @change="choose(bill, 'method', methods, $event)"><view class="select">{{ allocationOptions[bill.method].label }} ▾</view></picker>
            <text :id="'method-help-'+bill.id" class="hint" aria-live="polite">{{ allocationOptions[bill.method].description }}</text>
          </view>
        </view>
        <view class="panel">
          <text class="heading">Presence intervals</text><text class="hint">Inclusive dates. Blank end means ongoing. No intervals means zero presence. Room moves are not supported.</text>
          <view v-for="member in billing.members" :key="member.id" class="result-row">
            <text class="heading">{{ member.id }} · {{ member.roomId }}</text>
            <view v-for="(stay, i) in member.stays" :key="i"><view class="row"><DateField :id="'stay-start-'+member.id+'-'+i" v-model="stay.start" label="Presence start" /><DateField :id="'stay-end-'+member.id+'-'+i" v-model="stay.end" label="Presence end" optional /></view><button @click="member.stays.splice(i, 1)">Remove interval</button></view>
            <button :id="'add-stay-' + member.id" @click="member.stays.push({ start: '', end: '' })">Add presence interval</button>
          </view>
          <text class="heading">Shared-room split weights</text><text class="hint">{{ helpText.weights }} Excel does not establish the individual split.</text>
          <view class="row"><label class="field">First occupant<input id="split-a" v-model="billing.splitA" type="text" /></label><label class="field">Second occupant<input id="split-b" v-model="billing.splitB" type="text" /></label></view>
          <button id="rounding" :class="{ active: billing.roundingAccepted }" @click="billing.roundingAccepted = !billing.roundingAccepted">{{ billing.roundingAccepted ? 'Selected' : 'Choose' }}: largest remainder, stable ID ties</button>
          <text id="rounding-help" class="hint">{{ helpText.rounding }}</text>
          <view v-if="charges.error" class="error" role="alert">{{ charges.error }}</view>
          <template v-if="charges.result">
            <text id="payable-total" class="heading">Payable total {{ money(charges.result.totalCents) }}</text>
            <view v-for="member in charges.result.members" :key="member.id" class="result-row">{{ member.id }} <text class="money">{{ money(member.amountCents) }}</text></view>
            <text class="heading">Room totals</text><view v-for="room in charges.result.rooms" :key="room.id" class="result-row">{{ room.id }} <text class="money">{{ money(room.amountCents) }}</text></view>
            <details v-for="bill in charges.result.bills" :key="bill.id"><summary>{{ bill.id }} · {{ bill.method }} · {{ money(bill.amountCents) }}</summary><text class="hint">Denominator {{ bill.denominator }} · service days {{ bill.periodDays }}</text><view v-for="line in bill.lines" :key="line.memberId" class="hint">{{ line.memberId }}: {{ line.eligibleDays }} days · exact {{ line.exactCents }} cents · +{{ line.roundingAdjustmentCents }} cent over floor → {{ money(line.amountCents) }}</view></details>
          </template>
        </view>
      </view>
    </view>
    <view v-if="mode === 'settlement'">
      <view class="notice">Simulation only. No historical payments inferred. Provider entries represent full confirmed payments. This is not an authenticated confirmation workflow.</view>
      <view class="layout">
        <view class="panel">
          <text class="heading">Provider payments</text>
          <view v-for="(payment, i) in payments" :key="i" class="result-row">
            <text>Bill</text><picker :range="categories" @change="choose(payment, 'billId', categories, $event)"><view class="select">{{ payment.billId }} ▾</view></picker>
            <text>Payer</text><picker :range="memberIds" @change="choose(payment, 'payerId', memberIds, $event)"><view class="select">{{ payment.payerId }} ▾</view></picker>
            <label class="field block">Amount<input :id="'payment-amount-' + i" v-model="payment.amount" type="text" /></label><DateField :id="'payment-date-'+i" v-model="payment.paidOn" label="Paid on" /><button @click="payments.splice(i, 1)">Remove payment</button>
          </view><button id="add-payment" @click="addPayment">Add provider payment</button>
          <text class="heading">Reimbursements</text>
          <view v-for="(transfer, i) in transfers" :key="i" class="result-row">
            <text>Bill</text><picker :range="categories" @change="choose(transfer, 'billId', categories, $event)"><view class="select">{{ transfer.billId }} ▾</view></picker>
            <text>From</text><picker :range="memberIds" @change="choose(transfer, 'fromId', memberIds, $event)"><view class="select">{{ transfer.fromId }} ▾</view></picker>
            <text>To</text><picker :range="memberIds" @change="choose(transfer, 'toId', memberIds, $event)"><view class="select">{{ transfer.toId }} ▾</view></picker>
            <label class="field block">Amount<input :id="'transfer-amount-' + i" v-model="transfer.amount" type="text" /></label><DateField :id="'transfer-date-'+i" v-model="transfer.paidOn" label="Paid on" />
            <text>Status</text><picker :id="'transfer-status-'+i" :aria-describedby="'status-help-'+i" :range="['pending', 'confirmed', 'reversed']" :value="['pending', 'confirmed', 'reversed'].indexOf(transfer.status)" @change="choose(transfer, 'status', ['pending', 'confirmed', 'reversed'], $event)"><view class="select">{{ transfer.status }} ▾</view></picker>
            <text :id="'status-help-'+i" class="hint" aria-live="polite">{{ statusDescriptions[transfer.status] }}</text><button @click="transfers.splice(i, 1)">Remove reimbursement</button>
          </view><button id="add-transfer" @click="addTransfer">Add reimbursement</button>
        </view>
        <view class="panel">
          <text class="heading">Outstanding by recipient</text><view v-if="settlement.error" class="error" role="alert">{{ settlement.error }}</view>
          <template v-if="settlement.result">
            <view v-if="!settlement.result.obligations.length" class="notice">No reimbursable debts. Unfunded bills remain charges, not debts to an assumed payer.</view>
            <view v-for="debt in settlement.result.obligations" :key="debt.billId + debt.fromId" class="result-row">{{ debt.fromId }} → {{ debt.toId }} · {{ debt.billId }}<text class="money">{{ money(debt.remainingCents) }}</text></view>
            <text class="heading">Member balances</text><view v-for="member in settlement.result.members" :key="member.id" class="result-row">{{ member.id }}<text class="hint">Charged {{ money(member.chargedCents) }} · unfunded {{ money(member.unfundedCents) }} · owes {{ money(member.owesCents) }} · receivable {{ money(member.receivableCents) }}</text></view>
          </template>
        </view>
      </view>
    </view>
    <details v-if="audit"><summary>Source reconciliation: duplicates and unmatched bills</summary>
      <view v-for="duplicate in audit.duplicates" :key="duplicate.canonicalPdf" class="hint">PDF {{ duplicate.canonicalPdf }} is canonical; copies {{ duplicate.copies.join(', ') }} are not additional bills.</view>
      <view v-for="bill in audit.unmatched" :key="bill.sourcePdf" class="hint">Unmatched PDF {{ bill.sourcePdf }}: {{ bill.start }}–{{ bill.end }}, {{ money(bill.amountCents) }}. {{ bill.status }}.</view>
    </details>
  </view>
</template>

<style scoped>
.page { max-width: 1160px; margin: auto; padding: 28px 18px; color: #20332f; font-family: system-ui, sans-serif; }
.eyebrow { display: block; font-size: 12px; letter-spacing: .1em; color: #49645c; }.title { display: block; font-size: 28px; font-weight: 650; margin: 8px 0 20px; }
.heading { display: block; font-size: 18px; font-weight: 600; margin: 14px 0 10px; }.notice { background: #edf3f0; padding: 14px; margin: 14px 0; line-height: 1.6; border-radius: 6px; }
.hint { display: block; color: #52645e; font-size: 14px; line-height: 1.6; margin: 8px 0; overflow-wrap: anywhere; }
.toolbar, .row, .tabs { display: flex; gap: 12px; align-items: end; flex-wrap: wrap; }.tabs { margin: 20px 0; }.tabs button { flex: 1; min-width: 180px; }
.layout { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; align-items: start; }.panel { border: 1px solid #d3dfd9; background: white; border-radius: 8px; padding: 18px; min-width: 0; }
.field { flex: 1; min-width: 110px; font-size: 14px; }.block { display: block; margin: 12px 0; }
input { border: 1px solid #7d9489; border-radius: 4px; height: 44px; padding: 0 10px; margin: 6px 0 12px; background: #fff; color: #172e24; }
.select { border: 1px solid #7d9489; border-radius: 4px; padding: 12px; margin: 6px 0 12px; min-height: 20px; }
button { font-size: 14px; margin: 8px 0; color: #205d47; background: #edf3f0; padding: 0 14px; min-height: 44px; }button.active { background: #205d47; color: white; }
.result-row { border-bottom: 1px solid #e0e7e3; padding: 12px 0; overflow-wrap: anywhere; }.money { float: right; font-size: 20px; font-weight: 650; }
.error { color: #9a261d; border-left: 3px solid #9a261d; padding: 12px; margin: 12px 0; }details { margin: 16px 0; }summary { cursor: pointer; padding: 10px 0; }
@media(max-width: 760px) { .layout { grid-template-columns: 1fr; }.page { padding: 18px 12px; }.panel { padding: 14px; }.title { font-size: 24px; } }
</style>