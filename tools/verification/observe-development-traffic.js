// Promoted from frozen study13 fetch-observer.mjs; source SHA-256
// 4d6086e8a4054d3629f087d83819f2f9ecd02f06c194c6b4cb7e2b88ddd7c9c4.
// Importing without CAPACITY_NETWORK_EVENTS_FILE installs no observers.
// Measurement only: no credential/header/body/query values are retained.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBodyVerifier, readBoundedBytes, bodyFailureCode, bodyLimitForPath } from './response-proof.js';
import { privateEvidencePath } from './capture-cloud-cpu.js';
const root = fileURLToPath(new URL('../../', import.meta.url));
const origin = 'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev';
let output = process.env.CAPACITY_NETWORK_EVENTS_FILE;
let descriptor, count = 0, exiting = false;
const pending = new Map(), browserObservers = new Set(), observedContexts = new WeakMap();
const verifyNodeBody = createBodyVerifier();
const serverTrace = value => typeof value === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value) ? value : null;
const errorNames = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError', 'InvalidStateError', 'DataCloneError']);
const errorCodes = new Set(['ABORT_ERR', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_ABORTED', 'UND_ERR_DESTROYED', 'UND_ERR_CLOSED', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ERR_INVALID_URL', 'ERR_INVALID_ARG_TYPE', 'ERR_STREAM_PREMATURE_CLOSE']);
const property = (value, key) => { try { return value?.[key]; } catch { return undefined; } };
const enumValue = (value, allowed) => value == null ? null : typeof value === 'string' && allowed.has(value) ? value : 'other';
export function safeTransportError(error) {
  return { name: enumValue(property(error, 'name'), errorNames), code: enumValue(property(error, 'code'), errorCodes), causeCode: enumValue(property(property(error, 'cause'), 'code'), errorCodes) };
}
export async function drainNodeObserver(timeoutMs = 5000) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 5000) throw Error('Bounded observer drain required.');
  const deadline = Date.now() + timeoutMs;
  while (pending.size && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, Math.min(20, deadline - Date.now())));
  return { complete: pending.size === 0, pending: pending.size };
}
export async function drainBrowserObservers(timeoutMs = 5000) {
  const states = await Promise.all([...browserObservers].map(observer => observer.drain(timeoutMs)));
  return { complete: states.every(state => state.complete), pending: states.reduce((sum, state) => sum + state.pending, 0) };
}
function validateOutput() {
  if (!output) throw Error('Explicit new cohort network evidence path required.');
  if (!/^[a-z0-9][a-z0-9.-]{0,110}\.jsonl$/.test(path.basename(output))) throw Error('Network evidence must use a new private JSONL file.');
  // Reuse the existing containment/real-ancestor guard for a same-directory
  // JSON sibling; the observer itself retains the declared JSONL filename.
  output = privateEvidencePath(root, output + '.json').slice(0, -5);
}
function record(value) {
  validateOutput();
  descriptor ??= fs.openSync(output, 'wx', 0o600);
  if (++count > 30000) throw Error('Network observation budget exceeded.');
  fs.writeSync(descriptor, JSON.stringify(value) + '\n');
}
function classify(raw, method, authenticated) {
  let url; try { url = new URL(raw); } catch { return null; }
  if (url.username || url.password) return null;
  if (url.origin === origin && url.pathname.startsWith('/api/')) return { kind: 'application', method: method.toUpperCase(), path: /^\/api\/v3\/[a-z-]+$/.test(url.pathname) || url.pathname === '/api/backup' ? url.pathname : '/api/other', authenticated };
  if (url.origin === 'https://identitytoolkit.googleapis.com' && /^\/v1\/accounts:[a-zA-Z]+$/.test(url.pathname)) { const action = url.pathname.split(':').at(-1); return { kind: 'identity', method: ['signInWithPassword', 'lookup', 'signUp', 'sendOobCode', 'update'].includes(action) ? action : 'other' }; }
  if (url.origin === 'https://securetoken.googleapis.com' && url.pathname === '/v1/token') return { kind: 'token', method: 'grantToken' };
  return null;
}
if (output) {
  validateOutput();
  descriptor = fs.openSync(output, 'wx', 0o600);
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = typeof input === 'string' || input instanceof URL ? null : input;
    const info = classify(request?.url || String(input), init?.method || request?.method || 'GET', new Headers(init?.headers || request?.headers).has('authorization'));
    if (!info) return original(input, init);
    const key = Symbol(), entry = { ...info, ...(info.kind === 'application' ? { traceId: null } : {}), source: 'node', startedAt: new Date().toISOString(), diagnosticPhase: 'fetch-await', responseReceived: false, responseStatus: null, traceHeaderPresent: null, responseTraceId: null }; pending.set(key, entry);
    const finish = (status, complete = true, details = {}) => { if (!pending.has(key)) return; pending.delete(key); record({ ...entry, ...details, endedAt: new Date().toISOString(), status, complete }); };
    if (exiting) finish(0, false, { failurePhase: 'process-exit' });
    try { const response = await original(input, init);
      entry.responseReceived = true; entry.diagnosticPhase = 'response-metadata';
      entry.responseStatus = Number.isInteger(response.status) && response.status >= 100 && response.status <= 599 ? response.status : null;
      if (entry.kind === 'application') { try { const trace = response.headers.get('x-coliving-trace'); entry.traceHeaderPresent = trace !== null; entry.traceId = serverTrace(trace); entry.responseTraceId = entry.traceId; } catch (error) { entry.headerError = safeTransportError(error); } }
      entry.diagnosticPhase = 'clone-create'; const clone = response.clone();
      const streamed = Boolean(clone.body?.getReader);
      entry.diagnosticPhase = 'clone-body-start'; const body = streamed ? readBoundedBytes(clone, { maxBytes: bodyLimitForPath(entry.path, entry.method) }) : clone.arrayBuffer();
      entry.diagnosticPhase = 'clone-body-read';
      body.then(bytes => {
        let bodyProof;
        try {
          if (entry.kind === 'application' && response.status === 200) {
            if (!entry.traceId) { finish(response.status, false, { failurePhase: 'body-proof', bodyFailure: 'BODY_TRACE' }); return; }
            bodyProof = verifyNodeBody(bytes, { url: request?.url || String(input), method: entry.method });
            bodyProof.bodyReadMode = streamed ? 'bounded-node-stream' : 'complete-array-buffer-size-checked';
          }
        } catch (error) { finish(response.status, false, { failurePhase: 'body-proof', bodyFailure: bodyFailureCode(error) }); return; }
        finish(response.status, true, { diagnosticPhase: 'complete', ...(bodyProof ? { bodyProof } : {}) });
      }, error => finish(response.status, false, { failurePhase: 'clone-body-read', error: safeTransportError(error) })); return response; }
    catch (error) { finish(0, false, { failurePhase: entry.diagnosticPhase, error: safeTransportError(error) }); throw error; }
  };
  process.once('exit', () => {
    exiting = true;
    for (const [key, entry] of pending) { pending.delete(key); record({ ...entry, failurePhase: 'process-exit', endedAt: new Date().toISOString(), status: 0, complete: false }); }
    for (const observer of browserObservers) observer.close();
    // The OS closes the descriptor. Keep it available for actual request events
    // emitted by later exit listeners, which must also be retained exactly once.
  });
}
export function observeBrowserContext(context, { role = 'unknown' } = {}) {
  if (!output) throw Error('Explicit network observer output required before browser launch.');
  if (observedContexts.has(context)) return observedContexts.get(context);
  const requests = new Map(), seen = new WeakSet(), finishing = new WeakSet(), failures = new WeakSet(), tasks = new Set(), rawUrls = new WeakMap();
  const verifyBody = createBodyVerifier(); let closed = exiting;
  function commit(request, status, complete, details = {}) {
    const entry = requests.get(request); if (!entry) return;
    requests.delete(request); record({ ...entry, ...details, endedAt: new Date().toISOString(), status, complete });
  }
  const observer = { close() { closed = true; for (const request of requests.keys()) commit(request, 0, false); }, async drain(timeoutMs = 5000) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 5000) throw Error('Bounded observer drain required.');
    const deadline = Date.now() + timeoutMs;
    while ((tasks.size || requests.size) && Date.now() < deadline) {
      if (tasks.size) await Promise.race([Promise.allSettled([...tasks]), new Promise(resolve => setTimeout(resolve, Math.min(20, deadline - Date.now())))]);
      else await new Promise(resolve => setTimeout(resolve, Math.min(20, deadline - Date.now())));
    }
    return { complete: tasks.size === 0 && requests.size === 0, pending: Math.max(tasks.size, requests.size) };
  } };
  observedContexts.set(context, observer); browserObservers.add(observer);
  context.on('request', request => {
    if (seen.has(request)) return; seen.add(request);
    const info = classify(request.url(), request.method(), new Headers(request.headers()).has('authorization'));
    if (info) {
      rawUrls.set(request, request.url());
      requests.set(request, { ...info, ...(info.kind === 'application' ? { traceId: null } : {}), source: 'browser', role: ['owner', 'resident'].includes(role) ? role : 'unknown', startedAt: new Date().toISOString() });
      if (closed || exiting) commit(request, 0, false);
    }
  });
  const rememberTrace = response => {
    let request; try { request = response.request(); } catch { return; }
    const entry = requests.get(request);
    if (entry?.kind !== 'application' || entry.traceId !== null) return;
    try { entry.traceId = serverTrace(response.headers()?.['x-coliving-trace']); } catch {}
  };
  context.on('response', rememberTrace);
  async function finish(request, failed) {
    if (!requests.has(request) || finishing.has(request)) return;
    finishing.add(request);
    let status = 0, response; try { response = await request.response(); if (response) { status = response.status(); rememberTrace(response); } } catch {}
    const entry = requests.get(request); if (!entry) return;
    if (!failed && !failures.has(request) && entry.kind === 'application' && status === 200) {
      let bodyProof;
      try {
        if (!entry.traceId) { commit(request, status, false, { failurePhase: 'body-proof', bodyFailure: 'BODY_TRACE' }); return; }
        bodyProof = verifyBody(await response.body(), { url: rawUrls.get(request), method: entry.method, role: entry.role });
        // Playwright exposes a completed buffer, not a readable response stream.
        // The declared8/16MiB checks bound accepted proof, not browser allocation.
        bodyProof.bodyReadMode = 'playwright-complete-buffer-size-checked';
      } catch (error) { commit(request, status, false, { failurePhase: 'body-proof', bodyFailure: bodyFailureCode(error) }); return; }
      commit(request, status, !failures.has(request), { bodyProof });
    } else commit(request, status, !failed && !failures.has(request));
  }
  const finishTask = (request, failed) => {
    if (failed) failures.add(request);
    const task = finish(request, failed).finally(() => tasks.delete(task)); tasks.add(task);
  };
  context.on('requestfinished', request => finishTask(request, false));
  context.on('requestfailed', request => finishTask(request, true));
  context.on('close', observer.close);
  return observer;
}
if (output) { globalThis.__capacityObserveBrowserContext = observeBrowserContext; globalThis.__capacityDrainBrowserObservers = drainBrowserObservers; }
