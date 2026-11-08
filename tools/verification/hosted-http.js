import { boundedHostedOperation, hostedTimeout, recordHostedFailure } from './hosted-runtime.js';
import { startHostedRequest, safeResponseMetadata, diagnosticSnapshot } from './hosted-diagnostics.js';
const responseDeadlines = new WeakMap();
const responseSpans = new WeakMap();
const transportCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT',
  'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET', 'UND_ERR_ABORTED']);
const bodyCodes = new Set(['EMPTY_RESPONSE', 'RESPONSE_TOO_LARGE', 'INVALID_JSON_RESPONSE']);
function sanitizedHttpFailure(error) {
  let current = error, code;
  for (let depth = 0; current && depth < 4; depth++, current = current.cause) {
    if (transportCodes.has(current.code)) { code = `HTTP_${current.code}`; break; }
  }
  code ||= bodyCodes.has(error?.code) ? error.code : error?.name === 'AbortError' ? 'HTTP_ABORTED'
    : error?.name === 'TimeoutError' ? 'HTTP_TIMEOUT' : 'HTTP_FETCH_FAILED';
  return Object.assign(Error(code), { code });
}

export async function fetchHosted(fetcher, url, options, timeoutMs = 15000, diagnostics = {}) {
  const cap = hostedTimeout(timeoutMs), deadline = performance.now() + cap;
  const span = startHostedRequest({url, method:options?.method || 'GET', transport:'node-fetch', ...diagnostics});
  let response;
  try { response = await boundedHostedOperation(async signal => {
    try {
      await span.ready();
      return await fetcher(url, { ...options, headers:diagnosticSnapshot() ? span.headers(options?.headers) : options?.headers, signal: options?.signal ? AbortSignal.any([options.signal, signal]) : signal });
    }
    catch (error) { const sanitized=sanitizedHttpFailure(error); recordHostedFailure(sanitized.code,'http-request'); try {span.finish({error});} catch {} throw sanitized; }
  },
  { timeoutMs: cap, name: 'http-request' }); }
  catch (error) { try {span.finish({error});} catch {} throw error; }
  span.event('response-headers', {status:response.status, headersObserved:true, ...safeResponseMetadata(response.headers)});
  responseDeadlines.set(response, deadline);
  responseSpans.set(response, span);
  if (response.body?.cancel) {
    const cancel = response.body.cancel.bind(response.body);
    response.body.cancel = (...args) => { span.finish({status:response.status, bodyComplete:false}); return cancel(...args); };
  }
  return response;
}

/** The deadline covers the complete body, including a peer that sent headers
 * and then stopped. Cancellation itself must never hold up a failure report. */
export async function readHostedJson(response, { maxBytes = 8 * 1024 * 1024, timeoutMs = 15000 } = {}) {
  const span = responseSpans.get(response);
  if (!response.body) { const error = Object.assign(Error('EMPTY_RESPONSE'), { code: 'EMPTY_RESPONSE' }); span?.finish({error,bodyComplete:false}); throw error; }
  const reader = response.body.getReader();
  try {
    return await boundedHostedOperation(async () => {
      try {
        const parts = []; let length = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > maxBytes) throw Object.assign(Error('RESPONSE_TOO_LARGE'), { code: 'RESPONSE_TOO_LARGE' });
          parts.push(value);
        }
        span?.event('body-complete', {bodyComplete:true, bodyBytes:length});
        try { const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, length))); span?.finish({status:response.status,bodyComplete:true,bodyBytes:length}); return value; }
        catch { throw Object.assign(Error('INVALID_JSON_RESPONSE'), { code: 'INVALID_JSON_RESPONSE' }); }
      } catch (error) {
        const sanitized=sanitizedHttpFailure(error); recordHostedFailure(sanitized.code,'response-body');
        try {span?.finish({error,bodyComplete:span.snapshot().bodyComplete === true});} catch {} throw sanitized;
      }
    }, { timeoutMs: Math.max(1, Math.min(hostedTimeout(timeoutMs), (responseDeadlines.get(response) ?? Infinity) - performance.now())), name: 'response-body' });
  } catch (error) { span?.finish({error}); throw error; } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
