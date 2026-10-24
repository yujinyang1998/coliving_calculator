import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Only Cloudflare invocation CPU metrics qualify. Console timings, HTTP elapsed
// time and local benchmarks are useful diagnostics, but are not CPU evidence.
const PATHS = new Set(['/api', '/api/session', '/api/household', '/api/commands', '/api/backup', '/api/health', '/api/other']);
const ACTIONS = new Set(['read', 'backup', 'health', 'editBill', 'attendance', 'submitAttendanceForBills', 'setPolicy', 'addBill',
  'createInvoice', 'changeInvoiceMonth', 'recordPayment', 'recordInvoicePayment', 'correctPayment', 'finalize', 'finalizeBills',
  'submitReimbursement', 'confirmReimbursement', 'cancelReimbursement', 'rejectReimbursement', 'reverseReimbursement',
  'memberRole', 'transferPrimary', 'addResident', 'updateImportedCharge', 'correctImportedAttendance', 'reviewImportedInvoice',
  'applyImportedRoomSplits', 'finalizeImportedInvoices', 'recordImportedPayment', 'recordHistoricalReconciliation',
  'reverseHistoricalReconciliation', 'reverseImportedPayment']);
const OUTCOMES = new Set(['ok', 'exception', 'exceededCpu', 'exceededMemory', 'canceled', 'unknown']);
const QUOTAS = new Set(['workerRequests', 'durableObjectRequests', 'durableObjectDurationGbSeconds', 'durableObjectStorageBytes',
  'd1RowsRead', 'd1RowsWritten', 'd1StorageBytes']);
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : null;
const duration = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const statusCode = value => Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
const usage = 'node tools/verification/cloud-cpu.js <sanitized-evidence.json> (exit 0 passed, 2 pending, 1 failed/target missed)';
export const CPU_REQUIREMENTS = Object.freeze({ coldActivations: 5, warmReads: 30, warmWrites: 30,
  gatewayLimitMs: 10, gatewayP95TargetMs: 5, objectLimitMs: 30000, objectTargetMs: 1000 });
export const REQUIRED_PAYMENT_ACTIONS = Object.freeze(['recordInvoicePayment', 'submitReimbursement', 'confirmReimbursement',
  'reverseReimbursement', 'recordImportedPayment', 'recordHistoricalReconciliation', 'reverseHistoricalReconciliation']);

export function normalizeInvocation(input) {
  const value = input && typeof input === 'object' ? input : {}, attrs = value.attributes || {};
  const executionModel = value.executionModel ?? attrs['cloudflare.execution_model'];
  const nativeKind = executionModel === 'stateless' ? 'gateway' : executionModel === 'stateful' ? 'object' : null;
  const kind = nativeKind && value.kind && nativeKind !== value.kind ? null : value.kind ?? nativeKind;
  const markedPhase = typeof value.cold === 'boolean' ? value.cold ? 'cold' : 'warm' : null;
  const phase = markedPhase && value.phase && markedPhase !== value.phase ? null : value.phase ?? markedPhase;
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
    path: PATHS.has(value.path ?? attrs['url.path']) ? value.path ?? attrs['url.path'] : null,
    action: ACTIONS.has(value.action) ? value.action : null
  };
}

