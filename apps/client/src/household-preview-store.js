import { ref, computed, watch } from 'vue';
import { identifyDemo, syntheticAccounts } from './demo-login.js';
import { currentSingaporeMonth } from './singapore-date.js';
import { createHouseholdDemo, householdView } from '../../../packages/application/household.js';
import { assertWorkbookDataset, createWorkbookHousehold, projectWorkbookDataset } from '../../../packages/application/workbook-history.js';
import { createPreviewRepository, PreviewStorageError } from './preview-repository.js';
import { reconcileDraft, rebaseEditorDrafts } from './preview-drafts.js';
import { WORKBOOK_DATABASE_NAME, WorkbookSourceError, loadWorkbookDataset, resolveDatasetMode, rememberDatasetMode } from './workbook-dataset-loader.js';
import { collectRecoveryDrafts, createDraftRecoveryCache, recoveryDraftCount, projectEditorDraft, changedDraft, clearAbsentRecoveryMetadata } from './draft-recovery.js';
import { prepareWorkbookState, savedWorkbookAccounts, readBillingSelection, saveBillingSelection } from './workbook-bootstrap.js';
import { usesSharedBackend, controlledCommand } from './runtime-mode.js';
import { createSharedRepository, SharedRepositoryError } from './shared-repository.js';

const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const dev = import.meta.env.DEV;
export const sharedBackend = usesSharedBackend(import.meta.env);
export const stagingEnvironment = ref(false);
export const sessionError = ref(''), sessionErrorCode = ref('');
const sharedView = ref(null);
let tabPreferences;
try { tabPreferences = globalThis.sessionStorage; } catch { /* Optional, unlike household persistence. */ }
export const datasetMode = ref(sharedBackend ? 'workbook' : resolveDatasetMode({ development: dev, search: globalThis.location?.search, hash: globalThis.location?.hash, storage: tabPreferences }));
rememberDatasetMode(datasetMode.value, tabPreferences);
const savedSelection = readBillingSelection(tabPreferences, sharedBackend ? 'shared' : datasetMode.value);
export const historyMode = ref(savedSelection?.mode || (datasetMode.value === 'workbook' ? 'history' : 'new'));
export const selectedHistoryPeriodId = ref(savedSelection?.periodId || '');
export const selectedMonth = ref(savedSelection?.month || currentSingaporeMonth());
export const namedAccounts = ref(datasetMode.value === 'synthetic' ? copy(syntheticAccounts) : []);
export const accountError = ref('');
export const ready = ref(false), loading = ref(false), saving = ref(false);
export const sourceLoading = ref(false), sourceError = ref(''), sourceWarning = ref('');
export const storageError = ref(''), conflict = ref('');
export const activeCommand = ref(null);
const emptyState = () => ({ id: 'uninitialized-household', revision: 0, members: [], residents: [], bills: [], history: [], policies: {}, billPayments: [], reimbursements: [], appliedCommands: [] });
export const state = ref(datasetMode.value === 'synthetic' ? createHouseholdDemo() : emptyState()), actor = ref(null), error = ref(''), notice = ref('');
const workbookDataset = ref(null);
export const member = computed(() => state.value.members.some(m => m.id === actor.value && m.active));
const noView = () => ({ role: null, members: [], bills: [], invoices: [], residents: [], policies: {}, history: [], importedPeriods: [] });
export const view = computed(() => member.value ? sharedBackend ? sharedView.value || noView() : householdView(state.value, actor.value) : noView());
const visibleImportedPeriods = computed(() => sharedBackend ? view.value.importedPeriods || [] : state.value.importedPeriods || []);
export const owner = computed(() => view.value.role === 'owner');
export const historicalView = computed(() => datasetMode.value === 'workbook' && workbookDataset.value && member.value
  ? projectWorkbookDataset(workbookDataset.value, actor.value, state.value) : null);
