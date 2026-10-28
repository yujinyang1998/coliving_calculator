import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeInvocation, normalizeUnmarkedInvocation, MAX_UNMARKED_INVOCATIONS, parseCpuEvidence, reportCpuEvidence, validateClientCancellation } from './cloud-cpu.js';
import { privateEvidencePath } from './capture-cloud-cpu.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WORKER = 'coliving-calculator-v3-staging';
const uuid = value => typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
const hash = value => typeof value === 'string' && /^[a-f\d]{64}$/i.test(value);
const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
const counterKeys = ['stderrBytes', 'parsedObjects', 'malformedObjects', 'oversizedObjects', 'incompleteObjects', 'invocationRecords',
  'ignoredRecords', 'ambiguousMarkers', 'conflictingActions', 'conflictingStorage', 'droppedRecords', 'missingCpuTime', 'missingWallTime', 'missingStatus', 'missingVersion', 'collectionFailures', 'unmarkedApiInvocations', 'truncatedInvocations'];
const reasons = new Set(['permission-check', 'validation-check', 'stale-revision-check']);
const usage = 'node tools/verification/merge-cloud-cpu.js [--billing-v3] --output .private/verification/merged.json (--artifacts <private-manifest.json> | --native-versions <private-version-exports.json>) [--expectations <private-expected-4xx.json>] [--client-cancellations <private-proof-manifest.json>] <capture1.json> [capture2.json ...]';

export function parseMergeArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  const result = { inputs: [] }, seen = new Set();
  for (let n = 0; n < args.length; n++) {
    const arg = args[n];
    if (!arg.startsWith('-')) { result.inputs.push(arg); continue; }
    if (arg === '--billing-v3' && !seen.has(arg)) { seen.add(arg); result.billingV3 = true; continue; }
    if (!['--output', '--artifacts', '--native-versions', '--expectations', '--client-cancellations'].includes(arg) || seen.has(arg) || !args[n + 1] || args[n + 1].startsWith('-')) throw Error(usage);
    seen.add(arg); result[arg.slice(2)] = args[++n];
  }
  if (!result.output || !!result.artifacts === !!result['native-versions'] || !result.inputs.length) throw Error(usage);
  return result;
}

export function artifactManifestFromVersions(input) {
  if (!Array.isArray(input) || !input.length) throw Error('Native version exports must be a nonempty array of version API responses.');
  const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
  const manifest = {};
  for (const response of input) {
    const version = response?.result || response, resources = version?.resources;
    if (!uuid(version?.id) || !hash(resources?.script?.etag) || !resources.script_runtime || typeof resources.script_runtime !== 'object'
      || Array.isArray(resources.script_runtime) || !Array.isArray(resources.bindings)) throw Error('Every native version needs its ID, script etag, runtime settings and complete bindings.');
    const body = stable({ script_runtime: resources.script_runtime, bindings: resources.bindings.map(stable).sort((left, right) => {
      const a = JSON.stringify(left), b = JSON.stringify(right); return a < b ? -1 : a > b ? 1 : 0;
    }) });
    const proof = { scriptEtag: resources.script.etag.toLowerCase(), runtimeBindingsSha256: sha256(JSON.stringify(body)) };
    if (manifest[version.id] && JSON.stringify(manifest[version.id]) !== JSON.stringify(proof)) throw Error('Native version exports disagree for the same deployment ID.');
    manifest[version.id] = proof;
  }
  return manifest;
}

/** Offline only. Retain every invocation, error and collection diagnostic.
 * Duplicate IDs are retained for the existing reporter to check, not counted
 * as new samples. No filter can hide slow requests or incomplete captures. */
