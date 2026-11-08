import { setTimeout as pause } from 'node:timers/promises';
import { startHostedRequest, safeResponseMetadata, safeTransportError } from './hosted-diagnostics.js';
import { boundedHostedOperation, hostedTimeout, recordHostedFailure } from './hosted-runtime.js';
const safePath = value => { const name = new URL(value).pathname; return /^\/api\/v3\/(session|startup|periods|period|attendance|balances|notifications)$/.test(name) || name === '/api/backup' ? name : '/api/other'; };


/** APIRequestContext GET preserves Playwright's HTTP transport and full-body
 * buffering. A returned APIResponse and observed HTTP headers are separate
 * milestones: only the HTTP observer can establish early headers on failure. */
export async function readHostedBrowserJson({ request, origin, headers, role = 'owner', operation = 'baseline-backup', timeoutMs = 30000,
  maxBytes = 16 * 1024 * 1024, counts, onFailure = () => {}, onResponse = () => {}, onBody = () => {}, validate = value => value,
  browser, context, startRequest = startHostedRequest } = {}) {
  const span = startRequest({ url: origin + '/api/backup', method: 'GET', transport: 'playwright-api', role, operation });
  let response, stage = 'api-get-start', terminal = false, result;
  if (counts) counts.attempted++;
  const event = (name, fields) => { stage = name; if (!terminal) span.event(name, fields); };
  const fail = error => {
    if (terminal) return;
    terminal = true; if (counts) counts.failed++; onFailure(error);
    const code = safeTransportError(error).errorCode; recordHostedFailure(code === 'UNCLASSIFIED' ? 'HOSTED_BROWSER_READ_FAILED' : code, operation);
    try { span.finish({ error, failurePhase: stage, apiResponseReturned: !!response }); }
    catch { /* The independently recorded diagnostic failure cannot replace this primary failure. */ }
  };
  const lifecycle = [];
  for (const [target, eventName, stageName] of [[browser, 'disconnected', 'browser-disconnected'], [context, 'close', 'context-close']]) {
    if (typeof target?.on !== 'function') continue;
    const listener = () => { if (!terminal) span.event(stageName); };
    target.on(eventName, listener); lifecycle.push(() => target.off(eventName, listener));
  }
  try {
    result = await boundedHostedOperation(async signal => {
      let primary;
      try {
        event('api-get-start', { apiResponseReturned: false }); await span.ready();
        response = await request.get(origin + '/api/backup', { headers: Object.fromEntries(span.headers(headers)),
          timeout: hostedTimeout(timeoutMs), signal, maxRetries: 0 });
        event('api-response-returned', { apiResponseReturned: true, headersObserved: true, status: response.status(),
          ...safeResponseMetadata(typeof response.headers === 'function' ? response.headers() : {}) });
        await onResponse(response);
        event('body-buffer-start'); const bytes = await response.body();
        event('body-complete', { bytes: bytes.length, bodyComplete: true }); await onBody(bytes);
        if (bytes.length > maxBytes) throw Object.assign(Error('RESPONSE_TOO_LARGE'), { code: 'RESPONSE_TOO_LARGE' });
        event('json-parse');
        const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        event('projection'); return await validate(value);
      } catch (error) { primary = error; fail(error); throw error; }
      finally {
        if (response && typeof response.dispose === 'function') {
          try {
            event('response-dispose');
            await boundedHostedOperation(() => response.dispose(), { timeoutMs: 3000, name: 'backup-response-dispose', cleanup: !!primary });
          } catch (error) { if (!primary) { fail(error); throw error; } }
        }
      }
    }, { timeoutMs, name: operation });
    terminal = true; if (counts) counts.completed++;
    span.finish({ status: response.status(), apiResponseReturned: true, headersObserved: true, bodyComplete: true });
    return result;
  } catch (error) { fail(error); throw error; }
  finally { for (const detach of lifecycle) detach(); }
}

const firebaseRequest = request => {
  const url = new URL(request.url());
  return url.origin === 'https://identitytoolkit.googleapis.com' && /^\/v1\/accounts:[A-Za-z]+$/.test(url.pathname)
    || url.origin === 'https://securetoken.googleapis.com' && url.pathname === '/v1/token';
};
const browserTransportError = request => {
  const text = request.failure?.()?.errorText || '';
  const code = /ERR_CONNECTION_RESET/.test(text) ? 'ECONNRESET' : /ERR_CONNECTION_REFUSED/.test(text) ? 'ECONNREFUSED'
    : /ERR_NAME_NOT_RESOLVED/.test(text) ? 'ENOTFOUND' : /ERR_TIMED_OUT/.test(text) ? 'ETIMEDOUT'
      : /ERR_ABORTED|cancel|abort/i.test(text) ? 'ABORT_ERR' : 'BROWSER_REQUEST_FAILED';
  return Object.assign(Error(code), { code });
};

