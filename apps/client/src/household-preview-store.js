import { ref, computed } from 'vue';
import { identifyDemo, syntheticAccounts } from './demo-login.js';
import { currentSingaporeMonth } from './singapore-date.js';
import { createHouseholdDemo, householdView } from '../../../packages/application/household.js';
import { assertWorkbookDataset, createWorkbookHousehold, projectWorkbookDataset } from '../../../packages/application/workbook-history.js';
import { createPreviewRepository, PreviewStorageError } from './preview-repository.js';
import { reconcileDraft, rebaseEditorDrafts } from './preview-drafts.js';
import { WORKBOOK_DATABASE_NAME, WorkbookSourceError, loadWorkbookDataset, resolveDatasetMode, rememberDatasetMode } from './workbook-dataset-loader.js';

const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const dev = import.meta.env.DEV;
let tabPreferences;
try { tabPreferences = globalThis.sessionStorage; } catch { /* Optional, unlike household persistence. */ }
export const datasetMode = ref(resolveDatasetMode({ development: dev, search: globalThis.location?.search, hash: globalThis.location?.hash, storage: tabPreferences }));
rememberDatasetMode(datasetMode.value, tabPreferences);
export const historyMode = ref(datasetMode.value === 'workbook' ? 'history' : 'new');
export const selectedHistoryPeriodId = ref('');
export const selectedMonth = ref(currentSingaporeMonth());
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
export const view = computed(() => member.value ? householdView(state.value, actor.value) : { role: null, members: [], bills: [], invoices: [], residents: [], policies: {}, history: [] });
export const owner = computed(() => view.value.role === 'owner');
export const historicalView = computed(() => datasetMode.value === 'workbook' && workbookDataset.value && member.value
  ? projectWorkbookDataset(workbookDataset.value, actor.value, state.value) : null);
export const householdName = computed(() => datasetMode.value === 'workbook' ? state.value.householdName || workbookDataset.value?.profile?.name || 'Household' : 'Demo household');
export const transferTarget = ref(''), transferConfirmed = ref(false);
export const transferCandidates = computed(() => view.value.members.filter(m => m.active && m.id !== actor.value));
export const actorLabels = computed(() => state.value.members.map(m => `${displayName(m.id)} — ${m.id === state.value.primaryOwnerId ? 'primary owner' : m.role}`));
export const drafts = ref({}), attendance = ref({}), attendanceDrafts = ref({}), policy = ref({}), editorDrafts = ref({});
export const newResident = ref({ id: '', name: '', roomId: '' });
export const money = value => (value / 100).toFixed(2);
export const displayName = id => state.value.residents.find(r => r.id === id || r.accountId === id)?.name
  || namedAccounts.value.find(a => a.id === id)?.name || id || 'Not recorded';
export const residentName = id => state.value.residents.find(r => r.id === id)?.name || displayName(id);
export const roomName = id => state.value.roomNames?.[id] || workbookDataset.value?.profile?.roomNames?.[id]
  || (id === 'shared' ? 'Shared room' : id?.startsWith('room-') ? `Room ${id.slice(5)}` : id || 'No room');
