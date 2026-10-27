import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeApiAction, safeApiPath, STARTUP_SECTIONS } from '../../apps/api/telemetry.js';

// Only Cloudflare invocation CPU metrics qualify. Console timings, HTTP elapsed
// time and local benchmarks are useful diagnostics, but are not CPU evidence.
const PATHS = new Set(['/api', '/api/backup', '/api/other',
  ...['session', 'startup', 'periods', 'period', 'attendance', 'balances', 'notifications', 'preview', 'commands'].map(name => '/api/v3/' + name)]);
const OUTCOMES = new Set(['ok', 'exception', 'exceededCpu', 'exceededMemory', 'canceled', 'unknown']);
const QUOTAS = new Set(['workerRequests', 'durableObjectRequests', 'durableObjectDurationGbSeconds', 'durableObjectStorageBytes',
  'd1RowsRead', 'd1RowsWritten', 'd1StorageBytes']);
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : null;
const duration = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const statusCode = value => Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
export function normalizeStorageMetrics(value) {
  return value && ['statements','rowsRead','rowsWritten'].every(key => Number.isSafeInteger(value[key]) && value[key] >= 0)
    && typeof value.metadataComplete === 'boolean' ? { statements:value.statements,rowsRead:value.rowsRead,rowsWritten:value.rowsWritten,metadataComplete:value.metadataComplete,
      ...(STARTUP_SECTIONS.includes(value.startupSection) ? { startupSection: value.startupSection } : {}),
      ...(Number.isSafeInteger(value.startupPeriodMonthMax) && value.startupPeriodMonthMax >= 0 ? { startupPeriodMonthMax: value.startupPeriodMonthMax } : {}) } : undefined;
}
export function normalizeAuthStages(value) {
  return Array.isArray(value) ? value.filter(row => row?.stage === 'firebase-account-lookup' && duration(row.wallTimeMs) !== null
    && ['ok', 'denied', 'unavailable'].includes(row.outcome)).map(row => ({ stage: row.stage, wallTimeMs: row.wallTimeMs, outcome: row.outcome })) : [];
}
const usage = 'node tools/verification/cloud-cpu.js <sanitized-evidence.json> (exit 0 passed, 2 pending, 1 failed/target missed)';
export const CPU_REQUIREMENTS = Object.freeze({ coldActivations: 5, warmReads: 30, warmWrites: 30,
  gatewayLimitMs: 10, gatewayP95TargetMs: 5, objectLimitMs: 30000, objectTargetMs: 1000 });
export const REQUIRED_V3_PAYMENT_ACTIONS = Object.freeze(['createInvoice', 'publishSettlement', 'recordProviderPayment',
  'recordTransfer', 'confirmTransfer', 'reverseTransfer', 'recordHistoricalTransfer', 'correctProviderPayment']);
export const REQUIRED_PAYMENT_ACTIONS = REQUIRED_V3_PAYMENT_ACTIONS;
export const MAX_UNMARKED_INVOCATIONS = 10000;

export function normalizeInvocation(input) {
  const value = input && typeof input === 'object' ? input : {}, attrs = value.attributes || {};
  const executionModel = value.executionModel ?? attrs['cloudflare.execution_model'];
  const nativeKind = executionModel === 'stateless' ? 'gateway' : executionModel === 'stateful' ? 'object' : null;
  const kind = nativeKind && value.kind && nativeKind !== value.kind ? null : value.kind ?? nativeKind;
  const markedPhase = typeof value.cold === 'boolean' ? value.cold ? 'cold' : 'warm' : null;
  const phase = markedPhase && value.phase && markedPhase !== value.phase ? null : value.phase ?? markedPhase;
  const rawPath = value.path ?? attrs['url.path'];
  const metric = (direct, native) => direct !== undefined && native !== undefined && direct !== native ? null : duration(direct ?? native);
  // Whitelist only. Raw headers, logs, URLs, SQL, payloads and exception text
  // never enter the normalized record or the aggregate report.
  return {
    id: identifier(value.id ?? attrs['faas.invocation_id']),
    kind: ['gateway', 'object'].includes(kind) ? kind : null,
    phase: ['cold', 'warm'].includes(phase) ? phase : null,
    activationId: identifier(value.activationId), traceId: identifier(value.traceId), deploymentId: identifier(value.deploymentId),
    cpuTime: metric(value.cpuTime, attrs['cloudflare.cpu_time_ms']),
    wallTime: metric(value.wallTime, attrs['cloudflare.wall_time_ms']),
    status: statusCode(value.status ?? attrs['http.response.status_code']),
    expectedStatus: statusCode(value.expectedStatus) >= 400 && value.expectedStatus < 500 && value.expectedStatus !== 429 ? value.expectedStatus : null,
    outcome: OUTCOMES.has(value.outcome ?? attrs['cloudflare.outcome']) ? value.outcome ?? attrs['cloudflare.outcome'] : null,
    path: typeof rawPath === 'string' && (rawPath === '/api' || rawPath.startsWith('/api/')) ? safeApiPath(rawPath) : null,
    action: safeApiAction(value.action) || null,
    ...(normalizeAuthStages(value.authStages).length ? { authStages: normalizeAuthStages(value.authStages) } : {}),
    ...(normalizeStorageMetrics(value.d1) ? {d1:normalizeStorageMetrics(value.d1)} : {})
  };
}