export function mergeCpuEvidence({ captures, artifactManifest, expectations = [], clientCancellations = [], billingV3 = true }) {
  if (!Array.isArray(captures) || !captures.length || captures.length > 64 || !artifactManifest || typeof artifactManifest !== 'object'
    || Array.isArray(artifactManifest) || !Array.isArray(expectations) || !Array.isArray(clientCancellations) || clientCancellations.length > 300
    || billingV3 !== true) throw Error('Choose one to sixty-four current-v3 captures, an artifact manifest and optional reviewed expectation lists.');
  const worker = WORKER;
  const events = [], unmarkedInvocations = [], inputSources = [], deploymentIds = new Set(), artifacts = {}, capture = { mergedFiles: captures.length };
  const addArtifact = (id, value) => {
    if (!uuid(id) || !hash(value?.scriptEtag) || !hash(value?.runtimeBindingsSha256)) return;
    const normalized = { scriptEtag: value.scriptEtag.toLowerCase(), runtimeBindingsSha256: value.runtimeBindingsSha256.toLowerCase() };
    if (artifacts[id] && JSON.stringify(artifacts[id]) !== JSON.stringify(normalized)) throw Error('Artifact proofs disagree for the same native deployment. Retain and investigate the source files.');
    artifacts[id] = normalized;
  };
  for (const [id, value] of Object.entries(artifactManifest)) addArtifact(id, value);
  for (const input of captures) {
    if (typeof input.text !== 'string' || Buffer.byteLength(input.text, 'utf8') > 25 * 1024 * 1024) throw Error('Each capture must be JSON text no larger than 25 MiB.');
    const source = parseCpuEvidence(input.text);
    if (source.environment !== 'staging' || source.worker !== worker) throw Error('Only captures from the configured staging Worker and API version may be merged. Production and other workers are forbidden.');
    const unmarked = (source.unmarkedInvocations || []).map(normalizeUnmarkedInvocation), declared = source.deploymentIds || [source.deploymentId];
    if (!Array.isArray(declared) || declared.some(id => !uuid(id) && !(unmarked.length && id === 'unknown')) || source.events.some(event => !uuid(event.deploymentId))) throw Error('Every capture and invocation needs its actual native deployment identity before merging.');
    for (const id of declared.filter(uuid)) deploymentIds.add(id);
    for (const [id, value] of Object.entries(source.artifactByDeployment || {})) addArtifact(id, value);
    for (const value of source.events) {
      deploymentIds.add(value.deploymentId);
      const event = normalizeInvocation(value);
      // All deliberate rejections must be justified by this merge's explicit
      // expectation file, even if an earlier derived file annotated them.
      event.expectedStatus = null;
      events.push({ ...event,
        eventTimestamp: Number.isSafeInteger(value.eventTimestamp) && value.eventTimestamp >= 0 ? value.eventTimestamp : null,
        idSource: ['native', 'trace-correlation'].includes(value.idSource) ? value.idSource : null,
        executionModel: ['stateless', 'stateful', 'durableObject'].includes(value.executionModel) ? value.executionModel : null,
        entrypoint: typeof value.entrypoint === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value.entrypoint) ? value.entrypoint : null,
        ...(value.metricSource === 'cloudflare-graphql-single-request' ? { metricSource: value.metricSource } : {}),
      });
    }
    const retainedUnmarked = Math.min(unmarked.length, MAX_UNMARKED_INVOCATIONS - unmarkedInvocations.length);
    for (const event of unmarked) {
      if (uuid(event.deploymentId)) deploymentIds.add(event.deploymentId);
      else if (event.deploymentId !== null) throw Error('An unmarked native deployment identity is invalid.');
    }
    unmarkedInvocations.push(...unmarked.slice(0, retainedUnmarked));
    if (retainedUnmarked < unmarked.length) capture.droppedRecords = (capture.droppedRecords || 0) + unmarked.length - retainedUnmarked;
    for (const key of counterKeys) {
      const value = source.capture?.[key];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw Error('Capture diagnostics must be nonnegative integer counters.');
      if (value !== undefined && key !== 'unmarkedApiInvocations') capture[key] = (capture[key] || 0) + value;
    }
    const unmarkedCount = Math.max(source.capture?.unmarkedApiInvocations || 0, unmarked.length);
    capture.unmarkedApiInvocations = (capture.unmarkedApiInvocations || 0) + unmarkedCount;
    if (unmarked.some(event => !event.deploymentId) && !source.capture?.missingVersion) capture.missingVersion = (capture.missingVersion || 0) + unmarked.filter(event => !event.deploymentId).length;
    const sourceCapture = Object.fromEntries(counterKeys.filter(key => source.capture?.[key] !== undefined).map(key => [key, source.capture[key]]));
    sourceCapture.unmarkedApiInvocations = unmarkedCount;
    for (const key of ['startedAt', 'endedAt']) if (typeof source.capture?.[key] === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(source.capture[key])) sourceCapture[key] = source.capture[key];
    if (['manual', 'timeout', 'child-error', 'child-exit'].includes(source.capture?.stopReason)) sourceCapture.stopReason = source.capture.stopReason;
    if (source.capture?.childExitCode === null || Number.isInteger(source.capture?.childExitCode)) sourceCapture.childExitCode = source.capture.childExitCode;
    if (sourceCapture.stopReason === 'child-error' || sourceCapture.stopReason === 'child-exit' && sourceCapture.childExitCode !== 0) capture.collectionFailures = (capture.collectionFailures || 0) + 1;
    const fields = ['cpuTime', 'wallTime', 'responseStatus', 'executionModel', 'entrypoint', 'scriptVersion', 'invocationId'];
    sourceCapture.nativeFieldPresence = Object.fromEntries(fields.filter(key => Number.isSafeInteger(source.capture?.nativeFieldPresence?.[key]) && source.capture.nativeFieldPresence[key] >= 0).map(key => [key, source.capture.nativeFieldPresence[key]]));
    inputSources.push({ file: basename(input.name || `capture-${inputSources.length + 1}.json`), sha256: sha256(input.text),
      events: source.events.length, unmarkedInvocations: unmarked.length, retainedUnmarkedInvocations: retainedUnmarked, environment: source.environment, deploymentIds: declared, capture: sourceCapture });
  }
  const versions = [...deploymentIds].sort();
  if (!versions.length && !unmarkedInvocations.length || versions.some(id => !artifacts[id])) throw Error('Supply the native script etag and canonical runtime/binding SHA-256 for every captured deployment.');
  if (versions.length && new Set(versions.map(id => `${artifacts[id].scriptEtag}:${artifacts[id].runtimeBindingsSha256}`)).size !== 1) throw Error('Captured deployments are different artifacts. Run separate acceptance reports; do not merge them.');
  const applied = [], seen = new Set();
  for (const expectation of expectations) {
    const traceId = expectation?.traceId, status = expectation?.status, path = expectation?.path, action = expectation?.action;
    if (!uuid(traceId) || !Number.isInteger(status) || status < 400 || status >= 500 || status === 429 || !reasons.has(expectation?.reason)
      || typeof path !== 'string' || typeof action !== 'string'
      || normalizeInvocation({ path, action }).path !== path || normalizeInvocation({ path, action }).action !== action
      || seen.has(traceId)) throw Error('Expected rejections need a unique exact trace, allowlisted path/action, reason code and deliberate 4xx status other than 429.');
    seen.add(traceId);
    const matches = events.filter(event => event.traceId === traceId);
    if (!matches.length || matches.some(event => event.status !== status || event.path !== path || event.action !== action || event.outcome !== 'ok'
      || event.expectedStatus !== null && event.expectedStatus !== status)) throw Error('Expected rejection does not match every captured event on its exact trace. No event was hidden or relabelled.');
    for (const event of matches) event.expectedStatus = status;
    applied.push({ traceId, status, path, action, reason: expectation.reason, eventCount: matches.length });
  }
  const cancellationProofs = [], seenCancellations = new Set();
  for (const input of clientCancellations) {
    if (typeof input?.report?.text !== 'string' || Buffer.byteLength(input.report.text, 'utf8') > 3 * 1024 * 1024
      || seenCancellations.has(input.traceId)) throw Error('Client cancellation needs a unique exact trace and a genuine v3 runner report.');
    let original;
    try { original = JSON.parse(input.report.text); } catch { throw Error('Client cancellation runner proof must be valid JSON.'); }
    // Retain only verification metadata, never household data or credential fields.
    const pick = (value, keys) => Object.fromEntries(keys.map(key => [key, value?.[key]]));
    const runner = { ...pick(original, ['formatVersion', 'kind', 'environment', 'mode', 'status', 'startedAt', 'endedAt']),
      counts: pick(original?.counts, ['requests', 'checks', 'passedChecks']),
      checks: Array.isArray(original?.checks) ? original.checks.map(row => pick(row, ['id', 'passed'])) : null,
      requests: Array.isArray(original?.requests) ? original.requests.map(row => pick(row, ['traceId', 'phase', 'method', 'path', 'action', 'status', 'expectedStatus', 'startedAt', 'endedAt'])) : null };
    const proof = { traceId: input.traceId, reason: input.reason, reportSha256: sha256(input.report.text), runner };
    validateClientCancellation(events, proof);
    cancellationProofs.push(proof); seenCancellations.add(proof.traceId);
  }
  const result = { formatVersion: 1, apiVersion: 3, source: 'cloudflare-native', environment: 'staging', worker,
    deploymentId: versions.length === 1 ? versions[0] : versions.length ? 'mixed' : 'unknown', deploymentIds: versions,
    artifactByDeployment: Object.fromEntries(versions.map(id => [id, artifacts[id]])), events, unmarkedInvocations, capture,
    ...(cancellationProofs.length ? { clientCancellations: cancellationProofs } : {}),
    merge: { inputSources, retainedEvents: events.length, retainedUnmarkedInvocations: unmarkedInvocations.length, expectedRejections: applied } };
  // Validate the envelope and expose unresolved diagnostics through the existing
  // acceptance reporter. Incomplete metrics still remain pending there.
  reportCpuEvidence(result);
  return result;
}