export const newId = () => globalThis.crypto?.randomUUID?.() || `local-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const initialBill = () => ({ id: `bill-${newId()}`, billingMonth: selectedMonth.value, category: 'water', amount: '', taxBasis: 'inclusive', start: '', end: '', paidOn: '', participantIds: state.value.residents.map(r => r.id), paid: false, paymentStatus: 'unpaid' });
export const newBill = ref(initialBill());
let billBaselines = {}, attendanceBaselines = {}, policyBaselines = {}, editorDefaults = {}, initialization, repository, recoveryRequired = false, sessionVersion = 0, datasetVersion = 0;

// Account identity and household identity come from the same selected dataset.
export function loadNamedAccounts() { return initializePreview(); }
export function setHistoryMode(mode) {
  if (!['history', 'new'].includes(mode)) return false;
  historyMode.value = datasetMode.value === 'synthetic' ? 'new' : mode; return true;
}
export function selectHistoryPeriod(id) {
  if (!workbookDataset.value?.periods.some(period => period.id === id)) return false;
  selectedHistoryPeriodId.value = id; return true;
}
function syncAccountRoles() {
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
  if (!Object.hasOwn(editorDrafts.value, key)) {
    editorDefaults[key] = defaults;
    editorDrafts.value[key] = copy(typeof defaults === 'function' ? defaults() : defaults);
  }
  return editorDrafts.value[key];
}
export function clearDraft(key) {
  const draft = editorDrafts.value[key], defaults = editorDefaults[key];
  if (!draft) return;
  Object.keys(draft).forEach(field => { delete draft[field]; });
  Object.assign(draft, copy(typeof defaults === 'function' ? defaults() : defaults || {}));
  if (Object.hasOwn(draft, 'revision')) draft.revision = state.value.revision;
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
        reason: '', revision: state.value.revision, days: String(bill.attendance[id] ?? ''), periodStart: bill.start, periodEnd: bill.end };
      const saved = touched && ['attendance', 'submitAttendanceForBills'].includes(command.type) && command.residentId === id;
      attendanceDrafts.value[bill.id][id] = reconcileDraft(attendanceDrafts.value[bill.id][id], attendanceBaselines[bill.id]?.[id], freshEntry, {
        resetKeys: saved ? ['presentDates', 'status', 'reason', 'days'] : [], reviewChanges: reviewExternal || touched && command.type === 'editBill' });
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
  billBaselines = {}; attendanceBaselines = {}; policyBaselines = {}; editorDefaults = {};
  newResident.value = { id: '', name: '', roomId: '' }; newBill.value = initialBill();
  refresh();
}

function reportFailure(cause) {
  const message = cause?.message || 'Changes could not be saved.';
  error.value = message;
  if (cause instanceof WorkbookSourceError) { sourceError.value = message; ready.value = false; }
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
    if (!dataset.periods.some(period => period.id === selectedHistoryPeriodId.value)) selectedHistoryPeriodId.value = dataset.periods[0].id;
  } catch (cause) { workbookDataset.value = null; throw cause; }
  finally { sourceLoading.value = false; }
}

export function initializePreview() {
  if (initialization) return initialization;
  loading.value = true;
  const version = datasetVersion;
  initialization = (async () => {
    if (datasetMode.value === 'workbook') {
      await refreshWorkbookSource();
      repository ||= createPreviewRepository({ databaseName: WORKBOOK_DATABASE_NAME, initialState: () => createWorkbookHousehold(workbookDataset.value.profile) });
    } else {
      namedAccounts.value = copy(syntheticAccounts);
      repository ||= createPreviewRepository();
    }
    const saved = await repository.load();
    if (version !== datasetVersion) return false;
    state.value = saved; ready.value = true; storageError.value = ''; error.value = ''; recoveryRequired = false; refresh(); return true;
  })().catch(cause => { if (version === datasetVersion) { reportFailure(cause); initialization = undefined; } return false; })
    .finally(() => { if (version === datasetVersion) loading.value = false; });
  return initialization;
}

export async function reloadSaved() {
  if (saving.value || loading.value) return false;
  if (!repository) return initializePreview();
  loading.value = true;
  try {
    if (datasetMode.value === 'workbook') await refreshWorkbookSource();
    state.value = await repository.load(); ready.value = true; storageError.value = ''; recoveryRequired = false; conflict.value = ''; error.value = '';
    refresh({}, { reviewExternal: true }); notice.value = 'Saved data reloaded. Your unsaved edits are kept; review them before saving.'; return true;
  } catch (cause) { reportFailure(cause); initialization = undefined; return false; }
  finally { loading.value = false; }
}

export async function switchDataset(mode) {
  if (!dev || !['workbook', 'synthetic'].includes(mode) || saving.value || loading.value) return false;
  if (mode === datasetMode.value) return ready.value || initializePreview();
  const previous = repository;
  sessionVersion++; datasetVersion++; actor.value = null;
  ready.value = false; loading.value = true; repository = undefined; initialization = undefined;
  datasetMode.value = mode; rememberDatasetMode(mode, tabPreferences);
  // Keep an explicit URL selection consistent with the new tab preference.
  try {
    const url = new URL(globalThis.location.href);
    if (url.searchParams.has('dataset')) { url.searchParams.set('dataset', mode); globalThis.history.replaceState(globalThis.history.state, '', url.href); }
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
  if (!ready.value) { error.value = 'Saved data must load before you can make changes.'; return false; }
  error.value = ''; notice.value = ''; saving.value = true;
  activeCommand.value = { type, billId: fields.billId, billIds: fields.billIds, invoiceId: fields.invoiceId || fields.invoice?.id, residentId: fields.residentId, category: fields.category, reimbursementId: fields.reimbursementId };
  const session = sessionVersion, actingActor = actor.value;
  const command = { householdId: state.value.id, expectedRevision: revision, type, ...copy(fields), commandId: commandId || fields.commandId || newId() };
  try {
    const saved = await repository.commit(actingActor, command);
    state.value = saved; storageError.value = ''; recoveryRequired = false;
    if (session !== sessionVersion) { refresh(); return false; }
    conflict.value = ''; refresh(command);
    if (type === 'addBill') newBill.value = initialBill();
    if (type === 'addResident') newResident.value = { id: '', name: '', roomId: '' };
    notice.value = 'Saved in this browser.'; return true;
  } catch (cause) { if (session === sessionVersion) reportFailure(cause); return false; }
  finally { saving.value = false; }
}

export function login(email, password) {
  if (!ready.value || loading.value || saving.value || !dev) return false;
  const id = (datasetMode.value === 'synthetic' ? identifyDemo(email, password, dev) : null)
    || (password === 'demo-only' && typeof email === 'string' ? namedAccounts.value.find(a => a.email === email.trim().toLowerCase())?.id : null);
  if (!id) return false;
  sessionVersion++; actor.value = id;
  clearSessionDrafts(); return true;
}
export function logout() { sessionVersion++; actor.value = null; clearSessionDrafts(); }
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
  if (saving.value || loading.value) return false;
  if (!repository || datasetMode.value === 'workbook' && !workbookDataset.value) {
    error.value = sourceError.value || 'Load this household before resetting its saved data.'; return false;
  }
  saving.value = true; error.value = ''; notice.value = '';
  try {
    state.value = ready.value && !recoveryRequired ? await repository.reset(state.value.revision) : await repository.recover();
    ready.value = true; storageError.value = ''; recoveryRequired = false; logout();
    notice.value = `${datasetMode.value === 'workbook' ? 'New bills and payments' : 'Synthetic household'} reset in this browser. You have been signed out.`; return true;
  } catch (cause) { reportFailure(cause); return false; }
  finally { saving.value = false; }
}

// The shell awaits this same promise before evaluating member/route guards.
initializePreview();
