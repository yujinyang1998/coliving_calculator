<script setup>
import { computed, defineComponent, h, nextTick, onMounted, onBeforeUnmount, provide, reactive, ref, watch } from 'vue';
import { createBillingUi } from './billing-v3-ui.js';
import WebInput from './WebInput.js';
import MobileDialog from './MobileDialog.vue';
import HouseholdLoading from './HouseholdLoading.vue';
import { billingReadCache } from './billing-v3-read-cache.js';
import { firebaseAuth } from './firebase-auth.js';
import { eligibleDates } from './calendar-selection.js';
import { currentSingaporeMonth, todayInSingapore } from './singapore-date.js';
import { amountCents } from '../../../packages/calculation/manual-billing.js';
import { servicePeriodSuggestions } from './invoice-entry.js';
import { billCategories, createBillingClient, createBillingDraftStore, prepareBillingCommand, createInvoiceComposer,
  invoiceCharge, invoiceComposerErrors, composerCommand, repeatInvoiceComposer, operationalBills, transferAllocations, money } from './billing-v3-client.js';
import { historicalReceiptForms, historicalPublication, newBillingId, billingRoute,
  billingFormKeys, captureBillingFormReviews, acknowledgeBillingFormReviews, acknowledgeSavedBillingForm } from './billing-v3-client.js';

const props = defineProps({ section: { type: String, default: 'home' }, billId: String, invoiceId: String, residentId: String, recipientId: String, action: String });
const emit = defineEmits(['signed-out']);
const api = createBillingClient({ getAccessToken: () => firebaseAuth.getIdToken() });
// Page generations protect assignments as well as cache entries. Navigating away
// must not let an older response replace the newly selected period or member.
let viewGeneration = 0, disposed = false;
const obsolete = () => Object.assign(new Error('An earlier page load was replaced.'), { code: 'OBSOLETE' });
function checkView(generation) { if (disposed || generation !== viewGeneration) throw obsolete(); }
const client = { ...api,
  async read(resource, parameters = {}) {
    const generation = viewGeneration;
    const entry = await billingReadCache.read(resource, parameters, () => resource === 'session' ? api.session() : api.read(resource, parameters));
    checkView(generation); cacheTick.value++;
    return entry.response;
  },
  session: () => client.read('session'),
};
const storage = createBillingDraftStore();
const ui = createBillingUi();
const CalendarAdapter = computed(() => ui.components.calendar), DateField = computed(() => ui.components.date),
  MonthField = computed(() => ui.components.month), ServicePeriodField = computed(() => ui.components.service);