// Incomplete native API records remain evidence, never successful samples.
// No application trace, activation, phase, action or fallback ID is invented.
export function normalizeUnmarkedInvocation(input) {
  const value = input && typeof input === 'object' ? input : {}, event = normalizeInvocation(value);
  const models = ['stateless', 'stateful', 'durableObject'], methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT'];
  return { id: event.id, kind: event.kind, traceId: null, activationId: null, phase: null, action: null, expectedStatus: null,
    cpuTime: event.cpuTime, wallTime: event.wallTime, status: event.status, outcome: event.outcome || identifier(value.outcome), path: event.path,
    deploymentId: identifier(value.deploymentId), idSource: value.idSource === 'native' && event.id ? 'native' : null,
    eventTimestamp: Number.isSafeInteger(value.eventTimestamp) && value.eventTimestamp >= 0 ? value.eventTimestamp : null,
    executionModel: models.includes(value.executionModel) ? value.executionModel : null, entrypoint: identifier(value.entrypoint),
    method: methods.includes(value.method) ? value.method : null, truncated: typeof value.truncated === 'boolean' ? value.truncated : null,
    reason: ['missing-request-marker', 'ambiguous-request-markers', 'invalid-request-marker', 'conflicting-native-classification'].includes(value.reason) ? value.reason : null };
}

export function parseCpuEvidence(text) {
  let value;
  try { value = JSON.parse(text); } catch { throw new Error('CPU evidence must be valid JSON. No input contents were printed.'); }
  if (value?.formatVersion !== 1 || value.source !== 'cloudflare-native' || !['staging', 'production'].includes(value.environment)
    || value.apiVersion !== undefined && value.apiVersion !== 3
    || !identifier(value.worker) || !identifier(value.deploymentId) || !Array.isArray(value.events) || value.events.length > 100000
    || value.unmarkedInvocations !== undefined && (!Array.isArray(value.unmarkedInvocations) || value.unmarkedInvocations.length > MAX_UNMARKED_INVOCATIONS)
    || ['unmarkedApiInvocations', 'truncatedInvocations'].some(key => value.capture?.[key] !== undefined && (!Number.isSafeInteger(value.capture[key]) || value.capture[key] < 0))) {
    throw new Error('Use formatVersion 1, source cloudflare-native, environment, worker, deploymentId and an events array (at most 100000 entries).');
  }
  return { ...value, apiVersion: 3 };
}

function measurements(events) {
  const summarize = key => {
    const values = events.map(event => event[key]).filter(value => value !== null).sort((a, b) => a - b);
    return values.length ? { count: values.length, min: values[0], max: values.at(-1),
      mean: values.reduce((sum, value) => sum + value, 0) / values.length,
      p95: values[Math.ceil(values.length * 0.95) - 1] } : { count: 0, min: null, max: null, mean: null, p95: null };
  };
  return { count: events.length, cpuMs: summarize('cpuTime'), wallMs: summarize('wallTime') };
}