export const importedView = computed(() => ({ ...view.value, revision: state.value.revision, periods: view.value.importedPeriods || [] }));
export const householdName = computed(() => datasetMode.value === 'workbook' ? state.value.householdName || workbookDataset.value?.profile?.name || 'Household' : 'Demo household');
export const transferTarget = ref(''), transferConfirmed = ref(false);
export const transferCandidates = computed(() => view.value.members.filter(m => m.active && m.id !== actor.value));
export const actorLabels = computed(() => state.value.members.map(m => `${displayName(m.id)} — ${m.id === state.value.primaryOwnerId ? 'primary owner' : m.role}`));
export const drafts = ref({}), attendance = ref({}), attendanceDrafts = ref({}), policy = ref({}), editorDrafts = ref({});
export const newResident = ref({ id: '', name: '', roomId: '' });
export const money = value => (value / 100).toFixed(2);
export const displayName = id => state.value.residents.find(r => r.id === id || r.accountId === id)?.name
  || namedAccounts.value.find(a => a.id === id)?.name
  || visibleImportedPeriods.value.flatMap(period => period.roster || period.baseline?.roster || []).find(person => person.id === id)?.name || id || 'Not recorded';
export const residentName = id => state.value.residents.find(r => r.id === id)?.name || displayName(id);
export const roomName = id => state.value.roomNames?.[id] || workbookDataset.value?.profile?.roomNames?.[id]
  || (id === 'shared' ? 'Shared room' : id?.startsWith('room-') ? `Room ${id.slice(5)}` : id || 'No room');
