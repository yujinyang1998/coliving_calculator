import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { openSync, closeSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { frozenDeploymentConfig, writeFrozenDeploymentConfig, validateStagingConfig, redactDeploymentOutput } from '../deploy.js';
import { privateEvidencePath, captureCloudCpu } from './capture-cloud-cpu.js';
import { artifactManifestFromVersions } from './merge-cloud-cpu.js';
import { parseCpuEvidence, normalizeInvocation } from './cloud-cpu.js';
import { canonicalJSON } from '../migration/billing-v3-operator.js';

const worker = 'coliving-calculator-v3-staging';
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
const sha = value => createHash('sha256').update(typeof value === 'string' || ArrayBuffer.isView(value) ? value : canonicalJSON(value)).digest('hex');
class ColdFailure extends Error { constructor(code) { super(code); this.code = code; } }
const fail = code => { throw new ColdFailure(code); };
const checkSignal = signal => { if (signal?.aborted) fail('CANCELED'); };
async function guarded(code, work) { try { return await work(); } catch (error) { if (error instanceof ColdFailure) throw error; fail(code); } }

// Values remain in memory and private native exports. The report contains names and a whole-set hash.
export function assertReleaseVariables(config, firebase, nativeVersion) {
  const version = nativeVersion?.result || nativeVersion;
  if (config?.vars?.FIREBASE_API_KEY !== firebase?.apiKey || !firebase?.apiKey || !uuid(version?.id)
    || !Array.isArray(version.resources?.bindings)) fail('DEPLOYMENT_VARIABLES_CHANGED');
  const selected = Object.entries(config.vars).sort(([a], [b]) => a.localeCompare(b)), names = new Set(), actual = [];
  if (!selected.length || selected.some(([name, value]) => !/^[A-Z][A-Z\d_]*$/.test(name) || typeof value !== 'string')) fail('DEPLOYMENT_VARIABLES_CHANGED');
  for (const binding of version.resources.bindings) {
    if (typeof binding?.name !== 'string' || !binding.name || names.has(binding.name)) fail('DEPLOYMENT_VARIABLES_CHANGED');
    names.add(binding.name);
    if (binding.type === 'plain_text') {
      if (typeof binding.text !== 'string') fail('DEPLOYMENT_VARIABLES_CHANGED');
      actual.push([binding.name, binding.text]);
    }
  }
  actual.sort(([a], [b]) => a.localeCompare(b));
  if (canonicalJSON(actual) !== canonicalJSON(selected)) fail('DEPLOYMENT_VARIABLES_CHANGED');
  return { versionId: version.id, variableNames: selected.map(([name]) => name), variablesSha256: sha(selected) };
}

export function verifyColdCapture(value, { versionId, traceId }) {
  const source = parseCpuEvidence(JSON.stringify(value)), diagnostics = source.capture || {};
  if (!uuid(versionId) || !uuid(traceId) || source.environment !== 'staging' || source.worker !== worker || source.merge || source.deploymentId !== versionId
    || source.deploymentIds?.some(id => id !== versionId)
    || ['malformedObjects', 'oversizedObjects', 'incompleteObjects', 'ambiguousMarkers', 'conflictingActions', 'conflictingStorage',
      'droppedRecords', 'missingCpuTime', 'missingWallTime', 'missingStatus', 'missingVersion', 'collectionFailures',
      'unmarkedApiInvocations', 'truncatedInvocations'].some(key => diagnostics[key] > 0)
    || source.unmarkedInvocations?.length || diagnostics.stopReason === 'child-error'
    || diagnostics.stopReason === 'child-exit' && diagnostics.childExitCode !== 0) fail('NATIVE_COLD_PROOF_REQUIRED');
  const matching = new Map();
  for (const raw of source.events.filter(row => row.traceId === traceId)) {
    const event = normalizeInvocation(raw), key = `${event.kind}:${event.id}`;
    if (matching.has(key) && canonicalJSON(matching.get(key)) !== canonicalJSON(event)) fail('NATIVE_COLD_PROOF_REQUIRED');
    matching.set(key, event);
  }
  const pair = [...matching.values()];
  if (pair.length !== 2 || !['gateway', 'object'].every(kind => pair.some(row => row.id && row.kind === kind && row.phase === 'cold'
    && row.activationId && row.deploymentId === versionId && row.path === '/api/v3/startup' && row.action === 'read'
    && row.status === 200 && row.outcome === 'ok' && row.cpuTime !== null && row.wallTime !== null))) fail('NATIVE_COLD_PROOF_REQUIRED');
  return { traceId, versionId, gatewayActivationId: pair.find(row => row.kind === 'gateway').activationId,
    objectActivationId: pair.find(row => row.kind === 'object').activationId, successfulColdPair: true };
}

async function boundedJson(response, maxBytes) {
  if (!response.body) throw Error();
  const reader = response.body.getReader(), parts = []; let length = 0;
  try {
    while (true) { const { value, done } = await reader.read(); if (done) break; length += value.length; if (length > maxBytes) throw Error(); parts.push(value); }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
  } catch { await reader.cancel().catch(() => {}); throw Error('A complete bounded JSON response is required.'); }
  finally { reader.releaseLock(); }
}

async function signInOwner(context, { signal }) {
  const { firebase, env } = context, email = env.COLIVING_STAGING_OWNER_EMAIL, password = env.COLIVING_STAGING_OWNER_PASSWORD;
  if (!email || !password) fail('OWNER_AUTH_FAILED');
  async function auth(action, body) {
    const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:${action}?key=${encodeURIComponent(firebase.apiKey)}`, {
      method: 'POST', redirect: 'error', credentials: 'omit', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (response.status !== 200) { await response.body?.cancel(); fail('OWNER_AUTH_FAILED'); }
    return boundedJson(response, 1024 * 1024);
  }
  const signed = await auth('signInWithPassword', { email, password, returnSecureToken: true });
  const claims = JSON.parse(Buffer.from(signed.idToken.split('.')[1], 'base64url').toString('utf8'));
  if (claims.iss !== `https://securetoken.google.com/${firebase.projectId}` || claims.aud !== firebase.projectId
    || claims.sub !== signed.localId || claims.email_verified !== true || String(claims.email).toLowerCase() !== email.toLowerCase()
    || !Number.isSafeInteger(claims.exp) || claims.exp * 1000 < Date.now() + 15 * 60000) fail('OWNER_AUTH_FAILED');
  const current = await auth('lookup', { idToken: signed.idToken }), user = current.users?.[0];
  if (current.users?.length !== 1 || user.localId !== claims.sub || user.disabled === true || user.emailVerified !== true
    || String(user.email).toLowerCase() !== email.toLowerCase()) fail('OWNER_AUTH_FAILED');
  return signed.idToken;
}

async function readStartup(context, token, { signal }) {
  const response = await fetch(`${context.target.origin}/api/v3/startup?section=home`, { method: 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${token}`, Origin: context.target.origin, 'X-Coliving-Request': '1', Connection: 'close' } });
  if (response.status !== 200) { await response.body?.cancel(); fail('STARTUP_FAILED'); }
  const value = await boundedJson(response, 8 * 1024 * 1024), traceId = response.headers.get('X-Coliving-Trace');
  if (value.apiVersion !== 3 || value.environment !== 'staging' || !Number.isSafeInteger(value.household?.revision) || !uuid(traceId)) fail('STARTUP_FAILED');
  return { value, traceId };
}

async function uploadFrozen(context, { configPath, logPath, signal }) {
  checkSignal(signal);
  const env = { ...context.env, VITE_FIREBASE_PROJECT_ID: context.firebase.projectId, VITE_FIREBASE_API_KEY: context.firebase.apiKey,
    VITE_FIREBASE_APP_ID: context.firebase.appId, VITE_FIREBASE_AUTH_DOMAIN: context.firebase.authDomain };
  const descriptor = openSync(logPath, 'wx', 0o600);
  try {
    return await new Promise((done, reject) => {
      const child = spawn(process.execPath, [resolve(context.root, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', resolve(context.root, context.config.main),
        '--config', configPath, '--no-autoconfig'], { cwd: context.root, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '', bytes = 0, oversized = false, hardStop;
      const stop = () => { child.kill('SIGTERM'); hardStop = setTimeout(() => child.kill('SIGKILL'), 3000); };
      const collect = chunk => { bytes += chunk.length; if (bytes > 8 * 1024 * 1024) { oversized = true; stop(); } else output += chunk.toString('utf8'); };
      child.stdout.on('data', collect); child.stderr.on('data', collect);
      signal?.addEventListener('abort', stop, { once: true }); if (signal?.aborted) stop();
      let spawnFailed = false;
      child.once('error', () => { spawnFailed = true; });
      child.once('close', code => {
        clearTimeout(hardStop); signal?.removeEventListener('abort', stop);
        writeFileSync(descriptor, redactDeploymentOutput(output, env));
        const id = output.match(/Current Version ID:\s*([a-f\d-]{36})/i)?.[1];
        if (signal?.aborted) reject(new ColdFailure('CANCELED'));
        else if (spawnFailed || code !== 0 || oversized || !uuid(id)) reject(new ColdFailure('UPLOAD_FAILED'));
        else done(id);
      });
    });
  } finally { closeSync(descriptor); }
}

// No application request is used to warm up or check attachment. The subsequent native pair proves coldness.
export async function withColdCapture({ context, output, artifacts, work, signal, log = console.log }, { capture = captureCloudCpu,
  waitForAttach = activeSignal => pause(12000, undefined, { signal: activeSignal }), waitForFlush = () => pause(5000) } = {}) {
  const controller = new AbortController(), workController = new AbortController();
  const abort = () => { controller.abort(); workController.abort(); };
  signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
  let stopped = false, captureResult, captureError, workError, result;
  const task = Promise.resolve().then(() => capture({ root: context.root, env: context.env, output, artifacts, seconds: 600,
    signal: controller.signal, stdin: null, log })).then(value => { stopped = true; captureResult = value; if (!controller.signal.aborted) workController.abort(); }, error => {
    stopped = true; captureError = error; workController.abort();
  });
  try { await waitForAttach(workController.signal); if (stopped) fail('COLLECTOR_FAILED'); checkSignal(signal); result = await work(workController.signal); }
  catch (error) { workError = error; }
  finally {
    try { await waitForFlush(); } catch (error) { workError ||= error; }
    controller.abort(); await task; signal?.removeEventListener('abort', abort);
  }
  checkSignal(signal);
  if (captureError || captureResult?.exitCode !== 0) fail('COLLECTOR_FAILED');
  if (workError) throw workError;
  return result;
}

/** Explicit staging-only uploads. Importing this composition performs no I/O. */
export async function runColdChecks({ context, directory, expected, assertUnchanged, signal, log = console.log }, dependencies = {}) {
  const reportPath = privateEvidencePath(context.root, join(directory, 'cold-report.json'));
  let descriptor;
  try { descriptor = openSync(reportPath, 'wx', 0o600); } catch { throw Error('Choose a new private cold-check directory; existing evidence was not overwritten.'); }
  const outputs = [reportPath], report = { formatVersion: 1, kind: 'identical-frozen-candidate-staging-uploads', environment: 'staging',
    startedAt: new Date().toISOString(), status: 'running', deployments: [], scope: 'Five frozen staging uploads, first-startup native cold pairs and exact native household/schema preservation. No build or ledger command.' };
  const { upload = uploadFrozen, signIn = signInOwner, readStartup: startup = readStartup, withCapture = withColdCapture,
    freezeConfig = writeFrozenDeploymentConfig } = dependencies;
  let finalObservation;
  const save = (path, value) => { writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); outputs.push(path); };
  const unchanged = () => guarded('INPUT_CHANGED', () => assertUnchanged());
  function verifyObservation(actual, id) {
    if (actual.deploymentId !== id) fail('DEPLOYMENT_CHANGED');
    if (canonicalJSON(actual.artifact) !== canonicalJSON(expected.artifact)) fail('ARTIFACT_CHANGED');
    if (actual.stateSha256 !== expected.stateSha256) fail('STATE_CHANGED');
  }
  try {
    checkSignal(signal);
    const config = { ...context.config, vars: { ...context.config.vars, FIREBASE_API_KEY: context.firebase.apiKey } };
    const target = validateStagingConfig(config, undefined, context.env);
    if (target.worker !== worker || context.target.worker !== target.worker || context.target.origin !== target.origin
      || !uuid(expected?.deploymentId) || !Number.isSafeInteger(expected.revision) || expected.revision < 0
      || !/^[a-f\d]{64}$/i.test(expected.stateSha256 || '') || typeof assertUnchanged !== 'function') fail('STAGING_TARGET_REQUIRED');
    await unchanged();
    finalObservation = await guarded('DEPLOYMENT_READ_FAILED', () => context.observe()); verifyObservation(finalObservation, expected.deploymentId);
    const versionPath = id => `/workers/scripts/${worker}/versions/${id}`;
    const initial = await guarded('DEPLOYMENT_READ_FAILED', () => context.api(versionPath(expected.deploymentId)));
    report.initialVariables = assertReleaseVariables(config, context.firebase, initial);
    if (canonicalJSON(artifactManifestFromVersions([initial])[expected.deploymentId]) !== canonicalJSON(expected.artifact)) fail('ARTIFACT_CHANGED');
    report.initial = expected;
    const frozenPath = await guarded('FROZEN_CONFIG_FAILED', () => freezeConfig({ config: frozenDeploymentConfig(config, context.root), root: context.root })); outputs.push(frozenPath);
    const frozenHash = sha(readFileSync(frozenPath));
    for (let n = 1; n <= 5; n++) {
      checkSignal(signal); await unchanged();
      if (sha(readFileSync(frozenPath)) !== frozenHash) fail('INPUT_CHANGED');
      verifyObservation(await context.observe(), finalObservation.deploymentId);
      const ownerToken = await guarded('OWNER_AUTH_FAILED', () => signIn(context, { signal }));
      checkSignal(signal);
      const base = join(resolve(context.root, directory), `cold-${n}`), paths = { log: base + '.log', version: base + '-version.json', artifacts: base + '-artifacts.json', native: base + '-native.json' };
      outputs.push(paths.log, paths.native);
      const id = await guarded('UPLOAD_FAILED', () => upload(context, { configPath: frozenPath, logPath: paths.log, signal }));
      if (!uuid(id) || id === finalObservation.deploymentId) fail('DEPLOYMENT_CHANGED');
      const row = { number: n, id }; report.deployments.push(row);
      const version = await guarded('DEPLOYMENT_READ_FAILED', () => context.api(versionPath(id))); save(paths.version, version);
      row.variables = assertReleaseVariables(config, context.firebase, version);
      row.artifact = artifactManifestFromVersions([version])[id];
      if (canonicalJSON(row.artifact) !== canonicalJSON(expected.artifact)) fail('ARTIFACT_CHANGED');
      save(paths.artifacts, { [id]: row.artifact });
      const captured = await guarded('COLLECTOR_FAILED', () => withCapture({ context, output: paths.native, artifacts: paths.artifacts, signal, log,
        work: async activeSignal => {
          const read = await guarded('STARTUP_FAILED', () => startup(context, ownerToken, { signal: activeSignal || signal }));
          if (read.value?.household?.revision !== expected.revision) fail('STARTUP_REVISION_CHANGED');
          finalObservation = await guarded('DEPLOYMENT_READ_FAILED', () => context.observe()); verifyObservation(finalObservation, id);
          return { traceId: read.traceId };
        } }));
      const result = captured?.result ?? captured;
      if (Array.isArray(captured?.outputs)) outputs.push(...captured.outputs);
      row.native = await guarded('NATIVE_COLD_PROOF_REQUIRED', () => verifyColdCapture(JSON.parse(readFileSync(paths.native, 'utf8')), { versionId: id, traceId: result.traceId }));
      await unchanged(); if (sha(readFileSync(frozenPath)) !== frozenHash) fail('INPUT_CHANGED');
      log(`Verified identical staging upload ${n} of 5; household and schema unchanged.`);
    }
    report.final = finalObservation; report.status = 'passed';
  } catch (error) { report.status = 'failed'; report.failure = signal?.aborted ? 'CANCELED' : error instanceof ColdFailure ? error.code : 'COLD_CHECK_FAILED'; }
  finally { report.endedAt = new Date().toISOString(); writeFileSync(descriptor, JSON.stringify(report, null, 2) + '\n'); closeSync(descriptor); }
  return { report, exitCode: report.status === 'passed' ? 0 : 1, outputs: [...new Set(outputs)].filter(existsSync), finalObservation };
}
