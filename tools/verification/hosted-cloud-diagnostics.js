import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { openSync, closeSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import WebSocket from 'ws';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { MAINTENANCE_TARGETS, assertMaintenanceTarget, operatorToken } from '../migration/billing-v3-operator.js';
import { createInvocationCapture, diagnosticCorrelation, privateEvidencePath } from './capture-cloud-cpu.js';
import { allowHostedObservationDrain, boundedHostedOperation, hostedCleanup, hostedRuntime, recordHostedFailure, registerHostedProcess } from './hosted-runtime.js';
import { DIAGNOSTIC_HEADER, startHostedRequest, safeResponseMetadata, safeTransportError, recordHostedDiagnostic } from './hosted-diagnostics.js';
import { CLOUD_DIAGNOSTIC_ATTACH_MS, CLOUD_DIAGNOSTIC_READINESS_MS } from './hosted-budget.js';
import { checkPersistedNativeAccess, readPersistedNativeProof } from './hosted-persisted-evidence.js';

const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
const failed = code => Object.assign(Error(code), { code });
const ping = Buffer.from('coliving-hosted-diagnostic-ping');
const gapTypes = new Map([
  ['overload', 'provider-sampling'], ['overload-stop', 'provider-sampling'],
  ['sampling', 'provider-sampling'], ['sampling-start', 'provider-sampling'], ['sampling-stop', 'provider-sampling'],
  ['dropped', 'provider-dropped'], ['logs-dropped', 'provider-dropped'], ['truncated', 'provider-truncated'],
]);
function providerGap(raw) {
  if (raw.truncated === true || raw.$workers?.truncated === true) return 'provider-truncated';
  return gapTypes.get(raw.event?.type) || gapTypes.get(raw.type);
}

export function readHostedDiagnosticTarget(root, environment, env = {}) {
  const key = environment === 'staging' ? 'v3-staging' : environment;
  const pinned = MAINTENANCE_TARGETS[key];
  if (!pinned || !['staging', 'production'].includes(environment)) throw failed('HOSTED_CLOUD_TARGET_INVALID');
  let config;
  try { config = JSON.parse(readFileSync(resolve(root, pinned.config), 'utf8')); }
  catch { throw failed('HOSTED_CLOUD_TARGET_INVALID'); }
  try { assertMaintenanceTarget(key, config, env); } catch { throw failed('HOSTED_CLOUD_TARGET_INVALID'); }
  return { environment, accountId: pinned.accountId, worker: pinned.worker, origin: pinned.origin };
}

/** The token command has owned processes and bounded stdout, never a disk log. */
function tokenProcess({ command, args, cwd, env }, spawnImpl, signal) {
  return boundedHostedOperation(activeSignal => new Promise((done, reject) => {
    let output = '', bytes = 0, invalid = false, hardStop;
    const child = spawnImpl(command, args, { cwd, env: { ...env, WRANGLER_WRITE_LOGS: 'false', WRANGLER_LOG_SANITIZE: 'true', WRANGLER_SEND_METRICS: 'false' },
      shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const stop = () => { child.kill('SIGTERM'); hardStop ||= setTimeout(() => child.kill('SIGKILL'), 500); };
    child.once('error', () => { invalid = true; });
    child.stdout.on('data', chunk => { bytes += chunk.length; if (bytes > 32000) { invalid = true; stop(); } else output += chunk.toString('utf8'); });
    child.once('close', code => {
      clearTimeout(hardStop); activeSignal.removeEventListener('abort', stop);
      if (invalid || code !== 0 || activeSignal.aborted) { output = ''; reject(failed('HOSTED_CLOUD_AUTH_UNAVAILABLE')); }
      else { const captured = output; output = ''; done(captured); }
    });
    activeSignal.addEventListener('abort', stop, { once: true });
    try { registerHostedProcess(child); } catch { invalid = true; stop(); }
    if (activeSignal.aborted) stop();
  }), { timeoutMs: 10000, name: 'cloud-diagnostic-auth', signal });
}

export function readHostedObservabilityToken(env, fallback) {
  if (!env.COLIVING_HOSTED_OBSERVABILITY_TOKEN_FILE) return fallback;
  try {
    const path = env.COLIVING_HOSTED_OBSERVABILITY_TOKEN_FILE, info = statSync(path);
    if (!info.isFile() || info.size > 8192 || process.platform !== 'win32' && (info.mode & 0o077)) throw Error();
    const token = readFileSync(path, 'utf8').trim();
    if (token.length < 10 || token.length > 4096 || /\s/.test(token)) throw Error();
    return token;
  } catch { throw failed('HOSTED_PERSISTED_AUTH_UNAVAILABLE'); }
}

/** An ephemeral read-only tail session. It never reconnects or deploys code. */
export function startHostedCloudDiagnostics({ root, env = process.env, output, target, signal, log = console.log, reconcilePersisted = false }, {
  fetcher = globalThis.fetch, socketFactory = (url, protocols, options) => new WebSocket(url, protocols, options),
  getToken = operatorToken, spawnImpl = spawn, wait = pause, attachWait = pause, now = () => new Date().toISOString(),
  attachmentMs = CLOUD_DIAGNOSTIC_ATTACH_MS, readinessMs = CLOUD_DIAGNOSTIC_READINESS_MS,
  operationMs = 10000, confirmationMs = 5000, drainMs = 5000, closeMs = 3000, pingMs = 5000, cleanupMs = 15000,
  acquireDrain = allowHostedObservationDrain, runtime = hostedRuntime,
  checkPersistedAccess = checkPersistedNativeAccess, readPersistedProof = readPersistedNativeProof, getObservabilityToken = readHostedObservabilityToken,
} = {}) {
  const environment = typeof target === 'string' ? target : target?.environment;
  const selected = readHostedDiagnosticTarget(root, environment, env);
  if (typeof target === 'object' && ['accountId', 'worker', 'origin'].some(key => target[key] !== selected[key])) throw failed('HOSTED_CLOUD_TARGET_INVALID');
  const path = privateEvidencePath(root, output), descriptor = openSync(path, 'wx', 0o600);
  const releaseDrain = acquireDrain();
  const ids = new Set(), confirmations = new Map(), controller = new AbortController();
  const capture = createInvocationCapture({ worker: selected.worker, diagnosticIds: ids });
  const persisted = new Map();
  const report = { formatVersion: 1, kind: 'hosted-cloud-diagnostics', environment, worker: selected.worker,
    startedAt: now(), status: 'running', ready: false, connection: [], transport: [], requestsRegistered: 0,
    ingress: { frames: 0, bytes: 0, registered: 0, unregistered: 0, missingNonce: 0, acceptedNative: 0, unmarked: 0, ignored: 0, invalid: 0, gaps: 0, afterClosing: 0 },
    nativeCoverage: { registered: 0, matched: 0, missing: 0 }, drainComplete: false, attachmentWaitMs: attachmentMs, remoteCleanup: 'not-created' };
  if (reconcilePersisted) report.reconciliation = { enabled: true, accessVerified: false, queries: 0, recovered: 0 };
  let socket, sessionId, bearer, observabilityBearer, probeSpan, readyTask, finalTask, heartbeat, waitingForPong = false, streamConfigured = false, closing = false, sealed = false, cleanupFailed = false;
  let socketPhase = 'connect', socketPhaseBegan = performance.now();
  const transportListeners = [], observedSockets = new WeakSet();
  const snapshot = () => ({ ...structuredClone(report), native: capture.snapshot(), ...(reconcilePersisted ? { persistedNative: { events: structuredClone([...persisted.values()]) } } : {}) });
  const persist = () => { if (!sealed) writeFileSync(path, JSON.stringify(snapshot(), null, 2) + '\n'); };
  const state = name => { if (!sealed && report.connection.length < 32) {
    report.connection.push({ state: name, at: now() }); recordHostedDiagnostic(`cloud-tail-${name}`); persist();
  } };
  function fail(code, details) {
    if (sealed) return;
    report.status = 'failed';
    if (!report.failureCode) { report.failureCode = code; if (details) report.failureDetails = details; }
    if (!controller.signal.aborted) { controller.abort(failed(code)); recordHostedFailure(code, 'cloud-diagnostics'); }
    persist();
  }
  function socketFailure(code, error, status) {
    if (sealed) return;
    const metadata = { failurePhase: socketPhase, elapsedMs: Math.max(0, performance.now() - socketPhaseBegan),
      ...safeTransportError(error), ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}) };
    recordHostedDiagnostic('cloud-tail-failure', { failurePhase: metadata.failurePhase, elapsedMs: metadata.elapsedMs,
      ...(metadata.status ? { status: metadata.status } : {}), ...(error ? { error } : {}) });
    fail(code, metadata);
  }
  const socketStage = stage => { socketPhase = stage; socketPhaseBegan = performance.now(); };
  const transport = (stage, fields = {}) => {
    if (sealed) return;
    if (report.transport.length >= 32) { fail('HOSTED_CLOUD_EVENT_LIMIT'); return; }
    const details = { stage, elapsedMs: Math.max(0, performance.now() - socketPhaseBegan) };
    if (typeof fields.socketReused === 'boolean') details.socketReused = fields.socketReused;
    if ([4, 6].includes(fields.family)) details.family = fields.family === 4 ? 'IPv4' : 'IPv6';
    if (['TLSv1.2', 'TLSv1.3'].includes(fields.tlsProtocol)) details.tlsProtocol = fields.tlsProtocol;
    if (Number.isInteger(fields.status) && fields.status >= 100 && fields.status <= 599) details.status = fields.status;
    if (Number.isInteger(fields.closeCode) && fields.closeCode >= 1000 && fields.closeCode <= 4999) details.closeCode = fields.closeCode;
    if (fields.error) Object.assign(details, safeTransportError(fields.error));
    report.transport.push(details);
    recordHostedDiagnostic(`cloud-tail-${stage}`, { elapsedMs: details.elapsedMs, ...(details.status ? { status: details.status } : {}), ...(fields.error ? { error: fields.error } : {}) });
    persist();
  };
  function observeRequest(request) {
    const on = (emitter, name, callback) => {
      emitter.on(name, callback); transportListeners.push(() => emitter.off(name, callback));
    };
    const assigned = rawSocket => {
      if (observedSockets.has(rawSocket)) return;
      observedSockets.add(rawSocket); transport('socket-assigned', { socketReused: !!request.reusedSocket });
      on(rawSocket, 'lookup', (error, _address, family) => {
        transport('dns', { error, family }); if (!error) socketStage('tcp');
      });
      on(rawSocket, 'connect', () => { transport('tcp'); socketStage(rawSocket.encrypted ? 'tls' : 'upgrade'); });
      on(rawSocket, 'secureConnect', () => { transport('tls', { tlsProtocol: rawSocket.getProtocol?.() }); socketStage('upgrade'); });
      on(rawSocket, 'error', error => transport('socket-error', { error }));
    };
    transport('http-request-created');
    on(request, 'socket', assigned);
    on(request, 'finish', () => transport('http-request-sent'));
    on(request, 'error', error => transport('http-request-error', { error }));
    if (request.socket) assigned(request.socket);
    // Public ws hook: listeners do not consume streams or alter request options.
    request.end();
  }
  const detachTransport = () => { for (const detach of transportListeners.splice(0)) detach(); };
  const hasNativeProof = event => Number.isFinite(event.cpuTime) && event.cpuTime >= 0
    && Number.isFinite(event.wallTime) && event.wallTime >= 0 && Number.isSafeInteger(event.eventTimestamp) && event.eventTimestamp >= 0
    && uuid(event.deploymentId) && Number.isInteger(event.status) && event.status >= 100 && event.status <= 599
    && typeof event.outcome === 'string' && typeof event.path === 'string';
  function nativeCoverage() {
    // Only sanitized, valid application markers prove native request coverage.
    // Require provider metrics and metadata too: a console marker alone is not
    // native evidence. The provider may omit its ID, leaving trace correlation.
    const matched = new Set(capture.snapshot().events.filter(hasNativeProof).map(event => event.diagnosticId).filter(id => ids.has(id)));
    if (reconcilePersisted) report.liveTailCoverage = { registered: ids.size, matched: matched.size, missing: ids.size - matched.size };
    for (const [id, event] of persisted) if (ids.has(id) && hasNativeProof(event)) matched.add(id);
    report.nativeCoverage = { registered: ids.size, matched: matched.size, missing: ids.size - matched.size };
    return report.nativeCoverage;
  }
  function persistedConflict() {
    return capture.snapshot().events.some(event => {
      const proof = persisted.get(event.diagnosticId);
      if (!proof) return false;
      return event.traceId !== proof.traceId || event.deploymentId != null && event.deploymentId !== proof.deploymentId
        || event.status != null && event.status !== proof.status || event.path != null && event.path !== proof.path
        || event.kind === proof.kind && event.idSource === 'native' && event.id !== proof.id
        || event.cfRay && proof.cfRay && event.cfRay.slice(0, 16).toLowerCase() !== proof.cfRay.slice(0, 16).toLowerCase();
    });
  }
  function missingRequestIds() {
    const matched = new Set([...capture.snapshot().events, ...persisted.values()].filter(hasNativeProof).map(event => event.diagnosticId));
    return [...ids].filter(id => !matched.has(id));
  }
  async function reconcile(clientEvidence) {
    if (!reconcilePersisted || finalTask || sealed || !report.ready || controller.signal.aborted) throw failed(report.failureCode || 'HOSTED_PERSISTED_NOT_READY');
    for (const id of missingRequestIds()) {
      const request = clientEvidence.get(id);
      try {
        if (!request?.complete || request.target !== environment) throw failed('HOSTED_PERSISTED_CLIENT_INCOMPLETE');
        const versions = new Set(capture.snapshot().events.filter(event => event.kind === 'gateway' && hasNativeProof(event)).map(event => event.deploymentId));
        if (versions.size !== 1) throw failed('HOSTED_PERSISTED_VERSION_AMBIGUOUS');
        report.reconciliation.queries++; persist();
        const proof = await operation(activeSignal => readPersistedProof({ selected, token: observabilityBearer, request,
          expectedDeploymentId: [...versions][0], fetcher, signal: activeSignal, timeoutMs: operationMs }), 'cloud-persisted-proof');
        const event = proof?.event;
        if (!hasNativeProof(event || {}) || event.diagnosticId !== id || event.source !== 'persisted-native') throw failed('HOSTED_PERSISTED_PROOF_INVALID');
        persisted.set(id, { ...event, provenance: proof.provenance });
        if (persistedConflict()) { persisted.delete(id); throw failed('HOSTED_PERSISTED_CONFLICT'); }
        report.reconciliation.recovered = persisted.size; nativeCoverage(); persist();
      } catch (error) {
        const code = /^HOSTED_PERSISTED_[A-Z_]+$/.test(error?.code || '') ? error.code : 'HOSTED_PERSISTED_QUERY_FAILED';
        fail(code); throw failed(code);
      }
    }
    return snapshot();
  }
  function registerRequest({ id, target: requestTarget }) {
    if (finalTask || sealed) throw failed('HOSTED_CLOUD_FINALIZED');
    if (requestTarget !== environment || !uuid(id)) throw failed('HOSTED_CLOUD_REQUEST_INVALID');
    if (ids.size >= 100000 && !ids.has(id)) { fail('HOSTED_CLOUD_REQUEST_LIMIT'); throw failed('HOSTED_CLOUD_REQUEST_LIMIT'); }
    ids.add(id); report.requestsRegistered = ids.size; nativeCoverage();
  }
  const operation = (work, name, timeoutMs = operationMs, cleanup = false) => boundedHostedOperation(work,
    { name, timeoutMs, cleanup, ...(cleanup ? {} : { signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal }) });
  async function api(method, suffix = '', cleanup = false) {
    return operation(async activeSignal => {
      const began = performance.now();
      let response, reader, text = '', bytes = 0, complete = false;
      try {
        response = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${selected.accountId}/workers/scripts/${selected.worker}/tails${suffix}`, {
          method, redirect: 'error', credentials: 'omit', signal: activeSignal,
          headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: JSON.stringify({ filters: [] }) } : {}),
        });
        recordHostedDiagnostic(cleanup ? 'cloud-tail-delete-response' : 'cloud-tail-create-response', { status: response.status, headersObserved: true });
        if (method === 'POST' && [401,403].includes(response.status)) report.remoteCleanup = 'not-created';
        reader = response.body?.getReader();
        if (!reader) throw failed('HOSTED_CLOUD_API_FAILED');
        while (true) { const { value, done } = await reader.read(); if (done) break; bytes += value.byteLength; if (bytes > 65536) throw failed('HOSTED_CLOUD_API_FAILED'); text += new TextDecoder().decode(value, { stream: true }); }
        complete = true;
        const value = JSON.parse(text);
        if (!response.ok || value.success !== true) throw failed('HOSTED_CLOUD_API_FAILED');
        return value.result;
      } catch (error) {
        const code = cleanup ? 'HOSTED_CLOUD_DELETE_FAILED' : error?.code === 'HOSTED_CLOUD_API_FAILED' ? error.code : 'HOSTED_CLOUD_CREATE_FAILED';
        fail(code, { failurePhase: cleanup ? 'tail-delete' : 'tail-create', elapsedMs: Math.max(0, performance.now() - began),
          ...safeTransportError(error), headersObserved: !!response, bodyComplete: complete, bodyBytes: bytes,
          ...(Number.isInteger(response?.status) && response.status >= 100 && response.status <= 599 ? { status: response.status } : {}) });
        throw failed(code);
      } finally { if (reader) { void reader.cancel().catch(() => {}); reader.releaseLock(); } }
    }, cleanup ? 'cloud-tail-delete' : 'cloud-tail-create', cleanup ? closeMs : operationMs, cleanup);
  }
  async function attach() {
    state('authenticating');
    bearer = await getToken({ root, env, run: options => tokenProcess(options, spawnImpl, signal ? AbortSignal.any([signal, controller.signal]) : controller.signal) });
    if (typeof bearer !== 'string' || bearer.length < 10 || /\s/.test(bearer)) throw failed('HOSTED_CLOUD_AUTH_UNAVAILABLE');
    report.remoteCleanup = 'unknown';
    const session = await api('POST');
    if (!/^[a-f\d]{32}$/i.test(session?.id || '')) throw failed('HOSTED_CLOUD_SESSION_INVALID');
    sessionId = session.id; report.remoteCleanup = 'owned';
    report.tailIdentitySha256 = createHash('sha256').update(sessionId).digest('hex');
    let url;
    try { url = new URL(session.url); } catch { throw failed('HOSTED_CLOUD_SESSION_INVALID'); }
    if (url.protocol !== 'wss:' || url.username || url.password || !Number.isFinite(Date.parse(session.expires_at))) throw failed('HOSTED_CLOUD_SESSION_INVALID');
    const active = runtime(), remainingMs = active?.remainingMs?.() ?? (active?.deadline ? active.deadline - Date.now() : 0);
    const requiredCoverageMs = Math.max(readinessMs, remainingMs) + 15000;
    if (Date.parse(session.expires_at) <= Date.now() + requiredCoverageMs) throw failed('HOSTED_CLOUD_SESSION_TOO_SHORT');
    report.requiredCoverageMs = requiredCoverageMs;
    report.expiresAt = session.expires_at; state('connecting');
    socketStage('connect');
    await operation(() => new Promise((done, reject) => {
      const proxy = env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY;
      socket = socketFactory(url.href, 'trace-v1', { maxPayload: 1024 * 1024, perMessageDeflate: false,
        headers: { 'User-Agent': 'coliving-hosted-diagnostics' }, finishRequest: observeRequest,
        ...(proxy ? { agent: new HttpsProxyAgent(proxy) } : {}) });
      socket.on('upgrade', response => transport('upgrade', { status: response?.statusCode }));
      socket.on('error', error => { socketFailure('HOSTED_CLOUD_STREAM_ERROR', error); reject(failed('HOSTED_CLOUD_STREAM_ERROR')); });
      socket.on('unexpected-response', (_request, response) => { socketFailure('HOSTED_CLOUD_HANDSHAKE_FAILED', undefined, response?.statusCode); reject(failed('HOSTED_CLOUD_HANDSHAKE_FAILED')); });
      socket.on('close', () => { if (!closing) { socketFailure('HOSTED_CLOUD_STREAM_CLOSED'); reject(failed('HOSTED_CLOUD_STREAM_CLOSED')); } });
      socket.on('message', data => {
        if (sealed) return;
        const ingress = report.ingress;
        ingress.frames++; ingress.bytes += Buffer.byteLength(data);
        ingress.firstReceivedAt ||= now(); ingress.lastReceivedAt = now();
        if (ingress.frames > 100000) { fail('HOSTED_CLOUD_EVENT_LIMIT'); return; }
        let raw;
        try { if (Buffer.byteLength(data) > 1024 * 1024) throw Error(); raw = JSON.parse(data.toString()); if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error(); }
        catch { ingress.invalid++; fail('HOSTED_CLOUD_STREAM_INVALID'); return; }
        const gap = providerGap(raw);
        if (gap) { ingress.gaps++; report.gapClass ||= gap; fail('HOSTED_CLOUD_STREAM_GAP'); return; }
        if (closing) { ingress.afterClosing++; persist(); return; }
        const nonce = diagnosticCorrelation(raw).diagnosticId;
        if (!nonce) ingress.missingNonce++;
        else if (!ids.has(nonce)) ingress.unregistered++;
        else ingress.registered++;
        const before = { ...capture.diagnostics };
        capture.add(raw);
        ingress.acceptedNative += capture.diagnostics.invocationRecords - before.invocationRecords;
        ingress.unmarked += capture.diagnostics.unmarkedApiInvocations - before.unmarkedApiInvocations;
        ingress.ignored += capture.diagnostics.ignoredRecords - before.ignoredRecords;
        if (persistedConflict()) { fail('HOSTED_PERSISTED_CONFLICT'); return; }
        if (nonce && ids.has(nonce)) {
          if (confirmations.has(nonce) && (raw.event?.request ?? raw.$workers?.event?.request)?.method === 'GET') {
            const native = capture.snapshot();
            const event = native.events.find(row => hasNativeProof(row) && row.diagnosticId === nonce && row.path === '/api/v3/session' && row.status === 401);
            if (event) confirmations.get(nonce)?.();
          }
          if (capture.diagnostics.droppedRecords) fail('HOSTED_CLOUD_EVENT_LIMIT');
          nativeCoverage(); persist();
        } else persist();
      });
      socket.on('pong', data => { if (!sealed && !closing && Buffer.from(data).equals(ping)) { waitingForPong = false; report.lastPongAt = now(); persist(); } });
      socket.once('open', () => {
        if (closing || sealed) return;
        socketStage('configure');
        state('open');
        socket.send(JSON.stringify({ debug: false }), {binary:false,compress:false,mask:false,fin:true}, error => {
          if (error) { socketFailure('HOSTED_CLOUD_HANDSHAKE_FAILED', error); reject(failed('HOSTED_CLOUD_HANDSHAKE_FAILED')); return; }
          socketStage('stream');
          heartbeat = setInterval(() => {
            if (closing || sealed) return;
            if (waitingForPong) { clearInterval(heartbeat); fail('HOSTED_CLOUD_PONG_TIMEOUT'); return; }
            waitingForPong = true;
            try { socket.ping(ping); } catch (error) { socketFailure('HOSTED_CLOUD_STREAM_ERROR', error); }
          }, pingMs);
          streamConfigured = true; state('configured'); done();
        });
      });
    }), 'cloud-tail-connect');
    if (attachmentMs > 0) {
      state('propagating');
      await operation(activeSignal => attachWait(attachmentMs, undefined, { signal: activeSignal }), 'cloud-tail-propagation', readinessMs);
      state('propagated');
    }
    const span = probeSpan = startHostedRequest({ url: selected.origin + '/api/v3/session', method: 'GET', transport: 'node-fetch', role: 'unknown', operation: 'cloud-readiness' });
    registerRequest({ id: span.id, target: environment });
    let confirmed;
    const confirmation = new Promise(done => { confirmed = done; }); confirmations.set(span.id, confirmed);
    try {
      await span.ready();
      await operation(async activeSignal => {
        let response, bytes = 0, complete = false;
        const began = performance.now();
        try {
          const headers = span.headers({ Origin: selected.origin, 'X-Coliving-Request': '1' }); headers.set(DIAGNOSTIC_HEADER, span.id);
          response = await fetcher(selected.origin + '/api/v3/session', { method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: activeSignal, headers });
          span.event('headers', { status: response.status, headersObserved: true, apiResponseReturned: true, ...safeResponseMetadata(response.headers) });
          if (response.status !== 401) throw failed('HOSTED_CLOUD_PROBE_STATUS');
          const reader = response.body?.getReader();
          if (reader) try { while (true) { const { value, done } = await reader.read(); if (done) break; bytes += value.byteLength; if (bytes > 32768) throw failed('HOSTED_CLOUD_PROBE_BODY'); } }
          finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
          complete = true;
          span.finish({ status: response.status, headersObserved: true, apiResponseReturned: true, bodyComplete: true, bodyBytes: bytes });
        } catch (error) {
          const code = /^HOSTED_CLOUD_[A-Z_]+$/.test(error?.code || '') ? error.code : 'HOSTED_CLOUD_PROBE_FAILED';
          fail(code, { failurePhase: 'readiness-request', elapsedMs: Math.max(0, performance.now() - began),
            ...safeTransportError(error), headersObserved: !!response, bodyComplete: complete, bodyBytes: bytes });
          try { span.finish({ error, status: response?.status, headersObserved: !!response, bodyComplete: complete, bodyBytes: bytes }); }
          catch { /* The persisted transport failure remains primary. */ }
          throw failed(code);
        }
      }, 'cloud-readiness-request', 15000);
      await operation(() => confirmation, 'cloud-readiness-correlation', confirmationMs);
    } finally { confirmations.delete(span.id); }
    if (reconcilePersisted) {
      state('persisted-access-check'); observabilityBearer = getObservabilityToken(env, bearer);
      const access = await operation(activeSignal => checkPersistedAccess({ selected, token: observabilityBearer, fetcher, signal: activeSignal, timeoutMs: operationMs }), 'cloud-persisted-access');
      if (access?.authorized !== true) throw failed('HOSTED_PERSISTED_ACCESS_UNAVAILABLE');
      report.reconciliation.accessVerified = true;
    }
    report.ready = true; report.readyAt = now(); state('ready'); log(`Cloud diagnostics ready for ${environment}.`);
  }
  function ready() {
    if (finalTask || sealed) return Promise.reject(failed('HOSTED_CLOUD_FINALIZED'));
    if (controller.signal.aborted) return Promise.reject(failed(report.failureCode));
    readyTask ||= operation(attach, 'cloud-diagnostics-ready', readinessMs).catch(error => {
      probeSpan?.finish({ error, bodyComplete: false });
      fail(/^HOSTED_(?:CLOUD|PERSISTED)_[A-Z_]+$/.test(error?.code || '') ? error.code : 'HOSTED_CLOUD_ATTACH_FAILED');
      throw failed(report.failureCode);
    });
    return readyTask;
  }
  function finalize({ failed: workFailed = false } = {}) {
    finalTask ||= hostedCleanup('cloud-diagnostics-finalize', async cleanupSignal => {
      if (workFailed) report.journeyFailed = true;
      try {
        if (socket && streamConfigured) {
          state('draining'); await wait(drainMs, undefined, { signal: cleanupSignal });
          if (!cleanupSignal.aborted && !sealed) report.drainComplete = true;
        }
        if (sealed || cleanupSignal.aborted) return;
        if (persistedConflict()) fail('HOSTED_PERSISTED_CONFLICT');
        const coverage = nativeCoverage();
        if (coverage.missing) fail('HOSTED_CLOUD_CORRELATION_INCOMPLETE');
        closing = true; clearInterval(heartbeat); socketStage('close'); state('closing');
        const socketClosed = !socket || socket.readyState === WebSocket.CLOSED ? Promise.resolve() : new Promise(done => {
          const closed = code => { transport('socket-closed', { closeCode: code }); done(); };
          socket.once('close', closed); transportListeners.push(() => socket.off('close', closed));
        });
        report.shutdownMode = 'graceful';
        // Confirm deletion before considering a provider transport stop. The
        // latter is authorized only after the full drain and native coverage.
        if (!sealed && sessionId) await api('DELETE', '/' + sessionId, true).then(() => {report.remoteCleanup = 'deleted';}, () => { cleanupFailed = true; report.remoteCleanup = 'unknown'; fail('HOSTED_CLOUD_DELETE_FAILED'); });
        const verifiedStop = report.ready && report.drainComplete && coverage.registered > 0 && coverage.missing === 0
          && report.remoteCleanup === 'deleted' && !report.failureCode && !controller.signal.aborted && !report.gapClass
          && !capture.diagnostics.droppedRecords && !capture.diagnostics.truncatedInvocations;
        if (socket) await operation(() => new Promise(done => {
          if (socket.readyState === WebSocket.CLOSED) return done();
          socketClosed.then(done);
          if (verifiedStop) {
            report.shutdownMode = 'verified-provider-stop'; transport('verified-provider-stop'); socket.terminate();
          } else if (socket.readyState !== WebSocket.CLOSING) { transport('close-requested', { closeCode: 1000 }); socket.close(1000); }
        }), 'cloud-tail-close', Math.min(3000, closeMs), true).catch(error => {
          cleanupFailed = true; report.shutdownMode = 'forced'; socketFailure('HOSTED_CLOUD_CLOSE_FAILED', error);
          try { socket.terminate(); } catch { /* Preserve the primary failure. */ }
        });
      } catch (error) {
        cleanupFailed = true; closing = true; report.shutdownMode = 'forced';
        fail('HOSTED_CLOUD_FINALIZE_FAILED');
        try { socket?.terminate(); } catch { /* The final report remains nonpassing. */ }
        throw error;
      } finally {
        if (!sealed) {
          clearInterval(heartbeat); bearer = undefined; observabilityBearer = undefined;
          nativeCoverage();
          if (!report.ready) report.failureCode ||= 'HOSTED_CLOUD_NOT_READY';
          report.status = report.failureCode || !report.ready ? 'failed' : 'passed'; report.endedAt = now();
          if (report.remoteCleanup === 'unknown') cleanupFailed = true;
          report.complete = report.ready && !report.failureCode && !cleanupFailed; report.evidenceFinalized = !cleanupFailed;
          try { state('closed'); persist(); } finally { sealed = true; detachTransport(); closeSync(descriptor); releaseDrain(); }
        }
      }
      return { report: snapshot(), exitCode: report.status === 'passed' ? 0 : 1, evidenceFinalized: !cleanupFailed, outputs: [path] };
    }, { timeoutMs: Math.min(15000, cleanupMs) }).catch(error => {
      cleanupFailed = true;
      if (!sealed) { closing = true; clearInterval(heartbeat); report.shutdownMode = 'forced';
        fail('HOSTED_CLOUD_FINALIZE_FAILED');
        try { socket?.terminate(); } catch { /* Preserve the primary failure. */ }
        bearer = undefined; observabilityBearer = undefined; nativeCoverage();
        report.endedAt = now(); report.complete = false; report.evidenceFinalized = false;
        try { persist(); } finally { sealed = true; detachTransport(); closeSync(descriptor); releaseDrain(); } }
      return { report: snapshot(), exitCode: 1, evidenceFinalized: false, outputs: [path] };
    });
    return finalTask;
  }
  try { persist(); } catch (error) { sealed = true; detachTransport(); closeSync(descriptor); releaseDrain(); throw error; }
  return { ready, finalize, snapshot, signal: controller.signal, registerRequest, reconcile, missingRequestIds };
}
