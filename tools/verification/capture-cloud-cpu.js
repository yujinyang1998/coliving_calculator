import { nativeCaptureBudget } from './hosted-budget.js';
import { superviseHostedCli, registerHostedProcess } from './hosted-runtime.js';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { validateStagingConfig } from '../deploy.js';
import { normalizeInvocation, normalizeUnmarkedInvocation, normalizeStorageMetrics, normalizeAuthStages, MAX_UNMARKED_INVOCATIONS } from './cloud-cpu.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : null;
const uuid = value => typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value) ? value : null;
const nativeModels = new Set(['stateless', 'stateful', 'durableObject']);
const nativeEntrypoints = new Set(['default', 'HouseholdApi']);
const usage = 'node tools/verification/capture-cloud-cpu.js [--billing-v3] --output .private/verification/staging-cpu.json [--seconds 600] [--artifacts .private/verification/deployment-artifacts.json]. Type stop or press Ctrl+C to save early.';

// Wrangler prints pretty JSON, not necessarily one object per line. Scan a
// bounded object at a time; braces in escaped strings must not split a record.
export function createJsonObjectStream(onObject, { maxObjectBytes = 1024 * 1024 } = {}) {
  let text = '', depth = 0, quoted = false, escaped = false, oversized = false;
  const diagnostics = { parsedObjects: 0, malformedObjects: 0, oversizedObjects: 0, incompleteObjects: 0 };
  return {
    diagnostics,
    write(chunk) {
      for (const char of chunk) {
        if (!depth) { if (char !== '{') continue; depth = 1; text = '{'; quoted = false; escaped = false; oversized = false; continue; }
        if (!oversized) {
          text += char;
          if (text.length > maxObjectBytes) { oversized = true; text = ''; diagnostics.oversizedObjects++; }
        }
        if (quoted) {
          if (escaped) escaped = false;
          else if (char === '\\') escaped = true;
          else if (char === '"') quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === '{') depth++;
        else if (char === '}' && --depth === 0) {
          if (!oversized) {
            let value;
            try { value = JSON.parse(text); diagnostics.parsedObjects++; } catch { diagnostics.malformedObjects++; }
            if (value) onObject(value);
          }
          text = '';
        }
      }
    },
    end() { if (depth) diagnostics.incompleteObjects++; text = ''; depth = 0; }
  };
}

function markers(raw) {
  const values = [];
  for (const log of Array.isArray(raw.logs) ? raw.logs : []) {
    for (const item of Array.isArray(log?.message) ? log.message : [log?.message]) {
      let value = item;
      if (typeof item === 'string' && item.length <= 2048) { try { value = JSON.parse(item); } catch { continue; } }
      if (value && typeof value === 'object' && ['household-api-request', 'household-api-action', 'billing-v3-storage', 'household-api-auth-stage'].includes(value.event)) values.push(value);
    }
  }
  return values;
}

/** Correlation headers are the only request-header values retained. */
export function diagnosticCorrelation(raw) {
  const headers = (raw?.event?.request ?? raw?.$workers?.event?.request)?.headers;
  const header = name => {
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return null;
    const values = Object.entries(headers).filter(([key]) => key.toLowerCase() === name).map(([, value]) => value);
    return values.length === 1 && typeof values[0] === 'string' ? values[0] : null;
  };
  const nonce = header('x-coliving-diagnostic-id'), ray = header('cf-ray');
  return { diagnosticId: uuid(nonce), cfRay: typeof ray === 'string' && /^[a-f\d]{16}(?:-[a-z]{3})?$/i.test(ray) ? ray : null };
}

