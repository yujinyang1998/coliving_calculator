import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { openSync, writeSync, closeSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export const DIAGNOSTIC_HEADER = 'X-Coliving-Diagnostic-ID';
export const MAX_DIAGNOSTIC_EVENTS = 30000;
export function estimateHostedDiagnosticEvents(plan = {}) {
  const work = plan.workload || {};
  const count = name => Number.isSafeInteger(work[name]) && work[name] >= 0 ? work[name] : 0;
  // Include native-fetch request/connection observations alongside logical
  // request and operation records. Keep the existing total event ceiling.
  return 128 + 24 * (count('http') + count('firebase')) + 36 * count('backup') + 2 * (count('dom') + count('screenshot')) + 8 * count('browser');
}
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
const codeSet = new Set(['ABORT_ERR','ECONNRESET','ECONNREFUSED','EPIPE','ENOTFOUND','EAI_AGAIN','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH',
  'EMPTY_RESPONSE','RESPONSE_TOO_LARGE','INVALID_JSON_RESPONSE',
  'HOSTED_OPERATION_TIMEOUT','HOSTED_WORK_DEADLINE','HOSTED_CANCELLED','HOSTED_PARENT_LOST','HOSTED_CLEANUP_TIMEOUT',
  'HOSTED_BACKGROUND_TIMEOUT','HOSTED_DIAGNOSTICS_INCOMPLETE','HOSTED_DIAGNOSTICS_LIMIT','HOSTED_DIAGNOSTICS_WRITE_FAILED',
  'HOSTED_DIAGNOSTIC_REGISTRATION_INVALID','HOSTED_DIAGNOSTIC_REGISTRATION_FAILED','HTTP_STATUS','HTTP_PROJECTION_FAILED',
  'ERR_STREAM_PREMATURE_CLOSE','ERR_TLS_CERT_ALTNAME_INVALID','CERT_HAS_EXPIRED','DEPTH_ZERO_SELF_SIGNED_CERT','UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET','UND_ERR_ABORTED','UND_ERR_DESTROYED','UND_ERR_CLOSED']);
const names = new Set(['Error','TypeError','RangeError','SyntaxError','AbortError','TimeoutError','HostedRuntimeError']);
const roles = new Set(['owner','resident','unknown']);
const transports = new Set(['node-fetch','playwright-api','chromium','firebase-browser']);
const timings = new Set(['app','auth','firebase_account','repo_identity','d1','projection','serialization']);
const appRoutes = new Set(['/api/backup','/api/v3/session','/api/v3/startup','/api/v3/periods','/api/v3/period','/api/v3/attendance','/api/v3/balances','/api/v3/notifications','/api/v3/commands','/api/v3/preview','/api/v3/health']);
const labels = value => typeof value === 'string' && /^[a-z][a-z0-9/_:-]{0,95}$/i.test(value) ? value : 'hosted-operation';
const appOrigins = new Map([
  ['https://coliving-calculator-v3-staging.yujinyang1998.workers.dev','staging'],
  ['https://coliving-calculator.yujinyang1998.workers.dev','production'],
]);
const connectTargets = new Map([...appOrigins].map(([origin,target]) => [new URL(origin).hostname + ':443',target]));
connectTargets.set('api.cloudflare.com:443','cloudflare-control');
const operations = new AsyncLocalStorage();
let active, requestHandler;
const noop = () => {};
function error(code) { return Object.assign(new Error(code), { code }); }
function property(object, key) { try { return object?.[key]; } catch { return undefined; } }

export function safeTransportError(value) {
  const causes = []; let current = value;
  for (let depth = 0; current && depth < 4; depth++, current = property(current, 'cause')) {
    const code = property(current, 'code');
    if (codeSet.has(code) || typeof code === 'string' && code.startsWith('HTTP_') && codeSet.has(code.slice(5))) causes.push(code);
  }
  const name = property(value, 'name');
  return { errorName: names.has(name) ? name : 'Error', errorCode: causes[0] || 'UNCLASSIFIED', causeCodes: [...new Set(causes)] };
}
export function safeResponseMetadata(headers) {
  const get = name => { try { return typeof headers?.get === 'function' ? headers.get(name) : headers?.[name.toLowerCase()]; } catch { return null; } };
  const trace = get('x-coliving-trace'), ray = get('cf-ray'), timing = get('server-timing');
  const result = {};
  if (uuid(trace)) result.serverTrace = trace.toLowerCase();
  if (typeof ray === 'string' && /^[a-f\d]{16}(?:-[A-Z]{3})?$/i.test(ray)) result.cfRay = ray;
  if (typeof timing === 'string' && timing.length <= 2048) {
    result.serverTiming = {};
    for (const part of timing.split(',')) {
      const match = /^\s*([a-z_][a-z_0-9]*);dur=(\d+(?:\.\d+)?)(?:;desc="inclusive")?\s*$/.exec(part);
      if (match && timings.has(match[1]) && Number(match[2]) < 86400000) result.serverTiming[match[1]] = Number(match[2]);
    }
  }
  return result;
}
function safeFields(fields = {}) {
  const result = {};
  for (const key of ['status','bytes','bodyBytes','elapsedMs','allowanceMs','remainingMs','lookupMs','connectMs','tlsMs']) {
    const value = fields[key]; if (value === null || Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER) result[key] = value;
  }
  for (const key of ['headersObserved','bodyComplete','apiResponseReturned','requestFinished','socketReused','socketAssigned','duringContextClose','complete']) {
    if (typeof fields[key] === 'boolean' || fields[key] === null) result[key] = fields[key];
  }
  if (fields.failurePhase) result.failurePhase = labels(fields.failurePhase);
  for (const key of ['browserVersion','playwrightVersion']) if (typeof fields[key] === 'string' && /^\d+\.\d+\.\d+(?:[.\d-]{0,24})$/.test(fields[key])) result[key] = fields[key];
  if (uuid(fields.serverTrace)) result.serverTrace = fields.serverTrace.toLowerCase();
  if (typeof fields.cfRay === 'string' && /^[a-f\d]{16}(?:-[A-Z]{3})?$/i.test(fields.cfRay)) result.cfRay = fields.cfRay;
  if (fields.serverTiming) result.serverTiming = Object.fromEntries(Object.entries(fields.serverTiming).filter(([key,value]) => timings.has(key) && Number.isFinite(value) && value >= 0 && value < 86400000));
  if (['TLSv1.2','TLSv1.3'].includes(fields.tlsProtocol)) result.tlsProtocol = fields.tlsProtocol;
  if (fields.error) Object.assign(result, safeTransportError(fields.error));
  return result;
}
export function classifyHostedRequest(raw, origins = appOrigins) {
  let url; try { url = new URL(raw); } catch { return null; }
  if (url.username || url.password) return null;
  const target = origins.get(url.origin);
  if (target && url.pathname.startsWith('/api/')) return { target, route: appRoutes.has(url.pathname) ? url.pathname : '/api/other', application: true };
  if (url.origin === 'https://identitytoolkit.googleapis.com') return { target: 'identity', route: /^\/v1\/accounts:(signInWithPassword|lookup)$/.test(url.pathname) ? url.pathname : '/identity/other', application: false };
  if (url.origin === 'https://securetoken.googleapis.com') return { target: 'identity', route: '/identity/token', application: false };
  return null;
}
export function setHostedDiagnosticRequestHandler(handler) {
  const prior = requestHandler; requestHandler = handler;
  return () => { requestHandler = prior; };
}
export async function dispatchHostedDiagnosticRequest(metadata) {
  if (!uuid(metadata?.id) || !['staging','production'].includes(metadata.target)) throw error('HOSTED_DIAGNOSTIC_REGISTRATION_INVALID');
  if (!requestHandler) return false;
  await requestHandler({ id: metadata.id, target: metadata.target });
  return true;
}
export function diagnosticSnapshot() { return active?.snapshot() || null; }
export function recordHostedDiagnostic(stage, fields = {}) { active?.record({ kind: 'runtime', stage: labels(stage), ...safeFields(fields) }); }

export function startHostedRequest({ url, method = 'GET', transport = 'node-fetch', role = 'unknown', operation = 'http-request' } = {}) {
  const owner = active, classification = classifyHostedRequest(url, owner?.origins);
  const id = randomUUID(), began = performance.now(), details = { headersObserved: null, bodyComplete: null, apiResponseReturned: null };
  const identity = { id, target: classification?.target || 'unknown', route: classification?.route || '/other',
    method: ['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'].includes(method.toUpperCase()) ? method.toUpperCase() : 'OTHER',
    transport: transports.has(transport) ? transport : 'node-fetch', role: roles.has(role) ? role : 'unknown', operation: labels(operation), operationId: operations.getStore()?.id || null };
  let terminal = false, ready;
  const record = (stage, fields = {}) => {
    const safe = safeFields(fields); Object.assign(details, safe);
    if (owner && classification) owner.record({ kind: 'request', ...identity, stage: labels(stage), ...safe });
  };
  const span = {
    id,
    headers(existing) { const headers = new Headers(existing); if (owner && classification?.application) headers.set(DIAGNOSTIC_HEADER, id); return headers; },
    ready() { return ready ||= Promise.resolve().then(async () => {
      if (owner && classification?.application) { await dispatchHostedDiagnosticRequest({ id, target: classification.target }); await owner.registerRequest?.({ id, target: classification.target }); }
    }); },
    event(stage, fields = {}) { if (!terminal) record(stage, fields); },
    finish(fields = {}) {
      if (terminal) return; terminal = true;
      record(fields.error ? 'failure' : 'end', { ...fields, elapsedMs: performance.now() - began });
      if (owner && classification) { owner.counts.requests++; if (fields.error) owner.counts.failedRequests++; owner.requests.delete(id); }
    },
    snapshot() { return { ...identity, ...details, terminal }; },
  };
  if (owner && classification) { owner.requests.set(id, span); record('start'); }
  return span;
}

export function startHostedDiagnosticOperation(operation, fields = {}) {
  const owner = active, id = randomUUID(), began = performance.now(); let terminal = false;
  const identity = { kind: 'operation', id, operation: labels(operation), parentOperationId: operations.getStore()?.id || null };
  owner?.record({ ...identity, stage: 'start', ...safeFields(fields) });
  return { run(work) { return operations.run({ id, owner, operation: identity.operation, began }, work); }, finish(value) {
    if (terminal) return; terminal = true;
    owner?.record({ ...identity, stage: value ? 'failure' : 'end', elapsedMs: performance.now() - began, ...(value ? safeTransportError(value) : {}) });
  } };
}

/** Observe the existing fetch client inside explicit hosted operation scopes.
 * Connection callbacks are not request callbacks: never infer association from
 * their timing, destination, connector, or recreated connectParams objects. */
function observeHostedUndici(owner) {
  const requests = new WeakMap(), sockets = new WeakMap(), subscriptions = [];
  let detached = false;
  const scope = () => { const value = operations.getStore(); return !detached && value?.owner === owner ? value : null; };
  const socketIdentity = socket => {
    if (!socket || typeof socket !== 'object') return null;
    if (!sockets.has(socket)) sockets.set(socket, { id: randomUUID(), requests: new WeakSet(), used: false });
    return sockets.get(socket);
  };
  const emit = value => { if (!detached) try { owner.record(value); } catch { /* Writer has recorded its fatal failure. */ } };
  const requestEvent = (request, stage, fields = {}) => {
    const value = request && requests.get(request); if (!value) return;
    emit({ kind: 'transport', ...value.identity, stage, elapsedMs: performance.now() - value.began, ...safeFields(fields) });
  };
  const on = (name, callback) => { subscribe(name, callback); subscriptions.push(() => unsubscribe(name, callback)); };
  on('undici:request:create', ({ request }) => {
    const current = scope(); if (!current || !request) return;
    if (request.method === 'CONNECT') {
      const target = connectTargets.get(request.path); if (!target) return;
      requests.set(request, { began: performance.now(), identity: { id: randomUUID(), operationId: current.id,
        operation: current.operation, target, route: '/proxy/connect', method: 'CONNECT', transport: 'node-fetch', requestAssociation: 'unknown' } });
      requestEvent(request, 'request-created', { headersObserved: false, bodyComplete: false });
      return;
    }
    let url; try { url = new URL(request.path, request.origin); } catch { return; }
    const classification = classifyHostedRequest(url.href, owner.origins);
    let span;
    const headers = request.headers;
    if (Array.isArray(headers)) for (let index = 0; index + 1 < headers.length; index += 2) {
      if (String(headers[index]).toLowerCase() === DIAGNOSTIC_HEADER.toLowerCase()) span = owner.requests.get(headers[index + 1]);
    }
    else if (typeof headers === 'string') span = owner.requests.get(headers.match(/^x-coliving-diagnostic-id:\s*([a-f\d-]{36})\s*$/im)?.[1]);
    const control = url.origin === 'https://api.cloudflare.com'
      && /^\/client\/v4\/accounts\/[^/]+\/workers\/scripts\/[^/]+\/tails(?:\/[^/]+)?$/.test(url.pathname)
      && ['cloud-tail-create', 'cloud-tail-delete'].includes(current.operation);
    if (!control && (!classification?.application || !span)) return;
    const method = ['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'].includes(request.method) ? request.method : 'OTHER';
    requests.set(request, { began: performance.now(), identity: { id: span?.id || randomUUID(), operationId: current.id,
      operation: current.operation, target: control ? 'cloudflare-control' : classification.target,
      route: control ? '/workers/tails' : classification.route, method, transport: 'node-fetch' } });
    requestEvent(request, 'request-created', { headersObserved: false, bodyComplete: false });
  });
  on('undici:client:sendHeaders', ({ request, socket }) => {
    if (!requests.has(request)) return;
    const connection = socketIdentity(socket);
    if (connection) {
      const reused = connection.used && !connection.requests.has(request) ? true : null;
      connection.requests.add(request); connection.used = true;
      emit({ kind: 'transport', ...requests.get(request).identity, stage: 'socket-assigned', connectionId: connection.id,
        ...safeFields({ socketAssigned: true, socketReused: reused }) });
    }
    requestEvent(request, 'headers-send-start');
  });
  on('undici:request:bodySent', ({ request }) => requestEvent(request, 'request-sent', { requestFinished: true }));
  on('undici:request:headers', ({ request, response }) => requestEvent(request, 'response-headers', { status: response?.statusCode, headersObserved: true }));
  on('undici:request:trailers', ({ request }) => requestEvent(request, 'body-complete', { bodyComplete: true }));
  on('undici:request:error', ({ request, error }) => requestEvent(request, 'request-error', { error }));
  for (const [channel, stage] of [['beforeConnect','connection-start'],['connected','connection-established'],['connectError','connection-error']]) {
    on(`undici:client:${channel}`, ({ socket, error }) => {
      const current = scope(); if (!current) return;
      const connection = socketIdentity(socket);
      emit({ kind: 'transport-connection', id: randomUUID(), operationId: current.id, operation: current.operation, stage,
        connectionId: connection?.id || null, requestAssociation: 'unknown',
        ...safeFields({ elapsedMs: performance.now() - current.began, error, tlsProtocol: socket?.getProtocol?.() }) });
    });
  }
  return () => { detached = true; for (const stop of subscriptions) stop(); };
}

/** Subscribe to the existing HTTP client; never replace agents or consume a body. */
export function observeHostedNodeHttp(owner) {
  const listeners = new Set();
  const created = ({ request }) => {
    const id = request.getHeader(DIAGNOSTIC_HEADER), span = owner.requests.get(id);
    if (!span) return;
    const began = performance.now(); let response;
    span.event('http-client-created', {headersObserved:false});
    const add = (emitter, name, fn) => { emitter.on(name, fn); const off = () => emitter.off(name, fn); listeners.add(off); return off; };
    const offs = [];
    const attach = (emitter,name,fn) => { const off = add(emitter,name,fn); offs.push(off); };
    const clear = () => { for (const off of offs) { off(); listeners.delete(off); } };
    attach(request,'socket',socket => {
      span.event('socket', { socketAssigned: true, socketReused: !!request.reusedSocket });
      attach(socket,'lookup',err => span.event('dns', { lookupMs: performance.now() - began, ...(err ? {error:err} : {}) }));
      attach(socket,'connect',() => span.event('tcp', { connectMs: performance.now() - began }));
      attach(socket,'secureConnect',() => span.event('tls', { tlsMs: performance.now() - began, tlsProtocol: socket.getProtocol?.() }));
    });
    attach(request,'finish',() => span.event('request-sent'));
    attach(request,'response',value => {
      response = value;
      span.event('response-headers', { status: response.statusCode, headersObserved: true, ...safeResponseMetadata(response.headers) });
      attach(response,'end',() => { span.event('body-complete', { bodyComplete: response.complete === true }); clear(); });
      attach(response,'aborted',() => span.event('body-aborted', { bodyComplete: false }));
      attach(response,'error',err => span.event('body-error', { bodyComplete: false, error: err }));
      attach(response,'close',() => { if (!response.complete) span.event('body-incomplete', { bodyComplete: false }); clear(); });
    });
    attach(request,'error',err => {
      span.event('request-error', { error: err, ...(response ? {bodyComplete:response.complete === true} : {}) }); clear();
    });
  };
  subscribe('http.client.request.created', created);
  return () => { unsubscribe('http.client.request.created', created); for (const off of listeners) off(); listeners.clear(); };
}

export function installHostedDiagnostics({ root, output, runtime = () => ({}), registerRequest, onFailure = noop, env = process.env, origins = appOrigins, maxEvents = MAX_DIAGNOSTIC_EVENTS } = {}) {
  if (active) throw error('HOSTED_DIAGNOSTICS_ALREADY_INSTALLED');
  const path = resolve(root, output), inside = relative(resolve(root, '.private'), path);
  if (!inside || isAbsolute(inside) || inside === '..' || inside.startsWith('..' + sep) || !path.endsWith('.jsonl')) throw error('HOSTED_DIAGNOSTICS_PRIVATE_PATH');
  let cursor = resolve(root);
  for (const part of relative(root, dirname(path)).split(sep)) {
    cursor = resolve(cursor, part); mkdirSync(cursor, {recursive:true, mode:0o700});
    if (lstatSync(cursor).isSymbolicLink() || !lstatSync(cursor).isDirectory()) throw error('HOSTED_DIAGNOSTICS_PRIVATE_PATH');
  }
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > MAX_DIAGNOSTIC_EVENTS) throw error('HOSTED_DIAGNOSTICS_LIMIT');
  const descriptor = openSync(path,'wx',0o600), began = performance.now(); let sequence = 0, bytes = 0, closed = false, primaryFailure;
  let playwright = null;
  try { const version=JSON.parse(readFileSync(resolve(root,'node_modules/playwright/package.json'),'utf8')).version; if (/^\d+\.\d+\.\d+$/.test(version)) playwright=version; } catch { /* Installed version remains explicitly unknown. */ }
  const environment = () => ({ node: process.versions.node, openssl: process.versions.openssl, undici: process.versions.undici || null, playwright, platform: process.platform,
    proxySource: ['environment','macos-system','none'].includes(env.COLIVING_HOSTED_PROXY_SOURCE) ? env.COLIVING_HOSTED_PROXY_SOURCE : 'unknown',
    nodeEnvProxyEnabled: env.NODE_USE_ENV_PROXY === '1',
    proxyConfigured: ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy'].some(key => !!env[key]),
    noProxyConfigured: !!(env.NO_PROXY || env.no_proxy), extraCaConfigured: !!env.NODE_EXTRA_CA_CERTS,
    tlsOverrideConfigured: !!env.NODE_TLS_REJECT_UNAUTHORIZED, nodeOptionsConfigured: !!env.NODE_OPTIONS });
  const owner = { origins, registerRequest, requests:new Map(), counts:{events:0,requests:0,failedRequests:0},
    record(value) {
      if (closed) throw error('HOSTED_DIAGNOSTICS_CLOSED');
      if (primaryFailure) return;
      try {
        const state = runtime() || {}, record = { schemaVersion:1, sequence:++sequence, wallTime:new Date().toISOString(), monotonicMs:performance.now()-began,
          ...(Number.isFinite(state.deadline) ? {remainingMs:Math.max(0,state.deadline-Date.now())} : {}), ...value };
        const text = JSON.stringify(record)+'\n'; bytes += Buffer.byteLength(text);
        if (sequence > maxEvents || bytes > 32*1024*1024) throw error('HOSTED_DIAGNOSTICS_LIMIT');
        writeSync(descriptor,text); owner.counts.events++;
      } catch (err) { primaryFailure = ['HOSTED_DIAGNOSTICS_LIMIT'].includes(err.code) ? err.code : 'HOSTED_DIAGNOSTICS_WRITE_FAILED'; onFailure(primaryFailure); throw error(primaryFailure); }
    },
    snapshot() { return {schemaVersion:1,eventsFile:basename(path),counts:{...owner.counts},environment:environment(),complete:closed && !primaryFailure && !owner.requests.size,primaryFailure:primaryFailure || null}; },
  };
  active = owner;
  const detachHttp = observeHostedNodeHttp(owner), detachUndici = observeHostedUndici(owner);
  owner.record({kind:'environment',stage:'start',environment:environment()});
  return { snapshot:owner.snapshot, close() {
    if (closed) return owner.snapshot();
    try {
      if (owner.requests.size) {
        for (const span of [...owner.requests.values()]) span.finish({error:error('HOSTED_DIAGNOSTICS_INCOMPLETE'),bodyComplete:false});
        primaryFailure ||= 'HOSTED_DIAGNOSTICS_INCOMPLETE'; onFailure(primaryFailure);
      }
    }
    finally { detachHttp(); detachUndici(); closed = true; active = undefined; closeSync(descriptor); }
    return owner.snapshot();
  } };
}
