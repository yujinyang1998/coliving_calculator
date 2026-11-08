import { randomUUID } from 'node:crypto';
import { safeApiPath } from '../../apps/api/telemetry.js';
import { MAINTENANCE_TARGETS } from '../migration/billing-v3-operator.js';
import { createInvocationCapture, diagnosticCorrelation } from './capture-cloud-cpu.js';
import { fetchHosted, readHostedJson } from './hosted-http.js';

const LIMIT = 100, MAX_BYTES = 5 * 1024 * 1024;
const failure = code => Object.assign(Error(code), { code });
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
const nativeId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const ray = value => typeof value === 'string' && /^[a-f\d]{16}(?:-[a-z]{3})?$/i.test(value) ? value.slice(0, 16).toLowerCase() : null;
const duration = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const timestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) ? Date.parse(value) : NaN;
const refuse = () => { throw failure('HOSTED_PERSISTED_PROOF_INVALID'); };

function validateInput(selected, request, expectedDeploymentId) {
  const pinned = MAINTENANCE_TARGETS[selected?.environment === 'staging' ? 'v3-staging' : selected?.environment];
  const started = timestamp(request?.startedAt), ended = timestamp(request?.endedAt);
  if (!pinned || !['staging', 'production'].includes(selected?.environment)
    || ['accountId', 'worker', 'origin'].some(key => selected[key] !== pinned[key])
    || request?.target !== selected.environment || !uuid(request?.id) || !uuid(request?.serverTrace) || !uuid(expectedDeploymentId)
    || !ray(request?.cfRay) || request?.method !== 'GET'
    || typeof request?.path !== 'string' || safeApiPath(request.path) !== request.path || request.path === '/api/other'
    || !Number.isInteger(request?.status) || request.status < 100 || request.status > 599
    || !Number.isFinite(started) || !Number.isFinite(ended) || ended < started || ended - started > 120000) refuse();
  return { from: started - 5000, to: ended + 5000 };
}
function readMarker(row) {
  const logical = new Map();
  for (let value of [row?.source, row?.source?.message, ...(Array.isArray(row?.source?.message) ? row.source.message : []), row?.$metadata?.message]) {
    if (typeof value === 'string') { if (value.length > 16384) continue; try { value = JSON.parse(value); } catch { continue; } }
    if (value?.event !== 'household-api-request') continue;
    // Workers Logs can mirror a single console payload in source and metadata.
    // Compare every semantic marker field so a later conflicting payload cannot
    // be hidden by the first candidate or by property ordering.
    const marker = Object.fromEntries(['event', 'kind', 'activationId', 'cold', 'traceId', 'path', 'method'].map(key => [key, value[key]]));
    logical.set(JSON.stringify(marker), marker);
  }
  if (logical.size > 1) refuse();
  return logical.values().next().value || null;
}
function matchesPath(request, path) {
  const paths = [];
  if (typeof request?.path === 'string') paths.push(safeApiPath(request.path));
  if (typeof request?.url === 'string') { try { paths.push(safeApiPath(new URL(request.url).pathname)); } catch { return false; } }
  return paths.length > 0 && paths.every(value => value === path);
}
function providerId(row) {
  const first = row?.$workers?.requestId, second = row?.$metadata?.requestId;
  if (first !== undefined && second !== undefined && first !== second) refuse();
  const value = first ?? second;
  return nativeId(value) ? value : null;
}

/** Only a complete native gateway invocation joined to its exact marker qualifies.
 * An absent persisted nonce is reported honestly; trace and Ray supply the join. */