export const newId = () => globalThis.crypto?.randomUUID?.() || `local-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const initialBill = () => ({ id: `bill-${newId()}`, billingMonth: selectedMonth.value, category: 'water', amount: '', taxBasis: 'inclusive', start: '', end: '', paidOn: '', participantIds: state.value.residents.map(r => r.id), paid: false, paymentStatus: 'unpaid' });
export const newBill = ref(initialBill());
let billBaselines = {}, attendanceBaselines = {}, policyBaselines = {}, editorDefaults = {}, editorBaselines = {}, initialization, repository, recoveryRequired = false, sessionVersion = 0, datasetVersion = 0, loadGeneration = 0;
const draftCache = createDraftRecoveryCache({ storage: tabPreferences });
export const pendingDraftRecovery = ref(null), draftRecoveryError = ref(''), draftRecoveryNeedsReview = ref(false), draftRecoveryKept = ref(false);
let draftRecoveryPaused = false, recoveredDraftRevision = null;
const draftScope = () => actor.value && member.value ? { dataset: sharedBackend ? 'shared' : datasetMode.value, householdId: state.value.id, actorId: actor.value } : null;
export const recoveredDraftCount = computed(() => recoveryDraftCount(pendingDraftRecovery.value?.payload));

function retainUnsubmittedDrafts(options = {}) {
  const scope = draftScope();
  if (!scope || draftRecoveryPaused || !options.force && (saving.value || loading.value) || pendingDraftRecovery.value) return;
  try {
    const payload = collectRecoveryDrafts({ editorDrafts: editorDrafts.value, editorBaselines, billDrafts: drafts.value, billBaselines,
      attendanceDrafts: attendanceDrafts.value, attendanceBaselines, selectedMonth: selectedMonth.value });
    draftRecoveryKept.value = draftCache.write(scope, draftRecoveryNeedsReview.value ? recoveredDraftRevision : state.value.revision, payload);
    draftRecoveryError.value = '';
  } catch (cause) { draftRecoveryKept.value = false; draftRecoveryError.value = cause.message; }
}

function clearRecoveryCache({ household = false } = {}) {
  const scope = draftScope();
  draftRecoveryPaused = true;
  if (scope) try { household ? draftCache.clearHousehold(scope) : draftCache.clear(scope); }
  catch (cause) { draftRecoveryError.value = cause.message; }
  pendingDraftRecovery.value = null; draftRecoveryNeedsReview.value = false; recoveredDraftRevision = null; draftRecoveryKept.value = false;
}

function offerDraftRecovery() {
  draftRecoveryPaused = false; draftRecoveryError.value = '';
  const scope = draftScope();
  if (!scope) return;
  try { pendingDraftRecovery.value = draftCache.read(scope); }
  catch (cause) { draftRecoveryPaused = true; draftRecoveryError.value = cause.message; }
}

export function discardRecoveredDraft() {
  const scope = draftScope();
  if (!scope || saving.value) return false;
  try {
    draftCache.clear(scope); pendingDraftRecovery.value = null; draftRecoveryError.value = ''; draftRecoveryPaused = false;
    retainUnsubmittedDrafts(); return true;
  } catch (cause) { draftRecoveryError.value = cause.message; return false; }
}

export function restoreRecoveredDraft() {
  const pending = pendingDraftRecovery.value;
  if (!pending || !draftScope() || saving.value) return false;
  const stale = pending.revision !== state.value.revision;
  const ownResidentIds = view.value.residents.filter(resident => resident.accountId === actor.value).map(resident => resident.id);
  const assign = (target, source) => { Object.assign(target, copy(source)); if (stale && Object.hasOwn(target, 'revision')) target.recoveryStale = true; };
  for (const [key, draft] of Object.entries(pending.payload.editorDrafts)) {
    if (!owner.value && key.startsWith('imported-')) continue;
    if (!owner.value && (key === 'invoice-composer' || key.startsWith('provider-payment:') || key.startsWith('bill-edit-ui:'))) continue;
    if (!owner.value && key.startsWith('attendance-group:') && !ownResidentIds.some(id => key.startsWith(`attendance-group:${id}:`))) continue;
    if (!Object.hasOwn(editorBaselines, key)) editorBaselines[key] = copy(Object.hasOwn(editorDrafts.value, key) ? editorDrafts.value[key] : {});
    if (!Object.hasOwn(editorDrafts.value, key)) editorDrafts.value[key] = {};
    clearAbsentRecoveryMetadata(key, editorDrafts.value[key], draft);
    assign(editorDrafts.value[key], draft);
    if (key === 'invoice-composer') editorDrafts.value[key].defaultsOpen = false;
    if (key.startsWith('provider-payment:')) editorDrafts.value[key].open = true;
    if (key.startsWith('imported-')) Object.assign(editorDrafts.value[key], { open: true, error: '', errors: {} });
    if (key.startsWith('attendance-group:')) {
      editorDrafts.value[key].showCalendar = true;
      Object.assign(getDraft('attendance-page', { billId: '', residentId: '', groupKey: '' }), { groupKey: key.slice('attendance-group:'.length) });
    }
    if (key.startsWith('reimbursement:')) Object.assign(getDraft('reimbursement-panel', { open: false, toId: '' }), { open: true, toId: key.slice('reimbursement:'.length) });
  }
  for (const [id, draft] of Object.entries(pending.payload.billDrafts)) if (Object.hasOwn(drafts.value, id) && owner.value) assign(drafts.value[id], draft);
  for (const [billId, people] of Object.entries(pending.payload.attendanceDrafts)) for (const [id, draft] of Object.entries(people)) {
    if (Object.hasOwn(attendanceDrafts.value, billId) && Object.hasOwn(attendanceDrafts.value[billId], id)) { assign(attendanceDrafts.value[billId][id], draft); attendance.value[billId][id] = draft.days; }
  }
  if (pending.payload.selectedMonth) selectedMonth.value = pending.payload.selectedMonth;
  recoveredDraftRevision = pending.revision; draftRecoveryNeedsReview.value = stale;
  pendingDraftRecovery.value = null; draftRecoveryPaused = false;
  notice.value = 'Unsubmitted draft restored. Review the form and use its Save action when ready.';
  retainUnsubmittedDrafts(); return true;
}

// Batch reviewedRevision and target IDs deliberately remain frozen. Their own
// review controls still validate changed charges, payments and balances.
export function acknowledgeRecoveredDraftReview() {
  if (!draftRecoveryNeedsReview.value || saving.value) return;
  for (const draft of [...Object.values(editorDrafts.value), ...Object.values(drafts.value), ...Object.values(attendanceDrafts.value).flatMap(Object.values)]) {
    if (draft.recoveryStale) { draft.revision = state.value.revision; delete draft.recoveryStale; }
  }
  draftRecoveryNeedsReview.value = false; recoveredDraftRevision = null;
  retainUnsubmittedDrafts();
}

watch([editorDrafts, drafts, attendanceDrafts, selectedMonth, saving], retainUnsubmittedDrafts, { deep: true, flush: 'post' });
// Flush input already delivered before a reload; no background timer can later
// recreate a cache after logout or a successful save.
globalThis.addEventListener?.('pagehide', retainUnsubmittedDrafts);
watch([historyMode, selectedHistoryPeriodId, selectedMonth], () => saveBillingSelection(tabPreferences, sharedBackend ? 'shared' : datasetMode.value,
  { mode: historyMode.value, periodId: selectedHistoryPeriodId.value, month: selectedMonth.value }), { flush: 'post' });

// Account identity and household identity come from the same selected dataset.
export function loadNamedAccounts() { return initializePreview(); }
export function setHistoryMode(mode) {
  if (!['history', 'new'].includes(mode)) return false;
  historyMode.value = datasetMode.value === 'synthetic' ? 'new' : mode; return true;
}
export function selectHistoryPeriod(id) {
  if (!visibleImportedPeriods.value.some(period => period.id === id)) return false;
  selectedHistoryPeriodId.value = id; historyMode.value = 'history'; return true;
}
function syncAccountRoles() {
  if (sharedBackend) { namedAccounts.value = []; sourceWarning.value = ''; return; }
  if (datasetMode.value === 'workbook' && state.value.importedPeriods?.length) namedAccounts.value = savedWorkbookAccounts(state.value);
  namedAccounts.value = namedAccounts.value.map(account => {
    const membership = state.value.members.find(item => item.id === account.id && item.active);
    return { ...account, role: !membership ? 'no household yet' : account.id === state.value.primaryOwnerId ? 'primary owner' : membership.role };
  });
  const sourceRoster = workbookDataset.value?.profile?.residents;
  sourceWarning.value = datasetMode.value === 'workbook' && sourceRoster && sourceRoster.some(source => {
    const saved = state.value.residents.find(resident => resident.id === source.id);
    return !saved || ['name', 'accountId', 'roomId'].some(key => saved[key] !== source[key]);
  }) ? 'The workbook roster differs from the saved household. Review Household settings before adding new bills. Saved residents were kept.' : '';
}

export function getDraft(key, defaults = {}) {
  if (!Object.hasOwn(editorDefaults, key)) {
    editorDefaults[key] = defaults;
    editorBaselines[key] = copy(typeof defaults === 'function' ? defaults() : defaults);
  }
  if (!Object.hasOwn(editorDrafts.value, key)) {
    editorDrafts.value[key] = copy(editorBaselines[key]);
  }
  return editorDrafts.value[key];
}
export function clearDraft(key) {
  const draft = editorDrafts.value[key], defaults = editorDefaults[key];
  if (!draft) return;
  Object.keys(draft).forEach(field => { delete draft[field]; });
  Object.assign(draft, copy(typeof defaults === 'function' ? defaults() : defaults || {}));
  if (Object.hasOwn(draft, 'revision')) draft.revision = state.value.revision;
  editorBaselines[key] = copy(draft);
}
export function isDraftEdited(key) {
  const current=projectEditorDraft(key,editorDrafts.value[key]);
  return !!current&&changedDraft(current,projectEditorDraft(key,editorBaselines[key])||{});
}

export function hasUnsavedImportedChanges(periodId, invoiceIds) {
  const period = visibleImportedPeriods.value.find(item => item.id === periodId);
  const categories = period?.invoices.filter(invoice => invoiceIds.includes(invoice.id)).flatMap(invoice => invoice.categories) || [];
  return Object.keys(editorDrafts.value).some(key => {
    const targeted = key.startsWith(`imported-count:${periodId}:`)
      || categories.some(category => key === `imported-charge:${periodId}:${category}`)
      || invoiceIds.some(id => key === `imported-invoice:${id}`);
    return targeted && editorDrafts.value[key].edited !== false && isDraftEdited(key);
  });
}

function refresh(command = {}, { reviewExternal = false } = {}) {
  syncAccountRoles();
  const nextBills = {}, nextAttendance = {}, nextPolicies = {};
  for (const bill of view.value.bills) {
    const fresh = { billingMonth: bill.billingMonth, amount: bill.amount, taxBasis: bill.taxBasis, start: bill.start, end: bill.end,
      participantIds: [...(bill.participantIds || Object.keys(bill.attendance))], revision: state.value.revision,
      payment: money(bill.paidCents || 0), paidOn: bill.paidOn || '', reason: '' };
    const touched = command.billId === bill.id || command.billIds?.includes(bill.id)
      || command.type === 'changeInvoiceMonth' && bill.invoiceId === command.invoiceId;
    const resetKeys = touched && command.type === 'editBill' ? Object.keys(command.patch || {})
      : touched && ['correctPayment', 'recordPayment', 'recordInvoicePayment'].includes(command.type) ? ['payment', 'paidOn', 'reason']
      : touched && command.type === 'changeInvoiceMonth' ? ['billingMonth'] : [];
    drafts.value[bill.id] = reconcileDraft(drafts.value[bill.id], billBaselines[bill.id], fresh, { resetKeys, reviewChanges: reviewExternal });
    nextBills[bill.id] = copy(fresh);
    attendance.value[bill.id] ||= {};
    attendanceDrafts.value[bill.id] ||= {};
    nextAttendance[bill.id] = {};
    const visibleIds = new Set([...Object.keys(bill.attendance), ...Object.keys(bill.attendanceEntries || {})]);
    for (const id of Object.keys(attendanceDrafts.value[bill.id])) if (!visibleIds.has(id)) {
      delete attendanceDrafts.value[bill.id][id]; delete attendance.value[bill.id][id];
    }
    for (const id of visibleIds) {
      const entry = bill.attendanceEntries?.[id];
      const freshEntry = { presentDates: [...(entry?.presentDates || [])], status: entry?.status || 'submitted', mode: 'present',
        reason: '', revision: state.value.revision, days: String(bill.attendance[id] ?? ''), periodStart: bill.start, periodEnd: bill.end, selectionEdited: false };
      const saved = touched && ['attendance', 'submitAttendanceForBills'].includes(command.type) && command.residentId === id;
      attendanceDrafts.value[bill.id][id] = reconcileDraft(attendanceDrafts.value[bill.id][id], attendanceBaselines[bill.id]?.[id], freshEntry, {
        resetKeys: saved ? ['presentDates', 'status', 'reason', 'days', 'selectionEdited'] : [], reviewChanges: reviewExternal || touched && command.type === 'editBill' });
      if (saved || !Object.hasOwn(attendance.value[bill.id], id) || attendance.value[bill.id][id] === attendanceBaselines[bill.id]?.[id]?.days) attendance.value[bill.id][id] = freshEntry.days;
      nextAttendance[bill.id][id] = copy(freshEntry);
    }
  }
  const visibleBills = new Set(view.value.bills.map(bill => bill.id));
  for (const id of Object.keys(drafts.value)) if (!visibleBills.has(id)) {
    delete drafts.value[id]; delete attendance.value[id]; delete attendanceDrafts.value[id];
  }
  for (const [category, current] of Object.entries(view.value.policies)) {
    const fresh = copy(current);
    policy.value[category] = reconcileDraft(policy.value[category], policyBaselines[category], fresh, {
      resetKeys: command.type === 'setPolicy' && command.category === category ? Object.keys(fresh) : [], reviewChanges: reviewExternal });
    nextPolicies[category] = fresh;
  }
  billBaselines = nextBills; attendanceBaselines = nextAttendance; policyBaselines = nextPolicies;
  rebaseEditorDrafts(editorDrafts.value, state.value.revision);
}

function clearSessionDrafts() {
  activeCommand.value = null;
  error.value = ''; notice.value = ''; conflict.value = ''; transferTarget.value = ''; transferConfirmed.value = false;
  drafts.value = {}; attendance.value = {}; attendanceDrafts.value = {}; policy.value = {}; editorDrafts.value = {};
  billBaselines = {}; attendanceBaselines = {}; policyBaselines = {}; editorDefaults = {}; editorBaselines = {};
  newResident.value = { id: '', name: '', roomId: '' }; newBill.value = initialBill();
  refresh();
}

function reportFailure(cause) {
  const message = cause?.message || 'Changes could not be saved.';
  error.value = message;
  if (sharedBackend && cause instanceof SharedRepositoryError) {
    if (cause.code === 'SESSION_CHANGED') {
      retainUnsubmittedDrafts({ force: true }); sessionError.value = message; sessionErrorCode.value = cause.code; ready.value = false; initialization = undefined;
    } else if (cause.code === 'CONFLICT' || cause.status === 409) conflict.value = message;
    else if (cause.code === 'UNAUTHENTICATED' || cause.status === 401 || cause.status === 403) {
      retainUnsubmittedDrafts({ force: true }); sessionError.value = message; sessionErrorCode.value = cause.code; ready.value = false; initialization = undefined;
    } else if (!ready.value) { sessionError.value = message; sessionErrorCode.value = cause.code; }
  }
  else if (cause instanceof WorkbookSourceError) { sourceError.value = message; ready.value = !!state.value.importedPeriods?.length; }
  else if (cause?.code === 'CONFLICT' || /\bConflict\b/i.test(message)) conflict.value = message;
  else if (cause instanceof PreviewStorageError) { storageError.value = message; recoveryRequired = cause.code === 'FORMAT'; }
}

async function refreshWorkbookSource() {
  sourceLoading.value = true;
  try {
    const dataset = await loadWorkbookDataset({ development: dev, hostname: globalThis.location?.hostname });
    try { assertWorkbookDataset(dataset); createWorkbookHousehold(dataset.profile); }
    catch { throw new WorkbookSourceError('The verified workbook history is invalid. Refresh the local extracts and corrections, then retry loading history.'); }
    workbookDataset.value = dataset;
    namedAccounts.value = copy(dataset.profile.accounts);
    sourceError.value = ''; accountError.value = '';
  } catch (cause) { workbookDataset.value = null; sourceError.value = cause.message; throw cause; }
  finally { sourceLoading.value = false; }
}

function initialWorkbookState() {
  if (!workbookDataset.value) throw new WorkbookSourceError(sourceError.value || 'Restore the verified private workbook extracts, then retry.');
  return prepareWorkbookState(createWorkbookHousehold(workbookDataset.value.profile), workbookDataset.value);
}

function ensureSelectedPeriod() {
  const periods = visibleImportedPeriods.value;
  if (periods.length && !periods.some(period => period.id === selectedHistoryPeriodId.value)) selectedHistoryPeriodId.value = periods[0].id;
}

function acceptSharedSession(saved) {
  const changedIdentity = actor.value && (actor.value !== saved.actor || state.value.id !== saved.state.id);
  if (changedIdentity) {
    retainUnsubmittedDrafts({ force: true }); sessionVersion++; draftRecoveryPaused = true;
    pendingDraftRecovery.value = null; draftRecoveryNeedsReview.value = false; recoveredDraftRevision = null;
  }
  const firstSession = !actor.value || changedIdentity;
  state.value = saved.state; sharedView.value = saved.view; actor.value = saved.actor;
  stagingEnvironment.value = saved.environment === 'staging';
  sessionError.value = ''; sessionErrorCode.value = ''; ready.value = true;
  if (firstSession) { clearSessionDrafts(); offerDraftRecovery(); }
  ensureSelectedPeriod();
}

export function signInAgain() {
  retainUnsubmittedDrafts();
  globalThis.location?.reload();
}

export function initializePreview() {
  if (initialization) return initialization;
  loading.value = true;
  const version = datasetVersion, session = sessionVersion, load = ++loadGeneration;
  initialization = (async () => {
    if (sharedBackend) {
      repository ||= createSharedRepository();
      const saved = await repository.load();
      if (version !== datasetVersion || session !== sessionVersion || load !== loadGeneration) return false;
      acceptSharedSession(saved); error.value = ''; refresh(); return true;
    }
    if (datasetMode.value === 'workbook') {
      try { await refreshWorkbookSource(); } catch { /* A saved import remains available without the private source. */ }
      repository ||= createPreviewRepository({ databaseName: WORKBOOK_DATABASE_NAME, initialState: initialWorkbookState });
    } else {
      namedAccounts.value = copy(syntheticAccounts);
      repository ||= createPreviewRepository();
    }
    const saved = await repository.load({ prepare: datasetMode.value === 'workbook' ? saved => prepareWorkbookState(saved, workbookDataset.value) : saved => saved });
    if (version !== datasetVersion || session !== sessionVersion || load !== loadGeneration) return false;
    state.value = saved; ensureSelectedPeriod(); ready.value = true; storageError.value = ''; error.value = ''; recoveryRequired = false; refresh(); return true;
  })().catch(cause => { if (version === datasetVersion && session === sessionVersion && load === loadGeneration) { reportFailure(cause); initialization = undefined; } return false; })
    .finally(() => { if (version === datasetVersion && load === loadGeneration) loading.value = false; });
  return initialization;
}

export async function reloadSaved() {
  if (saving.value || loading.value) return false;
  if (!repository) return initializePreview();
  loading.value = true;
  const session = sessionVersion, load = ++loadGeneration;
  try {
    if (sharedBackend) {
      const saved = await repository.load();
      if (session !== sessionVersion || load !== loadGeneration) return false;
      acceptSharedSession(saved); conflict.value = ''; error.value = '';
      refresh({}, { reviewExternal: true }); notice.value = 'Shared data reloaded. Your unsaved edits are kept; review them before saving.'; return true;
    }
    if (datasetMode.value === 'workbook') try { await refreshWorkbookSource(); } catch { /* Keep saved imported records usable. */ }
    const saved = await repository.load({ prepare: datasetMode.value === 'workbook' ? saved => prepareWorkbookState(saved, workbookDataset.value) : saved => saved });
    if (session !== sessionVersion || load !== loadGeneration) return false;
    state.value = saved;
    ensureSelectedPeriod(); ready.value = true; storageError.value = ''; recoveryRequired = false; conflict.value = ''; error.value = '';
    refresh({}, { reviewExternal: true }); notice.value = 'Saved data reloaded. Your unsaved edits are kept; review them before saving.'; return true;
  } catch (cause) { if (session === sessionVersion && load === loadGeneration) { reportFailure(cause); initialization = undefined; } return false; }
  finally { if (load === loadGeneration) loading.value = false; }
}

export async function switchDataset(mode) {
  if (sharedBackend || !dev || !['workbook', 'synthetic'].includes(mode) || saving.value || loading.value) return false;
  if (mode === datasetMode.value) return ready.value || initializePreview();
  const previous = repository;
  clearRecoveryCache();
  sessionVersion++; datasetVersion++; actor.value = null;
  ready.value = false; loading.value = true; repository = undefined; initialization = undefined;
  datasetMode.value = mode; rememberDatasetMode(mode, tabPreferences);
  // Keep an explicit URL selection consistent with the new tab preference.
  try {
    const url = new URL(globalThis.location.href);
    url.searchParams.set('dataset', mode); globalThis.history.replaceState(globalThis.history.state, '', url.href);
  } catch { /* The preference remains valid without URL access. */ }
  workbookDataset.value = null; selectedHistoryPeriodId.value = '';
  historyMode.value = mode === 'workbook' ? 'history' : 'new';
  selectedMonth.value = currentSingaporeMonth();
  state.value = mode === 'workbook' ? emptyState() : createHouseholdDemo();
  namedAccounts.value = mode === 'workbook' ? [] : copy(syntheticAccounts);
  sourceError.value = ''; sourceWarning.value = ''; sourceLoading.value = false; storageError.value = ''; accountError.value = ''; recoveryRequired = false;
  clearSessionDrafts();
  try { await previous?.close(); } catch { /* Closing a failed old connection must not replace either dataset. */ }
  return initializePreview();
}

export async function act(type, fields = {}, revision = state.value.revision, commandId) {
  if (saving.value || loading.value) return false;
  if (draftRecoveryNeedsReview.value) { error.value = 'Saved household data changed while this draft was interrupted. Review the restored inputs and acknowledge the draft review first.'; return false; }
  if (!ready.value) { error.value = 'Saved data must load before you can make changes.'; return false; }
  error.value = ''; notice.value = ''; saving.value = true;
  activeCommand.value = { type, billId: fields.billId, billIds: fields.billIds, invoiceId: fields.invoiceId || fields.invoice?.id, residentId: fields.residentId, category: fields.category, reimbursementId: fields.reimbursementId };
  const session = sessionVersion, actingActor = actor.value;
  const command = controlledCommand(type, copy(fields), state.value.id, revision, commandId || fields.commandId || newId());
  try {
    const saved = await repository.commit(actingActor, command);
    if (session !== sessionVersion) return false;
    if (sharedBackend) acceptSharedSession(saved); else state.value = saved;
    ensureSelectedPeriod(); storageError.value = ''; recoveryRequired = false;
    conflict.value = ''; refresh(command);
    const completedKeys = type === 'createInvoice' ? (editorDrafts.value['invoice-composer']?.id === fields.invoice?.id ? ['invoice-composer'] : [])
      : type === 'recordInvoicePayment' ? [`provider-payment:${fields.invoiceId}`]
      : type === 'submitReimbursement' ? [`reimbursement:${fields.toId}`]
      : type === 'submitAttendanceForBills' ? Object.keys(editorDrafts.value).filter(key => key.startsWith('attendance-group:') && JSON.stringify(editorDrafts.value[key].billIds) === JSON.stringify(fields.billIds)) : [];
    for (const key of completedKeys) if (editorDrafts.value[key]) editorBaselines[key] = copy(editorDrafts.value[key]);
    if (type === 'addBill') newBill.value = initialBill();
    if (type === 'addResident') newResident.value = { id: '', name: '', roomId: '' };
    notice.value = sharedBackend ? 'Saved to your shared household.' : 'Saved on this device · this browser only.'; return true;
  } catch (cause) { if (session === sessionVersion) reportFailure(cause); return false; }
  finally { saving.value = false; }
}

export function login(email, password) {
  if (sharedBackend || !ready.value || loading.value || saving.value || !dev) return false;
  const id = (datasetMode.value === 'synthetic' ? identifyDemo(email, password, dev) : null)
    || (password === 'demo-only' && typeof email === 'string' ? namedAccounts.value.find(a => a.email === email.trim().toLowerCase())?.id : null);
  if (!id) return false;
  if (actor.value) clearRecoveryCache();
  sessionVersion++; actor.value = id;
  clearSessionDrafts(); offerDraftRecovery(); return true;
}
export function logout() {
  loadGeneration++; loading.value = false;
  if (sharedBackend) {
    retainUnsubmittedDrafts({ force: true }); draftRecoveryPaused = true; sessionVersion++; actor.value = null;
    sharedView.value = null; state.value = emptyState(); ready.value = false; initialization = undefined;
    clearSessionDrafts(); globalThis.location?.assign('/cdn-cgi/access/logout'); return;
  }
  clearRecoveryCache(); sessionVersion++; actor.value = null; clearSessionDrafts();
}
export function saveBill(id) {
  const draft = drafts.value[id];
  return act('editBill', { billId: id, patch: { billingMonth: draft.billingMonth, amount: draft.amount, taxBasis: draft.taxBasis,
    start: draft.start, end: draft.end, participantIds: [...draft.participantIds] } }, draft.revision);
}
export function saveDays(billId, id) {
  const value = attendance.value[billId][id];
  return act('attendance', { billId, residentId: id, days: /^\d+$/.test(value) ? Number(value) : NaN,
    reason: attendanceDrafts.value[billId]?.[id]?.reason || '' }, drafts.value[billId].revision);
}
export async function reset() {
  if (sharedBackend) { error.value = 'Shared household records cannot be reset from this page.'; return false; }
  if (saving.value || loading.value) return false;
  if (!repository || datasetMode.value === 'workbook' && !workbookDataset.value) {
    error.value = sourceError.value || 'Load this household before resetting its saved data.'; return false;
  }
  saving.value = true; error.value = ''; notice.value = '';
  try {
    state.value = ready.value && !recoveryRequired ? await repository.reset(state.value.revision) : await repository.recover();
    ready.value = true; storageError.value = ''; recoveryRequired = false; clearRecoveryCache({ household: true }); logout();
    notice.value = `${datasetMode.value === 'workbook' ? 'Corrected Excel records restored; local edits and payments' : 'Synthetic household'} reset in this browser. You have been signed out.`; return true;
  } catch (cause) { reportFailure(cause); return false; }
  finally { saving.value = false; }
}

// The shell awaits this same promise before evaluating member/route guards.
initializePreview();