function observerErrorKind(error) {
  const message = String(error?.message || error || '');
  if (/Target.*(?:closed|closing)|context.*closed|browser.*closed/i.test(message)) return 'TARGET_CLOSED';
  if (/No resource with given identifier|No data found for resource/i.test(message)) return 'RESPONSE_RESOURCE_UNAVAILABLE';
  if (/cancel|abort|ERR_ABORTED/i.test(message)) return 'REQUEST_CANCELLED';
  if (error?.name === 'SyntaxError') return 'INVALID_JSON';
  if (/timeout|timed out/i.test(message) || error?.name === 'TimeoutError') return 'TIMEOUT';
  return 'OBSERVER_FAILURE';
}

// Home queues bill warming on a frame and then an idle callback (or a 1500ms
// fallback timer). Readiness and an empty network snapshot precede that work.
// Cross the same scheduling boundary before considering the context quiescent.
export async function settleHostedBackgroundScheduling(page) {
  await page.evaluate(() => new Promise(resolve => {
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : callback => setTimeout(callback, 0);
    frame(() => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 1500 });
      else setTimeout(resolve, 1500);
    });
  }));
}

// A response event only establishes that headers arrived. Track the request
// until its body and our JSON/header inspection have both completed, before
// closing this particular context. Never discard cancellation or parse errors.
export function observeHostedApiReads({ page, context, origin, role, width, counters, errors, accept,
  onDetailDropped = () => {}, timeoutMs = 60000, closeQuietMs = 1500,
  settleBackground = () => settleHostedBackgroundScheduling(page), afterSettle = async () => {}, startRequest = startHostedRequest }) {
  const pending = new Set(), records = new WeakMap(), tasks = new Map(), diagnostics = new WeakMap(), activeDiagnostics = new Set();
  let sequence = 0, lastActivity = Date.now(), closing = false, closePromise;
  const relevant = request => { const url = new URL(request.url()); return url.origin === origin && url.pathname.startsWith('/api/'); };
  function diagnosticFor(request) {
    let row = diagnostics.get(request); if (row) return row;
    const app = relevant(request); if (!app && !firebaseRequest(request)) return null;
    const span = startRequest({ url: request.url(), method: request.method(), transport: app ? 'chromium' : 'firebase-browser',
      role: role === 'production-owner' ? 'owner' : role, operation: app ? 'app-read' : 'sdk-auth' });
    row = { span, app, status: null, finished: false, inspected: !app, terminal: false };
    diagnostics.set(request, row); activeDiagnostics.add(row); return row;
  }
  function finishDiagnostic(row, error) {
    if (!row || row.terminal || !error && !(row.finished && row.inspected)) return;
    if (!error && row.status >= 400) error = Object.assign(Error('HTTP_STATUS'), { code: 'HTTP_STATUS' });
    row.terminal = true; activeDiagnostics.delete(row);
    row.span.finish({ ...(error ? { error } : {}), ...(row.status !== null ? { status: row.status, headersObserved: true } : {}),
      requestFinished: row.finished, ...(row.finished ? { bodyComplete: true } : {}) });
  }
  async function requestHeaders(request, existingHeaders) {
    const row = diagnosticFor(request); if (!row?.app) return existingHeaders;
    await row.span.ready(); return Object.fromEntries(row.span.headers(existingHeaders));
  }
  const recordFor = request => {
    let record = records.get(request);
    if (!record) {
      record = { requestId: ++sequence, role, width, path: safePath(request.url()), method: request.method(), status: null, finished: false, failed: false, stage: 'request' };
      record.diagnostic = diagnosticFor(request); records.set(request, record);
    }
    return record;
  };
  const fail = (record, stage, error, kind) => {
    if (record.failed) return;
    record.failed = true; counters.apiErrors++;
    finishDiagnostic(record.diagnostic, error || Object.assign(Error(kind || 'BROWSER_REQUEST_FAILED'), { code: kind || 'BROWSER_REQUEST_FAILED' }));
    if (errors.length < 100) errors.push({ requestId: record.requestId, role, width, path: record.path, method: record.method, status: record.status,
        stage, errorKind: kind || observerErrorKind(error), errorName: ['Error', 'SyntaxError', 'TimeoutError'].includes(error?.name) ? error.name : 'Error',
        requestFinished: record.finished, duringContextClose: closing, observedAt: new Date().toISOString() });
    else onDetailDropped();
  };
  const requested = request => {
    const diagnostic = diagnosticFor(request); if (!diagnostic) return;
    diagnostic.span.event('request-start');
    if (diagnostic.app) recordFor(request);
    pending.add(request); lastActivity = Date.now();
  };
  const finished = request => {
    const diagnostic = diagnosticFor(request); if (!diagnostic) return;
    diagnostic.finished = true; diagnostic.span.event('request-finished', { requestFinished: true, bodyComplete: true });
    if (diagnostic.app) recordFor(request).finished = true;
    pending.delete(request); lastActivity = Date.now(); finishDiagnostic(diagnostic);
  };
  const failed = request => {
    const diagnostic = diagnosticFor(request); if (!diagnostic) return;
    const error = browserTransportError(request); diagnostic.span.event('request-failed', { failurePhase: 'request-failed' });
    if (diagnostic.app) {
      const record = recordFor(request);
      fail(record, 'request-failed', error, error.code === 'ABORT_ERR' ? 'REQUEST_CANCELLED' : 'NETWORK_FAILURE');
    }
    finishDiagnostic(diagnostic, error); pending.delete(request); lastActivity = Date.now();
  };
  const responded = response => {
    const request = response.request(), diagnostic = diagnosticFor(request); if (!diagnostic) return;
    diagnostic.status = response.status();
    diagnostic.span.event('response-headers', { status: diagnostic.status, headersObserved: true,
      ...safeResponseMetadata(typeof response.headers === 'function' ? response.headers() : {}) });
    if (!diagnostic.app) return;
    const record = recordFor(request); lastActivity = Date.now();
    const task = (async () => {
      record.stage = 'http-status'; record.status = response.status();
      if (record.status !== 200) { fail(record, record.stage, null, 'HTTP_STATUS'); return; }
      record.stage = 'response-json'; diagnostic.span.event('json-parse'); const value = await response.json();
      if (record.path.startsWith('/api/v3/') && value?.apiVersion !== 3) { fail(record, 'projection', null, 'INVALID_API_ENVELOPE'); return; }
      if (value?.apiVersion === 3) {
        record.stage = 'request-headers'; const authorization = (await request.allHeaders()).authorization;
        record.stage = 'projection'; diagnostic.span.event('projection'); accept(value, authorization);
      }
    })().catch(error => fail(record, record.stage, error)).finally(() => {
      diagnostic.inspected = true; finishDiagnostic(diagnostic);
      tasks.delete(task); lastActivity = Date.now();
    });
    tasks.set(task, record);
  };
  page.on('request', requested); page.on('requestfinished', finished); page.on('requestfailed', failed); page.on('response', responded);
  const deadlineFor = () => Date.now() + hostedTimeout(timeoutMs);
  async function drain(quietMs = 0, deadline = deadlineFor()) {
    while (pending.size || tasks.size || Date.now() - lastActivity < quietMs) {
      if (Date.now() >= deadline) {
        const unresolved = new Set([...pending].filter(relevant).map(recordFor).concat([...tasks.values()]));
        for (const request of pending) finishDiagnostic(diagnosticFor(request), Object.assign(Error('HOSTED_OPERATION_TIMEOUT'), { code: 'HOSTED_OPERATION_TIMEOUT' }));
        for (const record of unresolved) fail(record, 'context-drain', { name: 'TimeoutError' }, 'TIMEOUT');
        throw new Error('Hosted response observation did not settle before teardown.');
      }
      if (tasks.size) await Promise.race([Promise.allSettled([...tasks.keys()]), pause(25)]);
      else await pause(25);
    }
  }
  async function settle() {
    // Scheduling, body inspection, quiet time and auxiliary collectors consume
    // one operation allowance. None of them resets another's timeout.
    const deadline = deadlineFor();
    const remaining = () => Math.max(1, deadline - Date.now());
    try {
      await boundedHostedOperation(settleBackground, { timeoutMs: remaining(), code: 'HOSTED_BACKGROUND_TIMEOUT' });
    } catch (error) {
      if (error.code === 'HOSTED_BACKGROUND_TIMEOUT') error.message = 'Hosted background scheduling did not settle before document disposal.';
      throw error;
    }
    await drain(closeQuietMs, deadline);
    await boundedHostedOperation(afterSettle, { timeoutMs: remaining(), name: 'response-proof' });
  }
  return { drain, settle, requestHeaders, close({ settled = false, cleanup = false } = {}) {
    return closePromise ||= (async () => {
      let primary;
      try { if (!settled) await settle(); } catch (error) { primary = error; }
      closing = true;
      try {
        await boundedHostedOperation(() => context.close(), { timeoutMs: Math.min(3000, timeoutMs), name: 'context-close', cleanup });
        // Collection which failed to finish remains a failed attempt even when
        // disposal cancels the outstanding browser request successfully.
        await boundedHostedOperation(() => drain(0, Date.now() + Math.min(3000, timeoutMs)),
          { timeoutMs: Math.min(3000, timeoutMs), name: 'response-drain', cleanup });
      } catch (error) { primary ||= error; }
      finally {
        page.off('request', requested); page.off('requestfinished', finished);
        page.off('requestfailed', failed); page.off('response', responded);
        for (const diagnostic of activeDiagnostics) finishDiagnostic(diagnostic, Object.assign(Error('HOSTED_CONTEXT_CLOSED'), { code: 'HOSTED_CONTEXT_CLOSED' }));
      }
      if (primary) throw primary;
    })();
  } };
}

export function recordHostedTeardownFailure(report, count = 1) {
  report.status = 'failed'; report.failure ||= 'HOSTED_TEARDOWN_FAILED';
  report.teardownFailures = (report.teardownFailures || 0) + count;
}