const successful = event => event.outcome === 'ok' && event.status >= 200 && event.status < 300;
const complete = event => event.id && event.kind && event.phase && event.cpuTime !== null && event.wallTime !== null
  && event.status !== null && event.outcome && event.path && event.action && (event.phase !== 'cold' || event.activationId);
export const measuredRead = (event, apiVersion = 3) => apiVersion === 3 && event.action === 'read'
  && event.path?.startsWith('/api/v3/') && event.path !== '/api/v3/commands';
export const measuredWrite = (event, apiVersion = 3) => apiVersion === 3 && event.path === '/api/v3/commands'
  && event.action && !['read', 'backup'].includes(event.action);

/** A native cancellation is never rewritten to success. Only a complete,
 * independently passed genuine runner can explain its exact gateway trace.
 * Keep this validation in the reporter too, so a hand-edited annotation cannot
 * hide a timeout, failed object or mismatched response. */
export function validateClientCancellation(events, proof) {
  const refuse = () => { throw new Error('Client cancellation needs an exact successful object and a matching passed genuine runner proof.'); };
  const uuid = value => typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
  const time = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) ? Date.parse(value) : NaN;
  if (!uuid(proof?.traceId) || !['lost-success-response', 'validated-response'].includes(proof.reason)
    || !/^[a-f\d]{64}$/.test(proof.reportSha256 || '')) refuse();
  const matching = new Map();
  for (const raw of events.filter(row => row.traceId === proof.traceId)) {
    const row = normalizeInvocation(raw), key = `${row.kind}:${row.id}`;
    if (matching.has(key) && JSON.stringify(matching.get(key)) !== JSON.stringify(row)) refuse();
    matching.set(key, row);
  }
  const pair = [...matching.values()], gateway = pair.find(row => row.kind === 'gateway'), object = pair.find(row => row.kind === 'object');
  if (pair.length !== 2 || !gateway || !object || !complete(gateway) || !complete(object)
    || gateway.outcome !== 'canceled' || gateway.status !== 200 || object.outcome !== 'ok' || object.status !== 200
    || gateway.expectedStatus !== null || object.expectedStatus !== null
    || gateway.path !== object.path || gateway.action !== object.action || gateway.deploymentId !== object.deploymentId
    || !uuid(gateway.deploymentId) || gateway.cpuTime >= CPU_REQUIREMENTS.gatewayLimitMs || object.cpuTime >= CPU_REQUIREMENTS.objectLimitMs) refuse();
  const runner = proof.runner;
  if (runner?.formatVersion !== 1 || !['billing-v3-genuine-auth-api', 'billing-v3-imported-test-copy-api'].includes(runner.kind)
    || runner.environment !== 'staging' || runner.status !== 'passed' || !['preflight', 'writes'].includes(runner.mode)
    || !Number.isFinite(time(runner.startedAt)) || !Number.isFinite(time(runner.endedAt)) || time(runner.endedAt) < time(runner.startedAt)
    || !Array.isArray(runner.checks) || !runner.checks.length || runner.checks.length > 2000
    || runner.checks.some(row => !identifier(row.id) || row.passed !== true)
    || !Array.isArray(runner.requests) || !runner.requests.length || runner.requests.length > 300
    || runner.counts?.checks !== runner.checks.length || runner.counts.passedChecks !== runner.checks.length || runner.counts.requests !== runner.requests.length
    || !runner.checks.some(row => row.id === (runner.kind === 'billing-v3-genuine-auth-api' ? 'independent-firebase-identities' : 'independent-verified-identities'))) refuse();
  for (const request of runner.requests) {
    if (!uuid(request.traceId) || !identifier(request.phase) || !['GET', 'POST'].includes(request.method)
      || !PATHS.has(request.path) || !safeApiAction(request.action) || request.status !== request.expectedStatus
      || !statusCode(request.status) || request.status < 200 || request.status >= 500
      || request.method !== (['/api/v3/commands', '/api/v3/preview'].includes(request.path) ? 'POST' : 'GET')
      || !Number.isFinite(time(request.startedAt)) || !Number.isFinite(time(request.endedAt))
      || time(request.endedAt) < time(request.startedAt) || time(request.startedAt) < time(runner.startedAt) || time(request.endedAt) > time(runner.endedAt)) refuse();
  }
  if (new Set(runner.requests.map(row => row.traceId)).size !== runner.requests.length) refuse();
  const matched = runner.requests.filter(row => row.traceId === proof.traceId), request = matched[0];
  if (matched.length !== 1 || request.status !== 200 || request.path !== gateway.path || request.action !== gateway.action
    || !(request.path.startsWith('/api/v3/') || request.path === '/api/backup')) refuse();
  if (proof.reason === 'lost-success-response') {
    if (runner.kind !== 'billing-v3-genuine-auth-api' || runner.mode !== 'writes' || request.phase !== 'lost-success-response'
      || request.method !== 'POST' || request.path !== '/api/v3/commands' || request.action !== 'createInvoice'
      || !runner.checks.some(row => row.id === 'lost-response-no-duplicate')
      || !['exact-retry-after-lost-response', 'duplicate-retry'].every(phase => runner.requests.some(row => row.phase === phase
        && row.method === 'POST' && row.path === request.path && row.action === request.action && row.status === 200 && time(row.startedAt) >= time(request.endedAt)))) refuse();
  } else if (request.phase === 'lost-success-response' || !(request.phase === 'read' || request.phase === request.action
    || ['exact-retry-after-lost-response', 'duplicate-retry', 'historical-exact-retry', 'allocation-preview', 'imported-preview'].includes(request.phase))) refuse();
  return gateway;
}