export function parseCpuEvidence(text) {
  let value;
  try { value = JSON.parse(text); } catch { throw new Error('CPU evidence must be valid JSON. No input contents were printed.'); }
  if (value?.formatVersion !== 1 || value.source !== 'cloudflare-native' || !['staging', 'production'].includes(value.environment)
    || !identifier(value.worker) || !identifier(value.deploymentId) || !Array.isArray(value.events) || value.events.length > 100000) {
    throw new Error('Use formatVersion 1, source cloudflare-native, environment, worker, deploymentId and an events array (at most 100000 entries).');
  }
  return value;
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
const isRead = event => event.action === 'read' && ['/api/session', '/api/household'].includes(event.path);
const isWrite = event => event.path === '/api/commands' && event.action && !['read', 'backup', 'health'].includes(event.action);

export function reportCpuEvidence(evidence) {
  // Validate the envelope even when called directly rather than through the CLI.
  const source = parseCpuEvidence(JSON.stringify(evidence));
  const unique = new Map(), pending = [], failed = [], targets = [];
  const declaredVersions = Array.isArray(source.deploymentIds) ? source.deploymentIds : [source.deploymentId];
  const deploymentIds = [...new Set([...declaredVersions, ...source.events.map(value => value?.deploymentId)]
    .filter(value => identifier(value) && !['mixed', 'unknown'].includes(value)))].sort();
  const hash = value => typeof value === 'string' && /^[a-f\d]{64}$/i.test(value);
  const artifactByDeployment = Object.fromEntries(deploymentIds.filter(id => hash(source.artifactByDeployment?.[id]?.scriptEtag)
    && hash(source.artifactByDeployment[id].runtimeBindingsSha256)).map(id => [id, {
      scriptEtag: source.artifactByDeployment[id].scriptEtag.toLowerCase(), runtimeBindingsSha256: source.artifactByDeployment[id].runtimeBindingsSha256.toLowerCase() }]));
  if (source.capture) {
    if (!deploymentIds.length || source.capture.missingVersion) pending.push('The capture is missing native deployment identity for one or more invocations.');
    if (['malformedObjects', 'oversizedObjects', 'incompleteObjects', 'ambiguousMarkers', 'conflictingActions', 'droppedRecords'].some(key => source.capture[key] > 0)) {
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
  const events = [...unique.values()], byKind = {};
  for (const kind of ['gateway', 'object']) {
    const selected = events.filter(event => event.kind === kind), usable = selected.filter(event => complete(event) && successful(event));
    const cold = usable.filter(event => event.phase === 'cold' && (isRead(event) || isWrite(event))), coldActivations = new Set(cold.map(event => event.activationId)).size;
    const reads = usable.filter(event => event.phase === 'warm' && isRead(event));
    const writes = usable.filter(event => event.phase === 'warm' && isWrite(event));
    const groups = Object.fromEntries([...new Set(selected.map(event => event.action).filter(Boolean))].sort()
      .map(action => [action, measurements(selected.filter(event => event.action === action))]));
    const unexpectedErrors = selected.filter(event => event.outcome !== null && event.outcome !== 'ok'
      || event.status !== null && (event.expectedStatus !== null ? event.status !== event.expectedStatus : event.status < 200 || event.status >= 300));
    const coverage = REQUIRED_PAYMENT_ACTIONS.filter(action => writes.some(event => event.action === action));
    const limit = kind === 'gateway' ? CPU_REQUIREMENTS.gatewayLimitMs : CPU_REQUIREMENTS.objectLimitMs;
    const exceeded = selected.filter(event => event.cpuTime !== null && event.cpuTime >= limit);
    const all = measurements(selected);
    if (coldActivations < CPU_REQUIREMENTS.coldActivations) pending.push(`${kind}: ${coldActivations}/${CPU_REQUIREMENTS.coldActivations} distinct successful cold activations.`);
    if (reads.length < CPU_REQUIREMENTS.warmReads) pending.push(`${kind}: ${reads.length}/${CPU_REQUIREMENTS.warmReads} successful warm reads.`);
    if (writes.length < CPU_REQUIREMENTS.warmWrites) pending.push(`${kind}: ${writes.length}/${CPU_REQUIREMENTS.warmWrites} successful warm writes.`);
    const missingActions = REQUIRED_PAYMENT_ACTIONS.filter(action => !coverage.includes(action));
    if (missingActions.length) pending.push(`${kind}: missing successful warm payment samples for ${missingActions.join(', ')}.`);
    if (unexpectedErrors.length) failed.push(`${kind}: ${unexpectedErrors.length} unexpected HTTP/runtime error(s).`);
    if (exceeded.length) failed.push(`${kind}: ${exceeded.length} CPU sample(s) at or above ${limit} ms.`);
    if (kind === 'gateway' && all.cpuMs.p95 !== null && all.cpuMs.p95 >= CPU_REQUIREMENTS.gatewayP95TargetMs) targets.push('gateway: p95 CPU is not below 5 ms.');
    if (kind === 'object' && all.cpuMs.max !== null && all.cpuMs.max >= CPU_REQUIREMENTS.objectTargetMs) targets.push('object: at least one CPU sample is not below 1000 ms.');
    byKind[kind] = { all, cold: { ...measurements(cold), distinctActivations: coldActivations }, warmReads: measurements(reads),
      warmWrites: measurements(writes), byAction: groups, unexpectedErrors: unexpectedErrors.length,
      expectedRejections: selected.filter(event => event.status >= 400 && event.expectedStatus === event.status && event.outcome === 'ok').length,
      paymentActionsCovered: coverage, missingPaymentActions: missingActions };
  }
  const quota = Array.isArray(source.quota) ? source.quota.filter(item => QUOTAS.has(item?.resource) && duration(item.used) !== null
    && duration(item.limit) !== null && item.limit > 0 && /^\d{4}-\d{2}-\d{2}$/.test(item.period || ''))
    .map(item => ({ resource: item.resource, used: item.used, limit: item.limit, period: item.period,
      remaining: Math.max(0, item.limit - item.used) })) : [];
  return { formatVersion: 1, environment: source.environment, worker: source.worker, deploymentId: source.deploymentId, deploymentIds, artifactByDeployment,
    deploymentSamples: Object.fromEntries(deploymentIds.map(id => [id, events.filter(event => event.deploymentId === id).length])),
    status: failed.length ? 'failed' : pending.length ? 'pending' : targets.length ? 'target-missed' : 'passed',
    requirements: CPU_REQUIREMENTS, sampleCount: events.length, duplicateSamples, incompleteSamples, conflictingSamples,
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