function nativeFields(raw) {
  const attrs = raw.attributes || {}, workers = raw.$workers || {}, request = raw.event?.request ?? workers.event?.request;
  const executionModel = raw.executionModel ?? workers.executionModel ?? attrs['cloudflare.execution_model'];
  const entrypoint = raw.entrypoint ?? workers.entrypoint ?? attrs['cloudflare.entrypoint'];
  const kind = executionModel === 'stateless' ? 'gateway' : ['stateful', 'durableObject'].includes(executionModel) ? 'object' : entrypoint === 'HouseholdApi' ? 'object' : entrypoint === 'default' ? 'gateway' : null;
  let path = null, api = null;
  const url = request?.url ?? attrs['url.full'] ?? attrs['url.path'];
  if (typeof url === 'string') {
    try { const pathname = new URL(url, 'https://native.invalid').pathname; api = pathname === '/api' || pathname.startsWith('/api/'); path = api ? normalizeInvocation({ path: pathname }).path || '/api/other' : null; } catch {}
  }
  const eventType = raw.eventType ?? workers.eventType;
  const control = ['scheduled', 'alarm', 'cron', 'queue', 'email', 'tail', 'rpc', 'jsrpc', 'websocket', 'workflow', 'startup'].includes(eventType)
    || raw.event && typeof raw.event === 'object' && ['cron', 'scheduledTime', 'queue', 'mailFrom', 'rpcMethod', 'consumedEvents', 'getWebSocketEvent'].some(key => key in raw.event);
  const native = raw.cpuTime !== undefined || workers.cpuTimeMs !== undefined || attrs['cloudflare.cpu_time_ms'] !== undefined
    || raw.wallTime !== undefined || workers.wallTimeMs !== undefined || attrs['cloudflare.wall_time_ms'] !== undefined
    || raw.outcome !== undefined || workers.outcome !== undefined || attrs['cloudflare.outcome'] !== undefined || kind !== null;
  const timestamp = raw.eventTimestamp ?? raw.$metadata?.timestamp;
  return { potentialApi: api === true || api === null && native && !control, kind, path,
    id: identifier(raw.requestId ?? raw.id ?? workers.requestId ?? attrs['faas.invocation_id']),
    deploymentId: uuid(raw.scriptVersion?.id ?? workers.scriptVersion?.id ?? attrs['cloudflare.script_version.id']),
    cpuTime: raw.cpuTime ?? workers.cpuTimeMs ?? attrs['cloudflare.cpu_time_ms'], wallTime: raw.wallTime ?? workers.wallTimeMs ?? attrs['cloudflare.wall_time_ms'],
    status: raw.event?.response?.status ?? workers.event?.response?.status ?? attrs['http.response.status_code'], outcome: raw.outcome ?? workers.outcome ?? attrs['cloudflare.outcome'],
    eventTimestamp: Number.isSafeInteger(timestamp) && timestamp >= 0 ? timestamp : null, executionModel: nativeModels.has(executionModel) ? executionModel : null,
    entrypoint: identifier(entrypoint), method: request?.method ?? attrs['http.request.method'],
    truncated: typeof raw.truncated === 'boolean' ? raw.truncated : typeof workers.truncated === 'boolean' ? workers.truncated : null };
}