const context = ref(null), periods = ref([]), current = ref({}), attendance = ref([]), balances = ref({}), notices = ref([]), entryBills = ref([]);
const loading = ref(true), saving = ref(false), error = ref(''), storageError = ref(''), success = ref(''), stale = ref(false), initialized = ref(false);
const initializing = ref(true);
const ready = ref(false), viewLoading = ref(false), refreshFailed = ref(false), contentReady = ref(false), cacheTick = ref(0), lastUpdated = ref(0);
const uiLoading = ref(false), uiError = ref('');
const uiRetryAttempted = ref(false);
let detailRevision = null, uiPending = 0;
let billWarmup, billWarmGeneration = 0;
const householdUpdated = ref(false);
let requiredReads = [], viewRoute = billingRoute(props);
const dependenciesFresh = computed(() => {
  cacheTick.value;
  return requiredReads.length > 0 && requiredReads.every(([resource, parameters]) => {
    const entry = billingReadCache.peek(resource, parameters);
    return entry && !entry.stale && entry.response.household.revision === context.value?.household.revision;
  });
});
const readOnly = computed(() => !ready.value || viewLoading.value || refreshFailed.value || uiLoading.value || !!uiError.value || !dependenciesFresh.value);
const lastUpdatedText = computed(() => lastUpdated.value ? new Date(lastUpdated.value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
const reviewLoaded = ref(false);
const active = ref(billingRoute(props).section);
const draft = reactive({ selectedPeriod: '', operationalMonth: currentSingaporeMonth(), composerOpen: false, composer: null,
  attendance: null, attendanceEdits: {}, transfer: null, provider: null, edit: null, imported: null, review: null, amendmentReason: '',
  correction: null, notDue: null, policy: null, checklist: null, historyFrom: '', historyTo: '', away: null, monthChange: null,
  historicalReceipts: [], historicalReviews: [], correctionTiming: 'immediate', pending: null, pendingFields: null, pendingRejected: false });
const retainedForms = computed(() => billingFormKeys.some(key => !!draft[key]) || !!draft.checklist || !!draft.pending);
const errors = ref({}), repeatCandidate = ref(null), showNoticeHistory = ref(false);
const bottomNav = ref(null), bottomHeight = ref(68);
let bottomObserver;
let restoringDraft = false;
const household = computed(() => context.value?.household || {}), members = computed(() => context.value?.members || []);
const actor = computed(() => context.value?.actor), owner = computed(() => !!actor.value && (members.value.find(member => member.id === actor.value)?.role === 'owner' || household.value.primaryOwnerId === actor.value));
const currentMembers = computed(() => members.value.filter(member => member.current !== false && member.active !== false));
const ownName = computed(() => name(actor.value));
const period = computed(() => current.value.period || periods.value.find(row => row.id === draft.selectedPeriod));
const bills = computed(() => current.value.bills || []), invoices = computed(() => [...(current.value.invoices || []),
  ...bills.value.filter(bill => !bill.invoiceId).map(bill => ({ id: bill.id, kind: 'standalone', standalone: true, billingMonth: period.value?.month }))]);
const disabled = computed(() => saving.value || loading.value || readOnly.value || !!household.value.writesPaused);
provide('billingReadOnly', disabled);
provide('billingReadState', { blocked: computed(() => readOnly.value || loading.value || saving.value),
  busy: computed(() => viewLoading.value || loading.value || saving.value), retry: retryLoading });
const dirtyPending = computed(() => !!draft.pending);
const amountTotal = computed(() => (draft.composer?.rows || []).reduce((sum, row) => {
  try { return sum + amountCents(row.amount, (row.useShared ? draft.composer : row.details).taxBasis); } catch { return sum; }
}, 0));
const composerPeople = computed(() => currentMembers.value);
const allEntryBills = computed(() => [...new Map([...entryBills.value, ...bills.value].map(bill => [bill.id, bill])).values()]);
const suggestedPeriods = computed(() => servicePeriodSuggestions(operationalBills(allEntryBills.value, periods.value), draft.composer?.billingMonth));
const calendarDays = computed(() => { try { return eligibleDates(draft.attendance?.start, draft.attendance?.end); } catch { return []; } });
const selectedCalendarDays = computed(() => draft.attendance?.mode === 'present' ? calendarDays.value.filter(date => !draft.attendance.absentDates.includes(date)) : draft.attendance?.absentDates || []);
const historicalCounts = computed(() => (current.value.historicalCounts || current.value.attendance || []).filter(row => row.mode === 'count' && (owner.value || row.memberId === actor.value)));
const outstanding = computed(() => balances.value.obligations || []);
const recipients = computed(() => [...new Set(outstanding.value.filter(row => row.fromId === actor.value && row.remainingCents > 0).map(row => row.toId))]
  .map(id => ({ id, amount: outstanding.value.filter(row => row.fromId === actor.value && row.toId === id).reduce((sum, row) => sum + row.remainingCents, 0), pending: pendingFor(actor.value, id) })));
const owedToYou = computed(() => outstanding.value.filter(row => row.toId === actor.value && row.remainingCents > 0));
const pendingPayments = computed(() => (balances.value.payments || []).filter(row => row.kind !== 'provider' && row.status === 'pending'));
const transferTotal = computed(() => { try { return transferAllocations(draft.transfer?.rows || []).amountCents; } catch { return 0; } });
const reviewShares = computed(() => {
  const sums = {};
  for (const row of draft.review?.calculation || []) for (const [id, amount] of Object.entries(row.shares || {})) sums[id] = (sums[id] || 0) + amount;
  return Object.entries(sums).map(([id, amount]) => ({ id, amount }));
});
const reviewBlockers = computed(() => (draft.review?.blockers || []).filter(blocker => blocker.code !== 'HISTORICAL_RECONCILIATION'));
const nav = [{ key: 'home', label: 'Home' }, { key: 'bills', label: 'Bills' }, { key: 'attendance', label: 'Attendance' }, { key: 'balances', label: 'Balances' }];
const methods = [{ id: 'person-days', label: 'Days present, per person' }, { id: 'room-max-days', label: 'Room maximum days' },
  { id: 'room-union-days', label: 'Days with someone home, per room' }, { id: 'equal-people', label: 'Equal per person' }, { id: 'equal-rooms', label: 'Equal per room' }];
const title = value => String(value || '').replace(/(^|-)([a-z])/g, (_, separator, letter) => `${separator ? ' ' : ''}${letter.toUpperCase()}`);
const SaveFeedback = defineComponent({ setup: () => () => error.value ? h('div', { class: 'notice error', role: 'alert' }, [h('p', error.value),
  ...(draft.pending ? [h('button', { disabled: disabled.value, onClick: () => run(draft.pendingFields) }, 'Retry same save')] : []),
  h('button', { disabled: saving.value || viewLoading.value, onClick: reloadForReview }, 'Reload saved records'),
  ...(stale.value && reviewLoaded.value && (!draft.pending || draft.pendingRejected) ? [h('button', { disabled: disabled.value, onClick: confirmDraftReview }, 'I reviewed my retained entries')] : [])]) : null });
function name(id) { return members.value.find(member => member.id === id)?.name || 'Former household member'; }
function room(id) { return household.value.roomNames?.[id]
  || members.value.filter(member => member.roomId === id && member.current !== false).map(member => member.name).join(' + ') || 'Room not recorded'; }
function childBills(invoice) { return bills.value.filter(bill => invoice.standalone ? bill.id === invoice.id : bill.invoiceId === invoice.id).sort((a, b) => (a.position || 0) - (b.position || 0)); }
function providerFor(target) { return (current.value.payments || []).find(payment => payment.kind === 'provider' && payment.status === 'confirmed' && (target.kind === 'imported' ? payment.invoiceId === target.id : payment.billId === target.id)); }
function pendingFor(from, to) { return (balances.value.payments || []).filter(payment => payment.kind !== 'provider' && payment.status === 'pending' && payment.fromId === from && payment.toId === to).reduce((sum, payment) => sum + payment.amountCents, 0); }
function scope() { return { environment: context.value.environment, householdId: household.value.id, actor: actor.value }; }
function persist() { if (!initialized.value) return; try { storage.save(scope(), draft); storageError.value = ''; } catch (cause) { storageError.value = cause.message; } }
function clearPrivateSession() {
  cancelBillWarmup(); householdUpdated.value = false;
  viewGeneration++; ui.dispose(); billingReadCache.clear(); ready.value = false; contentReady.value = false;
  persist(); initialized.value = false; current.value = {}; periods.value = []; attendance.value = []; balances.value = {}; notices.value = []; entryBills.value = []; context.value = null;
  emit('signed-out');
}
function showError(cause) {
  if (disposed || cause.code === 'OBSOLETE') return;
  error.value = cause.message;
  if ([401, 403].includes(cause.status) || ['AUTH', 'UNAUTHENTICATED', 'EMAIL_UNVERIFIED'].includes(cause.code)) clearPrivateSession();
}
function accept(response) {
  if (context.value && (response.actor !== actor.value || response.household.id !== household.value.id)) throw new Error('Your signed-in household changed. Sign in again; the previous household draft is kept.');
  if (context.value && response.household.revision < household.value.revision) throw new Error('A page returned an older saved revision. Reload before saving; your entries are kept.');
  context.value = response;
  return response.data;
}
async function loadPeriod(query = { periodId: draft.selectedPeriod }) {
  if (!draft.selectedPeriod) { current.value = {}; return; }
  current.value = accept(await client.read('period', query));
}
async function refresh({ invoiceId } = {}) {
  await loadView({ section: active.value, ...(invoiceId ? { periodQuery: { invoiceId } } : {}) });
}
function restoreDraft() {
  if (initialized.value) return;
  try {
    const saved = storage.load(scope());
    if (saved) { captureBillingFormReviews(saved, household.value.revision, { restored: true }); restoringDraft = true; Object.assign(draft, saved); }
  } catch (cause) { storageError.value = cause.message; }
  finally { restoringDraft = false; }
  initialized.value = true;
}
function attendanceParameters() {
  return { memberId: draft.attendance?.memberId || actor.value,
    start: draft.attendance?.start || currentSingaporeMonth() + '-01', end: draft.attendance?.end || todayInSingapore() };
}
function selectDefaultPeriod() {
  if (!periods.value.some(row => row.id === draft.selectedPeriod)) draft.selectedPeriod = periods.value[0]?.id || '';
}
function startupParameters(route) {
  const parameters = { section: route.section };
  if (route.periodQuery) Object.assign(parameters, route.periodQuery);
  else if (draft.selectedPeriod) parameters.periodId = draft.selectedPeriod;
  if (route.section === 'attendance') {
    Object.assign(parameters, attendanceParameters());
    if (route.memberId) parameters.memberId = route.memberId;
    if (!parameters.memberId) delete parameters.memberId;
  }
  return parameters;
}
function requiredUi(route = viewRoute) {
  const names = [];
  if (route.section === 'attendance') names.push('calendar', 'date');
  if (draft.composerOpen && draft.composer || route.addBill || route.action === 'repeat') names.push('date', 'month', 'service');
  if (draft.transfer || draft.provider || draft.away || draft.review?.historicalReconciliationTasks?.length || ['payment', 'funding-mismatch'].includes(route.action)) names.push('date');
  if (draft.monthChange) names.push('month');
  return [...new Set(names)];
}
async function ensureUi(route = viewRoute, { retry = false } = {}) {
  const generation = viewGeneration, names = requiredUi(route);
  if (!names.length) return;
  uiPending++; uiLoading.value = true; uiError.value = '';
  try { await (retry ? ui.retry(names) : ui.ensure(names)); checkView(generation); }
  catch (cause) {
    if (!requiredUi().some(name => names.includes(name))) throw obsolete();
    if (cause.code !== 'OBSOLETE' && generation === viewGeneration && !disposed) uiError.value = 'These controls could not load. Your unfinished entries are kept. Retry loading.';
    throw cause;
  } finally { if (generation === viewGeneration && !disposed) { uiPending--; uiLoading.value = uiPending > 0; } }
}
function applyStartup(data, fresh) {
  if (data.section !== active.value || !Array.isArray(data.billingPeriods) || typeof data.selectedPeriodId !== 'string' || !data.page || typeof data.page !== 'object') throw new Error('This page did not finish loading. Retry loading.');
  periods.value = data.billingPeriods;
  draft.selectedPeriod = data.selectedPeriodId;
  current.value = data.page;
  detailRevision = data.section === 'bills' ? household.value.revision : null;
  if (data.section === 'attendance') applyAttendance(data.page, fresh);
  if (data.section === 'balances') balances.value = data.page;
  if (data.section === 'notifications') notices.value = data.page.notifications || [];
}
function hydrateView(route) {
  const parameters = startupParameters(route), entry = billingReadCache.peek('startup', parameters);
  if (!entry) return false;
  applyStartup(entry.response.data, false);
  requiredReads = [['startup', parameters]];
  lastUpdated.value = entry.fetchedAt;
  return true;
}
function needsRestoredSelection(response, requested, desired, route) {
  if (!route.periodQuery && desired.periodId && desired.periodId !== response.data.selectedPeriodId) return true;
  return route.section === 'attendance' && ['memberId', 'start', 'end'].some(key => {
    const fallback = key === 'memberId' ? response.actor : '';
    return (requested[key] || fallback) !== (desired[key] || fallback);
  });
}
async function loadView(route = viewRoute, { actions = false, retryUi = false, warmBills = true } = {}) {
  cancelBillWarmup();
  const previousRevision = context.value?.household.revision;
  const generation = ++viewGeneration;
  uiPending = 0; uiLoading.value = false;
  ui.cancelWarmup();
  viewRoute = route; active.value = route.section;
  viewLoading.value = true; loading.value = true; refreshFailed.value = false; error.value = ''; success.value = ''; uiError.value = '';
  if (context.value && route.section === 'attendance') prepareAttendance(route.memberId || undefined);
  if (context.value) contentReady.value = hydrateView(route);
  const requiredControls = ensureUi(route, { retry: retryUi });
  // Attach the rejection handler immediately while the API is in flight.
  const controlsResult = requiredControls.then(() => null, cause => cause);
  if (!ready.value && contentReady.value) {
    requiredControls.then(() => {
      checkView(generation);
      // A preview can appear while the GET runs; viewLoading still blocks edits.
      ready.value = true;
    }).catch(() => {});
  }
  try {
    let requested = startupParameters(route);
    let response = await client.read('startup', requested);
    accept(response);
    periods.value = response.data.billingPeriods || [];
    restoreDraft(); selectDefaultPeriod();
    if (route.section === 'attendance') prepareAttendance(route.memberId || undefined);
    // Restored dialogs are now known. Download their controls alongside the
    // selection follow-up, rather than waiting for its network round trip.
    const restoredControls = ensureUi(route, { retry: retryUi }).then(() => null, cause => cause);
    const desired = startupParameters(route);
    // Draft keys are known only after authenticated context. A retained choice
    // may need one extra request; never flash the default page in between.
    if (needsRestoredSelection(response, requested, desired, route)) {
      requested = desired;
      response = await client.read('startup', requested); accept(response);
    }
    checkView(generation);
    applyStartup(response.data, true);
    requiredReads = [['startup', requested]];
    cacheTick.value++;
    lastUpdated.value = billingReadCache.peek('startup', requested).fetchedAt;
    const controlFailure = await controlsResult, restoredFailure = await restoredControls;
    if (!ui.isReady(requiredUi(route))) throw restoredFailure || controlFailure || new Error('Controls could not load.');
    await ensureUi(route, { retry: retryUi }); checkView(generation);
    if (actions) {
      await applyRouteActions(route);
      // Route actions are one-time requests. Once handled, closing their form
      // must not keep its optional controls required by later refreshes.
      viewRoute = { section: active.value, ...(route.periodQuery ? { periodQuery: route.periodQuery } : {}), ...(route.memberId ? { memberId: route.memberId } : {}) };
    }
    await ensureUi(route, { retry: retryUi }); checkView(generation);
    cacheTick.value++;
    if (!dependenciesFresh.value) throw new Error('Saved records changed while opening this page. Retry loading before editing.');
    if (Number.isSafeInteger(previousRevision) && household.value.revision > previousRevision) {
      householdUpdated.value = true;
      if (retainedForms.value) { stale.value = true; reviewLoaded.value = true; }
    }
    ready.value = true; contentReady.value = true;
    await nextTick(); checkView(generation);
    if (actions) focusRoute(route);
    ui.warm();
  } catch (cause) {
    if (generation !== viewGeneration || disposed) return;
    refreshFailed.value = true; showError(uiError.value ? new Error(uiError.value) : cause);
  } finally {
    if (generation === viewGeneration && !disposed) {
      loading.value = false; viewLoading.value = false; initializing.value = false; cacheTick.value++;
      if (!refreshFailed.value && warmBills) scheduleBillWarmup();
    }
  }
}
async function initialize() {
  initializing.value = true;
  billingReadCache.bindUser(firebaseAuth.currentUser?.()?.uid || '');
  const remembered = billingReadCache.context();
  if (remembered) {
    context.value = remembered; restoreDraft();
    if (viewRoute.section === 'attendance') prepareAttendance(viewRoute.memberId || undefined);
  }
  await loadView(viewRoute, { actions: true });
}
async function go(page) {
  if (!ready.value || saving.value || !context.value) return;
  if (page === 'attendance') prepareAttendance();
  await loadView({ section: page });
}
async function choosePeriod(event) {
  if (!ready.value || saving.value) return;
  draft.selectedPeriod = event.target.value;
  await loadView({ section: active.value });
}
function completeRetriedCommand(fields) {
  if (fields.type === 'createInvoice') { draft.operationalMonth = fields.invoice.billingMonth; draft.composer = null; draft.composerOpen = false; }
  if (fields.type === 'confirmAttendance' && draft.attendance) draft.attendance.edited = false;
  if (['recordTransfer','recordHistoricalTransfer'].includes(fields.type)) draft.transfer = null;
  if (['recordProviderPayment','correctProviderPayment'].includes(fields.type)) draft.provider = null;
  if (fields.type === 'reviewImportedInvoice') draft.imported = null;
  if (fields.type === 'setPolicy') draft.policy = null;
  if (fields.type === 'updateBill') draft.edit = null;
  if (fields.type === 'resolveChecklist') draft.notDue = null;
  if (fields.type === 'changeInvoiceMonth') draft.monthChange = null;
  if (['confirmHistoricalCount','rejectTransfer','reverseTransfer'].includes(fields.type)) draft.correction = null;
  if (fields.type === 'publishSettlement') { draft.review = null; draft.historicalReceipts = []; draft.historicalReviews = []; draft.amendmentReason = ''; }
}
async function run(fields, after) {
  if (disabled.value) return;
  cancelBillWarmup();
  error.value = ''; success.value = ''; saving.value = true;
  try {
    const retry = !!draft.pending, command = prepareBillingCommand(draft, context.value, fields);
    if (!retry) draft.pendingRejected = false;
    persist();
    const response = await client.commit(actor.value, command);
    if (disposed) return;
    billingReadCache.invalidate(); cacheTick.value++; accept(response);
    const savedInvoiceId = fields.type === 'createInvoice' ? response.data.result?.invoiceId : null;
    acknowledgeSavedBillingForm(draft, fields, response.receipt.revision);
    draft.pending = null; draft.pendingFields = null; draft.pendingRejected = false; stale.value = false; reviewLoaded.value = false;
    if (after) after(response.data.result || {}); else completeRetriedCommand(fields);
    if (savedInvoiceId) active.value = 'bills';
    persist();
    await refresh({ invoiceId: savedInvoiceId });
    success.value = 'Saved to the shared household.';
    if (savedInvoiceId) {
      await nextTick();
      const heading = document.getElementById(`v3-invoice-${savedInvoiceId}`);
      heading?.focus(); heading?.scrollIntoView({ block: 'start' });
    }
  } catch (cause) {
    showError(cause); stale.value = cause.code === 'CONFLICT' || cause.status === 409;
    reviewLoaded.value = false;
    if (stale.value && draft.pending) draft.pendingRejected = true;
    if ([400, 422].includes(cause.status)) { draft.pending = null; draft.pendingFields = null; persist(); }
  }
  finally { saving.value = false; }
}
async function reloadForReview() {
  const priorError = error.value;
  loading.value = true; reviewLoaded.value = false;
  try { await refresh(); if (!refreshFailed.value) { error.value = priorError || 'Review your retained entries before continuing.'; stale.value = true; reviewLoaded.value = true; success.value = 'Saved records reloaded. Your entries are retained. Review them before preparing a new submission.'; } }
  catch (cause) { showError(cause); } finally { loading.value = false; }
}
function confirmDraftReview() {
  if (!reviewLoaded.value || draft.pending && !draft.pendingRejected) return;
  acknowledgeBillingFormReviews(draft, household.value.revision);
  draft.pending = null; draft.pendingFields = null; draft.pendingRejected = false; draft.review = null; stale.value = false; reviewLoaded.value = false; error.value = ''; householdUpdated.value = false; persist();
}
async function loadEntryPeriods(month) {
  const matching = periods.value.filter(row => row.month === month && row.id !== draft.selectedPeriod);
  const fresh = [];
  for (const target of matching) {
    fresh.push(...(accept(await periodDetails(target.id)).bills || []));
    cacheTick.value++;
    if (!dependenciesFresh.value) throw new Error('Saved records changed while loading bill suggestions. Reload and review your retained entries before continuing.');
  }
  if (!dependenciesFresh.value) throw new Error('Reload and review saved records before opening this form.');
  entryBills.value = fresh;
}
async function periodDetails(periodId) {
  const detailed = billingReadCache.peek('period', { periodId });
  if (detailed && !detailed.stale && detailed.response.household.revision === household.value.revision) return detailed.response;
  const page = billingReadCache.peek('startup', { section: 'bills', periodId });
  if (page && !page.stale && page.response.household.revision === household.value.revision) return { ...page.response, scope: 'period', data: page.response.data.page };
  return client.read('period', { periodId });
}
function cancelBillWarmup() {
  billWarmGeneration++;
  if (!billWarmup) return;
  if (billWarmup.kind === 'frame') cancelAnimationFrame(billWarmup.id);
  else if (billWarmup.kind === 'idle') globalThis.cancelIdleCallback?.(billWarmup.id);
  else clearTimeout(billWarmup.id);
  billWarmup = null;
}
function scheduleBillWarmup() {
  if (!owner.value || active.value !== 'home' || disabled.value || document.visibilityState === 'hidden') return;
  const revision = household.value.revision, generation = billWarmGeneration;
  const uid = firebaseAuth.currentUser?.()?.uid;
  const ids = [...new Set([draft.selectedPeriod, ...periods.value.filter(row => row.month === draft.operationalMonth).map(row => row.id)].filter(Boolean))];
  if (!ids.length) return;
  const current = () => !disposed && generation === billWarmGeneration && active.value === 'home' && !disabled.value && document.visibilityState !== 'hidden';
  const warm = async () => {
    billWarmup = null;
    if (!current()) return;
    try {
      for (const periodId of ids) {
        if (!current()) return;
        const response = await periodDetails(periodId);
        if (disposed || generation !== billWarmGeneration) return;
        if (response.household.revision > revision) {
          householdUpdated.value = true;
          // A newer cache revision invalidates Home. Keep drafts intact and
          // offer review; without a draft, revalidate the visible page safely.
          // Do not chain speculative reads/refreshes during concurrent edits.
          if (!retainedForms.value) await loadView(viewRoute, { warmBills: false });
          return;
        }
      }
    } catch (cause) {
      if (!disposed && firebaseAuth.currentUser?.()?.uid === uid && ([401, 403].includes(cause.status) || ['AUTH', 'UNAUTHENTICATED', 'EMAIL_UNVERIFIED'].includes(cause.code))) showError(cause);
      // Optional network failures leave Home usable; Add Bill retries on demand.
    } finally {
      // A retired Home read can still publish a newer shared-cache revision.
      // Reflect it on the current page without applying the old page selection.
      if (!disposed && firebaseAuth.currentUser?.()?.uid === uid) {
        cacheTick.value++;
        if (billingReadCache.context()?.household.revision > household.value.revision) householdUpdated.value = true;
      }
    }
  };
  billWarmup = { kind: 'frame', id: requestAnimationFrame(() => {
    if (!current()) { billWarmup = null; return; }
    billWarmup = globalThis.requestIdleCallback
      ? { kind: 'idle', id: globalThis.requestIdleCallback(warm, { timeout: 1500 }) }
      : { kind: 'delay', id: setTimeout(warm, 1500) };
  }) };
}
async function ensurePeriodDetails() {
  if (!draft.selectedPeriod || detailRevision === household.value.revision && Array.isArray(current.value.bills)) return;
  current.value = accept(await periodDetails(draft.selectedPeriod));
  detailRevision = household.value.revision;
  cacheTick.value++;
  if (!dependenciesFresh.value) throw new Error('Saved records changed. Reload and review before opening this form.');
}
async function addBill() {
  cancelBillWarmup();
  loading.value = true;
  const controls = ui.ensure(['date', 'month', 'service']).then(() => null, cause => cause);
  try {
    await ensurePeriodDetails();
    if (!draft.composer) {
      await loadEntryPeriods(draft.operationalMonth);
      draft.composer = createInvoiceComposer({ actor: actor.value, members: members.value, bills: allEntryBills.value, periods: periods.value, month: draft.operationalMonth });
    }
    draft.composerOpen = true; active.value = 'bills'; viewRoute = { section: 'bills' }; errors.value = {};
    if (await controls) { uiError.value = 'These controls could not load. Your unfinished entries are kept. Retry loading.'; throw new Error(uiError.value); }
    await ensureUi(viewRoute);
  } catch (cause) { showError(cause); }
  finally { loading.value = false; }
}
async function chooseMonth(month) {
  const form = draft.composer, prior = form.periodSource;
  const replace = !form.start && !form.end || prior?.untouched && form.start === prior.start && form.end === prior.end;
  form.billingMonth = month; draft.operationalMonth = form.billingMonth;
  loading.value = true;
  try {
    await loadEntryPeriods(month);
    if (replace && form.billingMonth === month) {
      const options = servicePeriodSuggestions(operationalBills(allEntryBills.value, periods.value), month);
      form.start = options.length === 1 ? options[0].start : ''; form.end = options.length === 1 ? options[0].end : '';
      form.periodSource = options.length === 1 ? { ...options[0], untouched: true } : null;
    }
  } catch (cause) { showError(cause); }
  finally { loading.value = false; }
}
function usePeriod(option) { Object.assign(draft.composer, { start: option.start, end: option.end, periodSource: { ...option, untouched: true } }); }
function editDates(key, value) { draft.composer[key] = value; if (draft.composer.periodSource) draft.composer.periodSource.untouched = false; }
function togglePerson(form, id) { form.participantIds = form.participantIds.includes(id) ? form.participantIds.filter(value => value !== id) : [...form.participantIds, id]; }
function overrideRow(row) {
  if (row.useShared) row.details = { start: draft.composer.start, end: draft.composer.end, taxBasis: draft.composer.taxBasis, participantIds: [...draft.composer.participantIds] };
  row.useShared = !row.useShared;
}
async function saveInvoice() {
  errors.value = invoiceComposerErrors(draft.composer);
  if (Object.keys(errors.value).length) {
    error.value = Object.values(errors.value)[0]; await nextTick();
    const control = document.querySelector('.v3-shell [aria-invalid="true"]');
    (control?.matches('input,select,button') ? control : control?.querySelector('input,select,button'))?.focus(); return;
  }
  await run(composerCommand(draft.composer), () => { draft.operationalMonth = draft.composer.billingMonth; draft.composer = null; draft.composerOpen = false; });
}
async function repeatInvoice(invoice) {
  loading.value = true;
  const controls = ui.ensure(['date', 'month', 'service']).then(() => null, cause => cause);
  try {
    await ensurePeriodDetails();
    let candidate = repeatInvoiceComposer({ invoice, bills: bills.value, presets: household.value.entryPresets || [], actor: actor.value, members: members.value, periods: periods.value });
    await loadEntryPeriods(candidate.billingMonth);
    candidate = repeatInvoiceComposer({ invoice, bills: allEntryBills.value, presets: household.value.entryPresets || [], actor: actor.value, members: members.value, periods: periods.value });
    if (draft.composer) { repeatCandidate.value = candidate; return; }
    draft.composer = candidate; draft.composerOpen = true; active.value = 'bills'; viewRoute = { section: 'bills' };
    if (await controls) { uiError.value = 'These controls could not load. Your unfinished entries are kept. Retry loading.'; throw new Error(uiError.value); }
    await ensureUi(viewRoute);
  } catch (cause) { showError(cause); }
  finally { loading.value = false; }
}
function prepareAttendance(memberId = draft.attendance?.memberId || actor.value) {
  if (draft.attendance?.memberId === memberId) return;
  if (draft.attendance) draft.attendanceEdits[draft.attendance.memberId] = JSON.parse(JSON.stringify(draft.attendance));
  draft.attendance = draft.attendanceEdits[memberId] || { memberId, start: draft.attendance?.start || currentSingaporeMonth() + '-01',
    end: draft.attendance?.end || todayInSingapore(), absentDates: [], mode: 'absent', reason: '', edited: false };
}
function applyAttendance(data, fresh) {
  prepareAttendance();
  attendance.value = data.attendance || [];
  if (!draft.attendance.edited) {
    draft.attendance.absentDates = attendance.value.filter(row => row.mode === 'calendar' && row.present === false).map(row => row.date);
    if (fresh) draft.attendance.reviewedRevision = household.value.revision;
  }
}
async function openAttendance() {
  prepareAttendance();
  applyAttendance(accept(await client.read('attendance', attendanceParameters())), true);
}
async function selectAttendanceMember(memberId) {
  prepareAttendance(memberId);
  await loadView({ section: 'attendance' });
}
async function reloadAttendance() {
  draft.attendance.edited = false;
  await loadView({ section: 'attendance' });
}
function calendarChange(values) { draft.attendance.absentDates = draft.attendance.mode === 'present' ? calendarDays.value.filter(date => !values.includes(date)) : values; draft.attendance.edited = true; }
function attendanceQuick(away) { draft.attendance.absentDates = away ? [...calendarDays.value] : []; draft.attendance.edited = true; }
function applyAway() {
  try {
    const dates = eligibleDates(draft.away.start, draft.away.end);
    if (!dates.length || dates.some(date => !calendarDays.value.includes(date))) throw new Error('Choose an absence interval inside the confirmation range.');
    draft.attendance.absentDates = [...new Set([...(draft.away.homeOtherDays ? [] : draft.attendance.absentDates), ...dates])].sort();
    draft.attendance.edited = true; draft.away = null; error.value = '';
  } catch (cause) { error.value = cause.message; }
}
async function saveAttendance() {
  const form = draft.attendance;
  if (!calendarDays.value.length) { error.value = 'Choose a valid confirmation range of up to 366 days.'; return; }
  await run({ type: 'confirmAttendance', memberId: form.memberId, start: form.start, end: form.end,
    absentDates: form.absentDates.filter(date => calendarDays.value.includes(date)), ...(form.memberId !== actor.value ? { reason: form.reason } : {}) }, () => { form.edited = false; });
}
async function calculate(settlementId) {
  loading.value = true; error.value = '';
  try {
    const response = await client.preview(actor.value, { householdId: household.value.id, throughPeriodId: draft.selectedPeriod, ...(settlementId ? { settlementId } : {}) }); accept(response); draft.review = response.data.review;
    if (!draft.historicalReceipts.length) draft.historicalReceipts = historicalReceiptForms(draft.review);
    if (!draft.historicalReviews.length) draft.historicalReviews = (draft.review.historicalReconciliationTasks || []).filter(task => task.existingReceipts?.length)
      .map(task => ({ memberId: task.memberId, invoiceId: task.invoiceId, receiptIds: [], reason: '' }));
  }
  catch (cause) { showError(cause); } finally { loading.value = false; }
}
function addHistoricalReceipt(source) { draft.historicalReceipts.push({ ...source, id: newBillingId('historical-receipt'), paidOn: '', reference: '', reason: '', acknowledgeHistoricalExcess: false, rows: source.rows.map(row => ({ ...row, amount: '' })) }); }
function historicalReviewFor(task) { return draft.historicalReviews.find(row => row.memberId === task.memberId && row.invoiceId === task.invoiceId); }
function toggleReceiptReview(task, id) {
  const row = historicalReviewFor(task); if (!row) return;
  row.receiptIds = row.receiptIds.includes(id) ? row.receiptIds.filter(value => value !== id) : [...row.receiptIds, id];
}
function publish() {
  try {
    const evidence = historicalPublication(draft.historicalReceipts, draft.historicalReviews);
    return run({ type: 'publishSettlement', review: draft.review, ...evidence,
      ...(draft.review.settlementId ? { reason: draft.amendmentReason, timing: draft.correctionTiming } : {}) }, () => {
      draft.review = null; draft.historicalReceipts = []; draft.historicalReviews = [];
    });
  } catch (cause) { error.value = cause.message; }
}
function openTransfer(toId, fromId = actor.value, historical = false) {
  draft.transfer = { toId, fromId, historical, paidOn: historical ? '' : todayInSingapore(), reference: '', reason: '',
    rows: outstanding.value.filter(row => row.fromId === fromId && row.toId === toId && row.remainingCents > 0).map(row => ({ id: row.id, label: obligationLabel(row), billId: row.billId, invoiceId: row.invoiceId, remainingCents: row.remainingCents, amount: (row.remainingCents / 100).toFixed(2) })) };
}
function saveTransfer() {
  try {
    const form = draft.transfer, allocated = transferAllocations(form.rows);
    return run({ type: form.historical ? 'recordHistoricalTransfer' : 'recordTransfer', toId: form.toId, paidOn: form.paidOn, reference: form.reference,
      ...(form.historical ? { fromId: form.fromId, reason: form.reason } : {}), ...allocated }, () => { draft.transfer = null; });
  } catch (cause) { error.value = cause.message; }
}
function openProvider(target) {
  const previous = providerFor(target);
  draft.provider = { targetId: target.id, imported: target.kind === 'imported', payerId: previous?.fromId || (target.kind === 'imported' ? '' : actor.value),
    paidOn: previous?.paidOn || '', reference: previous?.reference || '', total: target.amountCents, paymentId: previous?.id || '', reason: '' };
}
function saveProvider() {
  const form = draft.provider;
  return run({ type: form.paymentId ? 'correctProviderPayment' : 'recordProviderPayment',
    ...(form.imported ? { invoiceId: form.targetId } : { billId: form.targetId }), payerId: form.payerId, paidOn: form.paidOn, reference: form.reference,
    ...(form.paymentId ? { paymentId: form.paymentId, reason: form.reason } : {}) }, () => { draft.provider = null; });
}
function openImported(invoice) {
  const ids = [...new Set(childBills(invoice).flatMap(bill => bill.participantIds || []))];
  const groups = [...new Set(ids.map(id => members.value.find(member => member.id === id)?.roomId))].filter(Boolean)
    .map(roomId => ({ roomId, people: ids.filter(id => members.value.find(member => member.id === id)?.roomId === roomId).map(id => ({ id, weight: invoice.roomSplits?.[roomId]?.[id] ?? '' })) }));
  draft.imported = { invoiceId: invoice.id, amount: invoice.amountCents === undefined ? '' : (invoice.amountCents / 100).toFixed(2), groups, reason: '' };
}
function roomSplits(groups) {
  const shared = groups.filter(group => group.people.length > 1);
  if (shared.some(group => group.people.some(person => !/^\d{1,7}$/.test(String(person.weight)) || Number(person.weight)>1000000)
    || !group.people.reduce((sum, person) => sum + Number(person.weight), 0))) throw new Error('Enter a weight for every named occupant, or choose equal shares.');
  return Object.fromEntries(shared.map(group => [group.roomId, Object.fromEntries(group.people.map(person => [person.id, Number(person.weight)]))]));
}
function saveRules() {
  try {
    if (draft.imported) return run({ type: 'reviewImportedInvoice', invoiceId: draft.imported.invoiceId, amountCents: amountCents(draft.imported.amount, 'inclusive'), roomSplits: roomSplits(draft.imported.groups), reason: draft.imported.reason }, () => { draft.imported = null; });
    const needsRooms = ['equal-rooms', 'room-max-days', 'room-union-days'].includes(draft.policy.method);
    return run({ type: 'setPolicy', category: draft.policy.category, policy: { method: draft.policy.method, roomSplits: needsRooms ? roomSplits(draft.policy.groups) : {} } }, () => { draft.policy = null; });
  } catch (cause) { error.value = cause.message; }
}
function saveCorrection() {
  const form = draft.correction;
  if (form.kind === 'count' && !/^\d{1,3}$/.test(form.days)) { error.value = 'Enter a recorded day count, including 0 for no days.'; return; }
  return run(form.kind === 'count' ? { type: 'confirmHistoricalCount', memberId: form.memberId,
    ...(form.sourceBillId ? { sourceBillId: form.sourceBillId } : { periodId: form.periodId }), days: Number(form.days), reason: form.reason }
    : { type: form.type, paymentId: form.paymentId, reason: form.reason }, () => { draft.correction = null; });
}
function obligationLabel(row) { const bill = bills.value.find(item => item.id === row.billId); return row.billLabel || row.label || (bill ? title(bill.category) : row.invoiceId ? 'Earlier provider invoice' : 'Earlier charge'); }
function viewPending() { document.getElementById('v3-pending')?.scrollIntoView({ behavior: 'smooth' }); }
function openPolicy(category) {
  const policy = household.value.policies?.[category] || {};
  draft.policy = { category, method: policy.method || 'person-days', groups: [...new Set(currentMembers.value.map(member => member.roomId))].map(roomId => ({ roomId,
    people: currentMembers.value.filter(member => member.roomId === roomId).map(member => ({ id: member.id, weight: policy.roomSplits?.[roomId]?.[member.id] ?? '' })) })) };
}
function reusablePolicies() {
  if (!draft.policy) return [];
  return billCategories.filter(category => category !== draft.policy.category && draft.policy.groups.filter(group => group.people.length > 1).every(group => {
    const weights = household.value.policies?.[category]?.roomSplits?.[group.roomId];
    return weights && Object.keys(weights).length === group.people.length && group.people.every(person => Object.hasOwn(weights, person.id));
  }));
}
function copyRoomWeights(category) {
  for (const group of draft.policy.groups) for (const person of group.people) person.weight = household.value.policies?.[category]?.roomSplits?.[group.roomId]?.[person.id] ?? person.weight;
}
function noticeText(notice) {
  const data = notice.payload || {};
  if (notice.type === 'attendance-amended') return `${name(data.memberId)}’s attendance was amended.${data.reason ? ` ${data.reason}` : ''}`;
  if (notice.type === 'settlement-published') return 'A settlement is ready. Review your payment instructions in Balances.';
  if (notice.type === 'settlement-amended') return 'A settlement was amended. Earlier payment instructions may be superseded; review the current balance.';
  if (notice.type === 'refund-created') return `A refund obligation of ${money(data.amountCents)} was created.`;
  return `${title(notice.type)}${data.amountCents !== undefined ? ` · ${money(data.amountCents)}` : ''}${data.reason ? ` · ${data.reason}` : ''}`;
}
async function logout() {
  if (saving.value) return;
  clearPrivateSession();
  try { await firebaseAuth.signOut(); } catch (cause) { error.value = cause.message; }
}
async function applyRouteActions(route) {
    if (route.addBill && owner.value && route.action !== 'repeat') await addBill();
    if (route.section === 'balances') {
      if (route.recipientId && !draft.transfer && !['pending', 'receipts', 'history'].includes(route.action)) openTransfer(route.recipientId);
    }
    const targetBill = bills.value.find(row => row.id === props.billId) || bills.value.find(row => row.invoiceId === props.invoiceId);
    const targetInvoice = invoices.value.find(row => row.id === (props.invoiceId || targetBill?.invoiceId));
    if (owner.value && route.action === 'repeat' && targetInvoice) await repeatInvoice(targetInvoice);
    if (owner.value && route.action === 'room-shares' && targetBill) {
      if (targetInvoice?.kind === 'imported') openImported(targetInvoice); else openPolicy(targetBill.category);
    }
    if (owner.value && ['payment', 'funding-mismatch'].includes(route.action) && (targetBill || targetInvoice)) openProvider(targetInvoice?.kind === 'imported' ? targetInvoice : targetBill);
    if (owner.value && route.action === 'review') await calculate();
    if (error.value) throw new Error(error.value);
}
function focusRoute(route) {
    if (route.section === 'balances' && ['pending', 'receipts'].includes(route.action)) viewPending();
    if (props.billId) document.getElementById(`v3-bill-${props.billId}`)?.scrollIntoView({ block: 'center' });
    if (['room-shares', 'funding-mismatch', 'payment'].includes(route.action)) requestAnimationFrame(() => {
      document.querySelector(`${route.action === 'room-shares' ? '#v3-room-shares' : '#v3-provider'} input`)?.focus();
    });
}
function applyRoute() { if (context.value) return loadView(billingRoute(props), { actions: true }); }
function retryLoading() {
  if (uiError.value) uiRetryAttempted.value = true;
  return loadView(viewRoute, { actions: !ready.value, retryUi: true });
}
function reloadControls() {
  persist();
  if (storageError.value) { error.value = 'Keep this page open: your unfinished entries could not be saved in this browser.'; return; }
  globalThis.location?.reload();
}
function foreground() {
  if (document.visibilityState === 'visible' && ready.value && !viewLoading.value && !loading.value && !saving.value) loadView(viewRoute);
}
function backToBills() { if (initializing.value) return; if (globalThis.location?.hash.includes('/pages/')) globalThis.location.hash = '/pages/bills/index'; else go('bills'); }
watch(draft, persist, { deep: true });
watch(() => [...billingFormKeys.map(key => draft[key]), draft.checklist], () => {
  if (!restoringDraft && context.value) captureBillingFormReviews(draft, household.value.revision);
}, { flush: 'sync' });
watch(() => [props.section, props.billId, props.invoiceId, props.residentId, props.recipientId, props.action], applyRoute);
watch(() => requiredUi().join('|'), () => {
  if (!context.value || disposed) return;
  ensureUi().catch(cause => { if (cause.code !== 'OBSOLETE' && uiError.value) showError(new Error(uiError.value)); });
}, { flush: 'sync' });
onMounted(initialize);
onMounted(() => { window.addEventListener('focus', foreground); document.addEventListener('visibilitychange', foreground); });
onMounted(() => {
  if (typeof ResizeObserver === 'undefined') return;
  bottomObserver = new ResizeObserver(() => { bottomHeight.value = Math.ceil(bottomNav.value?.getBoundingClientRect().height || 68); });
  if (bottomNav.value) bottomObserver.observe(bottomNav.value);
});
watch(bottomNav, node => { bottomObserver?.disconnect(); if (node && bottomObserver) bottomObserver.observe(node); });
onBeforeUnmount(() => { disposed = true; viewGeneration++; cancelBillWarmup(); ui.dispose(); bottomObserver?.disconnect(); window.removeEventListener('focus', foreground); document.removeEventListener('visibilitychange', foreground); });
</script>

<template>
  <main v-if="!ready" class="v3-opening" :data-load-state="viewLoading?'loading':'error'" data-content-ready="false">
    <section class="v3-opening-panel">
      <p class="eyebrow">Co-living calculator</p>
      <HouseholdLoading v-if="viewLoading" />
      <template v-else><h1>Household unavailable</h1><p role="alert">{{ error || 'Your household could not finish loading.' }}</p><button @click="retryLoading">Retry loading</button><button v-if="uiError&&uiRetryAttempted" @click="reloadControls">Reload controls</button></template>
      <button @click="logout">Sign out</button>
    </section>
  </main>
  <div v-else class="v3-shell" :data-load-state="viewLoading?'updating':readOnly?'error':'ready'" :data-content-ready="String(contentReady)" :style="{'--v3-nav-height':bottomHeight+'px'}">
    <header class="v3-header"><div><strong>{{ household.name || 'Your household' }}</strong><span v-if="context?.environment==='staging'" class="badge staging">Staging · test copy</span><span v-if="context?.environment==='development'" class="badge staging">Local · fictional household</span></div><div class="header-links"><button @click="go('notifications')" :disabled="saving" aria-label="Open notifications">Notices</button><button @click="go('household')" :disabled="saving">Household</button><button @click="logout" :disabled="saving">Sign out</button></div></header>
    <aside class="v3-sidebar"><p class="muted">{{ actor ? 'Signed in as '+ownName : 'Opening household…' }}</p><button v-for="item in nav" :key="item.key" :class="{selected:active===item.key}" @click="go(item.key)" :disabled="saving" :aria-current="active===item.key?'page':undefined">{{ item.label }}</button><button @click="go('notifications')" :disabled="saving">Notifications</button><button @click="go('household')" :disabled="saving">Household</button></aside>
    <main class="v3-main">
      <button v-if="['bill-detail','invoice-detail'].includes(props.section)" @click="backToBills" :disabled="saving">← Back to bills</button><div class="heading"><div><p class="eyebrow">Shared household</p><h1>{{ title(active) }}</h1></div><button v-if="owner" class="primary" @click="addBill" :disabled="disabled">Add bill</button></div>
      <p v-if="household.writesPaused" class="notice">Saving is temporarily paused for maintenance. Your unfinished entries are kept.</p>
      <p v-if="storageError" class="notice" role="alert">{{ storageError }}</p>
      <div v-if="error" class="notice error" role="alert"><p>{{ error }}</p><div class="actions"><button v-if="draft.pending" @click="run(draft.pendingFields)" :disabled="disabled">Retry same save</button><button @click="reloadForReview" :disabled="disabled">Reload saved records</button><button v-if="stale&&reviewLoaded&&(!draft.pending||draft.pendingRejected)" @click="confirmDraftReview" :disabled="disabled">I reviewed my retained entries</button></div></div>
      <p v-if="success" class="notice success" role="status">{{ success }}</p>
      <div v-if="householdUpdated" class="notice" role="status" aria-live="polite">
        <p>Household data changed. {{ readOnly ? 'Refresh to load the latest values.' : 'The latest values are loaded.' }}<span v-if="retainedForms"> Your unfinished entries are kept. Review them before saving.</span></p>
        <p v-if="draft.pending&&!draft.pendingRejected">An earlier save is unconfirmed. Retry the same save before reviewing changes.</p>
        <button v-if="readOnly" @click="retainedForms ? reloadForReview() : retryLoading()" :disabled="saving||viewLoading">Refresh saved records</button>
        <button v-if="draft.pending" @click="run(draft.pendingFields)" :disabled="disabled">Retry same save</button>
        <button v-else-if="retainedForms&&reviewLoaded&&(!draft.pending||draft.pendingRejected)" @click="confirmDraftReview" :disabled="saving||viewLoading">I reviewed my retained entries</button>
        <button v-if="!readOnly&&!retainedForms" @click="householdUpdated=false">Dismiss</button>
      </div>
      <div v-if="viewLoading||readOnly" class="v3-refresh-message notice">
        <p role="status" aria-atomic="true">{{ viewLoading?'Updating…':'Could not verify the latest values. Editing is unavailable.' }}<span v-if="contentReady&&lastUpdatedText"> Last updated {{ lastUpdatedText }}.</span></p>
        <button v-if="!viewLoading" @click="retryLoading" :disabled="saving">Retry loading</button><button v-if="uiError&&uiRetryAttempted&&!viewLoading" @click="reloadControls" :disabled="saving">Reload controls</button>
      </div>
      <label v-if="['home','bills','attendance'].includes(active)&&periods.length" class="period-picker">Billing period<select aria-label="Billing period" :value="draft.selectedPeriod" @change="choosePeriod" :disabled="saving"><option v-for="item in periods" :key="item.id" :value="item.id">{{ item.label || item.month }} · {{ item.start }}–{{ item.end }}</option></select></label>
      <HouseholdLoading v-if="!contentReady&&viewLoading" message="Loading this page…" />
      <fieldset v-if="contentReady" class="v3-content" :disabled="disabled" :aria-busy="viewLoading">

      <section v-if="['home','bills'].includes(active)&&current.historicalBreakdown" class="card">
        <h2>Recorded household charges</h2>
        <p v-if="!current.historicalBreakdown.ready" class="notice">{{ current.historicalBreakdown.error || 'Some recorded attendance still needs confirmation. These amounts are estimates; they are not payment instructions.' }}</p>
        <p v-else class="muted">Confirmed recorded inputs. Publish a reviewed settlement to create payment instructions.</p>
        <div class="table-wrap"><table><caption>Named room amounts from the Excel-compatible calculation · SGD</caption><thead><tr><th scope="col">Category</th><th v-for="entry in current.historicalBreakdown.rooms" :key="entry.id" scope="col">{{ entry.name }}</th><th scope="col">Calculated total</th></tr></thead><tbody>
          <tr v-for="bill in current.historicalBreakdown.bills" :key="bill.id"><th scope="row">{{ title(bill.category) }}<small class="muted">{{ bill.amount }} × {{ bill.multiplier }}</small></th><td v-for="entry in current.historicalBreakdown.rooms" :key="entry.id">{{ entry.categories[bill.category]?.display ?? 'Incomplete' }}</td><td>{{ bill.calculated?.display ?? 'Incomplete' }}</td></tr>
          <tr><th scope="row">Household total</th><td v-for="entry in current.historicalBreakdown.rooms" :key="entry.id">{{ entry.total?.display ?? 'Incomplete' }}</td><td>{{ current.historicalBreakdown.calculatedTotal?.display ?? 'Incomplete' }}</td></tr>
        </tbody></table></div>
        <p v-if="current.historicalBreakdown.statementTotal">Corrected statement total: SGD {{ current.historicalBreakdown.statementTotal.display }}</p>
        <p>Provider totals {{ money(current.historicalBreakdown.providerTotalCents) }}<span v-if="!current.historicalBreakdown.providerCoverageComplete"> · Some provider totals still need review</span></p>
        <p class="muted">Proposed payable total {{ money(current.historicalBreakdown.proposedPayableTotalCents) }}. Payments are shown separately on each invoice.</p>
        <p v-for="(entry,index) in current.historicalBreakdown.reconciliation" :key="index" class="muted">{{ entry.categories.map(title).join(', ') }} reconciliation difference: SGD {{ entry.display }} · retained, unallocated</p>
      </section>

      <template v-if="active==='home'">
        <section class="overview-grid"><article class="card"><span class="eyebrow">Current period</span><h2>{{ period?.label || 'Start your first bill' }}</h2><p>{{ current.chargeCount ?? bills.length }} charges · {{ current.invoiceCount ?? invoices.length }} invoices</p><button @click="go('bills')" :disabled="saving">Review bills</button></article><article class="card"><span class="eyebrow">Attendance</span><h2>Your calendar</h2><p>Confirm your attendance through a date you choose.</p><button @click="go('attendance')" :disabled="saving">Update attendance</button></article><article class="card"><span class="eyebrow">Payments</span><h2>Who owes whom</h2><p>Recorded transfers stay pending until the recipient confirms.</p><button @click="go('balances')" :disabled="saving">View balances</button></article></section>
        <section class="card"><h2>Expected bills</h2><p class="muted">All earlier periods must also be complete before a settlement can be published.</p><div v-for="item in period?.checklist||[]" :key="item.id" class="list-row"><div><strong>{{ title(item.category) }}</strong><p class="muted">{{ item.status==='bill'?'Bill recorded':item.status==='not-due'?'Not due · '+item.reason:'Waiting for bill' }}</p></div><button v-if="owner&&item.status==='missing'" @click="draft.notDue={periodId:period.id,itemId:item.id,reason:''}" :disabled="disabled||dirtyPending">Not due</button><button v-else @click="go('bills')" :disabled="saving">View</button></div><p v-if="!period?.checklist?.length" class="muted">Set expected categories in Household, then add the paid bills.</p></section>
        <section v-if="owner&&period" class="card"><h2>Review and publish a settlement</h2><p>Calculate all complete, unsettled periods through {{ period.label || period.month }}. Publication sends payment instructions to the household.</p><button class="primary" @click="calculate()" :disabled="disabled||dirtyPending">Calculate split</button></section>
      </template>

      <template v-if="active==='bills'">
        <section v-if="repeatCandidate" class="notice"><h2>Keep your unfinished invoice?</h2><p>Your current entries have not been replaced.</p><div class="actions"><button @click="repeatCandidate=null;draft.composerOpen=true">Continue draft</button><button @click="draft.composer=repeatCandidate;repeatCandidate=null;draft.composerOpen=true">Start repeated invoice</button></div></section>
        <section v-if="draft.composerOpen&&draft.composer" class="card composer">
          <div class="heading"><h2>{{ draft.composer.repeatSourceId?'Repeat invoice':'Add a paid bill' }}</h2><button @click="draft.composerOpen=false">Keep draft and close</button></div>
          <fieldset :disabled="disabled||dirtyPending"><MonthField :model-value="draft.composer.billingMonth" @update:model-value="chooseMonth"/><small v-if="errors.billingMonth" class="error-text">{{ errors.billingMonth }}</small>
            <p v-if="draft.composer.periodSource?.untouched" class="source-note">Using {{ draft.composer.start }}–{{ draft.composer.end }} from this month’s {{ draft.composer.periodSource.categories.join(', ') }} bills. Change the dates below if needed.</p>
            <div v-else-if="suggestedPeriods.length>1" class="actions"><button v-for="option in suggestedPeriods" :key="option.start+option.end" @click="usePeriod(option)">Use {{ option.categories.join(', ') }} · {{ option.start }}–{{ option.end }}</button></div>
            <ServicePeriodField :start="draft.composer.start" :end="draft.composer.end" :billing-month="draft.composer.billingMonth" :error="errors[draft.composer.rows[0]?.id+'-dates']" @update:start="editDates('start',$event)" @update:end="editDates('end',$event)"/>
            <details class="disclosure"><summary>GST {{ draft.composer.taxBasis==='inclusive'?'included':'excluded' }} · {{ draft.composer.participantIds.length }} participants · Change</summary><label class="field">GST<select v-model="draft.composer.taxBasis"><option value="inclusive">Included in amounts</option><option value="exclusive">Add GST</option></select></label><div class="participant-list"><button v-for="person in composerPeople" :key="person.id" :aria-pressed="draft.composer.participantIds.includes(person.id)" @click="togglePerson(draft.composer,person.id)">{{ person.name }} {{ draft.composer.participantIds.includes(person.id)?'✓':'' }}</button></div></details>
            <p v-if="draft.composer.rosterReviewRequired" class="notice">The roster changed. Review each charge’s participants.<button @click="draft.composer.rosterReviewRequired=false">I reviewed the participants</button></p>
            <article v-for="(row,index) in draft.composer.rows" :key="row.id" class="charge-row"><div class="two-columns"><label class="field">Category<select v-model="row.category"><option v-for="category in billCategories" :key="category" :value="category">{{ title(category) }}</option></select></label><label class="field">Amount (SGD)<WebInput v-model="row.amount" aria-label="Amount (SGD)" inputmode="decimal" placeholder="0.00" :aria-invalid="!!errors[row.id+'-amount']" :aria-describedby="errors[row.id+'-amount']?row.id+'-amount-error':undefined"/><small v-if="errors[row.id+'-amount']" :id="row.id+'-amount-error'" class="error-text">{{ errors[row.id+'-amount'] }}</small><button v-if="row.previousAmount&&!row.amount" class="text-button" @click="row.amount=row.previousAmount">Use previous amount · {{ row.previousAmount }}</button></label></div>
              <div class="actions"><button :aria-pressed="row.fixedAmount" @click="row.fixedAmount=!row.fixedAmount">{{ row.fixedAmount?'✓ ':'' }}Fixed amount — reuse next time</button><button @click="overrideRow(row)">{{ row.useShared?'Change details':'Use shared details' }}</button><button v-if="draft.composer.rows.length>1" @click="draft.composer.rows.splice(index,1)">Remove</button></div>
              <div v-if="!row.useShared" class="override"><p class="source-note">This charge uses its own details.</p><button v-if="row.suggestedPeriod&&!row.details.start" @click="row.details.start=row.suggestedPeriod.start;row.details.end=row.suggestedPeriod.end">Use suggested next period · {{ row.suggestedPeriod.start }}–{{ row.suggestedPeriod.end }}</button><ServicePeriodField :id="row.id+'-period'" v-model:start="row.details.start" v-model:end="row.details.end" :billing-month="draft.composer.billingMonth" :error="errors[row.id+'-dates']"/><label class="field">GST<select v-model="row.details.taxBasis"><option value="inclusive">Included</option><option value="exclusive">Add GST</option></select></label><div class="participant-list"><button v-for="person in composerPeople" :key="person.id" :aria-pressed="row.details.participantIds.includes(person.id)" @click="togglePerson(row.details,person.id)">{{ person.name }} {{ row.details.participantIds.includes(person.id)?'✓':'' }}</button></div></div>
              <small v-if="errors[row.id+'-participants']" class="error-text">{{ errors[row.id+'-participants'] }}</small>
            </article>
            <button class="text-button" @click="draft.composer.rows.push(invoiceCharge())">+ Add another charge</button><div class="two-columns"><label class="field">Who paid the provider?<select v-model="draft.composer.payerId"><option v-for="person in members" :key="person.id" :value="person.id">{{ person.name }}{{ person.id===actor?' (I paid)':'' }}</option></select></label><DateField id="v3-invoice-paid" v-model="draft.composer.paidOn" label="Actual payment date" :error="errors.paidOn" recent-shortcuts/></div><details><summary>Add reference (optional)</summary><label class="field">Reference<WebInput v-model="draft.composer.reference"/></label></details>
          </fieldset><div class="sticky-save"><strong>{{ money(amountTotal) }}</strong><button class="primary" @click="saveInvoice" :disabled="disabled||dirtyPending">{{ saving?'Saving…':draft.composer.rows.length>1?'Save invoice':'Save bill' }}</button></div>
        </section>
        <p v-if="!invoices.length&&!bills.length&&!loading" class="card muted">No bills in this period. Add a bill after its provider has been paid.</p>
        <section v-for="invoice in invoices" :key="invoice.id" class="card"><div class="heading"><div><span class="badge">{{ invoice.kind==='imported'?'Excel statement':'New invoice' }}</span><h2 :id="'v3-invoice-'+invoice.id" class="invoice-heading" tabindex="-1">{{ childBills(invoice).map(bill=>title(bill.category)).join(' + ') }}</h2><p class="muted">{{ childBills(invoice).length }} charges · {{ childBills(invoice).filter(bill=>bill.status==='finalized').length }} finalized</p></div><button v-if="owner&&invoice.kind==='ordinary'" @click="repeatInvoice(invoice)" :disabled="disabled||dirtyPending">Repeat invoice</button></div>
          <div v-for="bill in childBills(invoice)" :key="bill.id" :id="'v3-bill-'+bill.id" class="list-row"><div><strong>{{ title(bill.category) }}</strong><p>{{ bill.start&&bill.end?bill.start+'–'+bill.end:'Provider service dates not recorded' }}</p><p v-if="bill.multiplier" class="muted">Recorded amount {{ bill.amount }} × {{ bill.multiplier }}</p><p v-else class="muted">{{ bill.taxBasis==='exclusive'?'GST added':'GST included' }} · {{ bill.status }}</p></div><div class="row-end"><strong>{{ bill.amountCents===undefined?bill.amount:money(bill.amountCents) }}</strong><button v-if="owner" @click="draft.edit={billId:bill.id,amount:String(bill.amount),multiplier:bill.multiplier||'1',imported:bill.sourceKind==='workbook',reason:''}" :disabled="disabled||dirtyPending">Edit</button></div></div>
          <template v-if="invoice.kind==='imported'"><p><strong>Provider total: {{ invoice.amountCents===undefined?'Needs review':money(invoice.amountCents) }}</strong></p><p v-if="providerFor(invoice)">Paid by {{ name(providerFor(invoice).fromId) }} · {{ providerFor(invoice).paidOn || 'Date not recorded' }}</p><p v-else class="muted">Payments not recorded</p><div v-if="owner" class="actions"><button @click="openImported(invoice)" :disabled="disabled||dirtyPending">{{ invoice.reviewed?'Review room shares':'Set provider total and room shares' }}</button><button v-if="!providerFor(invoice)||providerFor(invoice).amountCents!==invoice.amountCents" @click="openProvider(invoice)" :disabled="disabled||dirtyPending">{{ providerFor(invoice)?'Resolve payment mismatch':'Record actual provider payment' }}</button></div></template>
          <template v-else><button v-if="owner&&invoice.kind==='ordinary'&&childBills(invoice).every(bill=>bill.status==='draft')" @click="draft.monthChange={invoiceId:invoice.id,billingMonth:invoice.billingMonth}" :disabled="disabled||dirtyPending">Change invoice billing month</button><div v-for="bill in childBills(invoice)" :key="bill.id+'-paid'" class="muted"><p v-if="providerFor(bill)">{{ title(bill.category) }} paid by {{ name(providerFor(bill).fromId) }} · {{ providerFor(bill).paidOn }}</p><button v-if="owner&&(!providerFor(bill)||providerFor(bill).amountCents!==bill.amountCents)" @click="openProvider(bill)" :disabled="disabled||dirtyPending">{{ providerFor(bill)?'Resolve payment mismatch':'Record provider payment' }} · {{ title(bill.category) }}</button></div></template>
          <details v-if="owner&&invoice.sourceEvidence"><summary>Source and correction explanations</summary><p>{{ invoice.sourceEvidence.reason || invoice.sourceEvidence.note || 'Original source evidence is retained with this invoice.' }}</p><pre>{{ JSON.stringify(invoice.sourceEvidence,null,2) }}</pre></details>
        </section>
        <section v-if="current.calculations?.length" class="card"><h2>Named charge breakdown</h2><p class="muted">Draft estimates until a settlement is published. Provider totals are shown separately above.</p><article v-for="(result,index) in current.calculations" :key="result.billId||result.invoiceId||index"><h3>{{ title(bills.find(bill=>bill.id===result.billId)?.category || invoices.find(invoice=>invoice.id===result.invoiceId)?.kind || 'Charges') }}</h3><p v-if="result.error" class="notice">{{ result.error }}</p><div v-else class="table-wrap"><table><caption>Reconciled shares</caption><thead><tr><th>Resident</th><th>Room</th><th>Charge</th></tr></thead><tbody><tr v-for="(amount,id) in result.shares" :key="id"><td>{{ name(id) }}</td><td>{{ room(members.find(member=>member.id===id)?.roomId) }}</td><td>{{ money(amount) }}</td></tr></tbody><tfoot><tr><th colspan="2">Household total</th><td>{{ money(result.amountCents) }}</td></tr></tfoot></table></div></article></section>
        <section v-if="current.settlements?.length" class="card"><h2>Published settlements</h2><div v-for="settlement in current.settlements" :key="settlement.id" class="list-row"><div><strong>{{ title(settlement.kind) }} · version {{ settlement.version }}</strong><p>{{ settlement.status }}</p></div><button v-if="owner&&settlement.status!=='superseded'" @click="calculate(settlement.id)" :disabled="disabled||dirtyPending">Review amendment</button></div></section>
      </template>

      <template v-if="active==='attendance'&&draft.attendance">
        <section class="card"><h2>Your attendance calendar</h2><p>You confirm a date range once. Bills use it when the owner calculates a settlement.</p><fieldset :disabled="disabled||dirtyPending"><label v-if="owner" class="field">Resident<select aria-label="Resident" :value="draft.attendance.memberId" @change="selectAttendanceMember($event.target.value)"><option v-for="person in members" :key="person.id" :value="person.id">{{ person.name }}</option></select></label><div class="two-columns"><DateField id="v3-attendance-start" v-model="draft.attendance.start" label="Confirm from"/><DateField id="v3-attendance-end" v-model="draft.attendance.end" label="Confirm through (inclusive)"/></div><button @click="reloadAttendance">Load saved attendance for these dates</button><p class="source-note">{{ calendarDays.length-draft.attendance.absentDates.filter(date=>calendarDays.includes(date)).length }} present days in this range. Saving confirms every other day as present.</p><div class="actions"><button @click="attendanceQuick(false)">Home every day</button><button @click="attendanceQuick(true)">Away every day</button><button @click="draft.away={start:'',end:'',homeOtherDays:false}">Mark time away</button></div><label class="field">Calendar shows<select v-model="draft.attendance.mode" aria-label="Calendar shows"><option value="absent">Days away</option><option value="present">Days at home</option></select></label><CalendarAdapter v-if="calendarDays.length" :model-value="selectedCalendarDays" multiple :min="draft.attendance.start" :max="draft.attendance.end" :initial="draft.attendance.start" @update:model-value="calendarChange"/><label v-if="draft.attendance.memberId!==actor" class="field">Reason for owner correction<WebInput v-model="draft.attendance.reason" required/></label><p v-if="draft.attendance.memberId!==actor" class="muted">Changed saved dates will notify {{ name(draft.attendance.memberId) }}.</p></fieldset><button class="primary" @click="saveAttendance" :disabled="disabled||dirtyPending">Save and confirm attendance</button></section>
        <section v-if="historicalCounts.length" class="card"><h2>Recorded Excel day counts</h2><p class="muted">These counts are separate from calendar dates. Numeric values needing review do not imply confirmed attendance.</p><div v-for="row in historicalCounts" :key="row.id" class="list-row"><div><strong>{{ name(row.memberId) }}</strong><p>{{ row.days }} days · {{ row.status==='confirmed'?'Confirmed':'Needs review' }}</p></div><button @click="draft.correction={kind:'count',memberId:row.memberId,periodId:row.periodId,sourceBillId:row.sourceBillId,days:String(row.days),reason:''}" :disabled="disabled||dirtyPending">Review count</button></div></section>
      </template>

      <template v-if="active==='balances'">
        <section class="card"><h2>You owe</h2><p v-if="!recipients.length" class="muted">No outstanding published charges.</p><article v-for="recipient in recipients" :key="recipient.id" class="balance-recipient"><div class="heading"><div><h3>{{ name(recipient.id) }}</h3><strong>{{ money(recipient.amount) }}</strong><p v-if="recipient.pending" class="muted">{{ money(recipient.pending) }} pending confirmation. Outstanding remains unchanged.</p></div><button v-if="recipient.pending>=recipient.amount" class="primary" @click="viewPending">View pending transfer</button><button v-else class="primary" @click="openTransfer(recipient.id)" :disabled="disabled||dirtyPending">{{ recipient.pending?'Record another transfer':'Record transfer' }}</button></div><button v-if="recipient.pending>=recipient.amount" @click="openTransfer(recipient.id)" :disabled="disabled||dirtyPending">Record another transfer</button><details><summary>Bill details</summary><p v-for="obligation in outstanding.filter(row=>row.fromId===actor&&row.toId===recipient.id)" :key="obligation.id">{{ title(obligation.kind) }} · {{ obligationLabel(obligation) }} · {{ money(obligation.remainingCents) }}</p></details></article></section>
        <section class="card"><h2>Owed to you</h2><p v-if="!owedToYou.length" class="muted">No outstanding amounts owed to you.</p><div v-for="obligation in owedToYou" :key="obligation.id" class="list-row"><span>{{ name(obligation.fromId) }} · {{ title(obligation.kind) }}</span><strong>{{ money(obligation.remainingCents) }}</strong></div></section>
        <section id="v3-pending" class="card"><h2>Pending transfers</h2><p v-if="!pendingPayments.length" class="muted">Nothing awaiting confirmation.</p><article v-for="payment in pendingPayments" :key="payment.id" class="payment-row"><strong>{{ name(payment.fromId) }} → {{ name(payment.toId) }} · {{ money(payment.amountCents) }}</strong><p>{{ payment.paidOn }}{{ payment.reference?' · '+payment.reference:'' }}</p><div class="actions"><button v-if="payment.toId===actor" class="primary" @click="run({type:'confirmTransfer',paymentId:payment.id})" :disabled="disabled||dirtyPending">Confirm receipt</button><button v-if="payment.fromId===actor" @click="run({type:'cancelTransfer',paymentId:payment.id})" :disabled="disabled||dirtyPending">Cancel entry</button><button v-if="payment.toId===actor||owner" @click="draft.correction={kind:'payment',type:'rejectTransfer',paymentId:payment.id,reason:''}" :disabled="disabled||dirtyPending">Reject</button></div></article></section>
        <section v-if="owner" class="card"><h2>Reconcile historical repayments</h2><p>Record actual reimbursements for imported invoices only, with their real dates. New bills still require the sender and recipient to confirm separately.</p><div class="two-columns"><label class="field">Sender<select v-model="draft.historyFrom"><option value="" disabled>Choose sender</option><option v-for="person in members" :key="person.id" :value="person.id">{{ person.name }}</option></select></label><label class="field">Recipient<select v-model="draft.historyTo"><option value="" disabled>Choose recipient</option><option v-for="person in members" :key="person.id" :value="person.id">{{ person.name }}</option></select></label></div><button @click="openTransfer(draft.historyTo,draft.historyFrom,true)" :disabled="disabled||dirtyPending||!draft.historyFrom||!draft.historyTo||draft.historyFrom===draft.historyTo">Review historical repayment</button></section>
        <section class="card"><h2>Payment history</h2><article v-for="payment in (balances.payments||[]).filter(row=>row.kind!=='provider'&&row.status!=='pending')" :key="payment.id" class="payment-row"><strong>{{ name(payment.fromId) }} → {{ name(payment.toId) }} · {{ money(payment.amountCents) }}</strong><p>{{ payment.paidOn }} · {{ payment.kind==='owner-reconciled'?'Owner reconciled':title(payment.status) }}</p><details v-if="payment.history?.length"><summary>Correction history</summary><p v-for="(entry,index) in payment.history" :key="index">{{ title(entry.status) }}{{ entry.reason?' · '+entry.reason:'' }}</p></details><button v-if="['confirmed','reconciled'].includes(payment.status)&&(owner||payment.toId===actor)" @click="draft.correction={kind:'payment',type:'reverseTransfer',paymentId:payment.id,reason:''}" :disabled="disabled||dirtyPending">Reverse receipt</button></article></section>
      </template>

      <template v-if="active==='notifications'"><section class="card"><div class="heading"><h2>{{ showNoticeHistory?'Notification history':'Active notices' }}</h2><button @click="showNoticeHistory=!showNoticeHistory">{{ showNoticeHistory?'Show active':'Show history' }}</button></div><p v-if="!notices.some(notice=>showNoticeHistory||!notice.dismissedAt)" class="muted">No notices to review.</p><article v-for="notice in notices.filter(row=>showNoticeHistory||!row.dismissedAt)" :key="notice.id" class="payment-row"><p>{{ noticeText(notice) }}</p><p v-if="notice.currentStatus" class="badge">{{ title(notice.currentStatus) }}</p><details v-if="notice.payload?.changes?.length"><summary>View attendance amendment</summary><p v-for="change in notice.payload.changes" :key="change.date">{{ change.date }} · {{ change.before?'Present':'Absent' }} → {{ change.after?'Present':'Absent' }}</p></details><button v-if="!notice.dismissedAt" @click="run({type:'dismissNotification',notificationId:notice.id})" :disabled="disabled||dirtyPending">Dismiss</button></article></section></template>

      <template v-if="active==='household'"><section class="card"><h2>Residents and responsibility dates</h2><div v-for="person in members" :key="person.id" class="list-row"><div><strong>{{ person.name }}</strong><p>{{ room(person.roomId) }} · {{ person.current===false?'Former resident':title(person.role) }}</p><p class="muted">{{ person.tenancyStart||'Start not recorded' }} → {{ person.tenancyEnd||'Current' }}</p></div></div></section><section class="card"><h2>Expected bills</h2><p class="muted">These categories are used for future billing periods. Existing checklists stay intact.</p><div class="participant-list"><button v-for="category in billCategories" :key="category" :aria-pressed="(draft.checklist||(household.checklistTemplate||billCategories).map(item=>typeof item==='string'?item:item.category)).includes(category)" @click="draft.checklist=[...(draft.checklist||(household.checklistTemplate||billCategories).map(item=>typeof item==='string'?item:item.category))];draft.checklist=draft.checklist.includes(category)?draft.checklist.filter(value=>value!==category):[...draft.checklist,category]" :disabled="!owner||disabled||dirtyPending">{{ title(category) }}</button></div><button v-if="owner" @click="run({type:'setExpectedBills',categories:draft.checklist||billCategories})" :disabled="disabled||dirtyPending">Save expected bills</button></section><section class="card"><h2>Category split rules</h2><p class="muted">Saved rules apply to draft and future bills. Published calculations retain their original snapshots.</p><div v-for="category in billCategories" :key="category" class="list-row"><div><strong>{{ title(category) }}</strong><p>{{ methods.find(method=>method.id===household.policies?.[category]?.method)?.label||'Set a split rule' }}</p></div><button v-if="owner" @click="openPolicy(category)" :disabled="disabled||dirtyPending">Set room shares / rule</button></div></section></template>

      <section v-if="draft.review" class="card review">
        <h2>{{ draft.review.settlementId?'Amendment review':'Settlement review' }}</h2>
        <div v-if="reviewBlockers.length" class="notice"><strong>Not ready to publish</strong><p v-for="(blocker,index) in reviewBlockers" :key="index">{{ periods.find(row=>row.id===blocker.periodId)?.label }} {{ blocker.message }}</p><p>No partial total is presented as a completed settlement.</p></div>
        <template v-else>
          <p>{{ draft.review.periodIds.length }} periods · {{ draft.review.billIds.length }} charges</p>
          <div v-for="row in reviewShares" :key="row.id" class="list-row"><span>{{ name(row.id) }}</span><strong>{{ money(row.amount) }}</strong></div><p><strong>Household total {{ money(draft.review.totalCents) }}</strong></p>
          <section v-if="draft.review.historicalReconciliationTasks?.length" class="override">
            <h3>Review previously repaid bills</h3><p>The household has identified earlier repayments. Enter actual receipts or review an existing receipt before publishing, so those bills do not become duplicate payment requests.</p>
            <article v-for="receipt in draft.historicalReceipts" :key="receipt.id" class="charge-row">
              <h3>{{ name(receipt.fromId) }} → {{ name(receipt.toId) }}</h3><DateField :id="receipt.id+'-date'" v-model="receipt.paidOn" label="Actual receipt date"/>
              <label v-for="row in receipt.rows" :key="row.invoiceId" class="field">{{ periods.find(item=>item.id===row.periodId)?.label || 'Earlier period' }} · calculated share {{ money(row.chargeCents) }}<WebInput v-model="row.amount" inputmode="decimal" placeholder="Actual amount received for this invoice"/></label>
              <label class="field">Reference (optional)<WebInput v-model="receipt.reference"/></label><label class="field">Reconciliation reason<WebInput v-model="receipt.reason"/></label>
              <button :aria-pressed="receipt.acknowledgeHistoricalExcess" @click="receipt.acknowledgeHistoricalExcess=!receipt.acknowledgeHistoricalExcess">{{ receipt.acknowledgeHistoricalExcess?'✓ ':'' }}I reviewed any excess receipt and its separate refund</button><button @click="addHistoricalReceipt(receipt)">Add another actual receipt</button>
            </article>
            <article v-for="task in draft.review.historicalReconciliationTasks.filter(item=>item.existingReceipts?.length)" :key="task.memberId+task.invoiceId" class="charge-row"><h3>Existing receipts from {{ name(task.memberId) }}</h3><button v-for="receipt in task.existingReceipts" :key="receipt.id" :aria-pressed="historicalReviewFor(task)?.receiptIds.includes(receipt.id)" @click="toggleReceiptReview(task,receipt.id)">{{ receipt.paidOn }} · {{ money(receipt.amountCents) }} {{ receipt.reference }}</button><label v-if="historicalReviewFor(task)" class="field">Review reason<WebInput v-model="historicalReviewFor(task).reason"/></label></article>
          </section>
          <template v-if="draft.review.settlementId"><label class="field">Reason for amendment<WebInput v-model="draft.amendmentReason"/></label><label class="field">When should a payment correction take effect?<select v-model="draft.correctionTiming"><option value="immediate">Publish an immediate correction</option><option value="next-settlement">Carry the correction into the next settlement</option></select></label></template>
          <p>Publishing preserves this calculation and notifies the household who to pay. Existing unpaid obligations carry forward once. Recorded repayments keep their history; an overpayment creates a separate refund.</p>
          <button class="primary" @click="publish" :disabled="disabled||dirtyPending||draft.review.revision!==household.revision">Publish settlement</button><p v-if="draft.review.revision!==household.revision" class="notice">Saved details changed. Calculate again before publishing.</p>
        </template><button @click="draft.review=null">Close review</button>
      </section>
      </fieldset>
    </main>
    <nav ref="bottomNav" class="v3-bottom" aria-label="Main navigation"><button v-for="item in nav" :key="item.key" :class="{selected:active===item.key}" :aria-current="active===item.key?'page':undefined" @click="go(item.key)" :disabled="saving">{{ item.label }}</button></nav>

    <MobileDialog :open="!!draft.away" @update:open="value=>{if(!value)draft.away=null}" id="v3-time-away" title="Mark time away"><div class="v3-dialog" v-if="draft.away"><SaveFeedback/><fieldset :disabled="disabled"><DateField v-model="draft.away.start" label="Away from" :min="draft.attendance.start" :max="draft.attendance.end"/><DateField v-model="draft.away.end" label="Away through" :min="draft.attendance.start" :max="draft.attendance.end"/><button :aria-pressed="draft.away.homeOtherDays" @click="draft.away.homeOtherDays=!draft.away.homeOtherDays">{{ draft.away.homeOtherDays?'✓ ':'' }}I was home on all other days</button><p>Your attendance remains a draft until you choose Save and confirm attendance.</p><button class="primary" @click="applyAway">Apply absence interval</button></fieldset></div></MobileDialog>
    <MobileDialog :open="!!draft.monthChange" @update:open="value=>{if(!value)draft.monthChange=null}" id="v3-invoice-month" title="Change invoice billing month"><div class="v3-dialog" v-if="draft.monthChange"><SaveFeedback/><fieldset :disabled="disabled"><MonthField v-model="draft.monthChange.billingMonth"/><p>All charges on this draft invoice move together. Service dates are unchanged.</p><button class="primary" @click="run({type:'changeInvoiceMonth',...draft.monthChange},()=>{draft.monthChange=null})" :disabled="disabled||dirtyPending">Save billing month</button></fieldset></div></MobileDialog>
    <MobileDialog :open="!!draft.transfer" @update:open="value=>{if(!value)draft.transfer=null}" id="v3-transfer" title="Record an actual transfer"><div class="v3-dialog" v-if="draft.transfer"><SaveFeedback/><fieldset :disabled="disabled"><p>{{ name(draft.transfer.fromId) }} → {{ name(draft.transfer.toId) }}</p><p v-if="draft.transfer.historical" class="notice">Owner reconciled · imported invoices only</p><p>Only record money already sent. Pending entries do not reduce outstanding balances.</p><DateField v-model="draft.transfer.paidOn" label="Actual transfer date"/><label class="field">Reference (optional)<WebInput v-model="draft.transfer.reference"/></label><details open><summary>Change amounts or bills</summary><label v-for="row in draft.transfer.rows" :key="row.id" class="field">{{ row.label }} · outstanding {{ money(row.remainingCents) }}<WebInput v-model="row.amount" inputmode="decimal"/></label></details><label v-if="draft.transfer.historical" class="field">Reconciliation reason<WebInput v-model="draft.transfer.reason"/></label><p><strong>Total {{ money(transferTotal) }}</strong></p><button class="primary" @click="saveTransfer" :disabled="disabled||dirtyPending">Save transfer</button></fieldset></div></MobileDialog>
    <MobileDialog :open="!!draft.provider" @update:open="value=>{if(!value)draft.provider=null}" id="v3-provider" title="Record provider payment"><div class="v3-dialog" v-if="draft.provider"><SaveFeedback/><fieldset :disabled="disabled"><p>Full payment {{ money(draft.provider.total) }}. Use the actual payer and date.</p><label class="field">Actual payer<select v-model="draft.provider.payerId"><option value="" disabled>Choose who paid</option><option v-for="person in members" :key="person.id" :value="person.id">{{ person.name }}</option></select></label><DateField v-model="draft.provider.paidOn" label="Actual provider payment date"/><label class="field">Reference (optional)<WebInput v-model="draft.provider.reference"/></label><label v-if="draft.provider.paymentId" class="field">Reason for correcting the payment<WebInput v-model="draft.provider.reason"/></label><button class="primary" @click="saveProvider" :disabled="disabled||dirtyPending">Save provider payment</button></fieldset></div></MobileDialog>
    <MobileDialog :open="!!draft.edit" @update:open="value=>{if(!value)draft.edit=null}" id="v3-edit" title="Amend bill"><div class="v3-dialog" v-if="draft.edit"><SaveFeedback/><fieldset :disabled="disabled"><fieldset :disabled="disabled||dirtyPending"><label class="field">Recorded amount<WebInput v-model="draft.edit.amount" inputmode="decimal"/></label><label v-if="draft.edit.imported" class="field">Multiplier<WebInput v-model="draft.edit.multiplier" inputmode="decimal"/></label><label class="field">Reason<WebInput v-model="draft.edit.reason"/></label><p>Published calculations and payment records stay in history. Review a settlement amendment after saving.</p><button class="primary" @click="run({type:'updateBill',billId:draft.edit.billId,patch:{amount:draft.edit.amount,...(draft.edit.imported?{multiplier:draft.edit.multiplier}:{})},reason:draft.edit.reason},()=>{draft.edit=null})" :disabled="disabled||dirtyPending">Save amendment</button></fieldset></fieldset></div></MobileDialog>
    <MobileDialog :open="!!draft.notDue" @update:open="value=>{if(!value)draft.notDue=null}" id="v3-not-due" title="Mark bill not due"><div class="v3-dialog" v-if="draft.notDue"><SaveFeedback/><fieldset :disabled="disabled"><label class="field">Why is this bill not due?<WebInput v-model="draft.notDue.reason"/></label><button class="primary" @click="run({type:'resolveChecklist',...draft.notDue,status:'not-due'},()=>{draft.notDue=null})" :disabled="disabled||dirtyPending">Save not due</button></fieldset></div></MobileDialog>
    <MobileDialog :open="!!draft.correction" @update:open="value=>{if(!value)draft.correction=null}" id="v3-correction" title="Review correction"><div class="v3-dialog" v-if="draft.correction"><SaveFeedback/><fieldset :disabled="disabled"><label v-if="draft.correction.kind==='count'" class="field">Recorded days for {{ name(draft.correction.memberId) }}<WebInput v-model="draft.correction.days" inputmode="numeric"/></label><label class="field">Reason<WebInput v-model="draft.correction.reason"/></label><button class="primary" @click="saveCorrection" :disabled="disabled||dirtyPending">Save correction</button></fieldset></div></MobileDialog>
    <MobileDialog :open="!!draft.imported||!!draft.policy" @update:open="value=>{if(!value){draft.imported=null;draft.policy=null}}" id="v3-room-shares" title="Review named room shares"><div class="v3-dialog" v-if="draft.imported||draft.policy"><SaveFeedback/><fieldset :disabled="disabled"><label v-if="draft.imported" class="field">Actual combined provider total (SGD)<WebInput v-model="draft.imported.amount" inputmode="decimal"/></label><label v-if="draft.imported" class="field">Reason if changing an earlier review<WebInput v-model="draft.imported.reason"/></label><label v-if="draft.policy" class="field">Split method<select v-model="draft.policy.method"><option v-for="method in methods" :key="method.id" :value="method.id">{{ method.label }}</option></select></label><div v-if="draft.policy" class="actions"><button v-for="category in reusablePolicies()" :key="category" @click="copyRoomWeights(category)">Use room shares from {{ title(category) }}</button></div><p>No shared-room split is assumed. Choose equal shares or enter explicit weights.</p><article v-for="group in (draft.imported||draft.policy).groups" :key="group.roomId" class="charge-row"><h3>{{ room(group.roomId) }}</h3><p v-if="group.people.length===1">{{ name(group.people[0].id) }} · entire room share</p><template v-else><button @click="group.people.forEach(person=>person.weight=1)">Use equal shares</button><label v-for="person in group.people" :key="person.id" class="field">{{ name(person.id) }}’s weight<WebInput v-model="person.weight" inputmode="numeric"/></label></template></article><button class="primary" @click="saveRules" :disabled="disabled||dirtyPending">Save reviewed shares</button></fieldset></div></MobileDialog>
  </div>
</template>

<style scoped>
.v3-opening{min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px 16px;box-sizing:border-box;background:#f5f6f3;color:#213b31;font:16px/1.5 system-ui,sans-serif}.v3-opening-panel{width:100%;max-width:450px;padding:28px;box-sizing:border-box;background:white;border:1px solid #dce3dd;border-radius:14px;text-align:center}.v3-opening button{min-height:44px;padding:10px 16px;margin:8px;border:1px solid #c6d4cb;border-radius:8px;background:#f8faf7;color:#205d47;font:inherit;cursor:pointer}.v3-opening button:focus-visible{outline:3px solid #789b52;outline-offset:3px}.v3-content{border:0;padding:0;margin:0;min-width:0}.v3-refresh-message{margin-bottom:16px}
.invoice-heading:focus{outline:3px solid #789b52;outline-offset:4px;scroll-margin-top:24px}
.v3-dialog{--ink:#213b31;--muted:#65736b;--accent:#205d47;--danger:#a33227;color:var(--ink);font:16px/1.5 system-ui,sans-serif;min-width:0}
:is(.v3-shell,.v3-dialog) :deep(.service-period input){width:100%;max-width:100%;min-width:0;box-sizing:border-box;border:1px solid #b8c9be;border-radius:8px;min-height:44px;background:white}:is(.v3-shell,.v3-dialog) :deep(.service-period .field){display:flex;flex-direction:column;gap:6px;min-width:0}:is(.v3-shell,.v3-dialog) table small{display:block;font-weight:400}
.v3-shell{--ink:#213b31;--muted:#65736b;--accent:#205d47;--danger:#a33227;min-height:100dvh;background:#f5f6f3;color:var(--ink);font:16px/1.5 system-ui,sans-serif;display:grid;grid-template-columns:208px minmax(0,1fr);grid-template-rows:auto 1fr}.v3-header{grid-column:1/-1;display:flex;justify-content:space-between;align-items:center;gap:12px;padding:15px 24px;background:white;border-bottom:1px solid #dce3dd}.v3-header strong{display:block;font-size:18px}.header-links,.actions,.participant-list{display:flex;gap:8px;flex-wrap:wrap}.v3-sidebar{padding:24px 16px;border-right:1px solid #dce3dd}.v3-sidebar>button{display:block;width:100%;text-align:left;margin-bottom:8px}.v3-main{width:100%;max-width:1080px;padding:28px clamp(16px,3vw,40px) 64px;margin:auto;box-sizing:border-box;min-width:0}.heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}.eyebrow{font-size:12px;letter-spacing:.07em;text-transform:uppercase;color:var(--muted);margin:0}:is(.v3-shell,.v3-dialog) h1{font-size:28px;line-height:1.2;margin:4px 0}:is(.v3-shell,.v3-dialog) h2{font-size:20px;line-height:1.35;margin:0 0 12px}:is(.v3-shell,.v3-dialog) h3{font-size:17px;margin:8px 0}:is(.v3-shell,.v3-dialog) p{margin:8px 0}.card{background:white;border:1px solid #dde5df;border-radius:14px;padding:22px;margin-bottom:20px;min-width:0}.overview-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}.overview-grid .card{padding:18px}:is(.v3-shell,.v3-dialog) button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;min-width:44px;padding:10px 14px;border:1px solid #c6d4cb;border-radius:8px;color:var(--accent);background:#f8faf7;cursor:pointer;font:inherit;font-size:14px;line-height:1.4;margin:0;white-space:normal;overflow-wrap:anywhere}:is(.v3-shell,.v3-dialog) button::after{border:0}:is(.v3-shell,.v3-dialog) button.primary,:is(.v3-shell,.v3-dialog) button.selected,:is(.v3-shell,.v3-dialog) button[aria-pressed=true]{background:var(--accent);color:white;border-color:var(--accent)}:is(.v3-shell,.v3-dialog) button:disabled{opacity:.5;cursor:not-allowed}:is(.v3-shell,.v3-dialog) :is(button,input,.v3-native-input,select,summary):focus-visible{outline:3px solid #789b52;outline-offset:3px}:is(.v3-shell,.v3-dialog) .field,.period-picker{display:flex;flex-direction:column;gap:6px;font-size:14px;font-weight:600;margin:12px 0}:is(.v3-shell,.v3-dialog) .v3-native-input,:is(.v3-shell,.v3-dialog) input,:is(.v3-shell,.v3-dialog) select{font:inherit;font-size:16px;line-height:1.5;background:white;border:1px solid #b8c9be;border-radius:8px;padding:10px;min-height:44px;box-sizing:border-box;max-width:100%;min-width:0;width:100%;color:var(--ink);height:auto}:is(.v3-shell,.v3-dialog) input :deep(.uni-input-input){font-size:16px;min-height:24px;height:auto}:is(.v3-shell,.v3-dialog) .v3-native-input[aria-invalid=true]{border-color:var(--danger)}:is(.v3-shell,.v3-dialog) fieldset{border:0;padding:0;margin:0;min-width:0}.period-picker{max-width:550px;margin:0 0 24px}.two-columns{display:grid;grid-template-columns:1fr 1fr;gap:16px}.charge-row,.payment-row,.balance-recipient{padding:14px 0;border-bottom:1px solid #e2e8e3}.charge-row:last-child,.payment-row:last-child{border-bottom:0}.override{background:#f5f8f4;border-radius:8px;padding:14px;margin-top:12px}.source-note,.notice{background:#edf3e8;border-radius:8px;padding:12px;font-size:14px;overflow-wrap:anywhere}.notice.error{background:#fff0e8;color:#8c3528}.notice.success{background:#e8f3e9}.error-text{color:var(--danger);display:block}.muted{color:var(--muted);font-size:14px}.badge{display:inline-block;border-radius:20px;padding:4px 9px;background:#eef2ed;font-size:12px;font-weight:600}.badge.staging{background:#fff0c8;color:#684d16;margin-top:4px}.list-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:13px 0;border-bottom:1px solid #e3e8e3}.list-row>div{min-width:0}.list-row p{font-size:14px;overflow-wrap:anywhere}.row-end{display:flex;align-items:flex-end;flex-direction:column;gap:6px}:is(.v3-shell,.v3-dialog) summary{cursor:pointer;min-height:44px;padding:10px 0;box-sizing:border-box;color:var(--accent)}.disclosure{margin:12px 0}.sticky-save{position:sticky;bottom:0;display:flex;justify-content:space-between;align-items:center;gap:12px;background:white;padding:14px 0 0;border-top:1px solid #d7e1d8;margin-top:20px;z-index:2}.sticky-save strong{font-size:22px}.table-wrap{max-width:100%;overflow:auto}:is(.v3-shell,.v3-dialog) table{border-collapse:collapse;width:100%;font-size:14px}:is(.v3-shell,.v3-dialog) th,:is(.v3-shell,.v3-dialog) td{padding:10px;text-align:left;border-bottom:1px solid #dde4de}:is(.v3-shell,.v3-dialog) td:last-child{text-align:right;font-variant-numeric:tabular-nums}:is(.v3-shell,.v3-dialog) caption{text-align:left;font-size:12px;color:var(--muted)}:is(.v3-shell,.v3-dialog) pre{max-height:260px;overflow:auto;white-space:pre-wrap;font-size:12px;overflow-wrap:anywhere}.v3-bottom{display:none}.review{border-color:#6c947b}:is(.v3-shell,.v3-dialog) .text-button{border:0;background:transparent;padding-left:0}:is(.v3-shell,.v3-dialog) :deep(.mobile-dialog input),:is(.v3-shell,.v3-dialog) :deep(.mobile-dialog select){min-height:44px;font-size:16px}:is(.v3-shell,.v3-dialog) :deep(.p-datepicker table td){padding:0}:is(.v3-shell,.v3-dialog) :deep(.p-datepicker table td>span){width:44px;height:44px}:is(.v3-shell,.v3-dialog) :deep(.p-datepicker){padding:4px;border:0}:is(.v3-shell,.v3-dialog) :deep(.p-datepicker table){font-size:14px}
@media(max-width:900px){.overview-grid{grid-template-columns:1fr}.overview-grid .card{margin-bottom:0}.overview-grid{margin-bottom:20px}}
@media(max-width:600px){.v3-shell{display:block}.v3-header{padding:12px 14px;align-items:flex-start}.v3-header strong{font-size:16px}.header-links{gap:2px;max-width:154px;justify-content:flex-end}.header-links button{font-size:12px;padding:5px 8px}.v3-sidebar{display:none}.v3-main{padding:22px 12px calc(var(--v3-nav-height,68px) + 28px)}:is(.v3-shell,.v3-dialog) h1{font-size:25px}:is(.v3-shell,.v3-dialog) h2{font-size:18px}.card{padding:16px 12px;border-radius:11px}.heading{gap:8px;align-items:flex-start;flex-wrap:wrap}.heading>div{min-width:0}.heading>button{flex-shrink:1;max-width:100%}.two-columns{grid-template-columns:1fr;gap:4px}.list-row{gap:8px}.list-row strong{font-size:14px}.sticky-save{bottom:var(--v3-nav-height,68px);padding:12px 0;background:white;box-shadow:0 -6px 10px #fff}.v3-bottom{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));position:fixed;z-index:10;bottom:0;left:0;right:0;background:white;border-top:1px solid #c9d7cc;padding:7px 6px calc(7px + env(safe-area-inset-bottom));gap:3px}.v3-bottom button{padding:7px 3px;font-size:12px;border:0;background:white;min-height:48px}:is(.v3-shell,.v3-dialog) :deep(.p-datepicker table td>span){width:44px;height:44px}:is(.v3-shell,.v3-dialog) :deep(.p-datepicker-calendar){min-width:308px}:is(.v3-shell,.v3-dialog) :deep(.p-datepicker-header){padding:4px}}
</style>