export function normalizePersistedNativeProof({ selected, request, expectedDeploymentId, payload }) {
  const window = validateInput(selected, request, expectedDeploymentId), result = payload?.result, rows = result?.events?.events;
  if (payload?.success !== true || result?.run?.status !== 'COMPLETED' || !Array.isArray(rows)
    || rows.length >= LIMIT || !Number.isSafeInteger(result.events.count) || result.events.count !== rows.length
    || result.statistics?.abr_level !== undefined && result.statistics.abr_level !== 1
    || result.run.statistics?.abr_level !== undefined && result.run.statistics.abr_level !== 1) refuse();
  if (result.events.series !== undefined && !Array.isArray(result.events.series)) refuse();
  for (const series of result.events.series || []) {
    if (!Array.isArray(series?.data)) refuse();
    for (const item of series.data) {
      // interval and aggregates._interval are deprecated sampling aliases;
      // series.time is the bucket timestamp and is unrelated to sampling.
      if ([item?.sampleInterval, item?.interval, item?.aggregates?._interval].some(value => value !== undefined && value !== 1)) refuse();
    }
  }
  const wantedRay = ray(request.cfRay), markers = [], native = [];
  for (const row of rows) {
    const metadata = row?.$metadata || {}, workers = row?.$workers || {};
    if (row?.dataset !== 'cloudflare-workers' || metadata.service !== selected.worker
      || workers.scriptName !== undefined && workers.scriptName !== selected.worker
      || workers.scriptVersion?.id !== undefined && workers.scriptVersion.id !== expectedDeploymentId
      || workers.truncated === true || row.truncated === true
      || !Number.isSafeInteger(row.timestamp) || row.timestamp < window.from || row.timestamp > window.to) refuse();
    const rowRay = ray(metadata.rayId), headerRay = diagnosticCorrelation(row).cfRay;
    if (rowRay !== wantedRay || headerRay && ray(headerRay) !== wantedRay) refuse();
    const headers = workers.event?.request?.headers;
    if (headers !== undefined) {
      if (!headers || typeof headers !== 'object' || Array.isArray(headers)) refuse();
      for (const name of ['x-coliving-diagnostic-id', 'cf-ray']) {
        const values = Object.entries(headers).filter(([key]) => key.toLowerCase() === name).map(([, value]) => value);
        if (values.length > 1 || values.length === 1 && (name === 'cf-ray' ? ray(values[0]) !== wantedRay : values[0] !== request.id)) refuse();
      }
    }
    const id = providerId(row), marker = readMarker(row);
    if (marker?.kind === 'gateway') {
      if (marker.traceId !== request.serverTrace || marker.method !== request.method || marker.path !== request.path
        || !uuid(marker.activationId) || typeof marker.cold !== 'boolean' || !id
        || workers.executionModel !== undefined && workers.executionModel !== 'stateless') refuse();
      markers.push({ row, marker, id });
    }
    if (metadata.type === 'cf-worker-event') native.push({ row, id });
  }
  if (markers.length !== 1) refuse();
  const matched = native.filter(item => item.id === markers[0].id);
  if (matched.length !== 1 || native.some(item => item.row.$workers?.executionModel === 'stateless' && item.id !== markers[0].id)) refuse();
  const { row, id } = matched[0], workers = row.$workers || {}, metadata = row.$metadata || {}, marker = markers[0].marker;
  const nativeRequest = workers.event?.request, status = workers.event?.response?.status;
  const headers = nativeRequest?.headers;
  const nonceValues = headers && typeof headers === 'object' && !Array.isArray(headers)
    ? Object.entries(headers).filter(([key]) => key.toLowerCase() === 'x-coliving-diagnostic-id').map(([, value]) => value) : [];
  if (!duration(workers.cpuTimeMs) || !duration(workers.wallTimeMs) || workers.outcome !== 'ok'
    || workers.executionModel !== 'stateless' || workers.scriptVersion?.id !== expectedDeploymentId
    || nativeRequest?.method !== request.method || !matchesPath(nativeRequest, request.path) || status !== request.status
    || metadata.statusCode !== undefined && metadata.statusCode !== status
    || nonceValues.length > 1 || nonceValues.length === 1 && nonceValues[0] !== request.id) refuse();
  // Construct only validated native fields, rather than forwarding raw rows or
  // asserting that a nonce redacted from persisted logs was observed on the wire.
  const capture = createInvocationCapture({ worker: selected.worker, diagnosticIds: new Set([request.id]) });
  const event = capture.add({ scriptName: selected.worker, requestId: id, eventTimestamp: row.timestamp,
    cpuTime: workers.cpuTimeMs, wallTime: workers.wallTimeMs, outcome: workers.outcome,
    executionModel: workers.executionModel, ...(workers.entrypoint === 'default' ? { entrypoint: workers.entrypoint } : {}), scriptVersion: { id: expectedDeploymentId },
    event: { request: { method: request.method, url: selected.origin + request.path,
      headers: { 'x-coliving-diagnostic-id': request.id, 'cf-ray': request.cfRay } }, response: { status } },
    logs: [{ message: [{ event: marker.event, kind: marker.kind, activationId: marker.activationId, cold: marker.cold,
      traceId: marker.traceId, path: marker.path, method: marker.method }] }] });
  if (!event || event.cpuTime === null || event.wallTime === null || event.idSource !== 'native') refuse();
  return { event: { ...event, source: 'persisted-native', nonceObserved: nonceValues.length === 1 },
    provenance: { source: 'persisted-native', target: selected.environment, queryCount: 1, returnedRows: rows.length,
      matchingMarkers: 1, matchingInvocations: 1, nonceObserved: nonceValues.length === 1,
      traceMatched: true, rayMatched: true, nativeInvocationJoined: true, deploymentMatched: true,
      sampling: 'none-observed', window, timestamp: row.timestamp } };
}