export function createInvocationCapture({ worker, maxEvents = 100000, diagnosticIds } = {}) {
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 100000) throw Error('Choose a bounded native invocation budget.');
  const events = [], unmarkedInvocations = [], actions = new Map(), conflicts = new Set(), versions = new Set();
  const diagnostics = { invocationRecords: 0, ignoredRecords: 0, ambiguousMarkers: 0, conflictingActions: 0, conflictingStorage: 0, droppedRecords: 0,
    missingCpuTime: 0, missingWallTime: 0, missingStatus: 0, missingVersion: 0, unmarkedApiInvocations: 0, truncatedInvocations: 0,
    nativeFieldPresence: { cpuTime: 0, wallTime: 0, responseStatus: 0, executionModel: 0, entrypoint: 0, scriptVersion: 0, invocationId: 0 } };
  return {
    diagnostics,
    add(raw) {
      if (!raw || typeof raw !== 'object' || (raw.scriptName ?? raw.$workers?.scriptName) && (raw.scriptName ?? raw.$workers?.scriptName) !== worker) { diagnostics.ignoredRecords++; return; }
      const correlation = diagnosticCorrelation(raw);
      if (diagnosticIds && !diagnosticIds.has(correlation.diagnosticId)) { diagnostics.ignoredRecords++; return; }
      const correlationFields = { ...(correlation.diagnosticId ? { diagnosticId: correlation.diagnosticId } : {}), ...(correlation.cfRay ? { cfRay: correlation.cfRay } : {}) };
      const native = nativeFields(raw);
      const retainUnmarked = reason => {
        if (!native.potentialApi) { diagnostics.ignoredRecords++; return; }
        diagnostics.unmarkedApiInvocations++;
        if (native.truncated) diagnostics.truncatedInvocations++;
        if (native.deploymentId) versions.add(native.deploymentId); else diagnostics.missingVersion++;
        if (events.length + unmarkedInvocations.length >= maxEvents || unmarkedInvocations.length >= MAX_UNMARKED_INVOCATIONS) { diagnostics.droppedRecords++; return; }
        const event = { ...normalizeUnmarkedInvocation({ ...native, idSource: native.id ? 'native' : null, reason }), ...correlationFields };
        unmarkedInvocations.push(event);
      };
      const found = markers(raw), requests = found.filter(value => value.event === 'household-api-request');
      if (!requests.length) { retainUnmarked('missing-request-marker'); return; }
      if (requests.length !== 1) { diagnostics.ambiguousMarkers++; retainUnmarked('ambiguous-request-markers'); return; }
      if (events.length + unmarkedInvocations.length >= maxEvents) { diagnostics.droppedRecords++; return; }
      const marker = requests[0], traceId = uuid(marker.traceId), activationId = uuid(marker.activationId);
      if (!traceId || !activationId || typeof marker.cold !== 'boolean' || !['gateway', 'object'].includes(marker.kind)) { diagnostics.ambiguousMarkers++; retainUnmarked('invalid-request-marker'); return; }
      const attrs = raw.attributes || {}, workers = raw.$workers || {};
      const executionModel = raw.executionModel ?? workers.executionModel ?? attrs['cloudflare.execution_model'];
      const entrypoint = raw.entrypoint ?? workers.entrypoint ?? attrs['cloudflare.entrypoint'];
      if (executionModel === 'stateless' && marker.kind !== 'gateway' || ['stateful', 'durableObject'].includes(executionModel) && marker.kind !== 'object'
        || entrypoint === 'HouseholdApi' && marker.kind !== 'object') { diagnostics.ambiguousMarkers++; retainUnmarked('conflicting-native-classification'); return; }
      for (const action of found.filter(value => value.event === 'household-api-action')) {
        if (action.traceId !== traceId) continue;
        const selected = normalizeInvocation({ action: action.action }).action;
        if (!selected || ['read', 'backup', 'health'].includes(selected)) continue;
        if (actions.has(traceId) && actions.get(traceId) !== selected) { conflicts.add(traceId); diagnostics.conflictingActions++; }
        else actions.set(traceId, selected);
      }
      const version = uuid(raw.scriptVersion?.id ?? workers.scriptVersion?.id ?? attrs['cloudflare.script_version.id']);
      if (version) versions.add(version);
      const nativeId = identifier(raw.requestId ?? raw.id ?? workers.requestId ?? attrs['faas.invocation_id']);
      let action = null;
      if (marker.method === 'GET') action = /^\/api\/v3\//.test(marker.path) && !marker.path.endsWith('/commands') ? 'read'
        : marker.path === '/api/backup' ? 'backup' : null;
      else if (marker.method === 'POST' && marker.path === '/api/v3/preview') action = 'read';
      const storage = found.filter(value => value.event === 'billing-v3-storage' && value.traceId === traceId).map(normalizeStorageMetrics).filter(Boolean);
      const storageConflict = new Set(storage.map(value => JSON.stringify(value))).size > 1;
      if (storageConflict) diagnostics.conflictingStorage++;
      const event = normalizeInvocation({ id: nativeId || `trace-${traceId}`, kind: marker.kind, cold: marker.cold, activationId, traceId,
        path: marker.path, action, cpuTime: raw.cpuTime ?? workers.cpuTimeMs ?? attrs['cloudflare.cpu_time_ms'],
        wallTime: raw.wallTime ?? workers.wallTimeMs ?? attrs['cloudflare.wall_time_ms'],
        status: raw.event?.response?.status ?? workers.event?.response?.status ?? attrs['http.response.status_code'],
        outcome: raw.outcome ?? workers.outcome ?? attrs['cloudflare.outcome'],
        d1: marker.kind === 'object' && !storageConflict ? storage[0] : undefined,
        authStages: marker.kind === 'object' ? normalizeAuthStages(found.filter(value => value.event === 'household-api-auth-stage' && value.traceId === traceId)) : undefined });
      const timestamp = raw.eventTimestamp ?? raw.$metadata?.timestamp;
      Object.assign(event, { deploymentId: version, idSource: nativeId ? 'native' : 'trace-correlation',
        ...correlationFields,
        eventTimestamp: Number.isSafeInteger(timestamp) && timestamp >= 0 ? timestamp : null,
        executionModel: nativeModels.has(executionModel) ? executionModel : null,
        entrypoint: nativeEntrypoints.has(entrypoint) ? entrypoint : null });
      diagnostics.invocationRecords++;
      if (native.truncated) diagnostics.truncatedInvocations++;
      for (const [field, available] of Object.entries({ cpuTime: event.cpuTime !== null, wallTime: event.wallTime !== null,
        responseStatus: event.status !== null, executionModel: !!event.executionModel, entrypoint: !!event.entrypoint,
        scriptVersion: !!version, invocationId: !!nativeId })) if (available) diagnostics.nativeFieldPresence[field]++;
      if (event.cpuTime === null) diagnostics.missingCpuTime++;
      if (event.wallTime === null) diagnostics.missingWallTime++;
      if (event.status === null) diagnostics.missingStatus++;
      if (!version) diagnostics.missingVersion++;
      events.push(event);
      return event;
    },
    snapshot() {
      return { events: events.map(event => ({ ...event, action: conflicts.has(event.traceId) ? null : event.action || actions.get(event.traceId) || null })),
        unmarkedInvocations: structuredClone(unmarkedInvocations), deploymentIds: [...versions].sort(), diagnostics: structuredClone(diagnostics) };
    }
  };
}

