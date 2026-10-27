import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeInvocation, normalizeUnmarkedInvocation, parseCpuEvidence, reportCpuEvidence } from './cloud-cpu.js';
import { privateEvidencePath } from './capture-cloud-cpu.js';

const numeric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const timestamp = value => Number.isSafeInteger(value) && value >= 0 ? Math.floor(value / 1000) * 1000 : null;
const key = (kind, version, time) => `${kind}:${version}:${time}`;
const usage = 'node tools/verification/enrich-cloud-cpu.js <capture.json> <native-samples.json> <new-private-output.json>';

// Only an unsampled group containing exactly one request can supply an
// individual timing. Never assign one grouped percentile to several requests.
export function enrichCpuEvidence(capture, analytics) {
  const source = parseCpuEvidence(JSON.stringify(capture));
  if (analytics?.source !== 'cloudflare-graphql-native' || analytics.available !== true
    || analytics.units?.cpu !== 'microseconds' || analytics.units?.wall !== 'microseconds' || !Array.isArray(analytics.metrics)) {
    throw new Error('Use the successful native GraphQL sample export with explicit microsecond units.');
  }
  const checked = reportCpuEvidence(source);
  const result = { formatVersion: 1, ...(source.apiVersion ? { apiVersion: source.apiVersion } : {}), source: 'cloudflare-native', environment: source.environment, worker: source.worker,
    deploymentId: source.deploymentId, deploymentIds: checked.deploymentIds, artifactByDeployment: checked.artifactByDeployment,
    events: source.events.map(value => ({ ...normalizeInvocation(value), eventTimestamp: Number.isSafeInteger(value.eventTimestamp) && value.eventTimestamp >= 0 ? value.eventTimestamp : null,
      idSource: ['native', 'trace-correlation'].includes(value.idSource) ? value.idSource : null,
      executionModel: ['stateless', 'stateful', 'durableObject'].includes(value.executionModel) ? value.executionModel : null,
      entrypoint: typeof value.entrypoint === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value.entrypoint) ? value.entrypoint : null })),
    unmarkedInvocations: (source.unmarkedInvocations || []).map(normalizeUnmarkedInvocation) };
  if (source.capture) {
    const keys = ['stderrBytes', 'parsedObjects', 'malformedObjects', 'oversizedObjects', 'incompleteObjects', 'invocationRecords', 'ignoredRecords',
      'ambiguousMarkers', 'conflictingActions', 'conflictingStorage', 'droppedRecords', 'missingCpuTime', 'missingWallTime', 'missingStatus', 'missingVersion', 'collectionFailures', 'unmarkedApiInvocations', 'truncatedInvocations'];
    result.capture = Object.fromEntries(keys.filter(key => numeric(source.capture[key])).map(key => [key, source.capture[key]]));
    if (['manual', 'timeout', 'child-error', 'child-exit'].includes(source.capture.stopReason)) result.capture.stopReason = source.capture.stopReason;
    if (source.capture.childExitCode === null || Number.isInteger(source.capture.childExitCode)) result.capture.childExitCode = source.capture.childExitCode;
  }
  if (result.unmarkedInvocations.length) {
    result.capture ||= {};
    result.capture.unmarkedApiInvocations = Math.max(result.capture.unmarkedApiInvocations || 0, result.unmarkedInvocations.length);
  }
  if (checked.quota.status === 'reported') result.quota = checked.quota.observations;
  const groups = new Map(), captured = new Map();
  // No individual analytics attribution is safe while an unmarked native
  // record cannot be placed in a deployment/time group at all.
  const unresolvedUnmarked = result.unmarkedInvocations.some(event => !event.deploymentId || timestamp(event.eventTimestamp) === null);
  const diagnostics = { matched: 0, filledCpu: 0, filledWall: 0, unmatched: 0, ambiguous: 0, groupedOrSampled: 0, conflictingNativeMetrics: 0 };
  for (const event of [...result.events, ...result.unmarkedInvocations]) {
    const time = timestamp(event.eventTimestamp);
    if (time === null || !event.deploymentId) continue;
    const id = key(event.kind, event.deploymentId, time);
    if (!captured.has(id)) captured.set(id, []);
    captured.get(id).push(event);
  }
  for (const account of analytics.metrics) for (const kind of ['gateway', 'object']) {
    for (const row of Array.isArray(account?.[kind]) ? account[kind] : []) {
      const parsed = typeof row.dimensions?.datetime === 'string' ? Date.parse(row.dimensions.datetime) : NaN;
      if (!Number.isSafeInteger(parsed) || parsed % 1000 || !row.dimensions?.scriptVersion) continue;
      const id = key(kind, row.dimensions.scriptVersion, parsed);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(row);
    }
  }
  for (const event of result.events) {
    if (numeric(event.cpuTime) && numeric(event.wallTime)) continue;
    const time = timestamp(event.eventTimestamp), id = key(event.kind, event.deploymentId, time), rows = groups.get(id) || [];
    if (time === null || !event.deploymentId || !rows.length) { diagnostics.unmatched++; continue; }
    if (unresolvedUnmarked || rows.length !== 1 || captured.get(id)?.length !== 1 || captured.has(key(null, event.deploymentId, time))) { diagnostics.ambiguous++; continue; }
    const row = rows[0];
    if (row.sum?.requests !== 1 || row.avg?.sampleInterval !== 1) { diagnostics.groupedOrSampled++; continue; }
    const quantiles = row.quantiles || {}, cpu = event.kind === 'gateway' ? row.max?.cpuTime : quantiles.cpuTimeP50;
    if (!numeric(cpu) || !numeric(row.max?.wallTime) || ['cpuTimeP50', 'cpuTimeP95', 'cpuTimeP99'].some(field => quantiles[field] !== cpu)) {
      diagnostics.conflictingNativeMetrics++; continue;
    }
    if (event.outcome === 'ok' && row.dimensions.status !== 'success') { diagnostics.conflictingNativeMetrics++; continue; }
    if (numeric(event.cpuTime) && event.cpuTime !== cpu / 1000 || numeric(event.wallTime) && event.wallTime !== row.max.wallTime / 1000) {
      diagnostics.conflictingNativeMetrics++; continue;
    }
    if (!numeric(event.cpuTime)) { event.cpuTime = cpu / 1000; diagnostics.filledCpu++; }
    if (!numeric(event.wallTime)) { event.wallTime = row.max.wallTime / 1000; diagnostics.filledWall++; }
    event.metricSource = 'cloudflare-graphql-single-request';
    event.nativeMetricSecond = new Date(time).toISOString();
    diagnostics.matched++;
  }
  result.nativeEnrichment = { source: 'cloudflare-graphql-native', unitsConvertedFrom: 'microseconds', ...diagnostics };
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--help') console.log(usage);
    else {
      if (args.length !== 3 || args.some(arg => arg.startsWith('--'))) throw new Error(usage);
      const root = resolve(dirnameFromModule(), '../..'), output = privateEvidencePath(root, args[2]);
      let capture, analytics;
      try { capture = JSON.parse(readFileSync(args[0], 'utf8')); analytics = JSON.parse(readFileSync(args[1], 'utf8')); }
      catch { throw new Error('Cannot read the capture or native sample export as JSON. Input contents were not printed.'); }
      const result = enrichCpuEvidence(capture, analytics);
      try { writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
      catch { throw new Error('The output must be a new writable private file. Existing evidence was not overwritten.'); }
      console.log(JSON.stringify(result.nativeEnrichment));
    }
  } catch (error) { console.error(`CPU enrichment stopped: ${error.message}`); process.exitCode = 1; }
}

function dirnameFromModule() { return fileURLToPath(new URL('.', import.meta.url)); }
