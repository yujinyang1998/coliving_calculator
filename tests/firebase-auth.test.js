import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { generateKeyPair, SignJWT } from 'jose';
import { createFirebaseVerifier, firebaseConfiguration } from '../apps/api/firebase.js';
import { createFirebaseAuth, FirebaseAuthError } from '../apps/client/src/firebase-auth.js';

const now = Date.parse('2026-10-25T00:00:00Z'), second = now / 1000;
const projectId = 'household-auth-test', apiKey = 'synthetic-firebase-api-key-for-tests';
const env = { FIREBASE_PROJECT_ID: projectId, FIREBASE_API_KEY: apiKey };
const issuer = `https://securetoken.google.com/${projectId}`;
const keysUrl = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const lookupUrl = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`;
const pair = await generateKeyPair('RS256', { extractable: true });

// Generate a synthetic X509 certificate from the in-memory test key. No real
// private key or static credential fixture is committed or sent to a service.
const concat = (...chunks) => Buffer.concat(chunks.map(value => Buffer.from(value)));
function der(tag, value) {
  const bytes = Buffer.from(value), size = bytes.length;
  return concat([tag], size < 128 ? [size] : size < 256 ? [0x81, size] : [0x82, size >> 8, size & 255], bytes);
}
const sequence = (...values) => der(0x30, concat(...values));
const signatureAlgorithm = Buffer.from('300d06092a864886f70d01010b0500', 'hex');
const name = sequence(der(0x31, sequence(Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('Synthetic Auth Test')))));
const tbs = sequence(Buffer.from('a003020102020101', 'hex'), signatureAlgorithm, name,
  sequence(der(0x17, Buffer.from('200101000000Z')), der(0x17, Buffer.from('491231235959Z'))), name,
  await crypto.subtle.exportKey('spki', pair.publicKey));
const certificate = `-----BEGIN CERTIFICATE-----\n${sequence(tbs, signatureAlgorithm,
  der(0x03, concat([0], await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, tbs)))).toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----`;

async function token(changes = {}, header = {}) {
  return new SignJWT({ iss: issuer, aud: projectId, sub: 'owner-auth-uid', email: 'owner@example.test',
    email_verified: true, iat: second - 10, exp: second + 3590, auth_time: second - 20, ...changes })
    .setProtectedHeader({ alg: 'RS256', kid: 'first-key', ...header }).sign(pair.privateKey);
}
const request = jwt => new Request('https://household.example.test/api/session', { headers: { Authorization: `Bearer ${jwt}` } });
const currentAccount = changes => ({ localId: 'owner-auth-uid', email: 'owner@example.test', emailVerified: true, validSince: String(second - 30), disabled: false, ...changes });
function fixture({ account = currentAccount(), certificates = { 'first-key': certificate }, clock = () => now, maxAge = 3600 } = {}) {
  const calls = [];
  const verify = createFirebaseVerifier({ now: clock, fetcher: async (url, options) => {
    calls.push({ url, options }); assert.equal(options.redirect, 'manual'); assert.ok(options.signal);
    if (url === keysUrl) return Response.json(certificates, { headers: { 'Cache-Control': `public, max-age=${maxAge}` } });
    assert.equal(url, lookupUrl); assert.equal(options.method, 'POST');
    return Response.json({ users: [account] });
  } });
  return { verify, calls };
}

function trackedDeadlines(t) {
  const pending = new Map(), delays = []; let sequence = 0;
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => { const id = ++sequence; pending.set(id, callback); delays.push(delay); return id; });
  t.mock.method(globalThis, 'clearTimeout', id => pending.delete(id));
  // Reproduce the old uncancellable timeout too, so the regression fails before
  // the scoped AbortController fix instead of merely asserting its syntax.
  t.mock.method(AbortSignal, 'timeout', delay => {
    const controller = new AbortController(); setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), delay); return controller.signal;
  });
  return { pending, delays, expire() { for (const [id, callback] of [...pending]) { pending.delete(id); callback(); } } };
}

test('authentication deadlines are cleared after success and every early failure', async t => {
  const clock = trackedDeadlines(t), jwt = await token();
  await fixture().verify(request(jwt), env);
  assert.equal(clock.pending.size, 0, 'completed key and account fetches must leave no timeout activity');
  for (const failure of ['network', 'http', 'invalid-json', 'oversized']) for (const target of ['keys', 'account']) {
    const verify = createFirebaseVerifier({ now: () => now, fetcher: async url => {
      if ((url === keysUrl ? 'keys' : 'account') !== target) return Response.json(url === keysUrl ? { 'first-key': certificate } : { users: [currentAccount()] });
      if (failure === 'network') throw new Error('private-network-detail');
      if (failure === 'http') return new Response('private-error', { status: 503 });
      return new Response(failure === 'invalid-json' ? '{' : ' '.repeat(70000));
    } });
    await assert.rejects(verify(request(jwt), env), { code: 'AUTH_UNAVAILABLE' });
    assert.equal(clock.pending.size, 0, `${target}/${failure} retained a timer`);
  }
  assert.ok(clock.delays.length >= 10); assert.ok(clock.delays.every(delay => delay === 5000));
});

test('authentication deadline covers the body until it finishes and then clears', async t => {
  const clock = trackedDeadlines(t); let controller, signal, began;
  const started = new Promise(resolve => { began = resolve; });
  const verify = createFirebaseVerifier({ now: () => now, fetcher: async (url, options) => {
    if (url === keysUrl) return Response.json({ 'first-key': certificate });
    signal = options.signal;
    return new Response(new ReadableStream({ start(value) { controller = value; }, pull() { began(); } }));
  } });
  const result = verify(request(await token()), env); await started;
  assert.equal(clock.pending.size, 1); assert.equal(signal.aborted, false);
  controller.enqueue(new TextEncoder().encode(JSON.stringify({ users: [currentAccount()] }))); controller.close();
  assert.equal((await result).subject, 'owner-auth-uid');
  assert.equal(clock.pending.size, 0); assert.equal(signal.aborted, false, 'successful body completion does not revoke the response');
});

test('five-second deadline still aborts stalled headers and stalled body reads', async t => {
  const clock = trackedDeadlines(t);
  for (const stalledAt of ['headers', 'body']) {
    let began, signal;
    const started = new Promise(resolve => { began = resolve; });
    const verify = createFirebaseVerifier({ now: () => now, fetcher: async (url, options) => {
      if (url === keysUrl) return Response.json({ 'first-key': certificate });
      signal = options.signal;
      if (stalledAt === 'headers') return new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); began(); });
      return new Response(new ReadableStream({ start(controller) { signal.addEventListener('abort', () => controller.error(signal.reason), { once: true }); }, pull() { began(); } }));
    } });
    const result = verify(request(await token()), env); await started;
    assert.equal(clock.pending.size, 1); clock.expire();
    await assert.rejects(result, { code: 'AUTH_UNAVAILABLE' });
    assert.equal(signal.aborted, true); assert.equal(clock.pending.size, 0);
  }
  assert.ok(clock.delays.every(delay => delay === 5000));
});

test('Firebase verifies a real signature and fresh account status while returning only identity', async () => {
  const { verify, calls } = fixture(), jwt = await token();
  assert.deepEqual(await verify(request(jwt), env), { issuer, subject: 'owner-auth-uid', email: 'owner@example.test' });
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[1].options.body), { idToken: jwt });
  await verify(request(jwt), env);
  assert.equal(calls.filter(call => call.url === keysUrl).length, 1);
  assert.equal(calls.filter(call => call.url === lookupUrl).length, 2, 'current account status is never cached');
});

test('Firebase refuses missing credentials and invalid configuration without network access', async () => {
  let called = false;
  const verify = createFirebaseVerifier({ fetcher: () => { called = true; } });
  for (const headers of [{}, { 'Cf-Access-Jwt-Assertion': 'old-access-token' }, { Authorization: 'Bearer untrusted' }]) {
    await assert.rejects(verify(new Request('https://household.example.test/api/session', { headers }), env), { code: 'AUTH', status: 401 });
  }
  for (const bad of [{}, { ...env, FIREBASE_PROJECT_ID: '../other' }, { ...env, FIREBASE_API_KEY: 'key?secret' }]) {
    assert.throws(() => firebaseConfiguration(bad), { code: 'CONFIGURATION', status: 503 });
  }
  assert.equal(called, false);
});

test('Firebase rejects wrong project, expiry, unverified email and invalid identity claims', async () => {
  const { verify, calls } = fixture();
  for (const claims of [{ iss: 'https://securetoken.google.com/other-project' }, { aud: 'other-project' }, { aud: [projectId] },
    { exp: second }, { nbf: second + 1 }, { iat: second + 1 }, { auth_time: second + 1 },
    { auth_time: -1 }, { auth_time: undefined }, { iat: undefined }, { sub: '' }, { sub: 'a'.repeat(129) },
    { email_verified: false }, { email_verified: undefined }, { email: 'invalid' }]) {
    await assert.rejects(verify(request(await token(claims)), env), { code: 'AUTH', status: 401 });
  }
  assert.equal(calls.filter(call => call.url === lookupUrl).length, 0);
});

test('Firebase rejects tampering, token-supplied key URLs and unknown keys', async () => {
  const { verify, calls } = fixture();
  const jwt = await token(), [header, payload, signature] = jwt.split('.');
  const changed = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), sub: 'other-user' })).toString('base64url');
  await assert.rejects(verify(request(`${header}.${changed}.${signature}`), env), { code: 'AUTH' });
  for (const headerChange of [{ kid: 'missing-key' }, { jku: 'https://attacker.test/keys' }, { x5u: 'https://attacker.test/cert' }, { jwk: {} }]) {
    await assert.rejects(verify(request(await token({}, headerChange)), env), { code: 'AUTH' });
  }
  assert.equal(calls.length, 1, 'unknown keys cannot force repeated fetches');
});

test('Firebase detects account changes, revocation and missing revocation evidence', async () => {
  const jwt = await token();
  for (const changes of [{ disabled: true }, { disabled: 'false' }, { emailVerified: false }, { localId: 'other-uid' }, { email: 'other@example.test' },
    { validSince: String(second - 19) }, { validSince: undefined }, { validSince: 'invalid' }, { validSince: '9007199254740992' }]) {
    await assert.rejects(fixture({ account: currentAccount(changes) }).verify(request(jwt), env), { code: 'AUTH', status: 401 });
  }
  assert.equal((await fixture({ account: currentAccount({ validSince: String(second - 20) }) }).verify(request(jwt), env)).subject, 'owner-auth-uid');
});

test('password-reset revocation invalidates an accepted session until a new authentication', async () => {
  let validSince = second - 30, keyReads = 0, accountReads = 0;
  const verify = createFirebaseVerifier({ now: () => now, fetcher: async url => {
    if (url === keysUrl) { keyReads++; return Response.json({ 'first-key': certificate }, { headers: { 'Cache-Control': 'max-age=3600' } }); }
    assert.equal(url, lookupUrl); accountReads++;
    return Response.json({ users: [currentAccount({ validSince: String(validSince) })] });
  } });
  const previous = await token(), expected = { issuer, subject: 'owner-auth-uid', email: 'owner@example.test' };
  assert.deepEqual(await verify(request(previous), env), expected);
  validSince = second - 15;
  await assert.rejects(verify(request(previous), env), { code: 'AUTH', status: 401 });
  // Refreshing iat alone cannot turn an old authentication into a new login.
  await assert.rejects(verify(request(await token({ iat: second })), env), { code: 'AUTH', status: 401 });
  assert.deepEqual(await verify(request(await token({ auth_time: second - 10 })), env), expected);
  assert.equal(keyReads, 1, 'cached signing keys never cache the account revocation state');
  assert.equal(accountReads, 4);
});

test('Firebase refreshes expired certificates and follows no redirects or stale-key fallback', async () => {
  let clock = now, fetches = 0, fail = false;
  const verify = createFirebaseVerifier({ now: () => clock, fetcher: async url => {
    if (url === lookupUrl) return Response.json({ users: [currentAccount()] });
    fetches++;
    if (fail) return new Response(null, { status: 302, headers: { Location: 'https://attacker.test/keys?secret=private' } });
    return Response.json({ 'first-key': certificate }, { headers: { 'Cache-Control': 'max-age=1' } });
  } });
  const jwt = await token(); await verify(request(jwt), env);
  clock += 1001; fail = true;
  await assert.rejects(verify(request(jwt), env), error => error.code === 'AUTH_UNAVAILABLE' && !/private|attacker/.test(error.message));
  await assert.rejects(verify(request(jwt), env), { code: 'AUTH_UNAVAILABLE' });
  assert.equal(fetches, 2, 'failed fetches are throttled');
});

test('Firebase bounds key and account responses including streams without Content-Length', async () => {
  const jwt = await token();
  for (const oversized of ['keys', 'account']) {
    const verify = createFirebaseVerifier({ now: () => now, fetcher: async url => {
      if (oversized === 'keys' || url === lookupUrl) return new Response(' '.repeat(70000));
      return Response.json({ 'first-key': certificate });
    } });
    await assert.rejects(verify(request(jwt), env), { code: 'AUTH_UNAVAILABLE' });
  }
});

test('Firebase recovers after synchronous network failure and accepts rotated keys after cooldown', async () => {
  let clock = now, broken = true, rotated = false, fetches = 0;
  const verify = createFirebaseVerifier({ now: () => clock, fetcher: url => {
    if (url === lookupUrl) return Response.json({ users: [currentAccount()] });
    fetches++;
    if (broken) throw new Error('private network failure');
    return Response.json({ [rotated ? 'second-key' : 'first-key']: certificate }, { headers: { 'Cache-Control': 'max-age=3600' } });
  } });
  const jwt = await token();
  await assert.rejects(verify(request(jwt), env), { code: 'AUTH_UNAVAILABLE' });
  clock += 30001; broken = false;
  await verify(request(jwt), env);
  rotated = true;
  const rotatedJwt = await token({}, { kid: 'second-key' });
  await assert.rejects(verify(request(rotatedJwt), env), { code: 'AUTH' });
  clock += 30001;
  assert.equal((await verify(request(rotatedJwt), env)).subject, 'owner-auth-uid');
  assert.equal(fetches, 3);
});

test('Firebase bounds certificate set and sanitizes failed account lookups', async () => {
  const jwt = await token();
  const tooMany = Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`key-${index}`, certificate]));
  await assert.rejects(fixture({ certificates: tooMany }).verify(request(jwt), env), { code: 'AUTH_UNAVAILABLE' });
  for (const status of [302, 400, 401, 403, 429, 500]) {
    const verify = createFirebaseVerifier({ now: () => now, fetcher: async url => url === keysUrl
      ? Response.json({ 'first-key': certificate }) : new Response('private error with token', { status }) });
    await assert.rejects(verify(request(jwt), env), error => error.code === ([400, 401, 403].includes(status) ? 'AUTH' : 'AUTH_UNAVAILABLE') && !/private|token/.test(error.message));
  }
});

test('Firebase shares concurrent certificate fetches but checks each request account independently', async () => {
  let keyCalls = 0, accountCalls = 0;
  const verify = createFirebaseVerifier({ now: () => now, fetcher: async url => {
    if (url === keysUrl) { keyCalls++; await new Promise(resolve => setTimeout(resolve, 10)); return Response.json({ 'first-key': certificate }); }
    accountCalls++; return Response.json({ users: [currentAccount()] });
  } });
  const jwt = await token(); await Promise.all(Array.from({ length: 4 }, () => verify(request(jwt), env)));
  assert.equal(keyCalls, 1); assert.equal(accountCalls, 4);
});

test('Firebase lookup diagnostics contain only trace, elapsed wall time and bounded outcome',async(t)=>{
  const logs=[];t.mock.method(console,'info',text=>logs.push(JSON.parse(text)));
  const jwt=await token(),trace='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  for(const status of [200,401,503]) {
    let wall=100;
    const verify=createFirebaseVerifier({now:()=>now,wallNow:()=>{const result=wall;wall+=23;return result;},fetcher:async url=>url===keysUrl
      ?Response.json({'first-key':certificate}):status===200?Response.json({users:[currentAccount()]}):new Response('private-token',{status})});
    const incoming=request(jwt);incoming.headers.set('X-Coliving-Trace',trace);
    if(status===200)await verify(incoming,env);else await assert.rejects(verify(incoming,env));
  }
  assert.deepEqual(logs.map(row=>row.outcome),['ok','denied','unavailable']);
  for(const row of logs)assert.deepEqual(Object.keys(row),['event','traceId','stage','wallTimeMs','outcome']);
  assert.ok(logs.every(row=>row.traceId===trace&&row.wallTimeMs===23&&row.stage==='firebase-account-lookup'));
  assert.doesNotMatch(JSON.stringify(logs),/private-token|owner@example|idToken|api-key|Authorization/);
  await fixture().verify(request(jwt),env);assert.equal(logs.length,3,'no untrusted trace or token is logged');
});

test('native workerd verifies Firebase X509 signatures and current account status', async () => {
  const { build } = await import('esbuild');
  const { Miniflare, convertV4MiniflareOptions } = await import('miniflare');
  const bundled = await build({ stdin: { contents: `import {createFirebaseVerifier} from './apps/api/firebase.js';
    const nativeSetTimeout=globalThis.setTimeout.bind(globalThis),nativeClearTimeout=globalThis.clearTimeout.bind(globalThis),timers=new Set(),delays=[];
    globalThis.setTimeout=(callback,delay)=>{let handle;handle=nativeSetTimeout(()=>{timers.delete(handle);callback()},delay);timers.add(handle);delays.push(delay);return handle};
    globalThis.clearTimeout=handle=>{timers.delete(handle);nativeClearTimeout(handle)};
    const verify=createFirebaseVerifier({now:()=>${now}});
    export default {async fetch(request,env){try{return Response.json({identity:await verify(request,env),pendingTimers:timers.size,delays})}catch(error){return Response.json({code:error.code,message:error.message,pendingTimers:timers.size},{status:error.status||503})}}};`,
    resolveDir: fileURLToPath(new URL('../', import.meta.url)), sourcefile: 'firebase-smoke.js' }, bundle: true, write: false, platform: 'browser', format: 'esm' });
  let lookups = 0;
  const runtime = new Miniflare(convertV4MiniflareOptions({ compatibilityDate: '2026-10-12',
    modules: [{ type: 'ESModule', path: 'firebase-smoke-worker.js', contents: bundled.outputFiles[0].text }], bindings: env,
    outboundService: async incoming => {
      if (incoming.url === keysUrl) return Response.json({ 'first-key': certificate }, { headers: { 'Cache-Control': 'max-age=3600' } });
      assert.equal(incoming.url, lookupUrl); lookups++; return Response.json({ users: [currentAccount()] });
    },
  }));
  try {
    const response = await runtime.dispatchFetch('https://household.example.test/api/session', { headers: { Authorization: `Bearer ${await token()}` } });
    const result = await response.json(); assert.equal(response.status, 200, JSON.stringify(result));
    assert.deepEqual(result.identity, { issuer, subject: 'owner-auth-uid', email: 'owner@example.test' }); assert.equal(lookups, 1);
    assert.deepEqual(result.delays, [5000,5000]); assert.equal(result.pendingTimers, 0, 'native workerd leaves no authentication deadlines after response bodies finish');
  } finally { await runtime.dispose(); }
});

const browserConfig = { projectId, apiKey, appId: '1:123456789:web:synthetic123', appOrigin: 'https://household.example.test' };
function browserFixture() {
  const calls = [], applications = [], user = { uid: 'owner-auth-uid', email: 'owner@example.test', emailVerified: true, secret: 'never expose' };
  const auth = { currentUser: null, authStateReady: async () => {} };
  const sdk = {
    getApps: () => applications,
    initializeApp: (options, name) => { const app = { options, name }; applications.push(app); return app; },
    getAuth: () => auth,
    signInWithEmailAndPassword: async (_, address, password) => { calls.push(['signIn', address, password]); auth.currentUser = user; return { user }; },
    sendPasswordResetEmail: async (_, address, options) => { calls.push(['reset', address, options]); },
    sendEmailVerification: async (_, options) => { calls.push(['verify', options]); },
    reload: async () => { calls.push(['reload']); user.emailVerified = true; },
    getIdToken: async (_, force) => { calls.push(['token', force]); return 'synthetic-id-token'; },
    signOut: async () => { calls.push(['signOut']); auth.currentUser = null; },
    onAuthStateChanged: (_, next) => { next(auth.currentUser); return () => calls.push(['unsubscribe']); },
  };
  return { client: createFirebaseAuth(browserConfig, { loadSdk: async () => sdk }), sdk, auth, calls, user };
}

test('browser uses SDK login, safe user projection, token refresh and local sign-out', async () => {
  const { client, calls } = browserFixture();
  assert.equal(await client.ready(), null);
  assert.deepEqual(await client.signIn(' Owner@Example.Test ', 'private-password'), { uid: 'owner-auth-uid', email: 'owner@example.test', emailVerified: true });
  assert.deepEqual(calls[0], ['signIn', 'owner@example.test', 'private-password']);
  assert.equal(await client.getIdToken(true), 'synthetic-id-token');
  assert.deepEqual(calls[1], ['token', true]);
  await client.signOut(); assert.equal(client.currentUser(), null);
  await assert.rejects(client.getIdToken(), { code: 'UNAUTHENTICATED' });
});

test('browser requires verified email before requesting household tokens and refreshes after verification', async () => {
  const { client, user, calls } = browserFixture(); user.emailVerified = false;
  await client.signIn('owner@example.test', 'password');
  await assert.rejects(client.getIdToken(), { code: 'EMAIL_UNVERIFIED' });
  assert.equal(calls.some(call => call[0] === 'token'), false);
  await client.sendVerification(); assert.deepEqual(calls[1], ['verify', { url: 'https://household.example.test/', handleCodeInApp: false }]);
  assert.equal((await client.refreshVerification()).emailVerified, true);
  assert.equal(await client.getIdToken(), 'synthetic-id-token');
});

test('browser password reset hides account existence and restricts the return address', async () => {
  const { client, sdk, calls } = browserFixture();
  const expected = await client.sendPasswordReset('owner@example.test');
  assert.deepEqual(calls[0], ['reset', 'owner@example.test', { url: 'https://household.example.test/', handleCodeInApp: false }]);
  sdk.sendPasswordResetEmail = async () => { throw { code: 'auth/user-not-found', message: 'private address' }; };
  assert.deepEqual(await client.sendPasswordReset('unknown@example.test'), expected);
  const invalid = createFirebaseAuth({ ...browserConfig, appOrigin: 'https://attacker.test/path' }, { loadSdk: async () => sdk });
  await assert.rejects(invalid.sendPasswordReset('owner@example.test'), { code: 'CONFIGURATION' });
});

test('browser rejects invalid input and hides SDK/network details', async () => {
  const { client, sdk, calls } = browserFixture();
  await assert.rejects(client.signIn('invalid', 'password'), { code: 'VALIDATION' });
  await assert.rejects(client.signIn('owner@example.test', ''), { code: 'VALIDATION' });
  assert.equal(calls.length, 0);
  for (const [code, expected] of [['auth/too-many-requests', 'RATE_LIMITED'], ['auth/wrong-password', 'UNAUTHENTICATED'], ['auth/network-request-failed', 'AUTH_UNAVAILABLE']]) {
    sdk.signInWithEmailAndPassword = async () => { throw { code, message: 'secret token or password' }; };
    await assert.rejects(client.signIn('owner@example.test', 'password'), error => error instanceof FirebaseAuthError && error.code === expected && !/secret token/.test(error.message));
  }
});

test('browser rejects missing config and unsubscribes without exposing SDK credentials', async () => {
  await assert.rejects(createFirebaseAuth({}).ready(), { code: 'CONFIGURATION' });
  const { client, calls } = browserFixture(); await client.signIn('owner@example.test', 'password');
  const users = [], unsubscribe = client.subscribe(user => users.push(user));
  await new Promise(resolve => setTimeout(resolve, 0)); unsubscribe();
  assert.deepEqual(users, [{ uid: 'owner-auth-uid', email: 'owner@example.test', emailVerified: true }]);
  assert.deepEqual(calls.at(-1), ['unsubscribe']);
});
