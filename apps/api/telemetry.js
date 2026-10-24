export const TRACE_HEADER = 'X-Coliving-Trace';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const paths = new Set(['/api', '/api/health', '/api/session', '/api/household', '/api/commands', '/api/backup']);
const methods = new Set(['GET', 'POST', 'HEAD', 'OPTIONS']);
export const safeTraceId = value => typeof value === 'string' && uuid.test(value) ? value : undefined;

// Only allowlisted route labels and generated identifiers enter application
// logs. Native invocation telemetry, not these markers, supplies CPU/wall time.
export function requestMarker(kind, activationId, cold, traceId, path, method) {
  return { event: 'household-api-request', kind, activationId, cold, traceId: safeTraceId(traceId),
    path: paths.has(path) ? path : '/api/other', method: methods.has(method) ? method : 'OTHER' };
}