export function parseCaptureArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  const result = { seconds: 600 }, seen = new Set();
  for (let n = 0; n < args.length; n++) {
    const key = args[n];
    if (key === '--billing-v3') {
      if (seen.has(key)) throw new Error(usage);
      seen.add(key); result.billingV3 = true; continue;
    }
    const value = args[++n];
    if (!['--output', '--seconds', '--artifacts'].includes(key) || !value || value.startsWith('--') || seen.has(key)) throw new Error(usage);
    seen.add(key);
    if (key === '--output') result.output = value;
    if (key === '--artifacts') result.artifacts = value;
    if (key === '--seconds') result.seconds = /^\d+$/.test(value) ? Number(value) : NaN;
  }
  if (!result.output || !Number.isInteger(result.seconds) || result.seconds < 1 || result.seconds > 600) throw new Error(usage);
  return result;
}

export function privateEvidencePath(root, path) {
  const base = resolve(root, '.private'), output = resolve(root, path), inside = relative(base, output);
  if (!inside || isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`) || !output.endsWith('.json')) {
    throw new Error('Capture files must be JSON files inside this repository’s .private directory.');
  }
  mkdirSync(base, { recursive: true });
  let ancestor = dirname(output);
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const realBase = realpathSync(base), difference = relative(realBase, realpathSync(ancestor));
  if (isAbsolute(difference) || difference === '..' || difference.startsWith(`..${sep}`)) throw new Error('The capture directory resolves outside .private.');
  mkdirSync(dirname(output), { recursive: true });
  return output;
}

export async function captureCloudCpu({ output, seconds = 600, artifacts, billingV3 = true, root = ROOT, spawnChild = spawn, log = console.log,
  signal, stdin = process.stdin, env = process.env } = {}) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) throw new Error('Choose a capture duration between 1 and 600 seconds.');
  if (billingV3 !== true) throw new Error('Only current v3 staging capture is supported.');
  let staging, production;
  const configFile = 'wrangler.billing-v3-staging.jsonc';
  try { staging = JSON.parse(readFileSync(resolve(root, configFile), 'utf8')); production = JSON.parse(readFileSync(resolve(root, 'wrangler.billing-v3-production.jsonc'), 'utf8')); }
  catch { throw new Error('Read the existing staging and production Wrangler configurations before capturing.'); }
  {
    let firebase;
    try { firebase = JSON.parse(readFileSync(resolve(root, env.COLIVING_FIREBASE_CONFIG || '.private/firebase/firebase-staging.json'), 'utf8')); }
    catch { throw new Error('Provide the private staging Firebase configuration using COLIVING_FIREBASE_CONFIG before capturing.'); }
    if (firebase.projectId !== staging.vars?.FIREBASE_PROJECT_ID || firebase.appOrigin !== staging.vars?.APP_ORIGIN
      || firebase.authDomain !== `${firebase.projectId}.firebaseapp.com` || !/^1:\d+:web:[a-zA-Z0-9]+$/.test(firebase.appId || '')) throw new Error('Firebase configuration does not match the isolated staging application.');
    staging.vars.FIREBASE_API_KEY = firebase.apiKey;
  }
  const target = validateStagingConfig(staging, production, env);
  // Run the installed CLI directly, avoiding an extra launcher process that
  // could remain alive when Windows terminates its parent.
  const cli = resolve(root, 'node_modules/wrangler/wrangler-dist/cli.js');
  if (!existsSync(cli)) throw new Error('Wrangler is missing. Run npm ci before capturing.');
  const file = privateEvidencePath(root, output);
  let descriptor;
  try { descriptor = openSync(file, 'wx', 0o600); } catch { throw new Error('The capture output must be a new writable private file. Existing evidence was not overwritten.'); }
  const captured = createInvocationCapture({ worker: target.worker }), reportedKinds = new Set();
  const parser = createJsonObjectStream(value => {
    const event = captured.add(value);
    if (event && !reportedKinds.has(event.kind)) {
      reportedKinds.add(event.kind);
      log(`Native ${event.kind} invocation captured: CPU ${event.cpuTime === null ? 'missing' : 'available'}, wall time ${event.wallTime === null ? 'missing' : 'available'}, deployment identity ${event.deploymentId ? 'available' : 'missing'}.`);
    }
  });
  const decoder = new StringDecoder('utf8'), startedAt = new Date().toISOString();
  let child, reason = 'child-exit', stderrBytes = 0, childExitCode = null, timer, hardStop, stopped = false;
  const stop = () => { if (stopped) return; stopped = true; reason = signal?.aborted ? 'manual' : reason; child?.kill('SIGTERM'); hardStop = setTimeout(() => child?.kill('SIGKILL'), 3000); };
  const onAbort = () => { reason = 'manual'; stop(); };
  let input = '';
  const onInput = chunk => { input = (input + chunk.toString('utf8')).slice(-64); if (/(?:^|\n)stop\r?\n/i.test(input) || input.includes('\u0003')) { reason = 'manual'; stop(); } };
  log(`Capturing native staging invocation metadata for at most ${seconds} seconds. Type stop to finish. Raw logs are discarded in memory.`);
  try {
    child = spawnChild(process.execPath, [cli, 'tail', '--config', resolve(root, configFile), '--format', 'json'],
      { cwd: root, env: { ...env, WRANGLER_WRITE_LOGS: 'false', WRANGLER_LOG_SANITIZE: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG: 'error' },
        shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    registerHostedProcess(child);
    child.stdout.on('data', chunk => parser.write(decoder.write(chunk)));
    child.stderr.on('data', chunk => { stderrBytes += chunk.length; });
    signal?.addEventListener('abort', onAbort, { once: true }); stdin?.on('data', onInput);
    timer = setTimeout(() => { reason = 'timeout'; stop(); }, seconds * 1000);
    await new Promise(done => {
      child.once('error', () => { reason = 'child-error'; done(); });
      child.once('close', code => { childExitCode = code; done(); });
      if (signal?.aborted) onAbort();
    });
  } catch { reason = 'child-error'; }
  finally {
    clearTimeout(timer); clearTimeout(hardStop); signal?.removeEventListener('abort', onAbort); stdin?.off('data', onInput); stdin?.pause();
    parser.write(decoder.end()); parser.end();
    const snapshot = captured.snapshot(), deploymentId = snapshot.deploymentIds.length === 1 ? snapshot.deploymentIds[0] : snapshot.deploymentIds.length ? 'mixed' : 'unknown';
    let artifactByDeployment = {};
    if (artifacts) {
      try {
        const manifest = JSON.parse(readFileSync(privateEvidencePath(root, artifacts), 'utf8'));
        artifactByDeployment = Object.fromEntries(Object.entries(manifest).filter(([id, value]) => snapshot.deploymentIds.includes(id)
          && typeof value?.scriptEtag === 'string' && /^[a-f\d]{64}$/i.test(value.scriptEtag)
          && typeof value?.runtimeBindingsSha256 === 'string' && /^[a-f\d]{64}$/i.test(value.runtimeBindingsSha256))
          .map(([id, value]) => [id, { scriptEtag: value.scriptEtag, runtimeBindingsSha256: value.runtimeBindingsSha256 }]));
      } catch { /* Missing artifact proof remains explicit, never fabricated. */ }
    }
    const evidence = { formatVersion: 1, apiVersion: 3, source: 'cloudflare-native', environment: 'staging', worker: target.worker,
      deploymentId, deploymentIds: snapshot.deploymentIds, artifactByDeployment, events: snapshot.events, unmarkedInvocations: snapshot.unmarkedInvocations,
      capture: { startedAt, endedAt: new Date().toISOString(), stopReason: reason, childExitCode, stderrBytes,
        ...parser.diagnostics, ...snapshot.diagnostics } };
    try { writeFileSync(descriptor, JSON.stringify(evidence, null, 2) + '\n'); } finally { closeSync(descriptor); }
    log(`Saved ${snapshot.events.length} sanitized samples; missing native CPU: ${snapshot.diagnostics.missingCpuTime}; missing wall time: ${snapshot.diagnostics.missingWallTime}; observed deployments: ${snapshot.deploymentIds.length}.`);
    if (reason === 'child-error' || reason === 'child-exit' && childExitCode !== 0) log('The tail process failed. Evidence was retained; check Wrangler authorization separately.');
  }
  return { exitCode: reason === 'child-error' || reason === 'child-exit' && childExitCode !== 0 ? 1 : 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const controller = new AbortController(), interrupt = () => controller.abort();
  try {
    const args = parseCaptureArguments(process.argv.slice(2));
    if (args.help) console.log(usage);
    else { process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt); process.exitCode = (await superviseHostedCli({ name: 'native-capture', root: ROOT, output: args.output, stdin: 'inherit', budget: nativeCaptureBudget(args.seconds) }, () => captureCloudCpu({ ...args, signal: controller.signal }))).exitCode; }
  } catch (error) { console.error(`CPU capture stopped: ${error.message}`); process.exitCode = 1; }
  finally { process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt); }
}
