export const TRACE_HEADER = 'X-Coliving-Trace';
export const STARTUP_SECTIONS = Object.freeze(['home', 'bills', 'attendance', 'balances', 'household', 'notifications']);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const paths = new Set(['/api', '/api/backup']);
const v3Resources = new Set(['session', 'startup', 'periods', 'period', 'attendance', 'balances', 'notifications', 'preview', 'commands']);
const actions = new Set(['read', 'backup', 'setPolicy', 'createInvoice', 'changeInvoiceMonth', 'reviewImportedInvoice',
  'confirmAttendance', 'confirmHistoricalCount', 'resolveChecklist', 'setPeriodChecklist', 'publishSettlement', 'recordTransfer', 'recordHistoricalTransfer',
  'confirmTransfer', 'cancelTransfer', 'rejectTransfer', 'reverseTransfer', 'updateBill', 'recordProviderPayment', 'correctProviderPayment', 'reverseProviderPayment',
  'recordHistoricalEvidence', 'setExpectedBills', 'dismissNotification']);
export const safeApiAction = value => typeof value === 'string' && actions.has(value) ? value : undefined;
export function safeApiPath(path) {
  if (paths.has(path)) return path;
  const parts = path.split('/');
  if (parts[1] === 'api' && parts[2] === 'v3' && v3Resources.has(parts[3])) return `/api/v3/${parts[3]}`;
  return '/api/other';
}
const methods = new Set(['GET', 'POST', 'HEAD', 'OPTIONS']);
export const safeTraceId = value => typeof value === 'string' && uuid.test(value) ? value : undefined;

// Only allowlisted route labels and generated identifiers enter application
// logs. Native invocation telemetry, not these markers, supplies CPU/wall time.
export function requestMarker(kind, activationId, cold, traceId, path, method) {
  return { event: 'household-api-request', kind, activationId, cold, traceId: safeTraceId(traceId),
    path: safeApiPath(path), method: methods.has(method) ? method : 'OTHER' };
}