async function queryPersisted({ selected, token, fetcher, signal, timeoutMs, window, wantedRay, limit, stage }) {
  if (typeof token !== 'string' || token.length < 10 || /\s/.test(token)) throw failure('HOSTED_CLOUD_AUTH_UNAVAILABLE');
  const body = { queryId: randomUUID(), timeframe: window, view: 'events', limit, dry: true,
    parameters: { datasets: ['cloudflare-workers'], filterCombination: 'and', filters: [
      { key: '$metadata.service', type: 'string', operation: 'eq', value: selected.worker },
      { key: '$metadata.rayId', type: 'string', operation: 'eq', value: wantedRay },
    ] } };
  try {
    const response = await fetchHosted(fetcher, `https://api.cloudflare.com/client/v4/accounts/${selected.accountId}/workers/observability/telemetry/query`,
      { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal }, Math.min(timeoutMs, 15000),
      { target: selected.environment, role: 'operator', stage });
    const payload = await readHostedJson(response, { maxBytes: MAX_BYTES, timeoutMs: Math.min(timeoutMs, 15000) });
    if (!response.ok) throw failure('HOSTED_PERSISTED_QUERY_DENIED');
    return payload;
  } catch (error) {
    const allowed = new Set(['HOSTED_PERSISTED_PROOF_INVALID', 'HOSTED_PERSISTED_QUERY_DENIED', 'HOSTED_OPERATION_TIMEOUT',
      'HOSTED_WORK_DEADLINE', 'HOSTED_CANCELLED', 'RESPONSE_TOO_LARGE', 'INVALID_JSON_RESPONSE', 'EMPTY_RESPONSE', 'HTTP_ABORTED', 'HTTP_TIMEOUT', 'HTTP_ECONNRESET']);
    throw failure(allowed.has(error?.code) ? error.code : 'HOSTED_PERSISTED_QUERY_FAILED');
  }
}

export async function readPersistedNativeProof({ selected, token, request, expectedDeploymentId,
  fetcher = globalThis.fetch, signal, timeoutMs = 15000 }) {
  const window = validateInput(selected, request, expectedDeploymentId);
  const payload = await queryPersisted({ selected, token, fetcher, signal, timeoutMs, window,
    wantedRay: ray(request.cfRay), limit: LIMIT, stage: 'persisted-native-proof' });
  return normalizePersistedNativeProof({ selected, request, expectedDeploymentId, payload });
}

/** Permission is checked during discovery, without granting any invocation credit. */
export async function checkPersistedNativeAccess({ selected, token, fetcher = globalThis.fetch, signal, timeoutMs = 15000 }) {
  const now = Date.now(), sentinel = { id: randomUUID(), target: selected?.environment, method: 'GET', path: '/api/v3/session',
    status: 401, serverTrace: randomUUID(), cfRay: randomUUID().replaceAll('-', '').slice(0, 16),
    startedAt: new Date(now - 5000).toISOString(), endedAt: new Date(now - 5000).toISOString() };
  const window = validateInput(selected, sentinel, randomUUID());
  try {
    const payload = await queryPersisted({ selected, token, fetcher, signal, timeoutMs, window,
      wantedRay: sentinel.cfRay, limit: 1, stage: 'persisted-native-access' });
    if (payload?.success !== true || payload.result?.run?.status !== 'COMPLETED' || !Array.isArray(payload.result?.events?.events)) {
      throw failure('HOSTED_PERSISTED_ACCESS_UNAVAILABLE');
    }
    return { authorized: true };
  } catch (error) {
    const allowed = new Set(['HOSTED_PERSISTED_ACCESS_UNAVAILABLE', 'HOSTED_OPERATION_TIMEOUT', 'HOSTED_WORK_DEADLINE', 'HOSTED_CANCELLED',
      'RESPONSE_TOO_LARGE', 'INVALID_JSON_RESPONSE', 'EMPTY_RESPONSE', 'HTTP_ABORTED', 'HTTP_TIMEOUT', 'HTTP_ECONNRESET']);
    throw failure(allowed.has(error?.code) ? error.code : 'HOSTED_PERSISTED_ACCESS_UNAVAILABLE');
  }
}
