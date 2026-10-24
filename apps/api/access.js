import { ApiError } from './errors.js';

const denied = () => new ApiError('Sign in with an approved household account.', 401, 'AUTH');
const encoder = new TextEncoder();
function decode(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw denied();
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0));
}
function object(value) { return value && typeof value === 'object' && !Array.isArray(value); }
export function accessConfiguration(env) {
  const issuer = env.ACCESS_ISSUER, audience = env.ACCESS_AUD;
  if (typeof issuer !== 'string' || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)
    || typeof audience !== 'string' || !audience.trim() || audience.length > 256) {
    throw new ApiError('Household sign-in is not configured.', 503, 'CONFIGURATION');
  }
  return { issuer, audience };
}

/** Only cryptographically verified Access claims may reach membership lookup.
 * Fetch/clock injection is a module test seam, never a request/env auth bypass. */
export function createAccessVerifier({ fetchKeys = globalThis.fetch, now = () => Date.now() } = {}) {
  const cache = new Map();
  async function keyFor(issuer, kid) {
    let cached = cache.get(issuer);
    if (!cached || cached.expires <= now() || !cached.keys.some(key => key.kid === kid)) {
      // Avoid unbounded fetches for arbitrary kid values while allowing rotation.
      if (cached && cached.fetched + 30000 > now()) throw denied();
      let response, body;
      try {
        // workerd accepts only follow/manual. Manual plus the non-2xx check
        // rejects redirects without following keys to an untrusted endpoint.
        response = await fetchKeys(`${issuer}/cdn-cgi/access/certs`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
        if (!response.ok) throw new Error();
        const raw = await response.text();
        if (raw.length > 65536) throw new Error();
        body = JSON.parse(raw);
      } catch { throw new ApiError('Sign-in verification is temporarily unavailable. Retry shortly.', 503, 'AUTH_UNAVAILABLE'); }
      if (!Array.isArray(body.keys) || !body.keys.length || body.keys.length > 20) throw denied();
      cached = { keys: body.keys, fetched: now(), expires: now() + 300000 };
      cache.set(issuer, cached);
    }
    const candidates = cached.keys.filter(key => key.kid === kid && key.kty === 'RSA' && (!key.alg || key.alg === 'RS256') && (!key.use || key.use === 'sig'));
    if (candidates.length !== 1) throw denied();
    try { return await crypto.subtle.importKey('jwk', candidates[0], { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']); }
    catch { throw denied(); }
  }
  return async (request, env) => {
    const token = request.headers.get('Cf-Access-Jwt-Assertion');
    if (!token || token.length > 16384) throw denied();
    const { issuer, audience } = accessConfiguration(env);
    let parts, header, payload;
    try {
      parts = token.split('.'); if (parts.length !== 3) throw denied();
      header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode(parts[0])));
      payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode(parts[1])));
    } catch { throw denied(); }
    if (!object(header) || !object(payload) || header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length > 256
      || header.crit !== undefined || header.jku !== undefined || header.jwk !== undefined) throw denied();
    const second = Math.floor(now() / 1000), aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (payload.iss !== issuer || !aud.includes(audience) || !Number.isSafeInteger(payload.exp) || payload.exp <= second
      || payload.nbf !== undefined && (!Number.isSafeInteger(payload.nbf) || payload.nbf > second + 30)
      || payload.iat !== undefined && (!Number.isSafeInteger(payload.iat) || payload.iat > second + 30)
      || payload.type !== undefined && payload.type !== 'app'
      || typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 256
      || typeof payload.email !== 'string' || payload.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)
      || payload.email_verified === false) throw denied();
    const key = await keyFor(issuer, header.kid);
    let valid = false;
    try { valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(parts[2]), encoder.encode(`${parts[0]}.${parts[1]}`)); }
    catch { throw denied(); }
    if (!valid) throw denied();
    return { issuer, subject: payload.sub, email: payload.email.toLowerCase() };
  };
}
export const verifyAccess = createAccessVerifier();