export function reportCpuEvidence(evidence) {
  // Validate the envelope even when called directly rather than through the CLI.
  const source = parseCpuEvidence(JSON.stringify(evidence));
  const unmarked = (source.unmarkedInvocations || []).map(normalizeUnmarkedInvocation);
  const unique = new Map(), pending = [], failed = [], targets = [];
  if (unmarked.length || source.capture?.unmarkedApiInvocations > 0) pending.push(`${Math.max(unmarked.length, source.capture?.unmarkedApiInvocations || 0)} native API invocation(s) lack a usable request marker; no acceptance or successful-sample credit is possible.`);
  const apiVersion = 3, paymentActions = REQUIRED_V3_PAYMENT_ACTIONS;
  if (source.events.some(row => normalizeInvocation(row).path === '/api/other')) pending.push('Unsupported API route labels were captured; only current v3 routes can supply coverage.');
  const declaredVersions = Array.isArray(source.deploymentIds) ? source.deploymentIds : [source.deploymentId];
  const deploymentIds = [...new Set([...declaredVersions, ...source.events.map(value => value?.deploymentId), ...unmarked.map(value => value.deploymentId)]
    .filter(value => identifier(value) && !['mixed', 'unknown'].includes(value)))].sort();
  const hash = value => typeof value === 'string' && /^[a-f\d]{64}$/i.test(value);
  const artifactByDeployment = Object.fromEntries(deploymentIds.filter(id => hash(source.artifactByDeployment?.[id]?.scriptEtag)
    && hash(source.artifactByDeployment[id].runtimeBindingsSha256)).map(id => [id, {
      scriptEtag: source.artifactByDeployment[id].scriptEtag.toLowerCase(), runtimeBindingsSha256: source.artifactByDeployment[id].runtimeBindingsSha256.toLowerCase() }]));
  if (source.capture) {
    if (!deploymentIds.length || source.capture.missingVersion) pending.push('The capture is missing native deployment identity for one or more invocations.');
    if (['malformedObjects', 'oversizedObjects', 'incompleteObjects', 'ambiguousMarkers', 'conflictingActions', 'conflictingStorage', 'droppedRecords', 'collectionFailures', 'truncatedInvocations'].some(key => source.capture[key] > 0)
      || source.capture.stopReason === 'child-error' || source.capture.stopReason === 'child-exit' && source.capture.childExitCode !== 0) {
      pending.push('The capture contains discarded, ambiguous or incomplete native records; review collection diagnostics.');
    }
  }
  if (deploymentIds.length > 1 && (Object.keys(artifactByDeployment).length !== deploymentIds.length
    || new Set(Object.values(artifactByDeployment).map(value => `${value.scriptEtag}:${value.runtimeBindingsSha256}`)).size !== 1)) {
    pending.push('Multiple deployed versions were captured. Supply matching native script etags and runtime/binding digests for every version before combining their samples.');
  }
  let duplicateSamples = 0, conflictingSamples = 0, incompleteSamples = 0;
  for (const raw of source.events) {
    const event = normalizeInvocation(raw);
    if (!complete(event)) incompleteSamples++;
    const key = event.id && event.kind ? `${event.kind}:${event.id}` : null;
    if (!key) continue;
    if (unique.has(key)) {
      duplicateSamples++;
      if (JSON.stringify(unique.get(key)) !== JSON.stringify(event)) conflictingSamples++;
    } else unique.set(key, event);
  }
  if (incompleteSamples) pending.push(`${incompleteSamples} incomplete invocation sample(s): native CPU/wall time, outcome, status, action, phase or activation evidence is missing.`);
  if (conflictingSamples) failed.push(`${conflictingSamples} duplicate invocation record(s) disagree; review the capture.`);
  const events = [...unique.values()], byKind = {}, clientCancellations = new Map();
  if (source.clientCancellations !== undefined && (!Array.isArray(source.clientCancellations) || source.clientCancellations.length > 300)) throw new Error('Invalid client cancellation proof list.');
  if (source.clientCancellations?.length && (apiVersion !== 3 || source.environment !== 'staging' || source.worker !== 'coliving-calculator-v3-staging')) {
    throw new Error('Client cancellation proofs apply only to the genuine v3 staging runner target.');
  }
  for (const proof of source.clientCancellations || []) {
    const gateway = validateClientCancellation(events, proof);
    if (clientCancellations.has(gateway.id)) throw new Error('Duplicate client cancellation proof.');
    clientCancellations.set(gateway.id, proof.reason);
  }
  for (const kind of ['gateway', 'object']) {
    const selected = events.filter(event => event.kind === kind), usable = selected.filter(event => complete(event) && successful(event));
    const unmarkedSelected = unmarked.filter(event => event.kind === kind), observed = [...selected, ...unmarkedSelected];
    const cold = usable.filter(event => event.phase === 'cold' && (measuredRead(event, apiVersion) || measuredWrite(event, apiVersion))), coldActivations = new Set(cold.map(event => event.activationId)).size;
    const reads = usable.filter(event => event.phase === 'warm' && measuredRead(event, apiVersion));
    const writes = usable.filter(event => event.phase === 'warm' && measuredWrite(event, apiVersion));
    const groups = Object.fromEntries([...new Set(selected.map(event => event.action).filter(Boolean))].sort()
      .map(action => [action, measurements(selected.filter(event => event.action === action))]));
    const explained = selected.filter(event => event.kind === 'gateway' && clientCancellations.has(event.id));
    const unexpectedErrors = observed.filter(event => !explained.includes(event) && (event.outcome !== null && event.outcome !== 'ok'
      || event.status !== null && (event.expectedStatus !== null ? event.status !== event.expectedStatus : event.status < 200 || event.status >= 300)));
    const coverage = paymentActions.filter(action => writes.some(event => event.action === action));
    const limit = kind === 'gateway' ? CPU_REQUIREMENTS.gatewayLimitMs : CPU_REQUIREMENTS.objectLimitMs;
    const exceeded = observed.filter(event => event.cpuTime !== null && event.cpuTime >= limit);
    const all = measurements(observed);
    if (coldActivations < CPU_REQUIREMENTS.coldActivations) pending.push(`${kind}: ${coldActivations}/${CPU_REQUIREMENTS.coldActivations} distinct successful cold activations.`);
    if (reads.length < CPU_REQUIREMENTS.warmReads) pending.push(`${kind}: ${reads.length}/${CPU_REQUIREMENTS.warmReads} successful warm reads.`);
    if (writes.length < CPU_REQUIREMENTS.warmWrites) pending.push(`${kind}: ${writes.length}/${CPU_REQUIREMENTS.warmWrites} successful warm writes.`);
    const missingActions = paymentActions.filter(action => !coverage.includes(action));
    if (missingActions.length) pending.push(`${kind}: missing successful warm payment samples for ${missingActions.join(', ')}.`);
    if (unexpectedErrors.length) failed.push(`${kind}: ${unexpectedErrors.length} unexpected HTTP/runtime error(s).`);
    if (exceeded.length) failed.push(`${kind}: ${exceeded.length} CPU sample(s) at or above ${limit} ms.`);
    if (kind === 'gateway' && all.cpuMs.p95 !== null && all.cpuMs.p95 >= CPU_REQUIREMENTS.gatewayP95TargetMs) targets.push('gateway: p95 CPU is not below 5 ms.');
    if (kind === 'object' && all.cpuMs.max !== null && all.cpuMs.max >= CPU_REQUIREMENTS.objectTargetMs) targets.push('object: at least one CPU sample is not below 1000 ms.');
    byKind[kind] = { all, ...(unmarked.length ? { unmarked: measurements(unmarkedSelected) } : {}), cold: { ...measurements(cold), distinctActivations: coldActivations }, warmReads: measurements(reads),
      warmWrites: measurements(writes), byAction: groups, unexpectedErrors: unexpectedErrors.length,
      expectedRejections: selected.filter(event => event.status >= 400 && event.expectedStatus === event.status && event.outcome === 'ok').length,
      clientCancellations: { ...measurements(explained), byReason: Object.fromEntries(['lost-success-response', 'validated-response']
        .map(reason => [reason, explained.filter(event => clientCancellations.get(event.id) === reason).length])),
        note: 'Native canceled outcomes and timings are retained. These gateway invocations do not count as successful cold, warm-read or warm-write samples.' },
      paymentActionsCovered: coverage, missingPaymentActions: missingActions,
      ...(kind === 'object' ? { authentication: { source: 'application-wall-clock-diagnostic', stage: 'firebase-account-lookup',
        wallMs: measurements(selected.flatMap(event => (event.authStages || []).map(stage => ({ cpuTime: null, wallTime: stage.wallTimeMs })))).wallMs,
        note: 'Lookup wall time is diagnostic only. It is included in native object wall time and is never substituted for native CPU.' } } : {}) };
  }
  const quota = Array.isArray(source.quota) ? source.quota.filter(item => QUOTAS.has(item?.resource) && duration(item.used) !== null
    && duration(item.limit) !== null && item.limit > 0 && /^\d{4}-\d{2}-\d{2}$/.test(item.period || ''))
    .map(item => ({ resource: item.resource, used: item.used, limit: item.limit, period: item.period,
      remaining: Math.max(0, item.limit - item.used) })) : [];
  return { formatVersion: 1, apiVersion, environment: source.environment, worker: source.worker, deploymentId: source.deploymentId, deploymentIds, artifactByDeployment,
    deploymentSamples: Object.fromEntries(deploymentIds.map(id => [id, events.filter(event => event.deploymentId === id).length])),
    status: failed.length ? 'failed' : pending.length ? 'pending' : targets.length ? 'target-missed' : 'passed',
    requirements: CPU_REQUIREMENTS, sampleCount: events.length + unmarked.length, ...(unmarked.length || source.capture?.unmarkedApiInvocations ? { unmarkedSamples: unmarked.length } : {}), duplicateSamples, incompleteSamples, conflictingSamples,
    measurements: byKind, failed, pending, targets,
    quota: { status: quota.length ? 'reported' : 'unavailable', observations: quota },
    scope: 'Native CPU evidence only. Payment correctness, authentication, data preservation and Free quota capacity require separate verification.' };
}

export function parseCpuArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  if (args.length !== 1 || args[0].startsWith('-')) throw new Error(usage);
  return { path: args[0] };
}

export function runCpuReport({ path, read = name => readFileSync(name, 'utf8'), log = console.log }) {
  let text;
  try { text = read(path); } catch { throw new Error('Cannot read the sanitized CPU evidence file. Check its path and permissions.'); }
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 25 * 1024 * 1024) throw new Error('CPU evidence must be text no larger than 25 MiB.');
  const report = reportCpuEvidence(parseCpuEvidence(text));
  log(JSON.stringify(report, null, 2));
  return { report, exitCode: report.status === 'passed' ? 0 : report.status === 'pending' ? 2 : 1 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseCpuArguments(process.argv.slice(2));
    if (args.help) console.log(usage); else process.exitCode = runCpuReport(args).exitCode;
  } catch (error) { console.error(`CPU report stopped: ${error.message}`); process.exitCode = 1; }
}
