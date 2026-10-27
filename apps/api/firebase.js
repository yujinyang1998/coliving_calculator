import { decodeProtectedHeader, importX509, jwtVerify } from 'jose';
import { ApiError } from './errors.js';
import { safeTraceId, TRACE_HEADER } from './telemetry.js';

const CERTIFICATES_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const denied = () => new ApiError('Sign in with an approved household account.', 401, 'AUTH');
const unavailable = () => new ApiError('Sign-in verification is temporarily unavailable. Retry shortly.', 503, 'AUTH_UNAVAILABLE');
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const email = value => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

// AbortSignal.timeout cannot be cancelled after an early response. Scope the
// deadline across headers AND body consumption, then remove its pending timer
// so a finished authentication request does not prevent object hibernation.
async function withinAuthDeadline(operation) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('Authentication request timed out', 'TimeoutError')), 5000);
  try { return await operation(controller.signal); }
  finally { clearTimeout(timer); }
}

export function firebaseConfiguration(env) {
  const projectId = env.FIREBASE_PROJECT_ID, apiKey = env.FIREBASE_API_KEY;
  if (typeof projectId !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)
    || typeof apiKey !== 'string' || !/^[A-Za-z0-9_-]{20,128}$/.test(apiKey)) {
    throw new ApiError('Household sign-in is not configured.', 503, 'CONFIGURATION');
  }
  return { projectId, apiKey, issuer: `https://securetoken.google.com/${projectId}` };
}

// Bound the stream itself: Content-Length can be missing or dishonest.
async function boundedJson(response, limit) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel(); throw unavailable();
  }
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw unavailable();
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { await reader.cancel().catch(() => {}); throw unavailable(); }
  finally { reader.releaseLock(); }
}

/** Test injection is restricted to clock and HTTP boundaries. Requests cannot
 * choose an issuer, key URL, verifier or simulated identity. */
export function createFirebaseVerifier({ fetcher = globalThis.fetch, now = () => Date.now(), wallNow = () => performance.now() } = {}) {
  let cache, pending, lastFailure = -Infinity;
  async function refreshKeys() {
    if (pending) return pending;
    if (lastFailure + 30000 > now()) throw unavailable();
    // Start after assigning pending, even if an injected/failed fetch throws
    // synchronously; otherwise a rejected promise could remain cached forever.
    pending = Promise.resolve().then(async () => {
      try {
        const { response, certificates } = await withinAuthDeadline(async signal => {
          const response = await fetcher(CERTIFICATES_URL, { redirect: 'manual', signal });
          if (!response.ok) { await response.body?.cancel(); throw unavailable(); }
          return { response, certificates: await boundedJson(response, 65536) };
        });
        if (!record(certificates) || !Object.keys(certificates).length || Object.keys(certificates).length > 20
          || Object.entries(certificates).some(([kid, certificate]) => !kid || kid.length > 256
            || typeof certificate !== 'string' || certificate.length > 8192 || !certificate.startsWith('-----BEGIN CERTIFICATE-----'))) throw unavailable();
        const maxAge = /(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/i.exec(response.headers.get('cache-control') || '');
        const ttl = maxAge ? Math.min(Number(maxAge[1]), 86400) * 1000 : 60000;
        cache = { certificates, imported: new Map(), fetched: now(), expires: now() + ttl };
        lastFailure = -Infinity;
      } catch { lastFailure = now(); throw unavailable(); }
    }).finally(() => { pending = undefined; });
    return pending;
  }
  async function keyFor(kid) {
    if (!cache || cache.expires <= now()) await refreshKeys();
    else if (!Object.hasOwn(cache.certificates, kid) && cache.fetched + 30000 <= now()) await refreshKeys();
    const selected = cache;
    if (!Object.hasOwn(selected.certificates, kid)) throw denied();
    if (!selected.imported.has(kid)) {
      try { selected.imported.set(kid, await importX509(selected.certificates[kid], 'RS256')); }
      catch { throw unavailable(); }
    }
    return selected.imported.get(kid);
  }

  return async (request, env, timing) => {
    const authorization = request.headers.get('Authorization');
    if (!authorization || authorization.length > 16400 || !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/i.test(authorization)) throw denied();
    const token = authorization.slice(7), config = firebaseConfiguration(env);
    let payload;
    try {
      const header = decodeProtectedHeader(token);
      if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid || header.kid.length > 256
        || header.crit !== undefined || header.jku !== undefined || header.jwk !== undefined || header.x5u !== undefined) throw denied();
      ({ payload } = await jwtVerify(token, await keyFor(header.kid), {
        algorithms: ['RS256'], issuer: config.issuer, audience: config.projectId,
        requiredClaims: ['iss', 'aud', 'sub', 'exp', 'iat', 'auth_time'], currentDate: new Date(now()),
      }));
      const second = Math.floor(now() / 1000);
      if (payload.aud !== config.projectId || typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 128
        || !Number.isSafeInteger(payload.iat) || payload.iat > second || payload.iat < 0
        || !Number.isSafeInteger(payload.exp) || !Number.isSafeInteger(payload.auth_time) || payload.auth_time < 0
        || payload.auth_time > payload.iat || payload.email_verified !== true || !email(payload.email)) throw denied();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw denied();
    }

    // ID-token signature verification alone cannot detect password resets or
    // disabled users. Fetch current account status for every authenticated API
    // request, without keeping service-account credentials in the Worker.
    let account;
    const lookupStarted = wallNow(), traceId = safeTraceId(request.headers.get(TRACE_HEADER));
    const finishLookup = timing?.start('firebase_account');
    let lookupOutcome = 'unavailable';
    try {
      const body = await withinAuthDeadline(async signal => {
        const response = await fetcher(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(config.apiKey)}`, {
          method: 'POST', redirect: 'manual', signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken: token }),
        });
        if (!response.ok) {
          await response.body?.cancel();
          if ([400, 401, 403].includes(response.status)) throw denied();
          throw unavailable();
        }
        return boundedJson(response, 32768);
      });
      if (!record(body) || !Array.isArray(body.users) || body.users.length !== 1 || !record(body.users[0])) throw denied();
      account = body.users[0];
      lookupOutcome = 'ok';
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) lookupOutcome = 'denied';
      if (error instanceof ApiError) throw error;
      throw unavailable();
    } finally {
      finishLookup?.();
      // Network wall time is a separate diagnostic. Native workerd invocation
      // telemetry remains the only source of CPU and complete object duration.
      if (traceId) console.info(JSON.stringify({ event: 'household-api-auth-stage', traceId, stage: 'firebase-account-lookup',
        wallTimeMs: Math.max(0, wallNow() - lookupStarted), outcome: lookupOutcome }));
    }
    // validSince must be present. Missing status is not permission to accept a
    // token whose revocation state could not be verified.
    if (account.localId !== payload.sub || account.disabled !== undefined && account.disabled !== false || account.emailVerified !== true
      || !email(account.email) || account.email.toLowerCase() !== payload.email.toLowerCase()
      || typeof account.validSince !== 'string' || !/^\d{1,16}$/.test(account.validSince)
      || !Number.isSafeInteger(Number(account.validSince)) || Number(account.validSince) > payload.auth_time) throw denied();
    return { issuer: config.issuer, subject: payload.sub, email: account.email.toLowerCase() };
  };
}

export const verifyFirebase = createFirebaseVerifier();
