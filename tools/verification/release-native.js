import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateEvidencePath } from './capture-cloud-cpu.js';
import { mergeCpuEvidence } from './merge-cloud-cpu.js';
import { normalizeInvocation, parseCpuEvidence, reportCpuEvidence } from './cloud-cpu.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
const sha = value => createHash('sha256').update(value).digest('hex');
const fingerprint = value => value && /^[a-f\d]{64}$/i.test(value.scriptEtag || '') && /^[a-f\d]{64}$/i.test(value.runtimeBindingsSha256 || '')
  ? `${value.scriptEtag.toLowerCase()}:${value.runtimeBindingsSha256.toLowerCase()}` : null;
const nativeName = name => /^(?:native(?:-\d+)?|cold-\d+-native)\.json$/.test(name);
const artifactsName = name => /^(?:artifacts|cold-\d+-artifacts)\.json$/.test(name);
const reportName = name => /^(?:auth|financial|historical(?:-preflight)?|ui|performance|cold-report)\.json$/.test(name);

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return walk(path);
    if (entry.isFile()) return [path];
    throw Error('Linked retained release evidence is unsupported.');
  });
}

/** Native acceptance includes same-artifact earlier attempts, including failures.
 * A new run ID cannot reset a slow request or incomplete native collection. */
export function assessNative(directories, observation, { root = ROOT, retainedEvidence = [] } = {}) {
  root = resolve(root);
  const expected = fingerprint(observation?.artifact);
  if (!uuid(observation?.deploymentId) || !expected || !Array.isArray(retainedEvidence)) throw Error('Current staging artifact proof is required.');
  const consumed = new Map(), selected = new Map(), reports = new Map(), networks = new Map(), artifactManifest = { [observation.deploymentId]: observation.artifact };
  function read(path) {
    privateEvidencePath(root, path.endsWith('.jsonl') ? path + '.json' : path);
    const file = resolve(root, path);
    if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()) throw Error('Native inputs must be regular private files.');
    if (!consumed.has(file)) {
      const text = readFileSync(file, 'utf8');
      if (Buffer.byteLength(text) > 25 * 1024 * 1024) throw Error('Native input exceeds the existing evidence limit.');
      consumed.set(file, { text, sha256: sha(text) });
    }
    return { file, ...consumed.get(file) };
  }
  function addProof(map, id, proof) {
    const value = fingerprint(proof);
    if (!uuid(id) || !value) throw Error('Retained native artifact proof is missing or invalid.');
    if (map[id] && fingerprint(map[id]) !== value) throw Error('Retained native artifact proofs disagree.');
    map[id] = { scriptEtag: proof.scriptEtag.toLowerCase(), runtimeBindingsSha256: proof.runtimeBindingsSha256.toLowerCase() };
  }
  function group({ captures, artifacts, reportPaths, networkPaths = [], required, current = false }) {
    const proofs = {};
    for (const path of artifacts) {
      const value = JSON.parse(read(path).text);
      if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) throw Error('Retained artifact maps must be nonempty objects.');
      for (const [id, proof] of Object.entries(value)) addProof(proofs, id, proof);
    }
    const inputs = captures.map(path => {
      const input = read(path), source = parseCpuEvidence(input.text);
      for (const [id, proof] of Object.entries(source.artifactByDeployment || {})) addProof(proofs, id, proof);
      return { ...input, source };
    });
    let included = false;
    for (const input of inputs) {
      const { source } = input;
      const ids = [...new Set([...(source.deploymentIds || [source.deploymentId]), ...source.events.map(row => row.deploymentId),
        ...(source.unmarkedInvocations || []).map(row => row.deploymentId)].filter(uuid))];
      const values = ids.map(id => fingerprint(proofs[id]));
      const known = values.filter(Boolean), matches = known.some(value => value === expected);
      const groupMatches = Object.values(proofs).some(proof => fingerprint(proof) === expected);
      if (!required && known.length === ids.length && known.length && known.every(value => value !== expected)) continue;
      if (!required && !matches && !groupMatches && known.length === ids.length && known.length) continue;
      if (values.some(value => !value) || !known.length || known.some(value => value !== expected)) {
        throw Error('Retained native capture has missing, mixed or different artifact proof; no samples were discarded.');
      }
      if (source.environment !== 'staging' || source.worker !== 'coliving-calculator-v3-staging') throw Error('Only pinned staging native captures are supported.');
      for (const id of ids) addProof(artifactManifest, id, proofs[id]);
      selected.set(input.file, { name: relative(root, input.file).replaceAll('\\', '/'), text: input.text,
        current: current || selected.get(input.file)?.current === true });
      included = true;
    }
    if (included || current) for (const path of reportPaths) {
      const input = read(path); reports.set(input.file, { ...input, current: current || reports.get(input.file)?.current === true });
    }
    if (current) for (const path of networkPaths) { const input = read(path); networks.set(input.file, input); }
  }
  function managed(directory, required, current = false) {
    const files = walk(directory), inputs = files.filter(file => nativeName(basename(file)) || artifactsName(basename(file)) || reportName(basename(file))
      || current && basename(file) === 'network.jsonl');
    const checkpoint = join(directory, 'completed.json');
    if (inputs.length && existsSync(checkpoint)) {
      const record = JSON.parse(read(checkpoint).text);
      if (!Array.isArray(record.outputs)) throw Error('Managed native evidence needs its original checkpoint hashes.');
      const hashes = new Map(record.outputs.map(item => [resolve(root, item.path), item.sha256]));
      for (const file of inputs) if (hashes.get(file) !== read(file).sha256) throw Error('Managed native evidence changed since its original checkpoint.');
    }
    group({ captures: files.filter(file => nativeName(basename(file))), artifacts: files.filter(file => artifactsName(basename(file))),
      reportPaths: files.filter(file => reportName(basename(file))), networkPaths: files.filter(file => basename(file) === 'network.jsonl'), required, current });
  }
  const currentDirectories = [...new Set(directories.map(directory => resolve(root, directory)))];
  for (const directory of currentDirectories) managed(directory, true, true);
  const currentRuns = new Set(currentDirectories.map(dirname)), managedRoot = resolve(root, '.private/verification/releases');
  if (existsSync(managedRoot)) for (const run of readdirSync(managedRoot, { withFileTypes: true })) {
    const directory = join(managedRoot, run.name);
    if (!run.isDirectory()) throw Error('Linked managed release directories are unsupported.');
    if (currentRuns.has(directory) || !existsSync(join(directory, 'run.json'))) continue;
    for (const attempt of readdirSync(directory, { withFileTypes: true })) {
      if (!/^attempt-\d{4}$/.test(attempt.name)) continue;
      if (!attempt.isDirectory()) throw Error('Linked managed release attempts are unsupported.');
      managed(join(directory, attempt.name), false);
    }
  }
  for (const entry of retainedEvidence) {
    if (!entry || Object.keys(entry).some(key => !['captures', 'artifacts', 'reports'].includes(key))
      || !Array.isArray(entry.captures) || !entry.captures.length || entry.captures.some(path => typeof path !== 'string')
      || typeof entry.artifacts !== 'string' || !Array.isArray(entry.reports) || entry.reports.some(path => typeof path !== 'string')) {
      throw Error('Declare only retained captures, their artifact map and original reports. Extra annotations are unsupported.');
    }
    group({ captures: entry.captures, artifacts: [entry.artifacts], reportPaths: entry.reports, required: true });
  }
  const captures = [...selected.values()], currentCaptures = captures.filter(input => input.current), events = captures.flatMap(input => JSON.parse(input.text).events || []);
  const expectations = new Map(), clientCancellations = new Map(), annotationFindings = [];
  for (const { text, file, current } of reports.values()) {
    const report = JSON.parse(text);
    if (report.kind !== 'billing-v3-genuine-auth-api' || report.status !== 'passed') continue;
    for (const request of report.requests || []) {
      if ([401, 403, 409, 422].includes(request.expectedStatus) && request.status === request.expectedStatus) {
        const value = { traceId: request.traceId, status: request.status, path: request.path, action: request.action,
          reason: request.status === 409 ? 'stale-revision-check' : request.status === 422 ? 'validation-check' : 'permission-check' };
        const matches = events.filter(event => event.traceId === request.traceId).map(normalizeInvocation);
        const normalized = normalizeInvocation(value);
        const code = !uuid(value.traceId) || normalized.path !== value.path || normalized.action !== value.action ? 'RUNNER_REJECTION_METADATA_INVALID'
          : !matches.length ? 'NATIVE_REJECTION_TRACE_MISSING'
          : matches.some(event => event.action === null || event.status === null || !event.outcome) ? 'NATIVE_REJECTION_CLASSIFICATION_UNAVAILABLE'
          : matches.some(event => event.status !== value.status || event.path !== value.path || event.action !== value.action || event.outcome !== 'ok') ? 'NATIVE_REJECTION_MISMATCH' : null;
        if (code) {
          annotationFindings.push({ code, traceId: uuid(value.traceId) ? value.traceId : null,
            source: relative(root, file).replaceAll('\\', '/'), current, matchingRecords: matches.length });
          continue;
        }
        const previous = expectations.get(request.traceId);
        if (previous && JSON.stringify(previous) !== JSON.stringify(value)) throw Error('Retained rejection proofs disagree.');
        expectations.set(request.traceId, value);
      }
      if (request.phase === 'lost-success-response' && events.some(event => event.traceId === request.traceId && event.kind === 'gateway' && event.outcome === 'canceled')) {
        const previous = clientCancellations.get(request.traceId);
        if (previous && previous.report.text !== text) throw Error('Retained cancellation proofs disagree.');
        clientCancellations.set(request.traceId, { traceId: request.traceId, reason: 'lost-success-response', report: { text } });
      }
    }
  }
  const merged = mergeCpuEvidence({ captures, artifactManifest, expectations: [...expectations.values()], clientCancellations: [...clientCancellations.values()] });
  merged.merge.inputSources.forEach((source, index) => { source.path = captures[index].name; });
  const currentTraces = new Set(currentCaptures.flatMap(input => JSON.parse(input.text).events || []).map(row => row.traceId));
  const currentMerged = mergeCpuEvidence({ captures: currentCaptures, artifactManifest,
    expectations: [...expectations.values()].filter(row => currentTraces.has(row.traceId)),
    clientCancellations: [...clientCancellations.values()].filter(row => currentTraces.has(row.traceId)) });
  currentMerged.merge.inputSources.forEach((source, index) => { source.path = currentCaptures[index].name; });
  const inventory = new Map(), inventoryGaps = [], networkCounts = new Map();
  let untracedRequests = 0, incompleteRequests = 0;
  function remember(request, source) {
    if (!Number.isInteger(request.status) || request.status < 200 || request.status >= 300) return;
    if (request.complete === false) { incompleteRequests++; return; }
    if (!uuid(request.traceId)) { untracedRequests++; return; }
    const path = request.path?.split('?')[0], previous = inventory.get(request.traceId);
    if (previous && (previous.path !== path || previous.status !== request.status)) inventoryGaps.push('Conflicting request trace metadata.');
    inventory.set(request.traceId, { traceId: request.traceId, path, status: request.status, source });
  }
  for (const input of networks.values()) {
    const rows = input.text.split(/\r?\n/).filter(Boolean).map(text => JSON.parse(text));
    for (const row of rows) if (row.kind === 'application') {
      remember(row, 'network');
      if (row.complete === true && row.status >= 200 && row.status < 300) networkCounts.set(dirname(input.file), (networkCounts.get(dirname(input.file)) || 0) + 1);
    }
  }
  for (const input of reports.values()) if (input.current) {
    const value = JSON.parse(input.text);
    for (const row of value.requests || []) remember(row, 'journey');
    if (value.kind === 'genuine-staging-performance') {
      for (const measurement of value.measurements || []) for (const row of measurement.requests || []) {
        remember({ ...row, path: row.scope === 'backup' ? '/api/backup' : '/api/v3/' + row.scope }, 'performance');
      }
    }
    if (value.kind === 'identical-frozen-candidate-staging-uploads') {
      for (const upload of value.deployments || []) remember({ traceId: upload.native?.traceId, path: '/api/v3/startup', status: 200 }, 'cold');
    }
    if (value.status === 'passed' && ['billing-v3-genuine-hosted-ui-read-only', 'genuine-staging-performance'].includes(value.kind)
      && !(networkCounts.get(dirname(input.file)) > 0)) inventoryGaps.push('A browser journey lacks its complete application network inventory.');
    if (value.kind === 'billing-v3-genuine-hosted-ui-read-only' && value.status === 'passed' && Number.isInteger(value.counters?.apiReads)
      && (networkCounts.get(dirname(input.file)) || 0) < value.counters.apiReads) inventoryGaps.push('Browser network inventory is smaller than the observed UI read count.');
  }
  const canceled = new Set((currentMerged.clientCancellations || []).map(row => row.traceId));
  const missingPairs = [];
  for (const request of inventory.values()) {
    const matches = currentMerged.events.filter(event => event.traceId === request.traceId);
    const missing = ['gateway', 'object'].filter(kind => !matches.some(event => event.kind === kind && event.path === request.path
      && event.status === request.status && event.cpuTime !== null && event.wallTime !== null
      && (event.outcome === 'ok' || kind === 'gateway' && event.outcome === 'canceled' && canceled.has(request.traceId))));
    if (missing.length) missingPairs.push({ traceId: request.traceId, path: request.path, missing });
  }
  if (!inventory.size) inventoryGaps.push('A current release request inventory is required.');
  const traceCoverage = { status: missingPairs.length || untracedRequests || incompleteRequests || inventoryGaps.length ? 'pending' : 'passed',
    successfulTraces: inventory.size, missingPairs, untracedRequests, incompleteRequests, pending: [...new Set(inventoryGaps)] };
  const current = reportCpuEvidence(currentMerged), retained = reportCpuEvidence(merged);
  const annotationCoverage = { status: annotationFindings.length ? 'pending' : 'passed', unresolved: annotationFindings.length };
  const statuses = [current.status, retained.status, traceCoverage.status, annotationCoverage.status];
  const status = statuses.some(value => ['failed', 'target-missed'].includes(value)) ? 'failed' : statuses.every(value => value === 'passed') ? 'passed' : 'pending';
  const report = { ...current, status, current, retained, traceCoverage, annotationCoverage, annotationFindings,
    scope: 'Current-release native coverage plus retained same-artifact history. Older successful samples supply zero current-release coverage; every retained failure remains in the strict decision.' };
  for (const [path, input] of consumed) if (sha(readFileSync(path, 'utf8')) !== input.sha256) throw Error('Retained native evidence changed during assessment.');
  return { merged, currentMerged, report, outputs: [...consumed.keys()] };
}