export function runMerge({ inputs, artifacts, 'native-versions': nativeVersions, expectations, 'client-cancellations': clientCancellationFile, output, billingV3 = true, root = ROOT, log = console.log }) {
  function readPrivate(path) {
    try {
      const file = privateEvidencePath(root, path), actual = realpathSync(file), inside = relative(realpathSync(resolve(root, '.private')), actual);
      if (isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`)) throw Error();
      return readFileSync(actual, 'utf8');
    } catch { throw Error('Cannot read an existing JSON file inside this repository’s private directory. No input contents were printed.'); }
  }
  let artifactManifest, expected;
  const artifactText = readPrivate(artifacts || nativeVersions), expectationText = expectations ? readPrivate(expectations) : '[]';
  try { artifactManifest = JSON.parse(artifactText); expected = JSON.parse(expectationText); }
  catch { throw Error('Artifact and expected-rejection files must be valid JSON. No input contents were printed.'); }
  if (nativeVersions) artifactManifest = artifactManifestFromVersions(artifactManifest);
  let cancellations = [], cancellationText;
  if (clientCancellationFile) {
    cancellationText = readPrivate(clientCancellationFile);
    try { cancellations = JSON.parse(cancellationText); } catch { throw Error('Client cancellation manifest must be valid JSON.'); }
    if (!Array.isArray(cancellations) || cancellations.length > 300) throw Error('Client cancellation manifest must contain a bounded proof list.');
    cancellations = cancellations.map(row => ({ traceId: row?.traceId, reason: row?.reason, report: { text: readPrivate(row?.report) } }));
  }
  const result = mergeCpuEvidence({ captures: inputs.map(name => ({ name, text: readPrivate(name) })), artifactManifest, expectations: expected, clientCancellations: cancellations, billingV3 });
  result.merge.artifactManifestSha256 = sha256(artifactText);
  result.merge.expectedRejectionsSha256 = sha256(expectationText);
  if (cancellationText) result.merge.clientCancellationsSha256 = sha256(cancellationText);
  const target = privateEvidencePath(root, output);
  try { writeFileSync(target, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch { throw Error('Choose a new writable private output file. Existing evidence was not overwritten.'); }
  const report = reportCpuEvidence(result);
  log(`Merged ${inputs.length} source capture(s), retained ${result.events.length} invocation records, acceptance ${report.status}. Run cloud-cpu.js on the merged file for the full report.`);
  return { output: target, status: report.status };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const args = parseMergeArguments(process.argv.slice(2)); if (args.help) console.log(usage); else runMerge(args); }
  catch (error) { console.error(`CPU merge stopped: ${error.message}`); process.exitCode = 1; }
}
